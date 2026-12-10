import assert from 'node:assert/strict';
import fs from 'node:fs';
import type http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';

/**
 * The stream's routes (stream/routes.ts), called directly with a stand-in request and answer: no engine
 * is started and no port is opened. The day's topics are the fixture's, written into a throwaway projects
 * folder; the shows are a store of their own in that folder; and every request to the web is refused,
 * so a route that tried to reach a feed would show it.
 */

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-stream-routes-'));
process.env.YAPPED_PROJECTS = root;
const { handleStream } = await import('../src/stream/routes.js');
const { topicsFile } = await import('../src/stream/candidates.js');
const { createShows } = await import('../src/show/shows.js');
const { UserError } = await import('../src/http-util.js');
const { planFile } = await import('../src/stream/store.js');
const { batch, challenge, DAY, fixtureDay, NOW } = await import('./fixtures/stream/day.js');
type Guard = import('../src/guard.js').Guard;
// (After the imports: a .env at the repo root is applied when they load. These tests use no key.)
delete process.env.YOUTUBE_API_KEY;

fs.mkdirSync(path.dirname(topicsFile(DAY, root)), { recursive: true });
fs.writeFileSync(topicsFile(DAY, root), JSON.stringify(fixtureDay().file));

let clock = NOW;
const shows = createShows(path.join(root, '_shows'), { now: () => clock });
const asked: string[] = [];
const opts = {
  projects: root,
  clock: () => clock,
  shows: () => shows,
  batch: async () => batch([challenge()]),
  pair: async () => null,
  fetch: (async (url: string) => {
    asked.push(String(url));
    throw new Error('no network in tests');
  }) as never,
};
const guard = { tooMany: () => false } as unknown as Guard;

async function call(method: string, target: string, body?: unknown) {
  const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), { method, url: target, headers: {} }) as unknown as http.IncomingMessage;
  const answer = { status: 0, text: '', raw: Buffer.alloc(0), headers: {} as Record<string, unknown> };
  const res = {
    setHeader: (name: string, value: unknown) => void (answer.headers[name.toLowerCase()] = value),
    writeHead: (status: number, given: Record<string, unknown> = {}) => {
      answer.status = status;
      Object.assign(answer.headers, given);
      return res;
    },
    end: (data: string | Buffer = '') => {
      answer.raw = Buffer.isBuffer(data) ? data : Buffer.from(data);
      answer.text = answer.raw.toString();
    },
  } as unknown as http.ServerResponse;
  const answered = await handleStream(req, res, new URL(target, 'http://127.0.0.1'), guard, opts).catch((err: unknown) => {
    answer.status = err instanceof UserError ? err.status : 500;
    answer.text = JSON.stringify({ error: err instanceof Error ? err.message : String(err) });
    return true;
  });
  if (!answered) return { status: 404, answered: false, headers: answer.headers, text: '', raw: answer.raw, body: {} as Record<string, any> };
  const json = String(answer.headers['content-type'] ?? 'application/json').includes('json');
  return { status: answer.status, answered: true, headers: answer.headers, text: answer.text, raw: answer.raw, body: (json && answer.text ? JSON.parse(answer.text) : {}) as Record<string, any> };
}

/** Walk a show to its end, as Joel pressing Next through every part would. */
function playThrough(showId: string) {
  shows.begin(showId);
  for (let i = 0; i < 20 && shows.get(showId).endedAt === null; i++) shows.advance(showId);
  assert.notEqual(shows.get(showId).endedAt, null);
}

test('a plan is made by rules, read back with its forecast, and not made twice by accident', async () => {
  const made = await call('POST', '/api/stream/plan', { day: DAY });
  assert.equal(made.status, 200, made.text);
  assert.equal(made.body.plan.segments.length, 10);
  assert.equal(made.body.plan.madeBy, 'rules');
  assert.equal(made.body.forecast.minutesWithVoice, 145);
  assert.ok(fs.existsSync(planFile(DAY, root)));
  const read = await call('GET', `/api/stream/plan?day=${DAY}`);
  assert.equal(read.status, 200);
  assert.equal(read.headers['cache-control'], 'no-store');
  assert.equal(read.body.plan.rev, made.body.plan.rev);
  assert.ok(Array.isArray(read.body.forecast.lines));
  const twice = await call('POST', '/api/stream/plan', { day: DAY });
  assert.equal(twice.status, 409);
  assert.match(twice.body.error, /Refresh it \(your edits are kept\)/);
  assert.equal((await call('GET', '/api/stream/plan?day=2026-02-31')).status, 400);
  assert.equal((await call('GET', '/api/stream/plan?day=2026-12-01')).body.plan, null);
  assert.deepEqual(asked, [], 'no request left this computer');
});

