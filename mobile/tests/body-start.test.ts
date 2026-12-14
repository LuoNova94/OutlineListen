import assert from 'node:assert/strict';
import test from 'node:test';
import { fromFirstBody, needsCoverCheck } from '../src/domain/playback/body-start.ts';
import { bodyParagraphs } from '../src/domain/playback/body-reading.ts';
import type { PlaybackParagraphWithLayout } from '../src/domain/playback/scope.ts';

function row(text: string, layout: Partial<PlaybackParagraphWithLayout> = {}): PlaybackParagraphWithLayout {
  return {
    pageId: 'one', pageNumber: 1, revision: 1, id: text, text, kind: 'paragraph',
    sourceX: 0.15, sourceY: 0.25, sourceWidth: 0.35, sourceHeight: 0.01, ...layout,
  };
}

test('a lone centered line needs supporting evidence before it is treated as a cover', () => {
  const first = [row('会计基础与成本核算', { sourceX: 0.398, sourceY: 0.435, sourceWidth: 0.204, sourceHeight: 0.019 })];
  assert.ok(needsCoverCheck(first));
  assert.deepEqual(fromFirstBody(first, '样例', 'pdf', 4, [row('⽬ 录')]), []);
  assert.deepEqual(fromFirstBody(first, '样例', 'pdf', 2, [row('这是第二页。')]), first);
  assert.deepEqual(fromFirstBody(first, first[0]!.text, 'pdf', 1), first);
  assert.deepEqual(bodyParagraphs(first, first[0]!.text, 'pdf'), first);
});

test('only clear title and label forms are silent, including when labels share a line with prose', () => {
  const lines = [
    row('第二章：计量'), row('一、重点部分'), row('【次重点：】记录成本。'),
    row('重点、次重点'), row('数量的单位是件。（重点）'), row('重点关注金额。'),
    row('第一章介绍了基本概念'), row('和核算方法。'), row('重点：这里要读。', { isCorrected: 1 }),
    row('第二节 标题', { kind: 'heading' }), row('【重点】\n只读本句。'),
  ];
  const speech = bodyParagraphs(lines, '文档', 'pdf');
  assert.deepEqual(speech.map(item => item.text), [
    '记录成本。', '数量的单位是件。', '重点关注金额。', '第一章介绍了基本概念和核算方法。',
    '重点：这里要读。', '只读本句。',
  ]);
  assert.deepEqual(speech.map(item => !!item.derivedText), [true, true, false, true, false, true]);
});

test('OCR continuations keep all words once, with separate anchors for consecutive sentences', () => {
  const lines = ['会计以', '货币为主要单位。核算时需', '要注意', '成本。'].map((text, index) =>
    row(text, { id: String(index), sourceOrigin: 'ocr', sourceY: 0.1 + index * 0.016 }));
  const speech = bodyParagraphs(lines, '资料', 'images');
  assert.deepEqual(speech.map(({ id, text }) => [id, text]), [
    ['0', '会计以货币为主要单位。'], ['1', '核算时需要注意成本。'],
  ]);
  const distinct = [row('左栏'), row('右栏', { sourceX: 0.55 }), row('新页', { pageId: 'two', pageNumber: 2, sourceX: 0.55 })];
  assert.deepEqual(bodyParagraphs(distinct, '资料', 'pdf'), distinct);
  assert.deepEqual(bodyParagraphs(lines, '资料', 'markdown'), lines);
});

test('stop at the first body line, including short and corrected passages', () => {
  const body = [row('从这里读'), row('第二节 成本'), row('后续正文。')];
  const cover = [row('会计入门'), row('主编：张三')];
  assert.deepEqual(fromFirstBody([...cover, ...body], '资料', 'pdf', 2), body);
  const title = row('会计入门', { sourceY: 0.1, sourceHeight: 0.022 });
  assert.deepEqual(fromFirstBody([title, ...body], '资料', 'pdf', 1), body);
  for (const first of [row('第一章讲了什么？'), row('第一节', { isCorrected: 1 }), row('一、准备材料')]) {
    const content = [first, ...body];
    assert.deepEqual(fromFirstBody(content, '资料', 'pdf', 1), content);
  }
  const md = [row('文档', { kind: 'heading' }), row('开始', { kind: 'heading' }), ...body];
  assert.deepEqual(fromFirstBody(md, '文档', 'markdown', 1), body);
});

test('a new numbered item never joins the unpunctuated end of the preceding PDF item', () => {
  const lines = ['1. 记录资产', '2、会计', '核算应当完整', '（3）银行存款'].map((text, i) => row(text, { sourceY: 0.2 + i * 0.02 }));
  assert.deepEqual(bodyParagraphs(lines, '教材', 'pdf').map(p => p.text), ['1. 记录资产', '2、会计核算应当完整', '（3）银行存款']);
});
