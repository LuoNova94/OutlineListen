import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  PlaybackPagesPendingError,
  selectPlaybackScope,
  type PlaybackPage,
  type PlaybackParagraph,
} from '../src/domain/playback/scope.ts';

function page(pageNumber: number, status: PlaybackPage['status'] = 'recognized'): PlaybackPage {
  return { id: `page-${pageNumber}`, pageNumber, status };
}

function paragraph(id: string, pageNumber: number, chapterId?: string): PlaybackParagraph {
  return { id, pageId: `page-${pageNumber}`, pageNumber, chapterId, kind: 'paragraph', text: id, revision: 1 };
}

function pendingPages(expected: number[]) {
  return (error: unknown) => {
    assert.ok(error instanceof PlaybackPagesPendingError);
    assert.deepEqual(error.pageNumbers, expected);
    return true;
  };
}

test('current page and paragraph selection keep the confirmed order', () => {
  const second = paragraph('second', 2);
  const first = paragraph('first', 2);
  const paragraphs = [paragraph('unrelated', 1), second, first];
  const pages = [page(1, 'pending'), page(2)];

  assert.deepEqual(selectPlaybackScope(paragraphs, pages, { kind: 'page', pageId: 'page-2' }), [second, first]);
  assert.deepEqual(selectPlaybackScope(paragraphs, pages, { kind: 'paragraph', paragraphId: 'first' }), [first]);
  assert.throws(() => selectPlaybackScope(paragraphs, pages, { kind: 'page', pageId: 'page-1' }), pendingPages([1]));
});

test('custom scope includes both ends across pages and identified blank pages', () => {
  const a = paragraph('A', 1);
  const b = paragraph('B', 3);
  const paragraphs = [paragraph('before', 1), a, b, paragraph('after', 3)];
  const custom = { kind: 'custom', startParagraphId: 'A', endParagraphId: 'B' } as const;

  assert.deepEqual(selectPlaybackScope(paragraphs, [page(1), page(2, 'blank'), page(3)], custom), [a, b]);
  assert.deepEqual(selectPlaybackScope(paragraphs, [page(1), page(2, 'blank'), page(3)], {
    kind: 'page', pageId: 'page-2',
  }), []);
  assert.throws(() => selectPlaybackScope(paragraphs, [page(1), page(2, 'failed'), page(3)], custom), pendingPages([2]));
  assert.throws(() => selectPlaybackScope(paragraphs, [page(1), page(3)], custom), pendingPages([2]));
  assert.throws(() => selectPlaybackScope(paragraphs, [page(1), page(2, 'blank'), page(3)], {
    kind: 'custom', startParagraphId: 'B', endParagraphId: 'A',
  }), /起点/);
});

test('whole-book start only needs pages between the starting paragraph and the end', () => {
  const start = paragraph('start', 2);
  const end = paragraph('end', 3);
  const pages = [page(1, 'pending'), page(2), page(3)];

  assert.deepEqual(selectPlaybackScope([start, end], pages, { kind: 'book', startParagraphId: 'start' }), [start, end]);
  assert.deepEqual(selectPlaybackScope([start, end], pages, { kind: 'book', startPage: 3 }), [end]);
  assert.throws(() => selectPlaybackScope([start, end], pages, { kind: 'book', startPage: 3, startParagraphId: 'start' }), /重新选择/);
  assert.throws(() => selectPlaybackScope([start, end], pages, { kind: 'book' }), pendingPages([1]));
  assert.throws(() => selectPlaybackScope([start], pages, { kind: 'book', startParagraphId: 'start' }), pendingPages([3]));
});

test('chapter membership distinguishes multiple chapters on the same recognized page', () => {
  const p1 = paragraph('p1', 1, 'chapter-a');
  const p2 = paragraph('p2', 1, 'chapter-a-1');
  const p3 = paragraph('p3', 1, 'chapter-b');

  assert.deepEqual(selectPlaybackScope([p1, p2, p3], [page(1)], {
    kind: 'chapter', chapterId: 'chapter-a', chapterIds: ['chapter-a-1'],
    pageRange: { start: 1, end: 1, sharesBoundaryPage: true },
  }), [p1, p2]);
});

test('page-based chapters honor their bounds and reject unresolved same-page boundaries', () => {
  const a = paragraph('a', 1, 'chapter-a');
  const b = paragraph('b', 2);
  const c = paragraph('c', 3);
  const paragraphs = [a, b, c];
  const pages = [page(1), page(2), page(3)];

  assert.deepEqual(selectPlaybackScope(paragraphs, pages, {
    kind: 'chapter', chapterId: 'chapter-a', pageRange: { start: 1, end: 2 },
  }), [a, b]);
  assert.throws(() => selectPlaybackScope(paragraphs, pages, {
    kind: 'chapter', chapterId: 'chapter-a', pageRange: { start: 2, end: 2, sharesBoundaryPage: true },
  }), /同一页/);
  assert.throws(() => selectPlaybackScope(paragraphs, [page(1), page(2, 'processing'), page(3)], {
    kind: 'chapter', chapterId: 'chapter-a', pageRange: { start: 2, end: 2, sharesBoundaryPage: true },
  }), pendingPages([2]));
});
