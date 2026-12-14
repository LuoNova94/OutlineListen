import { uuid } from 'expo';
import { Directory, File, Paths } from 'expo-file-system';
import { outlineNative, type TextRegion } from '../../modules/outline-native';
import { openAppDatabase, withAppTransaction } from '@/database';
import { reconcileRecognition } from '@/domain/document/recognition-merge';
import type { PlaybackParagraphWithLayout } from '@/domain/playback/scope';
import { coveredByTextLayer, readingOrder, uncoveredRegions } from '@/services/ocr/layout';
import { parseMarkdown } from '@/services/markdown';
import { sourceFile, type DocumentKind } from './library';

export type PageRow = {
  id: string;
  page_number: number;
  source_page_number: number;
  local_uri: string;
  original_name: string;
  status: 'pending' | 'processing' | 'recognized' | 'blank' | 'failed';
  last_error: string | null;
};
export type ParagraphRow = {
  id: string;
  text: string;
  kind: string;
  chapterId: string | null;
  requires_review: number;
  bookmarked: number;
  hasRegion: number;
};
export type ChapterRow = { id: string; parentId: string | null; page: number; title: string; depth: number };
type Database = Awaited<ReturnType<typeof openAppDatabase>>;
type Block = {
  kind: string; text: string; title?: string; depth?: number;
  region?: TextRegion; origin?: 'pdf' | 'ocr'; review?: boolean;
};
const previews = new Directory(Paths.cache, 'outline-previews');
const pageColumns = 'p.id, p.page_number, p.source_page_number, p.status, p.last_error, f.local_uri, f.original_name';
const pageSourceJoin = 'document_pages p JOIN source_files f ON p.source_file_id = f.id';
type Batch = { stop: 'pause' | 'cancel' | null; done: Promise<void> };
type RecognitionOptions = { replace?: boolean; batch?: Batch; signal?: AbortSignal };
type Recognition = { pageId: string; batch?: Batch; waiters: number; done: Promise<void> };
type RenderedPdfPage = { blocks: TextRegion[]; uri: string; needsOcr?: boolean };
const activeRecognition = new Map<string, Recognition>();
const activeBatches = new Map<string, Batch>();
const activePdfRenders = new Map<string, Promise<RenderedPdfPage>>();
// Retain only the text and OCR flags of a few freshly displayed pages. The
// preview PNG stays on disk and can be evicted by the OS at any time.
const previewLayers = new Map<string, RenderedPdfPage>();
const maxPreviewLayers = 4;

function preview(documentId: string, page: number) {
  return new File(previews, `${documentId}-${page}.png`);
}

async function readPage(db: Database, documentId: string, number: number) {
  return db.getFirstAsync<PageRow>(`
    SELECT ${pageColumns} FROM ${pageSourceJoin} WHERE p.document_id = ? AND p.page_number = ?
  `, documentId, number);
}

function interruptedPlayback() {
  const error = new Error('已取消准备听读。');
  error.name = 'AbortError';
  return error;
}

function checkPlaybackSignal(signal?: AbortSignal) {
  if (signal?.aborted) throw interruptedPlayback();
}

function waitForPage<Result>(work: Promise<Result>, signal?: AbortSignal): Promise<Result> {
  if (!signal) return work;
  return new Promise((resolve, reject) => {
    function aborted() {
      signal?.removeEventListener('abort', aborted);
      reject(interruptedPlayback());
    }
    signal.addEventListener('abort', aborted);
    void work.then(result => {
      signal.removeEventListener('abort', aborted);
      resolve(result);
    }, cause => {
      signal.removeEventListener('abort', aborted);
      reject(cause);
    });
    if (signal.aborted) aborted();
  });
}

