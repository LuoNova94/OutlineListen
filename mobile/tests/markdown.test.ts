import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseMarkdown } from '../src/services/markdown/index.ts';

test('keeps heading levels, inline text, and intentionally repeated paragraphs in order', () => {
  const result = parseMarkdown([
    '# 第一章', '', '******', '', '同一段含**重点**和*斜体*。', '', '同一段含**重点**和*斜体*。', '',
    '###### 六级标题', '', '行内 `value` 和 ~~仍是原文~~。',
  ].join('\n'));

  assert.deepEqual(result, {
    blocks: [
      { kind: 'heading', text: '第一章', title: '第一章', depth: 1 },
      { kind: 'paragraph', text: '同一段含重点和斜体。' },
      { kind: 'paragraph', text: '同一段含重点和斜体。' },
      { kind: 'heading', text: '六级标题', title: '六级标题', depth: 6 },
      { kind: 'paragraph', text: '行内 value 和 仍是原文。' },
    ],
    warnings: [],
  });
  assert.deepEqual(parseMarkdown('无标题正文').blocks, [{ kind: 'paragraph', text: '无标题正文' }]);
});

test('preserves explicit breaks for display while treating Markdown soft breaks as spaces', () => {
  const { blocks } = parseMarkdown(['第一行  ', '第二行\\', '接着读', '同一句'].join('\r\n'));
  assert.deepEqual(blocks, [{ kind: 'paragraph', text: '第一行\n第二行\n接着读 同一句' }]);
});

test('reads nested lists, quotes, and table cells in source order', () => {
  const result = parseMarkdown([
    '1. 一级', '   - 二级', '     1. 三级', '2. 下一个', '',
    '> 引用中的**原文**', '', '| 科目 | 分数 |', '| :- | -: |', '| 数学 | 90 |', '| 语文 | 92 |',
  ].join('\n'));

  assert.deepEqual(result.blocks, [
    { kind: 'list_item', text: '1. 一级', depth: 1 },
    { kind: 'list_item', text: '二级', depth: 2 },
    { kind: 'list_item', text: '1. 三级', depth: 3 },
    { kind: 'list_item', text: '2. 下一个', depth: 1 },
    { kind: 'quote', text: '引用中的原文' },
    { kind: 'table_row', text: '科目，分数' },
    { kind: 'table_row', text: '数学，90' },
    { kind: 'table_row', text: '语文，92' },
  ]);
});

test('keeps code contents while the option controls whether code is read aloud', () => {
  const source = '说明\n\n```ts\nconst y = 1;\n  console.log(y);\n```\n\n下一段';
  const [before, code, after] = parseMarkdown(source).blocks;

  assert.equal(before?.text, '说明');
  assert.deepEqual(code, { kind: 'code', text: 'const y = 1;\n  console.log(y);', readAloud: false });
  assert.equal(after?.text, '下一段');
  assert.deepEqual(parseMarkdown(source, { readCodeBlocks: true }).blocks[1], { ...code, readAloud: true });
});

test('links and images contribute text labels and no destinations', () => {
  const result = parseMarkdown([
    '[资料](https://example.test/a) 和 ![图注][picture]。', '', '[picture]: https://example.test/image.jpg',
  ].join('\n'));

  assert.deepEqual(result, { blocks: [{ kind: 'paragraph', text: '资料 和 图注。' }], warnings: [] });
});

test('reports unsupported HTML and preserves its content for review', () => {
  const result = parseMarkdown([
    '前<span>中间</span>后', '', '<custom-panel>', '原件内容', '</custom-panel>', '',
    '![](https://example.test/no-alt.jpg)',
  ].join('\n'));

  assert.deepEqual(result.blocks, [
    { kind: 'paragraph', text: '前中间后' },
    { kind: 'other', text: '<custom-panel>\n原件内容\n</custom-panel>', readAloud: false },
  ]);
  assert.ok(result.warnings.some((warning) => /第 1 行.*HTML/.test(warning)));
  assert.ok(result.warnings.some((warning) => /第 3 行.*HTML/.test(warning)));
  assert.ok(result.warnings.some((warning) => /第 7 行.*替代文字/.test(warning)));
});
