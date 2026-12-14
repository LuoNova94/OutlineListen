import assert from 'node:assert/strict';
import test from 'node:test';
import { appleReading, appleVoice, appleVoiceLabel } from '../src/services/tts/apple.ts';
import { speechUnits } from '../src/services/tts/segments.ts';

test('iPhone uses downloaded quality first, never silently changing gender or Mandarin region', () => {
  const basic = { id: 'ting', name: '婷婷', language: 'zh-CN', gender: 'female', quality: 1, offline: null } as const;
  const shu = { ...basic, id: 'shu', name: '语舒' };
  const male = { ...basic, id: 'li', gender: 'male', name: '李牧' } as const;
  const better = { ...basic, id: 'ting-enhanced', name: '婷婷（优化音质）', quality: 2 };
  const voices = [basic, shu, { ...basic, id: 'other', quality: 3, language: 'zh-TW' }];
  assert.equal(appleVoice(voices, 'female'), shu);
  assert.equal(appleVoice(voices, 'male'), undefined);
  assert.equal(appleVoice([male, ...voices, better], 'female'), better);
  assert.equal(appleVoice([better, male], 'male'), male);
  assert.equal(appleVoiceLabel(better), better.name);
  assert.equal(appleVoiceLabel(male), '李牧（标准音质）');
});

test('Apple reads options, mixed initials and ordinal prefixes inside their complete utterance', () => {
  const read = (text: string) => speechUnits(text, 84).map(appleReading);
  assert.deepEqual(read('1. 核对编号123456。通过CPA考试。'), ['一，核对编号一二三四五六。', '通过 C P A 考试。']);
  assert.deepEqual(read('Ａ．现金 B、银行存款 C、固定资产 D、应收账款'), ['A，现金', 'B，银行存款', 'C，固定资产', 'D，英收账款']);
  assert.deepEqual(read('编号A-001256。'), ['编号 A 零零一二五六。']);
  assert.deepEqual(read('A student and I like Apple.'), ['A student and I like Apple.']);
  assert.deepEqual(read('应付账款为123456元。重分类。'), ['英付账款为123456元。', '崇分类。']);
  assert.deepEqual(read('2026年12月13日，增长3.5%。'), ['2026年12月13日，增长百分之3.5。']);
});

test('manual Apple voices stay separate by gender and fall back to automatic when removed', () => {
  const female = { id: 'shu', gender: 'female', language: 'zh-CN', name: '语舒', quality: 1, offline: null } as const;
  const enhanced = { ...female, id: 'ting', name: '婷婷', quality: 2 };
  const male = { ...female, gender: 'male', id: 'li', name: '李牧' } as const;
  const other = { ...male, id: 'other', quality: 2 };
  const all = [enhanced, male, female, other];
  const choices = { female: 'shu', male: 'li' };
  assert.equal(appleVoice(all, 'female', choices), female);
  assert.equal(appleVoice(all, 'male', choices), male);
  assert.equal(appleVoice([enhanced, male], 'female', choices), enhanced);
  assert.equal(appleVoice(all, 'female', { female: male.id }), enhanced);
  assert.equal(appleVoice(all, 'male', { female: female.id }), other);
  assert.equal(appleVoice([male], 'female', choices), undefined);
});
