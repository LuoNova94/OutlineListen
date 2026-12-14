import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Platform, Pressable, StyleSheet, Switch, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { Link } from 'expo-router';
import { outlineNative, type Voice } from '../../../modules/outline-native';
import { Action, Icon, Panel, Screen, color, styles } from '@/components/screen';
import { RateChoices, RoundChoices, VoiceChoices, playbackRoundPresets, roundLabel } from '@/features/player/playback-options';
import { audioCacheBytes, clearAudioCache } from '@/repositories/audio';
import { drainFileDeletions } from '@/repositories/library';
import { getListenOptions, saveListenOptions, type ListenOptions } from '@/repositories/playback';
import { appleVoice } from '@/services/tts/apple';
import { AppleVoiceEntry } from './apple-voice-entry';
import { neuralSpeechAvailable } from '@/services/tts/neural';
import { usePlayer } from '@/stores/player';

function resourceLabel(available: boolean | null | undefined) {
  return available === undefined ? '读取中' : available === null ? '无法读取' : available ? '可用' : '不可用';
}

function cacheLabel(bytes: number | null | undefined) {
  if (bytes === undefined) return '读取中';
  if (bytes === null) return '无法读取';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

function ValueRow({ title, value }: { title: string; value: string }) {
  return <View style={ui.row}>
    <Text style={ui.label}>{title}</Text>
    <Text style={ui.value}>{value}</Text>
  </View>;
}

export default function SettingsScreen() {
  const { fontScale, width } = useWindowDimensions();
  const [showHelp, setShowHelp] = useState(false);
  const [options, setOptions] = useState<ListenOptions | null>();
  const [pendingOptions, setPendingOptions] = useState<ListenOptions>();
  const [optionsMessage, setOptionsMessage] = useState('');
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [showRounds, setShowRounds] = useState(false);
  const [customRounds, setCustomRounds] = useState<string>();
  const [roundError, setRoundError] = useState('');
  const [cacheBytes, setCacheBytes] = useState<number | null>();
  const [cacheMessage, setCacheMessage] = useState('');
  const [clearing, setClearing] = useState(false);
  const [hasOCR, setHasOCR] = useState<boolean | null>();
  const [voices, setVoices] = useState<Voice[]>([]);
  const [voiceAttempt, setVoiceAttempt] = useState(0);
  const [hasSpeech, setHasSpeech] = useState<boolean | null>();
  const saving = useRef(false);
  const clearingCache = useRef(false);
  const preparing = usePlayer(state => state.busy || Boolean(state.switchingVoice));

  useEffect(() => {
    let active = true;
    void getListenOptions().then(value => { if (active) setOptions(value); })
      .catch(() => { if (active) setOptions(null); });
    return () => { active = false; };
  }, [loadAttempt]);

  useEffect(() => {
    let active = true;
    void audioCacheBytes().then(value => { if (active) setCacheBytes(value); })
      .catch(() => { if (active) setCacheBytes(null); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    function refreshVoices() {
      void outlineNative.capabilities().then(({ ocr, voices }) => {
        if (!active) return;
        setHasOCR(ocr);
        if (Platform.OS === 'ios') {
          setVoices(voices);
          setHasSpeech(Boolean(appleVoice(voices, 'female') && appleVoice(voices, 'male')));
        }
      }).catch(() => {
        if (!active) return;
        setHasOCR(null);
        if (Platform.OS === 'ios') setHasSpeech(null);
      });
    }
    refreshVoices();
    if (Platform.OS !== 'ios') {
      void neuralSpeechAvailable().then(value => { if (active) setHasSpeech(value); })
        .catch(() => { if (active) setHasSpeech(null); });
    }
    const listener = Platform.OS === 'ios' ? AppState.addEventListener('change', state => {
      if (state === 'active') refreshVoices();
    }) : undefined;
    return () => { active = false; listener?.remove(); };
  }, [voiceAttempt]);

  async function change(patch: Partial<ListenOptions>) {
    if (!options || saving.current) return;
    saving.current = true;
    setPendingOptions({ ...options, ...patch });
    setOptionsMessage('');
    try {
      const next = { ...await getListenOptions(), ...patch };
      await saveListenOptions(next);
      setOptions(next);
      if ('rounds' in patch) setShowRounds(false);
    } catch {
      setOptionsMessage('无法保存设置，请重试。');
    } finally {
      saving.current = false;
      setPendingOptions(undefined);
    }
  }

  function toggleRounds() {
    setShowRounds(!showRounds);
    setRoundError('');
    if (options && !playbackRoundPresets.some(rounds => rounds === options.rounds)) setCustomRounds(String(options.rounds));
    else setCustomRounds(undefined);
  }

  function saveCustomRounds() {
    if (customRounds === undefined) return;
    const rounds = Number(customRounds);
    if (!/^\d+$/.test(customRounds) || rounds < 1 || rounds > 100) {
      setRoundError('请输入 1 至 100 次。');
      return;
    }
    void change({ rounds });
  }

  async function clear() {
    if (clearingCache.current) return;
    const { busy, prepared, switchingVoice } = usePlayer.getState();
    if (busy || switchingVoice) return;
    clearingCache.current = true;
    setClearing(true);
    setCacheMessage('');
    try {
      const protectedUris = new Set(prepared?.clips.map(clip => clip.uri));
      await clearAudioCache(protectedUris);
      const latest = usePlayer.getState();
      for (const clip of latest.prepared?.clips ?? []) protectedUris.add(clip.uri);
      const deferred = latest.busy || Boolean(latest.switchingVoice);
      if (!deferred) await drainFileDeletions(protectedUris);
      const remaining = await audioCacheBytes();
      setCacheBytes(remaining);
      if (deferred) setCacheMessage('有音频文件等待下次清理。');
      else setCacheMessage(remaining ? '已保留当前播放需要的音频。' : '音频缓存已清理。');
    } catch {
      setCacheMessage('无法清理音频缓存，请重试。');
    } finally {
      clearingCache.current = false;
      setClearing(false);
    }
  }

  const displayOptions = pendingOptions ?? options;
  const locked = pendingOptions !== undefined;
  const narrow = width / fontScale < 320;
  const available = hasOCR && hasSpeech;
  const unavailable = hasOCR === false || hasSpeech === false;
  const deviceStatus = available ? '离线可用' : unavailable ? '部分不可用'
    : hasOCR === null || hasSpeech === null ? '无法读取' : '读取中';

  return <Screen keyboardShouldPersistTaps="handled">
    <View style={ui.group}>
      <View style={ui.subtitle}>
        <Text accessibilityRole="header" style={styles.heading}>默认收听</Text>
        <Text style={styles.detail}>下次开始收听时生效</Text>
      </View>
      <Panel>
        {options && displayOptions ? <>
          {optionsMessage ? <Text selectable accessibilityLiveRegion="polite" style={ui.error}>{optionsMessage}</Text> : null}
          <View style={narrow ? ui.field : ui.row}>
            <Text style={ui.label}>朗读音色</Text>
            <VoiceChoices voice={displayOptions.voice} disabled={locked} onChange={voice => void change({ voice })} />
          </View>
          {Platform.OS === 'ios' && <>
            <View style={ui.divider} />
            <AppleVoiceEntry voices={voices} gender={displayOptions.voice} available={hasSpeech}
              retry={() => setVoiceAttempt(n => n + 1)} />
          </>}
          <View style={ui.divider} />
          <View style={ui.field}>
            <Text style={ui.label}>播放速度</Text>
            <RateChoices rate={displayOptions.rate} label="默认倍速" disabled={locked} onChange={rate => void change({ rate })} />
          </View>
          <View style={ui.divider} />
          <Pressable accessibilityRole="button" accessibilityLabel={`默认循环，${roundLabel(displayOptions.rounds)}`}
            accessibilityState={{ expanded: showRounds, disabled: locked }} disabled={locked} onPress={toggleRounds}
            style={({ pressed }) => [ui.row, pressed && styles.pressed]}>
            <Text style={ui.label}>循环次数</Text>
            <Text style={ui.value}>{roundLabel(displayOptions.rounds)}</Text>
            <Icon name={showRounds ? 'chevron-up' : 'chevron-down'} size={16} tint={color.muted} />
          </Pressable>
          {showRounds && <View style={ui.field}>
            <RoundChoices rounds={displayOptions.rounds} custom={customRounds !== undefined} disabled={locked}
              onChange={rounds => void change({ rounds })}
              onCustom={() => { setCustomRounds(customRounds ?? ''); setRoundError(''); }} />
            {customRounds !== undefined && <>
              <View style={ui.inputRow}>
                <TextInput style={[styles.input, ui.input]} accessibilityLabel="自定义默认循环次数" keyboardType="number-pad"
                  placeholder="1 至 100 次" placeholderTextColor={color.muted} value={customRounds} editable={!locked}
                  selectTextOnFocus onChangeText={text => { setCustomRounds(text); setRoundError(''); }} onSubmitEditing={saveCustomRounds} />
                <Action label="确定" disabled={locked} onPress={saveCustomRounds} />
              </View>
              {roundError ? <Text selectable accessibilityLiveRegion="polite" style={ui.error}>{roundError}</Text> : null}
            </>}
          </View>}
          <View style={ui.divider} />
          <View style={ui.row}>
            <Text style={ui.label}>朗读代码块</Text>
            <Switch accessibilityLabel="朗读代码块" trackColor={{ true: color.green }} value={Boolean(displayOptions.readCode)} disabled={locked}
              onValueChange={readCode => void change({ readCode })} />
          </View>
        </> : options === null ? <>
          <Text selectable accessibilityLiveRegion="polite" style={ui.error}>无法读取默认收听设置。</Text>
          <Action label="重试" onPress={() => { setOptions(undefined); setLoadAttempt(attempt => attempt + 1); }} />
        </> : <View style={ui.loading}>
          <ActivityIndicator color={color.green} />
          <Text accessibilityLiveRegion="polite" style={styles.detail}>正在读取默认收听设置…</Text>
        </View>}
      </Panel>
    </View>
    <View style={ui.group}>
      <Text accessibilityRole="header" style={styles.heading}>本地存储</Text>
      <Panel>
        <View style={ui.row}>
          <Text style={ui.label}>音频缓存</Text>
          <Text style={ui.value}>{cacheLabel(cacheBytes)}</Text>
          {Boolean(cacheBytes) && <Pressable accessibilityRole="button" accessibilityLabel="清理音频缓存"
            accessibilityState={{ disabled: clearing || preparing, busy: clearing }} disabled={clearing || preparing}
            onPress={() => void clear()}
            style={({ pressed }) => [ui.clear, (clearing || preparing) && styles.disabled, pressed && styles.pressed]}>
            {clearing ? <ActivityIndicator color={color.green} /> : <Text style={styles.actionText}>清理</Text>}
          </Pressable>}
        </View>
        {preparing && Boolean(cacheBytes) ? <Text style={styles.detail}>语音准备完成后即可清理。</Text> : null}
        {cacheMessage ? <Text selectable accessibilityLiveRegion="polite" style={styles.detail}>{cacheMessage}</Text> : null}
        <View style={ui.divider} />
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: showHelp }}
          onPress={() => setShowHelp(value => !value)} style={({ pressed }) => [ui.row, pressed && styles.pressed]}>
          <Text style={ui.label}>设备与帮助</Text>
          <Text style={ui.value}>{deviceStatus}</Text>
          <Icon name={showHelp ? 'chevron-up' : 'chevron-down'} size={16} tint={color.muted} />
        </Pressable>
        {showHelp && <>
          <View style={ui.resources}>
            <ValueRow title="本地文字识别" value={resourceLabel(hasOCR)} />
            <ValueRow title="本地普通话语音" value={resourceLabel(hasSpeech)} />
          </View>
          <Text style={styles.detail}>在阅读页点「选起点」，可从指定页或段落一直读到书末。打开 PDF 后，先准备语音，再点「开始播放」。</Text>
          <Text style={styles.detail}>原件、识别文字和收听进度保存在这台设备上。清理缓存只会移除可重新生成的音频。</Text>
          {__DEV__ && <Link href="/probe" asChild>
            <Pressable accessibilityRole="link" style={({ pressed }) => [ui.row, pressed && styles.pressed]}>
              <Text style={[ui.label, styles.detail]}>设备诊断</Text>
              <Icon name="chevron-forward" size={16} tint={color.muted} />
            </Pressable>
          </Link>}
        </>}
      </Panel>
      {Boolean(cacheBytes) && !showHelp && <Text style={styles.detail}>清理后仍保留原件、识别文字和收听进度。</Text>}
    </View>
  </Screen>;
}

const ui = StyleSheet.create({
  group: { gap: 10 },
  subtitle: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 10 },
  field: { gap: 10 },
  row: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 10 },
  label: { color: color.ink, fontSize: 16, lineHeight: 24, fontWeight: '500', flexGrow: 1, flexShrink: 1 },
  value: { color: color.muted, fontSize: 15, lineHeight: 22, flexShrink: 1, textAlign: 'right', fontVariant: ['tabular-nums'] },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: color.line },
  clear: { minWidth: 60, minHeight: 44, paddingHorizontal: 12, justifyContent: 'center', borderRadius: 13, backgroundColor: color.mint },
  resources: { backgroundColor: color.paper, borderRadius: 14, paddingVertical: 4, paddingHorizontal: 14 },
  inputRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  input: { flexGrow: 1, minWidth: 108 },
  loading: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8 },
  error: { color: color.danger, fontSize: 14, lineHeight: 21 },
});