export function readPlaybackParagraphs(db: Database, documentId: string, pageId?: string) {
  const pageFilter = pageId === undefined ? '' : 'AND p.page_id = ?';
  const parameters = pageId === undefined ? [documentId] : [documentId, pageId];
  return db.getAllAsync<PlaybackParagraphWithLayout>(`
    SELECT p.id, p.page_id AS pageId, d.page_number AS pageNumber, p.chapter_id AS chapterId, p.kind,
      coalesce(p.corrected_text, p.original_text) AS text, p.text_revision AS revision,
      coalesce(p.corrected_text <> p.original_text, 0) AS isCorrected, r.id AS sourceRegionId, r.origin AS sourceOrigin,
      r.x AS sourceX, r.y AS sourceY, r.width AS sourceWidth, r.height AS sourceHeight
    FROM paragraphs p
    JOIN document_pages d ON d.id = p.page_id
    LEFT JOIN source_regions r ON r.paragraph_id = p.id AND r.sort_order = 0
      AND r.recognition_version = p.recognition_version AND p.recognition_version = d.recognition_version
    WHERE p.document_id = ? AND p.is_active = 1 ${pageFilter}
    ORDER BY d.page_number, coalesce(p.manual_sort_order, p.sort_order), p.id
  `, ...parameters);
}

// A v1 page has the original region bounds, but OCR and native PDF lines were
// stored together. Reuse the overlap rule from import without repeating OCR.
async function restorePdfOrigins(
  db: Database, documentId: string, page: PageRow, paragraphs: PlaybackParagraphWithLayout[], signal: AbortSignal,
) {
  const unknown = paragraphs.filter(line => line.sourceRegionId && !line.sourceOrigin);
  if (!unknown.length) return;
  const { blocks } = await waitForPage(pdfLayerForReading(documentId, page), signal);
  checkPlaybackSignal(signal);
  const ids = { pdf: [] as string[], ocr: [] as string[] };
  for (const line of unknown) {
    const { sourceRegionId, sourceX: x, sourceY: y, sourceWidth: width, sourceHeight: height } = line;
    if (!sourceRegionId || x === null || y === null || width === null || height === null) continue;
    line.sourceOrigin = coveredByTextLayer({ x, y, width, height }, blocks) ? 'pdf' : 'ocr';
    ids[line.sourceOrigin].push(sourceRegionId);
  }
  await withAppTransaction(db, async tx => {
    checkPlaybackSignal(signal);
    for (const [origin, regionIds] of Object.entries(ids)) {
      if (!regionIds.length) continue;
      await tx.runAsync(`
        UPDATE source_regions SET origin = ? WHERE origin IS NULL AND id IN (SELECT value FROM json_each(?))
      `, origin, JSON.stringify(regionIds));
    }
  });
}

export async function readBookPlaybackPage(
  documentId: string, kind: DocumentKind, pageNumber: number, signal: AbortSignal,
): Promise<PlaybackParagraphWithLayout[]> {
  checkPlaybackSignal(signal);
  try {
    const db = await openAppDatabase();
    const readSnapshot = () => withAppTransaction(db, async tx => {
      checkPlaybackSignal(signal);
      const page = await readPage(tx, documentId, pageNumber);
      if (!page) throw new Error('找不到页面记录，请核对原件。');
      const paragraphs = page.status === 'recognized' ? await readPlaybackParagraphs(tx, documentId, page.id) : [];
      return { page, paragraphs };
    });
    let snapshot = await readSnapshot();
    checkPlaybackSignal(signal);
    if (snapshot.page.status !== 'recognized' && snapshot.page.status !== 'blank') {
      if (snapshot.page.status === 'processing' && !activeRecognition.has(documentId)) {
        await recoverRecognition(documentId);
        snapshot = await readSnapshot();
      }
      if (snapshot.page.status !== 'recognized' && snapshot.page.status !== 'blank') {
        await recognizeSerially(documentId, kind, snapshot.page, { signal });
        snapshot = await readSnapshot();
      }
    }
    checkPlaybackSignal(signal);
    if (snapshot.page.status === 'blank') return [];
    if (snapshot.page.status !== 'recognized' || !snapshot.paragraphs.length) {
      throw new Error(snapshot.page.last_error ?? '此页尚未提取到文字，请重试。');
    }
    if (kind === 'pdf') await restorePdfOrigins(db, documentId, snapshot.page, snapshot.paragraphs, signal);
    return snapshot.paragraphs;
  } catch (cause) {
    checkPlaybackSignal(signal);
    throw new Error(`第 ${pageNumber} 页无法播放：${cause instanceof Error ? cause.message : String(cause)}`);
  }
}

