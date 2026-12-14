import { decode } from 'fast-png';

export type PdfPageFraming = { width: number; height: number; left: number; right: number; top: number; bottom: number };

const maxPreviewPixels = 8_000_000;
const maxSideCrop = 0.45;
const nearWhite = 248;
const neutralTolerance = 4;

function isPaperPixel(pixels: Uint8Array | Uint8ClampedArray, offset: number, channels: number) {
  const first = pixels[offset]!;
  const gray = channels < 3;
  const darkest = gray ? first : Math.min(first, pixels[offset + 1]!, pixels[offset + 2]!);
  const lightest = gray ? first : Math.max(first, pixels[offset + 1]!, pixels[offset + 2]!);
  const alpha = channels % 2 === 0 ? pixels[offset + channels - 1]! : 255;
  // Compare the displayed pixel after compositing transparent areas on white.
  return (255 - darkest) * alpha <= (255 - nearWhite) * 255
    && (lightest - darkest) * alpha <= neutralTolerance * 255;
}

function cropInsets(start: number, end: number, size: number, minVisible: number) {
  const padding = Math.max(2, Math.round(size * 0.012));
  const before = Math.min(maxSideCrop, Math.max(0, start - padding) / size);
  const after = Math.min(maxSideCrop, Math.max(0, size - 1 - end - padding) / size);
  const crop = before + after;
  const scale = crop > 1 - minVisible ? (1 - minVisible) / crop : 1;
  return [before * scale, after * scale] as const;
}

export function measurePdfPageFraming(bytes: Uint8Array): PdfPageFraming | null {
  if (bytes.byteLength < 33) return null;
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (header.getUint32(0) !== 0x89504e47 || header.getUint32(4) !== 0x0d0a1a0a
    || header.getUint32(8) !== 13 || header.getUint32(12) !== 0x49484452) return null;
  const width = header.getUint32(16);
  const height = header.getUint32(20);
  const pixelCount = width * height;
  if (!pixelCount || pixelCount > maxPreviewPixels || header.getUint8(24) !== 8) return null;

  try {
    const { data, channels, palette, transparency } = decode(bytes, { checkCrc: true });
    if (palette || transparency || data instanceof Uint16Array || channels < 1 || channels > 4
      || data.length !== pixelCount * channels) return null;

    let firstX = width;
    let lastX = -1;
    let firstY = height;
    let lastY = -1;
    for (let y = 0; y < height; y++) {
      const row = y * width * channels;
      let leftEdge = 0;
      while (leftEdge < width && isPaperPixel(data, row + leftEdge * channels, channels)) leftEdge++;
      if (leftEdge === width) continue;

      let rightEdge = width - 1;
      while (rightEdge > leftEdge && isPaperPixel(data, row + rightEdge * channels, channels)) rightEdge--;
      firstX = Math.min(firstX, leftEdge);
      lastX = Math.max(lastX, rightEdge);
      firstY = Math.min(firstY, y);
      lastY = y;
    }
    if (lastX < 0) return null;

    const [left, right] = cropInsets(firstX, lastX, width, 0.22);
    const [top, bottom] = cropInsets(firstY, lastY, height, 0.27);
    return { width, height, left, right, top, bottom };
  } catch {
    return null;
  }
}
