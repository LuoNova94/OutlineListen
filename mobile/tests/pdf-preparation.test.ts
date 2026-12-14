import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import type { PlaybackStatus } from '../modules/outline-native/index.ts';
import type { PlaybackSelection } from '../src/repositories/playback.ts';
import { pdfPreparationStep } from '../src/domain/playback/pdf-preparation.ts';

test('PDF preparation enables manual playback as soon as the first batch is queued', () => {
  assert.equal(pdfPreparationStep(undefined, false, false), 'prepare');
  assert.equal(pdfPreparationStep(undefined, true, false), 'preparing');
  assert.equal(pdfPreparationStep({ hasPlayed: false, complete: false }, true, false), 'ready');
  assert.equal(pdfPreparationStep({ hasPlayed: false, complete: true }, true, false), 'ready');
  assert.equal(pdfPreparationStep({ hasPlayed: false, complete: true }, false, false), 'ready');
});

test('interrupted preparation is recoverable and playback already started can keep its usual controls', () => {
  assert.equal(pdfPreparationStep({ hasPlayed: false, complete: false }, false, true), 'retry');
  assert.equal(pdfPreparationStep({ hasPlayed: false, complete: false }, false, false), 'prepare');
  assert.equal(pdfPreparationStep({ hasPlayed: true, complete: false }, true, false), undefined);
});