export async function getPage(documentId: string, number: number) {
  const db = await openAppDatabase();
  const snapshot = await withAppTransaction(db, async tx => {
    const row = await readPage(tx, documentId, number);
    if (!row) return null;
    const paragraphs = await tx.getAllAsync<ParagraphRow>(`
      SELECT p.id, coalesce(p.corrected_text, p.original_text) AS text, p.kind, p.chapter_id AS chapterId, p.requires_review,
        EXISTS (SELECT 1 FROM bookmarks b WHERE b.document_id = p.document_id AND b.start_paragraph_id = p.id AND b.end_paragraph_id IS NULL) AS bookmarked,
        EXISTS (SELECT 1 FROM source_regions r WHERE r.paragraph_id = p.id AND r.recognition_version = p.recognition_version) AS hasRegion
      FROM paragraphs p WHERE p.page_id = ? AND p.is_active = 1
      ORDER BY coalesce(p.manual_sort_order, p.sort_order), p.id
    `, row.id);
    const task = await tx.getFirstAsync<{ checkpoint: string | null }>('SELECT checkpoint FROM import_tasks WHERE page_id = ?', row.id);
    const warnings: string[] = task?.checkpoint ? JSON.parse(task.checkpoint) : [];
    return { ...row, paragraphs, warnings };
  });
  if (!snapshot) return null;
  const image = preview(documentId, number);
  return { ...snapshot, preview: image.exists ? image.uri : null };
}

export async function getChapters(documentId: string) {
  const db = await openAppDatabase();
  return db.getAllAsync<ChapterRow>(`
    SELECT c.id, c.parent_id AS parentId, p.page_number AS page, c.title, c.depth
    FROM chapters c JOIN document_pages p ON c.page_id = p.id JOIN documents d ON c.document_id = d.id
    WHERE c.document_id = ? AND (d.kind <> 'markdown' OR EXISTS (
      SELECT 1 FROM paragraphs para WHERE para.chapter_id = c.id AND para.kind = 'heading' AND para.is_active = 1
    )) ORDER BY c.sort_order, c.id
  `, documentId);
}

export async function inspectPdf(documentId: string) {
  const db = await openAppDatabase();
  const book = await db.getFirstAsync<{ page_count: number; id: string; local_uri: string }>(`
    SELECT d.page_count, f.id, f.local_uri FROM documents d JOIN source_files f ON d.id = f.document_id
    WHERE d.id = ? AND d.kind = 'pdf' AND f.ordinal = 1
  `, documentId);
  if (!book) throw new Error('未找到 PDF 原件');
  if (book.page_count) return book.page_count;
  if (!outlineNative.pdfInfo) throw new Error('此版本暂未接入 PDF 页面读取');
  const { pageCount, chapters } = await outlineNative.pdfInfo(sourceFile(book.local_uri).uri);
  if (pageCount < 1) throw new Error('PDF 没有可以打开的页面');
  await withAppTransaction(db, async tx => {
    await tx.runAsync(`
      WITH RECURSIVE pages(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM pages WHERE n < ?)
      INSERT INTO document_pages (id, document_id, source_file_id, page_number, source_page_number)
      SELECT ? || ':page:' || n, ?, ?, n, n FROM pages WHERE 1
      ON CONFLICT(document_id, page_number) DO NOTHING
    `, pageCount, documentId, documentId, book.id);
    await tx.runAsync('UPDATE documents SET page_count = ? WHERE id = ?', pageCount, documentId);
    const levels: { id: string; depth: number }[] = [];
    for (const [order, chapter] of chapters.entries()) {
      if (!Number.isInteger(chapter.page) || chapter.page < 0 || chapter.page >= pageCount) continue;
      while (levels.length && (levels.at(-1)?.depth ?? 0) >= chapter.level) levels.pop();
      const chapterId = `${documentId}:chapter:${order}`;
      await tx.runAsync(`
        INSERT INTO chapters (id, document_id, parent_id, page_id, title, depth, sort_order)
        VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING
      `, chapterId, documentId, levels.at(-1)?.id ?? null, `${documentId}:page:${chapter.page + 1}`, chapter.title, chapter.level, order);
      levels.push({ id: chapterId, depth: chapter.level });
    }
    await tx.runAsync("UPDATE import_tasks SET status = 'completed', updated_at = ? WHERE id = ?", Date.now(), `${documentId}:inspect`);
  });
  return pageCount;
}

