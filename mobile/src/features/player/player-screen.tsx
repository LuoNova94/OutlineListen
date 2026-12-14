import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import Slider from '@react-native-community/slider';
import { Stack, router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { PlaybackStatus } from '../../../modules/outline-native';
import { Action, Icon, IconButton, ReadingProgress, Screen, color, styles } from '@/components/screen';
import { SpeechProgressView } from '@/components/speech-progress';
import { getListenOptions, saveListenOptions, type ListenOptions, type VoiceGender } from '@/repositories/playback';
import { sameSelection, usePlayer } from '@/stores/player';
import { PlaybackOptions, VoiceChoices } from './playback-options';

const statusLabels: Record<PlaybackStatus['state'], string> = {
  idle: '就绪', preparing: '正在准备', playing: '正在收听', paused: '已暂停', waiting: '正在收听',
  buffering: '正在准备下一段', completed: '播放完成', error: '播放异常',
};
const scopeLabels = { book: '全书', chapter: '当前章节', page: '当前页', paragraph: '单段', custom: 'A–B 复读' };

function time(milliseconds: number) {
  const seconds = Math.floor(milliseconds / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export default function PlayerScreen() {
  const selection = usePlayer(state => state.selection);
  const resumeOptions = usePlayer(state => state.resumeOptions);
  const prepared = usePlayer(state => state.prepared);
  const status = usePlayer(state => state.status);
  const busy = usePlayer(state => state.busy);
  const progress = usePlayer(state => state.speechProgress?.documentId === selection?.documentId ? state.speechProgress : undefined);
  const switchingVoice = usePlayer(state => state.switchingVoice);
  const sessionError = usePlayer(state => state.error);
  const [options, setOptions] = useState<ListenOptions>();
  const [showOptions, setShowOptions] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [scrubbing, setScrubbing] = useState<number>();
  const [applyNew, setApplyNew] = useState(false);
  const [saving, setSaving] = useState(false);
  const insets = useSafeAreaInsets();
  const dragIndex = useRef<number | undefined>(undefined);
  const restoredFor = useRef<object | undefined>(undefined);

  useEffect(() => {
    let attached = true;
    if (resumeOptions) setOptions(resumeOptions);
    else getListenOptions().then(next => {
      if (attached) setOptions(next);
    }).catch(error => { if (attached) setFeedback(String(error)); });
    setApplyNew(false);
    return () => { attached = false; };
  }, [selection, resumeOptions]);

  useEffect(() => {
    if (!selection || !resumeOptions || busy || sessionError || sameSelection(prepared?.selection, selection) || restoredFor.current === selection) return;
    restoredFor.current = selection;
    void usePlayer.getState().start(selection, resumeOptions, 'restore');
  }, [busy, prepared, resumeOptions, selection, sessionError]);

  async function perform(operation: () => Promise<void>) {
    setFeedback('');
    try { await operation(); } catch (error) { setFeedback(error instanceof Error ? error.message : String(error)); }
  }

  const queue = sameSelection(selection, prepared?.selection) ? prepared : undefined;
  const state = queue ? status : undefined;
  const current = state && queue?.clips[Math.min(state.index, queue.clips.length - 1)];
  const paragraph = queue?.paragraphs.find(item => item.id === current?.paragraphId);
  const duration = Math.max(0, state?.durationMs ?? 0);
  const elapsed = Math.min(duration, scrubbing ?? state?.positionMs ?? 0);
  const playing = state?.state === 'playing' || state?.state === 'waiting' || state?.state === 'buffering';
  const maySeek = current?.kind === 'speech' && duration > 0;
  const settings = applyNew ? options : queue?.options ?? options;
  const activeSettings = queue?.options ?? settings;
  const canSwitchCurrentVoice = Boolean(queue && state?.state !== 'completed');
  const totalTurns = queue?.paragraphCount ? queue.paragraphCount * (queue.options.rounds ?? 1) : 0;
  const currentRound = queue?.options.rounds === null ? state?.cycle ?? 1 : current?.round ?? 1;
  const mayRetry = Boolean(sessionError && !queue?.complete && !busy);
  const statusLabel = state ? statusLabels[state.state]
    : busy ? (selection?.scope.kind === 'book' ? '正在读取全文' : '正在准备音频') : '准备收听';
  const canStart = Boolean(selection && settings) && (!busy || Boolean(queue));
  const actionable = selection && settings && activeSettings;

  function playPause() {
    if (!selection || !settings) return;
    void perform(async () => {
      const player = usePlayer.getState();
      if (playing) await player.pause();
      else if (mayRetry) await player.start(selection, settings, 'play', true);
      else if (queue && state?.state !== 'completed' && !applyNew) await player.play();
      else {
        setApplyNew(false);
        await player.start(selection, settings, 'play', Boolean(resumeOptions && !queue && !applyNew));
      }
    });
  }

  function save(next: ListenOptions) {
    setShowOptions(false);
    if (settings && next.rate === settings.rate && next.rounds === settings.rounds && next.readCode === settings.readCode) return;
    setOptions(next);
    const restart = Boolean(queue && (queue.options.rounds !== next.rounds || queue.options.readCode !== next.readCode));
    setApplyNew(restart);
    setSaving(true);
    void perform(async () => {
      if (queue && queue.options.rate !== next.rate) await usePlayer.getState().changeRate(next.rate);
      await saveListenOptions(next);
    }).finally(() => setSaving(false));
  }

  function chooseVoice(voice: VoiceGender) {
    if (!settings || switchingVoice) return;
    void perform(async () => {
      if (canSwitchCurrentVoice) {
        await usePlayer.getState().changeVoice(voice);
        const next = usePlayer.getState().prepared;
        if (next?.options.voice !== voice || !sameSelection(next.selection, selection)) return;
        setOptions(draft => ({ ...(draft ?? settings), voice }));
      } else {
        setOptions({ ...settings, voice });
        setApplyNew(Boolean(queue));
      }
      await saveListenOptions({ ...await getListenOptions(), voice });
    });
  }

  return <View style={styles.screen}>
    <Stack.Screen options={{ title: '播放器' }} />
    <Screen>
    {!actionable ? <View style={ui.empty}>
      <Icon name="headset-outline" size={46} />
      <Text style={styles.heading}>{selection ? '正在读取播放设置' : '选择要收听的资料'}</Text>
      {!selection && <Action label="回到书架" onPress={() => router.replace('/')} />}
    </View> : <>
      <View style={ui.titleGroup}>
        <Text style={styles.title} numberOfLines={3}>{selection.title}</Text>
        <Text style={styles.detail}>{selection.scope.kind === 'book' && selection.scope.startPage
          ? '连续朗读' : scopeLabels[selection.scope.kind]}{paragraph ? ` · 第 ${paragraph.pageNumber} 页` : ''}
          {queue?.pageCount && paragraph ? ` / 共 ${queue.pageCount} 页` : ''}</Text>
      </View>
      <View style={ui.reading}>
        <View style={ui.titleRow}>
          <View style={ui.live}>
            <Icon name="headset-outline" size={18} tint={color.accent} />
            <Text style={ui.caption}>{statusLabel}</Text>
          </View>
          {current && activeSettings.rounds !== 1 && <Text style={ui.caption}>第 {currentRound}{activeSettings.rounds === null ? ' 轮' : ` / ${activeSettings.rounds} 轮`}</Text>}
          <Pressable accessibilityRole="button" accessibilityLabel="查看原文" hitSlop={10}
            onPress={() => router.dismissTo({
              pathname: '/reader/[id]',
              params: { id: selection.documentId, page: paragraph ? String(paragraph.pageNumber) : undefined, paragraph: paragraph?.id },
            })} style={ui.live}>
            <Text style={ui.original}>原文</Text><Icon name="arrow-forward" size={16} tint={color.accent} />
          </Pressable>
        </View>
        {paragraph ? <Text selectable numberOfLines={expanded ? undefined : 5} style={ui.readingText}>{paragraph.text}</Text>
          : <Text style={ui.readingText}>播放后显示正在朗读的文字。</Text>}
        {paragraph && paragraph.text.length > 96 && <Pressable accessibilityRole="button" onPress={() => setExpanded(!expanded)}>
          <Text style={ui.expand}>{expanded ? '收起原文' : '展开原文'}</Text>
        </Pressable>}
        {maySeek && <><Slider accessibilityLabel="当前音频进度" minimumValue={0} maximumValue={Math.max(1, duration)}
          minimumTrackTintColor={color.accent} maximumTrackTintColor="#537267" thumbTintColor={color.accent}
          disabled={!maySeek} value={elapsed} style={ui.slider}
          onSlidingStart={value => { dragIndex.current = state?.index; setScrubbing(value); }}
          onValueChange={value => { if (dragIndex.current !== undefined) setScrubbing(value); }}
          onSlidingComplete={value => {
            const index = dragIndex.current;
            dragIndex.current = undefined;
            setScrubbing(undefined);
            if (index !== undefined) void perform(() => usePlayer.getState().seek(value, index));
          }} />
        <View style={ui.titleRow}><Text style={ui.time}>{time(elapsed)}</Text><Text style={ui.time}>{time(duration)}</Text></View></>}
      </View>
      {applyNew && queue && <Action label="重新播放以应用设置" icon="refresh-outline" disabled={busy} onPress={() => {
        setApplyNew(false);
        void usePlayer.getState().start(selection, settings, 'play');
      }} />}
      {(!queue?.complete || busy) && <View style={ui.offline}>
        <View style={ui.offlineBody}>
          {progress ? <SpeechProgressView progress={progress} /> : <>
            <Text style={styles.heading}>离线准备</Text>
            <Text style={styles.detail}>提前生成音频，方便锁屏收听。</Text>
          </>}
          {busy && progress?.background === false && <Text style={styles.detail}>暂时无法在后台解析，请保持应用打开。</Text>}
          {!progress && queue && busy && (totalTurns
            ? <ReadingProgress value={queue.turnsReady / totalTurns} label="音频准备进度" />
            : <Text style={styles.detail}>已准备 {queue.paragraphs.length} 段</Text>)}
        </View>
        {busy ? <Action label="取消准备" onPress={() => void perform(() => usePlayer.getState().cancel())} />
          : !queue?.complete ? <Action label="准备" onPress={() => void usePlayer.getState().start(selection, settings, 'download', Boolean(resumeOptions))} /> : <Icon name="checkmark-circle" />}
      </View>}
      {(feedback || sessionError) ? <Text selectable accessibilityLiveRegion="polite" style={ui.error}>{feedback || sessionError}</Text> : null}
      {mayRetry && <Action label="重试并继续播放" onPress={() => void perform(() => usePlayer.getState().start(selection, settings, 'play', true))} />}
    </>}
    </Screen>
    {actionable && <View style={[ui.dock, { paddingBottom: Math.max(10, insets.bottom) }]}>
      <View style={ui.transport}>
        <IconButton label="上一段" icon="play-skip-back" disabled={!queue} onPress={() => void perform(() => usePlayer.getState().step(-1))} />
        <Pressable accessibilityRole="button" accessibilityLabel={playing ? '暂停' : '播放'} disabled={!canStart}
          accessibilityState={{ disabled: !canStart, busy: busy && !queue }}
          style={({ pressed }) => [ui.primary, !canStart && styles.disabled, pressed && styles.pressed]} onPress={playPause}>
          {busy && !queue ? <ActivityIndicator color={color.white} /> : <Icon name={playing ? 'pause' : 'play'} size={31} tint={color.white} />}
        </Pressable>
        <IconButton label="下一段" icon="play-skip-forward" disabled={!queue} onPress={() => void perform(() => usePlayer.getState().step(1))} />
      </View>
      <View style={ui.voiceControls}>
        <VoiceChoices voice={canSwitchCurrentVoice ? activeSettings.voice : settings.voice} switching={switchingVoice}
          disabled={saving || (busy && !queue)} onChange={chooseVoice} />
        <Action label={`${activeSettings.rate}× · 倍速与循环`} icon="options-outline" disabled={saving || !!switchingVoice || (busy && !queue)}
          onPress={() => setShowOptions(true)} />
      </View>
    </View>}
    {showOptions && settings && <PlaybackOptions options={settings} close={() => setShowOptions(false)} apply={save} />}
  </View>;
}

const ui = StyleSheet.create({
  titleGroup: { gap: 4 },
  titleRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12 },
  reading: { borderRadius: 28, borderCurve: 'continuous', padding: 21, backgroundColor: color.green, gap: 13 },
  live: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  original: { color: color.accent, fontWeight: '600', fontSize: 15, lineHeight: 24 },
  caption: { color: color.darkMuted, fontSize: 13, lineHeight: 20 },
  readingText: { color: color.white, fontSize: 21, lineHeight: 35, fontWeight: '500', paddingVertical: 14, minHeight: 112 },
  expand: { color: color.accent, fontSize: 14, paddingVertical: 8 },
  slider: { width: '100%', height: 30, marginBottom: -8 },
  time: { color: color.darkMuted, fontSize: 13, fontVariant: ['tabular-nums'] },
  dock: { backgroundColor: color.white, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.line, paddingTop: 10, paddingHorizontal: 12, gap: 10 },
  transport: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 25 },
  voiceControls: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: 8 },
  primary: { width: 64, height: 64, borderRadius: 32, backgroundColor: color.green, alignItems: 'center', justifyContent: 'center' },
  offline: { backgroundColor: color.white, borderColor: color.line, borderWidth: 1, borderRadius: 17, flexDirection: 'row', padding: 14, gap: 12, alignItems: 'center' },
  offlineBody: { flex: 1, gap: 6 },
  empty: { padding: 24, alignItems: 'center', gap: 16, marginTop: 20 },
  error: { color: color.danger, fontSize: 15, lineHeight: 23 },
});
