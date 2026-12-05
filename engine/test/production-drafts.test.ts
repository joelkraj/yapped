import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { Deck, DeckDraft, PreparedChallenge } from '@yapped/shared';

/**
 * New decks from this week's topics, the import of a folder of decks, and the batch's running order and
 * notes. Everything runs on temporary folders (projects, the live decks, the pictures) and fakes for the
 * model and the name-card renderer; fetch fails the test, so nothing here can leave the machine or touch
 * games/decks.
 */
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-drafts-'));
const projects = path.join(tmp, 'projects');
const liveDecks = path.join(tmp, 'decks');
const pictures = path.join(liveDecks, 'pictures');
fs.mkdirSync(projects, { recursive: true });
fs.mkdirSync(pictures, { recursive: true });
process.env.YAPPED_PROJECTS = projects;
delete process.env.YAPPED_SHOWRUNNER_MODEL;
delete process.env.YAPPED_FALLBACK_PICTURES;
let fetched = 0;
globalThis.fetch = (async () => {
  fetched += 1;
  throw new Error('no network in a test');
}) as typeof fetch;

const { gatherResearch } = await import('../src/production/research.js');
const drafts = await import('../src/production/drafts.js');
const { importFolder, convertDeck, lostIn, secretsOf } = await import('../src/production/import-decks.js');
const { makeBatch, runningOrder, loadBatch } = await import('../src/production/showrunner.js');
const { batchRoutes } = await import('../src/production/batch-routes.js');
const { prepareChallenge, curatedOrder, readItems } = await import('../src/production/prepared.js');
const { decksDir, getDeck, check, dealCount } = await import('../src/game/decks.js');

const NOW = Date.parse('2026-12-05T15:00:00Z');
const repoDecks = fs.readdirSync(decksDir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(decksDir, f), 'utf8')) as Deck);
const repoBefore = fs.readdirSync(decksDir).sort();

// This week's topics on file: one a repo deck rides (GTA), two that no deck covers.
const TRENDS = [
  { topic: 'GTA 6 is out', what: 'Grand Theft Auto VI came out this week.', argued: 'Whether it beats GTA V.', things: ['Grand Theft Auto VI', 'Grand Theft Auto V', 'Jason', 'Lucia', 'Vice City', 'Leonida'] },
  { topic: 'Rings of Power Season 3', what: 'The third season started on 19 November 2026.', argued: 'Whether Sauron steals the show.', things: ['Sauron', 'Galadriel', 'Elrond', 'Gil-galad', 'Arondir', 'Celeborn', 'Gandalf', 'Isildur'] },
  { topic: 'Yellowjackets Final Season', what: 'The fourth and final season premiered this week.', argued: 'Who the Antler Queen really is.', things: ['Shauna', 'Misty', 'Taissa', 'Natalie', 'Lottie', 'Van', 'Travis'] },
];
fs.mkdirSync(path.join(projects, '_plan'), { recursive: true });
fs.writeFileSync(path.join(projects, '_plan', 'trends.json'), JSON.stringify({ at: new Date(NOW - 3_600_000).toISOString(), trends: TRENDS }));
const research = await gatherResearch({ now: NOW });

/** A fake model that writes a deck in the shape the deck writer asks for, by the format named in the prompt. */
function fakeDeckWriter() {
  const asked: { system: string; user: string }[] = [];
  const names = ['Sauron', 'Galadriel', 'Elrond', 'Gil-galad', 'Arondir', 'Celeborn', 'Gandalf', 'Isildur', 'Durin', 'Pharazon', 'Elendil', 'Theo', 'Bronwyn', 'Adar'];
  const items = (n: number) => names.slice(0, n).map((name) => ({ name, blurb: `${name} from the show.`, aliases: [`${name} the Great`] }));
  return {
    asked,
    writer: {
      name: 'model fake',
      write: async (system: string, user: string) => {
        asked.push({ system, user });
        if (/GAME: Who Am I/.test(user)) return JSON.stringify({ noun: 'Middle-earth character', openers: ['Am I evil?', 'Am I an elf?'], items: items(14) });
        if (/GAME: a blind ranking/.test(user)) return JSON.stringify({ topic: 'Rings of Power characters, best to worst', items: items(10) });
        if (/GAME: a mystery draft/.test(user)) return JSON.stringify({ goal: 'roommates for a year', items: items(10), new: ['Sauron'] });
        return 'not a deck';
      },
    },
  };
}

/** The name-card renderer's stand-in: a small file where the card goes. */
const render = async (_spec: unknown, out: string) => {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, 'card');
};
const onTmp = (rel: string) => fs.existsSync(path.join(pictures, ...rel.split('/')));

