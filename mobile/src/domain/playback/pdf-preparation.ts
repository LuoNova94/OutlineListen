export function pdfPreparationStep(
  queue: { hasPlayed: boolean; complete: boolean } | undefined,
  pending: boolean,
  failed: boolean,
) {
  if (queue?.hasPlayed) return undefined;
  if (failed) return 'retry';
  // The store publishes a queue only after native playback has accepted its first batch.
  if (queue && (queue.complete || pending)) return 'ready';
  return pending ? 'preparing' : 'prepare';
}
