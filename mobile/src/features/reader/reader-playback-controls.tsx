import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Action, Icon, IconButton, color, styles } from '@/components/screen';
import { SpeechProgressView } from '@/components/speech-progress';
import type { BookScope } from '@/domain/playback/scope';
import type { Book as LibraryBook } from '@/repositories/library';
import { ReadingStartSheet } from './reading-start-sheet';
import { pdfPreparationStep } from '@/domain/playback/pdf-preparation';
import { playWholeBook, requestBookSwitch } from '@/features/player/play-book';
import { PlaybackSheet, RateChoices, VoiceChoices } from '@/features/player/playback-options';
import { getListenOptions, saveListenOptions, type PlaybackSelection, type VoiceGender } from '@/repositories/playback';
import { sameSelection, usePlayer } from '@/stores/player';
import type { PlaybackStatus } from '../../../modules/outline-native';

type Book = Pick<LibraryBook, 'id' | 'title' | 'kind' | 'page_count'>;

function isWholeBook(selection: PlaybackSelection | undefined, bookId: string) {
  return selection?.documentId === bookId && selection.scope.kind === 'book';
}

function isPlaying(state?: PlaybackStatus['state']) {
  return state === 'playing' || state === 'waiting' || state === 'buffering';
}

function bookQueue(player: ReturnType<typeof usePlayer.getState>, bookId: string) {
  const { prepared, selection } = player;
  if (!prepared || !isWholeBook(prepared.selection, bookId)) return undefined;
  // Retrying creates a new selection. The previous partial queue may still be
  // in the native player until the replacement's first paragraph is ready.
  if (isWholeBook(selection, bookId) && (!sameSelection(prepared.selection, selection)
    || (!prepared.hasPlayed && prepared.selection !== selection))) return undefined;
  return prepared;
}

