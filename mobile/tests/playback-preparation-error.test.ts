import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import type { PlaybackParagraphWithLayout } from '../src/domain/playback/scope.ts';

const fixture = Symbol.for('playback-preparation-error-fixture');
const fixtureAccess = 'globalThis[Symbol.for("playback-preparation-error-fixture")]';
const fake = (code: string) => `data:text/javascript,${encodeURIComponent(code)}`;
const modules = new Map([
  ['expo', fake('export const uuid = { v5: (value) => value };')],
  ['@/database', fake(`
    export const openAppDatabase = async () => ({ getFirstAsync: async () => ({ kind: 'pdf', page_count: 3 }) });
    export const withAppTransaction = () => { throw Error('unexpected transaction'); };
  `)],
  ['./audio', fake(`
    export const resolveSpeechVoice = async gender => ({ gender, profile: 'test-voice' });
    export const prepareParagraph = (...args) => ${fixtureAccess}.prepareParagraph(...args);
  `)],
  ['./settings', fake(`
    export const getSetting = async (_key, fallback) => fallback;
    export const setSetting = () => { throw Error('unexpected settings change'); };
  `)],
  ['./reader', fake(`
    export const readBookPlaybackPage = (...args) => ${fixtureAccess}.readBookPlaybackPage(...args);
    export const inspectPdf = () => { throw Error('unexpected inspection'); };
    export const readPlaybackParagraphs = () => { throw Error('unexpected scoped selection'); };
  `)],
]);
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  const url = modules.get(specifier) ?? (specifier.startsWith('@/')
    ? new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href : undefined);
  return url ? { url, shortCircuit: true } : nextResolve(specifier, context);
} });
const { bookStartChoices, planSelection } = await import('../src/repositories/playback.ts');
hooks.deregister();

function paragraph(pageNumber: number, text: string): PlaybackParagraphWithLayout {
  return {
    id: `paragraph-${pageNumber}`, pageId: `page-${pageNumber}`, pageNumber, kind: 'paragraph', text, revision: 1,
    sourceX: null, sourceY: null, sourceWidth: null, sourceHeight: null,
  };
}

const selection = { documentId: 'pdf', title: '样例', scope: { kind: 'book' as const } };
const options = { rate: 1, rounds: 1, voice: 'female' as const, readCode: false };

test('PDF preparation stops on a failed paragraph and identifies its page and a short readable excerpt', async t => {
  const pages: number[] = [];
  const excerpt = `第二页 样文${'文'.repeat(33)}𠀀`;
  const failingText = paragraph(2, `\u202E第二页\n\t\u0000${excerpt.slice(4)}省略的文字`);
  Object.defineProperty(globalThis, fixture, { configurable: true, value: {
    async readBookPlaybackPage(_documentId: string, _kind: string, page: number) {
      pages.push(page);
      return [page === 2 ? failingText : paragraph(page, '正文')];
    },
    async prepareParagraph({ id, pageNumber }: PlaybackParagraphWithLayout) {
      if (pageNumber === 2) throw new Error('Caused by: 这段文字未能合成朗读。');
      return { id, uris: ['first.wav'] };
    },
  } });
  t.after(() => Reflect.deleteProperty(globalThis, fixture));

  const plan = await planSelection(selection, options, new AbortController().signal);
  const turns = plan.prepareTurns();
  assert.equal((await turns.next()).value?.paragraph?.pageNumber, 1);
  await assert.rejects(turns.next(), {
    message: `第 2 页有一段文字无法朗读。请前往该页核对文字。片段「${excerpt}…」`,
  });
  assert.equal((await turns.next()).done, true);
  assert.deepEqual(pages, [1, 2]);
});

