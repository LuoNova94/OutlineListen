import assert from 'node:assert/strict';
import test from 'node:test';
import { encode } from 'fast-png';
import { measurePdfPageFraming } from '../src/services/pdf/measure-page-framing.ts';

function preview(markPixel: (x: number, y: number) => boolean) {
  return previewWithBackground([255, 255, 255], markPixel);
}

function previewWithBackground(background: readonly [number, number, number], markPixel: (x: number, y: number) => boolean) {
  const width = 200;
  const height = 160;
  const data = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      data.set(markPixel(x, y) ? [64, 32, 107] : background, (y * width + x) * 3);
    }
  }
  return encode({ data, width, height, depth: 8, channels: 3 });
}

test('trims authored white sides while keeping text and isolated marginal marks inside the frame', () => {
  const text = (x: number, y: number) => x >= 52 && x < 171 && y >= 15 && y < 133;
  const framed = measurePdfPageFraming(preview(text));
  assert.ok(framed);
  assert.equal(framed.width, 200);
  assert.equal(framed.height, 160);
  assert.ok(framed.left > 0.2 && framed.left < 52 / 200);
  assert.ok(framed.right > 0.1 && framed.right < 29 / 200);

  const withNote = measurePdfPageFraming(preview((x, y) => text(x, y) || (x === 1 && y === 154)));
  assert.ok(withNote);
  assert.equal(withNote.left, 0);
  assert.equal(withNote.right, framed.right);
});

test('does not discard colored page backgrounds or invent a frame for blank and damaged previews', () => {
  const colored = measurePdfPageFraming(previewWithBackground([235, 240, 202], (x, y) => x === 105 && y === 60));
  assert.deepEqual(colored, { width: 200, height: 160, left: 0, right: 0, top: 0, bottom: 0 });
  assert.equal(measurePdfPageFraming(preview(() => false)), null);
  assert.equal(measurePdfPageFraming(new Uint8Array([137, 80, 78, 71])), null);
});

test('crops asymmetric renderer padding on all sides while capping the zoom of sparse pages', () => {
  const inset = measurePdfPageFraming(preview((x, y) => x >= 62 && x < 116 && y >= 73 && y < 123));
  assert.ok(inset);
  assert.ok(inset.left > 0.29 && inset.right > 0.4);
  assert.ok(inset.top > 0.43 && inset.bottom > 0.2);

  const sparse = measurePdfPageFraming(preview((x, y) => x === 100 && y === 80));
  assert.ok(sparse);
  assert.ok(1 - sparse.left - sparse.right >= 0.22 - 1e-6);
  assert.ok(1 - sparse.top - sparse.bottom >= 0.27 - 1e-6);
});
