import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import type { Deck } from '@yapped/shared';

/**
 * New decks with the producer's model on (production/drafts.ts): each topic is looked up on the web once
 * before its deck is written, only while the models budget allows, and the deck carries what was found; a
 * spent budget makes no search and the deck is still written. A kind with no unplayed deck is drafted
 * first. The look-up and the model are fakes, the budget is a temporary ledger, and fetch fails the test.
 */
const projects = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-drafts-lookup-'));
process.env.YAPPED_PROJECTS = projects;
for (const key of Object.keys(process.env)) if (key.startsWith('YAPPED_BUDGET_')) delete process.env[key];
globalThis.fetch = (async () => {
  throw new Error('no network in a test');
}) as typeof fetch;

const drafts = await import('../src/production/drafts.js');
const budget = await import('../src/budget/budget.js');
const { emptyResearch } = await import('../src/production/research.js');
const { decksDir } = await import('../src/game/decks.js');

const NOW = Date.parse('2026-12-09T15:00:00Z');
const repoDecks = fs.readdirSync(decksDir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(decksDir, f), 'utf8')) as Deck);
const TOPIC = { topic: 'Rings of Power Season 3', what: 'The third season started on 19 November 2026.', argued: 'Whether Sauron steals the show.', things: ['Sauron', 'Galadriel', 'Elrond', 'Gil-galad', 'Arondir', 'Celeborn', 'Gandalf', 'Isildur'] };
const NAMES = ['Sauron', 'Galadriel', 'Elrond', 'Gil-galad', 'Arondir', 'Celeborn', 'Gandalf', 'Isildur', 'Durin', 'Pharazon', 'Elendil', 'Theo', 'Bronwyn', 'Adar'];

/** A model that writes a deck in the shape asked for, and says what it was told. */
function fakeWriter() {
  const asked: string[] = [];
  const items = (n: number) => NAMES.slice(0, n).map((name) => ({ name, blurb: `${name} from the show.` }));
  return {
    asked,
    writer: {
      name: 'model fake',
      write: async (_system: string, user: string) => {
        asked.push(user);
        if (/GAME: Who Am I/.test(user)) return JSON.stringify({ noun: 'Middle-earth character', openers: ['Am I evil?', 'Am I an elf?'], items: items(14) });
        if (/GAME: a blind ranking/.test(user)) return JSON.stringify({ topic: 'Rings of Power characters, best to worst', items: items(10) });
        if (/GAME: a mystery draft/.test(user)) return JSON.stringify({ goal: 'roommates for a year', items: items(10) });
        if (/GAME:/.test(user)) return JSON.stringify({ goal: 'the team that wins a war', items: items(10) });
        return 'not a deck';
      },
    },
  };
}

/** A look-up that answers with two facts, and counts its calls. */
function fakeLookUp() {
  const calls: { theme: string; game: string; notes: string }[] = [];
  return {
    calls,
    lookUp: async (theme: string, game: string, notes: string) => {
      calls.push({ theme, game, notes });
      return { news: 'The third season started on 19 November 2026.', things: [{ name: 'Sauron', facts: ['Wears a new face this season'] }, { name: 'Galadriel', facts: ['Lost her sword in season two'] }] };
    },
  };
}

function freshFolders(t: TestContext, env: Record<string, string> = {}) {
  const ledger = fs.mkdtempSync(path.join(projects, 'ledger-'));
  budget.setBudgetRoot(ledger);
  // (Each test drafts into an empty drafts folder, so the topic is never already drafted.)
  for (const where of ['', '_accepted', '_discarded']) fs.rmSync(path.join(drafts.draftsDir(), where), { recursive: true, force: true });
  for (const [k, v] of Object.entries(env)) process.env[k] = v;
  t.after(() => {
    budget.setBudgetRoot(null);
    for (const k of Object.keys(env)) delete process.env[k];
  });
}

const research = () => ({ ...emptyResearch(NOW), trends: [TOPIC], trendsAt: new Date(NOW - 3_600_000).toISOString(), decks: repoDecks });

