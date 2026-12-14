import { create } from 'zustand';
import { usesRevisedReading } from '../services/tts/spelling.ts';
import { outlineNative, type PlaybackStatus } from '../../modules/outline-native';
import type { PlaybackClip } from '@/domain/playback/prepared-queue';
import type { PlaybackParagraph } from '@/domain/playback/scope';
import { speechPreparation, type SpeechProgress } from '@/services/tts/preparation';
import {
  loadPlaybackAnchor, planSelection, rememberSelection, savePlaybackProgress,
  type ListenOptions, type PlaybackAnchor, type PlaybackPlan, type PlaybackSelection, type VoiceGender,
} from '@/repositories/playback';

type Prepared = PlaybackPlan & {
  paragraphs: PlaybackParagraph[];
  clips: PlaybackClip[];
  turnsReady: number;
  complete: boolean;
  hasPlayed: boolean;
};
type StartMode = 'play' | 'restore' | 'download';
type VoiceChange = { from: Prepared; anchor?: PlaybackAnchor; wasPlaying: boolean; ready(): void };
type PausedBook = {
  selection: PlaybackSelection;
  options?: ListenOptions;
  resume: boolean;
  progress?: SpeechProgress;
};
type PlayerStore = {
  selection?: PlaybackSelection;
  resumeOptions?: ListenOptions;
  prepared?: Prepared;
  speechProgress?: SpeechProgress;
  pausedBooks: Record<string, PausedBook>;
  status?: PlaybackStatus;
  busy: boolean;
  switchingVoice?: VoiceGender;
  error: string;
  select(selection: PlaybackSelection, resumeOptions?: ListenOptions): void;
  start(selection: PlaybackSelection, options: ListenOptions, mode: StartMode, resume?: boolean, transition?: VoiceChange | 'replace'): Promise<void>;
  changeVoice(voice: VoiceGender): Promise<void>;
  changeRate(rate: number): Promise<void>;
  play(): Promise<void>;
  pause(): Promise<void>;
  step(direction: -1 | 1): Promise<void>;
  seek(position: number, index?: number): Promise<void>;
  cancel(reason?: 'switch'): Promise<void>;
  refresh(forceSave?: boolean): Promise<void>;
  clearPrepared(): void;
};

let preparing: { controller: AbortController; book: PausedBook } | undefined;
let releasing = false;
let readingStatus: Promise<void> | undefined;
let lastSaved = 0;
let lastProgress = '';

export function sameSelection(a?: PlaybackSelection, b?: PlaybackSelection) {
  return a?.documentId === b?.documentId && JSON.stringify(a?.scope) === JSON.stringify(b?.scope);
}

function isPlaying(status: PlaybackStatus) {
  return status.state === 'playing' || status.state === 'buffering' || status.state === 'waiting';
}

