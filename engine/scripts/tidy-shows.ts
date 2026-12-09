/**
 * Puts aside the shows nobody finished: the ones the test suite used to leave in the real projects
 * folder, and old try-outs that are still listed as "on now".
 *
 *   pnpm --filter @yapped/engine tidy-shows            # a dry run: counts them, moves nothing
 *   pnpm --filter @yapped/engine tidy-shows --apply    # moves them to projects/_tidied/shows-<day>/
 *
 * It looks at every show in projects/_shows and picks out two kinds, counted apart:
 * - never began: made more than a day ago and never put on;
 * - began and never ended: put on more than a day ago and never ended, which is why it still says it is on.
 *
 * A show is left alone when it ended (that is history, not litter), when anything was written to it in
 * the last 24 hours, when it is planned for today or a later day, or when its file cannot be read.
 *
 * Nothing is ever deleted. --apply moves each show's whole folder (its rundown, its log, its story) into
 * projects/_tidied/shows-<today>/, where it can be looked at or dragged back. A show whose folder cannot
 * be moved stays where it is and is named with the reason.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { projectsDir } from '../src/config.js';
import { SHOW_ID, type ShowRecord } from '../src/show/shows.js';

const DAY_MS = 24 * 3600_000;
/** How many shows of each kind are named before the rest are only counted. */
const NAMED = 10;

export interface OldShow {
  showId: string;
  title: string;
  /** When it was made, and when it was first put on if it ever was (epoch ms). */
  createdAt: number;
  begunAt: number | null;
}

export interface TidyReport {
  /** The folder the shows are in, and the one they are (or would be) moved to. */
  showsDir: string;
  tidiedDir: string;
  applied: boolean;
  neverBegan: OldShow[];
  neverEnded: OldShow[];
  /** Folders that look like a show and could not be read: left alone. */
  unreadable: string[];
  /** With --apply: what was moved, and what could not be and why. */
  moved: string[];
  failed: { showId: string; why: string }[];
}

/** The day it is on this computer (YYYY-MM-DD). */
function localDay(now: number): string {
  const d = new Date(now);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

/** The shows of a projects folder that were left unfinished more than a day ago. Reads only. */
export function findOldShows(projects: string, now: number = Date.now()): Pick<TidyReport, 'neverBegan' | 'neverEnded' | 'unreadable'> {
  const showsDir = path.join(projects, '_shows');
  const neverBegan: OldShow[] = [];
  const neverEnded: OldShow[] = [];
  const unreadable: string[] = [];
  let names: string[] = [];
  try {
    names = fs.readdirSync(showsDir).sort();
  } catch {
    // No shows folder: nothing to tidy.
  }
  const today = localDay(now);
  for (const name of names) {
    if (!SHOW_ID.test(name)) continue;
    const file = path.join(showsDir, name, 'show.json');
    let record: Partial<ShowRecord> & { day?: unknown };
    let writtenAt: number;
    try {
      record = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<ShowRecord>;
      writtenAt = fs.statSync(file).mtimeMs;
      if (!record || typeof record !== 'object' || typeof record.createdAt !== 'number') throw new Error('not a show');
    } catch {
      unreadable.push(name);
      continue;
    }
    const createdAt = record.createdAt as number;
    const begunAt = typeof record.begunAt === 'number' ? record.begunAt : null;
    // Ended: history. Planned for today or later: still to come.
    if (typeof record.endedAt === 'number') continue;
    if (typeof record.day === 'string' && record.day >= today) continue;
    // Anything made, put on or written to in the last 24 hours may still be in use.
    if (now - Math.max(createdAt, begunAt ?? 0, writtenAt) <= DAY_MS) continue;
    const show: OldShow = { showId: name, title: typeof record.rundown?.title === 'string' ? record.rundown.title : '', createdAt, begunAt };
    (begunAt === null ? neverBegan : neverEnded).push(show);
  }
  return { neverBegan, neverEnded, unreadable };
}

/** Count the old unfinished shows and, with `apply`, move each one's folder aside. Never deletes. */
export function tidyShows(projects: string, opts: { apply?: boolean; now?: number } = {}): TidyReport {
  const now = opts.now ?? Date.now();
  const showsDir = path.join(projects, '_shows');
  const tidiedDir = path.join(projects, '_tidied', `shows-${localDay(now)}`);
  const report: TidyReport = { showsDir, tidiedDir, applied: opts.apply === true, ...findOldShows(projects, now), moved: [], failed: [] };
  if (!report.applied) return report;
  for (const show of [...report.neverBegan, ...report.neverEnded]) {
    const to = path.join(tidiedDir, show.showId);
    try {
      if (fs.existsSync(to)) throw new Error(`there is already a folder of that name in ${tidiedDir}`);
      fs.mkdirSync(tidiedDir, { recursive: true });
      fs.renameSync(path.join(showsDir, show.showId), to);
      report.moved.push(show.showId);
    } catch (err) {
      report.failed.push({ showId: show.showId, why: err instanceof Error ? err.message : String(err) });
    }
  }
  return report;
}

/** The report in words. */
export function describeTidy(report: TidyReport): string[] {
  const out: string[] = [];
  const named = (label: string, shows: OldShow[]) => {
    if (!shows.length) return;
    out.push(`${label}:`);
    for (const show of shows.slice(0, NAMED)) out.push(`  ${show.showId}  ${show.title ? `"${show.title}"` : '(no title)'}  made ${localDay(show.createdAt)}${show.begunAt === null ? '' : `, put on ${localDay(show.begunAt)}`}`);
    if (shows.length > NAMED) out.push(`  and ${shows.length - NAMED} more`);
  };
  named('Never began (made more than a day ago, never put on)', report.neverBegan);
  named('Began and never ended (still listed as on)', report.neverEnded);
  if (report.unreadable.length) out.push(`Left alone, because the show's file could not be read: ${report.unreadable.join(', ')}.`);
  const counts = `${report.neverBegan.length} never began, ${report.neverEnded.length} began and never ended`;
  const total = report.neverBegan.length + report.neverEnded.length;
  if (!report.applied) {
    out.push(`${counts}, nothing moved (dry run)`);
    if (total) out.push(`To move them into ${report.tidiedDir}, run it again with --apply. Nothing is deleted.`);
    return out;
  }
  out.push(`${counts}, ${report.moved.length ? `${report.moved.length} moved to ${report.tidiedDir}` : 'nothing moved'}`);
  for (const one of report.failed) out.push(`Not moved: ${one.showId} (${one.why}). It is still in ${report.showsDir}.`);
  if (report.moved.length) out.push('Nothing was deleted. To bring one back, move its folder back into the _shows folder.');
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const unknown = args.filter((a) => a !== '--apply');
  if (unknown.length) {
    console.error(`tidy-shows takes only --apply (it was given ${unknown.join(' ')}). Without it, nothing is moved.`);
    process.exit(1);
  }
  const report = tidyShows(projectsDir, { apply: args.includes('--apply') });
  console.log(`Looking in ${report.showsDir}`);
  console.log(describeTidy(report).join('\n'));
  process.exit(report.failed.length ? 1 : 0);
}