test('a decorative logo does not delay the first batch, and next-page recognition overlaps the rest of the current page', { timeout: 3000 }, async t => {
  const events: string[] = [];
  const secondPage = Promise.withResolvers<void>();
  Object.defineProperty(globalThis, fixture, { configurable: true, value: {
    async readBookPlaybackPage(_documentId: string, _kind: string, page: number) {
      events.push(`read ${page}`);
      if (page === 1) return [
        { ...paragraph(1, 'CPA'), id: 'logo', sourceOrigin: 'ocr', sourceY: 0.05, sourceHeight: 0.02 },
        { ...paragraph(1, '第一章'), id: 'title', kind: 'heading', sourceY: 0.18, sourceHeight: 0.04 },
        { ...paragraph(1, '正文内容。'), id: 'body', sourceY: 0.32, sourceHeight: 0.04 },
        { ...paragraph(1, '再读一句。'), id: 'next', sourceY: 0.4, sourceHeight: 0.04 },
      ];
      await secondPage.promise;
      throw new Error('第 2 页无法播放');
    },
    async prepareParagraph({ id }: PlaybackParagraphWithLayout) {
      events.push(`speech ${id}`);
      return { id, uris: [`${id}.wav`] };
    },
  } });
  t.after(() => Reflect.deleteProperty(globalThis, fixture));

  const plan = await planSelection(selection, options, new AbortController().signal);
  const entered: number[] = [];
  const turns = plan.prepareTurns(page => entered.push(page));
  assert.equal((await turns.next()).value?.paragraph?.id, 'body');
  assert.deepEqual(events, ['read 1', 'speech body']);
  assert.equal((await turns.next()).value?.paragraph?.id, 'next');
  assert.deepEqual(events, ['read 1', 'speech body', 'read 2', 'speech next']);
  assert.deepEqual(entered, [1]);
  secondPage.resolve();
  await assert.rejects(turns.next(), /第 2 页无法播放/);
  assert.deepEqual(entered, [1, 2]);
  assert.equal((await turns.next()).done, true);
});

test('whole-PDF preparation keeps body text and excludes headings on later pages too', async t => {
  function line(page: number, id: string, text: string, top: number, kind = 'paragraph', height = 0.02) {
    return { ...paragraph(page, text), id, kind, sourceX: 0.16, sourceY: top, sourceHeight: height };
  }
  const pages = [
    [
      line(1, 'header-1', '教材校样', 0.05),
      line(1, 'heading', '第一章 准备', 0.16, 'heading'),
      line(1, 'body-1', '请先核对图中的细节。', 0.24),
      line(1, 'figure', '图 1 实验步骤', 0.46),
      line(1, 'table', '材料, 数量, 厂商', 0.52, 'table_row'),
      line(1, 'reference', '图 1 展示了三种常见现象。', 0.56),
      line(1, 'footer-1', '第 1 页', 0.95),
    ],
    [
      line(2, 'header-2', '教材校样', 0.05),
      line(2, 'section-2', '二、讨论', 0.14),
      line(2, 'body-2', '请先核对图中的细节。', 0.25),
      line(2, 'table-caption', '表 2 试验结果', 0.35),
      line(2, 'column-labels', '方式 成功 失败', 0.38),
      line(2, 'numeric-row-1', '方案甲 50 10', 0.41),
      line(2, 'numeric-row-2', '方案乙 40 20', 0.44),
      line(2, 'after-table', '后续按第一种方案准备。', 0.47),
      line(2, 'source', '资料来源：实验附表', 0.65),
      line(2, 'footer-2', '第 2 ⻚', 0.95),
    ],
    [line(3, 'footer-3', '— 3 —', 0.95)],
  ];
  const read: number[] = [];
  const synthesized: string[] = [];
  Object.defineProperty(globalThis, fixture, { configurable: true, value: {
    async readBookPlaybackPage(_documentId: string, _kind: string, page: number) {
      read.push(page);
      return pages[page - 1];
    },
    async prepareParagraph({ id }: PlaybackParagraphWithLayout) {
      synthesized.push(id);
      return { id, uris: [`${id}.wav`] };
    },
  } });
  t.after(() => Reflect.deleteProperty(globalThis, fixture));

  const plan = await planSelection(selection, options, new AbortController().signal);
  const entered: number[] = [];
  const batches = await Array.fromAsync(plan.prepareTurns(page => entered.push(page)));
  const expected = ['body-1', 'reference', 'body-2', 'after-table'];
  assert.deepEqual(read, [1, 2, 3]);
  assert.deepEqual(entered, [1, 2, 3]);
  assert.deepEqual(synthesized, expected);
  assert.deepEqual(batches.map(batch => batch.paragraph?.id), [...expected, undefined]);
  assert.equal(batches.at(-1)?.isFinal, true);
});

