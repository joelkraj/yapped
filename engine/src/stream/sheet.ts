import { publicItem } from '../show/items.js';
import type { ShowRecord } from '../show/shows.js';
import type { Forecast } from './forecast.js';
import type { PlanItem, StreamPlan } from './plan.js';

/**
 * The plan on paper, and the stream's chapters afterwards.
 *
 * `runSheet` is plain text Joel can print or keep on a second screen: the parts with their time marks,
 * each item with where it is from, what the feed says, why it is in, his angle and Gremlin's position,
 * the backups, the reaction rules and what the live voice will cost. It is his own sheet, so it carries
 * the private notes; it never goes on the program.
 *
 * `chapters` turns a played show's log into chapter lines for the video's description ("0:00 Opening chat
 * and catch-up"), from when each part and each item went on. Item names are the public ones only.
 */

/** Seconds as a time mark: 4:05 under an hour, 1:04:05 from an hour. */
export function mark(totalSec: number): string {
  const sec = Math.max(0, Math.floor(totalSec));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

/** A moment on this computer's clock: 2026-12-09 19:11. */
function stamp(iso: string, timeZone?: string): string {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return iso;
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(at));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`;
}

function itemLines(item: PlanItem, n: number): string[] {
  const head = `${n}. ${item.title} (${item.source}${item.via ? `, ${item.via}` : ''})${item.pinned ? ' [pinned]' : ''}${item.fresh ? ' [new since this morning]' : ''}`;
  const lines = [head];
  const add = (label: string, text: string | undefined) => {
    if (text) lines.push(`     ${label}: ${text}`);
  };
  if (item.stale) add('Aged out', item.stale);
  add('Link', item.url);
  add('Post', item.text);
  add('Length', item.durationSec ? mark(item.durationSec) : item.kind === 'video' ? 'not known' : undefined);
  add('Summary', item.summary ?? (item.kind === 'video' || item.kind === 'headline' ? 'the feed gives none' : undefined));
  add('Why', item.why);
  add('Your angle', item.angle);
  add("Gremlin's position", item.cohost);
  for (const beat of item.beats ?? []) add(beat.atSec !== undefined ? `Beat at ${mark(beat.atSec)}` : 'Beat', beat.note);
  add('Your note', item.note);
  return lines;
}

/** The whole plan as plain text. `forecastNow` is the forecast as it stands; the plan's own is used otherwise. */
export function runSheet(plan: StreamPlan, forecastNow?: Forecast): string {
  const out: string[] = [];
  out.push(`${plan.title}: ${plan.minutes} minutes, planned ${stamp(plan.madeAt)}${plan.refreshedAt ? `, refreshed ${stamp(plan.refreshedAt)}` : ''} (${plan.madeBy === 'rules' ? 'by plain rules' : 'by plain rules, sharpened by a model'}).`);
  out.push('');
  let at = 0;
  for (const segment of plan.segments) {
    out.push(`${mark(at * 60)}  ${segment.title.toUpperCase()} (${segment.minutes} min)`);
    at += segment.minutes;
    if (segment.problem) out.push(`   ! ${segment.problem}`);
    if (segment.plan.notes) out.push(`   Notes: ${segment.plan.notes}`);
    const main = segment.plan.items.filter((item) => !item.backup);
    const backups = segment.plan.items.filter((item) => item.backup);
    main.forEach((item, i) => out.push(...itemLines(item, i + 1).map((line) => `   ${line}`)));
    if (backups.length) {
      out.push('   Backups:');
      backups.forEach((item, i) => out.push(...itemLines(item, i + 1).map((line) => `     ${line}`)));
    }
    out.push('');
  }
  out.push('REACTION RULES');
  for (const rule of plan.rules) out.push(`- ${rule}`);
  out.push('');
  out.push('LIVE VOICE');
  for (const line of (forecastNow ?? plan.forecast).lines) out.push(`- ${line}`);
  if (plan.problems.length) {
    out.push('');
    out.push('PROBLEMS');
    for (const line of plan.problems) out.push(`- ${line}`);
  }
  if (plan.leftOut.length) {
    out.push('');
    out.push(`LEFT OUT (${plan.leftOut.length}; restore any of them on Today)`);
    for (const one of plan.leftOut.slice(0, 30)) out.push(`- ${one.candidate.title} (${one.candidate.source}): ${one.why.label}`);
    if (plan.leftOut.length > 30) out.push(`- and ${plan.leftOut.length - 30} more`);
  }
  return `${out.join('\n')}\n`;
}

/** YouTube shows chapters at least this far apart. */
const CHAPTER_GAP_SEC = 10;

export const CHAPTER_NOTE = 'Times count from when the show began. Give offsetSec, the seconds between pressing Start Streaming and Begin, to line them up with the stream.';

/**
 * Chapter lines from a show's log: one for each part as it went on and each item as it went on, timed
 * from the show's beginning plus `offsetSec`. The first line is always 0:00, as YouTube wants; a line
 * less than ten seconds after the one before is left out, since YouTube would not show it.
 */
export function chapters(record: ShowRecord, history: Record<string, unknown>[], offsetSec = 0): { lines: string[]; note: string } {
  const begun = (history.find((entry) => entry.type === 'begin')?.at as number | undefined) ?? record.begunAt;
  if (typeof begun !== 'number') return { lines: [], note: 'The show has not begun, so it has no chapters yet.' };
  const titleOf = (segmentId: unknown) => record.rundown.segments.find((s) => s.id === segmentId)?.title ?? String(segmentId);
  const itemTitle = (itemId: unknown) => {
    for (const s of record.rundown.segments) {
      const item = s.plan?.items.find((one) => one.id === itemId);
      if (item) return publicItem(item).title;
    }
    return null;
  };
  const marks: { sec: number; text: string }[] = [];
  for (const entry of history) {
    if (typeof entry.at !== 'number') continue;
    const sec = Math.max(0, (entry.at - begun) / 1000 + Math.max(0, offsetSec));
    if (entry.type === 'segment-start') marks.push({ sec, text: titleOf(entry.started) });
    else if (entry.type === 'item' && typeof entry.itemId === 'string') {
      const title = itemTitle(entry.itemId);
      if (title) marks.push({ sec, text: title });
    }
  }
  marks.sort((a, b) => a.sec - b.sec);
  const lines: { sec: number; text: string }[] = [];
  if (!marks.length || marks[0]!.sec >= 1) lines.push({ sec: 0, text: 'Start' });
  for (const one of marks) {
    const last = lines.at(-1);
    if (!last || one.sec - last.sec >= CHAPTER_GAP_SEC) lines.push(one);
  }
  return { lines: lines.map((one) => `${mark(one.sec)} ${one.text}`), note: CHAPTER_NOTE };
}
