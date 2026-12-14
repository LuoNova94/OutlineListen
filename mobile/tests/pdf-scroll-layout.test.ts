import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createPdfScrollLayout, fitPdfImageWidth, pageAtOffset, pdfScrollAnchor, pdfScrollOffset, pdfScrollWindow,
} from '../src/features/reader/pdf-scroll-layout.ts';

test('restores the same reading location after nearby PDF page sizes are learned', () => {
  const original = createPdfScrollLayout(300, 380, new Map());
  const offset = original.offsets[118]! + 160;
  const anchor = pdfScrollAnchor(original, offset);
  const updated = createPdfScrollLayout(300, 380, new Map([[118, 1.2], [119, 0.5], [120, 1.5]]));
  const restored = pdfScrollOffset(updated, anchor);

  assert.equal(anchor.page, 119);
  assert.equal(pageAtOffset(updated, restored), 119);
  assert.ok(restored < offset);
  assert.ok(Math.abs((restored - updated.offsets[118]!) / updated.heights[118]! - anchor.fraction) < 0.00001);
});

test('expands the content width of a PDF without distorting its original image', () => {
  const frame = { width: 600, height: 800, left: 0.2, right: 0.3, top: 0.25, bottom: 0.25 };
  const fit = fitPdfImageWidth(frame, true);
  assert.equal(fit.aspectRatio, 300 / 400);
  assert.equal(fit.imageWidth, 2);
  assert.equal(fit.imageLeft, -0.4);
  assert.equal(fit.imageHeight, 2);
  assert.equal(fit.imageTop, -0.5);
  assert.deepEqual(fitPdfImageWidth(frame, false), { aspectRatio: 600 / 800, imageWidth: 1, imageLeft: 0, imageHeight: 1, imageTop: 0 });
});

test('a last-page jump keeps the actual page index and only opens a bounded window', () => {
  const layout = createPdfScrollLayout(300, 390, new Map([[299, 1.4], [300, 2]]));
  const start = pdfScrollOffset(layout, { page: 300, fraction: 0 });
  const window = pdfScrollWindow(layout, start, 620);

  assert.equal(pageAtOffset(layout, start), 300);
  assert.deepEqual(window, { first: 298, last: 300 });
  assert.equal(pdfScrollOffset(layout, { page: 1, fraction: 0 }), 0);
});
