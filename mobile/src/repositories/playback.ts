import { uuid } from 'expo';
import type { PlaybackStatus } from '../../modules/outline-native';
import { openAppDatabase, withAppTransaction } from '@/database';
import type { PreparedParagraph, PlaybackClip } from '@/domain/playback/prepared-queue';
import { bookTurns } from '@/domain/playback/book-turns';
import { fromFirstBody, needsCoverCheck } from '@/domain/playback/body-start';
import { bodyParagraphs } from '@/domain/playback/body-reading';
import { clipsForTurn, paragraphTurns } from '@/domain/playback/paragraph-turns';
import { hasRunningMarginCandidate, pdfMainText } from '@/domain/playback/pdf-main-text';
import { selectPlaybackScope, type PlaybackPage, type PlaybackParagraph, type PlaybackParagraphWithLayout, type PlaybackScope } from '@/domain/playback/scope';
import { prepareParagraph, resolveSpeechVoice, type VoiceGender } from './audio';
import { hasSpeechText } from '@/services/tts/segments';
import { getSetting, setSetting } from './settings';
import { inspectPdf, readBookPlaybackPage, readPlaybackParagraphs } from './reader';
import type { DocumentKind } from './library';

export type PlaybackSelection = { documentId: string; title: string; scope: PlaybackScope };
export type { VoiceGender } from './audio';
export type ListenOptions = { rate: number; rounds: number | null; voice: VoiceGender; readCode: boolean };
const defaultOptions: ListenOptions = { rate: 1, rounds: 1, voice: 'female', readCode: false };

function continuousOptions({ rate, rounds, voice, readCode }: ListenOptions): ListenOptions {
  return { rate, rounds, voice: voice === 'male' ? 'male' : 'female', readCode };
}

export async function getListenOptions() {
  return continuousOptions(await getSetting('listen-options', defaultOptions));
}

export function saveListenOptions(options: ListenOptions) {
  return setSetting('listen-options', continuousOptions(options));
}

export type RecentPlayback = { selection: PlaybackSelection; options: ListenOptions; pageNumber?: number; phase?: string };

export async function loadRecentSelection(documentId?: string): Promise<RecentPlayback | null> {
  const deviceKey = documentId ? `playback-plan:${documentId}` : 'recent-playback';
  const recent = await getSetting<RecentPlayback | null>(deviceKey, null);
  if (!recent) return null;
  const db = await openAppDatabase();
  const current = await db.getFirstAsync<{ title: string; pageNumber: number | null; phase: string | null }>(`
    SELECT d.title, page.page_number AS pageNumber, r.phase
    FROM documents d LEFT JOIN playback_records r ON r.document_id = d.id
    LEFT JOIN document_pages page ON page.id = r.page_id WHERE d.id = ?
  `, recent.selection.documentId);
  return current ? { ...recent, options: continuousOptions(recent.options), selection: { ...recent.selection, title: current.title }, pageNumber: current.pageNumber ?? undefined, phase: current.phase ?? undefined } : null;
}

export async function chapterScope(documentId: string, chapterId: string): Promise<PlaybackScope> {
  const db = await openAppDatabase();
  const chapters = await db.getAllAsync<{ id: string; depth: number; page: number }>(`
    SELECT c.id, c.depth, p.page_number AS page FROM chapters c JOIN document_pages p ON p.id = c.page_id
    WHERE c.document_id = ? ORDER BY c.sort_order, c.id
  `, documentId);
  const index = chapters.findIndex(chapter => chapter.id === chapterId);
  const chapter = chapters[index];
  if (!chapter) throw new Error('找不到该章节');
  const overview = await db.getFirstAsync<{ kind: string; page_count: number }>('SELECT kind, page_count FROM documents WHERE id = ?', documentId);
  const subsequent = chapters.slice(index + 1);
  const boundary = subsequent.findIndex(item => item.depth <= chapter.depth);
  const descendants = boundary < 0 ? subsequent : subsequent.slice(0, boundary);
  if (overview?.kind === 'markdown') return { kind: 'chapter', chapterId, chapterIds: descendants.map(item => item.id) };
  const previous = chapters[index - 1];
  const next = boundary < 0 ? undefined : subsequent[boundary];
  return {
    kind: 'chapter', chapterId,
    pageRange: {
      start: chapter.page,
      end: next ? Math.max(chapter.page, next.page - 1) : overview?.page_count ?? chapter.page,
      sharesBoundaryPage: previous?.page === chapter.page || next?.page === chapter.page,
    },
  };
}