test('only body audio repeats, and an old checkpoint on a heading moves to the following body', async t => {
  const pages = [
    ['基础会计学', '张三 主编', '示例出版社'],
    ['目  录', '第一章 概述 ····· 3', '第二章 存货……12'],
    ['第一章 会计基础', '第一节 基本概念', '会计以货币作为主要计量单位。', '第二节 记录方法', '继续说明。'],
  ];
  const inputs: string[] = [];
  Object.defineProperty(globalThis, fixture, { configurable: true, value: {
    async readBookPlaybackPage(_documentId: string, _kind: string, page: number) {
      return pages[page - 1]!.map((text, index) => ({ ...paragraph(page, text), id: `${page}-${index}` }));
    },
    async prepareParagraph({ text, id }: PlaybackParagraphWithLayout) {
      inputs.push(text);
      return { id, uris: [`${id}.wav`] };
    },
  } });
  t.after(() => Reflect.deleteProperty(globalThis, fixture));
  const entered: number[] = [];
  const plan = await planSelection(selection, { ...options, rounds: 2 }, new AbortController().signal);
  const turns = await Array.fromAsync(plan.prepareTurns(page => entered.push(page)));
  assert.deepEqual(entered, [1, 2, 3]);
  assert.deepEqual(inputs, ['会计以货币作为主要计量单位。', '继续说明。']);
  assert.deepEqual(turns.flatMap(turn => turn.clips.map(clip => clip.paragraphId)), ['3-2', '3-4', '3-2', '3-4']);
  const resume = await planSelection(selection, options, new AbortController().signal, { pageNumber: 3, paragraphId: '3-3' });
  assert.equal((await resume.prepareTurns().next()).value?.paragraph?.id, '3-4');
});

test('wrapped PDF text reaches the voice in one turn and study labels never swallow the following prose', async t => {
  const pages = [
    ['【重点】', '会计以货币作为', '主要计量单位。', '重点：每笔业务都要有凭证。'],
    ['样例', '第二节 成本核算', '（次重点）', '本节的重点是核算方法。', '重点关注凭证。'],
    ['次 重 点 部 分', '核算时，', '按对象归集费用。'],
  ].map((page, i) => page.map((text, j) => ({
    ...paragraph(i + 1, text), id: `${i + 1}-${j}`, sourceX: 0.14, sourceY: 0.2 + j * 0.03, sourceHeight: 0.02,
  })));
  const original = structuredClone(pages);
  const inputs: string[] = [];
  Object.defineProperty(globalThis, fixture, { configurable: true, value: {
    async readBookPlaybackPage(_documentId: string, _kind: string, page: number) { return pages[page - 1]; },
    async prepareParagraph({ text, id }: PlaybackParagraphWithLayout) {
      inputs.push(text);
      return { id, uris: [id + '.wav'] };
    },
  } });
  t.after(() => Reflect.deleteProperty(globalThis, fixture));
  const plan = await planSelection(selection, options, new AbortController().signal);
  const turns = await Array.fromAsync(plan.prepareTurns());
  assert.deepEqual(inputs, ['会计以货币作为主要计量单位。', '每笔业务都要有凭证。', '本节的重点是核算方法。', '重点关注凭证。', '核算时，', '按对象归集费用。']);
  assert.deepEqual(turns.flatMap(turn => turn.clips.map(clip => clip.paragraphId)), ['1-1', '1-3', '2-3', '2-4', '3-1', '3-2']);
  assert.deepEqual(pages, original);
});

