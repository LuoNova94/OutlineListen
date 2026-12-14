function waveView(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.byteLength < 12 || view.getUint32(0) !== 0x52494646 || view.getUint32(8) !== 0x57415645) {
    return undefined;
  }
  return view;
}

function waveData(view: DataView) {
  let formatOffset = 0;
  let byteRate = 0;
  let dataOffset = 0;
  let dataSize = 0;
  for (let index = 12; index + 8 <= view.byteLength;) {
    const chunk = view.getUint32(index);
    const size = view.getUint32(index + 4, true);
    const offset = index + 8;
    if (size > view.byteLength - offset) break;
    if (chunk === 0x666d7420 && size >= 16) {
      formatOffset = offset;
      byteRate = view.getUint32(offset + 8, true);
    }
    if (chunk === 0x64617461) {
      dataOffset = offset;
      dataSize = size;
    }
    if (byteRate && dataSize) return { formatOffset, byteRate, dataOffset, dataSize };
    index = offset + size + (size % 2);
  }
  return undefined;
}

export function wavDurationMs(bytes: Uint8Array) {
  const view = waveView(bytes);
  if (!view) throw new Error('系统没有生成可读取的 WAV 文件');
  const audio = waveData(view);
  if (!audio) throw new Error('语音文件没有可播放的音频数据');
  return Math.max(1, Math.round(audio.dataSize * 1000 / audio.byteRate));
}

function readPcm(bytes: Uint8Array) {
  const view = waveView(bytes);
  if (!view || view.getUint32(4, true) !== bytes.byteLength - 8) return;
  const audio = waveData(view);
  if (!audio) return;
  const { formatOffset, byteRate, dataOffset, dataSize } = audio;
  const format = view.getUint16(formatOffset, true);
  const channels = view.getUint16(formatOffset + 2, true);
  const sampleRate = view.getUint32(formatOffset + 4, true);
  const frameBytes = view.getUint16(formatOffset + 12, true);
  const sampleBits = view.getUint16(formatOffset + 14, true);
  // Kokoro writes signed 16-bit PCM with the data chunk at the end of the file.
  if (format !== 1 || sampleBits !== 16 || !channels || !sampleRate || frameBytes !== channels * 2
    || byteRate !== frameBytes * sampleRate || dataSize % frameBytes !== 0 || dataOffset + dataSize !== bytes.byteLength) {
    return;
  }
  return { view, dataOffset, dataSize, sampleRate, channels, frameBytes };
}

export function joinSpeechWav(...clips: Uint8Array[]): Uint8Array {
  const first = clips[0] && readPcm(clips[0]);
  if (!first) throw new Error('无效的朗读音频格式。');
  if (clips.length === 1) return clips[0]!;
  const bodies = clips.slice(1).map(clip => {
    const pcm = readPcm(clip);
    if (!pcm || first.channels !== pcm.channels || first.sampleRate !== pcm.sampleRate) {
      throw new Error('序号和正文的音频格式不一致。');
    }
    return clip.subarray(pcm.dataOffset);
  });
  const joined = new Uint8Array(bodies.reduce((size, body) => size + body.length, clips[0]!.length));
  joined.set(clips[0]!);
  let position = clips[0]!.length;
  for (const body of bodies) {
    joined.set(body, position);
    position += body.length;
  }
  const header = new DataView(joined.buffer);
  header.setUint32(4, joined.length - 8, true);
  header.setUint32(first.dataOffset - 4, joined.length - first.dataOffset, true);
  return joined;
}

// Process the final mono clip, including the ordinal, exactly once. The same
// operation can be applied to already-rendered audio without changing its timing.
const bassAngle = 2 * Math.PI * 80 / 24000;
const bassScale = 1 / (1 + Math.sin(bassAngle) * Math.SQRT1_2);
const bassGain = (1 + Math.cos(bassAngle)) * 0.5 * bassScale;
const bassMiddle = -2 * Math.cos(bassAngle) * bassScale;
const bassFeedback = 2 * bassScale - 1;
const presenceAngle = 2 * Math.PI * 2150 / 24000;
const presenceAlpha = Math.sin(presenceAngle) / (2 * 0.78);
const presenceAmp = 10 ** (4.2 / 40);
const presenceScale = 1 / (1 + presenceAlpha / presenceAmp);
const presenceGain = (1 + presenceAlpha * presenceAmp) * presenceScale;
const presenceMiddle = -2 * Math.cos(presenceAngle) * presenceScale;
const presenceLast = (1 - presenceAlpha * presenceAmp) * presenceScale;
const presenceFeedback = 2 * presenceScale - 1;

// A second, broad bell lifts lower consonant detail. Blend it out on
// sibilants, where further gain would bring the hiss back.
const detailAngle = 2 * Math.PI * 1820 / 24000;
const detailAlpha = Math.sin(detailAngle) / (2 * 0.65);
const detailAmp = 10 ** (3.1 / 40);
const detailScale = 1 / (1 + detailAlpha / detailAmp);
const detailGain = (1 + detailAlpha * detailAmp) * detailScale;
const detailMiddle = -2 * Math.cos(detailAngle) * detailScale;
const detailLast = (1 - detailAlpha * detailAmp) * detailScale;
const detailFeedback = 2 * detailScale - 1;

