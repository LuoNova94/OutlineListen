import assert from 'node:assert/strict';
import { test } from 'node:test';

import { reconcileRecognition } from '../src/domain/document/recognition-merge.ts';

const top = { x: 0.2, y: 0.2, width: 0.4, height: 0.1 };
const bottom = { ...top, y: 0.6 };

test('stable paragraph IDs follow geometry when OCR changes text or reorders repeated lines', () => {
  assert.deepEqual(reconcileRecognition([
    { id: 't', kind: 'paragraph', text: '相同', region: top, protected: true },
    { id: 'b', kind: 'paragraph', text: '相同', region: bottom, protected: false },
  ], [
    { kind: 'paragraph', text: '相同', region: bottom },
    { kind: 'paragraph', text: '修订识别', region: top },
  ]), { matchedIds: ['b', 't'], keepIds: [], retireIds: [] });
});

test('ambiguous OCR replacements leave protected content for review', () => {
  assert.deepEqual(reconcileRecognition([
    { id: 'manual', kind: 'paragraph', text: '修订', region: top, protected: true },
    { id: 'other', kind: 'paragraph', text: '其他', region: top, protected: false },
  ], [{ kind: 'paragraph', text: '无法确定匹配', region: top }]), {
    matchedIds: [undefined], keepIds: ['manual'], retireIds: ['other'],
  });
});

test('immutable Markdown paragraphs with repeated text reconcile by their source order', () => {
  assert.deepEqual(reconcileRecognition([
    { id: 'a', kind: 'paragraph', text: '重复', protected: false },
    { id: 'b', kind: 'paragraph', text: '重复', protected: true },
  ], [
    { kind: 'paragraph', text: '重复' }, { kind: 'paragraph', text: '重复' },
  ]).matchedIds, ['a', 'b']);
});

test('keeps a protected paragraph when two new regions are equally plausible replacements', () => {
  assert.deepEqual(reconcileRecognition([
    { id: 'confirmed', kind: 'paragraph', text: '原始识别', region: top, protected: true },
  ], [
    { kind: 'paragraph', text: '拆分结果一', region: top },
    { kind: 'paragraph', text: '拆分结果二', region: top },
  ]), { matchedIds: [undefined, undefined], keepIds: ['confirmed'], retireIds: [] });
});
