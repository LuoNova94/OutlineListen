interface Region {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface RecognitionParagraph {
  kind: string;
  text: string;
  region?: Region;
}

interface ExistingParagraph extends RecognitionParagraph {
  id: string;
  protected: boolean;
}

function overlap(first?: Region, second?: Region): number {
  if (!first || !second) return 0;
  const width = Math.max(0, Math.min(first.x + first.width, second.x + second.width) - Math.max(first.x, second.x));
  const height = Math.max(0, Math.min(first.y + first.height, second.y + second.height) - Math.max(first.y, second.y));
  const intersection = width * height;
  if (intersection === 0) return 0;
  return intersection / (first.width * first.height + second.width * second.height - intersection);
}

function normalized(text: string): string {
  return text.normalize('NFC').trim().replace(/\s+/gu, ' ');
}

export function reconcileRecognition(existing: readonly ExistingParagraph[], incoming: readonly RecognitionParagraph[]) {
  const previousTexts = existing.map((paragraph) => normalized(paragraph.text));
  const currentTexts = incoming.map((paragraph) => normalized(paragraph.text));
  const matchedIds: (string | undefined)[] = Array.from({ length: incoming.length });
  const used = new Set<string>();

  function assign(index: number, id: string) {
    matchedIds[index] = id;
    used.add(id);
  }

  function hasCompetingRegion(index: number, prior: ExistingParagraph, score: number, sameTextOnly: boolean) {
    return incoming.some((paragraph, other) => other !== index && !matchedIds[other] && paragraph.kind === prior.kind
      && (!sameTextOnly || currentTexts[index] === currentTexts[other])
      && overlap(prior.region, paragraph.region) > score - 0.15);
  }

  incoming.forEach((paragraph, index) => {
    const candidates = existing.flatMap((prior, priorIndex) => {
      if (used.has(prior.id) || prior.kind !== paragraph.kind || previousTexts[priorIndex] !== currentTexts[index]) return [];
      return [{ prior, priorIndex, score: overlap(prior.region, paragraph.region) }];
    }).sort((left, right) => right.score - left.score);
    const best = candidates[0];
    if (!best) return;
    if (best.score >= 0.65 && best.score - (candidates[1]?.score ?? 0) >= 0.15
      && !hasCompetingRegion(index, best.prior, best.score, true)) {
      assign(index, best.prior.id);
      return;
    }
    if (candidates.length === 1 && currentTexts.filter((text) => text === currentTexts[index]).length === 1) {
      assign(index, best.prior.id);
      return;
    }
    if (!paragraph.region) {
      const samePosition = candidates.find(({ prior, priorIndex }) => priorIndex === index && !prior.region);
      if (samePosition) assign(index, samePosition.prior.id);
    }
  });

  incoming.forEach((paragraph, index) => {
    if (matchedIds[index] || !paragraph.region) return;
    const candidates = existing.flatMap((prior) => {
      if (used.has(prior.id) || prior.kind !== paragraph.kind) return [];
      const score = overlap(prior.region, paragraph.region);
      return score >= 0.5 ? [{ prior, score }] : [];
    }).sort((left, right) => right.score - left.score);
    const best = candidates[0];
    if (best && best.score >= 0.65 && best.score - (candidates[1]?.score ?? 0) >= 0.15
      && !hasCompetingRegion(index, best.prior, best.score, false)) {
      assign(index, best.prior.id);
    }
  });

  const unmatched = existing.filter((paragraph) => !used.has(paragraph.id));
  return {
    matchedIds,
    keepIds: unmatched.filter((paragraph) => paragraph.protected).map((paragraph) => paragraph.id),
    retireIds: unmatched.filter((paragraph) => !paragraph.protected).map((paragraph) => paragraph.id),
  };
}
