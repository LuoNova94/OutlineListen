import { isBodyHeading } from './body-start.ts';
import { startsReadingItem } from './list-marker.ts';
import type { PlaybackParagraph, PlaybackParagraphWithLayout } from './scope';

// Require a complete label, brackets, or a colon. "重点关注" and "次重点是" are prose.
const label = String.raw`(?:次\s*)?重\s*[点點](?:\s*(?:部\s*分|内\s*容))?`;
const marked = String.raw`[【〔\[（(〈「]\s*${label}\s*[:：]?[】〕\]）)〉」]`;
const numbering = String.raw`(?:[（(]?[一二三四五六七八九十\d]+[、.．）)]\s*)?`;
const prefix = new RegExp(String.raw`^[★☆◆◇●•※▌\s]*${numbering}(?:${marked}\s*[:：]?|${label}(?:\s*[、/／]\s*${label})?(?:\s*[:：]|[★☆\s]*$))\s*`, 'u');
const suffix = new RegExp(String.raw`\s*${marked}\s*$`, 'u');
const stop = /[。！？!?；;…，,、：:.][」』”’）)】》〉"']*$/u;
const sentenceEnd = /[。！？!?；;…]+[」』”’）)】》〉"']*/u;

function stripLabels(text: string) {
  return text.split(/\r\n?|\n|\u2028|\u2029/u)
    .map(line => line.replace(prefix, '').replace(suffix, '').trim())
    .filter(Boolean).join('\n');
}

function wrapsInto(previous: PlaybackParagraphWithLayout, next: PlaybackParagraphWithLayout) {
  if (previous.kind !== 'paragraph' || next.kind !== 'paragraph'
    || previous.pageId !== next.pageId || previous.chapterId !== next.chapterId) return false;
  const { sourceX: x, sourceY: y, sourceHeight: height } = previous;
  if (x != null && next.sourceX != null && Math.abs(x - next.sourceX) > 0.12) return false;
  if (y != null && next.sourceY != null && height && next.sourceHeight) {
    const distance = next.sourceY - y;
    if (distance < 0 || distance > 3 * Math.max(height, next.sourceHeight)) return false;
  }
  return true;
}

function appendLine(left: string, right: string) {
  const space = /[a-z\d]$/iu.test(left) && /^[a-z\d]/iu.test(right)
    && !(/\d$/u.test(left) && /^\d/u.test(right));
  return left + (space ? ' ' : '') + right;
}

// Join visual PDF/OCR lines only for narration. Each output keeps the ID
// of the first source row, without changing any selectable text or regions.
export function bodyParagraphs(
  lines: PlaybackParagraphWithLayout[], title: string, kind: 'pdf' | 'images' | 'markdown',
  joinWrapped = true,
): PlaybackParagraph[] {
  const result: PlaybackParagraph[] = [];
  let previous: PlaybackParagraphWithLayout | undefined;
  for (const [index, line] of lines.entries()) {
    const next = lines[index + 1];
    let text = line.isCorrected || line.kind === 'code' ? line.text : stripLabels(line.text);
    const current = text === line.text ? line : { ...line, text };
    if (!text || isBodyHeading(current, next?.pageId === line.pageId ? next : undefined, title)) {
      previous = undefined;
      continue;
    }

    const last = result.at(-1);
    if (joinWrapped && kind !== 'markdown' && previous && last && !stop.test(last.text)
      && !startsReadingItem(text.trimStart()) && wrapsInto(previous, line)) {
      // End a joined run at the first complete sentence. A dense page with
      // every line wrapped can then start playing before the whole page is ready.
      const end = sentenceEnd.exec(text);
      const cut = end ? end.index + end[0].length : text.length;
      result[result.length - 1] = { ...last, text: appendLine(last.text, text.slice(0, cut)), derivedText: true };
      text = text.slice(cut).trimStart();
    }
    if (text) result.push(text === line.text ? line : { ...line, text, derivedText: true });
    previous = line;
  }
  return result;
}
