import { listMarker } from '../../domain/playback/list-marker.ts';
import { spellDigitStrings, spokenParts } from './spelling.ts';

const tailByBoundary = { none: 0, clause: 135, marker: 165, sentence: 235 };
type WordEnds = (text: string) => readonly number[];
type SpeechBoundary = keyof typeof tailByBoundary;
type SpeechSegment = { text: string; boundary: SpeechBoundary };
type SpeechUnit = SpeechSegment & { marker?: string };
const spokenCharacters = /[\p{L}\p{N}]/u;
const spokenSymbols: Record<string, string> = {
  '±': '正负', '×': '乘以', '÷': '除以', '%': '百分号', '+': '加', '=': '等于',
};

export function speechTailMs(boundary: SpeechBoundary): number {
  return tailByBoundary[boundary];
}

function normalizeSpeechText(text: string) {
  const normalized = text
    .replace(/\r\n?|\u2028|\u2029/g, '\n')
    .replace(/[\u0000\u00ad\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/g, '')
    .replace(/[\u2f00-\u2fd5\uf900-\ufaff]/g, character => character.normalize('NFKC'))
    .replaceAll('⻚', '页')
    .replaceAll('⻔', '门')
    .replaceAll('〇', '零')
    .replace(/[０-９Ａ-Ｚａ-ｚ．％＋]/g, char => String.fromCharCode(char.charCodeAt(0) - 0xfee0));
  return spellDigitStrings(normalized)
    .replace(/([+\-−－]?)(\d{1,3}(?:[,，]\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)[ \t\n]*%/g,
      (_, sign: string, value: string) => (sign === '+' ? '正' : sign ? '负' : '') + '百分之' + value.replace(/[,，]/g, ''))
    // A comma inside a grouped amount would be spoken as a clause break.
    .replace(/\b\d{1,3}(?:,\d{3})+(?!\d)|\b\d{1,3}(?:，\d{3})+(?=\.\d|[万亿]?元)/g,
      value => value.replace(/[,，]/g, ''))
    .replaceAll('＝', '等于')
    .replaceAll('－', '减去')
    .replace(/\b(?:PDF|OCR|API|CPU|GPU|GDP|UI|URL|HTML|SQL|GPT|CSS|NGO|PhD|CPA)\b/gi, letters => [...letters].join(' '))
    .replace(/^[ \t]*([±×÷%+=])[ \t]*$/gm, (_, symbol: string) => spokenSymbols[symbol] ?? symbol);
}

export function hasSpeechText(text: string): boolean {
  return spokenCharacters.test(normalizeSpeechText(text));
}

function safeEnd(text: string, limit: number) {
  const previous = text.charCodeAt(limit - 1);
  return previous >= 0xd800 && previous <= 0xdbff ? limit - 1 : limit;
}

function clauseEnd(text: string, end: number) {
  let cut = 0;
  for (const match of text.slice(0, end).matchAll(/[，、：,:][」』”’）)】》〉"']*/g)) {
    const next = text[match.index + 1];
    if (/[：:]/.test(match[0]) && /\d/.test(next ?? '')) continue;
    if (/[，,]/.test(match[0]) && /\d/.test(text[match.index - 1] ?? '') && /^\d{3}(?!\d)/.test(text.slice(match.index + 1))) continue;
    cut = match.index + match[0].length;
  }
  return cut;
}

// The OS tokenizer may divide a compound term into several valid words.
// Protect textbook phrases, formatted numbers and initialisms as one unit.
function wordCut(text: string, end: number, wordEnds?: WordEnds) {
  const window = text.slice(0, safeEnd(text, Math.min(text.length, end + 24)));
  const candidates = wordEnds?.(window) ?? [];
  const words = /进行|为(?:依据|前提|单位)|哪[些个]|银行(?:行长|存款)|应[收付](?:账款|款|票据|职工薪酬|工资|利息|债券|股利|股息|利润|货款|租金)|重(?:置成本|分类为?|计量|估|置|整|算|编|构)|支行|总行了?|还款|调[增减账]|(?:分类|划分|定义|计量|金额|价值|价格|利率|税率|收入|余额|成本|[售单总]价|总额|利润|数量|净值|确认|分别|合计|均|列|视|计|记)为|为[例准]|资产负债表|现金流量表|所有者权益|会计(?:准则|核算|要素|监督|确认|师)|计量单位|固定资产|折旧费用|账面价值|(?:[正负]?百分之)?\d+(?:[.,:，：]\d+)*(?:[万亿]?元|%|年|月|日)?|(?:[A-Z] )+[A-Z]|[a-zA-Z]+(?:[’'-][a-zA-Z]+)*/gu;
  const blocked = new Set<number>();
  for (const match of window.matchAll(words)) {
    for (let i = match.index + 1; i < match.index + match[0].length; i++) blocked.add(i);
  }
  // If the limit would strand just a few characters, move the break back to
  // give the final phrase enough context for its natural sentence ending.
  const target = end >= 32 && text.length < end + 10 ? Math.ceil(text.length / 2) : end;
  const possible = candidates.filter(i => i > 0 && i <= end && !blocked.has(i)
    && !/^[。！？；，、：,.!?;:）】”]/u.test(text.slice(i)));
  // A particle belongs with its preceding noun, and a preposition or
  // negation should lead the following phrase, not end the previous one.
  const ends = new Set([0, ...candidates]);
  const balanced = possible.filter(i => i <= target && i >= target - 12
    && !/^[的地得了着过吗呢吧啊]/u.test(text.slice(i))
    && !/[（“《]$/u.test(text.slice(0, i))
    && !(ends.has(i - 1) && /[与和及或把将为对不未无应第]/u.test(text[i - 1]!)));
  const best = balanced.at(-1) ?? possible.filter(i => i <= target).at(-1) ?? possible.at(-1);
  if (best) return best;
  const space = Math.max(text.lastIndexOf(' ', end), text.lastIndexOf('\t', end));
  if (space > 0 && !blocked.has(space)) return space;
  let cut = safeEnd(text, target);
  while (cut > 0 && blocked.has(cut)) cut--;
  return cut || end;
}

// Keep English words separate, but let the voice read a wrapped Chinese
// sentence as a single utterance. A line containing only a mark can close it.
function joinLines(phrase: string) {
  if (!phrase.includes('\n')) return phrase.trim();
  let joined = '';
  for (const raw of phrase.split('\n')) {
    const line = raw.trim();
    if (!spokenCharacters.test(line) && !/[。！？；!?;…，、：,:.]/u.test(line)) continue;
    if (/[a-z0-9.]$/i.test(joined) && /^[a-z0-9]/i.test(line)) joined += ' ';
    joined += line;
  }
  return joined;
}

function appendBounded(
  output: SpeechSegment[], phrase: string, limit: number, wordEnds?: WordEnds,
) {
  function append(text: string, end: SpeechBoundary) {
    if (spokenCharacters.test(text)) {
      output.push({ text, boundary: end });
      return;
    }
    // Decorative text can specify a break but has no words for the synthesizer.
    const previous = output.at(-1);
    if (previous && speechTailMs(end) > speechTailMs(previous.boundary)) previous.boundary = end;
  }

  let rest = joinLines(phrase);
  const boundary = /[。！？；!?;….][」』”’）)】》〉"']*$/u.test(rest) ? 'sentence'
    : /[，、：,:][」』”’）)】》〉"']*$/u.test(rest) ? 'clause' : 'none';
  while (rest.length > limit) {
    const end = safeEnd(rest, limit);
    const clause = clauseEnd(rest, end);
    const cut = clause || wordCut(rest, end, wordEnds);
    append(rest.slice(0, cut).trimEnd(), clause ? 'clause' : 'none');
    rest = rest.slice(cut).trimStart();
  }
  if (rest) append(rest, boundary);
}

function appendSentences(output: SpeechSegment[], text: string, limit: number, wordEnds?: WordEnds) {
  let start = 0;
  const sentenceEnds = /(?:[。！？；!?;…]+|\.{2,}|\.(?=[」』”’）)】》〉"']*(?:\s|$|[\u3400-\u9fff])))[」』”’）)】》〉"']*/g;
  for (const match of text.matchAll(sentenceEnds)) {
    const end = match.index + match[0].length;
    const prefix = text.slice(Math.max(start, match.index - 24), match.index);
    const abbreviation = /\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|(?:[a-z]\.)+[a-z])$/i;
    if (end < text.length && match[0] === '.' && abbreviation.test(prefix)) continue;
    appendBounded(output, text.slice(start, end), limit, wordEnds);
    start = end;
  }
  appendBounded(output, text.slice(start), limit, wordEnds);
}

export function speechSegments(source: string, limit: number, wordEnds?: WordEnds): SpeechSegment[] {
  if (!Number.isSafeInteger(limit) || limit < 2) throw new RangeError('朗读片段长度至少为 2');
  const text = normalizeSpeechText(source).trim();
  const output: SpeechSegment[] = [];
  let cursor = 0;
  // A comma alone is often inaudible after a one-syllable number. Render
  // the number with its own intonation, then apply one measured short gap.
  const begins = /(?:^|[。！？；!?;\n][ \t]*|[ \t]+)(?=[A-Za-z1-9（(①-⑳一二三四五六七八九十百])/gu;
  for (const match of text.matchAll(begins)) {
    const index = match.index + match[0].length;
    if (index < cursor) continue;
    if (/^[ \t]+$/.test(match[0])) {
      if (!cursor || (/[a-zA-Z]/.test(text[match.index - 1] ?? '') && /[A-Za-z]/.test(text[index] ?? ''))) continue;
    }
    const marker = listMarker(text.slice(index, index + 24));
    if (!marker) continue;
    appendSentences(output, text.slice(cursor, index), limit, wordEnds);
    const previous = output.at(-1);
    if (previous?.boundary === 'none') previous.boundary = 'clause';
    const number = marker.number;
    if (number.length > limit) appendBounded(output, number, limit, wordEnds);
    else output.push({ text: number.length < limit ? number + '，' : number, boundary: 'marker' });
    cursor = index + marker.length;
  }
  appendSentences(output, text.slice(cursor), limit, wordEnds);
  return output;
}

// Keep the list prefix and its first phrase in one seekable clip. In
// particular, "next" and restoring a checkpoint cannot strand the index.
export function speechUnits(source: string, limit: number, wordEnds?: WordEnds): SpeechUnit[] {
  const parts = speechSegments(source, limit, wordEnds);
  const units: SpeechUnit[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    const next = parts[i + 1];
    if (part.boundary === 'marker' && next && next.boundary !== 'marker') {
      units.push({ ...next, marker: part.text });
      i++;
    } else units.push(part);
  }
  return units;
}

// Only the new digit strings, option letters and ordinal recordings can
// change the timing of a previously prepared paragraph.
export function changesSpelling(source: string, units = speechUnits(source, 84)) {
  return units.some(unit => unit.marker || unit.boundary === 'marker'
    || /^[一二三四五六七八九十][。.]?$/.test(unit.text)
    || (/[a-zA-Z]/.test(unit.text) && spokenParts(unit.text, 0).some(part => part.kind === 'letter')))
    || (/[0-9０-９]/.test(source) && spellDigitStrings(source.normalize('NFKC')) !== source.normalize('NFKC'));
}
