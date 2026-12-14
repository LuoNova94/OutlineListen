import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { migrations } from '../src/database/migrations.ts';
import { speechSegments, speechTailMs } from '../src/services/tts/segments.ts';
import { bodyParagraphs } from '../src/domain/playback/body-reading.ts';
import { pdfMainText } from '../src/domain/playback/pdf-main-text.ts';

const fixture = 'globalThis[Symbol.for("reader-playback-fixture")]';
const fileUrl = (path: string) => new URL(path, import.meta.url).href;
const testModule = (code: string) => `data:text/javascript,${encodeURIComponent(code)}`;
// The repository and migrations use real SQLite. Detach only the Expo connection and device APIs.
const modules = new Map([
  ['expo', testModule('export const uuid = { v4: () => crypto.randomUUID() };')],
  ['expo-file-system', testModule(`
    export const Paths = { cache: "cache" };
    export class Directory { constructor(root, name) { this.uri = root + '/' + name; } create() {} }
    export class File {
      constructor(root, name) { this.uri = root.uri + '/' + name; }
      get exists() { return ${fixture}.previews.has(this.uri); }
      get size() { return this.exists ? 512 : 0; }
    }
  `)],
  ['../../modules/outline-native', testModule(`export const outlineNative = {
    recognizeImage: (uri) => ${fixture}.recognize(uri),
    inspectPdfPage: (...args) => ${fixture}.inspectPdfPage(...args),
  };`)],
  ['./library', testModule('export const sourceFile = (uri) => ({ uri });')],
  ['@/database', testModule(`export * from ${JSON.stringify(fileUrl('../src/database/migrations.ts'))}; export async function openAppDatabase() { return ${fixture}.database; }`)],
  ['@/domain/document/recognition-merge', fileUrl('../src/domain/document/recognition-merge.ts')],
  ['@/services/ocr/layout', fileUrl('../src/services/ocr/layout.ts')],
  ['@/services/markdown', fileUrl('../src/services/markdown/index.ts')],
]);
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    const url = modules.get(specifier);
    return url ? { url, shortCircuit: true } : nextResolve(specifier, context);
  },
});
const {
  readBookPlaybackPage, queueRecognition, runQueuedRecognition, cancelQueuedRecognition, correctParagraph, moveParagraph, recognizePage,
  getPage, getPdfPreview, renderPdfPage,
} = await import('../src/repositories/reader.ts');
hooks.deregister();

type Region = { text: string; x: number; y: number; width: number; height: number; confidence: number };
type PdfInspection = { blocks: Region[]; needsOcr?: boolean };
type InspectPdfPage = (uri: string, index: number, output: string) => Promise<PdfInspection>;

function openTestBook(t: TestContext, recognize: (uri: string) => Promise<Region[]>, inspectPdfPage?: InspectPdfPage, previews = new Set<string>()) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  for (const migration of migrations) sqlite.exec(migration.sql);
  sqlite.exec(`
    INSERT INTO documents (id,title,kind,page_count,created_at,updated_at) VALUES ('book','资料','images',2,1,1);
    INSERT INTO source_files (id,document_id,ordinal,original_name,local_uri,mime_type,byte_size)
      VALUES ('s1','book',1,'一.png','one.png','image/png',1), ('s2','book',2,'二.png','two.png','image/png',1);
    INSERT INTO document_pages (id,document_id,source_file_id,page_number,source_page_number)
      VALUES ('page-1','book','s1',1,1), ('page-2','book','s2',2,1);
  `);
  const database = {
    execAsync: async (sql: string) => sqlite.exec(sql),
    getFirstAsync: async (sql: string, ...parameters: SQLInputValue[]) => sqlite.prepare(sql).get(...parameters) ?? null,
    getAllAsync: async (sql: string, ...parameters: SQLInputValue[]) => sqlite.prepare(sql).all(...parameters),
    runAsync: async (sql: string, ...parameters: SQLInputValue[]) => sqlite.prepare(sql).run(...parameters),
  };
  if (inspectPdfPage) sqlite.exec(`
    UPDATE documents SET kind = 'pdf' WHERE id = 'book';
    UPDATE source_files SET local_uri = 'original.pdf', original_name = '原件.pdf', mime_type = 'application/pdf' WHERE id = 's1';
  `);
  Object.defineProperty(globalThis, Symbol.for('reader-playback-fixture'), { value: { database, recognize, inspectPdfPage, previews }, configurable: true });
  t.after(() => Reflect.deleteProperty(globalThis, Symbol.for('reader-playback-fixture')));
  return sqlite;
}

function region(text: string, y = 0.1): Region {
  return { text, x: 0.1, y, width: 0.5, height: 0.12, confidence: 0.99 };
}