async function selectedParagraphs(selection: PlaybackSelection) {
  const db = await openAppDatabase();
  const pages = await db.getAllAsync<PlaybackPage>(`
    SELECT id, page_number AS pageNumber, status FROM document_pages WHERE document_id = ? ORDER BY page_number
  `, selection.documentId);
  const paragraphs = await readPlaybackParagraphs(db, selection.documentId);
  return selectPlaybackScope(paragraphs, pages, selection.scope);
}

async function openBookForPlayback(documentId: string) {
  const db = await openAppDatabase();
  const book = await db.getFirstAsync<{ kind: DocumentKind; page_count: number }>(
    'SELECT kind, page_count FROM documents WHERE id = ?', documentId,
  );
  if (!book) throw new Error('这份资料已删除或找不到。');
  const pageCount = book.kind === 'pdf' && !book.page_count ? await inspectPdf(documentId) : book.page_count;
  if (!pageCount) throw new Error('这份资料没有可以播放的页面。');
  return { kind: book.kind, pageCount };
}

function* selectionTurns(paragraphs: PlaybackParagraph[], rounds: number | null) {
  for (const { index, round } of paragraphTurns(paragraphs.length, rounds)) {
    const paragraph = paragraphs[index];
    if (paragraph) yield { paragraph, round };
  }
}

export type PlaybackBatch = { paragraph?: PlaybackParagraph; clips: PlaybackClip[]; isFinal: boolean };
type PlaybackStart = Pick<PlaybackAnchor, 'paragraphId' | 'pageNumber'>;

function paragraphPreparationError(paragraph: PlaybackParagraph, cause: unknown): Error {
  const detail = cause instanceof Error ? cause.message : String(cause);
  if (!detail.includes('这段文字未能合成朗读')) {
    return new Error(`第 ${paragraph.pageNumber} 页的朗读音频准备失败。${detail}`, { cause });
  }

  const limit = 40;
  const characters = Array.from(paragraph.text.replace(/[\p{Cc}\p{Cf}\p{Cs}\s]+/gu, ' ').trim());
  const excerpt = characters.slice(0, limit).join('') + (characters.length > limit ? '…' : '');
  const message = `第 ${paragraph.pageNumber} 页有一段文字无法朗读。请前往该页核对文字。`;
  return new Error(excerpt ? `${message}片段「${excerpt}」` : message, { cause });
}

function readableLines(paragraphs: PlaybackParagraphWithLayout[], readCode: boolean, mainText?: ReadonlySet<string>) {
  return paragraphs.filter(item => (mainText?.has(item.id) ?? true)
    && item.kind !== 'other' && (readCode || item.kind !== 'code') && hasSpeechText(item.text));
}

// The picker needs original row IDs, even when narration would join two lines.
export async function bookStartChoices(
  book: { id: string; title: string; kind: DocumentKind }, page: number, signal: AbortSignal,
) {
  const [rows, options] = await Promise.all([
    readBookPlaybackPage(book.id, book.kind, page, signal), getListenOptions(),
  ]);
  const main = book.kind === 'pdf' ? pdfMainText(rows, []) : undefined;
  return bodyParagraphs(readableLines(rows, options.readCode, main), book.title, book.kind, false)
    .filter(row => hasSpeechText(row.text)).map(({ id, text }) => ({ id, text }));
}

