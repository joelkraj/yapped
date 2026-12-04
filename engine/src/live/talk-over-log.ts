import type { LiveCommand } from '@yapped/shared';

type TalkOver = Extract<LiveCommand, { type: 'talk-over' }>;

const DECISIONS = new Set(['hold', 'resume', 'cut']);
const level = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 4 ? value : undefined);

/**
 * The studio's account of a talk-over decision, as the live log keeps it: the decision, the reply it was
 * about, when, and the evidence it was made on. Until 2026-12-04 these decisions were made in the browser
 * and never written down, so a reply cut off with nobody talking (2026-11-27T19-46-20, 26 to 28 s) could
 * only be put down to the music afterwards, not shown. Anything else the message carries is left out, and
 * a message that is not one is not logged at all.
 */
export function talkOverEntry(command: Partial<TalkOver> & { type: string }): Record<string, unknown> | null {
  if (command.type !== 'talk-over' || !DECISIONS.has(command.decision as string)) return null;
  if (!Number.isInteger(command.reply) || !Number.isFinite(command.atEpochMs)) return null;
  const band = level(command.band);
  const room = level(command.room);
  const whole = level(command.level);
  if (band === undefined || room === undefined || whole === undefined) return null;
  const voicing = typeof command.voicing === 'number' && command.voicing >= 0 && command.voicing <= 1 ? command.voicing : undefined;
  const echo = level(command.echo);
  const spokeMs = typeof command.spokeMs === 'number' && Number.isFinite(command.spokeMs) && command.spokeMs >= 0 ? Math.round(Math.min(command.spokeMs, 600_000)) : undefined;
  return {
    type: 'talk-over',
    reply: command.reply,
    decision: command.decision,
    atEpochMs: Math.round(command.atEpochMs!),
    band,
    room,
    level: whole,
    ...(voicing !== undefined ? { voicing } : {}),
    ...(echo !== undefined ? { echo } : {}),
    ...(spokeMs !== undefined ? { spokeMs } : {}),
    ...(command.dropped === true ? { dropped: true } : {}),
  };
}
