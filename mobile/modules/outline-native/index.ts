import { requireNativeModule } from 'expo';
import type { PlaybackClip } from '../../src/domain/playback/prepared-queue';

export type Voice = { id: string; name: string; language: string; offline: boolean | null;
  gender?: 'male' | 'female' | 'unknown'; quality?: number;
};
export type TextRegion = {
  text: string;
  confidence: number | null;
  x: number;
  y: number;
  width: number;
  height: number;
};
export type PlaybackStatus = {
  state: 'idle' | 'preparing' | 'playing' | 'paused' | 'waiting' | 'buffering' | 'completed' | 'error';
  index: number;
  positionMs: number;
  durationMs: number;
  cycle?: number;
};

export type NativePlaybackSession = {
  key: string;
  rate: number;
  title: string;
  resume: boolean;
  isFinal: boolean;
  repeat: boolean;
};

export const outlineNative = requireNativeModule<{
  beginSpeechPreparation?(id: string, title: string, totalPages: number): Promise<boolean>;
  updateSpeechPreparation?(id: string, completedPages: number, currentPage: number): Promise<void>;
  endSpeechPreparation?(id: string, success: boolean): Promise<void>;
  addListener?(event: 'onSpeechPreparationStopped',
    listener: (event: { id: string; reason: 'cancelled' | 'expired' | 'foreground' }) => void): { remove(): void };
  capabilities(): Promise<{ voices: Voice[]; ocr: boolean; maxSpeechLength?: number }>;
  previewAppleVoice?(voiceId: string, text: string): Promise<void>;
  stopAppleVoicePreview?(): Promise<void>;
  synthesize(text: string, voiceId: string | null, outputUri: string): Promise<void>;
  neuralSpeechAvailable?(): Promise<boolean>;
  speechWordEnds?(text: string): number[];
  synthesizeNeural?(text: string, speaker: number, outputUri: string): Promise<void>;
  recognizeImage(uri: string): Promise<TextRegion[]>;
  preparePlayback(clips: readonly PlaybackClip[], rate: number, mediaTitle: string, resume: boolean): Promise<void>;
  beginPlaybackSession(clips: readonly PlaybackClip[], options: NativePlaybackSession): Promise<void>;
  appendPlaybackSession(key: string, clips: readonly PlaybackClip[], isFinal: boolean): Promise<void>;
  playbackCheckpoint(key: string): Promise<{ index: number; positionMs: number; cycle: number } | null>;
  seekPlayback(index: number, positionMs: number): Promise<void>;
  stepParagraph(direction: -1 | 1): Promise<void>;
  setPlaybackRate(key: string, rate: number): Promise<void>;
  play(): Promise<void>;
  pause(): Promise<void>;
  stop(): Promise<void>;
  skipPause(): Promise<void>;
  playbackStatus(): Promise<PlaybackStatus>;
  pdfInfo?(uri: string): Promise<{ pageCount: number; chapters: { title: string; page: number; level: number }[] }>;
  inspectPdfPage?(uri: string, pageIndex: number, renderUri: string): Promise<{ blocks: TextRegion[]; needsOcr?: boolean }>;
}>('OutlineNative');
