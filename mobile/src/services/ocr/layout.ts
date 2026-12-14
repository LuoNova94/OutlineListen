import type { TextRegion } from '../../../modules/outline-native';

/** Pick a page-wide horizontal gap only when it separates substantial regions. */
export function readingOrder(regions: readonly TextRegion[]): TextRegion[] {
  const byX = [...regions].sort((left, right) => left.x - right.x);
  const groups: TextRegion[][] = [];
  let edge = 0;
  for (const region of byX) {
    const group = groups[groups.length - 1];
    if (!group || region.x - edge > 0.055) {
      groups.push([region]);
      edge = region.x + region.width;
    } else {
      group.push(region);
      edge = Math.max(edge, region.x + region.width);
    }
  }
  return groups.flatMap(group => group.sort((left, right) => left.y - right.y || left.x - right.x));
}

export function coveredByTextLayer(region: Pick<TextRegion, 'x' | 'y' | 'width' | 'height'>, layer: readonly TextRegion[]) {
  return layer.some(text => {
    const width = Math.max(0, Math.min(text.x + text.width, region.x + region.width) - Math.max(text.x, region.x));
    const height = Math.max(0, Math.min(text.y + text.height, region.y + region.height) - Math.max(text.y, region.y));
    return width * height >= region.width * region.height * 0.58;
  });
}

export function uncoveredRegions(ocr: readonly TextRegion[], layer: readonly TextRegion[]) {
  return ocr.filter(region => !coveredByTextLayer(region, layer));
}