test('no model: each topic no deck covers becomes a "needs the model" item with an estimate, never a deck, and is not drafted twice', async () => {
  const uncovered = drafts.uncoveredTopics(research, []);
  assert.deepEqual(uncovered.map((t) => t.topic), ['Rings of Power Season 3', 'Yellowjackets Final Season'], 'the GTA topic is ridden by a repo deck');
  const made = await drafts.draftNewDecks(research, { now: NOW, writer: null });
  assert.equal(made.length, 2);
  for (const d of made) {
    assert.equal(d.state, 'needs-model');
    assert.equal(d.deck, undefined, 'no fake deck');
    assert.ok(d.estimate && d.estimate.usdLow > 0 && d.estimate.usdHigh >= d.estimate.usdLow, 'an estimate, never zero');
    assert.match(d.why.at(-1)!.text, /Needs the model to write this deck \(est\. \$\d\.\d\d–\$\d\.\d\d\)/);
    assert.ok(!drafts.canAccept(d));
  }
  assert.notEqual(made[0]!.format, made[1]!.format, 'different formats');
  assert.ok(made.every((d) => drafts.DRAFT_KINDS.includes(d.format as never)), 'only formats that already work');
  // With every kind already in the batch, the drafts still differ from each other.
  const all = new Set(drafts.DRAFT_KINDS);
  assert.equal(drafts.nextKind(all, new Set(['who-am-i'])), 'blind-ranking');
  assert.equal(drafts.nextKind(new Set(['who-am-i']), new Set()), 'blind-ranking');
  // A second go makes nothing new for the same topics.
  assert.equal((await drafts.draftNewDecks(research, { now: NOW + 1000, writer: null })).length, 0);
  // Discarding one keeps its file (moved aside) and its topic stays drafted.
  const gone = await drafts.discardDraft(made[1]!.id, NOW + 2000);
  assert.equal(gone.state, 'discarded');
  assert.ok(fs.existsSync(path.join(drafts.draftsDir(), '_discarded', `${made[1]!.id}.json`)));
  assert.ok(!fs.existsSync(path.join(drafts.draftsDir(), `${made[1]!.id}.json`)));
  await assert.rejects(drafts.acceptDraft(made[0]!.id, { decksDir: liveDecks, picturesRoot: pictures, render }), /needs the model/);
  assert.equal(fs.readdirSync(liveDecks).filter((f) => f.endsWith('.json')).length, 0, 'nothing reached the decks');
  assert.equal(fetched, 0);
  // Set aside for the next tests: a clean drafts folder.
  fs.renameSync(drafts.draftsDir(), path.join(tmp, 'drafts-no-model'));
});

test('with a model: the deck is written in a proven format, checked with name cards counted, and kept out of the decks until accepted', async () => {
  const { writer, asked } = fakeDeckWriter();
  const made = await drafts.draftNewDecks(research, { now: NOW, writer, taken: ['who-am-i'], exists: onTmp });
  assert.equal(made.length, 2);
  // Who Am I was in the batch already: the first new deck is the next kind.
  assert.deepEqual(made.map((d) => d.format), ['blind-ranking', 'mystery-draft']);
  for (const d of made) {
    assert.equal(d.state, 'draft');
    assert.equal(d.madeBy, 'model fake');
    assert.ok(d.deck && check(d.deck, 'x.json'));
    assert.ok(!d.checks.some((c) => c.severity === 'block'), JSON.stringify(d.checks.filter((c) => c.severity === 'block')));
    assert.ok(d.checks.some((c) => c.code === 'fallback-picture'), 'items show name cards until real pictures are found');
    assert.ok(drafts.canAccept(d));
    assert.ok(!fs.existsSync(path.join(decksDir, `${d.deck!.id}.json`)), 'not in games/decks');
  }
  // The topic and its names went to the writer, inside the deck writer's own instructions.
  assert.match(asked[0]!.user, /Rings of Power Season 3/);
  assert.match(asked[0]!.user, /Galadriel/);
  assert.match(asked[0]!.system, /two-player party game/);
  // A mystery draft's view never says the category or names an item; neither does any draft's.
  const mystery = made.find((d) => d.format === 'mystery-draft')!;
  const view = drafts.draftView(mystery);
  const shown = JSON.stringify(view);
  assert.equal(view.deck, undefined);
  assert.doesNotMatch(shown, /roommates/i);
  assert.match(view.title, /^Mystery draft [0-9a-f]{4}$/);
  for (const item of mystery.deck!.items) assert.ok(!shown.includes(item.name), item.name);
  assert.ok(view.checks.every((c) => !c.itemIds));
  assert.equal(drafts.draftView(mystery, 'full').deck!.goal, 'roommates for a year');
  assert.equal(fetched, 0);
});

