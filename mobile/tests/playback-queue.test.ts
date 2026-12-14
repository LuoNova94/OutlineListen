import assert from 'node:assert/strict';
import test from 'node:test';
import { buildPreparedQueue, silenceWav } from '../src/domain/playback/prepared-queue.ts';

test('pauses after each complete paragraph, including the boundary between rounds', () => {
  const queue = buildPreparedQueue(
    [{ id: 'a', uris: ['a1', 'a2'] }, { id: 'b', uris: ['b'] }],
    2, 'silence',
  );
  assert.deepEqual(queue.map(({ uri, round }) => [uri, round]), [
    ['a1', 1], ['a2', 1], ['silence', 1], ['b', 1], ['silence', 1],
    ['a1', 2], ['a2', 2], ['silence', 2], ['b', 2],
  ]);
});

test('requires audio for every paragraph in the selected range', () => {
  assert.throws(() => buildPreparedQueue([{ id: 'a', uris: [] }], 1), /还没有准备好/);
  assert.equal(buildPreparedQueue([{ id: 'b', uris: ['b'] }], 1).length, 1);
});

test('compensates silence duration for the native playback rate', () => {
  const wav = silenceWav(3, 1.5);
  const header = new DataView(wav.buffer);
  assert.equal(header.getUint32(24, true), 16000);
  assert.equal(header.getUint32(40, true), 4.5 * 16000 * 2);
  assert.equal(wav.byteLength - 44, header.getUint32(40, true));
});