const nextTurn = () => new Promise<void>(resolve => setImmediate(resolve));
const signal = () => new AbortController().signal;

test('PDF preparation excludes image labels, including previously recognized pages, while preserving scan text', async t => {
  let renders = 0;
  let ocrCalls = 0;
  const title = region('第一章 会计基础', 0.25);
  const body = region('会计以货币作为主要计量单位。', 0.45);
  const logo = { ...region('CPA', 0.05), confidence: 1 };
  const scanBody = { ...region('备考 CPA 需要学习会计知识。', 0.45), confidence: 0.5 };
  const sqlite = openTestBook(t, async uri => {
    ocrCalls++;
    return uri.endsWith('book-1.png') ? [logo, title, body, region('图中标识', 0.7)] : [logo, scanBody];
  }, async (_uri, index) => {
    renders++;
    return { blocks: index === 0 ? [title, body] : [], needsOcr: true };
  });
  sqlite.exec("UPDATE document_pages SET source_file_id = 's1', source_page_number = 2 WHERE id = 'page-2'");
  const load = (page: number) => readBookPlaybackPage('book', 'pdf', page, signal());
  function selected(lines: Awaited<ReturnType<typeof load>>) {
    const ids = pdfMainText(lines, []);
    return lines.filter(line => ids.has(line.id)).map(line => line.text);
  }
  const mixed = await load(1);
  assert.deepEqual(mixed.map(line => line.text), ['CPA', title.text, body.text, '图中标识']);
  assert.deepEqual(selected(mixed), [title.text, body.text]);
  assert.deepEqual(selected(await load(2)), [scanBody.text]);
  assert.equal(renders, 2);
  assert.equal(ocrCalls, 2);

  // The v1 cache contains coordinates but no origin, even for high-confidence OCR.
  sqlite.exec('UPDATE source_regions SET origin = NULL');
  const legacy = await load(1);
  assert.deepEqual(legacy.map(line => line.id), mixed.map(line => line.id));
  assert.deepEqual(selected(legacy), [title.text, body.text]);
  assert.deepEqual(selected(await load(1)), [title.text, body.text]);
  assert.equal(renders, 3);
  assert.equal(ocrCalls, 2);
  const logoLine = legacy[0];
  assert.ok(logoLine);
  await correctParagraph(logoLine.id, '这是手动校正的标题');
  assert.deepEqual(selected(await load(1)), ['这是手动校正的标题', title.text, body.text]);
});

test('a text-layer page number does not suppress scanned body text or an actual PDF title', async t => {
  const scan = region('这里是整页扫描正文。', 0.5);
  const number = { ...region('第 1 页', 0.94), height: 0.02 };
  const title = region('CPA', 0.15);
  openTestBook(t, async () => [scan], async () => ({ blocks: [title, number] }));
  const lines = await readBookPlaybackPage('book', 'pdf', 1, signal());
  const ids = pdfMainText(lines, []);
  assert.deepEqual(lines.filter(line => ids.has(line.id)).map(line => line.text), [title.text, scan.text]);
});

test('a PDF preview and playback OCR share one in-flight page render', { timeout: 3000 }, async t => {
  const inspection = Promise.withResolvers<PdfInspection>();
  const renderCalls: string[] = [];
  const ocrCalls: string[] = [];
  openTestBook(t, async uri => {
    ocrCalls.push(uri);
    return [region('扫描页正文')];
  }, async (uri, index, output) => {
    renderCalls.push(output);
    assert.equal(uri, 'original.pdf');
    assert.equal(index, 0);
    return inspection.promise;
  });
  const page = await getPage('book', 1);
  assert.ok(page);
  const preview = renderPdfPage('book', page);
  const playback = readBookPlaybackPage('book', 'pdf', 1, signal());
  await nextTurn();
  inspection.resolve({ blocks: [], needsOcr: true });
  const [image, paragraphs] = await Promise.all([preview, playback]);
  assert.deepEqual(renderCalls, [image.uri]);
  assert.deepEqual(ocrCalls, [image.uri]);
  assert.deepEqual(paragraphs.map(item => item.text), ['扫描页正文']);
});

