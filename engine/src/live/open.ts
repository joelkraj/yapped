/**
 * How many live sessions are open right now. It lives here, apart from the session code, so the work
 * that should wait for a session to end (cutting the last one's Shorts uses the same graphics card as
 * the producer's ears) can ask without depending on the session code itself.
 */
export const liveSessions = { open: 0, closedAt: 0 };

/**
 * Resolves once no live session is open and none has been for `quietMs`. (A creator who has just
 * finished one game often starts the next within the minute, and the cut of the first then landed its
 * transcription on the second one's opening.) Gives up waiting after an hour.
 */
export async function studioFree(quietMs = 0, onWait?: () => void): Promise<void> {
  const busy = () => liveSessions.open > 0 || Date.now() - liveSessions.closedAt < quietMs;
  if (busy()) onWait?.();
  for (let waited = 0; busy() && waited < 3600; waited += 5) await new Promise((resolve) => setTimeout(resolve, 5000));
}
