import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

async function loadVoiceModule(native: object, name: string) {
  const key = Symbol.for(name);
  Object.defineProperty(globalThis, key, { value: native, configurable: true });
  const hooks = registerHooks({ resolve(specifier, context, next) {
    if (specifier !== '../../../modules/outline-native') return next(specifier, context);
    const source = `export const outlineNative=globalThis[Symbol.for("${name}")]`;
    return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(source) };
  } });
  try {
    return await import('../src/services/tts/neural.ts?' + name) as typeof import('../src/services/tts/neural.ts');
  } finally {
    hooks.deregister();
    Reflect.deleteProperty(globalThis, key);
  }
}

test('an aborted request does not submit another clip to native synthesis', async () => {
  const speech = await loadVoiceModule({
    async synthesizeNeural() { assert.fail('unexpected clip'); },
  }, 'outline-cancelled');
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(speech.synthesizeNeural('后续。', 'male', 'next.wav', controller.signal), /已取消/);
});

test('both offline voices use the speakers paired with the bundled numbers', async () => {
  const calls: number[] = [];
  const speech = await loadVoiceModule({
    async synthesizeNeural(_text: string, id: number) { calls.push(id); },
  }, 'outline-kokoro');
  assert.equal(speech.neuralVoiceKey, 'kokoro-82m-v1.1-zh-int8');
  await speech.synthesizeNeural('女声。', 'female', 'female.wav');
  await speech.synthesizeNeural('男声。', 'male', 'male.wav');
  assert.deepEqual(calls, [5, 90]);
});

test('places word boundaries around amounts only after the sentence has been selected', async () => {
  const calls: string[] = [];
  const speech = await loadVoiceModule({
    async synthesizeNeural(text: string) { calls.push(text); },
  }, 'outline-currency');
  await speech.synthesizeNeural('应付账款余额为1234.56元。', 'male', 'one.wav');
  await speech.synthesizeNeural('本期为 123 万元，利率为百分之3.5。', 'female', 'two.wav');
  assert.deepEqual(calls, ['应付账款余额为 1234.56 元。', '本期为 123 万元，利率为百分之3.5。']);
});
