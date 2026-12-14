import assert from 'node:assert/strict';
import test from 'node:test';
import { silenceWav } from '../src/domain/playback/prepared-queue.ts';
import { wavDurationMs } from '../src/services/audio/wav.ts';
import { hasSpeechText, speechSegments, speechTailMs, speechUnits } from '../src/services/tts/segments.ts';

test('reads WAV duration in milliseconds and rejects incomplete files', () => {
  const wav = silenceWav(3, 1.5);
  assert.equal(wavDurationMs(wav), 4500);
  assert.throws(() => wavDurationMs(wav.subarray(0, 43)), /没有可播放/);
});

test('partitions long speech at punctuation without breaking surrogate pairs', () => {
  const chunks = speechSegments('第一句。第二句。好𠀀好𠀀好𠀀', 6);
  assert.equal(chunks.map(chunk => chunk.text).join(''), '第一句。第二句。好𠀀好𠀀好𠀀');
  assert.ok(chunks.every(({ text }) => text.length <= 6 && !/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(text)));
});

test('splits a long sentence at a clause before splitting within words', () => {
  assert.deepEqual(speechSegments('先读这一小句，再读下一小句。', 9), [
    { text: '先读这一小句，', boundary: 'clause' }, { text: '再读下一小句。', boundary: 'sentence' },
  ]);
  assert.deepEqual(speechSegments('The price is 3.14 and the reading continues.', 26).map(chunk => chunk.text), [
    'The price is 3.14 and the', 'reading continues.',
  ]);
});

test('reads through line and paragraph breaks, with the same pauses as unwrapped text', () => {
  const chunks = speechSegments('她说：“先看指标，再看趋势。”下一句！\r\n继续读\n\n最后一段', 100);
  assert.deepEqual(chunks, [
    { text: '她说：“先看指标，再看趋势。”', boundary: 'sentence' },
    { text: '下一句！', boundary: 'sentence' },
    { text: '继续读最后一段', boundary: 'none' },
  ]);
  assert.deepEqual(chunks, speechSegments('她说：“先看指标，再看趋势。”下一句！继续读最后一段', 100));
  assert.deepEqual(speechSegments('这是\n   一句，\n换了\u2028好几\u2029行\n。', 100),
    [{ text: '这是一句，换了好几行。', boundary: 'sentence' }]);
  assert.deepEqual(speechSegments('Dr.\nLi reads\nEnglish.\nNext sentence.', 100),
    speechSegments('Dr. Li reads English. Next sentence.', 100));
  assert.deepEqual(speechSegments('总额为 3.14.\n2027 年继续。', 100).map(part => part.text),
    ['总额为 3.14.', '2027 年继续。']);
});

test('expands easily skipped percentages and selected initialisms in synthesis text', () => {
  assert.deepEqual(speechSegments('核对 PDF 和 OCR，完成率１８．５％。Dr. Li will check 3.14. 然后继续。', 100).map(chunk => chunk.text), [
    '核对 P D F 和 O C R，完成率百分之18.5。', 'Dr. Li will check 3.14.', '然后继续。',
  ]);
  assert.equal(speechSegments('同比下降-2.5%，收入＝销售额－成本。', 100)[0]?.text, '同比下降负百分之2.5，收入等于销售额减去成本。');
  assert.deepEqual(speechSegments('＋１，２３４．５％．下一个指标。', 100).map(chunk => chunk.text), [
    '正百分之1234.5.', '下一个指标。',
  ]);
});

test('only punctuation adds silence to individual PDF rows and long chunks', () => {
  const tail = (line: string) => speechTailMs(speechSegments(line, 100).at(-1)!.boundary);
  assert.equal(tail('上一页的正文还没说完'), 0);
  assert.equal(tail('接着读下一行'), 0);
  assert.ok(tail('短停，') > 0);
  assert.ok(tail('短停，') < tail('句末。'));
  for (const end of ['、', '：', ',', ':', '，”']) assert.equal(tail('一句' + end), tail('短停，'));
  for (const end of ['！', '？', '……', '。”', '；', '!', '?', '.']) assert.equal(tail('一句' + end), tail('句末。'));
  assert.deepEqual(speechSegments('很长很长没有标点的一行文字', 5).map(part => speechTailMs(part.boundary)), [0, 0, 0]);
});

test('does not submit PDF decoration as a standalone utterance', () => {
  assert.deepEqual(speechSegments('第一句话。◆◇★☆\n——\n第二句话。', 100), [
    { text: '第一句话。', boundary: 'sentence' },
    { text: '第二句话。', boundary: 'sentence' },
  ]);
  assert.equal(hasSpeechText('※ ◆ —— \uFFFD'), false);
  assert.equal(hasSpeechText('𠀀'), true);
  assert.deepEqual(speechSegments('±', 100), [{ text: '正负', boundary: 'none' }]);
});

test('speaks PDF compatibility glyphs and technical abbreviations without changing the source', () => {
  const original = '\u0000⻔店第 〇 ⻚⽂字：pdf、GPT，co\u00adoperate。';
  assert.equal(speechSegments(original, 100)[0]?.text, '门店第 零 页文字：p d f、G P T，cooperate。');
  assert.equal(original.at(0), '\u0000');
});

