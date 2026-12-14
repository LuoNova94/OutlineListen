import { File } from 'expo-file-system';
import { measurePdfPageFraming, type PdfPageFraming } from './measure-page-framing';

export type { PdfPageFraming } from './measure-page-framing';

const maxPreviewBytes = 32 * 1024 * 1024;
const maxCachedPreviews = 96;
const frames = new Map<string, { revision: string; result: Promise<PdfPageFraming | null> }>();

export async function readPdfPageFraming(uri: string): Promise<PdfPageFraming | null> {
  try {
    const file = new File(uri);
    const size = file.size;
    if (!size || size > maxPreviewBytes) return null;

    const revision = `${size}:${file.modificationTime ?? 0}`;
    const cached = frames.get(uri);
    frames.delete(uri);
    if (cached?.revision === revision) {
      frames.set(uri, cached);
      return cached.result;
    }

    const result = file.bytes().then(measurePdfPageFraming).catch(() => null);
    frames.set(uri, { revision, result });
    if (frames.size > maxCachedPreviews) {
      const oldest = frames.keys().next();
      if (!oldest.done) frames.delete(oldest.value);
    }
    return result;
  } catch {
    return null;
  }
}