export async function renderPdfPage(documentId: string, page: PageRow): Promise<RenderedPdfPage> {
  if (!outlineNative.inspectPdfPage) throw new Error('此版本暂未接入 PDF 渲染');
  const { uri } = preview(documentId, page.page_number);
  const pending = activePdfRenders.get(uri);
  if (pending) return pending;

  previews.create({ idempotent: true, intermediates: true });
  const rendering = outlineNative.inspectPdfPage(sourceFile(page.local_uri).uri, page.source_page_number - 1, uri)
    .then(({ blocks, needsOcr }) => ({ blocks, uri, needsOcr }));
  activePdfRenders.set(uri, rendering);
  try {
    return await rendering;
  } finally {
    activePdfRenders.delete(uri);
  }
}

export async function getPdfPreview(documentId: string, pageNumber: number) {
  const image = preview(documentId, pageNumber);
  if (image.exists && image.size > 0) return image.uri;
  const page = await readPage(await openAppDatabase(), documentId, pageNumber);
  if (!page) throw new Error(`无法读取 PDF 第 ${pageNumber} 页。`);
  const layer = await renderPdfPage(documentId, page);
  previewLayers.set(layer.uri, layer);
  if (previewLayers.size > maxPreviewLayers) {
    const oldest = previewLayers.keys().next().value;
    if (oldest !== undefined) previewLayers.delete(oldest);
  }
  return layer.uri;
}

async function pdfLayerForReading(documentId: string, page: PageRow) {
  const image = preview(documentId, page.page_number);
  const layer = previewLayers.get(image.uri);
  if (layer) {
    previewLayers.delete(image.uri);
    if (image.exists && image.size > 0) return layer;
  }
  return renderPdfPage(documentId, page);
}

async function readBlocks(documentId: string, kind: DocumentKind, page: PageRow) {
  const source = sourceFile(page.local_uri);
  if (kind === 'markdown') {
    const text = await source.text();
    return { ...parseMarkdown(text), confirmedBlank: text.trim() === '' };
  }
  const layer = kind === 'pdf' ? await pdfLayerForReading(documentId, page) : { blocks: [], uri: source.uri, needsOcr: true };
  const ocr = layer.needsOcr === false ? [] : await outlineNative.recognizeImage(layer.uri);
  const uncovered = uncoveredRegions(ocr, layer.blocks);
  const matched = new Set(uncovered);
  const blocks: Block[] = readingOrder([...layer.blocks, ...uncovered])
    .filter(region => region.text.trim())
    .map(region => ({
      kind: 'paragraph', text: region.text, region, origin: matched.has(region) ? 'ocr' : 'pdf',
      review: matched.has(region) && (region.confidence == null || region.confidence < 0.85 || /[0-9＝=±×÷−不未无非]/u.test(region.text)),
    }));
  return { blocks, warnings: [], confirmedBlank: false };
}

async function restorePage(tx: Database, id: string, message: string | null) {
  await tx.runAsync(`
    UPDATE document_pages SET last_error = ?, status = CASE
      WHEN recognition_version = 0 THEN CASE WHEN ? IS NULL THEN 'pending' ELSE 'failed' END
      WHEN EXISTS (SELECT 1 FROM paragraphs WHERE page_id = document_pages.id AND is_active = 1) THEN 'recognized'
      ELSE 'blank' END
    WHERE id = ? AND status = 'processing'
  `, message, message, id);
}

export async function recoverRecognition(documentId: string) {
  const db = await openAppDatabase();
  await withAppTransaction(db, async tx => {
    const stranded = await tx.getAllAsync<{ id: string; page_id: string }>(`
      SELECT id, page_id FROM import_tasks WHERE document_id = ? AND kind = 'recognize_page' AND status = 'running'
    `, documentId);
    for (const task of stranded) {
      if (activeRecognition.get(documentId)?.pageId === task.page_id) continue;
      await restorePage(tx, task.page_id, null);
      const page = await tx.getFirstAsync<{ status: PageRow['status'] }>('SELECT status FROM document_pages WHERE id = ?', task.page_id);
      await tx.runAsync(`
        UPDATE import_tasks SET status = ?, run_token = NULL, lease_expires_at = NULL, updated_at = ? WHERE id = ?
      `, page?.status === 'pending' ? 'queued' : 'completed', Date.now(), task.id);
    }
  });
}