test('prepare-only entry creates a silent queue until the user starts playback', { timeout: 3000 }, async t => {
  const prefixReady = Promise.withResolvers<void>();
  let remainingPage = Promise.withResolvers<void>();
  const options = { rate: 1, rounds: 1, voice: 'female', readCode: false } as const;
  const status: PlaybackStatus = { state: 'paused', index: 0, positionMs: 0, durationMs: 1400 };
  const paragraph = { id: 'p1', pageId: 'page1', pageNumber: 1, chapterId: null, kind: 'paragraph', text: '第一句。', revision: 1 };
  const clip = { uri: 'first.wav', kind: 'speech', round: 1, paragraphId: paragraph.id } as const;
  const nativeCalls: string[] = [];
  const progressCalls: string[] = [];
  const saves: string[] = [];
  const prompts: string[] = [];
  let answer = '取消';
  let firstPage: Promise<void> | undefined;
  let jobId = '';
  const fixture = Symbol.for('pdf-preparation-fixture');
  Object.defineProperty(globalThis, fixture, { configurable: true, value: {
    alert(title: string, message: string, actions: { text: string; onPress(): void }[]) {
      prompts.push(title + message);
      const action = actions.find(button => button.text === answer);
      assert.ok(action, answer);
      action.onPress();
    },
    native: {
      beginSpeechPreparation: async (id: string, title: string, total: number) => {
        jobId = id;
        progressCalls.push(`begin ${title} ${total}`);
        return true;
      },
      updateSpeechPreparation: async (id: string, completed: number, page: number) => {
        assert.equal(id, jobId);
        progressCalls.push(`page ${page} completed ${completed}`);
      },
      endSpeechPreparation: async (id: string, success: boolean) => {
        assert.equal(id, jobId);
        progressCalls.push(`end ${success}`);
      },
      playbackStatus: async () => ({ ...status }),
      stop: async () => { nativeCalls.push('stop'); status.state = 'paused'; },
      beginPlaybackSession: async () => { nativeCalls.push('begin'); status.positionMs = 0; status.state = 'paused'; },
      appendPlaybackSession: async (_key: string, clips: unknown[], final: boolean) => {
        assert.equal(clips.length, final ? 0 : 1);
        nativeCalls.push(final ? 'finish' : 'append');
      },
      play: async () => { nativeCalls.push('play'); status.state = 'playing'; },
      pause: async () => { nativeCalls.push('pause'); status.state = 'paused'; },
    },
    repository: {
      getListenOptions: async () => options,
      loadPlaybackAnchor: async () => null,
      rememberSelection: async () => {},
      savePlaybackProgress: async ({ selection }: { selection: PlaybackSelection }, _: unknown, current: PlaybackStatus) => {
        saves.push(selection.documentId + ':' + current.positionMs);
      },
      planSelection: async (selection: PlaybackSelection) => ({
        key: selection.documentId + ':book', profile: 'pdf', selection, options, pageCount: 2, firstPage: 1, lastPage: 2,
        async *prepareTurns(onPage: (page: number) => void) {
          onPage(1);
          if (firstPage) await firstPage;
          yield { paragraph, clips: [clip], isFinal: false };
          await remainingPage.promise;
          onPage(2);
          yield {
            paragraph: { ...paragraph, id: 'p2', pageId: 'page2', pageNumber: 2, text: '下一页。' },
            clips: [{ ...clip, paragraphId: 'p2', uri: 'next.wav' }], isFinal: false,
          };
          yield { clips: [], isFinal: true };
        },
      }),
    },
  } });
  const fake = (code: string) => `data:text/javascript,${encodeURIComponent(code)}`;
  const globalFixture = 'globalThis[Symbol.for("pdf-preparation-fixture")]';
  const modules = new Map([
    ['react-native', fake(`export const Alert = { alert: ${globalFixture}.alert };`)],
    ['../../modules/outline-native', fake(`export const outlineNative = ${globalFixture}.native;`)],
    ['../../../modules/outline-native', fake(`export const outlineNative = ${globalFixture}.native;`)],
    ['@/services/tts/preparation', new URL('../src/services/tts/preparation.ts', import.meta.url).href],
    ['@/repositories/playback', fake(`export const { getListenOptions, planSelection, loadPlaybackAnchor, rememberSelection, savePlaybackProgress } = ${globalFixture}.repository;`)],
    ['@/stores/player', new URL('../src/stores/player.ts', import.meta.url).href],
    ['expo-router', fake('export const router = { push() { throw Error("preparation must stay on the reader"); } };')],
  ]);
  const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
    const url = modules.get(specifier);
    return url ? { url, shortCircuit: true } : nextResolve(specifier, context);
  } });
  t.after(() => {
    hooks.deregister();
    Reflect.deleteProperty(globalThis, fixture);
  });
  const { usePlayer } = await import('../src/stores/player.ts');
  const { playWholeBook, openShelfBook } = await import('../src/features/player/play-book.ts');
  const unsubscribe = usePlayer.subscribe(state => {
    if (state.prepared) prefixReady.resolve();
  });
  t.after(unsubscribe);

  const download = playWholeBook({ id: 'pdf', title: '样例' }, { openPlayer: false, prepareOnly: true });
  await prefixReady.promise;
  let current = usePlayer.getState();
  assert.equal(current.busy, true);
  assert.equal(pdfPreparationStep(current.prepared, current.busy, Boolean(current.error)), 'ready');
  assert.deepEqual(nativeCalls, ['begin']);
  assert.deepEqual(current.speechProgress, {
    documentId: 'pdf', currentPage: 1, completedPages: 0, totalPages: 2, state: 'preparing', background: true,
  });
  assert.deepEqual(progressCalls, ['begin 样例 2', 'page 1 completed 0']);
  await current.play();
  assert.equal(usePlayer.getState().status?.state, 'playing');
  assert.equal(usePlayer.getState().prepared?.complete, false);
  await current.pause();

  remainingPage.resolve();
  await download;
  current = usePlayer.getState();
  assert.equal(current.prepared?.complete, true);
  assert.equal(current.speechProgress?.state, 'ready');
  assert.equal(current.speechProgress?.completedPages, 2);
  assert.deepEqual(progressCalls, ['begin 样例 2', 'page 1 completed 0', 'page 2 completed 1', 'page 2 completed 2', 'end true']);
  assert.equal(current.status?.state, 'paused');
  assert.deepEqual(current.prepared?.clips.map(item => item.uri), ['first.wav', 'next.wav']);
  assert.deepEqual(nativeCalls, ['begin', 'play', 'pause', 'append', 'finish']);
  await current.play();
  assert.deepEqual(nativeCalls, ['begin', 'play', 'pause', 'append', 'finish', 'play']);
  assert.equal(usePlayer.getState().status?.state, 'playing');

  // Replace a playing book and then change the starting point while OCR
  // for the next page is outstanding. The retired job cannot append clips.
  remainingPage = Promise.withResolvers<void>();
  const firstScope = { kind: 'book' as const, startPage: 1 };
  const secondScope = { ...firstScope, startParagraphId: 'p1' };
  const queued = Promise.withResolvers<void>();
  const stopWatching = usePlayer.subscribe(state => {
    if (state.prepared?.selection.scope === firstScope && state.status?.state === 'paused') queued.resolve();
  });
  const request = { openPlayer: false, prepareOnly: true };
  const book = { id: 'pdf', title: '样例' };
  const pending = playWholeBook(book, { ...request, startAt: firstScope });
  await queued.promise;
  stopWatching();
  assert.equal(usePlayer.getState().busy, true);
  assert.equal(usePlayer.getState().status?.state, 'paused');
  const oldGate = remainingPage;
  remainingPage = Promise.withResolvers<void>();
  remainingPage.resolve();
  await playWholeBook(book, { ...request, startAt: secondScope });
  oldGate.resolve();
  await pending;
  const replaced = usePlayer.getState();
  assert.equal(replaced.prepared?.selection.scope, secondScope);
  assert.equal(replaced.prepared?.hasPlayed, false);
  assert.equal(replaced.status?.state, 'paused');
  assert.equal(replaced.error, '');
  assert.deepEqual(nativeCalls.slice(-6), ['stop', 'begin', 'stop', 'begin', 'append', 'finish']);

  const other = { id: 'second', title: '第二本', kind: 'pdf' as const };
  await t.test('another PDF can replace a blocked first page without dropping the chosen start', async () => {
    const blocked = Promise.withResolvers<void>();
    firstPage = blocked.promise;
    const started = Promise.withResolvers<void>();
    const unsubscribe = usePlayer.subscribe(s => { if (s.busy && s.speechProgress?.background) started.resolve(); });
    const old = playWholeBook(book, { ...request, startAt: secondScope });
    await started.promise;
    unsubscribe();
    const previous = usePlayer.getState();
    await playWholeBook(other, request);
    assert.equal(prompts.length, 1);
    assert.match(prompts[0]!, /样例.*准备/);
    assert.equal(usePlayer.getState(), previous);
    answer = '只看原文';
    let opened = '';
    await openShelfBook(other, () => { opened = other.id; });
    assert.equal(opened, other.id);
    assert.equal(usePlayer.getState(), previous);
    firstPage = undefined;
    answer = '暂停并切换';
    await playWholeBook(other, request);
    assert.equal(usePlayer.getState().prepared?.selection.documentId, other.id);
    assert.equal(usePlayer.getState().status?.state, 'paused');
    assert.equal(usePlayer.getState().busy, false);
    assert.ok(progressCalls.includes('end false'));
    const count = nativeCalls.length;
    blocked.resolve();
    await old;
    assert.equal(nativeCalls.length, count);
    await playWholeBook(book, request);
    assert.deepEqual(usePlayer.getState().prepared?.selection.scope, secondScope);
  });

  await t.test('switching while listening saves the old position and ignores late audio', async () => {
    const gate = Promise.withResolvers<void>();
    remainingPage = gate;
    const queued = Promise.withResolvers<void>();
    const unsubscribe = usePlayer.subscribe(state => {
      if (state.busy && state.prepared?.selection.scope === firstScope && state.status?.state === 'paused') queued.resolve();
    });
    const old = playWholeBook(book, { ...request, startAt: firstScope });
    await queued.promise;
    unsubscribe();
    await usePlayer.getState().play();
    status.positionMs = 735;
    answer = '取消';
    await playWholeBook(other, request);
    assert.match(prompts.at(-1)!, /播放.*准备/);
    assert.equal(status.state, 'playing');
    remainingPage = Promise.withResolvers<void>();
    remainingPage.resolve();
    answer = '暂停并切换';
    await playWholeBook(other, { openPlayer: false });
    assert.ok(saves.includes('pdf:735'));
    assert.equal(usePlayer.getState().prepared?.selection.documentId, other.id);
    assert.equal(status.state, 'playing');
    const count = nativeCalls.length;
    gate.resolve();
    await old;
    assert.equal(nativeCalls.length, count);
    assert.equal(usePlayer.getState().speechProgress?.documentId, other.id);
    answer = '取消';
    await playWholeBook(book, request);
    assert.match(prompts.at(-1)!, /第二本.*播放/);
    assert.equal(usePlayer.getState().prepared?.selection.documentId, other.id);
    assert.equal(status.state, 'playing');
  });
});