export async function planSelection(selection: PlaybackSelection, options: ListenOptions, signal: AbortSignal, from?: PlaybackStart) {
  const { documentId, scope } = selection;
  const bodyOnly = scope.kind === 'book' || scope.kind === 'chapter' || scope.kind === 'page';
  const document = bodyOnly ? await openBookForPlayback(documentId) : undefined;
  const book = scope.kind === 'book' ? document : undefined;
  const startId = scope.kind === 'book' ? scope.startParagraphId : undefined;
  let startPage = scope.kind === 'book' ? scope.startPage : undefined;
  if (startId && startPage === undefined) {
    const db = await openAppDatabase();
    const result = await db.getFirstAsync<{ page: number }>(`
      SELECT d.page_number AS page FROM paragraphs p JOIN document_pages d ON p.page_id = d.id
      WHERE p.document_id = ? AND p.id = ? AND p.is_active = 1
    `, documentId, startId);
    if (!result) throw new Error('起读段落已变更，请重新选择。');
    startPage = result.page;
  }
  const firstAllowed = startPage ?? 1;
  if (book && (!Number.isSafeInteger(firstAllowed) || firstAllowed < 1 || firstAllowed > book.pageCount)) {
    throw new Error('起读页码无效，请重新选择。');
  }
  const resumeAt = book && from && from.pageNumber >= firstAllowed && from.pageNumber <= book.pageCount ? from : undefined;

  function narration(lines: PlaybackParagraphWithLayout[], start?: string): PlaybackParagraph[] {
    const read = (rows: PlaybackParagraphWithLayout[]) => document
      ? bodyParagraphs(rows, selection.title, document.kind).filter(row => hasSpeechText(row.text)) : rows;
    const paragraphs = read(lines);
    if (!start) return paragraphs;
    // Reconstruct a continuation before seeking. An old checkpoint may be
    // inside a newly joined sentence or on a title that is no longer read.
    const index = paragraphs.findIndex(row => row.id === start);
    if (index >= 0) return paragraphs.slice(index);
    const source = lines.findIndex(line => line.id === start);
    return source > 0 ? read(lines.slice(source)) : paragraphs;
  }

  const selected = book ? [] : narration(readableLines(await selectedParagraphs(selection), options.readCode), from?.paragraphId);
  if (!book && !selected.length) throw new Error('当前范围内没有可朗读的内容');
  const firstPage = selected[0]?.pageNumber ?? resumeAt?.pageNumber ?? firstAllowed;
  const lastPage = book?.pageCount ?? selected.at(-1)?.pageNumber ?? firstPage;

  const version = bodyOnly ? await getSetting<number>(`playback-content-version:${documentId}`, 0) : 0;
  // A correction on a continuation row can change the audio of an earlier row.
  const suffix = bodyOnly ? `:body-v2-${version}` : '';
  const reader = await resolveSpeechVoice(options.voice);
  const profile = reader.profile + suffix;
  const previousProfile = reader.previous ? reader.previous + suffix : undefined;
  const contentKey = book
    ? ['entire-book', book.pageCount, options.readCode, selection.title, ...(book.kind === 'pdf' ? ['pdf-main-text-v3'] : []),
      ...(startPage === undefined ? [] : [startPage, startId])]
    : selected.map(({ id, revision, derivedText, text }) => [id, revision, derivedText ? text : null]);
  const key = `${profile}:${uuid.v5(JSON.stringify([
    documentId, contentKey, options.rounds, from?.paragraphId,
  ]), '29ab2249-d692-469e-90e2-40d63c05ff2f')}`;

  async function* prepareTurns(onPage?: (page: number) => void): AsyncGenerator<PlaybackBatch> {
    let atOpening = !resumeAt && firstAllowed === 1 && !startId;
    function readablePage(page: number, readable: PlaybackParagraphWithLayout[], following?: PlaybackParagraphWithLayout[]) {
      // Cut before joining wrapped lines. The first words of the selected
      // row must never be merged into a paragraph before the requested start.
      if (page === firstAllowed && startId) {
        const index = readable.findIndex(row => row.id === startId);
        if (index < 0) throw new Error(`第 ${page} 页的起读段落已变更，请重新选择。`);
        readable = readable.slice(index);
      }
      const lines = atOpening && book ? fromFirstBody(readable, selection.title, book.kind, book.pageCount, following) : readable;
      const body = narration(lines, page === firstPage ? resumeAt?.paragraphId : undefined);
      if (body.length) atOpening = false;
      return body;
    }

    // Keep one following page for identifying running headers and footers.
    // Report recognition failures in page order, including failures found by lookahead.
    type PageRead = { paragraphs: PlaybackParagraphWithLayout[] } | { error: unknown };
    let previous: PlaybackParagraphWithLayout[] = [];
    let next: Promise<PageRead> | undefined;
    async function readPdfPage(page: number): Promise<PageRead> {
      try {
        return { paragraphs: await readBookPlaybackPage(documentId, 'pdf', page, signal) };
      } catch (error) {
        return { error };
      }
    }
    const turns = book
      ? bookTurns(book.pageCount, options.rounds, async page => {
        // bookTurns only requests the next page after every clip on the
        // previous page has been consumed. Speculative OCR never advances it.
        onPage?.(page);
        if (book.kind !== 'pdf') {
          return readablePage(page, readableLines(await readBookPlaybackPage(documentId, book.kind, page, signal), options.readCode));
        }
        const current = await (next ?? readPdfPage(page));
        next = undefined;
        if ('error' in current) throw current.error;
        const nearby = [previous];
        if (page < book.pageCount && !signal.aborted && hasRunningMarginCandidate(current.paragraphs)) {
          next = readPdfPage(page + 1);
          const following = await next;
          if ('paragraphs' in following) nearby.push(following.paragraphs);
        }
        const mainText = pdfMainText(current.paragraphs, nearby);
        if (page === firstAllowed && startId) mainText.add(startId);
        previous = current.paragraphs;
        const readable = readableLines(current.paragraphs, options.readCode, mainText);
        if (atOpening && page < book.pageCount && !signal.aborted && needsCoverCheck(readable)) {
          next ??= readPdfPage(page + 1);
          const following = await next;
          if ('paragraphs' in following) return readablePage(page, readable, following.paragraphs);
        }
        return readablePage(page, readable);
      }, signal, firstPage)
      : selectionTurns(selected, options.rounds);
    const generated = (options.rounds ?? 1) > 1 ? new Map<string, PreparedParagraph>() : undefined;
    let selectedPage = 0;
    for await (const { paragraph, round } of turns) {
      if (signal.aborted) return;
      if (!book && round === 1 && selectedPage !== paragraph.pageNumber) {
        selectedPage = paragraph.pageNumber;
        onPage?.(selectedPage);
      }
      let audio = generated?.get(paragraph.id);
      if (!audio) {
        try {
          audio = await prepareParagraph(paragraph, reader, signal);
        } catch (error) {
          if (signal.aborted) return;
          throw paragraphPreparationError(paragraph, error);
        }
        generated?.set(paragraph.id, audio);
      }
      if (signal.aborted) return;
      yield { paragraph, clips: clipsForTurn(audio, { round }), isFinal: false };
      // Prioritize the first playable paragraph. Overlap at most one page of
      // recognition with the remaining speech, keeping errors in reading order.
      if (!next && !signal.aborted && round === 1 && book?.kind === 'pdf' && paragraph.pageNumber < book.pageCount) {
        next = readPdfPage(paragraph.pageNumber + 1);
      }
    }
    if (!signal.aborted) yield { clips: [], isFinal: true };
  }

  return {
    key, profile, previousProfile, selection, options, firstPage, lastPage,
    pageCount: book?.pageCount, paragraphCount: book ? undefined : selected.length, prepareTurns,
  };
}