test('playback reuses a finished preview with its text layer and renders again if the preview was evicted', async t => {
  const previews = new Set<string>();
  const renders: number[] = [];
  const scanned: string[] = [];
  const sqlite = openTestBook(t, async uri => {
    scanned.push(uri);
    return [region('扫描正文', 0.6)];
  }, async (_uri, index, output) => {
    renders.push(index);
    previews.add(output);
    return { blocks: [region('文字层标题')], needsOcr: index === 0 };
  }, previews);
  sqlite.exec("UPDATE document_pages SET source_file_id = 's1', source_page_number = 2 WHERE id = 'page-2'");
  const first = await getPdfPreview('book', 1);
  const second = await getPdfPreview('book', 2);
  previews.delete(second);
  const read = (page: number) => readBookPlaybackPage('book', 'pdf', page, signal());
  assert.deepEqual((await read(1)).map(item => item.text), ['文字层标题', '扫描正文']);
  assert.deepEqual((await read(2)).map(item => item.text), ['文字层标题']);
  assert.deepEqual(renders, [0, 1, 1]);
  assert.deepEqual(scanned, [first]);
});

test('concurrent PDF renders share a failure and later attempts render again', async t => {
  const inspection = Promise.withResolvers<PdfInspection>();
  const failure = new Error('无法渲染 PDF');
  let renderCount = 0;
  openTestBook(t, async () => [], async () => {
    renderCount++;
    return renderCount === 1 ? inspection.promise : { blocks: [region('重试成功')] };
  });
  const page = await getPage('book', 1);
  assert.ok(page);
  const preview = renderPdfPage('book', page);
  const other = renderPdfPage('book', page);
  const both = Promise.allSettled([preview, other]);
  inspection.reject(failure);
  assert.deepEqual(await both, [{ status: 'rejected', reason: failure }, { status: 'rejected', reason: failure }]);
  assert.equal((await renderPdfPage('book', page)).blocks[0]?.text, '重试成功');
  await renderPdfPage('book', page);
  assert.equal(renderCount, 3);
});

test('concurrent playback requests share recognition and aborting a waiting page never starts OCR', { timeout: 3000 }, async t => {
  const started = Promise.withResolvers<string>();
  const result = Promise.withResolvers<Region[]>();
  const calls: string[] = [];
  const sqlite = openTestBook(t, async uri => {
    calls.push(uri);
    started.resolve(uri);
    return result.promise;
  });
  const first = readBookPlaybackPage('book', 'images', 1, signal());
  const otherReader = readBookPlaybackPage('book', 'images', 1, signal());
  assert.equal(await started.promise, 'one.png');
  const controller = new AbortController();
  const cancelled = readBookPlaybackPage('book', 'images', 2, controller.signal);
  const rejected = assert.rejects(cancelled, { name: 'AbortError' });
  await nextTurn();
  controller.abort();
  await rejected;
  result.resolve([region('第一页')]);
  assert.deepEqual(await first, await otherReader);
  assert.deepEqual(calls, ['one.png']);
  assert.deepEqual(sqlite.prepare('SELECT page_id, attempt_count FROM import_tasks').all().map(row => ({ ...row })), [
    { page_id: 'page-1', attempt_count: 1 },
  ]);
});

test('cancelling a playback request leaves its current recognition available for reuse', { timeout: 3000 }, async t => {
  const started = Promise.withResolvers<void>();
  const result = Promise.withResolvers<Region[]>();
  const sqlite = openTestBook(t, async () => {
    started.resolve();
    return result.promise;
  });
  const controller = new AbortController();
  const playback = readBookPlaybackPage('book', 'images', 1, controller.signal);
  const cancelled = assert.rejects(playback, { name: 'AbortError' });
  await started.promise;
  controller.abort();
  await cancelled;
  const resumed = readBookPlaybackPage('book', 'images', 1, signal());
  result.resolve([region('已识别的第一页')]);

  assert.equal((await resumed)[0]?.text, '已识别的第一页');
  assert.equal(sqlite.prepare('SELECT attempt_count FROM import_tasks').get()?.attempt_count, 1);
});

test('cancelling the batch lets a shared playback request finish its current page', { timeout: 3000 }, async t => {
  const started = Promise.withResolvers<void>();
  const result = Promise.withResolvers<Region[]>();
  const sqlite = openTestBook(t, async () => {
    started.resolve();
    return result.promise;
  });
  await queueRecognition('book', 1, 2);
  const batch = runQueuedRecognition('book', 'images');
  await started.promise;
  const playback = readBookPlaybackPage('book', 'images', 1, signal());
  await nextTurn();
  await cancelQueuedRecognition('book');
  result.resolve([region('第一句')]);

  assert.equal((await playback)[0]?.text, '第一句');
  await batch;
  assert.deepEqual(sqlite.prepare('SELECT status FROM import_tasks ORDER BY page_id').all().map(row => row.status), ['completed', 'cancelled']);
});

