import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { equalizeSpeechInPlace, finishSpeechWav, joinSpeechWav, shapeSpeechWav, wavDurationMs } from '../src/services/audio/wav.ts';

function pcmWav(sampleRate: number, channels: number, durationMs: number) {
  const bytesPerMs = sampleRate * channels * 2 / 1000;
  const bytes = Buffer.alloc(44 + durationMs * bytesPerMs);
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(channels, 22);
  bytes.writeUInt32LE(sampleRate, 24);
  bytes.writeUInt32LE(bytesPerMs * 1000, 28);
  bytes.writeUInt16LE(channels * 2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(bytes.length - 44, 40);
  const offset = (ms: number) => 44 + ms * bytesPerMs;
  return { bytes, offset };
}

test('joining unpunctuated rows does not insert a silent prefix or suffix', () => {
  const { bytes, offset } = pcmWav(24000, 1, 500);
  for (let index = offset(80); index < offset(290); index += 2) bytes.writeInt16LE(700, index);
  const voiced = bytes.subarray(offset(80), offset(290));
  const first = Buffer.from(shapeSpeechWav(bytes, 0));
  const second = Buffer.from(shapeSpeechWav(bytes, 200));
  assert.deepEqual(Buffer.concat([first.subarray(44), second.subarray(44, offset(210))]), Buffer.concat([voiced, voiced]));
  assert.equal(wavDurationMs(first), 210);
  assert.equal(wavDurationMs(second), 410);
  assert.ok(second.subarray(offset(210)).every(value => value === 0));
});

test('a trailing noise floor does not lengthen the pause or cut a quiet internal interval', () => {
  const { bytes, offset } = pcmWav(24000, 1, 1250);
  for (let pos = 44; pos < bytes.length; pos += 2) {
    const voiced = pos < offset(200) || (pos >= offset(480) && pos < offset(700));
    bytes.writeInt16LE(voiced ? 6800 : 21, pos);
  }
  for (const pause of [0, 135, 235]) {
    const clip = finishSpeechWav(bytes, pause);
    assert.equal(wavDurationMs(clip), 740 + pause);
    assert.ok(clip.subarray(offset(740)).every(byte => !byte));
  }
});

test('shapes an overlong pause while preserving quiet speech and the samples around it', () => {
  const { bytes, offset } = pcmWav(24000, 1, 900);
  for (const [start, end, amplitude] of [[105, 120, 1], [120, 160, 10], [160, 260, 2500], [260, 310, 11], [310, 335, 1]] as const) {
    for (let index = offset(start); index < offset(end); index += 2) {
      bytes.writeInt16LE(index % 4 === 0 ? amplitude : -amplitude, index);
    }
  }
  const original = Buffer.from(bytes);
  const shaped = Buffer.from(shapeSpeechWav(bytes, 70));

  assert.equal(wavDurationMs(shaped), 5 + 190 + 70);
  assert.equal(shaped.readUInt32LE(4), shaped.length - 8);
  assert.equal(shaped.readUInt32LE(40), shaped.length - 44);
  assert.deepEqual(shaped.subarray(44, offset(220)), bytes.subarray(offset(115), offset(335)));
  assert.ok(shaped.subarray(offset(220)).every(sample => sample === 0));
  assert.deepEqual(bytes, original);
});

test('pads only the end of a punctuated clip while preserving sample rate and channel layout', () => {
  const { bytes, offset } = pcmWav(16000, 2, 25);
  for (let index = 46; index < bytes.length; index += 4) bytes.writeInt16LE(100, index);
  const wrapped = Buffer.concat([Buffer.alloc(3), bytes, Buffer.alloc(2)]);
  const shaped = Buffer.from(shapeSpeechWav(wrapped.subarray(3, -2), 140));

  assert.equal(wavDurationMs(shaped), 25 + 140);
  assert.deepEqual(shaped.subarray(12, 40), bytes.subarray(12, 40));
  assert.deepEqual(shaped.subarray(44, offset(25)), bytes.subarray(44));
  assert.ok(shaped.subarray(offset(25)).every(sample => sample === 0));
});

test('leaves unsupported audio, incomplete audio and silence intact', () => {
  const { bytes } = pcmWav(24000, 1, 25);
  assert.equal(shapeSpeechWav(bytes, 100), bytes);

  bytes.writeUInt16LE(3, 20);
  bytes.writeInt16LE(1000, 50);
  assert.equal(shapeSpeechWav(bytes, 100), bytes);
  assert.equal(wavDurationMs(bytes), 25);

  bytes.writeUInt16LE(1, 20);
  const incomplete = bytes.subarray(0, -1);
  assert.equal(shapeSpeechWav(incomplete, 100), incomplete);
  assert.throws(() => wavDurationMs(incomplete), /没有可播放/);
  assert.equal(finishSpeechWav(incomplete, 0), incomplete);
});

test('softens sharp sibilants and the model tone without dulling vowels or changing speech timing', () => {
  function levelAfter(frequency: number, amplitude = 8000) {
    const { bytes, offset } = pcmWav(24000, 1, 240);
    for (let frame = 0; frame < 240 * 24; frame++) {
      bytes.writeInt16LE(Math.round(amplitude * Math.cos(2 * Math.PI * frequency * frame / 24000)), 44 + frame * 2);
    }
    const original = Buffer.from(bytes);
    const result = Buffer.from(finishSpeechWav(bytes, 115));
    assert.deepEqual(bytes, original);
    assert.equal(wavDurationMs(result), 355);
    assert.equal(result.readInt16LE(44), 0);
    assert.equal(result.readInt16LE(offset(240) - 2), 0);
    assert.ok(result.subarray(offset(240)).every(value => value === 0));
    let before = 0, after = 0;
    for (let pos = offset(100); pos < offset(220); pos += 2) {
      before += bytes.readInt16LE(pos) ** 2;
      after += result.readInt16LE(pos) ** 2;
    }
    return Math.sqrt(after / before);
  }
  assert.ok(levelAfter(800) > 0.97);
  assert.ok(levelAfter(9600) < 0.01);
  const strong = levelAfter(6800);
  assert.ok(strong > 0.45 && strong < 0.72);
  assert.ok(levelAfter(6800, 50) > strong + 0.1);
});

test('voice trims match the audition after filtering, including soft releases and punctuation', () => {
  const { bytes, offset } = pcmWav(24000, 1, 150);
  for (let pos = offset(10); pos < offset(100); pos += 2) {
    bytes.writeInt16LE(Math.round(9800 * Math.sin(pos * 0.7)), pos);
  }
  bytes.writeInt16LE(5, offset(104));
  for (const tail of [0, 115, 200]) {
    const filtered = Buffer.from(finishSpeechWav(bytes, tail));
    for (const gain of [-1.5, -1.1]) {
      const expected = Buffer.from(filtered);
      for (let pos = 44; pos < expected.length; pos += 2) {
        expected.writeInt16LE(Math.round(filtered.readInt16LE(pos) * 10 ** (gain / 20)), pos);
      }
      assert.deepEqual(Buffer.from(finishSpeechWav(bytes, tail, gain)), expected);
    }
  }
});

test('bundled ordinals retain one measured gap and join without a second WAV header', () => {
  const { bytes, offset } = pcmWav(24000, 1, 400);
  for (let index = offset(0); index < offset(280); index += 2) bytes.writeInt16LE(700, index);
  const body = finishSpeechWav(bytes, 235);
  for (const sid of [5, 90]) {
    for (let n = 1; n <= 10; n++) {
      const raw = readFileSync(new URL(`../assets/ordinal-zh/${sid}-${n}.wav`, import.meta.url));
      const prefix = finishSpeechWav(raw, 165);
      assert.ok(wavDurationMs(prefix) > 350);
      assert.ok(prefix.subarray(-150 * 48).every(byte => byte === 0));
      const result = joinSpeechWav(prefix, body);
      assert.equal(wavDurationMs(result), wavDurationMs(prefix) + wavDurationMs(body));
      assert.deepEqual(result.subarray(44, prefix.length), prefix.subarray(44));
      assert.deepEqual(result.subarray(prefix.length), body.subarray(44));
      assert.equal(Buffer.from(result).readUInt32LE(4), result.length - 8);
    }
  }
  assert.throws(() => joinSpeechWav(pcmWav(16000, 1, 5).bytes, body), /格式/);
  assert.throws(() => joinSpeechWav(body, pcmWav(24000, 2, 5).bytes), /格式/);
  assert.throws(() => joinSpeechWav(body.subarray(0, -8), body), /格式/);
});

test('the clearer male voice receives a fixed lift with peak protection', () => {
  for (const amplitude of [4000, 31000]) {
    const { bytes } = pcmWav(24000, 1, 160);
    for (let i = 44; i < bytes.length; i += 2) bytes.writeInt16LE(Math.round(Math.sin(i * Math.PI / 24) * amplitude), i);
    const before = Buffer.from(finishSpeechWav(bytes, 165));
    const after = Buffer.from(finishSpeechWav(bytes, 165, 3));
    assert.equal(before.length, after.length);
    let peak = 0;
    for (let i = 44; i < after.length; i += 2) {
      const sample = after.readInt16LE(i);
      peak = Math.max(peak, Math.abs(sample));
      if (amplitude === 4000) assert.equal(sample, Math.round(before.readInt16LE(i) * 10 ** (3 / 20)));
    }
    if (amplitude === 31000) assert.equal(peak, 29204);
  }
});

test('clarity focuses on articulation, without lifting sibilants or changing cached timing', () => {
  function gainDb(frequency: number) {
    const { bytes, offset } = pcmWav(24000, 1, 350);
    for (let i = 0; i < 240 * 24; i++) {
      bytes.writeInt16LE(Math.round(6000 * Math.cos(2 * Math.PI * frequency * i / 24000)), 44 + i * 2);
    }
    const output = Buffer.from(bytes);
    equalizeSpeechInPlace(output);
    assert.deepEqual(output.subarray(0, 44), bytes.subarray(0, 44));
    assert.equal(wavDurationMs(output), 350);
    assert.ok(output.subarray(offset(280)).every(b => b === 0));
    let before = 0, after = 0;
    for (let i = offset(100); i < offset(200); i += 2) {
      before += bytes.readInt16LE(i) ** 2;
      after += output.readInt16LE(i) ** 2;
    }
    return 10 * Math.log10(after / before);
  }
  assert.ok(gainDb(0) < -60 && gainDb(40) < -10);
  assert.ok(Math.abs(gainDb(250)) < 0.5);
  assert.ok(gainDb(1800) > 3 && gainDb(2800) > 3);
  assert.ok(Math.abs(gainDb(6800)) < 0.5);
});

test('equalization leaves headroom for loud syllables and bypasses unrelated WAV formats', () => {
  for (const [rate, channels] of [[24000, 1], [16000, 1], [24000, 2]] as const) {
    const { bytes } = pcmWav(rate, channels, 200);
    for (let pos = 44; pos < bytes.length; pos += 2) {
      bytes.writeInt16LE(Math.round(29000 * Math.sin(Math.PI * pos / 12)), pos);
    }
    const input = Buffer.from(bytes);
    equalizeSpeechInPlace(bytes);
    if (rate !== 24000 || channels !== 1) {
      assert.deepEqual(bytes, input);
      continue;
    }
    let peak = 0;
    for (let pos = 44; pos < bytes.length; pos += 2) peak = Math.max(peak, Math.abs(bytes.readInt16LE(pos)));
    assert.equal(peak, 29204);
    assert.equal(bytes.readInt16LE(bytes.length - 2), 0);
  }
});
