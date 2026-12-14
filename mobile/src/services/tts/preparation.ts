import { outlineNative } from '../../../modules/outline-native';
import type { PlaybackPlan } from '@/repositories/playback';

export type SpeechProgress = {
  documentId: string;
  currentPage: number;
  completedPages: number;
  totalPages: number;
  state: 'preparing' | 'ready' | 'interrupted' | 'failed';
  background?: boolean;
};

let nextId = 0;

// A user request owns its background time, even if the reader unmounts.
// Switching voices starts a new request before the old synthesis can finish.
export function speechPreparation(
  plan: PlaybackPlan, useBackground: boolean, controller: AbortController,
  publish: (progress: SpeechProgress) => void, interrupted: (message: string) => void,
) {
  const { firstPage, lastPage, selection } = plan;
  const totalPages = lastPage - firstPage + 1;
  const id = `${Date.now()}-${++nextId}`;
  const { signal } = controller;
  let progress: SpeechProgress = {
    documentId: selection.documentId, currentPage: firstPage, completedPages: 0, totalPages, state: 'preparing',
  };
  let subscription: { remove(): void } | undefined;
  let active = false;
  let closed = false;

  function update() {
    publish(progress);
    if (active) {
      void outlineNative.updateSpeechPreparation?.(id, progress.completedPages, progress.currentPage).catch(() => {});
    }
  }

  function close(success: boolean) {
    if (closed) return;
    closed = true;
    signal.removeEventListener('abort', abort);
    subscription?.remove();
    if (active) void outlineNative.endSpeechPreparation?.(id, success).catch(() => {});
  }

  function abort() { close(false); }

  return {
    async begin() {
      publish(progress);
      if (!useBackground || !outlineNative.beginSpeechPreparation) return;
      signal.addEventListener('abort', abort);
      try {
        subscription = outlineNative.addListener?.('onSpeechPreparationStopped', event => {
          if (event.id !== id || closed) return;
          if (event.reason === 'foreground') {
            active = false;
            progress = { ...progress, background: false };
            publish(progress);
            return;
          }
          publish({ ...progress, state: 'interrupted' });
          interrupted(event.reason === 'cancelled' ? '语音解析已取消，已保留生成的音频。' : '后台解析已暂停，已保留生成的音频。');
          controller.abort();
        });
        active = await outlineNative.beginSpeechPreparation(id, selection.title, totalPages);
      } catch {
        // A system scheduler denial must not prevent foreground synthesis.
        active = false;
      }
      if (closed || signal.aborted) {
        if (active) void outlineNative.endSpeechPreparation?.(id, false).catch(() => {});
        return;
      }
      progress = { ...progress, background: active };
      update();
    },
    enterPage(page: number) {
      if (closed || signal.aborted || page <= progress.currentPage || page > lastPage) return;
      progress = { ...progress, currentPage: page, completedPages: page - firstPage };
      update();
    },
    finish(success: boolean) {
      if (!closed && !signal.aborted) {
        progress = success
          ? { ...progress, state: 'ready', completedPages: totalPages, currentPage: lastPage }
          : { ...progress, state: 'failed' };
        update();
      }
      close(success);
    },
  };
}