test('a selected page or line streams to the end without touching earlier pages, including after resuming', async t => {
  const read: number[] = [];
  const rows = [
    ['第二章 会计', '【重点】', '前段尚未结束', '从这里开始。然后继续。', '本页结尾。'],
    ['次重点', '最后一页。'],
  ].map((page, i) => page.map((text, j) => ({
    ...paragraph(i + 2, text), id: `${i + 2}-${j}`, sourceX: 0.14, sourceY: 0.2 + j * 0.03, sourceHeight: 0.02,
  })));
  Object.defineProperty(globalThis, fixture, { configurable: true, value: {
    async readBookPlaybackPage(_id: string, _kind: string, page: number) {
      if (page < 2) throw Error('the first page cannot be recognized');
      read.push(page);
      return rows[page - 2];
    },
    async prepareParagraph({ id }: PlaybackParagraphWithLayout) { return { id, uris: [id + '.wav'] }; },
  } });
  t.after(() => Reflect.deleteProperty(globalThis, fixture));
  const signal = new AbortController().signal;
  const choices = await bookStartChoices({ id: 'pdf', kind: 'pdf', title: '样例' }, 2, signal);
  assert.deepEqual(choices.map(row => row.id), ['2-2', '2-3', '2-4']);
  assert.deepEqual(read.splice(0), [2]);
  const byPage = { ...selection, scope: { ...selection.scope, startPage: 2 } };
  const byLine = { ...selection, scope: { ...byPage.scope, startParagraphId: choices[1]!.id } };
  const pagePlan = await planSelection(byPage, options, signal);
  assert.deepEqual([pagePlan.firstPage, pagePlan.lastPage], [2, 3]);
  const entered: number[] = [];
  const pageTurns = await Array.fromAsync(pagePlan.prepareTurns(page => entered.push(page)));
  assert.deepEqual(entered, [2, 3]);
  assert.deepEqual(read.splice(0), [2, 3]);
  assert.equal(pageTurns[0]?.paragraph?.text, '前段尚未结束从这里开始。');
  const linePlan = await planSelection(byLine, options, signal);
  assert.notEqual(linePlan.key, pagePlan.key);
  const turns = await Array.fromAsync(linePlan.prepareTurns());
  assert.deepEqual(turns.map(item => item.paragraph?.text), ['从这里开始。然后继续。', '本页结尾。', '最后一页。', undefined]);
  const again = await planSelection(byLine, { ...options, rounds: 2 }, signal);
  const repeated = await Array.fromAsync(again.prepareTurns());
  assert.deepEqual(repeated.flatMap(item => item.clips.map(clip => clip.paragraphId)), ['2-3', '2-4', '3-1', '2-3', '2-4', '3-1']);
  const switched = await planSelection(byLine, { ...options, voice: 'male' }, signal, { pageNumber: 2, paragraphId: '2-3' });
  assert.equal((await switched.prepareTurns().next()).value?.paragraph?.text, '从这里开始。然后继续。');
  read.length = 0;
  const resumed = await planSelection(byLine, options, signal, { pageNumber: 3, paragraphId: '3-1' });
  assert.equal((await resumed.prepareTurns().next()).value?.paragraph?.text, '最后一页。');
  assert.deepEqual(read, [3]);
  const stale = await planSelection({ ...byLine, scope: { ...byLine.scope, startParagraphId: 'removed' } }, options, signal);
  await assert.rejects(stale.prepareTurns().next(), /重新选择/);
  for (const startPage of [0, 1.5, 4]) {
    await assert.rejects(planSelection({ ...selection, scope: { kind: 'book', startPage } }, options, signal), /起读页码/);
  }
});
