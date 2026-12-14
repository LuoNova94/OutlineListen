const digits = '零一二三四五六七八九';
const identifier = /(?:编号|号码?|账号|代码|编码|序列号|尾号|密码|邮编|电话|手机|学号|考号|卡号|单号|证号|ID|No\.?)[为是：:\s#-]*$/i;
const quantity = /(?:金额|总额|余额|数量|收入|利润|成本|费用|应[收付]账款|资产|负债|增加|减少|增长|下降|合计|共计|总计|总数|单价|价值|价格|共|第|人民币|[￥¥$+\-])(?:为|是|达|约|有|计|[:：\s])*$/;
const unit = /^(?:[万亿千百十元角分块年月日时秒天度周个项次笔件份人家户台本只页章条种倍吨克米岁点股名套张箱辆支%‰]|美元|欧元|日元|英镑|港币|平方|USD|RMB|CNY|kg|km|ml|mm)/i;

// Keep cache selection and seeking in sync with the v13 lexicon and number rules.
export function usesRevisedReading(text: string) {
  return /\d{6}|-\s*\d|(?:应[收付]账款|费用|资产|负债|编号|账号|代码)为/.test(text.normalize('NFKC'));
}

export function spellDigitStrings(source: string) {
  // Run before removing thousands separators. Never reinterpret part of a
  // date, amount or percentage as a standalone string of digits.
  source = source.replace(/([A-Z])－(?=\d)/g, '$1-');
  source = source.replace(/(^|[^\d])(\d(?:[ 、，,]+\d){2,})(?!\d)/g, (_, before: string, seq: string) =>
    before + seq.replace(/\d/g, n => digits.charAt(Number(n))).replace(/ +/g, ''));
  return source.replace(/\d+/g, (number, at: number) => {
    const left = source.slice(Math.max(0, at - 24), at).trimEnd();
    const end = at + number.length;
    const right = source.slice(end, end + 24).trimStart();
    if (/\d[.,，/:：-]$/.test(source.slice(Math.max(0, at - 2), at)) || /^[.,，/:：-]\d/.test(right)) return number;
    // In a code such as A-0123 the dash separates the prefix and digits.
    // Currency and explicit units still take priority over the code heuristic.
    const labelled = identifier.test(left) || /[A-Z]-$/.test(left);
    if (unit.test(right) || (!labelled && quantity.test(left))) return number;
    const code = labelled || /[A-Z]$/.test(left) || /^[A-Z]/.test(right);
    const bare = (!left || /[。！？；!?;：:]$/.test(left)) && (!right || /^[。！？；!?;.]($|\s)/.test(right));
    if (!code && !bare && !/^0\d/.test(number) && number.length < 6) return number;
    if (number.length <= 3 && !code && /^[.、）)]/.test(right) && right.length > 1) return number;
    return Array.from(number, n => digits[Number(n)]).join('');
  });
}

// Keep articles, pronouns, names and ordinary words in their sentence.
export function spellAsLetters(text: string, word: string, at: number) {
  if (word.length > 1) return /^[A-Z]{2,6}$/.test(word) || word === 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  return !(/^[aAI]$/.test(word) && (/^\s+[A-Za-z]{2,}/.test(text.slice(at + 1))
    || /[A-Za-z]{2,}\s+$/.test(text.slice(0, at))));
}

export type SpokenPart = { kind: 'letter' | 'speech'; value: string; tailMs: number };

export function spokenParts(text: string, tailMs: number): SpokenPart[] {
  const parts: SpokenPart[] = [];
  function appendSpeech(value: string) {
    value = value.trim();
    if (!value) return;
    const pause = /[。！？!?;；.]$/.test(value) ? 235 : /[、，,：:]$/.test(value) ? 135 : 0;
    if (/[\p{L}\p{N}]/u.test(value)) {
      // A number printed on its own line uses the stable ordinal recording.
      if (/^[一二三四五六七八九十][。.]?$/.test(value)) value = value[0] + '，';
      parts.push({ kind: 'speech', value, tailMs: pause });
    } else if (pause && parts.length) {
      parts[parts.length - 1]!.tailMs = pause;
    }
  }

  let start = 0;
  for (const match of text.matchAll(/[a-zA-Z]+(?:['’][a-zA-Z]+)*/g)) {
    const word = match[0];
    const end = match.index + word.length;
    if (!spellAsLetters(text, word, match.index)) continue;
    appendSpeech(text.slice(start, match.index));
    for (const letter of word) parts.push({ kind: 'letter', value: letter.toUpperCase(), tailMs: 14 });
    start = end;
  }
  appendSpeech(text.slice(start));
  if (parts.length) parts[parts.length - 1]!.tailMs = tailMs;
  return parts;
}
