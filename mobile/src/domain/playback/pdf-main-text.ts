import { startsReadingItem } from './list-marker.ts';
import type { PlaybackParagraphWithLayout } from './scope';

const pageNumber = /^(?:第\s*\d{1,5}\s*页|page\s*\d{1,5}(?:\s+of\s+\d{1,5})?|[-–—]?\s*\d{1,5}(?:\s*\/\s*\d{1,5})?\s*[-–—]?)$/iu;
const captionNumber = /^(?:(?:附图|附表|图|表)\s*\d+|(?:fig\.?|figure|table)\s+\d+[a-z]?)(?:[.\-–—]\d+)*(?:$|[\s:：、.])/iu;
const tableLabel = /^(?:附表|表|table)/iu;
const captionLabel = /^(?:图注|表注|脚注|图表来源|图片来源|资料来源|数据来源)\s*:/u;
const sentenceEnd = /[。！？.!?；;][）)】」』》〉”’"']*$/u;
const numberField = /^[+-]?\d+(?:[.,]\d+)*(?:%|[万千亿])?$/u;

type MarginSide = 'top' | 'bottom';
type PdfLine = PlaybackParagraphWithLayout & { textForLayout: string };

function normalizedText({ text }: PlaybackParagraphWithLayout) {
  return text.normalize('NFKC').replaceAll('⻚', '页').replace(/\s+/gu, ' ').trim();
}

function isNumberedCaption(text: string) {
  return captionNumber.test(text) && text.length <= 56 && !sentenceEnd.test(text);
}

function isMarginPageNumber(line: PdfLine) {
  const text = line.textForLayout;
  if (!pageNumber.test(text)) return false;
  if (!/^\d+$/u.test(text) || Number(text) === line.pageNumber) return true;
  return line.sourceY !== null && line.sourceHeight !== null
    && (line.sourceY + line.sourceHeight <= 0.12 || line.sourceY >= 0.88);
}

function marginLines(page: readonly PdfLine[]) {
  const bounds = page.flatMap(line => line.sourceY !== null && line.sourceHeight !== null && line.sourceHeight > 0
    ? [{ line, top: line.sourceY, bottom: line.sourceY + line.sourceHeight, height: line.sourceHeight }] : []);
  let top = 1;
  let bottom = 0;
  for (const region of bounds) {
    top = Math.min(top, region.top);
    bottom = Math.max(bottom, region.bottom);
  }
  // Some PDF renderers center a smaller page inside the image. Use the outer
  // edges of a substantial text area as well as the physical page edges.
  const inset = bottom - top >= 0.18 ? 0.025 : 0;
  const topBand = Math.max(0.12, inset ? top + inset : 0);
  const bottomBand = Math.min(0.88, inset ? bottom - inset : 1);
  const body = bounds.filter(region => region.bottom > topBand && region.top < bottomBand
    && (region.line.kind === 'paragraph' || region.line.kind === 'heading')
    && !captionLabel.test(region.line.textForLayout) && !isNumberedCaption(region.line.textForLayout));
  const margins = new Map<string, { side: MarginSide; separated: boolean }>();
  for (const region of bounds) {
    if (region.height > 0.035 || region.line.kind !== 'paragraph') continue;
    const side = region.bottom <= topBand ? 'top' : region.top >= bottomBand ? 'bottom' : undefined;
    if (!side) continue;
    const separated = body.length > 0 && body.every(other => {
      const gap = side === 'top' ? other.top - region.bottom : region.top - other.bottom;
      return gap >= Math.max(0.011, region.height * 1.5);
    });
    if (separated || region.bottom <= 0.12 || region.top >= 0.88) {
      margins.set(region.line.id, { side, separated });
    }
  }
  return margins;
}

export function hasRunningMarginCandidate(page: readonly PlaybackParagraphWithLayout[]): boolean {
  const lines = page.map(line => ({ ...line, textForLayout: normalizedText(line) }));
  return runningMargins(lines, marginLines(lines)).length > 0;
}

function runningMargins(page: readonly PdfLine[], margins: ReturnType<typeof marginLines>) {
  return page.flatMap(line => {
    const margin = margins.get(line.id);
    const text = line.textForLayout;
    if (!margin?.separated || text.length > 96 || pageNumber.test(text)
      || captionLabel.test(text) || isNumberedCaption(text) || isImageLabel(line, false)) return [];
    return [{ id: line.id, key: margin.side + text, top: line.sourceY ?? 0 }];
  });
}

