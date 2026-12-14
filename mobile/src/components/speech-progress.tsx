import { StyleSheet, Text, View } from 'react-native';
import type { SpeechProgress } from '@/services/tts/preparation';
import { color } from './screen';

export function speechProgressLabel(progress: SpeechProgress) {
  const { currentPage, state } = progress;
  if (state === 'ready') return '语音已就绪';
  if (state === 'interrupted') return '语音解析已暂停';
  if (state === 'failed') return `第 ${currentPage} 页解析失败`;
  return `语音解析 · 第 ${currentPage} 页`;
}

export function SpeechProgressView({ progress }: { progress: SpeechProgress }) {
  const { completedPages, totalPages, state } = progress;
  const label = speechProgressLabel(progress);
  const ready = state === 'ready';
  return <View style={ui.container}>
    <View style={ui.row}>
      <Text style={[ui.label, state === 'failed' && ui.error]}>{label}</Text>
      <Text style={ui.count}>{completedPages} / {totalPages} 页已完成</Text>
    </View>
    {!ready && <View accessibilityRole="progressbar" accessibilityLabel={label}
      accessibilityValue={{ min: 0, max: totalPages, now: completedPages, text: `已完成 ${completedPages} 页，共 ${totalPages} 页` }}
      style={ui.track}>
      <View style={[ui.fill, { width: `${completedPages * 100 / totalPages}%` }]} />
    </View>}
  </View>;
}

const ui = StyleSheet.create({
  container: { gap: 6 },
  row: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 8 },
  label: { fontSize: 13, lineHeight: 19, color: color.green, fontWeight: '600' },
  count: { fontSize: 13, lineHeight: 19, color: color.muted, fontVariant: ['tabular-nums'] },
  track: { height: 4, borderRadius: 2, backgroundColor: color.mint, overflow: 'hidden' },
  fill: { height: '100%', backgroundColor: color.green, borderRadius: 2 },
  error: { color: color.danger },
});
