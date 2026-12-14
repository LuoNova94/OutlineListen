import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import type { PlaybackPlan } from '../src/repositories/playback.ts';
import type { SpeechProgress } from '../src/services/tts/preparation.ts';

type Stopped = (event: { id: string; reason: 'cancelled' | 'expired' | 'foreground' }) => void;
const native = {
  addListener: (_event: string, _listener: Stopped) => ({ remove() {} }),
  beginSpeechPreparation: async (_id: string) => true,
  updateSpeechPreparation: async () => {},
  endSpeechPreparation: async (_id: string, _success: boolean) => {},
};
const key = Symbol.for('speech-preparation-native');
Object.defineProperty(globalThis, key, { value: native, configurable: true });
const hooks = registerHooks({ resolve(specifier, context, next) {
  if (specifier !== '../../../modules/outline-native') return next(specifier, context);
  return { shortCircuit: true, url: 'data:text/javascript,export const outlineNative=globalThis[Symbol.for("speech-preparation-native")]' };
} });
const { speechPreparation } = await import('../src/services/tts/preparation.ts');
hooks.deregister();
Reflect.deleteProperty(globalThis, key);

function prepare() {
  const controller = new AbortController();
  const plan = { firstPage: 8, lastPage: 10, selection: { documentId: 'book', title: '测试' } } as PlaybackPlan;
  const progress: SpeechProgress[] = [];
  const messages: string[] = [];
  const task = speechPreparation(plan, true, controller, value => progress.push(value), message => messages.push(message));
  return { task, controller, progress, messages };
}

test('system interruption retains only complete pages and a late event cannot interrupt a replacement', async t => {
  const listeners = new Set<Stopped>();
  const ids: string[] = [];
  const ended: [string, boolean][] = [];
  t.mock.method(native, 'addListener', (_event: string, listener: Stopped) => {
    listeners.add(listener);
    return { remove: () => listeners.delete(listener) };
  });
  t.mock.method(native, 'beginSpeechPreparation', async (id: string) => { ids.push(id); return true; });
  t.mock.method(native, 'endSpeechPreparation', async (id: string, success: boolean) => { ended.push([id, success]); });
  const old = prepare();
  await old.task.begin();
  old.controller.abort();
  const current = prepare();
  await current.task.begin();
  current.task.enterPage(9);
  for (const listener of listeners) listener({ id: ids[0]!, reason: 'cancelled' });
  assert.equal(current.controller.signal.aborted, false);
  for (const listener of listeners) listener({ id: ids[1]!, reason: 'expired' });
  current.task.enterPage(10);
  current.task.finish(false);
  assert.deepEqual(current.progress.at(-1), {
    documentId: 'book', currentPage: 9, totalPages: 3, completedPages: 1, state: 'interrupted', background: true,
  });
  assert.equal(current.controller.signal.aborted, true);
  assert.match(current.messages[0]!, /已保留/);
  assert.equal(listeners.size, 0);
  assert.deepEqual(ended, [[ids[0], false], [ids[1], false]]);
});

test('foreground synthesis finishes when only the background grant expires', async t => {
  let notify!: Stopped;
  let id!: string;
  t.mock.method(native, 'addListener', (_event: string, listener: Stopped) => {
    notify = listener;
    return { remove() {} };
  });
  t.mock.method(native, 'beginSpeechPreparation', async (value: string) => { id = value; return true; });
  const { task, controller, progress, messages } = prepare();
  await task.begin();
  notify({ id, reason: 'foreground' });
  assert.equal(progress.at(-1)?.background, false);
  task.enterPage(9);
  task.finish(true);
  assert.equal(controller.signal.aborted, false);
  assert.equal(messages.length, 0);
  assert.equal(progress.at(-1)?.state, 'ready');
  assert.equal(progress.at(-1)?.completedPages, 3);
});

test('a cancellation during service startup releases the eventual grant without publishing stale progress', async t => {
  const grant = Promise.withResolvers<boolean>();
  t.mock.method(native, 'beginSpeechPreparation', () => grant.promise);
  const release = t.mock.method(native, 'endSpeechPreparation');
  const { task, progress, controller } = prepare();
  const started = task.begin();
  controller.abort();
  grant.resolve(true);
  await started;
  task.finish(false);
  assert.equal(progress.length, 1);
  assert.equal(release.mock.callCount(), 1);
  assert.equal(release.mock.calls[0]?.arguments[1], false);
});

test('a denied background request still allows foreground preparation and never counts a failed page as complete', async t => {
  t.mock.method(native, 'beginSpeechPreparation', async () => { throw new Error('unavailable'); });
  const { task, progress, controller } = prepare();
  await task.begin();
  task.enterPage(10);
  task.finish(false);
  assert.equal(controller.signal.aborted, false);
  assert.deepEqual(progress.at(-1), {
    documentId: 'book', currentPage: 10, completedPages: 2, totalPages: 3, state: 'failed', background: false,
  });
});
