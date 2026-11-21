/** Keep PCM contiguous once a reply starts. Re-applying the startup cushion to every chunk
 * inserts audible gaps even when that chunk arrived before the previous one finished. */
export function voiceChunkStart(now: number, queuedUntil: number, first: boolean) {
  if (first) return { start: Math.max(queuedUntil, now + 0.1), gapMs: 0 };
  if (queuedUntil >= now) return { start: queuedUntil, gapMs: 0 };
  const start = now + 0.02; // a genuine underrun: leave one small scheduling cushion
  return { start, gapMs: Math.round((start - queuedUntil) * 1000) };
}