test("tonight's show is not a rehearsal and is for the plan's day; asked again it is the same show; once it has ended a new one is made", async () => {
  const first = await call('POST', '/api/stream/plan/show', { day: DAY, purpose: 'tonight' });
  assert.equal(first.status, 200, first.text);
  assert.equal(first.body.show.rehearsal, false);
  assert.equal(first.body.show.day, DAY);
  assert.equal(first.body.show.purpose, 'tonight');
  assert.equal(first.body.made, true);
  const id = first.body.show.rundown.showId;
  // The game part carries the day's challenge and its preset; the react part its clip and backups.
  const bit = first.body.show.rundown.segments.find((s: any) => s.id === 'bit');
  assert.equal(bit.deckId, 'rank-cartoons-1a2b');
  assert.equal(first.body.show.presets.bit, 'blind-challenge');
  assert.equal(first.body.show.rundown.segments.find((s: any) => s.id === 'react').plan.items.length, 3);

  const again = await call('POST', '/api/stream/plan/show', { day: DAY, purpose: 'tonight' });
  assert.equal(again.body.show.rundown.showId, id);
  assert.equal(again.body.made, false);

  playThrough(id);
  const after = await call('POST', '/api/stream/plan/show', { day: DAY, purpose: 'tonight' });
  assert.notEqual(after.body.show.rundown.showId, id);
  assert.equal(after.body.made, true);
});

test('a run-through is a rehearsal, and after an edit a show not yet begun is put away and made again, while one that has begun is kept', async () => {
  const run = await call('POST', '/api/stream/plan/show', { day: DAY, purpose: 'run-through' });
  assert.equal(run.body.show.rehearsal, true);
  const runId = run.body.show.rundown.showId;
  const tonight = (await call('POST', '/api/stream/plan/show', { day: DAY, purpose: 'tonight' })).body.show.rundown.showId;
  shows.begin(tonight);

  const plan = (await call('GET', `/api/stream/plan?day=${DAY}`)).body.plan;
  const news = plan.segments.find((s: any) => s.part === 'news');
  const moved = await call('POST', '/api/stream/plan/edit', { day: DAY, op: 'move', itemId: news.plan.items.at(-1).id, index: 0 });
  assert.equal(moved.status, 200, moved.text);
  assert.equal(moved.body.plan.rev, plan.rev + 1);

  const remade = await call('POST', '/api/stream/plan/show', { day: DAY, purpose: 'run-through' });
  assert.notEqual(remade.body.show.rundown.showId, runId);
  assert.match(remade.body.said, /made again/);
  assert.notEqual(shows.get(runId).endedAt, null, 'the stale one is put away');
  const segments = remade.body.show.rundown.segments;
  assert.equal(segments.find((s: any) => s.id === 'news').plan.items[0].id, news.plan.items.at(-1).id);

  const kept = await call('POST', '/api/stream/plan/show', { day: DAY, purpose: 'tonight' });
  assert.equal(kept.body.show.rundown.showId, tonight);
  assert.match(kept.body.said, /already on/);
  assert.equal((await call('POST', '/api/stream/plan/show', { day: DAY, purpose: 'later' })).status, 400);
});

