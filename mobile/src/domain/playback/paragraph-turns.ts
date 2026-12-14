import type { PlaybackClip, PreparedParagraph } from './prepared-queue';

type ParagraphTurn = { index: number; round: number; isFinal: boolean };

export function* paragraphTurns(paragraphCount: number, rounds: number | null): Generator<ParagraphTurn> {
  const cycleCount = rounds ?? 1;
  if (!Number.isSafeInteger(cycleCount) || cycleCount < 1) throw new Error('循环次数必须为正整数');
  for (let round = 1; round <= cycleCount; round++) {
    for (let index = 0; index < paragraphCount; index++) {
      const isFinal = round === cycleCount && index === paragraphCount - 1;
      yield { index, round, isFinal };
    }
  }
}

export function clipsForTurn(paragraph: PreparedParagraph, turn: Pick<ParagraphTurn, 'round'>): PlaybackClip[] {
  if (!paragraph.uris.length) throw new Error('段落音频尚未准备');
  const { id: paragraphId, uris } = paragraph;
  return uris.map(uri => ({ uri, paragraphId, kind: 'speech', round: turn.round }));
}
