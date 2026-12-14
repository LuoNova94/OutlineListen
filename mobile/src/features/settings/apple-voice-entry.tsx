import { useEffect, useRef, useState } from 'react';
import { AppState, Pressable, StyleSheet, Text, View } from 'react-native';
import { outlineNative, type Voice } from '../../../modules/outline-native';
import { Action, color, Icon, Panel, styles } from '@/components/screen';
import { PlaybackSheet } from '@/features/player/playback-options';
import type { VoiceGender } from '@/repositories/audio';
import { getAppleVoiceChoices, saveAppleVoiceChoices } from '@/repositories/settings';
import { appleReading, appleVoice, appleVoiceLabel, appleVoices, type AppleVoiceChoices } from '@/services/tts/apple';
import { speechUnits } from '@/services/tts/segments';
import { usePlayer } from '@/stores/player';

const example = speechUnits('1. 核对编号123456。通过 CPA 考试后，会计师应当如实记录销售收入。', 84)
  .map(appleReading).join('');
const groups = { female: '女声', male: '男声' } as const;

function VoiceList({ voices, choices, saving, select }: {
  voices: Voice[]; choices: AppleVoiceChoices; saving: boolean;
  select: (gender: VoiceGender, id?: string) => void;
}) {
  const [playing, setPlaying] = useState<string>();
  const [problem, setProblem] = useState('');
  const request = useRef(0);

  useEffect(() => {
    function stop() {
      request.current++;
      void outlineNative.stopAppleVoicePreview?.().catch(() => {});
    }
    const subscription = AppState.addEventListener('change', state => {
      if (state !== 'active') { stop(); setPlaying(undefined); }
    });
    return () => { subscription.remove(); stop(); };
  }, []);

  async function preview(voice: Voice) {
    const id = ++request.current;
    setProblem('');
    setPlaying(playing === voice.id ? undefined : voice.id);
    try {
      if (playing === voice.id) {
        await outlineNative.stopAppleVoicePreview?.();
        return;
      }
      const player = usePlayer.getState();
      if (player.prepared && ['playing', 'buffering', 'waiting'].includes(player.status?.state ?? '')) {
        await player.pause();
      }
      if (id !== request.current) return;
      if (!outlineNative.previewAppleVoice) throw new Error();
      await outlineNative.previewAppleVoice(voice.id, example);
    } catch {
      if (id === request.current) setProblem('无法试听这个声音，请检查语音是否已下载。');
    } finally {
      if (id === request.current) setPlaying(undefined);
    }
  }

  return <>
    {problem && <Text accessibilityLiveRegion="polite" style={ui.error}>{problem}</Text>}
    {(['female', 'male'] as const).map(gender => {
      const installed = appleVoices(voices, gender);
      const best = installed[0];
      const chosen = installed.find(v => v.id === choices[gender]);
      return <View key={gender} style={ui.section}>
        <Text accessibilityRole="header" style={styles.heading}>{groups[gender]}</Text>
        <Panel>
          {!best ? <Text style={styles.detail}>没有可用的普通话{groups[gender]}，请先下载声音。</Text> : <>
            <Pressable accessibilityRole="radio" accessibilityLabel={groups[gender] + '自动选择，' + appleVoiceLabel(best)}
              accessibilityState={{ checked: !chosen, disabled: saving }}
              disabled={saving} onPress={() => select(gender)}
              style={({ pressed }) => [ui.row, pressed && styles.pressed]}>
              <Icon name={!chosen ? 'checkmark-circle' : 'ellipse-outline'} tint={!chosen ? color.green : color.muted} />
              <View style={ui.expand}>
                <Text style={ui.label}>自动选择</Text>
                <Text style={styles.detail}>优先使用高音质 · {appleVoiceLabel(best)}</Text>
              </View>
            </Pressable>
            {choices[gender] && !chosen && <Text style={styles.detail}>原选声音已不可用，暂用自动选择。</Text>}
            {installed.map(voice => {
              const checked = chosen?.id === voice.id;
              const listening = playing === voice.id;
              const label = appleVoiceLabel(voice);
              return <View key={voice.id} style={[ui.row, ui.voice]}>
                <Pressable accessibilityRole="radio" accessibilityLabel={label}
                  accessibilityState={{ checked, disabled: saving }} disabled={saving}
                  onPress={() => select(gender, voice.id)}
                  style={({ pressed }) => [ui.expand, ui.row, pressed && styles.pressed]}>
                  <Icon name={checked ? 'checkmark-circle' : 'ellipse-outline'} tint={checked ? color.green : color.muted} />
                  <Text style={[ui.label, ui.expand]}>{label}</Text>
                </Pressable>
                <Pressable accessibilityRole="button" accessibilityLabel={listening ? '停止试听' : '试听' + label}
                  onPress={() => void preview(voice)}
                  style={({ pressed }) => [ui.preview, listening && styles.filled, pressed && styles.pressed]}>
                  <Icon name={listening ? 'stop' : 'play'} size={15} tint={listening ? color.white : color.green} />
                  <Text style={[styles.actionText, listening && styles.filledText]}>{listening ? '停止' : '试听'}</Text>
                </Pressable>
              </View>;
            })}
          </>}
        </Panel>
      </View>;
    })}
  </>;
}

