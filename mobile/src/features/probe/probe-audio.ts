import { Directory, File, Paths } from 'expo-file-system';
import { outlineNative } from '../../../modules/outline-native';
import { buildPreparedQueue, type PlaybackClip } from '@/domain/playback/prepared-queue';

const excerpts = [
  { id: 'p1', parts: [
    { name: 'p1-0', text: '学习资料保存在设备上。' },
    { name: 'p1-1-v2', text: '这两句话属于同一个段落。' },
  ] },
  { id: 'p2', parts: [
    { name: 'p2-0', text: '部门边际贡献等于部门销售收入，减去部门变动成本总额。' },
  ] },
];

export type ProbePlan = {
  voiceId: string;
  rounds: number;
  rate: number;
};

export type PreparedProbe = { plan: ProbePlan; clips: PlaybackClip[]; newlyGenerated: number };

const root = new Directory(Paths.document, 'probe-v1');
const manifest = new File(root, 'queue.json');

export async function prepareProbe(plan: ProbePlan, resume: boolean): Promise<PreparedProbe> {
  root.create({ idempotent: true, intermediates: true });
  let newlyGenerated = 0;
  const files = new Directory(root, encodeURIComponent(plan.voiceId));
  files.create({ idempotent: true });
  const prepared = [];
  for (const { id, parts } of excerpts) {
    const uris = [];
    for (const { name, text } of parts) {
      const file = new File(files, `${name}.wav`);
      if (!file.exists || !file.size) {
        const staged = new File(files, `${name}.partial.wav`);
        if (staged.exists) staged.delete();
        try {
          await outlineNative.synthesize(text, plan.voiceId, staged.uri);
          if (!staged.exists || !staged.size) throw new Error('合成没有生成音频文件');
          if (file.exists) file.delete();
          await staged.move(file);
          newlyGenerated++;
        } finally {
          // File.move changes the staged object's URI on supported platforms.
          const partial = new File(files, `${name}.partial.wav`);
          if (partial.exists) partial.delete();
        }
      }
      uris.push(file.uri);
    }
    prepared.push({ id, uris });
  }

  const clips = buildPreparedQueue(prepared, plan.rounds);
  await outlineNative.preparePlayback(clips, plan.rate, '翻页听 · 本地朗读验证', resume);
  await manifest.write(JSON.stringify(plan));
  return { plan, clips, newlyGenerated };
}

export async function restoreProbe() {
  if (!manifest.exists) throw new Error('请先准备并播放一组样例');
  const { voiceId, rounds, rate }: ProbePlan = JSON.parse(await manifest.text());
  return prepareProbe({ voiceId, rounds, rate }, true);
}
