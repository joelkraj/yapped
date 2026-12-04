/**
 * Posting times read in a profile's own timezone, not this computer's.
 *
 * "17:00" for a profile in New York is 17:00 on the clocks there, whatever timezone this computer is in
 * and whichever side of a daylight-saving change the day falls on. Two days a year a clock time is odd:
 * in spring one hour never happens (02:30 does not exist), and a post set for it goes at the same distance
 * past the jump (03:30); in autumn one hour happens twice, and a post set for it goes the first time.
 */

const formats = new Map<string, Intl.DateTimeFormat>();

function formatter(tz: string) {
  let f = formats.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    formats.set(tz, f);
  }
  return f;
}

export interface WallClock {
  y: number;
  mo: number;
  d: number;
  h: number;
  mi: number;
}

/** How the clock reads in a timezone at an instant. */
export function wallClock(ms: number, tz: string): WallClock & { s: number } {
  const parts = Object.fromEntries(formatter(tz).formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  return { y: Number(parts.year), mo: Number(parts.month), d: Number(parts.day), h: Number(parts.hour) % 24, mi: Number(parts.minute), s: Number(parts.second) };
}

/** How far ahead of UTC the timezone's clock is at an instant, in milliseconds. */
function offsetAt(ms: number, tz: string): number {
  const c = wallClock(ms, tz);
  return Date.UTC(c.y, c.mo - 1, c.d, c.h, c.mi, c.s) - Math.floor(ms / 1000) * 1000;
}

/** The instant the timezone's clock reads the given time, with the spring gap and autumn overlap handled as above. */
export function zonedInstant(clock: WallClock, tz: string): number {
  const asUtc = Date.UTC(clock.y, clock.mo - 1, clock.d, clock.h, clock.mi);
  const offsets = new Set([offsetAt(asUtc - 86_400_000, tz), offsetAt(asUtc, tz), offsetAt(asUtc + 86_400_000, tz)]);
  const candidates = [...offsets].map((o) => asUtc - o);
  const real = candidates.filter((t) => {
    const c = wallClock(t, tz);
    return c.y === clock.y && c.mo === clock.mo && c.d === clock.d && c.h === clock.h && c.mi === clock.mi;
  });
  // Autumn: the time happens twice, take the first. Spring: it never happens, take the one past the jump.
  return real.length ? Math.min(...real) : Math.max(...candidates);
}

export const pad = (n: number) => String(n).padStart(2, '0');

/** "2026-11-01 01:30" as the timezone's clock reads at an instant, for showing beside the UTC time. */
export function localLabel(ms: number, tz: string): string {
  const c = wallClock(ms, tz);
  return `${c.y}-${pad(c.mo)}-${pad(c.d)} ${pad(c.h)}:${pad(c.mi)}`;
}

/**
 * The next posting time no other post has taken, at least ten minutes from now so the upload has time to
 * land, with the times of day read in the given timezone.
 */
export function nextSlotIn(times: string[], taken: string[], tz: string, now = Date.now()): { at: Date; local: string } | null {
  const busy = new Set(taken.map((iso) => Math.round(Date.parse(iso) / 60_000)));
  const earliest = now + 10 * 60_000;
  const clock = times
    .map((t) => t.split(':').map(Number) as [number, number])
    .filter(([h, m]) => h < 24 && m < 60)
    .sort((a, b) => a[0] * 60 + a[1] - (b[0] * 60 + b[1]));
  if (!clock.length) return null;
  const today = wallClock(now, tz);
  for (let day = 0; day < 60; day++) {
    // Calendar arithmetic on the date alone, so a day is always the next date on the timezone's calendar.
    const date = new Date(Date.UTC(today.y, today.mo - 1, today.d + day));
    for (const [h, mi] of clock) {
      const at = zonedInstant({ y: date.getUTCFullYear(), mo: date.getUTCMonth() + 1, d: date.getUTCDate(), h, mi }, tz);
      if (at >= earliest && !busy.has(Math.round(at / 60_000))) return { at: new Date(at), local: localLabel(at, tz) };
    }
  }
  return null;
}
