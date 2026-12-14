// Recognize a list marker only at the start of a row or sentence. A decimal,
// year, price or chapter number is part of the sentence, not a list marker.
const number = '[1-9]\\d{0,2}|[一二三四五六七八九十百零]{1,5}';
const marked = new RegExp('^(?:[（(]\\s*(' + number + ')\\s*[）)](?:[.、](?!\\d))?|(' + number
  + ')[ \\t]*(?:[、)）]|[.](?![.\\d]))|([①-⑳]))[ \\t]*', 'u');
const spaced = /^([1-9]\d?)[ \t]+(?=[\u3400-\u9fff])(?![年月日天时分秒元角万亿个项次倍份页章条种人笔家吨克米岁点])/u;

function sayNumber(token: string) {
  if (/^[①-⑳]$/u.test(token)) token = String(token.charCodeAt(0) - 0x2460 + 1);
  if (!/^\d+$/.test(token)) return token;
  const digits = '零一二三四五六七八九';
  const n = Number(token);
  const hundreds = Math.floor(n / 100);
  const tens = Math.floor(n / 10) % 10;
  const ones = n % 10;
  return (hundreds ? digits.charAt(hundreds) + '百' : '')
    + (tens ? (tens === 1 && !hundreds ? '' : digits.charAt(tens)) + '十' : hundreds && ones ? '零' : '')
    + (ones ? digits.charAt(ones) : '');
}

export function listMarker(text: string) {
  const head = text.slice(0, 24).replace(/[０-９Ａ-Ｚａ-ｚ．]/g, char => String.fromCharCode(char.charCodeAt(0) - 0xfee0));
  const option = /^(?:[（(]\s*([A-Za-z])\s*[）)](?:[.、])?|([A-Za-z])\s*(?:[、)）]|\.(?![.A-Za-z0-9])))[ \t]*/u.exec(head);
  if (option) return { number: (option[1] || option[2])!.toUpperCase(), length: option[0].length };
  const match = marked.exec(head) ?? spaced.exec(head);
  if (!match) return undefined;
  return { number: sayNumber((match[1] || match[2] || match[3])!), length: match[0].length };
}

// A labelled field starts a new row even without punctuation on the preceding answer.
export function startsReadingItem(text: string) {
  return Boolean(listMarker(text))
    || /^(?:编号|号码|账号|代码|编码|学号|考号|题号|答案|选项)\s*[:：]\s*[\p{L}\p{N}]/u.test(text)
    || /^(?:编号|号码|账号|代码|编码|学号|考号|题号)\s*(?:为|是)?\s*[A-Za-zＡ-Ｚａ-ｚ\d０-９]/u.test(text);
}