test('the run sheet, the forecast and the chapters of a played show', async () => {
  const sheet = await call('GET', `/api/stream/plan/sheet?day=${DAY}`);
  assert.equal(sheet.status, 200);
  assert.match(String(sheet.headers['content-type']), /^text\/plain/);
  assert.match(sheet.text, /0:00 {2}OPENING CHAT AND CATCH-UP \(10 min\)/);
  assert.match(sheet.text, /LIVE VOICE/);
  const forecast = await call('GET', `/api/stream/forecast?day=${DAY}&voice=chain-sonnet`);
  assert.equal(forecast.body.forecast.rateKnown, false);

  const showId = (await call('POST', '/api/stream/plan/show', { day: DAY, purpose: 'run-through' })).body.show.rundown.showId;
  clock = NOW + 60_000;
  shows.begin(showId);
  clock += 5 * 60_000;
  shows.advance(showId);
  clock += 2 * 60_000;
  shows.item(showId, { step: 1 });
  const got = await call('GET', `/api/stream/chapters?show=${showId}&offsetSec=30`);
  assert.equal(got.status, 200, got.text);
  assert.equal(got.body.lines[0], '0:00 Start');
  assert.equal(got.body.lines[1], '0:30 Opening chat and catch-up');
  assert.equal(got.body.lines[2], '5:30 News and trends');
  assert.match(got.body.lines[3], /^7:30 /);
  assert.match(got.body.note, /offsetSec/);
  assert.equal((await call('GET', '/api/stream/chapters?show=nope')).status, 404);
});

test("Joel's inbox: a pasted post and its screenshot are kept, shown by id, added to the plan from the desk, and taken out", async () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(24, 1)]);
  const kept = await call('POST', '/api/stream/inbox', { text: 'A post worth reading out', author: 'pal', via: 'x', pictureDataUrl: `data:image/png;base64,${png.toString('base64')}` });
  assert.equal(kept.status, 200, kept.text);
  const find = kept.body.find;
  assert.equal(find.via, 'X');
  assert.ok(find.pictureId);
  const picture = await call('GET', `/api/stream/inbox/picture/${find.pictureId}`);
  assert.equal(picture.status, 200);
  assert.equal(picture.headers['content-type'], 'image/png');
  assert.ok(picture.raw.equals(png));

  const added = await call('POST', '/api/stream/plan/edit', { day: DAY, op: 'add', findId: find.id, part: 'posts' });
  assert.equal(added.status, 200, added.text);
  const item = added.body.plan.segments.find((s: any) => s.part === 'posts').plan.items.find((i: any) => i.id === find.id);
  assert.equal(item.picture.id, find.pictureId);
  assert.equal(item.touched, true);
  assert.equal((await call('GET', '/api/stream/inbox')).body.finds[0].used, DAY);

  assert.equal((await call('DELETE', `/api/stream/inbox/${find.id}`)).status, 200);
  assert.equal((await call('GET', '/api/stream/inbox')).body.finds.length, 0);
  assert.equal((await call('DELETE', `/api/stream/inbox/${find.id}`)).status, 404);
  assert.equal((await call('POST', '/api/stream/plan/edit', { day: DAY, op: 'fly' })).status, 400);
});

test('refreshing the topics reads only through the fetch it is given and writes the file whatever answers, and refreshing the plan keeps it', async () => {
  const before = asked.length;
  const got = await call('POST', '/api/stream/topics/refresh', { day: '2026-12-10' });
  assert.equal(got.status, 200, got.text);
  assert.ok(asked.length > before, 'the feeds were asked through the stand-in');
  assert.ok(got.body.file.sources.some((s: any) => s.state === 'unavailable'));
  assert.equal((await call('GET', '/api/stream/topics?day=2026-12-10')).body.file.day, '2026-12-10');
  const plan = (await call('GET', `/api/stream/plan?day=${DAY}`)).body.plan;
  const refreshed = await call('POST', '/api/stream/plan/refresh', { day: DAY });
  assert.equal(refreshed.status, 200, refreshed.text);
  assert.deepEqual(
    refreshed.body.plan.segments.map((s: any) => s.plan.items.map((i: any) => i.id)),
    plan.segments.map((s: any) => s.plan.items.map((i: any) => i.id)),
  );
  // A path that is not the stream's is not answered here, and the model's own routes are left to their handler.
  assert.equal((await call('GET', '/api/show/shows')).answered, false);
  assert.equal((await call('POST', '/api/stream/plan/sharpen', { day: DAY })).answered, false);
});
