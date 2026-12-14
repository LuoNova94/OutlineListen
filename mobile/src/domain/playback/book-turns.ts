export async function* bookTurns<Paragraph>(
  pageCount: number,
  rounds: number | null,
  readPage: (pageNumber: number) => Promise<readonly Paragraph[]>,
  signal: AbortSignal,
  firstPage = 1,
): AsyncGenerator<{ paragraph: Paragraph; round: number }> {
  const cycleCount = rounds ?? 1;
  if (!Number.isSafeInteger(cycleCount) || cycleCount < 1) throw new Error('循环次数必须为正整数');
  const replay: Paragraph[] = [];
  for (let page = firstPage; page <= pageCount && !signal.aborted; page++) {
    const paragraphs = await readPage(page);
    for (const paragraph of paragraphs) {
      if (signal.aborted) return;
      if (cycleCount > 1) replay.push(paragraph);
      yield { paragraph, round: 1 };
    }
  }
  for (let round = 2; round <= cycleCount; round++) {
    for (const paragraph of replay) {
      if (signal.aborted) return;
      yield { paragraph, round };
    }
  }
}