export function equalizeSpeechInPlace(bytes: Uint8Array, fromEq1 = false) {
  const audio = readPcm(bytes);
  if (!audio || audio.sampleRate !== 24000 || audio.channels !== 1) return;
  const { view, dataOffset, dataSize } = audio;
  const frames = dataSize / 2;
  const samples = new Float32Array(frames);
  let low1 = 0, low2 = 0, mid1 = 0, mid2 = 0, peak = 0;
  let detail1 = 0, detail2 = 0, previous = 0, energy = 0, edge = 0;
  for (let i = 0; i < frames; i++) {
    // 80 Hz Butterworth high-pass removes the model's DC offset and rumble.
    const raw = view.getInt16(dataOffset + 2 * i, true);
    let input = raw;
    if (!fromEq1) {
      const x = bassGain * raw + low1;
      low1 = -2 * bassGain * raw - bassMiddle * x + low2;
      low2 = bassGain * raw - bassFeedback * x;
      // A bell around 2.15 kHz brings out consonants. The boost falls away
      // before the sibilant band, keeping the de-esser and 9.6 kHz notch intact.
      const y = presenceGain * x + mid1;
      mid1 = presenceMiddle * (x - y) + mid2;
      mid2 = presenceLast * x - presenceFeedback * y;
      input = y * 10 ** (-0.25 / 20);
    }
    const lifted = detailGain * input + detail1;
    detail1 = detailMiddle * (input - lifted) + detail2;
    detail2 = detailLast * input - detailFeedback * lifted;
    const delta = input - previous;
    previous = input;
    energy += windowWeight * (input * input - energy);
    edge += windowWeight * (delta * delta - edge);
    const blend = Math.max(0, Math.min(1, (1.25 - edge / (energy + 10000)) / 0.85));
    const y = input + blend * (lifted - input);
    samples[i] = y;
    peak = Math.max(peak, Math.abs(y));
  }
  // Use one gain for the entire clip. Keep headroom before rounding to PCM16.
  const scale = Math.min(10 ** (-0.22 / 20), 29204 / Math.max(1, peak));
  for (let i = 0; i < frames; i++) {
    const release = fromEq1 ? 1 : Math.min(1, (frames - 1 - i) / 48);
    view.setInt16(dataOffset + 2 * i, Math.round(samples[i]! * scale * release), true);
  }
}

export function shapeSpeechWav(bytes: Uint8Array, tailMs: number): Uint8Array {
  const pcm = readPcm(bytes);
  if (!pcm || !Number.isFinite(tailMs) || tailMs < 0) return bytes;
  const { view, dataOffset, dataSize, sampleRate, channels, frameBytes } = pcm;
  const frames = dataSize / frameBytes;
  const windowFrames = Math.max(1, Math.round(sampleRate * 0.005));
  const levels = new Float32Array(Math.ceil(frames / windowFrames));
  let strongest = 0;
  for (let index = 0; index < levels.length; index++) {
    const start = index * windowFrames;
    const end = Math.min(frames, start + windowFrames);
    let sumOfSquares = 0;
    let peak = 0;
    for (let offset = dataOffset + start * frameBytes; offset < dataOffset + end * frameBytes; offset += 2) {
      const sample = view.getInt16(offset, true);
      sumOfSquares += sample * sample;
      peak = Math.max(peak, Math.abs(sample));
    }
    // RMS detects sustained quiet sounds. The peak also protects brief consonant transients.
    const level = Math.max(Math.sqrt(sumOfSquares / ((end - start) * channels)), peak / 4);
    levels[index] = level;
    strongest = Math.max(strongest, level);
  }

  const threshold = Math.max(2, Math.min(8, strongest * 0.003));
  const firstWindow = levels.findIndex(level => level >= threshold);
  if (firstWindow === -1) return bytes;
  let lastWindow = levels.length - 1;
  while (lastWindow > firstWindow && (levels[lastWindow] ?? 0) < threshold) lastWindow--;
  // A long, low-level decay can otherwise add half a second before the
  // punctuation pause. Keep 40 ms of release and leave short, soft endings
  // untouched. Never trim internal breaths or the attack of a consonant.
  const releaseLevel = Math.min(80, strongest * 0.025);
  let lastVoice = lastWindow;
  while (lastVoice > firstWindow && levels[lastVoice]! < releaseLevel) lastVoice--;
  const longDecay = (lastWindow - lastVoice) * windowFrames >= sampleRate * 0.15;
  if (longDecay) lastWindow = lastVoice + Math.round(sampleRate * 0.04 / windowFrames);
  // Keep a quiet onset or release from the source, but never manufacture
  // a leading pause. An unpunctuated clip has no silence budget at either end.
  const first = (levels[firstWindow - 1] ?? 0) > 0 ? firstWindow - 1 : firstWindow;
  const start = first * windowFrames;
  const speechEnd = Math.min(frames, (lastWindow + 1) * windowFrames);
  const tailFrames = Math.round(sampleRate * tailMs / 1000);
  const tailGuard = longDecay ? 0 : tailFrames > 0 ? Math.min(tailFrames, Math.round(sampleRate * 0.025))
    : (levels[lastWindow + 1] ?? 0) > 0 ? windowFrames : 0;
  const end = Math.min(frames, speechEnd + tailGuard);
  const size = (Math.max(end, speechEnd + tailFrames) - start) * frameBytes;
  if (dataOffset + size - 8 > 0xffffffff) return bytes;
  const shaped = new Uint8Array(dataOffset + size);
  shaped.set(bytes.subarray(0, dataOffset));
  shaped.set(bytes.subarray(dataOffset + start * frameBytes, dataOffset + end * frameBytes), dataOffset);
  const header = new DataView(shaped.buffer);
  header.setUint32(4, shaped.byteLength - 8, true);
  header.setUint32(dataOffset - 4, size, true);
  return shaped;
}

