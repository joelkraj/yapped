import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { describeTidy, findOldShows, tidyShows } from '../scripts/tidy-shows.js';

/**
 * Putting aside the shows nobody finished (scripts/tidy-shows.ts): the ones tests used to leave in the
 * real projects folder, and old try-outs still listed as on. A dry run counts and moves nothing; --apply
 * moves whole folders into projects/_tidied and deletes nothing; a show that ended, is in use, is still
 * to come or cannot be read is left alone. Every projects folder here is a temporary one.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const HOUR = 3600_000;
const NOW = Date.parse('2026-12-09T20:00:00.000Z');

interface Made {
  createdAt: number;
  begunAt?: number | null;
  endedAt?: number | null;
  /** When show.json was last written; when left out, when the show was made or put on. */
  writtenAt?: number;
  day?: string;
  title?: string;
}

/** A show as the store writes it (src/show/shows.ts), with a line of log beside it. */
function makeShow(projects: string, showId: string, made: Made) {
  const dir = path.join(projects, '_shows', showId);
  fs.mkdirSync(dir, { recursive: true });
  const begunAt = made.begunAt ?? null;
  const record = {
    v: 1,
    rundown: { v: 1, showId, title: made.title ?? `Show ${showId}`, segments: [{ id: 'talk', kind: 'conversation', title: 'Talk', participation: 'active', scene: 'conversation' }] },
    state: { showId, segmentId: begunAt !== null && !made.endedAt ? 'talk' : null, segmentIndex: begunAt !== null && !made.endedAt ? 0 : -1, startedAt: begunAt ?? made.createdAt, revision: 1, participation: 'active', scene: 'conversation', directionMuted: false, cohostMuted: false },
    createdAt: made.createdAt,
    begunAt,
    endedAt: made.endedAt ?? null,
    progress: { talk: { status: begunAt !== null ? 'current' : 'pending' } },
    pending: null,
    controlled: false,
    autoAdvance: false,
    rehearsal: true,
    presets: {},
    ...(made.day ? { day: made.day } : {}),
  };
  const file = path.join(dir, 'show.json');
  fs.writeFileSync(file, JSON.stringify(record, null, 2));
  fs.writeFileSync(path.join(dir, 'log.jsonl'), `${JSON.stringify({ at: made.createdAt, type: 'created', title: record.rundown.title })}\n`);
  const written = new Date(made.writtenAt ?? Math.max(made.createdAt, begunAt ?? 0));
  fs.utimesSync(file, written, written);
}

/** Every file under a folder, as paths from it, sorted. */
function filesUnder(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const at = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(at);
      else out.push(path.relative(root, at).replace(/\\/g, '/'));
    }
  };
  walk(root);
  return out.sort();
}

/** A projects folder with one show of every kind the tidy has to tell apart. */
function standProjects(): string {
  const projects = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-tidy-'));
  // Never began, made two days ago: what a test left behind.
  makeShow(projects, '2026-12-07-aaaaaa', { createdAt: NOW - 48 * HOUR, title: 'Left by a test' });
  // Began two days ago and never ended: still listed as on.
  makeShow(projects, '2026-12-07-bbbbbb', { createdAt: NOW - 49 * HOUR, begunAt: NOW - 48 * HOUR, title: 'Still says on' });
  // Began an hour ago: it may be on right now.
  makeShow(projects, '2026-12-09-cccccc', { createdAt: NOW - 2 * HOUR, begunAt: NOW - HOUR });
  // Ended three days ago: history, not litter.
  makeShow(projects, '2026-12-06-dddddd', { createdAt: NOW - 80 * HOUR, begunAt: NOW - 79 * HOUR, endedAt: NOW - 77 * HOUR });
  // Made two hours ago and not begun yet.
  makeShow(projects, '2026-12-09-eeeeee', { createdAt: NOW - 2 * HOUR });
  // Made three days ago for a day still to come.
  makeShow(projects, '2026-12-06-ffffff', { createdAt: NOW - 72 * HOUR, day: '2099-01-01' });
  // Made two days ago and begun then, but written to an hour ago: somebody is still using it.
  makeShow(projects, '2026-12-07-999999', { createdAt: NOW - 50 * HOUR, begunAt: NOW - 49 * HOUR, writtenAt: NOW - HOUR });
  // A show folder whose file is not readable, and a folder that is not a show at all.
  fs.mkdirSync(path.join(projects, '_shows', '2026-12-01-broken'), { recursive: true });
  fs.writeFileSync(path.join(projects, '_shows', '2026-12-01-broken', 'show.json'), '{ "v": 1, "rundown": ');
  fs.mkdirSync(path.join(projects, '_shows', 'Not A Show'), { recursive: true });
  fs.writeFileSync(path.join(projects, '_shows', 'Not A Show', 'notes.txt'), 'mine');
  return projects;
}