test('accept: the deck goes into the decks folder with its name cards, a challenge is added to the batch, and the draft is moved aside', async () => {
  const pending = await drafts.listDrafts();
  const ranking = pending.find((d) => d.format === 'blind-ranking')!;
  const batch = await makeBatch({ now: NOW, research: { ...research, pictureExists: onTmp }, count: 3, drafts: 0 });
  const done = await drafts.acceptDraft(ranking.id, {
    now: NOW + 5000,
    decksDir: liveDecks,
    picturesRoot: pictures,
    render,
    prepare: async (deck) => {
      const { addToBatch } = await import('../src/production/showrunner.js');
      return addToBatch(deck, { now: NOW + 5000, batchId: batch.id, research, pictureExists: onTmp });
    },
  });
  const deckId = ranking.deck!.id;
  assert.equal(done.draft.state, 'accepted');
  assert.equal(done.cards, ranking.deck!.items.length, 'a name card for each item');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(liveDecks, `${deckId}.json`), 'utf8')), ranking.deck);
  assert.ok(fs.existsSync(path.join(pictures, deckId, '_fallback', `${ranking.deck!.items[0]!.id}.jpg`)));
  assert.ok(fs.existsSync(path.join(drafts.draftsDir(), '_accepted', `${ranking.id}.json`)));
  assert.ok(!fs.existsSync(path.join(drafts.draftsDir(), `${ranking.id}.json`)));
  const after = await loadBatch(batch.id);
  const added = after.challenges.at(-1)!;
  assert.equal(added.deckId, deckId);
  assert.equal(done.draft.accepted!.challengeId, added.id);
  assert.equal(added.blocked.length, 0, 'recordable with one press');
  // Never over another deck, and never twice.
  await assert.rejects(drafts.acceptDraft(ranking.id, { decksDir: liveDecks }), /already accepted or discarded/);
  const mystery = (await drafts.listDrafts()).find((d) => d.format === 'mystery-draft')!;
  fs.writeFileSync(path.join(liveDecks, `${mystery.deck!.id}.json`), '{"keep":"me"}');
  await assert.rejects(drafts.acceptDraft(mystery.id, { decksDir: liveDecks, picturesRoot: pictures, render }), /already in games\/decks/);
  assert.equal(fs.readFileSync(path.join(liveDecks, `${mystery.deck!.id}.json`), 'utf8'), '{"keep":"me"}');
  assert.deepEqual(fs.readdirSync(decksDir).sort(), repoBefore, 'the repo decks are untouched');
});