// The bundled 24 kHz Kokoro voices share a narrow 9.6 kHz tone. Remove it
// before estimating sibilance so it cannot turn down otherwise clear vowels.
const tone = 2 * Math.PI * 9600 / 24000;
const notchAlpha = Math.sin(tone) / (2 * 28);
const notchGain = 1 / (1 + notchAlpha);
const notchMiddle = -2 * Math.cos(tone) * notchGain;
const notchFeedback = (1 - notchAlpha) * notchGain;
const crossover = Math.tan(Math.PI * 3800 / 24000);
const highGain = 1 / (1 + crossover);
const highFeedback = (1 - crossover) * highGain;
const smoothing = (ms: number) => 1 - Math.exp(-1 / (24 * ms));
const windowWeight = smoothing(4);
const attack = smoothing(3);
const release = smoothing(45);

export function finishSpeechWav(bytes: Uint8Array, tailMs: number, gainDb = 0): Uint8Array {
  const shaped = shapeSpeechWav(bytes, tailMs);
  if (shaped === bytes) return bytes;
  const audio = readPcm(shaped);
  if (!audio || audio.sampleRate !== 24000 || audio.channels !== 1) return shaped;
  const { view } = audio;
  const frames = audio.dataSize / 2 - Math.round(tailMs * 24);
  if (frames < 2) return shaped;
  // Match the selected audition's post-filter PCM trim without changing
  // the sibilance detector, normalizing each sentence, or adjusting speed.
  const gain = 10 ** (Math.min(3, gainDb) / 20);
  let peak = 0;
  const fade = Math.min(48, (frames - 1) / 2);
  let z1 = 0, z2 = 0;
  let previous = 0, high = 0, hiss = 0;
  let energy = 0, hissEnergy = 0, reduction = 0;
  for (let i = 0, offset = audio.dataOffset; i < frames; i++, offset += 2) {
    const raw = view.getInt16(offset, true);
    const sample = notchGain * raw + z1;
    z1 = notchMiddle * (raw - sample) + z2;
    z2 = notchGain * raw - notchFeedback * sample;

    // Monitor the high band with a steeper filter than the one heard.
    // The energy floor keeps weak consonants from triggering compression.
    const oldHigh = high;
    high = highGain * (sample - previous) + highFeedback * high;
    previous = sample;
    hiss = highGain * (high - oldHigh) + highFeedback * hiss;
    energy += windowWeight * (sample * sample - energy);
    hissEnergy += windowWeight * (hiss * hiss - hissEnergy);
    const ratio = hissEnergy / (energy + 200 * 200);
    const target = Math.min(1, Math.max(0, (ratio - 0.16) / 0.4));
    reduction += (target - reduction) * (target > reduction ? attack : release);
    const softened = sample - high * (0.22 + 0.25 * reduction);
    const envelope = Math.min(1, i / fade, (frames - 1 - i) / fade);
    const pcm = Math.max(-32768, Math.min(32767, Math.round(softened * envelope)));
    if (gain > 1) peak = Math.max(peak, Math.abs(pcm));
    view.setInt16(offset, pcm, true);
  }
  // Apply one fixed gain across the utterance, including quiet releases.
  // Only reduce the requested boost if the result would exceed -1 dBFS.
  if (gain === 1) return shaped;
  const end = audio.dataOffset + audio.dataSize;
  if (gain > 1) {
    for (let offset = audio.dataOffset + frames * 2; offset < end; offset += 2) {
      peak = Math.max(peak, Math.abs(view.getInt16(offset, true)));
    }
  }
  const scale = Math.min(gain, 29204 / Math.max(1, peak));
  for (let offset = audio.dataOffset; offset < end; offset += 2) {
    view.setInt16(offset, Math.round(view.getInt16(offset, true) * scale), true);
  }
  return shaped;
}