test('a dry run counts the two kinds apart and moves nothing', () => {
  const projects = standProjects();
  const before = filesUnder(projects);
  const report = tidyShows(projects, { now: NOW });
  assert.equal(report.applied, false);
  assert.deepEqual(
    report.neverBegan.map((s) => s.showId),
    ['2026-12-07-aaaaaa'],
  );
  assert.deepEqual(
    report.neverEnded.map((s) => s.showId),
    ['2026-12-07-bbbbbb'],
  );
  assert.deepEqual(report.unreadable, ['2026-12-01-broken']);
  assert.deepEqual(report.moved, []);
  assert.deepEqual(filesUnder(projects), before);
  assert.ok(!fs.existsSync(path.join(projects, '_tidied')), 'a dry run made the folder things are moved to');

  const words = describeTidy(report);
  assert.ok(words.includes('1 never began, 1 began and never ended, nothing moved (dry run)'), words.join('\n'));
  assert.ok(words.some((line) => line.includes('2026-12-07-aaaaaa') && line.includes('"Left by a test"')));
  assert.ok(words.some((line) => line.includes('2026-12-07-bbbbbb') && line.includes('"Still says on"')));
  assert.ok(words.some((line) => /could not be read: 2026-12-01-broken/.test(line)));
  assert.match(words.at(-1)!, /run it again with --apply\. Nothing is deleted\.$/);
});

test('a show begun two days ago and never ended is in the second group; one begun an hour ago is in neither', () => {
  const projects = standProjects();
  const found = findOldShows(projects, NOW);
  const second = found.neverEnded.map((s) => s.showId);
  assert.ok(second.includes('2026-12-07-bbbbbb'));
  const all = [...found.neverBegan, ...found.neverEnded].map((s) => s.showId);
  assert.ok(!all.includes('2026-12-09-cccccc'), 'a show begun an hour ago was counted');
  // Nor one that ended, one made today, one planned for a later day, or one written to an hour ago.
  for (const kept of ['2026-12-06-dddddd', '2026-12-09-eeeeee', '2026-12-06-ffffff', '2026-12-07-999999']) assert.ok(!all.includes(kept), `${kept} was counted`);
  // A day later, the show begun an hour ago and the one made today have been left long enough to count.
  const later = findOldShows(projects, NOW + 26 * HOUR);
  assert.ok(later.neverEnded.some((s) => s.showId === '2026-12-09-cccccc'));
  assert.ok(later.neverBegan.some((s) => s.showId === '2026-12-09-eeeeee'));
});

