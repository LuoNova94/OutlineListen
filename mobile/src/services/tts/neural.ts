import { outlineNative } from '../../../modules/outline-native';

export const neuralVoiceKey = 'kokoro-82m-v1.1-zh-int8';
export const neuralVoices = {
  female: { speaker: 5, gainDb: -1.5 }, // zf_003
  male: { speaker: 90, gainDb: 3 },
} as const;

export async function neuralSpeechAvailable(): Promise<boolean> {
  return await outlineNative.neuralSpeechAvailable?.() ?? false;
}

export async function synthesizeNeural(
  text: string, voice: keyof typeof neuralVoices, outputUri: string, signal?: AbortSignal,
): Promise<void> {
  const { speaker } = neuralVoices[voice];
  if (signal?.aborted) throw new Error('已取消语音准备。');
  if (!outlineNative.synthesizeNeural) throw new Error('当前安装包缺少本地普通话音色。');
  // Give the model a word boundary on both sides of a currency value.
  // Do this after segmentation so the amount stays with its unit.
  const spoken = text.replace(/([ \t]*)(\d+(?:\.\d+)?)[ \t]*([万亿]?元)/g, ' $2 $3').trim();
  await outlineNative.synthesizeNeural(spoken, speaker, outputUri);
}
