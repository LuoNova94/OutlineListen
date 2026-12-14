import type { Voice } from '../../../modules/outline-native';
import type { speechUnits } from './segments.ts';
import { spellAsLetters } from './spelling.ts';

type Gender = 'female' | 'male';
export type AppleVoiceChoices = Partial<Record<Gender, string>>;

// Use the best available mainland Mandarin voice of the requested gender.
// Resolve once per queue so a download cannot change a partly prepared book.
export function appleVoices(voices: Voice[], gender: Gender) {
  const preferred = gender === 'female' ? '语舒' : '李牧';
  return voices.filter(v => v.language === 'zh-CN' && v.gender === gender)
    .sort((a, b) => (b.quality ?? 1) - (a.quality ?? 1)
      || Number(b.name === preferred) - Number(a.name === preferred)
      || a.id.localeCompare(b.id));
}

export function appleVoice(voices: Voice[], gender: Gender, choices: AppleVoiceChoices = {}) {
  const installed = appleVoices(voices, gender);
  return installed.find(v => v.id === choices[gender]) ?? installed[0];
}

export function appleVoiceLabel(voice: Voice) {
  const quality = voice.quality === 3 ? '优质音质' : voice.quality === 2 ? '优化音质' : '标准音质';
  return /[（(].+[）)]$/.test(voice.name) ? voice.name : voice.name + '（' + quality + '）';
}

// Local pronunciation hints affect only the string sent to AVSpeechSynthesizer.
const pronunciations = new Map([
  ['应付账款', '英付账款'], ['应收账款', '英收账款'], ['重分类', '崇分类'],
]);

export function appleReading(unit: ReturnType<typeof speechUnits>[number]) {
  let text = unit.text.replace(/([A-Z])-(?=[零一二三四五六七八九])/gu, '$1 ');
  for (const [term, hint] of pronunciations) text = text.replaceAll(term, hint);

  // Preserve words and punctuation. Mark each initial with spaces while
  // keeping the option, its answer and all initials in one utterance.
  const spelled = text.replace(/[a-zA-Z]+(?:['’][a-zA-Z]+)*/g, (word, at: number) => {
    return spellAsLetters(text, word, at) ? ' ' + [...word.toUpperCase()].join(' ') + ' ' : word;
  });
  return ((unit.marker ?? '') + spelled).replace(/[ \t]+/g, ' ').replace(/ ([，。！？、；：,.!?;:])/gu, '$1').trim();
}