test('spells CPA in actual text-layer titles and scanned sentences', () => {
  assert.deepEqual(speechSegments('CPA\n备考ＣＰＡ时，请核对 cpa。', 100), [
    { text: 'C P A备考C P A时，请核对 c p a。', boundary: 'sentence' },
  ]);
});

test('spoken list indices have a dedicated short pause, ordinary numbers and line wraps do not', () => {
  assert.deepEqual(speechSegments('1. 会计的基本职能。\n（２）出纳。③银行存款。', 84), [
    { text: '一，', boundary: 'marker' }, { text: '会计的基本职能。', boundary: 'sentence' },
    { text: '二，', boundary: 'marker' }, { text: '出纳。', boundary: 'sentence' },
    { text: '三，', boundary: 'marker' }, { text: '银行存款。', boundary: 'sentence' },
  ]);
  assert.ok(speechTailMs('marker') > speechTailMs('clause') && speechTailMs('marker') < speechTailMs('sentence'));
  assert.deepEqual(speechSegments('１． 现金 2、存款 3) 应收账款', 84).map(x => x.text),
    ['一，', '现金', '二，', '存款', '三，', '应收账款']);
  assert.deepEqual(speechSegments('（一）会\n计。十二、存款。123. 借贷。', 84).map(x => x.text),
    ['一，', '会计。', '十二，', '存款。', '一百二十三，', '借贷。']);
  assert.deepEqual(speechUnits('应付账款余额为1,234.56元。１，２３４万元。', 84), [
    { text: '应付账款余额为1234.56元。', boundary: 'sentence' }, { text: '1234万元。', boundary: 'sentence' },
  ]);
  for (const text of ['3.14元。', '1.2.3 节。', '2025 年度。', '1 个月。', '3 人参加。', '10:30 开始。']) {
    assert.deepEqual(speechSegments(text, 84), [{ text, boundary: 'sentence' }]);
  }
});

test('a required length cut honors Chinese words, compound terms and numbers without inserting gaps', () => {
  const text = '公司确认应付账款的金额。';
  const chunks = speechSegments(text, 6, () => [2, 4, 6, 8, 9, 11]);
  assert.equal(chunks[0]?.text, '公司确认');
  assert.equal(chunks[0]?.boundary, 'none');
  assert.ok(chunks.some(c => c.text.includes('应付账款')));
  assert.equal(chunks.map(c => c.text).join(''), text);
  assert.equal(speechSegments('按照规定进行核算。', 5, () => [2, 4, 6, 8])[0]?.text, '按照规定');
  const amount = speechSegments('本期余额是1234.56元。', 9);
  assert.ok(amount.some(c => c.text.includes('1234.56')));
});

test('combines each number with the first sentence of its own list item', () => {
  assert.deepEqual(speechUnits('1. 银行存款属于资\n产吗？接着看。（２）核对应付账款的金额。\n③重分类。', 84), [
    { text: '银行存款属于资产吗？', marker: '一，', boundary: 'sentence' },
    { text: '接着看。', boundary: 'sentence' },
    { text: '核对应付账款的金额。', marker: '二，', boundary: 'sentence' },
    { text: '重分类。', marker: '三，', boundary: 'sentence' },
  ]);
  assert.deepEqual(speechUnits('3.14 元。12、应收账款。\n（十）', 84), [
    { text: '3.14 元。', boundary: 'sentence' },
    { text: '应收账款。', marker: '十二，', boundary: 'sentence' },
    { text: '十，', boundary: 'marker' },
  ]);
});

test('a long sentence keeps accounting phrases, currency units and possessive particles together', () => {
  const everyChar = (value: string) => Array.from({ length: value.length }, (_, i) => i + 1);
  for (const word of ['应付职工薪酬', '银行存款', '资产负债表', '重分类为', '1，234.56万元']) {
    const line = '确认的金额包括' + word + '以及其他项目。';
    const units = speechUnits(line, 12, everyChar);
    assert.ok(units.some(unit => unit.text.includes(word.replace('，', ''))), word);
    assert.equal(units.map(unit => unit.text).join(''), line.replace('，', ''));
    assert.ok(units.slice(0, -1).every(unit => unit.boundary === 'none'));
  }
  const units = speechUnits('应当核对金额的准确性。', 6, () => [2, 4, 6, 7, 10]);
  assert.equal(units[0]?.text, '应当核对');
});

test('a verb beside 会计 cannot leak 行 into the following word at a length boundary', () => {
  const each = (s: string) => Array.from({ length: s.length }, (_, i) => i + 1);
  const text = '依法进行会计核算并按规定确认收入。';
  for (const size of [6, 7, 8]) {
    const clips = speechUnits(text, size, each);
    assert.equal(clips.map(c => c.text).join(''), text);
    assert.ok(clips.some(c => c.text.includes('进行')));
    assert.ok(clips.some(c => c.text.includes('会计核算')));
  }
  assert.equal(speechUnits('应当进\n行会计核算。', 84)[0]?.text, '应当进行会计核算。');
});