export type PlaybackPlan = Awaited<ReturnType<typeof planSelection>>;

export type PlaybackAnchor = {
  paragraphId: string;
  pageNumber: number;
  synthesisKey: string;
  textRevision: number | null;
  clipIndex: number;
  positionMs: number;
  round: number;
  phase: string;
};

export async function loadPlaybackAnchor(selection: PlaybackSelection): Promise<PlaybackAnchor | null> {
  const saved = await getSetting<RecentPlayback | null>(`playback-plan:${selection.documentId}`, null);
  if (!saved || JSON.stringify(saved.selection.scope) !== JSON.stringify(selection.scope)) return null;
  const db = await openAppDatabase();
  return db.getFirstAsync<PlaybackAnchor>(`
    SELECT r.paragraph_id AS paragraphId, page.page_number AS pageNumber, coalesce(r.synthesis_key, '') AS synthesisKey,
      r.text_revision AS textRevision, coalesce(r.clip_index, 0) AS clipIndex,
      r.position_ms AS positionMs, r.repeat_current AS round, r.phase
    FROM playback_records r JOIN paragraphs p ON p.id = r.paragraph_id
    JOIN document_pages page ON page.id = p.page_id
    WHERE r.document_id = ? AND p.is_active = 1 AND r.phase <> 'completed'
  `, selection.documentId);
}