type PreviousParagraph = {
  id: string;
  kind: string;
  text: string;
  chapterId: string | null;
  protected: number;
  x: number | null;
  y: number | null;
  width: number | null;
  height: number | null;
};

async function saveRecognition(tx: Database, page: PageRow, documentId: string, kind: DocumentKind, blocks: Block[], warnings: string[]) {
  const version = (await tx.getFirstAsync<{ recognition_version: number }>(
    'SELECT recognition_version FROM document_pages WHERE id = ?', page.id,
  ))?.recognition_version ?? 0;
  const nextVersion = version + 1;
  const previous = await tx.getAllAsync<PreviousParagraph>(`
    SELECT p.id, p.kind, p.original_text AS text, p.chapter_id AS chapterId, r.x, r.y, r.width, r.height,
      p.corrected_text IS NOT NULL OR p.manual_sort_order IS NOT NULL OR EXISTS (
        SELECT 1 FROM bookmarks b WHERE b.document_id = p.document_id AND p.id IN (b.start_paragraph_id, b.end_paragraph_id)
      ) OR EXISTS (
        SELECT 1 FROM playback_records b WHERE b.document_id = p.document_id AND p.id IN (b.paragraph_id, b.start_paragraph_id, b.end_paragraph_id)
      ) AS protected
    FROM paragraphs p
    LEFT JOIN source_regions r ON r.paragraph_id = p.id AND r.recognition_version = p.recognition_version AND r.sort_order = 0
    WHERE p.page_id = ? AND p.is_active = 1 ORDER BY p.sort_order, p.id
  `, page.id);
  const previousById = new Map(previous.map(row => [row.id, row]));
  const merge = reconcileRecognition(previous.map(row => ({
    ...row,
    protected: Boolean(row.protected),
    region: row.x !== null && row.y !== null && row.width !== null && row.height !== null
      ? { x: row.x, y: row.y, width: row.width, height: row.height } : undefined,
  })), blocks);
  const levels: { id: string; depth: number }[] = [];
  let chapterId: string | null = null;
  for (const [order, block] of blocks.entries()) {
    const existingId = merge.matchedIds[order];
    const id = existingId ?? uuid.v4();
    if (block.kind === 'heading' && block.depth) {
      while (levels.length && (levels.at(-1)?.depth ?? 0) >= block.depth) levels.pop();
      chapterId = (existingId && previousById.get(existingId)?.chapterId) || uuid.v4();
      await tx.runAsync(`
        INSERT INTO chapters (id, document_id, parent_id, page_id, title, depth, sort_order)
        VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET
          parent_id = excluded.parent_id, title = excluded.title, depth = excluded.depth, sort_order = excluded.sort_order
      `, chapterId, documentId, levels.at(-1)?.id ?? null, page.id, block.title ?? block.text, block.depth, order);
      levels.push({ id: chapterId, depth: block.depth });
    }
    const review = Number(Boolean(block.review || block.kind === 'other'));
    await tx.runAsync(`
      INSERT INTO paragraphs (id, document_id, page_id, chapter_id, kind, sort_order, original_text, requires_review, recognition_version)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET
        chapter_id = excluded.chapter_id, sort_order = excluded.sort_order, original_text = excluded.original_text,
        requires_review = CASE WHEN paragraphs.corrected_text IS NULL THEN excluded.requires_review ELSE 0 END,
        recognition_version = excluded.recognition_version
    `, id, documentId, page.id, chapterId, block.kind, order, block.text, review, nextVersion);
    if (block.region) {
      const { x, y, width, height, confidence } = block.region;
      const left = Math.min(1, Math.max(0, x));
      const top = Math.min(1, Math.max(0, y));
      const w = Math.min(1 - left, x + width - left);
      const h = Math.min(1 - top, y + height - top);
      if (w > 0 && h > 0) {
        await tx.runAsync(`
          INSERT INTO source_regions (id, paragraph_id, recognition_version, sort_order, x, y, width, height, confidence, origin)
          VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, ?)
        `, `${id}:region:${nextVersion}`, id, nextVersion, left, top, w, h, confidence, block.origin ?? null);
      }
    }
  }
  for (const id of merge.keepIds) await tx.runAsync('UPDATE paragraphs SET requires_review = 1 WHERE id = ?', id);
  for (const id of merge.retireIds) await tx.runAsync('UPDATE paragraphs SET is_active = 0 WHERE id = ?', id);
  if (merge.keepIds.length) warnings.push('有旧段落无法和新结果可靠对应。已保留修订及收藏，请核对标记的段落。');
  await tx.runAsync(`
    UPDATE document_pages SET status = ?, recognition_version = ?, recognizer = ?, last_error = NULL WHERE id = ?
  `, blocks.length || merge.keepIds.length ? 'recognized' : 'blank', nextVersion, kind === 'markdown' ? 'gfm' : 'system-v1', page.id);
}

