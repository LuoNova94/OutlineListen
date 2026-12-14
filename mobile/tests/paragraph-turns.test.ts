import test from 'node:test';
import assert from 'node:assert/strict';
import { paragraphTurns, clipsForTurn } from '../src/domain/playback/paragraph-turns.ts';

test('preparing a chapter incrementally preserves paragraph order and adds only speech', () => {
  const turns = [...paragraphTurns(2, 2)];
  assert.deepEqual(turns.map(turn => [turn.index, turn.round, turn.isFinal]), [
    [0, 1, false], [1, 1, false], [0, 2, false], [1, 2, true],
  ]);
  const paragraph = { id: 'p', uris: ['one', 'two'] };
  assert.deepEqual(clipsForTurn(paragraph, turns[0]!).map(clip => clip.uri), ['one', 'two']);
  assert.deepEqual(clipsForTurn(paragraph, turns[3]!).map(clip => clip.uri), ['one', 'two']);
});

test('native repeat receives one complete cycle without adding silence', () => {
  const turns = [...paragraphTurns(1, null)];
  assert.equal(turns.length, 1);
  assert.equal(turns[0]?.isFinal, true);
  assert.deepEqual(clipsForTurn({ id: 'p', uris: ['one'] }, turns[0]!).map(clip => clip.uri), ['one']);
});
