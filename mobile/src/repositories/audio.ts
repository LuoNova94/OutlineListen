import { uuid } from 'expo';
import { Platform } from 'react-native';
import { Directory, File, Paths } from 'expo-file-system';
import { openAppDatabase, withAppTransaction } from '@/database';
import { outlineNative } from '../../modules/outline-native';
import { equalizeSpeechInPlace, finishSpeechWav, joinSpeechWav, shapeSpeechWav, wavDurationMs } from '@/services/audio/wav';
import { neuralVoiceKey, neuralVoices, synthesizeNeural } from '@/services/tts/neural';
import { appleReading, appleVoice } from '@/services/tts/apple';
import { changesSpelling, speechUnits, speechTailMs } from '@/services/tts/segments';
import { usesRevisedReading, spokenParts } from '@/services/tts/spelling';
import { getAppleVoiceChoices } from './settings';
import { drainFileDeletions } from './library';

const namespace = 'a6fe8abf-79e7-443b-b9c6-a67adcd37728';
const cacheName = 'speech-v1';
const root = new Directory(Paths.document, cacheName);
const preparing = new Map<string, { request: Promise<PreparedAudio>; signal?: AbortSignal }>();

export type VoiceGender = keyof typeof neuralVoices;
type SpeechParagraph = { id: string; text: string; revision: number; derivedText?: boolean };
type PreparedAudio = { id: string; uris: string[] };
const speechLimit = 84;

function neuralProfile(voice: VoiceGender, version: 9 | 10 | 11 | 12 | 13 = 13) {
  const { speaker, gainDb } = neuralVoices[voice];
  return `${neuralVoiceKey}-prosody-v${version}-${speechLimit}-${voice}-sid${speaker}-gain${gainDb}dB`;
}

export async function resolveSpeechVoice(voice: VoiceGender) {
  if (Platform.OS !== 'ios') {
    return { gender: voice, profile: neuralProfile(voice), previous: neuralProfile(voice, 12) };
  }
  const [{ voices }, choices] = await Promise.all([outlineNative.capabilities(), getAppleVoiceChoices()]);
  const selected = appleVoice(voices, voice, choices);
  if (!selected) {
    const name = voice === 'female' ? '女声' : '男声';
    throw new Error(`未找到普通话${name}。请在 iPhone 辅助功能中下载中文${name}，或切换音色。`);
  }
  const profile = `apple-zh-v1-${speechLimit}-${voice}-${selected.id}-q${selected.quality}`;
  return { gender: voice, voiceID: selected.id, profile };
}

type ReaderVoice = Awaited<ReturnType<typeof resolveSpeechVoice>>;

function cacheKeys(reader: ReaderVoice, paragraph: SpeechParagraph, segments: ReturnType<typeof speechUnits>) {
  const suffix = paragraph.derivedText ? `:body-${uuid.v5(paragraph.text, namespace)}` : '';
  if (reader.voiceID) {
    const synthesisKey = reader.profile + suffix;
    return { synthesisKey, baseKey: synthesisKey };
  }
  const voice = reader.gender;
  // Ordinary short sentences still have the exact v9 audio. Don't invalidate
  // an entire downloaded book when upgrading its list clips.
  const unchanged = voice === 'female' && paragraph.text.length <= speechLimit
    && !/[为為,，元]/.test(paragraph.text) && segments.every(s => !s.marker && s.boundary !== 'marker');
  // v11 resolves lexicon collisions such as 进行 + 会计. Retain other
  // downloaded clips, including source rows with PDF compatibility glyphs.
  const updatedPronunciation = segments.some(({ text }) => /进行|为(?:依据|前提|单位)|哪[些个]/u.test(text));
  const baseKey = neuralProfile(voice, updatedPronunciation ? 11 : unchanged ? 9 : 10) + suffix;
  const version = usesRevisedReading(paragraph.text) ? 13 : changesSpelling(paragraph.text, segments) ? 12 : undefined;
  const synthesisKey = (version ? neuralProfile(voice, version) + suffix : baseKey) + ':eq2';
  return { synthesisKey, baseKey };
}

export function prepareParagraph(paragraph: SpeechParagraph, reader: ReaderVoice, signal?: AbortSignal) {
  // The first row's revision alone cannot identify a sentence spanning multiple
  // rows. Keep verbatim audio reusable, including for explicit single-row reads.
  const segments = speechUnits(paragraph.text, speechLimit, text => outlineNative.speechWordEnds?.(text) ?? []);
  const { synthesisKey, baseKey } = cacheKeys(reader, paragraph, segments);
  const requestKey = JSON.stringify([paragraph.id, paragraph.revision, synthesisKey]);
  const pending = preparing.get(requestKey);
  if (pending && !pending.signal?.aborted) return pending.request;
  const request = generateParagraph(paragraph, reader, baseKey, synthesisKey, segments, signal).finally(() => {
    if (preparing.get(requestKey)?.request === request) preparing.delete(requestKey);
  });
  preparing.set(requestKey, { request, signal });
  return request;
}

async function renderAppleUnit(
  unit: ReturnType<typeof speechUnits>[number], voiceID: string, signal?: AbortSignal,
) {
  const staged = new File(Paths.cache, `${uuid.v4()}.wav`);
  try {
    await outlineNative.synthesize(appleReading(unit), voiceID, staged.uri);
    if (signal?.aborted) throw new Error('已取消语音准备。');
    // The system controls timbre and sample rate. Only adjust edge silence.
    return shapeSpeechWav(await staged.bytes(), speechTailMs(unit.boundary));
  } finally {
    if (staged.exists) staged.delete();
  }
}

