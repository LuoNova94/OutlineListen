import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import type { PlaybackStatus } from '../modules/outline-native/index.ts';
import type { PlaybackClip } from '../src/domain/playback/prepared-queue.ts';
import type { ListenOptions, PlaybackSelection } from '../src/repositories/playback.ts';

const fixture = 'globalThis[Symbol.for("voice-switch-fixture")]';
const fakeModule = (code: string) => `data:text/javascript,${encodeURIComponent(code)}`;
const modules = new Map([
  ['../../modules/outline-native', fakeModule(`export const outlineNative = ${fixture}.native;`)],
  ['../../../modules/outline-native', fakeModule(`export const outlineNative = ${fixture}.native;`)],
  ['@/services/tts/preparation', new URL('../src/services/tts/preparation.ts', import.meta.url).href],
  ['@/repositories/playback', fakeModule(`export const { planSelection, loadPlaybackAnchor, rememberSelection, savePlaybackProgress } = ${fixture}.repository;`)],
]);

test('switching partway through a book starts at the current paragraph and respects a manual pause', { timeout: 3000 }, async t => {
  const oldPage = Promise.withResolvers<void>();
  const newVoice = Promise.withResolvers<void>();
  const newPage = Promise.withResolvers<void>();
  const firstPlayed = Promise.withResolvers<void>();
  const switchingStarted = Promise.withResolvers<void>();
  const done = Promise.withResolvers<void>();
  const rates: number[] = [];
  const seekTargets: number[] = [];
  const track: { key: string; clips: PlaybackClip[] }[] = [];
  const status: PlaybackStatus = { state: 'idle', index: 0, positionMs: 0, durationMs: 4000 };
  const document: PlaybackSelection = { documentId: 'book', title: '全文', scope: { kind: 'book' } };
  const options: ListenOptions = { rate: 1, voice: 'female', rounds: 1, readCode: false };
  const paragraph = { id: 'p2', pageId: 'page-2', pageNumber: 2, chapterId: null, kind: 'paragraph', text: '第二页', revision: 1 };

  Object.defineProperty(globalThis, Symbol.for('voice-switch-fixture'), { configurable: true, value: {
    native: {
      setPlaybackRate: async (key: string, rate: number) => {
        assert.equal(key, track.at(-1)?.key);
        rates.push(rate);
      },
      playbackStatus: async () => ({ ...status }),
      beginPlaybackSession: async (clips: PlaybackClip[], { key }: { key: string }) => {
        track.push({ key, clips: [...clips] });
        Object.assign(status, { state: 'paused', index: 0, positionMs: 0 });
      },
      appendPlaybackSession: async (key: string, clips: PlaybackClip[]) => {
        assert.equal(key, 'male:book');
        track.at(-1)?.clips.push(...clips);
      },
      seekPlayback: async (index: number) => { seekTargets.push(index); },
      play: async () => { status.state = 'playing'; },
      pause: async () => { status.state = 'paused'; },
    },
    repository: {
      loadPlaybackAnchor: async () => null,
      rememberSelection: async () => {},
      savePlaybackProgress: async () => {},
      planSelection: async (selection: PlaybackSelection, settings: ListenOptions, _signal: AbortSignal, from?: { paragraphId: string; pageNumber: number }) => {
        const { voice } = settings;
        if (voice === 'male') {
          assert.equal(from?.paragraphId, paragraph.id);
          assert.equal(from.pageNumber, 2);
          switchingStarted.resolve();
          await newVoice.promise;
        }
        return {
          key: `${voice}:book`, profile: voice, selection, options: settings, pageCount: 3,
          firstPage: from?.pageNumber ?? 1, lastPage: 3,
          async *prepareTurns() {
            yield { paragraph, clips: [{ uri: `${voice}.wav`, kind: 'speech', round: 1, paragraphId: paragraph.id }], isFinal: false };
            await (voice === 'female' ? oldPage.promise : newPage.promise);
            yield { clips: [], isFinal: true };
          },
        };
      },
    },
  } });
  const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
    const url = modules.get(specifier);
    return url ? { url, shortCircuit: true } : nextResolve(specifier, context);
  } });
  const { usePlayer } = await import('../src/stores/player.ts');
  hooks.deregister();
  const unsubscribe = usePlayer.subscribe(state => {
    if (state.status?.state === 'playing') firstPlayed.resolve();
    if (!state.busy && state.prepared?.options.voice === 'male') done.resolve();
  });
  t.after(() => {
    unsubscribe();
    Reflect.deleteProperty(globalThis, Symbol.for('voice-switch-fixture'));
  });

  const initial = usePlayer.getState().start(document, options, 'play');
  await firstPlayed.promise;
  status.positionMs = 1200;
  await usePlayer.getState().changeRate(0.9);
  assert.equal(status.state, 'playing');
  assert.equal(status.positionMs, 1200);
  assert.equal(track.length, 1);
  const switchVoice = usePlayer.getState().changeVoice('male');
  await switchingStarted.promise;
  assert.equal(status.state, 'playing');
  await usePlayer.getState().pause();
  newVoice.resolve();
  await switchVoice;

  assert.equal(usePlayer.getState().switchingVoice, undefined);
  assert.equal(usePlayer.getState().busy, true);
  assert.equal(usePlayer.getState().status?.state, 'paused');
  assert.equal(usePlayer.getState().speechProgress?.totalPages, 2);
  assert.equal(usePlayer.getState().speechProgress?.completedPages, 0);
  assert.deepEqual(track.map(item => item.clips[0]?.uri), ['female.wav', 'male.wav']);
  assert.deepEqual(seekTargets, []);
  assert.equal(usePlayer.getState().prepared?.options.rate, 0.9);
  await usePlayer.getState().changeRate(1.25);
  assert.equal(status.state, 'paused');
  assert.deepEqual(rates, [0.9, 1.25]);
  oldPage.resolve();
  newPage.resolve();
  await initial;
  await done.promise;
  assert.equal(usePlayer.getState().prepared?.complete, true);
  assert.equal(usePlayer.getState().prepared?.options.rate, 1.25);
  assert.equal(track.length, 2);
  assert.equal(usePlayer.getState().speechProgress?.completedPages, 2);
});
