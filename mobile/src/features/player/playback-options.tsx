import { useState, type PropsWithChildren } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Action, IconButton, color, styles } from '@/components/screen';
import type { ListenOptions, VoiceGender } from '@/repositories/playback';

const voiceLabels = { female: '女声', male: '男声' } satisfies Record<VoiceGender, string>;
const voiceChoices = ['female', 'male'] as const;
export const playbackRates = [0.75, 0.9, 1, 1.25, 1.5, 1.75, 2] as const;
export const playbackRoundPresets = [1, 3, 5, 10, null] as const;

export function roundLabel(rounds: number | null) {
  return rounds === null ? '无限循环' : rounds === 1 ? '不循环' : `${rounds} 次`;
}

export function RateChoices({ rate, onChange, disabled = false, label = '播放速度' }: {
  rate: number; onChange: (rate: number) => void; disabled?: boolean; label?: string;
}) {
  const { fontScale } = useWindowDimensions();
  const [width, setWidth] = useState(0);
  const minWidth = Math.max(44, 42 * fontScale);
  const wrap = width > 0 && width - 6 < playbackRates.length * minWidth;
  return <View accessibilityRole="radiogroup" accessibilityLabel={label}
    onLayout={event => setWidth(event.nativeEvent.layout.width)}
    style={[ui.segments, ui.rates, disabled && styles.disabled]}>
    {playbackRates.map(value => {
      const selected = value === rate;
      return <Pressable key={value} accessibilityRole="radio" accessibilityLabel={`${value} 倍速`}
        accessibilityState={{ checked: selected, disabled }} disabled={disabled}
        onPress={() => { if (!selected) onChange(value); }}
        style={({ pressed }) => [ui.rate, { flexBasis: wrap ? '24%' : 0, minWidth },
          selected && styles.filled, pressed && styles.pressed]}>
        <Text style={[styles.actionText, ui.rateText, selected && styles.filledText]}>{value}×</Text>
      </Pressable>;
    })}
  </View>;
}

export function RoundChoices({ rounds, custom, onChange, onCustom, disabled = false }: {
  rounds: number | null; custom: boolean; onChange: (rounds: number | null) => void; onCustom: () => void; disabled?: boolean;
}) {
  return <View accessibilityRole="radiogroup" accessibilityLabel="循环次数" style={ui.rounds}>
    {[...playbackRoundPresets, 'custom' as const].map(value => {
      const selected = value === 'custom' ? custom : !custom && rounds === value;
      return <Pressable key={value ?? 'infinite'} accessibilityRole="radio" disabled={disabled}
        accessibilityState={{ checked: selected, disabled }}
        onPress={() => value === 'custom' ? onCustom() : onChange(value)}
        style={({ pressed }) => [ui.round, selected && styles.filled, disabled && styles.disabled, pressed && styles.pressed]}>
        <Text style={[styles.actionText, selected && styles.filledText]}>{value === 'custom' ? '自定义' : roundLabel(value)}</Text>
      </Pressable>;
    })}
  </View>;
}

export function VoiceChoices({ voice, switching, disabled = false, onChange }: {
  voice: VoiceGender; switching?: VoiceGender; disabled?: boolean; onChange: (voice: VoiceGender) => void;
}) {
  const locked = disabled || Boolean(switching);
  return <View style={ui.voices}>
    <View accessibilityRole="radiogroup" accessibilityLabel="音色" style={ui.segments}>
      {voiceChoices.map(choice => {
        const selected = voice === choice;
        const pending = switching === choice;
        return <Pressable key={choice} accessibilityRole="radio" accessibilityLabel={voiceLabels[choice]}
          accessibilityState={{ checked: selected, disabled: locked, busy: pending }}
          disabled={locked} onPress={() => { if (!selected) onChange(choice); }}
          style={({ pressed }) => [ui.voice, selected && styles.filled, pressed && styles.pressed, disabled && styles.disabled]}>
          {pending && <ActivityIndicator size="small" color={selected ? color.white : color.green} />}
          <Text style={[styles.actionText, selected && styles.filledText]}>{voiceLabels[choice]}</Text>
        </Pressable>;
      })}
    </View>
    {switching && <Text accessibilityLiveRegion="polite" style={ui.voiceStatus}>正在切换{voiceLabels[switching]}…</Text>}
  </View>;
}

