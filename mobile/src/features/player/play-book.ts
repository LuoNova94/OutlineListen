import { Alert } from 'react-native';
import { router } from 'expo-router';
import type { BookScope } from '@/domain/playback/scope';
import { getListenOptions, type PlaybackSelection } from '@/repositories/playback';
import { usePlayer } from '@/stores/player';

type Book = { id: string; title: string };
let confirming = false;

function activity() {
  const { busy, selection, prepared, status, switchingVoice } = usePlayer.getState();
  const playing = status?.state === 'playing' || status?.state === 'buffering' || status?.state === 'waiting';
  const preparing = busy || Boolean(switchingVoice);
  const current = preparing ? selection : playing ? prepared?.selection : undefined;
  if (!current) return;
  const action = playing && preparing ? '正在播放并准备后续语音' : playing ? '正在播放' : '正在准备朗读';
  return { current, action };
}

// All playback entry points ask before changing selection, navigation or the
// native queue. The shelf also lets the reader browse without taking over.
export async function requestBookSwitch(book: Book & { kind?: string }, browse?: () => void) {
  if (confirming) return false;
  const active = activity();
  if (!active || active.current.documentId === book.id) return 'ready';
  confirming = true;
  try {
    const next = browse && book.kind === 'pdf' ? '，并为新书准备朗读' : '';
    const choice = await new Promise<'switch' | 'browse' | 'cancel'>(resolve => {
      Alert.alert(`切换到《${book.title}》？`,
        `《${active.current.title}》${active.action}。切换会暂停原书${next}。收听位置和已生成的语音都会保留。`, [
          { text: '取消', style: 'cancel', onPress: () => resolve('cancel') },
          ...(browse ? [{ text: '只看原文', onPress: () => resolve('browse') }] : []),
          { text: '暂停并切换', onPress: () => resolve('switch') },
        ], { cancelable: true, onDismiss: () => resolve('cancel') });
    });
    if (choice === 'browse') browse?.();
    if (choice !== 'switch') return false;
    const latest = activity();
    if (latest && latest.current !== active.current) return false;
    if (latest) await usePlayer.getState().cancel('switch');
    return 'switched';
  } catch (cause) {
    Alert.alert('暂时无法切换', cause instanceof Error ? cause.message : String(cause));
    return false;
  } finally {
    confirming = false;
  }
}

export async function openShelfBook(book: Book & { kind: string }, open: () => void) {
  const result = await requestBookSwitch(book, open);
  if (!result) return;
  open();
  if (result === 'switched' && book.kind === 'pdf') {
    await playWholeBook(book, { openPlayer: false, prepareOnly: true });
  }
}

export async function playWholeBook(
  book: Book,
  { openPlayer = true, resume = false, prepareOnly = false, startAt }: {
    openPlayer?: boolean; resume?: boolean; prepareOnly?: boolean; startAt?: BookScope;
  } = {},
) {
  if (!await requestBookSwitch(book)) return;
  const current = usePlayer.getState();
  if (current.switchingVoice || (current.busy && (!startAt || current.selection?.documentId !== book.id))) return;
  const paused = startAt ? undefined : current.pausedBooks[book.id];
  const scope = paused?.selection.scope ?? startAt ?? { kind: 'book' };
  const selection: PlaybackSelection = { documentId: book.id, title: book.title, scope };
  current.select(selection);
  if (openPlayer) router.push('/player');
  try {
    const options = paused?.options ?? await getListenOptions();
    if (usePlayer.getState().selection === selection) {
      await usePlayer.getState().start(selection, options, prepareOnly ? 'download' : 'play',
        resume || paused?.resume, startAt ? 'replace' : undefined);
    }
  } catch (cause) {
    if (usePlayer.getState().selection === selection) {
      usePlayer.setState({ error: cause instanceof Error ? cause.message : String(cause) });
    }
  }
}
