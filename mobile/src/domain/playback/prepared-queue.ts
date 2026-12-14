export type PreparedParagraph = { id: string; uris: readonly string[] };
export type PlaybackClip = {
  uri: string;
  paragraphId: string;
  kind: 'speech' | 'pause';
  round: number;
};

export function buildPreparedQueue(
  paragraphs: readonly PreparedParagraph[],
  rounds: number,
  silenceUri?: string,
): PlaybackClip[] {
  if (!Number.isSafeInteger(rounds) || rounds < 1) throw new Error('循环次数必须是正整数');
  if (paragraphs.length === 0 || paragraphs.some(({ uris }) => uris.length === 0)) {
    throw new Error('选择范围内还有段落音频还没有准备好');
  }
  const queue: PlaybackClip[] = [];
  for (let round = 1; round <= rounds; round++) {
    paragraphs.forEach(({ id, uris }, index) => {
      queue.push(...uris.map(uri => ({ uri, paragraphId: id, kind: 'speech' as const, round })));
      const isLast = round === rounds && index === paragraphs.length - 1;
      if (silenceUri && !isLast) queue.push({ uri: silenceUri, paragraphId: id, kind: 'pause', round });
    });
  }
  return queue;
}

export function silenceWav(seconds: number, rate: number): Uint8Array<ArrayBuffer> {
  if (!Number.isFinite(seconds * rate) || seconds <= 0 || seconds * rate > 120) {
    throw new Error('停顿音频时长必须在 0 到 120 秒之间');
  }
  const sampleRate = 16000;
  const dataLength = Math.round(seconds * rate * sampleRate) * 2;
  const bytes = new Uint8Array(44 + dataLength);
  const header = new DataView(bytes.buffer);
  bytes.set([82, 73, 70, 70], 0); // RIFF
  header.setUint32(4, 36 + dataLength, true);
  bytes.set([87, 65, 86, 69, 102, 109, 116, 32], 8); // WAVEfmt
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true); // PCM
  header.setUint16(22, 1, true);
  header.setUint32(24, sampleRate, true);
  header.setUint32(28, sampleRate * 2, true);
  header.setUint16(32, 2, true);
  header.setUint16(34, 16, true);
  bytes.set([100, 97, 116, 97], 36); // data
  header.setUint32(40, dataLength, true);
  return bytes;
}