export async function recognizePage(documentId: string, kind: DocumentKind, page: PageRow, replace = false): Promise<void> {
  return recognizeSerially(documentId, kind, page, { replace });
}

async function recognizeSerially(documentId: string, kind: DocumentKind, page: PageRow, options: RecognitionOptions): Promise<void> {
  const { batch, signal } = options;
  let run = activeRecognition.get(documentId);
  while (run && run.pageId !== page.id) {
    checkPlaybackSignal(signal);
    if (batch?.stop) return;
    await waitForPage(run.done.catch(() => undefined), signal);
    run = activeRecognition.get(documentId);
  }
  checkPlaybackSignal(signal);
  if (batch?.stop) return;
  const joined = run !== undefined;
  if (!run) {
    run = { pageId: page.id, batch, waiters: 0, done: Promise.resolve() };
    run.done = processRecognition(documentId, kind, page, options, run).finally(() => activeRecognition.delete(documentId));
    activeRecognition.set(documentId, run);
  }
  if (joined) run.waiters++;
  try {
    await waitForPage(run.done, signal);
  } finally {
    if (joined) run.waiters--;
  }
}

async function processRecognition(
  documentId: string, kind: DocumentKind, page: PageRow, { replace, batch, signal }: RecognitionOptions, run: Recognition,
) {
  const db = await openAppDatabase();
  const taskId = `${page.id}:recognize`;
  const token = uuid.v4();
  const started = Date.now();
  const claimed = await withAppTransaction(db, async tx => {
    if (!run.waiters) {
      checkPlaybackSignal(signal);
      if (batch?.stop) return false;
    }
    const change = await tx.runAsync(`
      UPDATE document_pages SET status = 'processing', last_error = NULL
      WHERE id = ? AND document_id = ? AND (status IN ('pending', 'failed') OR (? = 1 AND status IN ('recognized', 'blank')))
        AND (? = 0 OR EXISTS (SELECT 1 FROM import_tasks WHERE id = ? AND status = 'queued'))
    `, page.id, documentId, replace ? 1 : 0, batch && !run.waiters ? 1 : 0, taskId);
    if (!change.changes) return false;
    await tx.runAsync(`
      INSERT INTO import_tasks (id, document_id, page_id, kind, status, attempt_count,
        run_token, lease_expires_at, created_at, updated_at)
      VALUES (?, ?, ?, 'recognize_page', 'running', 1, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET status = 'running', attempt_count = attempt_count + 1,
        run_token = excluded.run_token, lease_expires_at = excluded.lease_expires_at, updated_at = excluded.updated_at
    `, taskId, documentId, page.id, token, started + 300_000, started, started);
    return true;
  });
  if (!claimed) return;
  try {
    const { blocks, warnings, confirmedBlank } = await readBlocks(documentId, kind, page);
    if (!blocks.length && !confirmedBlank) throw new Error(warnings.join('；') || '当前页没有提取到文字，请核对原件');
    await withAppTransaction(db, async tx => {
      const claimedTask = await tx.getFirstAsync<{ id: string }>('SELECT id FROM import_tasks WHERE id = ? AND run_token = ?', taskId, token);
      if (!claimedTask) return;
      const before = replace ? await readPlaybackParagraphs(tx, documentId, page.id) : undefined;
      await saveRecognition(tx, page, documentId, kind, blocks, warnings);
      if (before) {
        const after = await readPlaybackParagraphs(tx, documentId, page.id);
        if (before.length !== after.length || before.some((paragraph, index) => {
          const current = after[index];
          return paragraph.id !== current?.id || paragraph.revision !== current.revision || paragraph.kind !== current.kind
            || paragraph.sourceOrigin !== current.sourceOrigin;
        })) await bumpPlaybackContentVersion(tx, documentId);
      }
      await tx.runAsync(`
        UPDATE import_tasks SET status = 'completed', checkpoint = ?, run_token = NULL,
          lease_expires_at = NULL, last_error = NULL, updated_at = ? WHERE id = ?
      `, JSON.stringify(warnings), Date.now(), taskId);
    });
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    const stillClaimed = await withAppTransaction(db, async tx => {
      const changed = await tx.runAsync(`
        UPDATE import_tasks SET status = 'failed', run_token = NULL, lease_expires_at = NULL, last_error = ?, updated_at = ?
        WHERE id = ? AND run_token = ?
      `, message, Date.now(), taskId, token);
      if (changed.changes) await restorePage(tx, page.id, message);
      return changed.changes > 0;
    });
    if (stillClaimed) throw cause;
  }
}