test('with the model on, the topic is looked up once before its deck is written, and the deck is built from what was found', async (t) => {
  freshFolders(t);
  const { writer, asked } = fakeWriter();
  const { lookUp, calls } = fakeLookUp();
  const made = await drafts.draftNewDecks(research(), { now: NOW, writer, lookUp, max: 1 });
  assert.equal(made.length, 1);
  assert.equal(made[0]!.state, 'draft');
  assert.equal(calls.length, 1, 'one look-up for the one deck');
  assert.equal(calls[0]!.theme, 'Rings of Power Season 3');
  assert.match(calls[0]!.notes, /Names in it, as people say them: Sauron, Galadriel/);
  assert.match(asked[0]!, /LOOKED UP ON THE WEB TODAY/);
  assert.match(asked[0]!, /- Sauron: Wears a new face this season/);
  const sauron = made[0]!.deck!.items.find((item) => item.name === 'Sauron')!;
  assert.deepEqual(sauron.facts, ['Wears a new face this season']);
});

test('with the models budget spent, the look-up is never called and the deck is still written, from the topic alone', async (t) => {
  freshFolders(t, { YAPPED_BUDGET_MODELS_DAY: '0' });
  assert.ok(budget.budgetBlock('models'), 'the budget is spent');
  const { writer, asked } = fakeWriter();
  const { lookUp, calls } = fakeLookUp();
  const made = await drafts.draftNewDecks(research(), { now: NOW, writer, lookUp, max: 1 });
  assert.equal(calls.length, 0, 'no search past a spent budget');
  assert.equal(made.length, 1);
  assert.equal(made[0]!.state, 'draft');
  assert.ok(made[0]!.deck);
  assert.doesNotMatch(asked[0]!, /LOOKED UP ON THE WEB TODAY/);
});

test('without the model nothing is looked up and the topic waits for the model, as before', async (t) => {
  freshFolders(t);
  const { lookUp, calls } = fakeLookUp();
  const made = await drafts.draftNewDecks(research(), { now: NOW, writer: null, lookUp, max: 1 });
  assert.equal(calls.length, 0);
  assert.equal(made[0]!.state, 'needs-model');
});

test('a look-up that fails or finds nothing leaves the deck to be written from the topic alone', async (t) => {
  freshFolders(t);
  const { writer, asked } = fakeWriter();
  const made = await drafts.draftNewDecks(research(), { now: NOW, writer, max: 1, lookUp: async () => Promise.reject(new Error('the search refused')) });
  assert.equal(made[0]!.state, 'draft');
  assert.doesNotMatch(asked[0]!, /LOOKED UP ON THE WEB TODAY/);
});

test('a kind with no unplayed deck is drafted first: a spent mystery draft is restocked before anything else', async (t) => {
  freshFolders(t);
  // Every mystery draft on file has been played (so each is spent); the other kinds still have unplayed decks.
  const mysteries = repoDecks.filter((d) => d.format === 'blind-auction' && 'secret' in d && d.secret);
  assert.ok(mysteries.length >= 1);
  const past = mysteries.map((d, i) => ({ sessionId: `2026-12-0${i + 1}-19-00-00-aaaaa${i}`, deckId: d.id, format: 'blind-auction', at: `2026-12-0${i + 1}T19:00:00Z`, creator: [], cohost: [], shorts: [] }));
  assert.deepEqual([...drafts.emptyKinds({ decks: repoDecks, past })], ['mystery-draft']);
  const made = await drafts.draftNewDecks({ ...research(), past }, { now: NOW, writer: null, max: 1, taken: ['who-am-i', 'blind-ranking'] });
  assert.equal(made[0]!.format, 'mystery-draft');
  assert.match(made[0]!.why[1]!.text, /You have no unplayed mystery draft deck left, so this kind is drafted first\./);
  // With stock in every kind, the order is today's: the first kind not already in the batch.
  assert.equal(drafts.nextKind(new Set(['who-am-i']), new Set(), new Set()), 'blind-ranking');
  assert.equal(drafts.nextKind(new Set(['who-am-i']), new Set(), new Set(['mystery-draft'])), 'mystery-draft');
});