test('--apply moves the old unfinished shows whole into _tidied and deletes nothing', () => {
  const projects = standProjects();
  const before = filesUnder(projects);
  const log = fs.readFileSync(path.join(projects, '_shows', '2026-12-07-bbbbbb', 'log.jsonl'), 'utf8');
  const report = tidyShows(projects, { apply: true, now: NOW });
  assert.deepEqual(report.moved, ['2026-12-07-aaaaaa', '2026-12-07-bbbbbb']);
  assert.deepEqual(report.failed, []);
  assert.match(path.basename(report.tidiedDir), /^shows-\d{4}-\d\d-\d\d$/);
  assert.equal(path.dirname(report.tidiedDir), path.join(projects, '_tidied'));
  // Every file is still somewhere under the projects folder: the two shows' files are under _tidied now.
  const moved = (file: string) => file.replace(/^_shows\/(2026-12-07-(aaaaaa|bbbbbb))\//, `_tidied/${path.basename(report.tidiedDir)}/$1/`);
  assert.deepEqual(filesUnder(projects), before.map(moved).sort());
  assert.equal(fs.readFileSync(path.join(report.tidiedDir, '2026-12-07-bbbbbb', 'log.jsonl'), 'utf8'), log);
  // What was left alone is where it was.
  assert.deepEqual(fs.readdirSync(path.join(projects, '_shows')).sort(), ['2026-12-01-broken', '2026-12-06-dddddd', '2026-12-06-ffffff', '2026-12-07-999999', '2026-12-09-cccccc', '2026-12-09-eeeeee', 'Not A Show']);
  const words = describeTidy(report);
  assert.ok(words.includes(`1 never began, 1 began and never ended, 2 moved to ${report.tidiedDir}`), words.join('\n'));
  assert.ok(words.some((line) => line.startsWith('Nothing was deleted.')));

  // Asked again, there is nothing left to move.
  const again = tidyShows(projects, { apply: true, now: NOW });
  assert.deepEqual([again.neverBegan, again.neverEnded, again.moved], [[], [], []]);
  assert.ok(describeTidy(again).includes('0 never began, 0 began and never ended, nothing moved'));
});

test('a show that cannot be moved stays where it is and is named with the reason', () => {
  const projects = standProjects();
  // Something of the same name is already in today's tidied folder: it is not written over.
  const first = tidyShows(projects, { now: NOW });
  const taken = path.join(first.tidiedDir, '2026-12-07-aaaaaa');
  fs.mkdirSync(taken, { recursive: true });
  fs.writeFileSync(path.join(taken, 'show.json'), 'an earlier one');
  const report = tidyShows(projects, { apply: true, now: NOW });
  assert.deepEqual(report.moved, ['2026-12-07-bbbbbb']);
  assert.deepEqual(
    report.failed.map((f) => f.showId),
    ['2026-12-07-aaaaaa'],
  );
  assert.ok(fs.existsSync(path.join(projects, '_shows', '2026-12-07-aaaaaa', 'show.json')));
  assert.equal(fs.readFileSync(path.join(taken, 'show.json'), 'utf8'), 'an earlier one');
  assert.ok(describeTidy(report).some((line) => /^Not moved: 2026-12-07-aaaaaa \(there is already a folder of that name/.test(line)));
});

test('a projects folder with no shows at all is nothing to tidy', () => {
  const projects = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-tidy-empty-'));
  const report = tidyShows(projects, { apply: true, now: NOW });
  assert.deepEqual(describeTidy(report), ['0 never began, 0 began and never ended, nothing moved']);
  assert.deepEqual(fs.readdirSync(projects), []);
  assert.deepEqual(describeTidy(tidyShows(projects, { now: NOW })), ['0 never began, 0 began and never ended, nothing moved (dry run)']);
});

/** Run the script itself against a projects folder; resolves with what it printed and how it ended. */
function runScript(projects: string, args: string[]): Promise<{ code: number | null; text: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', path.join(here, '..', 'scripts', 'tidy-shows.ts'), ...args], { cwd: path.join(here, '..'), env: { ...process.env, YAPPED_PROJECTS: projects } });
    let text = '';
    child.stdout.on('data', (data) => (text += data));
    child.stderr.on('data', (data) => (text += data));
    child.once('error', reject);
    child.once('close', (code) => resolve({ code, text }));
  });
}

test('the script prints the counts, moves nothing without --apply, and ends with 0', async () => {
  // Its clock is the real one, so its shows are dated from now.
  const projects = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-tidy-script-'));
  const now = Date.now();
  makeShow(projects, '2026-01-01-aaaaaa', { createdAt: now - 48 * HOUR });
  makeShow(projects, '2026-01-01-bbbbbb', { createdAt: now - 72 * HOUR });
  makeShow(projects, '2026-01-01-cccccc', { createdAt: now - 49 * HOUR, begunAt: now - 48 * HOUR });
  makeShow(projects, '2026-01-02-dddddd', { createdAt: now - 2 * HOUR, begunAt: now - HOUR });
  const before = filesUnder(projects);

  const dry = await runScript(projects, []);
  assert.equal(dry.code, 0, dry.text);
  assert.ok(dry.text.split(/\r?\n/).includes('2 never began, 1 began and never ended, nothing moved (dry run)'), dry.text);
  assert.ok(dry.text.includes(`Looking in ${path.join(projects, '_shows')}`), dry.text);
  assert.deepEqual(filesUnder(projects), before);

  // Anything it does not know is refused before it looks at a single show.
  const wrong = await runScript(projects, ['--delete']);
  assert.equal(wrong.code, 1);
  assert.match(wrong.text, /tidy-shows takes only --apply/);
  assert.deepEqual(filesUnder(projects), before);

  const applied = await runScript(projects, ['--apply']);
  assert.equal(applied.code, 0, applied.text);
  assert.match(applied.text, /2 never began, 1 began and never ended, 3 moved to /);
  assert.deepEqual(fs.readdirSync(path.join(projects, '_shows')), ['2026-01-02-dddddd']);
  assert.equal(filesUnder(projects).length, before.length);
});