export function AppleVoiceEntry({ voices, gender, available, retry }: {
  voices: Voice[]; gender: VoiceGender; available: boolean | null | undefined; retry: () => void;
}) {
  const [visible, setVisible] = useState(false);
  const [choices, setChoices] = useState<AppleVoiceChoices | null>();
  const [message, setMessage] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const writing = useRef(false);
  useEffect(() => {
    let active = true;
    void getAppleVoiceChoices().then(value => { if (active) setChoices(value); })
      .catch(() => { if (active) setChoices(null); });
    return () => { active = false; };
  }, [attempt]);

  async function select(group: VoiceGender, id?: string) {
    if (writing.current || !choices || choices[group] === id) return;
    writing.current = true;
    setSaving(true);
    setMessage('');
    const next = { ...choices, [group]: id };
    try {
      await saveAppleVoiceChoices(next);
      setChoices(next);
    } catch {
      setMessage('保存失败，请重新选择。');
    } finally {
      writing.current = false;
      setSaving(false);
    }
  }

  const selected = choices && appleVoice(voices, gender, choices);
  const loading = choices === undefined || available === undefined;
  const failed = choices === null || available === null;
  const summary = loading ? '读取中…' : failed ? '无法读取' : selected ? appleVoiceLabel(selected) : '未安装';
  return <>
    <Pressable accessibilityRole="button" accessibilityLabel={'苹果语音，' + summary}
      onPress={() => setVisible(true)} style={({ pressed }) => [ui.row, pressed && styles.pressed]}>
      <Text style={ui.label}>苹果语音</Text>
      <Text style={[ui.expand, ui.summary]}>{summary}</Text>
      <Icon name="chevron-forward" size={16} tint={color.muted} />
    </Pressable>
    {visible && <PlaybackSheet title="苹果语音" close={() => setVisible(false)}>
      <Text style={styles.detail}>点选声音后自动保存，下次准备朗读或切换音色时生效。试听会暂停当前朗读。</Text>
      {message && <Text style={ui.error} accessibilityLiveRegion="polite">{message}</Text>}
      {failed ? <Action label="重新读取声音" onPress={() => { retry(); setAttempt(n => n + 1); }} />
        : loading || !choices ? <Text style={styles.detail}>正在读取声音…</Text>
        : <VoiceList voices={voices} choices={choices} saving={saving} select={select} />}
      <View style={ui.section}>
        <Text accessibilityRole="header" style={styles.heading}>下载更多声音</Text>
        <Text selectable style={styles.detail}>在 iPhone「设置」中搜索「旁白」，进入「语音」下载普通话声音。无需开启旁白，返回后列表会自动更新。</Text>
      </View>
    </PlaybackSheet>}
  </>;
}

const ui = StyleSheet.create({
  section: { gap: 9 },
  row: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 10 },
  expand: { flex: 1 },
  label: { color: color.ink, fontSize: 16, lineHeight: 24, fontWeight: '500' },
  summary: { color: color.muted, fontSize: 15, lineHeight: 22, textAlign: 'right' },
  voice: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.line, paddingTop: 10 },
  preview: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4,
    paddingHorizontal: 12, borderRadius: 13, backgroundColor: color.mint },
  error: { color: color.danger, fontSize: 14, lineHeight: 21 },
});