async function renderNeuralUnit(
  unit: ReturnType<typeof speechUnits>[number], voice: VoiceGender, signal?: AbortSignal,
) {
  const { speaker, gainDb } = neuralVoices[voice];
  const parts = spokenParts(unit.text, speechTailMs(unit.boundary));
  if (unit.marker) parts.unshift(...spokenParts(unit.marker, speechTailMs('marker')));
  const clips: Uint8Array[] = [];
  const staged = new File(Paths.cache, `${uuid.v4()}.wav`);
  for (const part of parts) {
    if (signal?.aborted) throw new Error('已取消语音准备。');
    if (part.kind === 'letter') {
      const resource = `kokoro-zh/letters-en/${speaker}-${part.value}.wav`;
      const file = Platform.OS === 'android' ? new File('asset:///' + resource) : new File(Paths.bundle, resource);
      clips.push(finishSpeechWav(await file.bytes(), part.tailMs, -1.5));
    } else {
      try {
        await synthesizeNeural(part.value, voice, staged.uri, signal);
        clips.push(finishSpeechWav(await staged.bytes(), part.tailMs, gainDb));
      } finally {
        if (staged.exists) staged.delete();
      }
    }
  }
  return joinSpeechWav(...clips);
}

async function generateParagraph(
  paragraph: SpeechParagraph,
  reader: ReaderVoice,
  baseKey: string,
  synthesisKey: string,
  segments: ReturnType<typeof speechUnits>,
  signal?: AbortSignal,
): Promise<PreparedAudio> {
  const db = await openAppDatabase();
  const uris: string[] = [];
  // Old audio can be brightened directly only when its pronunciation matches.
  const canUpgrade = synthesisKey === baseKey + ':eq2';
  const eq1 = reader.voiceID ? synthesisKey : baseKey + ':eq1';
  root.create({ idempotent: true, intermediates: true });
  for (const [index, unit] of segments.entries()) {
    if (signal?.aborted) throw new Error('已取消语音准备。');
    const existing = await db.getFirstAsync<{ local_uri: string; byte_size: number; synthesis_key: string }>(`
      SELECT local_uri, byte_size, synthesis_key FROM audio_cache WHERE paragraph_id = ? AND text_revision = ?
      AND synthesis_key IN (?, ?, ?) AND clip_index = ? AND clip_count = ?
      ORDER BY synthesis_key = ? DESC, synthesis_key = ? DESC LIMIT 1
    `, paragraph.id, paragraph.revision, synthesisKey, eq1, baseKey, index, segments.length, synthesisKey, eq1);
    let previous: string | undefined;
    if (existing) {
      const cached = new File(Paths.document, existing.local_uri);
      if (!cached.exists || cached.size !== existing.byte_size) {
        await withAppTransaction(db, tx => tx.runAsync('DELETE FROM audio_cache WHERE local_uri = ?', existing.local_uri));
      } else if (existing.synthesis_key === synthesisKey) {
        uris.push(cached.uri);
        await withAppTransaction(db, tx => tx.runAsync('UPDATE audio_cache SET last_used_at = ? WHERE local_uri = ?', Date.now(), existing.local_uri));
        continue;
      } else {
        previous = existing.local_uri;
      }
    }

    const id = uuid.v5(JSON.stringify([paragraph.id, paragraph.revision, synthesisKey, index]), namespace);
    const generated = new File(root, `${id}-${uuid.v4()}.wav`);
    try {
      const upgrading = canUpgrade ? previous : undefined;
      const bytes = reader.voiceID ? await renderAppleUnit(unit, reader.voiceID, signal)
        : upgrading ? await new File(Paths.document, upgrading).bytes()
        : await renderNeuralUnit(unit, reader.gender, signal);
      if (signal?.aborted) throw new Error('已取消语音准备。');
      if (!reader.voiceID) equalizeSpeechInPlace(bytes, Boolean(upgrading && existing?.synthesis_key === eq1));
      const duration = wavDurationMs(bytes);
      await generated.write(bytes);
      if (signal?.aborted) throw new Error('已取消语音准备。');
      const now = Date.now();
      await withAppTransaction(db, async tx => {
        await tx.runAsync(`
          INSERT INTO audio_cache
            (id, paragraph_id, text_revision, synthesis_key, clip_index, clip_count, local_uri,
             byte_size, duration_ms, created_at, last_used_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `, id, paragraph.id, paragraph.revision, synthesisKey, index, segments.length, `${cacheName}/${generated.name}`,
        bytes.byteLength, duration, now, now);
        if (previous) await tx.runAsync('DELETE FROM audio_cache WHERE local_uri = ?', previous);
      });
      uris.push(generated.uri);
    } catch (error) {
      if (generated.exists) generated.delete();
      throw error;
    }
    // Only upgraded paths can enter this build's player. Retire the old file
    // after commit without draining other (possibly in-use) queue entries.
    if (previous) await drainFileDeletions(new Set(), previous).catch(() => { /* retry on launch */ });
  }
  return { id: paragraph.id, uris };
}

export async function audioCacheBytes() {
  const db = await openAppDatabase();
  const result = await db.getFirstAsync<{ bytes: number }>('SELECT coalesce(sum(byte_size), 0) AS bytes FROM audio_cache');
  return result?.bytes ?? 0;
}

export async function clearAudioCache(protectedUris: ReadonlySet<string>) {
  const db = await openAppDatabase();
  await withAppTransaction(db, async tx => {
    const entries = await tx.getAllAsync<{ id: string; local_uri: string }>('SELECT id, local_uri FROM audio_cache');
    for (const entry of entries) {
      const file = new File(Paths.document, entry.local_uri);
      if (!protectedUris.has(file.uri)) await tx.runAsync('DELETE FROM audio_cache WHERE id = ?', entry.id);
    }
  });
}