export function PlaybackSheet({ title, close, compact = false, children }: PropsWithChildren<{
  title: string; close: () => void; compact?: boolean;
}>) {
  const insets = useSafeAreaInsets();
  const content = <ScrollView contentInsetAdjustmentBehavior="automatic" keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets
    style={compact ? ui.compactScroll : styles.screen}
    contentContainerStyle={[ui.options, { paddingBottom: Math.max(24, insets.bottom) }]}>
    <View style={ui.titleRow}>
      <Text accessibilityRole="header" style={[styles.heading, ui.sheetTitle]}>{title}</Text>
      <IconButton label="关闭" icon="close" onPress={close} />
    </View>
    {children}
  </ScrollView>;
  return <Modal animationType="slide" transparent={compact}
    presentationStyle={compact ? 'overFullScreen' : 'pageSheet'} onRequestClose={close}>
    {compact ? <View style={ui.overlay} accessibilityViewIsModal>
      <Pressable accessible={false} importantForAccessibility="no" style={StyleSheet.absoluteFill} onPress={close} />
      <View style={ui.compactSheet}>{content}</View>
    </View> : content}
  </Modal>;
}

export function PlaybackOptions({ options, close, apply }: {
  options: ListenOptions; close: () => void; apply: (options: ListenOptions) => void;
}) {
  const [draft, setDraft] = useState(options);
  const [customRounds, setCustomRounds] = useState(draft.rounds?.toString() ?? '');
  const [showCustom, setShowCustom] = useState(() => !playbackRoundPresets.some(rounds => rounds === options.rounds));
  const [error, setError] = useState('');

  function save() {
    const rounds = showCustom ? Number(customRounds) : draft.rounds;
    if (showCustom && (!/^\d+$/.test(customRounds) || Number(customRounds) < 1 || Number(customRounds) > 100)) {
      setError('请输入 1 至 100 次循环，或选择「无限」。');
      return;
    }
    apply({ ...draft, rounds });
  }

  return <PlaybackSheet title="倍速与循环" compact close={close}>
      <View style={ui.field}>
        <Text accessibilityRole="header" style={ui.fieldLabel}>播放速度</Text>
        <RateChoices rate={draft.rate} onChange={rate => setDraft({ ...draft, rate })} />
      </View>
      <View style={ui.field}>
        <Text accessibilityRole="header" style={ui.fieldLabel}>循环次数</Text>
        <RoundChoices rounds={draft.rounds} custom={showCustom}
          onChange={rounds => { setDraft({ ...draft, rounds }); setShowCustom(false); setError(''); }}
          onCustom={() => {
            if (!showCustom) setCustomRounds(draft.rounds?.toString() ?? '');
            setShowCustom(true);
          }} />
        {showCustom && <TextInput style={styles.input} accessibilityLabel="自定义循环次数" keyboardType="number-pad"
          placeholder="输入 1 至 100 次" placeholderTextColor={color.muted} value={customRounds} selectTextOnFocus
          onChangeText={value => { setCustomRounds(value); setError(''); }} onSubmitEditing={save} />}
        {error ? <Text accessibilityLiveRegion="polite" style={ui.error}>{error}</Text> : null}
      </View>
      <View style={ui.titleRow}>
        <Text style={styles.body}>朗读代码块</Text>
        <Switch accessibilityLabel="朗读代码块" trackColor={{ true: color.green }} value={draft.readCode} onValueChange={readCode => setDraft({ ...draft, readCode })} />
      </View>
      <Action label="完成" filled onPress={save} />
  </PlaybackSheet>;
}

const ui = StyleSheet.create({
  titleRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12 },
  sheetTitle: { flex: 1, fontSize: 23, lineHeight: 30 },
  overlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(16, 30, 24, 0.32)' },
  compactSheet: { maxHeight: '75%', backgroundColor: color.paper, borderTopLeftRadius: 24, borderTopRightRadius: 24, overflow: 'hidden' },
  compactScroll: { flexGrow: 0, flexShrink: 1 },
  field: { gap: 10 },
  fieldLabel: { color: color.ink, fontWeight: '600', fontSize: 16, lineHeight: 24 },
  voices: { gap: 5, flexShrink: 1 },
  segments: { flexDirection: 'row', borderRadius: 16, borderCurve: 'continuous', padding: 3, backgroundColor: color.mint },
  rates: { flexWrap: 'wrap' },
  rate: { flexGrow: 1, minHeight: 44, borderRadius: 13, borderCurve: 'continuous', justifyContent: 'center', alignItems: 'center' },
  rateText: { fontSize: 14, fontVariant: ['tabular-nums'] },
  rounds: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  round: { flexGrow: 1, flexBasis: '30%', minHeight: 46, justifyContent: 'center', alignItems: 'center', paddingVertical: 8,
    borderRadius: 13, borderCurve: 'continuous', backgroundColor: color.mint },
  voice: { flexGrow: 1, minWidth: 68, minHeight: 44, borderRadius: 13, borderCurve: 'continuous', flexDirection: 'row', justifyContent: 'center', alignItems: 'center', padding: 8, gap: 5 },
  voiceStatus: { color: color.muted, textAlign: 'center', fontSize: 13, lineHeight: 19 },
  options: { padding: 20, gap: 18 },
  error: { color: color.danger, fontSize: 15, lineHeight: 23 },
});
