import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { changesSpelling, speechUnits } from '../src/services/tts/segments.ts';
import { spokenParts } from '../src/services/tts/spelling.ts';
import { finishSpeechWav, joinSpeechWav, wavDurationMs } from '../src/services/audio/wav.ts';

test('read a string of digits one at a time, retaining leading zeroes', () => {
  for (const [text, spoken] of [
    ['123456', '一二三四五六'], ['１２３４５６。', '一二三四五六。'],
    ['编号是001256。', '编号是零零一二五六。'], ['代码为A0123。', '代码为A零一二三。'],
    ['1 2 3 4 5 6', '一二三四五六'],
  ] as const) {
    assert.equal(speechUnits(text, 84)[0]?.text, spoken);
    assert.ok(changesSpelling(text));
  }
});

test('amounts, years, decimals, units and percentages keep their numerical meaning', () => {
  for (const text of ['123456元。', '123456 件。', '金额为123456。', '2026年12月13日。', '3.1415926。', '第123456页。']) {
    assert.equal(speechUnits(text, 84)[0]?.text, text);
  }
  assert.equal(speechUnits('增长123456%。', 84)[0]?.text, '增长百分之123456。');
  assert.equal(speechUnits('账面余额为123,456.78元。', 84)[0]?.text, '账面余额为123456.78元。');
});

test('spoken options and list numbers each stay attached to the answer on one line or several', () => {
  const options = speechUnits('Ａ．现金 B、应收账款 （Ｃ）存款 D) 资产。', 84);
  assert.deepEqual(options.map(o => o.marker), ['A，', 'B，', 'C，', 'D，']);
  assert.deepEqual(options.map(o => o.text), ['现金', '应收账款', '存款', '资产。']);
  const items = speechUnits('1. 资产\n（２）负债\n③现金\n4）存款\n5、权益\n⑥收入。', 84);
  assert.deepEqual(items.map(i => i.marker), ['一，', '二，', '三，', '四，', '五，', '六，']);
  assert.ok(changesSpelling('（一）核算。'));
  assert.ok(!changesSpelling('如实记录销售收入和税费。'));
});

test('spell option letters and initialisms, preserving ordinary English words', () => {
  const spell = (text: string) => speechUnits(text, 84).flatMap(u =>
    spokenParts((u.marker ?? '') + u.text, 235).filter(p => p.kind === 'letter').map(p => p.value)).join('');
  assert.equal(spell('A、B、C、D。'), 'ABCD');
  assert.equal(spell('请核对CPA、pdf、OCR和ABC。'), 'CPAPDFOCRABC');
  assert.equal(spell('选项（Ｂ）和Ｄ。'), 'BD');
  assert.equal(spell('A student and I will read English. Dr. Li likes Apple.'), '');
  assert.equal(spell('ＰＤＦ、cpa，GDP和API。'), 'PDFCPAGDPAPI');
  assert.deepEqual(spokenParts('C P A。', 235).map(p => p.tailMs), [14, 14, 235]);
});

test('both alphabets contain 26 usable clips and join with sample-accurate timing', () => {
  for (const speaker of [5, 90]) {
    const clips = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map(letter => {
      const bytes = readFileSync(new URL(`../assets/letters-en/${speaker}-${letter}.wav`, import.meta.url));
      const result = finishSpeechWav(bytes, 14, -1.5);
      assert.ok(result !== bytes && wavDurationMs(result) >= 240 && wavDurationMs(result) < 850);
      return result;
    });
    assert.equal(joinSpeechWav(...clips).length, 44 + clips.reduce((sum, c) => sum + c.length - 44, 0));
  }
});

test('read account balances as quantities and account numbers as identifiers', () => {
  assert.equal(speechUnits('本期应收账款为123456。', 84)[0]?.text, '本期应收账款为123456。');
  assert.equal(speechUnits('收入增加123456，成本减少123456。', 84)[0]?.text, '收入增加123456，成本减少123456。');
  assert.equal(speechUnits('编号A-123456。', 84)[0]?.text, '编号A-一二三四五六。');
  assert.equal(speechUnits('编号Ａ－０１２３。', 84)[0]?.text, '编号A-零一二三。');
  assert.equal(speechUnits('账户编号为000123。', 84)[0]?.text, '账户编号为零零零一二三。');
  assert.equal(speechUnits('应付账款余额为123456元。', 84)[0]?.text, '应付账款余额为123456元。');
});
