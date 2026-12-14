import test from 'node:test';
import assert from 'node:assert/strict';
import { bookTurns } from '../src/domain/playback/book-turns.ts';

test('whole-book playback yields speech from the first page before opening the next page', async () => {
  const requested: number[] = [];
  const turns = bookTurns(3, 1, async page => {
    requested.push(page);
    return page === 2 ? [] : [`page-${page}`];
  }, new AbortController().signal);
  assert.deepEqual((await turns.next()).value, { paragraph: 'page-1', round: 1 });
  assert.deepEqual(requested, [1]);
  assert.deepEqual((await turns.next()).value, { paragraph: 'page-3', round: 1 });
  assert.deepEqual(requested, [1, 2, 3]);
  assert.equal((await turns.next()).done, true);
});

test('replays the recognized paragraphs in order without re-reading pages', async () => {
  const requested: number[] = [];
  const result = [];
  for await (const turn of bookTurns(2, 2, async page => {
    requested.push(page);
    return [page];
  }, new AbortController().signal)) result.push(turn);
  assert.deepEqual(result, [
    { paragraph: 1, round: 1 }, { paragraph: 2, round: 1 },
    { paragraph: 1, round: 2 }, { paragraph: 2, round: 2 },
  ]);
  assert.deepEqual(requested, [1, 2]);
});

test('stops at an unreadable page and never opens later pages', async () => {
  const requested: number[] = [];
  const turns = bookTurns(3, 1, async page => {
    requested.push(page);
    if (page === 2) throw new Error('第 2 页识别失败');
    return [page];
  }, new AbortController().signal);
  await turns.next();
  await assert.rejects(turns.next(), /第 2 页/);
  assert.deepEqual(requested, [1, 2]);
});

test('can prepare only the remaining part of a one-pass book when switching voices', async () => {
  const requested: number[] = [];
  const turns = bookTurns(5, 1, async page => {
    requested.push(page);
    return [page];
  }, new AbortController().signal, 4);
  assert.deepEqual((await turns.next()).value, { paragraph: 4, round: 1 });
  assert.deepEqual((await turns.next()).value, { paragraph: 5, round: 1 });
  assert.equal((await turns.next()).done, true);
  assert.deepEqual(requested, [4, 5]);
});