function adjacentTableLines(previous: PdfLine, next: PdfLine) {
  if (previous.sourceY === null || next.sourceY === null || previous.sourceHeight === null
    || next.sourceHeight === null || previous.sourceX === null || next.sourceX === null
    || next.kind !== 'paragraph') return false;
  const step = next.sourceY - previous.sourceY;
  return Math.abs(next.sourceX - previous.sourceX) <= 0.035
    && step >= previous.sourceHeight * 0.7 && step <= previous.sourceHeight * 3
    && next.sourceHeight >= previous.sourceHeight * 0.65 && next.sourceHeight <= previous.sourceHeight * 1.5;
}

function numericTableRow(line: PdfLine) {
  const fields = line.textForLayout.split(' ');
  return fields.length >= 3 && numberField.test(fields.at(-2) ?? '') && numberField.test(fields.at(-1) ?? '');
}

function tableRows(page: readonly PdfLine[]) {
  const rows = new Set<string>();
  const lines = page.filter(line => line.sourceY !== null).sort((a, b) => (a.sourceY ?? 0) - (b.sourceY ?? 0));
  for (const [index, title] of lines.entries()) {
    if (title.kind !== 'paragraph' || !tableLabel.test(title.textForLayout) || !isNumberedCaption(title.textForLayout)) continue;
    const first = lines[index + 1];
    if (!first || !adjacentTableLines(title, first)) continue;
    // PDFKit can flatten cells into spaces. Require an explicit table caption
    // and at least two consecutive aligned rows with multiple numeric cells.
    const hasColumnLabels = !numericTableRow(first) && first.textForLayout.length <= 40
      && first.textForLayout.split(' ').length >= 3 && !sentenceEnd.test(first.textForLayout);
    const start = hasColumnLabels ? index + 2 : index + 1;
    let end = start;
    while (end < lines.length) {
      const row = lines[end];
      const previous = lines[end - 1];
      if (!row || !previous || !adjacentTableLines(previous, row) || !numericTableRow(row)) break;
      end++;
    }
    if (end - start < 2) continue;
    for (const row of lines.slice(index + 1, end)) rows.add(row.id);
  }
  return rows;
}

function hasBodyText(text: string) {
  return /\p{L}/u.test(text) && (sentenceEnd.test(text) || text.replace(/\s/gu, '').length >= 12);
}

function isImageLabel(line: PdfLine, hasPdfBody: boolean) {
  if (line.sourceOrigin !== 'ocr' || line.isCorrected || line.kind === 'heading') return false;
  const text = line.textForLayout;
  // On scans, keep OCR as the main source of text. Only the standalone
  // emblem is known to be decorative there, not every short uppercase word.
  if (/^cpa$/iu.test(text.replace(/[\s.·]/gu, ''))) return true;
  if (!hasPdfBody || /^第[一二三四五六七八九十百零〇\d]+[章篇节部]/u.test(text)) return false;
  // A mixed page may put the question in its text layer and all the
  // answers in one image. A short marked answer is still body text.
  return !startsReadingItem(line.text.trimStart()) && !hasBodyText(text);
}

/** PDF text extraction usually supplies lines with bounds, without semantic roles. */
export function pdfMainText(
  page: readonly PlaybackParagraphWithLayout[],
  nearby: readonly (readonly PlaybackParagraphWithLayout[])[],
): Set<string> {
  const lines = page.map(line => ({ ...line, textForLayout: normalizedText(line) }));
  const margins = marginLines(lines);
  const neighborMargins = nearby.flatMap(neighbor => {
    const region = neighbor.map(line => ({ ...line, textForLayout: normalizedText(line) }));
    return runningMargins(region, marginLines(region));
  });
  const repeatedMargins = new Set(runningMargins(lines, margins).filter(line =>
    neighborMargins.some(other => other.key === line.key && Math.abs(other.top - line.top) <= 0.025)).map(line => line.id));

  const tables = tableRows(lines);
  const ids = new Set<string>();
  for (const line of lines) {
    if (line.kind === 'heading') {
      ids.add(line.id);
      continue;
    }
    if (line.kind !== 'paragraph') continue;
    const text = line.textForLayout;
    if (isNumberedCaption(text) || captionLabel.test(text) || tables.has(line.id) || repeatedMargins.has(line.id)) continue;
    if (margins.has(line.id) && (isMarginPageNumber(line) || /^注\s*:/u.test(text))) continue;
    ids.add(line.id);
  }
  const hasPdfBody = lines.some(line => ids.has(line.id) && line.sourceOrigin === 'pdf'
    && line.kind === 'paragraph' && hasBodyText(line.textForLayout));
  for (const line of lines) {
    if (isImageLabel(line, hasPdfBody)) ids.delete(line.id);
  }
  return ids;
}
