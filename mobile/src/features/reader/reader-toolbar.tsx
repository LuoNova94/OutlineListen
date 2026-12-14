import { useEffect, useState } from 'react';
import { Keyboard, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Icon, color, styles } from '@/components/screen';
import type { DocumentKind } from '@/repositories/library';

type Tab = 'source' | 'text';
type Props = {
  kind: DocumentKind;
  tab: Tab;
  page: number;
  pageCount: number;
  fit: boolean;
  toggleFit(): void;
  chooseTab(tab: Tab): void;
  goTo(page: number): void;
  contentsOpen: boolean;
  toggleContents?: () => void;
};

export function ReaderToolbar({ kind, tab, page, pageCount, fit, toggleFit, chooseTab, goTo, contentsOpen, toggleContents }: Props) {
  const [input, setInput] = useState(String(page));
  const [editing, setEditing] = useState(false);
  useEffect(() => { setInput(String(page)); }, [page]);
  const pdf = kind === 'pdf' && tab === 'source';
  const target = Number(input);
  const valid = /^\d+$/.test(input) && target >= 1 && target <= pageCount;

  function submit() {
    if (!valid) return;
    Keyboard.dismiss();
    if (target !== page) goTo(target);
  }

  return <View style={ui.toolbar}>
    <View style={ui.modes} accessibilityRole="tablist">
      {(['source', 'text'] as const).map(mode => {
        const selected = mode === tab;
        return <Pressable key={mode} accessibilityRole="tab" accessibilityState={{ selected }}
          onPress={() => { Keyboard.dismiss(); chooseTab(mode); }}
          style={({ pressed }) => [ui.tab, selected && ui.selected, pressed && styles.pressed]}>
          <Text style={[styles.actionText, ui.tabText, selected && styles.filledText]}>{mode === 'text' ? '文字' : kind === 'pdf' ? 'PDF' : '原件'}</Text>
        </Pressable>;
      })}
    </View>
    <View style={ui.space} />
    {kind !== 'markdown' && pageCount > 0 && <View style={ui.pages}>
      {!pdf && !editing && <Pressable accessibilityRole="button" accessibilityLabel="上一页" disabled={page === 1}
        style={[ui.tool, page === 1 && styles.disabled]} onPress={() => goTo(page - 1)}>
        <Icon name="chevron-back" size={18} />
      </Pressable>}
      <TextInput accessibilityLabel="跳转页码" keyboardType="number-pad" selectTextOnFocus
        maxLength={String(pageCount).length} value={input} returnKeyType="go" onChangeText={setInput}
        onSubmitEditing={submit} onFocus={() => setEditing(true)}
        onBlur={() => { setEditing(false); setInput(String(page)); }}
        style={[ui.input, editing && ui.editing, !valid && ui.invalid]} />
      <Text style={ui.total}>/ {pageCount}</Text>
      {editing ? <Pressable accessibilityRole="button" accessibilityLabel="确认页码" onPress={submit}
        disabled={!valid} style={[ui.tool, !valid && styles.disabled]}>
        <Icon name="arrow-forward-circle" size={25} />
      </Pressable> : !pdf && <Pressable accessibilityRole="button" accessibilityLabel="下一页" disabled={page === pageCount}
        style={[ui.tool, page === pageCount && styles.disabled]} onPress={() => goTo(page + 1)}>
        <Icon name="chevron-forward" size={18} />
      </Pressable>}
    </View>}
    {pdf && !editing && <Pressable accessibilityRole="button" accessibilityLabel={fit ? '显示完整页面' : '铺满屏幕宽度'}
      accessibilityState={{ selected: fit }} style={({ pressed }) => [ui.tool, pressed && styles.pressed]} onPress={toggleFit}>
      <Icon name={fit ? 'contract-outline' : 'expand-outline'} size={21} />
    </Pressable>}
    {toggleContents && <Pressable accessibilityRole="button" accessibilityLabel="目录" accessibilityState={{ expanded: contentsOpen }}
      onPress={toggleContents} style={({ pressed }) => [ui.tool, pressed && styles.pressed]}>
      <Icon name="list-outline" size={24} />
    </Pressable>}
  </View>;
}

const ui = StyleSheet.create({
  toolbar: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', paddingLeft: 16, paddingRight: 8, paddingVertical: 4,
    backgroundColor: color.paper, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.line },
  modes: { flexDirection: 'row', backgroundColor: color.mint, borderRadius: 14, padding: 3 },
  tab: { minWidth: 52, minHeight: 38, paddingHorizontal: 10, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  selected: { backgroundColor: color.green },
  tabText: { fontSize: 14 },
  space: { flexGrow: 1 },
  pages: { flexDirection: 'row', alignItems: 'center' },
  input: { minWidth: 44, minHeight: 44, paddingHorizontal: 5, paddingVertical: 4, textAlign: 'center',
    color: color.green, fontWeight: '600', fontVariant: ['tabular-nums'], fontSize: 16, borderRadius: 12 },
  editing: { backgroundColor: color.white, borderColor: color.green, borderWidth: 1 },
  invalid: { borderColor: color.danger },
  total: { paddingRight: 8, paddingLeft: 1, color: color.muted, fontVariant: ['tabular-nums'], fontSize: 14 },
  tool: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
});