export function ReaderPlaybackControls({ book, page, onStartPage }: { book: Book; page: number; onStartPage: (page: number) => void }) {
  const insets = useSafeAreaInsets();
  const starting = useRef(false);
  const changingVoice = useRef(false);
  const [opening, setOpening] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [startPicker, setStartPicker] = useState<number>();
  const [defaultVoice, setDefaultVoice] = useState<VoiceGender>();
  const [defaultRate, setDefaultRate] = useState<number>();
  const [savingRate, setSavingRate] = useState(false);
  const [savingVoice, setSavingVoice] = useState<VoiceGender>();
  const [voiceError, setVoiceError] = useState('');
  const busy = usePlayer(state => state.busy);
  const selected = usePlayer(state => isWholeBook(state.selection, book.id));
  const startScope = usePlayer(({ selection }) => selection?.documentId === book.id && selection.scope.kind === 'book'
    ? selection.scope : undefined);
  const busyHere = usePlayer(state => state.busy && state.selection?.documentId === book.id);
  const suspended = usePlayer(state => state.pausedBooks[book.id]);
  const switchingVoice = usePlayer(state => state.selection?.documentId === book.id ? state.switchingVoice : undefined);
  const activeVoice = usePlayer(({ prepared, selection, status }) =>
    prepared?.selection.documentId === book.id && sameSelection(prepared.selection, selection) && status?.state !== 'completed'
      ? prepared.options.voice : undefined);
  const activeRate = usePlayer(({ prepared, selection, status }) =>
    prepared?.selection.documentId === book.id && sameSelection(prepared.selection, selection) && status?.state !== 'completed'
      ? prepared.options.rate : undefined);
  const queue = usePlayer(player => bookQueue(player, book.id));
  const state = usePlayer(player => bookQueue(player, book.id) ? player.status?.state : undefined);
  const audioPage = usePlayer(({ prepared, status }) => {
    if (!prepared || !status || !isWholeBook(prepared.selection, book.id)) return undefined;
    const clip = prepared.clips[Math.min(status.index, prepared.clips.length - 1)];
    return prepared.paragraphs.find(paragraph => paragraph.id === clip?.paragraphId)?.pageNumber;
  });
  const error = usePlayer(state => isWholeBook(state.selection, book.id) ? state.error : '');
  const progress = usePlayer(state => state.speechProgress?.documentId === book.id ? state.speechProgress : suspended?.progress);
  const pdf = book.kind === 'pdf';
  const lastPlayingPage = useRef<number | undefined>(undefined);
  useEffect(() => {
    const previous = lastPlayingPage.current;
    lastPlayingPage.current = state === 'playing' ? audioPage : undefined;
    // Follow a page turn only while the reader is still looking at the
    // preceding spoken page. A manual scroll takes precedence.
    if (pdf && state === 'playing' && previous === page && audioPage && audioPage !== page) onStartPage(audioPage);
  }, [audioPage, page, pdf, state, onStartPage]);

  const retry = Boolean(error && !queue?.complete) || state === 'error';
  const playing = isPlaying(state) && !(state === 'buffering' && retry && !busy);
  const paused = state === 'paused' && Boolean(queue);
  const preparing = ((!queue || state === 'completed') && (opening || (busy && selected))) || state === 'preparing';
  const pdfStep = pdf ? pdfPreparationStep(queue, opening || (busy && selected), retry) : undefined;
  const preparingPdf = pdfStep === 'preparing';
  const cancelable = busy && selected && !switchingVoice && !queue?.hasPlayed;
  const readyWhilePreparing = pdfStep === 'ready' && !queue?.complete;
  const startPage = queue?.paragraphs[0]?.pageNumber;
  const showProgress = progress && (progress.state !== 'ready' || pdfStep === 'ready');
  const label = pdfStep === 'prepare' ? (suspended ? '继续准备' : '准备朗读')
    : pdfStep === 'preparing' ? (cancelable ? '取消准备' : '正在准备…')
    : pdfStep === 'ready' ? '开始播放' : pdfStep === 'retry' ? (progress?.state === 'interrupted' ? '继续准备' : '重新准备')
    : playing ? '暂停' : preparing ? '正在准备…' : retry ? '重试播放'
    : paused || suspended?.resume ? '继续播放' : state === 'completed' ? '重新播放' : '播放全文';
  const detail = preparingPdf && !progress ? '正在准备首段语音…'
    : (preparingPdf || readyWhilePreparing) && progress?.background === false ? '暂时无法在后台解析，请保持应用打开。'
    : pdfStep === 'ready' && startScope?.startParagraphId && queue?.paragraphs[0]
      ? `第 ${startPage} 页 · ${queue.paragraphs[0].text.slice(0, 18)}${queue.paragraphs[0].text.length > 18 ? '…' : ''}`
    : pdfStep === 'ready' && startPage && startPage > 1 ? `从第 ${startPage} 页正文开始`
    : preparingPdf && progress?.background ? '可切到后台继续解析，准备好后手动播放。'
    : preparingPdf || pdfStep === 'ready' ? ''
    : error || (state === 'error' ? '播放异常，请重试。'
    : state === 'buffering' ? '正在准备下一段'
    : playing && audioPage ? `正在朗读第 ${audioPage} 页`
    : paused ? (audioPage ? `已暂停 · 第 ${audioPage} 页` : '已暂停')
    : state === 'completed' ? '播放完成'
    : busyHere && !selected && !playing ? '正在准备其他播放'
    : startScope?.startPage ? `已选择第 ${startScope.startPage} 页${startScope.startParagraphId ? '的段落' : ''}为起点` : '');

  useEffect(() => {
    if (!settingsOpen) return;
    let current = true;
    void getListenOptions().then(options => {
      if (current) { setDefaultVoice(options.voice); setDefaultRate(options.rate); }
    }).catch(cause => {
      if (current) setVoiceError(cause instanceof Error ? cause.message : String(cause));
    });
    return () => { current = false; };
  }, [settingsOpen]);

  async function cancelPreparation() {
    const player = usePlayer.getState();
    if (!player.busy || !isWholeBook(player.selection, book.id) || player.switchingVoice || bookQueue(player, book.id)?.hasPlayed) return;
    try {
      await player.cancel();
    } catch (cause) {
      if (usePlayer.getState().selection === player.selection) {
        usePlayer.setState({ error: cause instanceof Error ? cause.message : String(cause) });
      }
    }
  }

  async function toggle() {
    const player = usePlayer.getState();
    const active = bookQueue(player, book.id);
    const activeState = active ? player.status?.state : undefined;
    const shouldRetry = (isWholeBook(player.selection, book.id) && Boolean(player.error) && !active?.complete)
      || activeState === 'error';
    const preparingHere = player.busy && isWholeBook(player.selection, book.id);
    const step = pdf ? pdfPreparationStep(active, starting.current || preparingHere, shouldRetry) : undefined;
    try {
      if (step === 'preparing') {
        await cancelPreparation();
      } else if (step === 'ready') {
        if (!player.switchingVoice && (!player.busy || preparingHere)) {
          const firstPage = active?.paragraphs[0]?.pageNumber;
          await player.play();
          if (firstPage && (startScope?.startPage || firstPage > page) && usePlayer.getState().prepared?.key === active?.key) onStartPage(firstPage);
        }
      } else if (!step && active && isPlaying(activeState) && !(activeState === 'buffering' && shouldRetry && !player.busy)) {
        await player.pause();
      } else if (!step && activeState === 'paused' && !(shouldRetry && !player.busy)) {
        await player.play();
      } else if ((!player.busy || player.selection?.documentId !== book.id) && !starting.current) {
        starting.current = true;
        setOpening(true);
        try {
          if (!step && active && shouldRetry) {
            await player.start({ ...active.selection, title: book.title }, active.options, 'play', true);
          } else {
            await playWholeBook(book, { openPlayer: false, prepareOnly: Boolean(step), resume: !step && shouldRetry,
              startAt: startScope?.startPage ? startScope : undefined });
          }
        } finally {
          starting.current = false;
          setOpening(false);
        }
      }
    } catch (cause) {
      if (isWholeBook(usePlayer.getState().selection, book.id)) {
        usePlayer.setState({ error: cause instanceof Error ? cause.message : String(cause) });
      }
    }
  }

  async function chooseStart(scope: BookScope) {
    if (!await requestBookSwitch(book)) return;
    setStartPicker(undefined);
    if (book.kind !== 'markdown') onStartPage(scope.startPage ?? 1);
    void playWholeBook(book, { openPlayer: false, prepareOnly: pdf, startAt: scope });
  }

  async function showPlayer() {
    if (!await requestBookSwitch(book)) return;
    setSettingsOpen(false);
    const player = usePlayer.getState();
    const active = player.prepared?.selection.documentId === book.id ? player.prepared.selection : undefined;
    const selection = (player.busy ? player.selection : active)
      ?? (player.selection?.documentId === book.id ? player.selection : undefined)
      ?? { documentId: book.id, title: book.title, scope: { kind: 'book' as const } };
    if (!sameSelection(player.selection, selection)) player.select(selection);
    router.push('/player');
  }

  function openSettings() {
    setVoiceError('');
    setSettingsOpen(true);
  }

  async function chooseVoice(voice: VoiceGender) {
    if (changingVoice.current) return;
    changingVoice.current = true;
    setSavingVoice(voice);
    setVoiceError('');
    try {
      const player = usePlayer.getState();
      const current = player.prepared;
      if (current?.selection.documentId === book.id && sameSelection(current.selection, player.selection) && player.status?.state !== 'completed') {
        await player.changeVoice(voice);
        const updated = usePlayer.getState();
        if (updated.prepared?.options.voice !== voice || !sameSelection(updated.prepared.selection, current.selection)) {
          setVoiceError(updated.error || '未能切换音色，请重试。');
          return;
        }
      }
      await saveListenOptions({ ...await getListenOptions(), voice });
      setDefaultVoice(voice);
    } catch (cause) {
      setVoiceError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      changingVoice.current = false;
      setSavingVoice(undefined);
    }
  }

  async function chooseRate(rate: number) {
    if (savingRate || changingVoice.current) return;
    setVoiceError('');
    setSavingRate(true);
    try {
      const player = usePlayer.getState();
      if (activeRate !== undefined && player.prepared?.selection.documentId === book.id) await player.changeRate(rate);
      await saveListenOptions({ ...await getListenOptions(), rate });
      setDefaultRate(rate);
    } catch (cause) {
      setVoiceError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSavingRate(false);
    }
  }

  const disabled = preparingPdf ? !cancelable
    : pdfStep === 'ready' ? (busy && !selected) || Boolean(savingVoice || switchingVoice)
    : pdfStep ? busyHere || Boolean(savingVoice) : preparing || (busyHere && !playing && !paused);
  const rate = activeRate ?? defaultRate;
  const voice = activeVoice ?? defaultVoice;
  return <><View style={[ui.dock, {
    paddingBottom: Math.max(10, insets.bottom),
    paddingLeft: Math.max(16, insets.left),
    paddingRight: Math.max(16, insets.right),
  }]}>
    {detail || showProgress ? <View style={ui.status}>
      {preparingPdf && <ActivityIndicator size="small" color={color.green} />}
      <View style={ui.statusText}>
        {showProgress && <SpeechProgressView progress={progress} />}
        {detail ? <Text accessibilityLiveRegion="polite" style={[styles.detail, !preparingPdf && (error || state === 'error') && ui.error]}>
          {detail}
        </Text> : null}
      </View>
      {readyWhilePreparing && cancelable && <IconButton label="取消准备" icon="close" onPress={() => void cancelPreparation()} />}
    </View> : null}
    <View style={ui.controls}>
      <Pressable accessibilityLabel="选起点" accessibilityRole="button"
        disabled={!book.page_count || Boolean(switchingVoice || savingVoice)}
        onPress={() => setStartPicker(page)}
        style={({ pressed }) => [ui.tool, pressed && styles.pressed,
          (!book.page_count || Boolean(switchingVoice || savingVoice)) && styles.disabled]}>
        <Icon name="locate-outline" size={22} />
        <Text style={ui.toolText}>选起点</Text>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }}
        disabled={disabled} onPress={() => void toggle()}
        style={({ pressed }) => [ui.primary, preparingPdf && ui.cancel, disabled && styles.disabled, pressed && styles.pressed]}>
        <Icon name={preparingPdf ? 'close' : pdfStep === 'prepare' || pdfStep === 'retry' ? 'headset-outline' : playing ? 'pause' : 'play'}
          size={21} tint={preparingPdf ? color.green : color.accent} />
        <Text style={[styles.actionText, ui.primaryText, !preparingPdf && styles.filledText]}>{label}</Text>
      </Pressable>
      <Pressable accessibilityLabel="播放设置" accessibilityRole="button" onPress={openSettings}
        style={({ pressed }) => [ui.tool, pressed && styles.pressed]}>
        <Icon name="options-outline" size={22} />
        <Text style={ui.toolText}>播放设置</Text>
      </Pressable>
    </View>
  </View>
    {startPicker !== undefined && <ReadingStartSheet book={book} currentPage={startPicker}
      close={() => setStartPicker(undefined)} choose={chooseStart} />}
    {settingsOpen && <PlaybackSheet title="播放设置" compact close={() => setSettingsOpen(false)}>
      <Text accessibilityRole="header" style={styles.heading}>朗读音色</Text>
      {voice ? <VoiceChoices voice={voice} switching={savingVoice ?? switchingVoice}
        disabled={savingRate || (busy && selected && !activeVoice)} onChange={choice => void chooseVoice(choice)} />
        : !voiceError && <Text accessibilityLiveRegion="polite" style={styles.detail}>正在读取音色…</Text>}
      {rate !== undefined && <>
        <Text accessibilityRole="header" style={styles.heading}>播放速度</Text>
        <RateChoices rate={rate} onChange={next => void chooseRate(next)} disabled={savingRate || !!savingVoice || !!switchingVoice || (busy && selected && !activeRate)} />
      </>}
      {voiceError ? <Text selectable accessibilityLiveRegion="polite" style={ui.error}>{voiceError}</Text> : null}
      {(!pdf || queue) && <Action label="打开播放器" icon="headset-outline" onPress={() => void showPlayer()} />
      }
    </PlaybackSheet>}
  </>;
}

const ui = StyleSheet.create({
  dock: { backgroundColor: color.white, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.line, paddingTop: 12, gap: 10 },
  controls: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  tool: { width: 64, minHeight: 52, alignItems: 'center', justifyContent: 'center', gap: 4 },
  toolText: { color: color.green, fontWeight: '500', fontSize: 13, lineHeight: 18, textAlign: 'center' },
  primary: { flex: 1, minHeight: 54, borderRadius: 28, backgroundColor: color.green, alignItems: 'center',
    justifyContent: 'center', gap: 8, paddingHorizontal: 10, paddingVertical: 8, flexDirection: 'row' },
  primaryText: { fontSize: 17, lineHeight: 24 },
  cancel: { backgroundColor: color.mint },
  status: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  statusText: { flex: 1, gap: 4 },
  error: { color: color.danger },
});