export async function queueRecognition(documentId: string, firstPage: number, lastPage: number, priority = 0) {
  const db = await openAppDatabase();
  const now = Date.now();
  await withAppTransaction(db, tx => tx.runAsync(`
    INSERT INTO import_tasks (id, document_id, page_id, kind, priority, created_at, updated_at)
    SELECT id || ':recognize', document_id, id, 'recognize_page', ?, ?, ? FROM document_pages
    WHERE document_id = ? AND page_number BETWEEN ? AND ? AND status IN ('pending', 'failed')
    ON CONFLICT(id) DO UPDATE SET status = 'queued', priority = excluded.priority, last_error = NULL, updated_at = excluded.updated_at
  `, priority, now, now, documentId, firstPage, lastPage));
}

export function pauseRecognition(documentId: string) {
  const batch = activeBatches.get(documentId);
  if (batch && batch.stop === null) batch.stop = 'pause';
}

export async function cancelQueuedRecognition(documentId: string) {
  const batch = activeBatches.get(documentId);
  if (batch) batch.stop = 'cancel';
  const db = await openAppDatabase();
  await withAppTransaction(db, async tx => {
    await tx.runAsync(`
      UPDATE import_tasks SET status = 'cancelled', updated_at = ?
      WHERE document_id = ? AND kind = 'recognize_page' AND status = 'queued'
    `, Date.now(), documentId);
    const run = activeRecognition.get(documentId);
    if (!batch || run?.batch !== batch || run.waiters > 0) return;
    const interrupted = await tx.runAsync(`
      UPDATE import_tasks SET status = 'cancelled', run_token = NULL, lease_expires_at = NULL, updated_at = ?
      WHERE document_id = ? AND page_id = ? AND status = 'running'
    `, Date.now(), documentId, run.pageId);
    if (interrupted.changes) await restorePage(tx, run.pageId, null);
  });
}

export function runQueuedRecognition(documentId: string, kind: DocumentKind): Promise<void> {
  const active = activeBatches.get(documentId);
  if (active) return active.done;
  const batch: Batch = { stop: null, done: Promise.resolve() };
  batch.done = (async () => {
    const db = await openAppDatabase();
    while (!batch.stop) {
      const page = await db.getFirstAsync<PageRow>(`
        SELECT ${pageColumns} FROM ${pageSourceJoin} JOIN import_tasks t ON t.page_id = p.id
        WHERE p.document_id = ? AND t.status = 'queued' AND p.status IN ('pending', 'failed')
        ORDER BY t.priority DESC, t.updated_at DESC, p.page_number LIMIT 1
      `, documentId);
      if (!page || batch.stop) break;
      try {
        await recognizeSerially(documentId, kind, page, { batch });
      } catch (cause) {
        const task = await db.getFirstAsync<{ status: string }>('SELECT status FROM import_tasks WHERE id = ?', `${page.id}:recognize`);
        if (task?.status !== 'failed' && task?.status !== 'cancelled') throw cause;
      }
    }
  })().finally(() => activeBatches.delete(documentId));
  activeBatches.set(documentId, batch);
  return batch.done;
}

