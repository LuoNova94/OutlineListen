import type { PlaybackParagraphWithLayout } from './scope';

const contentsLabel = /^(?:目录|目次|contents|tableofcontents)[:：]?$/iu;
const contentsEntry = /(?:[.·•⋯…_]{2,}|…)\s*[-–—(]?\s*(?:\d{1,5}|[ivxlcdm]{1,8})\s*[-–—)]?$/iu;
const credited = /^(?:(?:主编|作者|编著|编者|出版(?:社)?|编写组|责任编辑|译者)\s*:\s*.+|.{1,28}(?:出版社|编写组|主编|编著|著作权所有)|ISBN\s*[\dX -]{10,}|[©ⓒ].+)$/iu;
const section = /^(?:第\s*[零〇一二三四五六七八九十百千两\d]+\s*(?:章|节|篇|部分|单元|卷)|(?:chapter|part|section)\s+(?:[ivxlcdm]+|\d+)\b)/iu;
const prose = /[。！？!?；;，,：:=]|[.][”’」』》）)]*$/u;

function normalize(text: string) {
  return text.normalize('NFKC').replace(/\s+/gu, ' ').trim();
}

function sectionTitle(text: string) {
  const number = section.exec(text);
  if (!number || text.length > 56) return false;
  const rest = text.slice(number[0].length).trimStart().replace(/^[:：]\s*/u, '');
  return !prose.test(rest) && !/^(?:是|的|讲了|介绍了|提到|说明了|已经|我们|中提|中讲|课上)/u.test(rest);
}

function centered({ sourceX: x, sourceWidth: width }: PlaybackParagraphWithLayout) {
  return x != null && width != null && width < 0.75 && Math.abs(x + width / 2 - 0.5) < 0.06;
}

// A lone centered line can be a short passage. Check the following page for
// contents or a chapter heading before treating a small-font line as a cover.
export function needsCoverCheck(lines: PlaybackParagraphWithLayout[]) {
  const line = lines[0];
  return lines.length === 1 && line?.pageNumber === 1 && !line.isCorrected
    && line.sourceY != null && line.sourceY >= 0.15 && line.sourceY < 0.65
    && centered(line) && line.text.length <= 48 && !prose.test(line.text);
}

function displayTitle(line: PlaybackParagraphWithLayout, next?: PlaybackParagraphWithLayout) {
  const { sourceY: y, sourceHeight: height } = line;
  if (!next || !height || y == null || y > 0.65) return false;
  const separated = next.sourceY != null && next.sourceY - y - height >= height * 0.45;
  const centeredTitle = centered(line) && !centered(next) && next.sourceX != null && line.sourceX != null
    && line.sourceX - next.sourceX >= 0.05;
  return separated && (centeredTitle || Boolean(next.sourceHeight && height >= next.sourceHeight * 1.3));
}

/** A numbered list item alone isn't sufficient evidence of a heading. */
export function isBodyHeading(
  line: PlaybackParagraphWithLayout, next: PlaybackParagraphWithLayout | undefined, title: string,
) {
  if (line.isCorrected) return false;
  if (line.kind === 'heading') return true;
  if (line.kind !== 'paragraph' || /[\r\n\u2028\u2029]/u.test(line.text.trim())) return false;
  const text = normalize(line.text);
  const compact = text.replace(/\s/gu, '');
  if (contentsLabel.test(compact) || contentsEntry.test(compact)) return true;
  if (sectionTitle(text)) return true;
  if (prose.test(text) || compact.length > 48) return false;
  if (displayTitle(line, next)) return true;
  if ((next || line.pageNumber > 1)
    && compact.replace(/^《(.+)》$/u, '$1') === normalize(title).replace(/\s/gu, '').replace(/\.pdf$/iu, '')) return true;
  return /^[一二三四五六七八九十百]+、.{1,18}$/u.test(compact)
    && line.sourceHeight != null && line.sourceY != null && next?.sourceY != null
    && next.sourceY - line.sourceY >= 2.2 * line.sourceHeight;
}

// Apply only to the unconsumed start of a whole book. Keep the original rows
// and their IDs for manual selection, position recovery and later chapters.
export function fromFirstBody(
  lines: PlaybackParagraphWithLayout[], title: string, kind: 'pdf' | 'markdown' | 'images', pageCount: number,
  following?: PlaybackParagraphWithLayout[],
) {
  if (following && needsCoverCheck(lines) && following.slice(0, 3).some(line => {
    const text = normalize(line.text);
    return contentsLabel.test(text.replace(/\s/gu, '')) || contentsEntry.test(text)
      || line.kind === 'heading' || sectionTitle(text);
  })) return [];
  const bookName = normalize(title).replace(/\s/gu, '');
  const texts = lines.map(line => normalize(line.text));
  const hasContents = texts.some(text => contentsLabel.test(text.replace(/\s/gu, '')));
  let index = 0;
  for (const line of lines) {
    if (line.isCorrected) break;
    const text = texts[index]!;
    const compact = text.replace(/\s/gu, '');
    const next = lines[index + 1];
    const heading = line.kind === 'heading' || contentsLabel.test(compact) || contentsEntry.test(compact)
      || (hasContents && /(?:\s|\()\d{1,5}\)?$/u.test(text) && !prose.test(text));
    const possibleTitle = !prose.test(text) && compact.length <= 48
      && (displayTitle(line, next) || (compact === bookName && (next || line.pageNumber < pageCount))
        || (!next && line.pageNumber < pageCount && centered(line) && (line.sourceHeight ?? 0) >= 0.033)
        || (line.pageNumber === 1 && credited.test(texts[index + 1] ?? ''))
        || (next && compact === '正文'));
    const titleLine = kind !== 'markdown' && !/[\r\n\u2028\u2029]/u.test(line.text.trim())
      && (sectionTitle(text) || possibleTitle);
    if (!heading && !titleLine && !credited.test(text)) break;
    index++;
  }
  return lines.slice(index);
}
