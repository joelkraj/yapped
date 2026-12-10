import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

/**
 * This week's topics for the games, for free (production/research.ts weekTopics): the looked-up topics
 * while they are fresh, else the ones gathered from public feeds for the day (stream/candidates.ts
 * freeTrends), else the looked-up ones while under a week old. A batch made with none injected rides
 * them, and its sources say where they came from. Temporary projects folders; fetch fails the test.
 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-week-topics-'));
const projects = path.join(root, 'main');
fs.mkdirSync(projects, { recursive: true });
process.env.YAPPED_PROJECTS = projects;
delete process.env.YAPPED_SHOWRUNNER_MODEL;
let fetched = 0;
globalThis.fetch = (async () => {
  fetched += 1;
  throw new Error('no network in a test');
}) as typeof fetch;

const { weekTopics, gatherResearch, FREE_TOPICS } = await import('../src/production/research.js');
const { makeBatch, dayOf, weighDecks } = await import('../src/production/showrunner.js');

const NOW = Date.parse('2026-12-09T15:00:00Z');
const DAY = dayOf(NOW);
const KEPT = { topic: 'The Oscars shortlist', what: 'The shortlist came out this week.', argued: 'Who was snubbed.', things: ['Wicked', 'Dune', 'Anora', 'Conclave', 'The Brutalist'] };
const FREE = { topic: 'GTA 6 trailer three', what: 'Rockstar put out the third GTA 6 trailer.', things: ['Grand Theft Auto VI', 'Grand Theft Auto V', 'Jason', 'Lucia', 'Vice City', 'Leonida'] };

/** A projects folder with looked-up topics of a given age, and (or not) a free topics file for the day. */
function folder(name: string, opts: { keptDaysOld?: number; free?: boolean; freeHoursOld?: number }) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  if (opts.keptDaysOld !== undefined) {
    fs.mkdirSync(path.join(dir, '_plan'), { recursive: true });
    fs.writeFileSync(path.join(dir, '_plan', 'trends.json'), JSON.stringify({ at: new Date(NOW - opts.keptDaysOld * 86_400_000).toISOString(), trends: [KEPT] }));
  }
  if (opts.free) {
    fs.mkdirSync(path.join(dir, '_stream', 'topics'), { recursive: true });
    const at = new Date(NOW - (opts.freeHoursOld ?? 2) * 3_600_000).toISOString();
    fs.writeFileSync(path.join(dir, '_stream', 'topics', `${DAY}.json`), JSON.stringify({ v: 1, day: DAY, at, sources: [{ name: 'trends', state: 'used', detail: '1 trending search', at }], groups: [{ ...FREE, ids: [] }], candidates: [] }));
  }
  return dir;
}

test('fresh looked-up topics win over the free ones', async () => {
  const got = await weekTopics(NOW, { projects: folder('fresh', { keptDaysOld: 1, free: true }), day: DAY });
  assert.deepEqual(got?.trends.map((t) => t.topic), [KEPT.topic]);
  assert.equal(got?.from, undefined);
});

test('stale looked-up topics lose to the free ones of the day', async () => {
  const got = await weekTopics(NOW, { projects: folder('stale', { keptDaysOld: 3, free: true }), day: DAY });
  assert.deepEqual(got?.trends.map((t) => t.topic), [FREE.topic]);
  assert.equal(got?.from, 'free feeds');
  assert.equal(got?.trends[0]!.argued, '', 'no feed says what people are split on');
});

test('with no free topics, looked-up ones under a week old are still used; past a week, nothing', async () => {
  assert.deepEqual((await weekTopics(NOW, { projects: folder('week', { keptDaysOld: 3 }), day: DAY }))?.trends.map((t) => t.topic), [KEPT.topic]);
  const old = await weekTopics(NOW, { projects: folder('old', { keptDaysOld: 20 }), day: DAY });
  assert.deepEqual(old?.trends, []);
  assert.ok(old?.at, 'when they were looked up is kept, so the research can say they are stale');
});