export async function getRecognitionProgress(documentId: string) {
  const db = await openAppDatabase();
  const progress = await db.getFirstAsync<{ ready: number; failed: number; running: number; queued: number; total: number }>(`
    SELECT count(*) AS total,
      count(*) FILTER (WHERE status IN ('recognized', 'blank')) AS ready,
      count(*) FILTER (WHERE status = 'failed') AS failed,
      count(*) FILTER (WHERE status = 'processing') AS running,
      (SELECT count(*) FROM import_tasks WHERE document_id = ? AND kind = 'recognize_page' AND status = 'queued') AS queued
    FROM document_pages WHERE document_id = ?
  `, documentId, documentId);
  const batch = activeBatches.get(documentId);
  return {
    ...(progress ?? { total: 0, ready: 0, failed: 0, running: 0, queued: 0 }),
    batch: batch?.stop === 'cancel' ? 'cancelling' : batch?.stop === 'pause' ? 'pausing' : batch ? 'running' : 'idle',
  } as const;
}

export async function toggleBookmark(documentId: string, paragraphId: string) {
  const db = await openAppDatabase();
  await withAppTransaction(db, async tx => {
    const deleted = await tx.runAsync('DELETE FROM bookmarks WHERE document_id = ? AND start_paragraph_id = ? AND end_paragraph_id IS NULL', documentId, paragraphId);
    if (!deleted.changes) await tx.runAsync('INSERT INTO bookmarks (id, document_id, start_paragraph_id, created_at) VALUES (?, ?, ?, ?)',
      uuid.v4(), documentId, paragraphId, Date.now());
  });
}

export async function getBookmarks(documentId: string) {
  const db = await openAppDatabase();
  return db.getAllAsync<{ id: string; page: number; text: string }>(`
    SELECT p.id, page.page_number AS page, coalesce(p.corrected_text, p.original_text) AS text
    FROM paragraphs p JOIN document_pages page ON page.id = p.page_id
    WHERE p.document_id = ? AND p.is_active = 1 AND EXISTS (
      SELECT 1 FROM bookmarks b WHERE b.document_id = p.document_id AND b.start_paragraph_id = p.id AND b.end_paragraph_id IS NULL
    ) ORDER BY page.page_number, coalesce(p.manual_sort_order, p.sort_order), p.id
  `, documentId);
}

async function bumpPlaybackContentVersion(tx: Database, documentId: string) {
  await tx.runAsync(`
    INSERT INTO settings (key, value) VALUES (?, '1')
    ON CONFLICT(key) DO UPDATE SET value = cast(cast(settings.value AS INTEGER) + 1 AS TEXT)
  `, `playback-content-version:${documentId}`);
}

export async function correctParagraph(id: string, text: string) {
  if (!text.trim()) throw new Error('请输入校正文字');
  const db = await openAppDatabase();
  await withAppTransaction(db, async tx => {
    const before = await tx.getFirstAsync<{ document_id: string; text: string }>(`
      SELECT document_id, coalesce(corrected_text, original_text) AS text FROM paragraphs WHERE id = ?
    `, id);
    if (!before) return;
    await tx.runAsync('UPDATE paragraphs SET corrected_text = ?, requires_review = 0 WHERE id = ?', text, id);
    if (before.text !== text) await bumpPlaybackContentVersion(tx, before.document_id);
  });
}

export async function moveParagraph(pageId: string, paragraphId: string, offset: -1 | 1) {
  const db = await openAppDatabase();
  await withAppTransaction(db, async tx => {
    const rows = await tx.getAllAsync<{ id: string; document_id: string }>(`
      SELECT id, document_id FROM paragraphs WHERE page_id = ? AND is_active = 1
      ORDER BY coalesce(manual_sort_order, sort_order), id
    `, pageId);
    const start = rows.findIndex(row => row.id === paragraphId);
    const end = start + offset;
    const current = rows[start];
    const target = rows[end];
    if (!current || !target) return;
    rows[start] = target;
    rows[end] = current;
    for (const [index, row] of rows.entries()) {
      await tx.runAsync('UPDATE paragraphs SET manual_sort_order = ? WHERE id = ?', index, row.id);
    }
    await bumpPlaybackContentVersion(tx, current.document_id);
  });
}

export async function getRegion(paragraphId: string) {
  const db = await openAppDatabase();
  return db.getFirstAsync<Pick<TextRegion, 'x' | 'y' | 'width' | 'height'>>(`
    SELECT r.x, r.y, r.width, r.height FROM source_regions r JOIN paragraphs p ON p.id = r.paragraph_id
    WHERE r.paragraph_id = ? AND p.recognition_version = r.recognition_version ORDER BY r.sort_order LIMIT 1
  `, paragraphId);
}