async function serve(handle: ReturnType<typeof batchRoutes>) {
  const server = http.createServer((req, res) => {
    handle(req, res, new URL(req.url!, 'http://x'), { tooMany: () => false })
      .then((done) => void (!done && res.writeHead(404).end('{}')))
      .catch((err) => res.writeHead(err.status ?? 400).end(JSON.stringify({ error: err.message })));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const call = async (method: string, p: string, data?: unknown) => {
    const res = await new Promise<http.IncomingMessage>((resolve) => {
      const req = http.request(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json' } }, resolve);
      req.end(data === undefined ? undefined : JSON.stringify(data));
    });
    let body = '';
    for await (const chunk of res) body += chunk;
    return { status: res.statusCode!, body: JSON.parse(body) };
  };
  return { get: (p: string) => call('GET', p), post: (p: string, d: unknown = {}) => call('POST', p, d), close: () => new Promise<void>((r) => server.close(() => r())) };
}

/** Every file under a folder with its size and time, to see that a read wrote nothing. */
const snapshot = (dir: string): string[] =>
  fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => {
    const full = path.join(e.parentPath, e.name);
    const s = fs.statSync(full);
    return `${full}:${s.size}:${s.mtimeMs}`;
  }).sort();

test('routes: listing drafts only reads and shows Joel no items; accept and discard work by press', async () => {
  const api = await serve(batchRoutes({ getDeck, modelOn: () => false, writer: async () => null, refreshTrends: async () => null, cohost: async () => 'gremlin', now: () => NOW + 9000, accept: { decksDir: liveDecks, picturesRoot: pictures, render, pictureExists: onTmp } }));
  try {
    const before = snapshot(projects);
    const list = await api.get('/api/production/drafts');
    assert.equal(list.status, 200);
    assert.deepEqual(snapshot(projects), before, 'opening the list wrote nothing');
    for (const d of list.body.drafts as (DeckDraft & { view: string })[]) {
      assert.equal(d.view, 'creator');
      assert.equal(d.deck, undefined);
    }
    const mystery = (list.body.drafts as DeckDraft[]).find((d) => d.format === 'mystery-draft')!;
    assert.equal((await api.get(`/api/production/drafts/${mystery.id}?view=full`)).body.deck.goal, 'roommates for a year');
    const gone = await api.post(`/api/production/drafts/${mystery.id}/discard`);
    assert.equal(gone.status, 200);
    assert.equal(gone.body.state, 'discarded');
    assert.equal((await api.post(`/api/production/drafts/${mystery.id}/discard`)).status, 404);
    assert.equal((await api.get('/api/production/drafts/not-a-draft')).status, 404);
  } finally {
    await api.close();
  }
});

test('a batch with the model on drafts the uncovered topics and says so; one with it off lists them as needing the model', async () => {
  // Fresh drafts folder: the topics are new again.
  fs.renameSync(drafts.draftsDir(), path.join(tmp, 'drafts-model'));
  const off = await makeBatch({ now: NOW + 20_000, research: { ...research, pictureExists: onTmp }, count: 4 });
  assert.equal(off.drafts?.length, 2);
  assert.match(off.sources.find((s) => s.name === 'New decks')!.detail, /2 waiting for the model/);
  assert.ok(off.challenges.every((c) => repoDecks.some((d) => d.id === c.deckId)), 'the challenges play live decks only');
  fs.renameSync(drafts.draftsDir(), path.join(tmp, 'drafts-off'));
  const { writer } = fakeDeckWriter();
  const on = await makeBatch({ now: NOW + 30_000, research: { ...research, pictureExists: onTmp }, count: 4, writer });
  assert.match(on.sources.find((s) => s.name === 'New decks')!.detail, /2 drafted for you to accept or discard/);
  assert.ok((await drafts.listDrafts()).every((d) => d.state === 'draft'));
  assert.equal(fetched, 0);
});

// ---------- The batch: running order and the producer's notes ----------

const challenge = (id: string, format: string, extra: Partial<PreparedChallenge> = {}): PreparedChallenge => ({
  v: 1, id, createdAt: '', deckId: id, format, title: id, why: [], hooks: [], style: 'directed', preset: 'produced-challenge', briefId: id, assets: [], blocked: [], minutes: 4, plan: { conflicts: [], talkingPoints: [], callbacks: [], clipBets: [] }, briefing: { creator: '', cohost: '' }, madeBy: 'plain', ...extra,
});

test('running order: a strong opener, no two of a kind back to back, anything held back last', () => {
  const block = [{ severity: 'block' as const, code: 'too-few-pictures', message: 'x' }];
  const order = runningOrder([
    challenge('rank-a', 'blind-ranking'),
    challenge('rank-b', 'blind-ranking'),
    challenge('held', 'who-am-i', { blocked: block }),
    challenge('top', 'top-ten'),
    challenge('who', 'who-am-i', { why: [{ text: 'Topic is current: rides "X".', source: 't' }] }),
  ]);
  assert.equal(order[0]!.id, 'who', 'a game a stranger gets in seconds, on a current topic, opens');
  assert.equal(order.at(-1)!.id, 'held');
  for (let i = 1; i < order.length - 1; i++) assert.notEqual(order[i]!.format, order[i - 1]!.format, order.map((c) => c.format).join());
  assert.equal(order.length, 5);
});

test('prepared notes: conditional conflicts, a likely Short first, a surprise halfway only when one fits, callbacks to the last game of the kind', () => {
  const marvel = repoDecks.find((d) => d.id === 'marvel-team')!;
  const r = { ...research, persona: { takes: [{ topic: 'drafts', stance: 'never spend more than half on one thing', conviction: 8 }], loves: [], hates: [] }, wants: Object.fromEntries(marvel.items.map((i, n) => [i.name.toLowerCase().replace(/^the /, ''), { want: n === 0 ? 9 : n === 3 ? 2 : 5, why: 'a reason' }])), past: [{ sessionId: 's', deckId: 'draft-bunker', format: 'blind-auction', at: '2026-12-01T10:00:00Z', creator: [{ item: 'Canned beans', price: 6 }], cohost: [{ item: 'A crossbow', price: 9 }], shorts: [{ title: 'He paid HOW much for beans', score: 7 }] }], pictureExists: () => true };
  const { challenge: c } = prepareChallenge(marvel, 'directed', r, { cohost: 'gremlin', now: NOW, pictureExists: () => true });
  const ifs = c.plan.conflicts.filter((line) => /^If /.test(line));
  assert.ok(ifs.length >= 2, c.plan.conflicts.join('\n'));
  assert.ok(ifs.some((line) => /never spend more than half/.test(line)), 'his own rule is what he pushes with');
  assert.match(c.plan.clipBets[0]!, /^Likely Short: /);
  assert.ok(c.plan.callbacks.some((line) => /Last game of this kind \(2026-12-01, another deck\).*Canned beans for \$6.*He paid HOW much for beans/.test(line)), c.plan.callbacks.join('\n'));
  assert.doesNotMatch(JSON.stringify(c.plan), /\b(?:will|must) (?:win|lose|laugh|cry|scream)\b/i, 'nothing decides an outcome');
  // The surprise sits in the middle, never first or last, and only when an item breaks the run.
  const order = curatedOrder(marvel, readItems(marvel, r), 'seed', () => true);
  const dealt = order.ids.slice(0, dealCount(marvel));
  if (order.surprise) {
    const at = dealt.indexOf(order.surprise);
    assert.ok(at > 0 && at < dealt.length - 1, `surprise at ${at} of ${dealt.length}`);
  }
  const flat = curatedOrder(marvel, readItems(marvel, { ...r, wants: {} }), 'seed', () => true);
  assert.equal(flat.surprise, undefined, 'no surprise is invented when nothing breaks the run');
});

// ---------- Import ----------

test('import: every repo deck comes through field for field, every hidden category and answer kept', () => {
  for (const deck of repoDecks) {
    const { deck: out, problems } = convertDeck(structuredClone(deck), `${deck.id}.json`);
    assert.deepEqual(problems, [], deck.id);
    assert.deepEqual(out, check(structuredClone(deck), 'x'), `${deck.id}: unchanged`);
    assert.deepEqual(lostIn(deck, out!), [], `${deck.id}: nothing lost`);
    assert.ok(secretsOf(deck).length >= deck.items.length, `${deck.id}: the answers are counted`);
    if (deck.format === 'blind-auction' && deck.secret) assert.ok(secretsOf(deck).includes(deck.goal), `${deck.id}: the hidden category is counted`);
  }
});

test('import: older plain shapes convert exactly; a file that would lose an answer is refused; ids stay traceable; nothing reaches the decks', async () => {
  const folder = path.join(tmp, 'thirty');
  fs.mkdirSync(folder);
  const write = (name: string, value: unknown) => fs.writeFileSync(path.join(folder, name), typeof value === 'string' ? value : JSON.stringify(value, null, 2));
  write('v01-mystery.json', { id: 'exp-v01', format: 'mystery', hiddenCategory: 'things to survive a zombie outbreak', items: ['A chainsaw', 'A golden retriever', 'Grandma', 'A bicycle', 'Night vision goggles', 'A jar of honey', 'A canoe', 'A trampoline'] });
  write('v02-rank.json', { format: 'ranking', title: 'Rank cereal', topic: 'breakfast cereals, best to worst', items: [{ name: 'Cheerios' }, { name: 'Froot Loops' }, { name: 'Frosted Flakes' }, { name: 'Lucky Charms' }, { name: 'Raisin Bran' }, { name: 'Cocoa Puffs' }] });
  write('v03-who.json', { format: 'who-am-i', category: 'cartoon dog', cards: [{ name: 'Scooby-Doo', aliases: ['Scooby'] }, { name: 'Snoopy' }, { name: 'Pluto' }, { name: 'Odie' }] });
  write('v04-lossy.json', { format: 'ranking', topic: 'pizza toppings, best to worst', items: [{ name: 'Pepperoni', answer: 'Pepperoni slice' }, 'Mushrooms', 'Olives', 'Pineapple', 'Anchovies'] });
  write('v05-current.json', repoDecks.find((d) => d.id === 'mystery-b94d'));
  write('notes.json', { hello: 'not a deck' });
  write('broken.json', '{ nope');
  // A copy of a live deck that is already there.
  const already = path.join(tmp, 'already');
  fs.mkdirSync(already);
  fs.writeFileSync(path.join(already, 'number-age.json'), fs.readFileSync(path.join(decksDir, 'number-age.json')));

  const dry = await importFolder(folder, { now: NOW, decksDir: liveDecks });
  const by = (name: string, list = dry) => list.find((r) => path.basename(r.file) === name)!;
  assert.equal(by('v01-mystery.json').outcome, 'would-import');
  assert.equal(by('v04-lossy.json').outcome, 'refused');
  assert.deepEqual(by('v04-lossy.json').lost, ['Pepperoni slice']);
  assert.equal(by('notes.json').outcome, 'refused');
  assert.equal(by('broken.json').outcome, 'refused');
  assert.equal((await drafts.listDrafts({ all: true })).filter((d) => d.madeBy === 'import').length, 0, 'a dry run writes nothing');

  const done = await importFolder(folder, { now: NOW, decksDir: liveDecks, apply: true });
  const imported = done.filter((r) => r.outcome === 'imported');
  assert.equal(imported.length, 4);
  const all = await drafts.listDrafts();
  for (const r of imported) {
    const d = all.find((x) => x.id === r.draftId)!;
    const raw = JSON.parse(fs.readFileSync(r.file, 'utf8'));
    assert.deepEqual(lostIn(raw, d.deck!), [], `${r.file}: nothing lost`);
    assert.equal(d.importedFrom!.file, r.file);
    assert.equal(d.importedFrom!.id, raw.id);
    assert.match(d.importedFrom!.sha256!, /^[0-9a-f]{64}$/);
    assert.equal(d.state, 'draft');
    assert.ok(!fs.existsSync(path.join(liveDecks, `${d.deck!.id}.json`)), 'not in the decks until accepted');
  }
  const zombie = all.find((d) => d.importedFrom?.id === 'exp-v01')!;
  assert.match(zombie.deck!.id, /^mystery-[0-9a-f]{4}$/, 'a secret deck gets a neutral id: its old one could say the category');
  assert.equal(zombie.importedFrom!.id, 'exp-v01', 'the old id is kept for the producer');
  assert.equal(zombie.format, 'mystery-draft');
  assert.equal(zombie.deck!.format === 'blind-auction' && zombie.deck!.goal, 'things to survive a zombie outbreak');
  assert.doesNotMatch(JSON.stringify(drafts.draftView(zombie)), /zombie|chainsaw/i, 'Today never shows the hidden category or an answer');
  const who = all.find((d) => d.importedFrom?.file.endsWith('v03-who.json'))!;
  assert.equal(who.deck!.format === 'who-am-i' && who.deck!.noun, 'cartoon dog');
  // A copy of mystery-b94d: same id as a repo deck, but the live decks here are the test's, so it is free.
  // Run again: nothing new.
  const again = await importFolder(folder, { now: NOW, decksDir: liveDecks, apply: true });
  assert.equal(again.filter((r) => r.outcome === 'already-imported').length, 4);
  // A file that is already a live deck, field for field, is not imported again.
  assert.equal((await importFolder(already, { now: NOW, decksDir })).map((r) => r.outcome).join(), 'already-a-deck');
  // An id taken by a different deck gets a suffix, and the original is recorded.
  const clash = path.join(tmp, 'clash');
  fs.mkdirSync(clash);
  fs.writeFileSync(path.join(clash, 'x.json'), JSON.stringify({ ...repoDecks.find((d) => d.id === 'number-age'), title: 'A different age deck' }));
  const moved = (await importFolder(clash, { now: NOW, decksDir, apply: true }))[0]!;
  assert.equal(moved.outcome, 'imported');
  assert.match(moved.deckId!, /^number-age-imp[0-9a-f]{2}$/);
  assert.equal(moved.originalId, 'number-age');
  assert.deepEqual(fs.readdirSync(decksDir).sort(), repoBefore, 'the repo decks are untouched');
});

test('Today\'s new-deck lines: a draft never shows its deck, a needs-model item shows its estimate and cannot be accepted', async () => {
  const { readDrafts, draftLine } = await import('../../studio/src/today/drafts.js');
  const deck = repoDecks.find((d) => d.id === 'mystery-b94d')!;
  const written: DeckDraft = { v: 1, id: 'dd-2026-12-05-aaaaaa', createdAt: '', state: 'draft', format: 'mystery-draft', title: 'Mystery draft b94d', why: [{ text: 'Imported from x.json.', source: 'x' }], madeBy: 'import', deck, checks: drafts.draftChecks(deck, { exists: () => false, now: NOW }), importedFrom: { file: 'x.json', id: 'v01' } };
  const needs: DeckDraft = { v: 1, id: 'dd-2026-12-05-bbbbbb', createdAt: '', state: 'needs-model', format: 'who-am-i', title: 'Who Am I: Rings of Power Season 3', why: [{ text: 'Rides it.', source: 't' }], madeBy: 'plain rules (not written)', checks: [], estimate: drafts.draftEstimate()! };
  // Even sent the producer's whole view by mistake, Today keeps only the creator's.
  const read = readDrafts(200, { drafts: [drafts.draftView(written, 'full'), drafts.draftView(needs), { ...drafts.draftView(needs), id: 'x', state: 'discarded' }] });
  assert.equal(read.kind, 'drafts');
  if (read.kind !== 'drafts') return;
  assert.equal(read.drafts.length, 2, 'only the waiting ones');
  assert.equal(read.drafts[0]!.deck, undefined);
  const lines = read.drafts.map(draftLine);
  assert.match(lines[0]!.detail, /^Mystery draft · \d+ items · imported$/, "a mystery draft's old id is never shown");
  const ranking = repoDecks.find((d) => d.format === 'blind-ranking')!;
  const plain = draftLine(drafts.draftView({ ...written, format: 'blind-ranking', deck: ranking, title: ranking.title }));
  assert.match(plain.detail, /imported \(was v01\)$/, "an open deck's old id is shown");
  assert.ok(lines[0]!.canAccept);
  for (const item of deck.items) assert.ok(!JSON.stringify(lines[0]).includes(item.name), item.name);
  assert.doesNotMatch(JSON.stringify(lines[0]), new RegExp(deck.format === 'blind-auction' ? deck.goal.slice(0, 15) : '^$', 'i'));
  assert.equal(lines[1]!.canAccept, false);
  assert.match(lines[1]!.notes[0]!.text, /^Needs the model to write it \(est\. \$\d\.\d\d–\$\d\.\d\d\)$/);
});

// ---------- Review fixes ----------

let aside = 0;
/** Start the next test on an empty drafts folder (the old one is moved aside, never deleted). */
const freshDrafts = () => {
  if (fs.existsSync(drafts.draftsDir())) fs.renameSync(drafts.draftsDir(), path.join(tmp, `drafts-aside-${++aside}`));
};

test('a needs-model item is written in place once the model is on; a discarded one is never drafted again', async () => {
  freshDrafts();
  const made = await drafts.draftNewDecks(research, { now: NOW, writer: null });
  assert.equal(made.length, 2);
  assert.match(made[0]!.why.at(-1)!.text, /press "Write it"/);
  await drafts.discardDraft(made[1]!.id, NOW + 1000);
  const { writer, asked } = fakeDeckWriter();
  const again = await drafts.draftNewDecks(research, { now: NOW + 2000, writer });
  assert.equal(again.length, 1, 'only the one still waiting');
  assert.equal(again[0]!.id, made[0]!.id, 'written in place, under the same id');
  assert.equal(again[0]!.state, 'draft');
  assert.equal(again[0]!.format, made[0]!.format);
  assert.equal(again[0]!.madeBy, 'model fake');
  assert.ok(again[0]!.deck && drafts.canAccept(again[0]!));
  assert.ok(!again[0]!.why.some((w) => /Needs the model/.test(w.text)), 'the "needs the model" line is gone');
  assert.equal(again[0]!.estimate, undefined);
  const pending = await drafts.listDrafts();
  assert.deepEqual(pending.map((d) => d.id), [made[0]!.id], 'no second file for the topic');
  const calls = asked.length;
  assert.ok(calls >= 1);
  assert.equal((await drafts.draftNewDecks(research, { now: NOW + 3000, writer })).length, 0, 'nothing left to write');
  assert.equal(asked.length, calls, 'and no call made for it');
  assert.equal(fetched, 0);
});

test('routes: "Write it" writes one needs-model item only with the model on, from the topic on file', async () => {
  freshDrafts();
  const made = await drafts.draftNewDecks(research, { now: NOW, writer: null });
  const base = { getDeck, refreshTrends: async () => null, cohost: async () => 'gremlin', now: () => NOW + 9000, keptTrends: async () => TRENDS, accept: { decksDir: liveDecks, picturesRoot: pictures, render, pictureExists: onTmp } };
  const off = await serve(batchRoutes({ ...base, modelOn: () => false, writer: async () => fakeDeckWriter().writer }));
  try {
    const refused = await off.post(`/api/production/drafts/${made[0]!.id}/write`);
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, /model is off/);
    assert.equal((await drafts.loadDraft(made[0]!.id)).state, 'needs-model', 'nothing changed');
    assert.equal((await off.get('/api/production/drafts')).body.model.on, false);
  } finally {
    await off.close();
  }
  const { writer, asked } = fakeDeckWriter();
  const on = await serve(batchRoutes({ ...base, modelOn: () => true, writer: async () => writer }));
  try {
    assert.equal((await on.get('/api/production/drafts')).body.model.on, true);
    const done = await on.post(`/api/production/drafts/${made[0]!.id}/write`);
    assert.equal(done.status, 200);
    assert.equal(done.body.id, made[0]!.id);
    assert.equal(done.body.state, 'draft');
    assert.equal(done.body.view, 'creator');
    assert.equal(done.body.deck, undefined, 'Joel still does not see the items');
    assert.equal(done.body.canAccept, true);
    assert.ok(asked.length >= 1 && asked.length <= 2, 'one deck: one call, two at most');
    assert.equal((await on.post(`/api/production/drafts/${made[0]!.id}/write`)).status, 409, 'already written');
  } finally {
    await on.close();
  }
  const gone = await serve(batchRoutes({ ...base, keptTrends: async () => [], modelOn: () => true, writer: async () => writer }));
  try {
    const stale = await gone.post(`/api/production/drafts/${made[1]!.id}/write`);
    assert.equal(stale.status, 409);
    assert.match(stale.body.error, /no longer among this week's topics/);
  } finally {
    await gone.close();
  }
  // The accept refusal points at the same press.
  await assert.rejects(drafts.acceptDraft(made[1]!.id, { decksDir: liveDecks }), /press "Write it"/);
  assert.equal(fetched, 0);
});

test('accepting a deck before today\'s plan exists makes the full plan first, and the deck joins it once', async () => {
  freshDrafts();
  const { writer } = fakeDeckWriter();
  const written = await drafts.draftNewDecks(research, { now: NOW, writer, exists: onTmp });
  const open = written.find((d) => d.format !== 'mystery-draft')!;
  const LATER = NOW + 3 * 86_400_000;
  const { addToBatch, todayBatch, listBatches, dayOf } = await import('../src/production/showrunner.js');
  assert.ok(!(await listBatches()).some((b) => b.day === dayOf(LATER)), 'no plan yet that day');
  const at = { ...research, pictureExists: onTmp };
  const done = await drafts.acceptDraft(open.id, { now: LATER, decksDir: liveDecks, picturesRoot: pictures, render, prepare: (deck) => addToBatch(deck, { now: LATER, research: at, pictureExists: onTmp }) });
  const batch = await loadBatch(done.draft.accepted!.batchId!);
  assert.equal(batch.day, dayOf(LATER));
  assert.ok(batch.challenges.length >= 4, `a full plan, not just the new deck (${batch.challenges.length})`);
  assert.equal(batch.challenges.filter((c) => c.deckId === open.deck!.id).length, 1);
  assert.match(batch.sources.find((s) => s.name === 'The producer\'s model')!.detail, /new decks \(one or two calls per deck/);
  assert.equal((await todayBatch({ now: LATER })).id, batch.id, '"Prepare today\'s plan" gives back that same plan');
  // Added again (a second press): the same challenge, not a second one.
  const twice = await addToBatch(JSON.parse(fs.readFileSync(path.join(liveDecks, `${open.deck!.id}.json`), 'utf8')) as Deck, { now: LATER, research: at, pictureExists: onTmp });
  assert.equal(twice.challengeId, done.draft.accepted!.challengeId);
  assert.equal((await loadBatch(batch.id)).challenges.length, batch.challenges.length);
  assert.equal(fetched, 0);
});

test('import: a mystery deck whose id or file name says the category gets a neutral id, and Today shows neither', async () => {
  freshDrafts();
  const folder = path.join(tmp, 'secret-names');
  fs.mkdirSync(folder);
  const items = ['A chainsaw', 'A golden retriever', 'Grandma', 'A bicycle', 'Night vision goggles', 'A jar of honey', 'A canoe', 'A trampoline'];
  fs.writeFileSync(path.join(folder, 'zombie-outbreak-survival.json'), JSON.stringify({ id: 'zombie-outbreak-survival', format: 'mystery', hiddenCategory: 'things to survive a zombie outbreak', items }));
  fs.writeFileSync(path.join(folder, 'v09.json'), JSON.stringify({ id: 'mystery-ab12', format: 'mystery', hiddenCategory: 'things in a junk drawer', items }));
  const results = await importFolder(folder, { now: NOW, decksDir: liveDecks, apply: true });
  assert.ok(results.every((r) => r.outcome === 'imported'), JSON.stringify(results));
  const all = await drafts.listDrafts();
  const zombie = all.find((d) => d.importedFrom?.id === 'zombie-outbreak-survival')!;
  assert.match(zombie.deck!.id, /^mystery-[0-9a-f]{4}$/);
  assert.equal(all.find((d) => d.importedFrom?.id === 'mystery-ab12')!.deck!.id, 'mystery-ab12', 'a neutral id is kept');
  const { draftLine, readDrafts } = await import('../../studio/src/today/drafts.js');
  const view = drafts.draftView(zombie);
  assert.equal(view.importedFrom, undefined);
  assert.doesNotMatch(JSON.stringify(view), /zombie|outbreak|survival|chainsaw/i);
  assert.doesNotMatch(JSON.stringify(draftLine(view)), /zombie|outbreak|survival/i);
  const sentFull = readDrafts(200, { drafts: [drafts.draftView(zombie, 'full')] });
  assert.ok(sentFull.kind === 'drafts');
  assert.doesNotMatch(JSON.stringify(sentFull.drafts.map(draftLine)), /zombie|outbreak|survival/i, 'Today keeps it out even if sent the full view by mistake');
  assert.equal(drafts.draftView(zombie, 'full').importedFrom!.id, 'zombie-outbreak-survival', 'the producer can still trace it');
  // Accepted, the live file name says nothing either.
  const done = await drafts.acceptDraft(zombie.id, { now: NOW, decksDir: liveDecks, picturesRoot: pictures, render });
  assert.match(done.draft.accepted!.deckId, /^mystery-[0-9a-f]{4}$/);
});

test('the estimate is priced on the model that writes the deck (YAPPED_BRIEF_MODEL)', async () => {
  const { briefModel } = await import('../src/production/brief.js');
  const was = process.env.YAPPED_BRIEF_MODEL;
  try {
    delete process.env.YAPPED_BRIEF_MODEL;
    assert.match(drafts.draftEstimate()!.detail, new RegExp(briefModel().replace(/[.]/g, '[.]')));
    process.env.YAPPED_BRIEF_MODEL = 'some/unpriced-model';
    assert.equal(drafts.draftEstimate(), undefined, 'a model with no listed price: "cost not known", never a made-up figure');
  } finally {
    if (was === undefined) delete process.env.YAPPED_BRIEF_MODEL;
    else process.env.YAPPED_BRIEF_MODEL = was;
  }
});