test('playback uses an existing blank page or reports the exact unresolved page', async t => {
  const sqlite = openTestBook(t, async () => []);
  sqlite.exec("UPDATE document_pages SET status = 'blank', recognition_version = 1 WHERE id = 'page-1'");
  assert.deepEqual(await readBookPlaybackPage('book', 'images', 1, signal()), []);
  await assert.rejects(readBookPlaybackPage('book', 'images', 2, signal()), /第 2 页无法播放.*没有提取到文字/);
  await assert.rejects(readBookPlaybackPage('book', 'images', 3, signal()), /第 3 页无法播放.*找不到页面记录/);
});

test('only effective content changes bump the playback version and existing order is reused', async t => {
  let candidate = [region('第一句'), region('第二句', 0.5)];
  const sqlite = openTestBook(t, async () => candidate);
  const version = () => sqlite.prepare('SELECT value FROM settings WHERE key = ?').get('playback-content-version:book')?.value;
  const page = {
    id: 'page-1', page_number: 1, source_page_number: 1, local_uri: 'one.png', original_name: '一.png',
    status: 'recognized' as const, last_error: null,
  };
  const [first, second] = await readBookPlaybackPage('book', 'images', 1, signal());
  assert.ok(first && second);
  assert.equal(version(), undefined);
  await correctParagraph(first.id, '第一句');
  assert.equal(version(), undefined);
  await correctParagraph(first.id, '手动校正');
  assert.equal(version(), '1');
  await moveParagraph(page.id, first.id, -1);
  assert.equal(version(), '1');
  await moveParagraph(page.id, first.id, 1);
  assert.equal(version(), '2');
  await recognizePage('book', 'images', page, true);
  assert.equal(version(), '2');
  candidate = [region('第一句'), region('第二句重新识别', 0.5)];
  await recognizePage('book', 'images', page, true);
  assert.equal(version(), '3');
  const loaded = await readBookPlaybackPage('book', 'images', 1, signal());
  assert.deepEqual(loaded.map(({ id, text, revision }) => ({ id, text, revision })), [
    { id: second.id, text: '第二句重新识别', revision: 2 },
    { id: first.id, text: '手动校正', revision: 2 },
  ]);
});

test('OCR line spacing and reading order do not change punctuation pauses or invalidate unchanged speech', async t => {
  const firstRegion = { ...region('这段正文在版面上排满一行并且后面还有下文'), height: 0.026 };
  const secondRegion = { ...region('接在这一行继续。', 0.135), width: 0.4, height: 0.026 };
  let candidates = [firstRegion, secondRegion];
  const sqlite = openTestBook(t, async () => candidates);
  const load = () => readBookPlaybackPage('book', 'images', 1, signal());
  const version = () => sqlite.prepare('SELECT value FROM settings WHERE key = ?').get('playback-content-version:book')?.value;
  const [first, second] = await load();
  assert.ok(first && second);
  const tails = async () => (await load()).map(({ text }) => speechTailMs(speechSegments(text, 100).at(-1)!.boundary));
  const fullStop = speechTailMs('sentence');
  assert.deepEqual(await tails(), [0, fullStop]);
  await moveParagraph(first.pageId, second.id, -1);
  assert.deepEqual(await tails(), [fullStop, 0]);
  await moveParagraph(first.pageId, second.id, 1);
  assert.equal(version(), '2');

  const page = await getPage('book', 1);
  assert.ok(page);
  candidates = [firstRegion, { ...secondRegion, y: 0.17 }];
  await recognizePage('book', 'images', page, true);
  const spaced = await load();
  assert.deepEqual(spaced.map(({ id, revision }) => [id, revision]), [[first.id, first.revision], [second.id, second.revision]]);
  assert.deepEqual(await tails(), [0, fullStop]);
  assert.equal(version(), '2');
});

test('mixed PDF pages keep short OCR options, numbered items and identifiers while skipping the logo', async t => {
  const question = '下列哪些项目属于流动资产？';
  const answers = ['A. 现金', 'B. 银行存款', 'C. 固定资产', 'D. 应收账款', '1. 资产', '2. 负债', '编号：123456'];
  const texts = ['CPA', ...answers, '图中标识'];
  openTestBook(t, async () => texts.map((text, i) => ({
    ...region(text, i ? 0.18 + i * 0.06 : 0.04), height: 0.024,
  })), async () => ({ blocks: [{ ...region(question, 0.15), height: 0.024 }], needsOcr: true }));
  const rows = await readBookPlaybackPage('book', 'pdf', 1, signal());
  assert.deepEqual(rows.map(row => row.text), ['CPA', question, ...answers, '图中标识']);
  const keep = pdfMainText(rows, []);
  const body = rows.filter(row => keep.has(row.id));
  assert.deepEqual(body.map(row => row.text), [question, ...answers]);
  assert.deepEqual(bodyParagraphs(body, '试题', 'pdf').map(row => row.text), [question, ...answers]);
});
