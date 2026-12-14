export interface PlaybackParagraph {
  id: string;
  pageId: string;
  pageNumber: number;
  chapterId?: string | null;
  kind: string;
  text: string;
  revision: number;
  /** Speech-only text differs from the persisted paragraph (labels or wrapped rows). */
  derivedText?: boolean;
}

export type PlaybackParagraphWithLayout = PlaybackParagraph & {
  sourceRegionId?: string | null;
  sourceOrigin?: 'pdf' | 'ocr' | null;
  isCorrected?: number;
  sourceX: number | null;
  sourceY: number | null;
  sourceWidth: number | null;
  sourceHeight: number | null;
};

export interface PlaybackPage {
  id: string;
  pageNumber: number;
  status: 'pending' | 'processing' | 'recognized' | 'blank' | 'failed';
}

interface PageRange {
  start: number;
  end: number;
}

export type BookScope = { kind: 'book'; startPage?: number; startParagraphId?: string };

export type PlaybackScope =
  | BookScope
  | { kind: 'page'; pageId: string }
  | { kind: 'chapter'; chapterId: string; chapterIds?: readonly string[]; pageRange?: PageRange & { sharesBoundaryPage?: boolean } }
  | { kind: 'paragraph'; paragraphId: string }
  | { kind: 'custom'; startParagraphId: string; endParagraphId: string };

export class PlaybackPagesPendingError extends Error {
  readonly pageNumbers: readonly number[];

  constructor(pageNumbers: readonly number[]) {
    const firstPages = pageNumbers.slice(0, 3).join('、');
    const summary = pageNumbers.length > 3 ? `第 ${firstPages} 页等 ${pageNumbers.length} 页` : `第 ${firstPages} 页`;
    super(`${summary}尚未准备好，请先识别这些页面。`);
    this.name = 'PlaybackPagesPendingError';
    this.pageNumbers = pageNumbers;
  }
}

export function selectPlaybackScope<Paragraph extends PlaybackParagraph>(
  paragraphs: readonly Paragraph[],
  pages: readonly PlaybackPage[],
  scope: PlaybackScope,
): Paragraph[] {
  let selected: readonly Paragraph[];
  let range: PageRange;
  let unresolvedChapterBoundary = false;

  function paragraphIndex(id: string): number {
    const index = paragraphs.findIndex((paragraph) => paragraph.id === id);
    if (index < 0) throw new Error('找不到指定段落，请重新选择。');
    return index;
  }

  function rangeFor(selection: readonly Paragraph[]): PageRange {
    const start = selection[0]?.pageNumber;
    const end = selection.at(-1)?.pageNumber;
    if (start === undefined || end === undefined) throw new Error('所选范围没有可朗读段落。');
    return { start, end };
  }

  switch (scope.kind) {
    case 'book': {
      const start = scope.startParagraphId === undefined ? undefined : paragraphIndex(scope.startParagraphId);
      const page = scope.startPage ?? (start === undefined ? 1 : paragraphs[start]!.pageNumber);
      if (start !== undefined && paragraphs[start]!.pageNumber !== page) throw new Error('起读段落已变更，请重新选择。');
      selected = start === undefined ? paragraphs.filter(item => item.pageNumber >= page) : paragraphs.slice(start);
      range = {
        start: page,
        end: pages.reduce((last, page) => Math.max(last, page.pageNumber), paragraphs.at(-1)?.pageNumber ?? 1),
      };
      break;
    }
    case 'page': {
      selected = paragraphs.filter((paragraph) => paragraph.pageId === scope.pageId);
      const number = pages.find((page) => page.id === scope.pageId)?.pageNumber ?? selected[0]?.pageNumber;
      if (number === undefined) throw new Error('找不到指定页面，请重新选择。');
      range = { start: number, end: number };
      break;
    }
    case 'paragraph': {
      const index = paragraphIndex(scope.paragraphId);
      selected = paragraphs.slice(index, index + 1);
      range = rangeFor(selected);
      break;
    }
    case 'custom': {
      const start = paragraphIndex(scope.startParagraphId);
      const end = paragraphIndex(scope.endParagraphId);
      if (start > end) throw new Error('复读起点必须在终点之前或为同一段落。');
      selected = paragraphs.slice(start, end + 1);
      range = rangeFor(selected);
      break;
    }
    case 'chapter': {
      const chapterIds = new Set([scope.chapterId, ...(scope.chapterIds ?? [])]);
      const chapterPages = scope.pageRange;
      const candidates = chapterPages === undefined ? paragraphs : paragraphs.filter((paragraph) =>
        paragraph.pageNumber >= chapterPages.start && paragraph.pageNumber <= chapterPages.end,
      );
      const includesWholePages = chapterPages !== undefined && !chapterPages.sharesBoundaryPage;
      selected = candidates.filter((paragraph) => paragraph.chapterId == null
        ? includesWholePages
        : chapterIds.has(paragraph.chapterId));
      unresolvedChapterBoundary = chapterPages?.sharesBoundaryPage === true
        && (selected.length === 0 || candidates.some((paragraph) => paragraph.chapterId == null));
      range = chapterPages ?? rangeFor(selected);
      break;
    }
  }

  if (!Number.isSafeInteger(range.start) || !Number.isSafeInteger(range.end) || range.start < 1 || range.end < range.start) {
    throw new Error('播放范围的页码无效，请重新选择。');
  }

  const pagesByNumber = new Map(pages.map((page) => [page.pageNumber, page]));
  const paragraphPageIds = new Set(paragraphs.map((paragraph) => paragraph.pageId));
  const pending: number[] = [];
  for (let number = range.start; number <= range.end; number += 1) {
    const page = pagesByNumber.get(number);
    if (page?.status === 'blank') continue;
    if (page?.status !== 'recognized' || !paragraphPageIds.has(page.id)) pending.push(number);
  }
  if (pending.length) throw new PlaybackPagesPendingError(pending);
  if (unresolvedChapterBoundary) throw new Error('此章节与其他章节共用同一页，请选择段落起止位置。');
  return selected.filter((paragraph) => pagesByNumber.get(paragraph.pageNumber)?.status === 'recognized');
}
