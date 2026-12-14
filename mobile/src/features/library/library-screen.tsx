import { useCallback, useState } from 'react';
import { ActivityIndicator, FlatList, Keyboard, Pressable, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { Stack, router, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as DocumentPicker from 'expo-document-picker';
import type { PlaybackStatus } from '../../../modules/outline-native';
import { Icon, ReadingProgress, color, styles } from '@/components/screen';
import { SpeechProgressView, speechProgressLabel } from '@/components/speech-progress';
import { importBooks, sourceFile, type Book, type DocumentKind } from '@/repositories/library';
import { loadRecentSelection, type RecentPlayback } from '@/repositories/playback';
import { sameSelection, usePlayer } from '@/stores/player';
import { openShelfBook, playWholeBook, requestBookSwitch } from '@/features/player/play-book';
import { useLibrary } from '@/stores/library';
import { BookCover } from './book-cover';

const labels: Record<DocumentKind, string> = { pdf: 'PDF', markdown: 'Markdown', images: '图片' };

function openBook(id: string) {
  Keyboard.dismiss();
  router.push({ pathname: '/reader/[id]', params: { id } });
}

function isPlaying(state?: PlaybackStatus['state']) {
  return state === 'playing' || state === 'waiting' || state === 'buffering';
}

function Cover({ book, width }: { book: Book; width?: number }) {
  const asset = book.cover_uri ? sourceFile(book.cover_uri) : undefined;
  return <BookCover kind={book.kind} title={book.title} width={width} uri={asset?.exists ? asset.uri : undefined} />;
}

function BookRow({ book, compact }: { book: Book; compact: boolean }) {
  const useReaderForPlayback = book.kind === 'pdf';
  const preparingPlayback = usePlayer(state => !useReaderForPlayback && state.busy && state.selection?.documentId === book.id);
  const speech = usePlayer(state => state.speechProgress?.documentId === book.id
    ? state.speechProgress : state.pausedBooks[book.id]?.progress);
  const pages = book.page_count;
  const ratio = pages > 0 ? book.ready_pages / pages : 0;
  const detail = pages ? `${labels[book.kind]} · ${pages} 页` : `${labels[book.kind]} · 待读取`;
  const lastPage = book.last_page ? `听到第 ${book.last_page} 页` : '';
  const progress = speech ? `${speechProgressLabel(speech)}，已完成 ${speech.completedPages} / ${speech.totalPages} 页`
    : pages > 0 && ratio < 1 ? `已识别 ${book.ready_pages} / ${pages} 页` : '';
  return <View style={ui.bookRow}>
    <Pressable accessibilityRole="button" accessibilityLabel={[`打开 ${book.title}`, detail, lastPage, progress].filter(Boolean).join('，')}
      accessibilityHint={useReaderForPlayback ? '打开阅读页准备收听' : undefined}
      onPress={() => void openShelfBook(book, () => openBook(book.id))}
      style={({ pressed }) => [ui.bookLink, pressed && styles.pressed]}>
      <Cover book={book} width={compact ? 44 : 54} />
      <View style={ui.bookText}>
        <Text numberOfLines={compact ? 3 : 2} style={ui.bookTitle}>{book.title}</Text>
        <View style={ui.meta}>
          <Text style={ui.metaText}>{detail}</Text>
          {lastPage ? <Text style={ui.metaText}>{lastPage}</Text> : null}
        </View>
        {speech ? <SpeechProgressView progress={speech} /> : progress ? <>
          {ratio > 0 && <ReadingProgress value={ratio} label="识别进度" />}
          <Text style={ui.metaText}>{ratio ? progress : '待识别'}</Text>
        </> : null}
      </View>
      {useReaderForPlayback && <Icon name="chevron-forward" size={17} tint={color.muted} />}
    </Pressable>
    {!useReaderForPlayback && <Pressable accessibilityRole="button" accessibilityLabel={`播放全文 ${book.title}`} accessibilityState={{ disabled: preparingPlayback }}
      disabled={preparingPlayback} onPress={() => { Keyboard.dismiss(); void playWholeBook(book); }}
      style={({ pressed }) => [ui.bookPlay, pressed && styles.pressed, preparingPlayback && styles.disabled]}>
      <Icon name="play" size={18} />
    </Pressable>}
  </View>;
}

function EmptyShelf() {
  return <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={ui.illustration}>
    <View style={ui.leftBook}><BookCover kind="markdown" width={75} /></View>
    <View style={ui.rightBook}><BookCover kind="images" width={75} /></View>
    <BookCover kind="pdf" width={87} />
    <View style={ui.headphones}><Icon name="headset" size={26} /></View>
  </View>;
}

export default function LibraryScreen() {
  const books = useLibrary(state => state.books);
  const loading = useLibrary(state => state.loading);
  const error = useLibrary(state => state.error);
  const refresh = useLibrary(state => state.refresh);
  const selection = usePlayer(state => state.selection);
  const active = usePlayer(state => state.prepared);
  const state = usePlayer(state => state.status?.state);
  const clipIndex = usePlayer(state => state.status?.index);
  const preparing = usePlayer(state => state.busy);
  const switchingVoice = usePlayer(state => Boolean(state.switchingVoice));
  const [recent, setRecent] = useState<RecentPlayback | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [importing, setImporting] = useState(false);
  const [feedback, setFeedback] = useState('');
  const insets = useSafeAreaInsets();
  const { width, height, fontScale } = useWindowDimensions();
  const compact = (width - insets.left - insets.right) / Math.max(fontScale, 1) < 340;
  const gutter = compact ? 16 : 22;

  useFocusEffect(useCallback(() => {
    void refresh();
    let current = true;
    loadRecentSelection().then(result => { if (current) setRecent(result); }).catch(() => { if (current) setRecent(null); });
    return () => { current = false; };
  }, [refresh]));

  async function pick() {
    Keyboard.dismiss();
    setImporting(true);
    setFeedback('');
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ['application/pdf', 'text/*', 'image/*', 'application/octet-stream'],
        multiple: true, copyToCacheDirectory: true,
      });
      if (!result.canceled) {
        const ids = await importBooks(result.assets);
        if (ids.length) { setQuery(''); setSearchOpen(false); }
        await refresh();
        if (ids.length === 1 && ids[0]) openBook(ids[0]);
        else if (ids.length > 1) setFeedback(`已导入 ${ids.length} 份资料`);
      }
    } catch (cause) {
      setFeedback(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setImporting(false);
    }
  }

  async function continueListening(saved: RecentPlayback) {
    if (!await requestBookSwitch({ id: saved.selection.documentId, title: saved.selection.title })) return;
    const player = usePlayer.getState();
    const alreadySelected = sameSelection(player.selection, saved.selection);
    const queue = player.prepared && sameSelection(player.prepared.selection, saved.selection) ? player.prepared : undefined;
    const queueState = queue ? player.status?.state : undefined;
    const busy = player.busy || Boolean(player.switchingVoice);
    if (busy && !alreadySelected) return;

    const playing = isPlaying(queueState);
    const terminal = queueState === 'completed' || queueState === 'error' || queueState === 'idle';
    const needsRetry = alreadySelected && Boolean(player.error) && !queue?.complete;
    const reusableQueue = queue && (playing || (!terminal && !needsRetry)) ? queue : undefined;
    Keyboard.dismiss();
    if (!busy && !reusableQueue) {
      player.select(saved.selection, saved.options);
      void player.start(saved.selection, saved.options, 'play', true);
    } else if (reusableQueue) {
      if (!alreadySelected) player.select(saved.selection, reusableQueue.options);
      if (!playing && !player.switchingVoice && (!busy || queueState === 'paused')) {
        void player.play().catch(cause => {
          const current = usePlayer.getState();
          if (sameSelection(current.selection, saved.selection) && current.prepared?.key === reusableQueue.key) {
            usePlayer.setState({ error: cause instanceof Error ? cause.message : String(cause) });
          }
        });
      }
    }
    router.navigate('/player');
  }

  const normalized = query.trim().toLocaleLowerCase();
  const filtered = books.filter(book => book.title.toLocaleLowerCase().includes(normalized));
  const searching = books.length > 0 && searchOpen;
  const lastListened = active?.hasPlayed ? active : recent;
  const recentBook = lastListened && books.find(book => book.id === lastListened.selection.documentId);
  const recentQueue = active && sameSelection(active.selection, lastListened?.selection) ? active : undefined;
  const recentState = recentQueue ? state : undefined;
  const recentClip = recentQueue && clipIndex !== undefined ? recentQueue.clips[Math.min(clipIndex, recentQueue.clips.length - 1)] : undefined;
  const livePage = recentQueue?.paragraphs.find(paragraph => paragraph.id === recentClip?.paragraphId)?.pageNumber;
  const recentPage = livePage ?? (sameSelection(recent?.selection, lastListened?.selection) ? recent?.pageNumber : undefined);
  const recentPlaying = isPlaying(recentState);
  const recentComplete = recentState ? recentState === 'completed' : lastListened === recent && recent?.phase === 'completed';
  const recentSelected = sameSelection(selection, lastListened?.selection);
  const recentPreparing = recentSelected && (switchingVoice || (preparing && !recentState));
  const resumeLabel = recentPlaying ? '正在收听'
    : recentPreparing ? '正在准备…' : recentComplete ? '重新收听' : '继续收听';
  const resumeDisabled = (preparing || switchingVoice) && !recentSelected && selection?.documentId === lastListened?.selection.documentId;
  const playing = isPlaying(state);
  const showMiniPlayer = active && (active.hasPlayed || books.some(book => book.id === active.selection.documentId && book.kind !== 'pdf'));
  const showRecent = !searching && !(showMiniPlayer && recentQueue);
  const importAction = <Pressable accessibilityRole="button" accessibilityLabel="导入资料"
    accessibilityState={{ disabled: importing, busy: importing }} disabled={importing} onPress={() => void pick()}
    style={({ pressed }) => [ui.importButton, !books.length && ui.firstImport, pressed && styles.pressed, importing && styles.disabled]}>
    {importing ? <ActivityIndicator size="small" color={color.white} /> : <Icon name="add" size={20} tint={color.white} />}
    <Text style={[styles.actionText, styles.filledText]}>{importing ? '导入中' : '导入资料'}</Text>
  </Pressable>;

  return <View style={[styles.screen, { paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right }]}>
    <Stack.Screen options={{ headerShown: false }} />
    <View style={[ui.topBar, { paddingHorizontal: gutter }]}>
      {searching ? <>
        <View style={ui.search}>
          <Icon name="search-outline" size={19} tint={color.muted} />
          <TextInput autoFocus accessibilityLabel="搜索书架" placeholder="搜索书架" placeholderTextColor={color.muted}
            returnKeyType="search" clearButtonMode="while-editing" value={query} onChangeText={setQuery} style={ui.searchInput} />
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel="取消搜索" style={ui.tool}
          onPress={() => { Keyboard.dismiss(); setSearchOpen(false); setQuery(''); }}>
          <Text style={styles.actionText}>取消</Text>
        </Pressable>
      </> : <>
        <View style={ui.brand}>
          {!compact && <Icon name="library" size={25} />}
          <Text accessibilityRole="header" maxFontSizeMultiplier={1.4} style={ui.brandName}>翻页听</Text>
        </View>
        {books.length > 0 && <Pressable accessibilityRole="button" accessibilityLabel="搜索书架"
          onPress={() => setSearchOpen(true)} style={({ pressed }) => [ui.tool, pressed && styles.pressed]}>
          <Icon name="search-outline" size={22} />
        </Pressable>}
        <Pressable accessibilityRole="button" accessibilityLabel="设置"
          onPress={() => { Keyboard.dismiss(); router.navigate('/settings'); }} style={({ pressed }) => [ui.tool, pressed && styles.pressed]}>
          <Icon name="settings-outline" size={20} />
          <Text style={styles.actionText}>设置</Text>
        </Pressable>
      </>}
    </View>
    <FlatList
      data={filtered}
      keyExtractor={book => book.id}
      renderItem={({ item }) => <BookRow book={item} compact={compact} />}
      contentInsetAdjustmentBehavior="never"
      automaticallyAdjustKeyboardInsets
      keyboardDismissMode="on-drag"
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={[ui.list, { paddingHorizontal: gutter, paddingBottom: 20 + (showMiniPlayer ? 0 : insets.bottom) }]}
      ItemSeparatorComponent={() => <View style={[ui.divider, { marginLeft: compact ? 58 : 68 }]} />}
      ListHeaderComponent={<>
        {showRecent && lastListened && recentBook && <Pressable accessibilityRole="button"
          accessibilityLabel={[resumeLabel, recentBook.title, recentPage ? `第 ${recentPage} 页` : ''].filter(Boolean).join('，')}
          accessibilityHint={recentPlaying || recentPreparing ? '打开播放器' : undefined}
          accessibilityState={{ disabled: resumeDisabled }} disabled={resumeDisabled}
          onPress={() => void continueListening(lastListened)}
          style={({ pressed }) => [ui.recent, compact && ui.compactRecent, pressed && styles.pressed, resumeDisabled && styles.disabled]}>
          {!compact && <Cover book={recentBook} width={68} />}
          <View style={ui.bookText}>
            <View style={ui.caption}>
              <Icon name="headset-outline" size={15} tint={color.accent} />
              <Text style={ui.recentLabel}>{resumeLabel}</Text>
            </View>
            <Text numberOfLines={2} style={ui.recentTitle}>{recentBook.title}</Text>
            {recentPage ? <Text style={ui.recentPage}>第 {recentPage} 页{recentBook.page_count > 1 ? ` / 共 ${recentBook.page_count} 页` : ''}</Text> : null}
          </View>
          <View style={ui.playCircle}><Icon name={recentPlaying || recentPreparing ? 'chevron-forward' : recentComplete ? 'refresh' : 'play'} size={22} /></View>
        </Pressable>}
        {(feedback || error) ? <Text selectable accessibilityLiveRegion="polite" style={[styles.detail, ui.feedback]}>{feedback || error}</Text> : null}
        {books.length > 0 && <View style={ui.shelfHeader}>
          <View style={ui.shelfName}>
            <Text accessibilityRole="header" style={ui.sectionTitle}>{searching && normalized ? '搜索结果' : '我的书架'}</Text>
            <Text style={ui.count}>{filtered.length} 本</Text>
          </View>
          {!searching && importAction}
        </View>}
      </>}
      ListEmptyComponent={loading ? <ActivityIndicator color={color.green} style={{ marginTop: 32 }} /> : (
        <View style={[ui.empty, { paddingTop: Math.min(height * (searching ? 0.07 : 0.16), 148) }]}>
          {searching ? <Icon name="search-outline" size={34} tint={color.muted} /> : <EmptyShelf />}
          <Text accessibilityRole="header" style={ui.emptyTitle}>{searching ? '没有匹配的资料' : '从第一本书开始'}</Text>
          <Text style={[styles.detail, ui.emptyBody]}>{searching ? '试试更短的书名' : '导入 PDF、Markdown 或图片，离线听全文。'}</Text>
          {!searching && importAction}
        </View>
      )}
    />
    {showMiniPlayer && <View style={[ui.mini, { paddingHorizontal: gutter, paddingBottom: 10 + insets.bottom }]}>
      <Pressable accessibilityRole="button" accessibilityLabel={`打开播放器，${active.selection.title}`} style={({ pressed }) => [ui.miniTitle, pressed && styles.pressed]}
        onPress={() => {
          const player = usePlayer.getState();
          if (!sameSelection(player.selection, active.selection)) player.select(active.selection, active.options);
          Keyboard.dismiss();
          router.navigate('/player');
        }}>
        <Icon name="headset-outline" size={22} tint={color.accent} />
        <View style={ui.miniText}>
          <Text numberOfLines={1} style={ui.miniBook}>{active.selection.title}</Text>
          <Text style={ui.recentPage}>{playing ? '正在收听' : state === 'completed' ? '已听完' : active.hasPlayed ? '继续收听' : '准备收听'}{livePage ? ` · 第 ${livePage} 页` : ''}</Text>
        </View>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={playing ? '暂停' : state === 'completed' ? '重新收听' : '播放'}
        style={({ pressed }) => [ui.playCircle, pressed && styles.pressed]} onPress={() => {
          const player = usePlayer.getState();
          if (state === 'completed') { void continueListening(active); return; }
          void (playing ? player.pause() : player.play()).catch(cause => setFeedback(String(cause)));
        }}>
        <Icon name={playing ? 'pause' : state === 'completed' ? 'refresh' : 'play'} size={22} />
      </Pressable>
    </View>}
  </View>;
}