export const usePlayer = create<PlayerStore>((set, get) => ({
  busy: false,
  error: '',
  pausedBooks: {},
  select(selection, resumeOptions) { set({ selection, resumeOptions, error: '' }); },
  clearPrepared() {
    preparing?.controller.abort();
    set({ prepared: undefined, status: undefined, error: '', speechProgress: undefined });
  },
  async start(selection, options, mode, resume = mode === 'restore', transition) {
    if (releasing || (preparing && !transition)) return;
    const change = transition === 'replace' ? undefined : transition;
    const useBackground = mode === 'download' || Boolean(change && (!change.from.hasPlayed || get().speechProgress?.background));
    preparing?.controller.abort();
    const controller = new AbortController();
    preparing = { controller, book: { selection, options, resume } };
    const { signal } = controller;
    const pausedBooks = { ...get().pausedBooks };
    delete pausedBooks[selection.documentId];
    set({ busy: true, error: '', selection, speechProgress: undefined, pausedBooks });
    let progress: ReturnType<typeof speechPreparation> | undefined;
    let finished = false;
    try {
      await get().refresh(true);
      if (signal.aborted) return;
      // A new starting point supersedes the old queue, including its pending
      // append operations. Keep the saved listening position until play().
      const previousQueue = get().prepared;
      if (previousQueue && (transition === 'replace' || previousQueue.selection.documentId !== selection.documentId)) {
        await outlineNative.stop();
        if (signal.aborted) return;
        set({ prepared: undefined, status: undefined });
      }
      const anchor = change?.anchor ?? (resume ? await loadPlaybackAnchor(selection) : null);
      const from = options.rounds === 1 ? anchor ?? undefined : undefined;
      const plan = await planSelection(selection, options, signal, from);
      if (signal.aborted) return;
      progress = speechPreparation(plan, useBackground, controller,
        value => { if (preparing?.controller === controller) set({ speechProgress: value }); },
        error => { if (preparing?.controller === controller) set({ error }); });
      await progress.begin();
      if (signal.aborted) return;
      const checkpoint = resume && !from && anchor?.synthesisKey === plan.key
        ? await outlineNative.playbackCheckpoint(plan.key) : null;
      const prefix: PlaybackClip[] = [];
      const paragraphs: PlaybackParagraph[] = [];
      const seen = new Set<string>();
      const minTurns = plan.pageCount === undefined && !change ? 2 : 1;
      let seekTo: { index: number; positionMs: number } | undefined;
      let turnsReady = 0;
      let began = false;
      for await (const { paragraph, clips, isFinal } of plan.prepareTurns(progress.enterPage)) {
        if (signal.aborted) return;
        if (paragraph) {
          turnsReady++;
          if (!seen.has(paragraph.id)) {
            seen.add(paragraph.id);
            paragraphs.push(paragraph);
          }
        }
        if (!began) {
          if (!checkpoint && anchor && paragraph?.id === anchor.paragraphId && clips[0]?.round === Math.min(anchor.round, options.rounds ?? 1)) {
            const sameAudio = (anchor.synthesisKey.startsWith(`${plan.profile}:`)
              || (plan.previousProfile && anchor.synthesisKey.startsWith(`${plan.previousProfile}:`) && !usesRevisedReading(paragraph.text) && !paragraph.derivedText))
              && anchor.textRevision === paragraph.revision && anchor.phase !== 'waiting';
            seekTo = {
              index: prefix.length + (sameAudio ? Math.min(anchor.clipIndex, clips.length - 1) : 0),
              positionMs: sameAudio ? anchor.positionMs : 0,
            };
          }
          prefix.push(...clips);
          if (!isFinal && (turnsReady < minTurns || prefix.length <= (checkpoint?.index ?? 0) || (anchor && !checkpoint && !from && !seekTo))) continue;
          if (!prefix.length) throw new Error('这份资料没有可朗读的文字。');
          const previous = change && await outlineNative.playbackStatus();
          const shouldPlay = change && previous
            ? isPlaying(previous) || (previous.state === 'completed' && change.wasPlaying)
            : mode === 'play';
          if (signal.aborted) return;
          await outlineNative.beginPlaybackSession(prefix, {
            key: plan.key, title: selection.title, rate: options.rate,
            resume: Boolean(checkpoint), isFinal, repeat: options.rounds === null,
          });
          if (signal.aborted) return;
          if (seekTo && (seekTo.index || seekTo.positionMs)) await outlineNative.seekPlayback(seekTo.index, seekTo.positionMs);
          if (signal.aborted) return;
          began = true;
          lastSaved = 0;
          lastProgress = '';
          set({ prepared: { ...plan, paragraphs: [...paragraphs], clips: prefix, turnsReady, complete: isFinal, hasPlayed: change?.from.hasPlayed ?? false }, status: undefined });
          if (shouldPlay) await get().play();
          else if (change?.from.hasPlayed) await rememberSelection(selection, plan.options);
          if (signal.aborted) return;
          await get().refresh(Boolean(change));
          change?.ready();
        } else {
          await outlineNative.appendPlaybackSession(plan.key, clips, isFinal);
          if (signal.aborted) return;
          set(state => state.prepared?.key === plan.key
            ? { prepared: { ...state.prepared, paragraphs: [...paragraphs], clips: [...state.prepared.clips, ...clips], turnsReady, complete: isFinal } }
            : {});
        }
        if (isFinal) finished = true;
      }
    } catch (error) {
      if (!signal.aborted) set({ error: error instanceof Error ? error.message : String(error) });
    } finally {
      progress?.finish(finished);
      if (preparing?.controller === controller) {
        preparing = undefined;
        set({ busy: false });
      }
      change?.ready();
    }
  },
  async changeVoice(voice) {
    const { selection, prepared: from, switchingVoice } = get();
    if (releasing || !selection || !from || !sameSelection(from.selection, selection) || switchingVoice || from.options.voice === voice) return;
    set({ switchingVoice: voice, error: '' });
    let status: PlaybackStatus;
    try {
      status = await outlineNative.playbackStatus();
    } catch (cause) {
      if (get().selection === selection) set({ switchingVoice: undefined });
      throw cause;
    }
    if (releasing || get().prepared?.key !== from.key || get().selection !== selection || get().switchingVoice !== voice) {
      if (get().selection === selection) set({ switchingVoice: undefined });
      return;
    }
    const clip = from.clips[Math.min(status.index, from.clips.length - 1)];
    const paragraph = from.paragraphs.find(item => item.id === clip?.paragraphId);
    const anchor = paragraph && clip && status.state !== 'completed' ? {
      paragraphId: paragraph.id,
      pageNumber: paragraph.pageNumber,
      synthesisKey: from.key,
      textRevision: paragraph.revision,
      round: clip.round,
      clipIndex: 0,
      positionMs: 0,
      phase: 'audio',
    } : undefined;
    await new Promise<void>(resolve => {
      let notified = false;
      const ready = () => {
        if (notified) return;
        notified = true;
        if (get().selection === selection) set({ switchingVoice: undefined });
        resolve();
      };
      void get().start(selection, { ...from.options, voice }, 'restore', false, {
        from, anchor, wasPlaying: isPlaying(status), ready,
      });
    });
  },
  async changeRate(rate) {
    const { prepared, selection, switchingVoice } = get();
    if (!prepared || !sameSelection(prepared.selection, selection) || switchingVoice) return;
    if (prepared.options.rate === rate) return;
    await outlineNative.setPlaybackRate(prepared.key, rate);
    // Another batch may have been appended while the bridge was busy.
    const latest = get().prepared;
    if (!latest || latest.key !== prepared.key || latest.selection !== prepared.selection) return;
    const options = { ...latest.options, rate };
    set({ prepared: { ...latest, options } });
    if (latest.hasPlayed) {
      await rememberSelection(latest.selection, options);
      await get().refresh(true);
    }
  },
  async play() {
    const prepared = get().prepared;
    if (releasing || !prepared) return;
    await outlineNative.play();
    if (get().prepared?.selection !== prepared.selection || get().prepared?.key !== prepared.key) return;
    set(state => state.prepared?.key === prepared.key ? { prepared: { ...state.prepared, hasPlayed: true } } : {});
    await rememberSelection(prepared.selection, prepared.options);
    await get().refresh(true);
  },
  async pause() {
    await outlineNative.pause();
    await get().refresh(true);
  },
  async step(direction) {
    await outlineNative.stepParagraph(direction);
    await get().refresh(true);
  },
  async seek(position, index) {
    const status = get().status;
    if (!status) return;
    await outlineNative.seekPlayback(index ?? status.index, Math.round(position));
    await get().refresh(true);
  },
  async cancel(reason) {
    if (releasing) return;
    releasing = true;
    const { prepared, speechProgress } = get();
    const interrupted = preparing?.book;
    const selection = interrupted?.selection ?? prepared?.selection;
    // Retire the job immediately. An OCR or synthesis call may outlive the
    // switch, and its finally block must not clear the next book's busy flag.
    preparing?.controller.abort();
    preparing = undefined;
    try {
      if (prepared?.hasPlayed) await outlineNative.pause();
      await get().refresh(true);
      await outlineNative.stop();
      if (reason === 'switch') {
        const pausedBooks = { ...get().pausedBooks };
        if (selection?.scope.kind === 'book') {
          const queue = prepared?.selection.documentId === selection.documentId ? prepared : undefined;
          pausedBooks[selection.documentId] = {
            selection, options: queue?.options ?? interrupted?.options,
            resume: Boolean(queue?.hasPlayed || interrupted?.resume),
            progress: speechProgress?.state === 'preparing' && speechProgress.documentId === selection.documentId
              ? { ...speechProgress, state: 'interrupted', background: false } : undefined,
          };
        }
        set({ pausedBooks, selection: undefined, resumeOptions: undefined, switchingVoice: undefined });
      }
      set({ prepared: undefined, status: undefined, error: '', speechProgress: undefined });
    } finally {
      releasing = false;
      set({ busy: false });
    }
  },
  async refresh(forceSave) {
    const prepared = get().prepared;
    if (!prepared) return;
    // A final checkpoint must not get skipped by a simultaneous UI poll.
    if (readingStatus) {
      if (!forceSave) return;
      await readingStatus;
      if (get().prepared?.selection !== prepared.selection) return;
      return get().refresh(true);
    }
    readingStatus = outlineNative.playbackStatus().then(async status => {
      const latest = get().prepared;
      if (latest?.key !== prepared.key || latest.selection !== prepared.selection) return;
      set({ status });
      const progress = `${status.state}:${status.index}:${status.cycle ?? 1}`;
      if (latest.hasPlayed && (forceSave || progress !== lastProgress || Date.now() - lastSaved >= 2500)) {
        await savePlaybackProgress(latest, latest.clips, status);
        lastSaved = Date.now();
        lastProgress = progress;
      }
    }).catch(error => {
      if (get().prepared?.selection === prepared.selection) set({ error: error instanceof Error ? error.message : String(error) });
    }).finally(() => { readingStatus = undefined; });
    await readingStatus;
  },
}));