test('none of either gives no topics', async () => {
  assert.deepEqual((await weekTopics(NOW, { projects: folder('none', {}), day: DAY }))?.trends ?? [], []);
  // Free topics gathered more than a day and a half ago are not this week's either.
  assert.deepEqual((await weekTopics(NOW, { projects: folder('old-free', { free: true, freeHoursOld: 40 }), day: DAY }))?.trends ?? [], []);
});

test('the research names the free feeds as its source, and tells how to gather them when they are missing', async () => {
  const dir = folder('research', { keptDaysOld: 20, free: true });
  const research = await gatherResearch({ now: NOW, projects: dir, trends: (now) => weekTopics(now, { projects: dir, day: DAY }), pair: false });
  const line = research.sources.find((s) => s.name === "This week's topics")!;
  assert.equal(line.state, 'used');
  assert.match(line.detail, /^1 topics from free feeds, gathered 2026-12-09 \(projects\/_stream\/topics\)\.$/);
  assert.equal(research.trendsSource, FREE_TOPICS);
  const empty = folder('research-empty', {});
  const none = await gatherResearch({ now: NOW, projects: empty, trends: (now) => weekTopics(now, { projects: empty, day: DAY }), pair: false });
  assert.match(none.sources.find((s) => s.name === "This week's topics")!.detail, /Press Prepare today to gather them from the free feeds/);
  const stale = folder('research-stale', { keptDaysOld: 20 });
  const old = await gatherResearch({ now: NOW, projects: stale, trends: (now) => weekTopics(now, { projects: stale, day: DAY }), pair: false });
  assert.equal(old.sources.find((s) => s.name === "This week's topics")!.state, 'stale');
  assert.match(old.sources.find((s) => s.name === "This week's topics")!.detail, /Press Prepare today/);
});

test('a batch with looked-up topics 20 days old and free ones from today rides the free ones: its sources say "free feeds" and a deck on the topic says it rides it', async () => {
  // (The engine's own projects folder: makeBatch keeps its batch and briefs there.)
  fs.mkdirSync(path.join(projects, '_plan'), { recursive: true });
  fs.writeFileSync(path.join(projects, '_plan', 'trends.json'), JSON.stringify({ at: new Date(NOW - 20 * 86_400_000).toISOString(), trends: [KEPT] }));
  fs.mkdirSync(path.join(projects, '_stream', 'topics'), { recursive: true });
  const at = new Date(NOW - 2 * 3_600_000).toISOString();
  fs.writeFileSync(path.join(projects, '_stream', 'topics', `${DAY}.json`), JSON.stringify({ v: 1, day: DAY, at, sources: [], groups: [{ ...FREE, ids: [] }], candidates: [] }));
  const batch = await makeBatch({ now: NOW, drafts: 0 });
  const topics = batch.sources.find((s) => s.name === "This week's topics")!;
  assert.equal(topics.state, 'used');
  assert.match(topics.detail, /from free feeds/);
  const research = await gatherResearch({ now: NOW, trends: (now) => weekTopics(now, { day: DAY }), pair: false });
  const riding = weighDecks(research, NOW).filter((pick) => pick.reasons.some((r) => r === `rides "${FREE.topic}"`));
  assert.ok(riding.length >= 1, 'a repo deck about GTA rides the free topic');
  const chosen = batch.challenges.filter((c) => riding.some((pick) => pick.deck.id === c.deckId));
  assert.ok(chosen.length >= 1 && chosen.length <= 2, 'one or two of the day ride the topic');
  for (const c of chosen) {
    assert.match(c.why[0]!.text, /^Topic is current: rides "GTA 6 trailer three"/);
    assert.equal(c.why[0]!.source, FREE_TOPICS);
  }
  assert.ok(batch.sources.some((s) => s.name === 'The mix' && /on this week's topics \(projects\/_stream\/topics \(free feeds\)\)/.test(s.detail)), JSON.stringify(batch.sources));
  assert.equal(fetched, 0, 'nothing was looked up');
});
