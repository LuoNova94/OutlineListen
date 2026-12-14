import type { PdfPageFraming } from '@/services/pdf/page-framing';

const estimatedAspectRatio = 1 / Math.SQRT2;
export const pdfPageGap = 6;

type PdfScrollLayout = { heights: number[]; offsets: number[]; totalHeight: number };
type PdfScrollAnchor = { page: number; fraction: number };

export function fitPdfImageWidth(frame: PdfPageFraming, fitContent: boolean) {
  const left = fitContent ? frame.left : 0;
  const top = fitContent ? frame.top : 0;
  const visibleWidth = fitContent ? 1 - frame.left - frame.right : 1;
  const visibleHeight = fitContent ? 1 - frame.top - frame.bottom : 1;
  return {
    aspectRatio: (frame.width / frame.height) * (visibleWidth / visibleHeight),
    imageWidth: 1 / visibleWidth,
    imageLeft: left ? -left / visibleWidth : 0,
    imageHeight: 1 / visibleHeight,
    imageTop: top ? -top / visibleHeight : 0,
  };
}

export function createPdfScrollLayout(pageCount: number, width: number, ratios: ReadonlyMap<number, number>): PdfScrollLayout {
  const heights: number[] = [];
  const offsets: number[] = [];
  let totalHeight = 0;
  for (let page = 1; page <= pageCount; page++) {
    const height = Math.round(width / (ratios.get(page) ?? estimatedAspectRatio));
    offsets.push(totalHeight);
    heights.push(height);
    totalHeight += height + pdfPageGap;
  }
  return { heights, offsets, totalHeight };
}

export function pageAtOffset(layout: PdfScrollLayout, offset: number) {
  let lower = 0;
  let upper = layout.offsets.length - 1;
  // Find the last page whose top is at or above the scroll offset.
  while (lower < upper) {
    const middle = Math.ceil((lower + upper) / 2);
    if (layout.offsets[middle]! <= offset) lower = middle;
    else upper = middle - 1;
  }
  return lower + 1;
}

export function pdfScrollAnchor(layout: PdfScrollLayout, offset: number): PdfScrollAnchor {
  const page = pageAtOffset(layout, offset);
  const start = layout.offsets[page - 1] ?? 0;
  const height = layout.heights[page - 1] || 1;
  return { page, fraction: Math.max(0, Math.min(1, (offset - start) / height)) };
}

export function pdfScrollOffset(layout: PdfScrollLayout, { page, fraction }: PdfScrollAnchor) {
  const index = Math.max(0, Math.min(layout.offsets.length - 1, page - 1));
  return (layout.offsets[index] ?? 0) + (layout.heights[index] ?? 0) * fraction;
}

export function pdfScrollWindow(layout: PdfScrollLayout, offset: number, viewportHeight: number) {
  const buffer = viewportHeight / 2;
  return {
    first: pageAtOffset(layout, offset - buffer),
    last: pageAtOffset(layout, offset + viewportHeight + buffer),
  };
}
