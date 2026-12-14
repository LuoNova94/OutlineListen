import { useEffect, useState } from 'react';
import {
  ActivityIndicator, FlatList, KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Action, Icon, IconButton, color, styles } from '@/components/screen';
import type { BookScope } from '@/domain/playback/scope';
import type { Book } from '@/repositories/library';
import { bookStartChoices } from '@/repositories/playback';

type PageChoices = { page: number; rows: Awaited<ReturnType<typeof bookStartChoices>>; error?: string };

export function ReadingStartSheet({ book, currentPage, close, choose }: {
  book: Pick<Book, 'id' | 'kind' | 'title' | 'page_count'>;
  currentPage: number;
  close(): void;
  choose(scope: BookScope): void;
}) {
  const insets = useSafeAreaInsets();
  const [input, setInput] = useState(String(currentPage));
  const [result, setResult] = useState<PageChoices>();
  const [attempt, setAttempt] = useState(0);
  const page = /^\d+$/.test(input) ? Number(input) : 0;
  const valid = page >= 1 && page <= book.page_count;
  const visible = result?.page === page ? result : undefined;
  const { id, title, kind } = book;

  useEffect(() => {
    if (!valid) return;
    const controller = new AbortController();
    const { signal } = controller;
    // Don't recognize intermediate pages as the user types a multi-digit number.
    const timer = setTimeout(() => {
      void bookStartChoices({ id, title, kind }, page, signal).then(rows => {
        if (!signal.aborted) setResult({ page, rows });
      }).catch(cause => {
        if (!signal.aborted) setResult({ page, rows: [], error: cause instanceof Error ? cause.message : String(cause) });
      });
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [valid, page, id, title, kind, attempt]);

  const paged = kind !== 'markdown';
  return <Modal animationType="slide" transparent presentationStyle="overFullScreen" onRequestClose={close}>
    <KeyboardAvoidingView style={ui.overlay} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Pressable accessible={false} importantForAccessibility="no" style={StyleSheet.absoluteFill} onPress={close} />
      <View accessibilityViewIsModal style={[ui.sheet, { paddingBottom: Math.max(insets.bottom, 12) }]}>
        <View style={ui.handle} />
        <View style={ui.row}>
          <Text accessibilityRole="header" style={[styles.title, ui.title]}>从哪里开始读</Text>
          <IconButton label="关闭" icon="close" onPress={close} />
        </View>
        {paged && <View style={ui.row}>
          <View style={ui.page}>
            <TextInput accessibilityLabel="起读页码" style={ui.input} selectTextOnFocus
              inputMode="numeric" maxLength={String(book.page_count).length} value={input}
              onChangeText={value => { if (Number(value) !== page) setResult(undefined); setInput(value); }} />
            <Text style={styles.detail}>/ {book.page_count} 页</Text>
          </View>
          <View style={ui.fill}>
            <Action label="从这页开始" filled disabled={!valid} onPress={() => choose({ kind: 'book', startPage: page })} />
          </View>
        </View>}
        <View style={ui.row}>
          <Text accessibilityRole="header" style={[styles.heading, ui.fill]}>选择段落</Text>
          <Pressable accessibilityRole="button" onPress={() => choose({ kind: 'book' })}
            style={({ pressed }) => [ui.reset, pressed && styles.pressed]}>
            <Icon name="play-back-outline" size={16} />
            <Text style={styles.actionText}>从正文开头</Text>
          </Pressable>
        </View>
        {!valid ? <Text style={ui.error}>请输入 1 至 {book.page_count} 的页码。</Text>
          : !visible ? <View style={ui.row}><ActivityIndicator color={color.green} /><Text style={styles.detail}>正在读取正文…</Text></View>
          : visible.error ? <><Text style={ui.error}>{visible.error}</Text>
            <Action label="重试读取" onPress={() => { setResult(undefined); setAttempt(value => value + 1); }} /></>
          : visible.rows.length === 0 ? <Text style={styles.detail}>{paged ? '本页没有可选正文，可更换页码。' : '没有可选正文。'}</Text>
          : <FlatList key={page} data={visible.rows} keyExtractor={item => item.id} keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag" style={ui.list} renderItem={({ item }) =>
              <Pressable accessibilityRole="button" accessibilityLabel={`从这段开始，${item.text}`}
                onPress={() => choose({ kind: 'book', startPage: page, startParagraphId: item.id })}
                style={({ pressed }) => [ui.paragraph, pressed && { backgroundColor: color.mint }]}>
                <Text numberOfLines={3} style={[styles.body, ui.fill]}>{item.text}</Text>
                <Icon name="chevron-forward" size={16} tint={color.muted} />
              </Pressable>} />}
        <Text style={ui.hint}>{kind === 'pdf' ? '选好后自动准备，点「开始播放」读到书末' : '从所选位置连续读到书末'}</Text>
      </View>
    </KeyboardAvoidingView>
  </Modal>;
}

const ui = StyleSheet.create({
  overlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(16, 30, 24, 0.32)' },
  sheet: { backgroundColor: color.paper, borderTopLeftRadius: 24, borderTopRightRadius: 24, maxHeight: '82%', paddingHorizontal: 20, paddingTop: 9, gap: 12 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { flex: 1, fontSize: 22, lineHeight: 30 },
  handle: { width: 34, height: 4, alignSelf: 'center', borderRadius: 4, backgroundColor: '#C6D0C7' },
  reset: { flexDirection: 'row', gap: 6, minHeight: 44, alignItems: 'center' },
  page: { flexDirection: 'row', alignItems: 'center', backgroundColor: color.white, borderWidth: 1, borderColor: color.line, borderRadius: 12, paddingRight: 16 },
  input: { minHeight: 46, minWidth: 56, color: color.green, fontSize: 18, fontWeight: '600', paddingHorizontal: 8, textAlign: 'center', fontVariant: ['tabular-nums'] },
  fill: { flex: 1 },
  list: { flexGrow: 0, flexShrink: 1, backgroundColor: color.white, borderRadius: 16, overflow: 'hidden' },
  paragraph: { flexDirection: 'row', alignItems: 'center', paddingVertical: 15, paddingHorizontal: 16, gap: 8,
    borderBottomWidth: StyleSheet.hairlineWidth, borderColor: color.line },
  hint: { fontSize: 13, lineHeight: 21, color: color.muted, textAlign: 'center', paddingVertical: 3 },
  error: { color: color.danger },
});