const ui = StyleSheet.create({
  topBar: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10 },
  brand: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 },
  brandName: { color: color.green, fontSize: 26, lineHeight: 34, fontWeight: '800', letterSpacing: 1, flexShrink: 1 },
  tool: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, minHeight: 44, minWidth: 44 },
  search: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 9, paddingHorizontal: 14, backgroundColor: color.white, borderRadius: 14, borderWidth: 1, borderColor: color.line },
  searchInput: { minHeight: 44, minWidth: 0, flex: 1, color: color.ink, fontSize: 16, paddingVertical: 8 },
  list: { paddingTop: 8, maxWidth: 780, width: '100%', alignSelf: 'center', flexGrow: 1 },
  recent: {
    backgroundColor: color.green, padding: 19, borderRadius: 21, borderCurve: 'continuous', flexDirection: 'row',
    alignItems: 'center', gap: 16, marginBottom: 24,
  },
  compactRecent: { padding: 16, gap: 12 },
  caption: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  recentLabel: { color: color.accent, fontSize: 13, lineHeight: 19, fontWeight: '600', flexShrink: 1 },
  recentTitle: { color: color.white, fontSize: 19, lineHeight: 26, fontWeight: '700' },
  recentPage: { color: color.darkMuted, fontSize: 13, lineHeight: 19, fontVariant: ['tabular-nums'] },
  playCircle: { width: 46, height: 46, borderRadius: 23, backgroundColor: color.accent, alignItems: 'center', justifyContent: 'center' },
  feedback: { marginBottom: 12 },
  shelfHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginBottom: 4, minHeight: 44 },
  shelfName: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 9 },
  sectionTitle: { fontSize: 20, lineHeight: 28, fontWeight: '700', color: color.ink },
  count: { fontSize: 14, lineHeight: 20, color: color.muted, fontVariant: ['tabular-nums'] },
  importButton: { minHeight: 44, paddingHorizontal: 15, paddingVertical: 9, flexDirection: 'row', gap: 4, alignItems: 'center', justifyContent: 'center', backgroundColor: color.green, borderRadius: 22 },
  firstImport: { minWidth: 162, minHeight: 50, borderRadius: 25 },
  bookRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  bookLink: { flex: 1, flexDirection: 'row', alignItems: 'center', paddingVertical: 16, gap: 14 },
  bookPlay: { alignItems: 'center', justifyContent: 'center', height: 44, width: 44, borderRadius: 22, backgroundColor: color.mint },
  bookText: { flex: 1, minWidth: 0, gap: 5 },
  bookTitle: { color: color.ink, fontSize: 17, lineHeight: 24, fontWeight: '600' },
  meta: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 12 },
  metaText: { color: color.muted, fontSize: 13, lineHeight: 19, fontVariant: ['tabular-nums'] },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: color.line },
  empty: { alignItems: 'center', gap: 10, paddingBottom: 36 },
  illustration: { width: 216, height: 148, alignItems: 'center', justifyContent: 'center', marginBottom: 16 },
  leftBook: { position: 'absolute', top: 25, left: 13, transform: [{ rotate: '-15deg' }] },
  rightBook: { position: 'absolute', top: 25, right: 13, transform: [{ rotate: '15deg' }] },
  headphones: { width: 50, height: 50, borderRadius: 25, position: 'absolute', right: 47, bottom: 4, backgroundColor: color.accent, alignItems: 'center', justifyContent: 'center', borderWidth: 3, borderColor: color.paper },
  emptyTitle: { textAlign: 'center', fontSize: 23, lineHeight: 31, fontWeight: '700', color: color.ink },
  emptyBody: { textAlign: 'center', marginBottom: 14 },
  mini: { backgroundColor: color.green, flexDirection: 'row', alignItems: 'center', paddingTop: 10, gap: 14 },
  miniTitle: { flex: 1, flexDirection: 'row', gap: 12, alignItems: 'center', minHeight: 48 },
  miniText: { flex: 1, minWidth: 0, gap: 2 },
  miniBook: { color: color.white, fontSize: 16, lineHeight: 22, fontWeight: '600' },
});