export async function rememberSelection(selection: PlaybackSelection, options: ListenOptions) {
  const value = { selection, options: continuousOptions(options) };
  const db = await openAppDatabase();
  await withAppTransaction(db, async tx => {
    for (const key of ['recent-playback', `playback-plan:${selection.documentId}`]) {
      await tx.runAsync(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
        key, JSON.stringify(value),
      );
    }
  });
}

export async function savePlaybackProgress(plan: PlaybackPlan & { paragraphs: readonly PlaybackParagraph[] }, clips: readonly PlaybackClip[], status: PlaybackStatus) {
  if (status.state === 'idle' || status.state === 'error') return;
  const index = Math.min(status.index, clips.length - 1);
  const clip = clips[index];
  const paragraph = plan.paragraphs.find(item => item.id === clip?.paragraphId);
  if (!clip || !paragraph) return;
  const { scope, documentId } = plan.selection;
  const { rate, rounds } = plan.options;
  const phase = status.state === 'completed' ? 'completed'
    : status.state === 'buffering' ? 'buffering'
    : 'audio';
  const position = Math.max(0, Math.round(status.positionMs));
  let firstClip = index;
  while (firstClip > 0 && clips[firstClip - 1]?.paragraphId === paragraph.id && clips[firstClip - 1]?.round === clip.round) firstClip--;
  const fields = {
    $document: documentId,
    $chapter: paragraph.chapterId ?? null,
    $page: paragraph.pageId,
    $paragraph: paragraph.id,
    $revision: paragraph.revision,
    $key: plan.key,
    $clip: index - firstClip,
    $position: position,
    $speed: rate,
    $scope: scope.kind,
    $scopeChapter: scope.kind === 'chapter' ? scope.chapterId : null,
    $scopePage: scope.kind === 'page' ? scope.pageId : null,
    $start: scope.kind === 'custom' ? scope.startParagraphId : scope.kind === 'paragraph' ? scope.paragraphId : null,
    $end: scope.kind === 'custom' ? scope.endParagraphId : null,
    $total: rounds,
    $round: rounds === null ? status.cycle ?? 1 : clip.round,
    $phase: phase,
    $time: Date.now(),
  };
  const db = await openAppDatabase();
  await withAppTransaction(db, tx => tx.runAsync(`
    INSERT INTO playback_records (
      document_id, chapter_id, page_id, paragraph_id, text_revision, synthesis_key, clip_index,
      position_ms, speed, scope_kind, scope_chapter_id, scope_page_id, start_paragraph_id, end_paragraph_id,
      repeat_total, repeat_current, recitation_enabled, pause_ms, remaining_pause_ms, phase, updated_at
    ) VALUES (
      $document, $chapter, $page, $paragraph, $revision, $key, $clip,
      $position, $speed, $scope, $scopeChapter, $scopePage, $start, $end,
      $total, $round, 0, 0, 0, $phase, $time
    )
    ON CONFLICT(document_id) DO UPDATE SET
      chapter_id=excluded.chapter_id, page_id=excluded.page_id, paragraph_id=excluded.paragraph_id,
      text_revision=excluded.text_revision, synthesis_key=excluded.synthesis_key, clip_index=excluded.clip_index,
      position_ms=excluded.position_ms, speed=excluded.speed, scope_kind=excluded.scope_kind,
      scope_chapter_id=excluded.scope_chapter_id, scope_page_id=excluded.scope_page_id,
      start_paragraph_id=excluded.start_paragraph_id, end_paragraph_id=excluded.end_paragraph_id,
      repeat_total=excluded.repeat_total, repeat_current=excluded.repeat_current,
      recitation_enabled=excluded.recitation_enabled, pause_ms=excluded.pause_ms, remaining_pause_ms=excluded.remaining_pause_ms,
      phase=excluded.phase, updated_at=excluded.updated_at
  `, fields));
}
