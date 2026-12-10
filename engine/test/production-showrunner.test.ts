import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { Deck, PreparedBatch, PreparedStyle } from '@yapped/shared';

/**
 * The producer as showrunner: research from this computer, prepared challenges inside the formats that
 * already exist, the daily batch and its routes. Every test runs on a temporary projects folder, the
 * repo's own decks and persona, and fakes for the model; fetch is replaced by one that fails the test,
 * so nothing here can leave the machine.
 */
const projects = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-showrunner-'));
process.env.YAPPED_PROJECTS = projects;
delete process.env.YAPPED_SHOWRUNNER_MODEL;
let fetched = 0;
globalThis.fetch = (async () => {
  fetched += 1;
  throw new Error('no network in a test');
}) as typeof fetch;

const { gatherResearch, emptyResearch, parseThemes, plainName, trendOf } = await import('../src/production/research.js');
const { prepareChallenge, creatorChallenge, textsOf, STYLE_PRESET, readItems, curatedOrder, orderNames } = await import('../src/production/prepared.js');
const { makeBatch, todayBatch, dayOf, weighDecks, chooseBatch, listBatches, batchesDir } = await import('../src/production/showrunner.js');
const { batchRoutes } = await import('../src/production/batch-routes.js');
const { leaksIn, mayKnowItems, hidesCategory } = await import('../src/production/knowledge.js');
const { loadBrief } = await import('../src/production/brief.js');
const { dealCount, deckChecks, decksDir, getDeck } = await import('../src/game/decks.js');
const { createDirector } = await import('../src/production/director.js');
const { PRESETS } = await import('../src/production/policy.js');

const NOW = Date.parse('2026-12-04T15:00:00Z');
const STYLES: PreparedStyle[] = ['authentic', 'directed', 'semi-scripted'];
const repoDecks = fs.readdirSync(decksDir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(decksDir, f), 'utf8')) as Deck);
const deckById = (id: string) => repoDecks.find((d) => d.id === id)!;

/** A recorded session folder, as the studio writes one: its deck, its events ending on the final board, and produce.json. */
function session(id: string, deck: Deck, board: Record<string, unknown>, shorts: { title: string; rank: number; score: number }[] = []) {
  const dir = path.join(projects, id);
  fs.mkdirSync(path.join(dir, 'deck'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'events'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'deck', `${deck.id}.json`), JSON.stringify(deck));
  fs.writeFileSync(path.join(dir, 'events', 'session.jsonl'), [{ t: 1, type: 'you-text', text: 'hi' }, { t: 200, type: 'game', ...board }, { t: 240, type: 'you-text', text: 'done' }].map((e) => JSON.stringify(e)).join('\n') + '\n');
  fs.writeFileSync(path.join(dir, 'produce.json'), JSON.stringify({ status: 'done', shorts }));
}

// What this computer would have: one past mystery draft, Gremlin's memory, and topics on file.
const mystery = deckById('mystery-b94d');
session('2026-11-27-19-46-20-6b90ef', mystery, {
  format: 'blind-auction',
  phase: 'finished',
  lineups: { creator: [{ item: 'A clean shirt', price: 8 }, { item: 'A bottle of wine', price: 7 }], cohost: [{ item: 'A samurai sword', price: 2 }, { item: 'Your childhood teddy bear', price: 2 }] },
}, [{ title: 'Is a samurai sword a good gift to meet the in-laws???', rank: 1, score: 6 }]);
fs.mkdirSync(path.join(projects, '_memory'), { recursive: true });
fs.writeFileSync(path.join(projects, '_memory', 'gremlin.character.json'), JSON.stringify({ wants: { 'clean shirt': { want: 1, why: 'Ironed and boring' }, 'your childhood teddy bear': { want: 8, why: 'Missing an eye is the original' }, 'samurai sword': { want: 7, why: 'Four hundred years old' } } }));
fs.writeFileSync(path.join(projects, '_memory', 'gremlin.table.jsonl'), [
  { id: 'a', kind: 'running-bit', text: 'Joel overpaid $14 for the pizza guy in the auction, and you tease him about paying that much.', at: '2026-11-21T00:00:00Z' },
  { id: 'b', kind: 'running-bit', text: 'You keep pointing out that you still had the samurai sword whatever the theme was.', at: '2026-11-27T00:00:00Z' },
].map((r) => JSON.stringify(r)).join('\n'));
fs.mkdirSync(path.join(projects, '_plan'), { recursive: true });
fs.writeFileSync(path.join(projects, '_plan', 'trends.json'), JSON.stringify({ at: new Date(NOW - 3_600_000).toISOString(), trends: [{ topic: 'GTA 6 is out', what: 'Grand Theft Auto VI came out this week.', argued: 'Whether it beats GTA V.', things: ['Grand Theft Auto VI', 'Grand Theft Auto V', 'Jason', 'Lucia', 'Vice City', 'Leonida'] }] }));

const research = await gatherResearch({ now: NOW });

test('research reads this computer only: decks, past games, Gremlin\'s standing and memory, the notes and the topics on file', () => {
  assert.equal(fetched, 0, 'nothing was looked up');
  const by = Object.fromEntries(research.sources.map((s) => [s.name, s.state]));
  assert.equal(by["This week's topics"], 'used');
  assert.equal(by['Research notes'], 'used');
  assert.equal(by['Past games'], 'used');
  assert.equal(by["Gremlin's standing opinions"], 'used');
  assert.ok(research.decks.length >= 20);
  const past = research.past.find((p) => p.deckId === 'mystery-b94d')!;
  assert.deepEqual(past.creator.map((r) => r.item), ['A clean shirt', 'A bottle of wine']);
  assert.equal(past.shorts[0]!.title, 'Is a samurai sword a good gift to meet the in-laws???');
  assert.equal(research.wants['clean shirt']!.want, 1);
  assert.ok(research.persona!.takes.some((t) => /Scarlet Witch/.test(t.topic)));
  assert.ok(research.themes.some((row) => /mystery/.test(row.format) && row.views === '10M'));
  assert.equal(plainName('Your childhood teddy bear'), 'childhood teddy bear');
});

test('topics more than a week old are reported stale and not used; none at all is reported unavailable', async () => {
  const stale = await gatherResearch({ now: NOW + 10 * 86_400_000 });
  assert.equal(stale.trends.length, 0);
  assert.equal(stale.sources.find((s) => s.name === "This week's topics")!.state, 'stale');
  assert.equal(fetched, 0);
  assert.ok(parseThemes('## Chan\n| Views | Theme | Format |\n|---|---|---|\n| 1.2M | Food | mystery draft |').length === 1);
});

test('why now: "format works" is kept apart from "topic is current", and old topics are said to be old', async () => {
  const riding = repoDecks.find((d) => d.format === 'blind-ranking' && trendOf(d, research.trends))!;
  assert.ok(riding, 'a repo ranking rides the GTA topic');
  const prep = (r: typeof research, now = NOW) => prepareChallenge(riding, 'directed', r, { cohost: 'gremlin', now, pictureExists: r.pictureExists }).challenge.why;
  const topicLines = (why: { text: string }[]) => why.filter((w) => /^Topic\b/.test(w.text));

  // Fresh topics (an hour old): the topic line says so, first, and is sourced to the topics file alone.
  const fresh = prep(research);
  assert.equal(topicLines(fresh).length, 1);
  assert.match(fresh[0]!.text, /^Topic is current: rides "GTA 6 is out", looked up today\./);
  assert.equal(fresh[0]!.source, 'projects/_plan/trends.json');
  // The reference channels' views are proof of the game, never of this topic: no reference row's own
  // topic beside its views, and said plainly to be about the game.
  const auctionWhy = prepareChallenge(deckById('marvel-team'), 'directed', research, { cohost: 'gremlin', now: NOW }).challenge.why;
  const format = auctionWhy.filter((w) => w.source === 'research/themes.md');
  assert.equal(format.length, 1);
  assert.match(format[0]!.text, /^Format works: this game drew .* That is the game, not this topic\.$/);
  for (const row of research.themes) if (row.theme.length > 3) assert.ok(!format[0]!.text.includes(`${row.channel}: ${row.theme}`), row.theme);
  assert.ok(auctionWhy.filter((w) => /^Format works/.test(w.text)).every((w) => w.source.startsWith('research/')));
  assert.ok(auctionWhy.filter((w) => w.source.startsWith('research/')).every((w) => /^Format works/.test(w.text)));
  assert.equal(topicLines(auctionWhy).length, 1);

  // Topics four days old are still used, but said to be that old and possibly passed.
  const older = prep({ ...research, trendsAt: new Date(NOW - 4 * 86_400_000).toISOString() });
  assert.match(older[0]!.text, /^Topic may have passed: rides "GTA 6 is out", but the topics on file were looked up 4 days ago\./);
  assert.doesNotMatch(JSON.stringify(older), /Topic is current|this week's topic/);
  // And weigh less in the batch than a fresh one.
  const score = (r: typeof research) => weighDecks(r, NOW).find((p) => p.deck.id === riding.id)!;
  assert.ok(score({ ...research, trendsAt: new Date(NOW - 4 * 86_400_000).toISOString() }).score < score(research).score);
  assert.match(score({ ...research, trendsAt: new Date(NOW - 4 * 86_400_000).toISOString() }).reasons.join(' '), /from topics 4 days old/);

  // A week and more: none is used, and every challenge says the topics are stale rather than saying nothing.
  const later = NOW + 10 * 86_400_000;
  const stale = await gatherResearch({ now: later });
  assert.equal(stale.trendsAt, research.trendsAt, 'when the stale topics were looked up is kept');
  const staleWhy = prep(stale, later);
  assert.deepEqual(topicLines(staleWhy).map((w) => w.text), [`Topic not known to be current: the topics on file are stale (looked up ${research.trendsAt!.slice(0, 10)}, 10 days ago), so none is used.`]);
  // The Today card shows only the lead reason, so stale topics are said there: first, ahead of the format proof.
  const staleAuction = prepareChallenge(deckById('marvel-team'), 'directed', stale, { cohost: 'gremlin', now: later }).challenge.why;
  assert.match(staleAuction[0]!.text, /^Topic not known to be current: the topics on file are stale/, 'a stale topic is said in the lead reason');
  assert.match(staleAuction[1]!.text, /^Format works/);
  // No topics at all leads too; a deck that rides none of this week's (fresh) topics stands on the format first.
  const none = prep({ ...research, trends: [], trendsAt: null });
  assert.match(none[0]!.text, /^Topic not known to be current: no topics on file/);
  const evergreen = repoDecks.find((d) => d.format === 'blind-ranking' && !trendOf(d, research.trends))!;
  assert.match(topicLines(prepareChallenge(evergreen, 'directed', research, { cohost: 'gremlin', now: NOW }).challenge.why)[0]!.text, /^Topic is not one of this week's \(looked up today\)/);
});

test('assets: a dealt item with a name card is a fallback, a real picture not linked is fixable, nothing at all is missing', () => {
  const deck: Deck = {
    id: 'pics',
    title: 'Build a test',
    format: 'blind-auction',
    goal: 'the best test',
    budget: 20,
    slots: 2,
    itemsPerGame: 5,
    items: ['linked', 'unlinked', 'carded', 'bare', 'turned-down'].map((id) => ({ id, name: `Thing ${id}`, blurb: 'A line.', ...(id === 'linked' ? { picture: `pics/${id}.jpg` } : {}) })),
  };
  const onDisk = new Set(['pics/linked.jpg', 'pics/unlinked.jpg', 'pics/_fallback/carded.jpg', 'pics/turned-down.jpg']);
  const r = { ...emptyResearch(NOW), decks: [deck], pictureExists: (rel: string) => onDisk.has(rel), rejectedPictures: new Set(['pics/turned-down.jpg']) };
  // Authentic: a seeded order, so every item is in view.
  const { assets } = prepareChallenge(deck, 'authentic', r, { cohost: 'gremlin', now: NOW, pictureExists: r.pictureExists }).challenge;
  const of = (state: string) => assets.filter((a) => a.state === state && a.itemIds);
  assert.deepEqual(of('fixable').map((a) => a.itemIds), [['unlinked']]);
  assert.match(of('fixable')[0]!.detail, /picture on this computer, but the deck does not point at it/);
  assert.deepEqual(of('fallback').filter((a) => /name card/.test(a.detail)).map((a) => a.itemIds), [['carded']]);
  // A file someone turned down is no picture: with no card either, nothing is there.
  assert.deepEqual(of('missing').map((a) => a.itemIds), [['bare', 'turned-down']]);
  assert.ok(!assets.some((a) => a.state === 'ready' && /Every item dealt has its picture/.test(a.detail)));
  // Every one pictured: ready.
  const all = { ...r, pictureExists: () => true, rejectedPictures: new Set<string>() };
  const ready = prepareChallenge({ ...deck, items: deck.items.map((i) => ({ ...i, picture: `pics/${i.id}.jpg` })) }, 'authentic', all, { cohost: 'gremlin', now: NOW, pictureExists: all.pictureExists }).challenge.assets;
  assert.ok(ready.some((a) => a.state === 'ready' && /Every item dealt has its picture/.test(a.detail)));
  assert.ok(!ready.some((a) => a.state === 'missing' || a.state === 'fixable'));
});

test('every repo deck can be prepared in every style: an order committed before recording, checks run, cues that fit', () => {
  for (const deck of repoDecks) {
    for (const style of STYLES) {
      const where = `${deck.id} ${style}`;
      const { challenge, brief } = prepareChallenge(deck, style, research, { cohost: 'gremlin', now: NOW, pictureExists: research.pictureExists, writtenAt: research.deckWrittenAt[deck.id] });
      assert.equal(challenge.preset, STYLE_PRESET[style], where);
      assert.equal(challenge.briefId, brief.id, where);
      assert.equal(brief.policy.preset, STYLE_PRESET[style], where);
      if (brief.policy.reveal === 'curated') {
        assert.ok(brief.order.committedAt, `${where}: the curated order is committed`);
        assert.ok(Date.parse(brief.order.committedAt!) <= NOW, `${where}: committed before recording`);
        for (const id of (deck.format === 'blind-auction' || deck.format === 'blind-ranking' ? deck.must ?? [] : [])) assert.ok(brief.order.ids.slice(0, dealCount(deck)).includes(id), `${where}: must-have ${id} is dealt`);
      } else assert.deepEqual(brief.order.ids, [], `${where}: a seeded order is drawn at Start`);
      for (const o of brief.opportunities) if (o.cue) assert.ok(o.cue.split(/\s+/).length >= 3 && o.cue.split(/\s+/).length <= 7, `${where}: ${o.cue}`);
      assert.ok(challenge.minutes >= 2, where);
      assert.ok(challenge.hooks.length >= 1, where);
      assert.deepEqual(challenge.blocked, brief.checks.filter((c) => c.severity === 'block'), where);
      // The producer's own order never blocks what the plain deal would not have.
      const codes = brief.checks.filter((c) => c.severity === 'block').map((c) => c.code);
      assert.ok(!codes.includes('near-duplicate-name') && !codes.includes('duplicate-name'), `${where}: ${codes}`);
    }
  }
});

test('the reveal sequence: an early stake first, the late swing last, no two items that sound alike, pictured items dealt', () => {
  const reads = readItems(mystery, research);
  const shirt = reads.find((r) => r.name === 'A clean shirt')!;
  assert.ok(shirt.stake >= 6, 'he rated it 1/10 and Joel took it: a stake');
  assert.ok(shirt.joelTook && shirt.joelTook.price === 8);
  const order = curatedOrder(mystery, reads, 'seed', research.pictureExists);
  const dealt = order.ids.slice(0, dealCount(mystery));
  assert.equal(new Set(dealt).size, dealt.length);
  assert.ok(order.opener && order.closer && order.opener !== order.closer);
  assert.equal(dealt[0], order.opener);
  assert.equal(dealt.at(-1), order.closer);
  const checks = deckChecks(mystery, { dealt: order.ids, pictureExists: research.pictureExists });
  assert.ok(!checks.some((c) => c.severity === 'block'), JSON.stringify(checks.filter((c) => c.severity === 'block')));
  // A ranking keeps its must-have (the new thing of the week) for the late swing.
  const gta = repoDecks.find((d) => d.format === 'blind-ranking' && d.must?.length);
  if (gta && gta.format === 'blind-ranking') {
    const ranked = curatedOrder(gta, readItems(gta, research), 'seed', () => true);
    assert.equal(ranked.ids[dealCount(gta) - 1], gta.must![0], 'the must-have comes last');
  }
});

test('the producer\'s notes plan conflicts from Gremlin\'s standing and Joel\'s past picks, with callbacks and clip bets', () => {
  const { challenge, brief } = prepareChallenge(mystery, 'directed', research, { cohost: 'gremlin', now: NOW, pictureExists: research.pictureExists });
  const notes = JSON.stringify(challenge.plan);
  assert.match(notes, /clean shirt: he rated it 1\/10/i);
  assert.match(notes, /Joel took it on 2026-11-27 for \$8/);
  assert.ok(challenge.plan.callbacks.some((c) => /Last time on this deck/.test(c)));
  assert.ok(challenge.plan.callbacks.some((c) => /samurai sword/.test(c)), 'a running bit about something in the deck');
  assert.ok(challenge.plan.clipBets.some((c) => /reveal of what they were drafting for/.test(c)));
  assert.ok(challenge.why.some((w) => w.source === 'research/themes.md'));
  assert.ok(challenge.why.some((w) => /Recorded 1 time/.test(w.text)));
  // A planned beat is a situation: an item trigger the director only offers when that item comes up.
  const beat = brief.opportunities.find((o) => o.when.kind === 'item')!;
  assert.ok(beat, 'a stake beat is planned');
  assert.equal(beat.cohost, undefined, 'no cohost motivation that would name what is coming');
  assert.doesNotMatch(notes, /\b(?:will|must) (?:win|lose|laugh|cry|scream)\b/i, 'nothing decides an outcome or a reaction');
});

test('no leaks: a blind or outline creator\'s view of every challenge names no item, hidden category or answer, in any field', () => {
  let checked = 0;
  for (const deck of repoDecks) {
    for (const style of STYLES) {
      const { challenge, brief } = prepareChallenge(deck, style, research, { cohost: 'gremlin', now: NOW, pictureExists: research.pictureExists });
      const level = PRESETS[challenge.preset].knowledge.creator;
      const view = creatorChallenge(challenge, deck);
      if (mayKnowItems(level)) {
        assert.equal(view.view, 'full');
        continue;
      }
      assert.equal(view.view, 'creator');
      for (const text of textsOf(view)) {
        const leaks = leaksIn(text, deck, level);
        assert.deepEqual(leaks, [], `${deck.id} ${style}: "${text}"`);
        checked += 1;
      }
      assert.ok(view.assets.every((a) => !('itemIds' in a)), `${deck.id} ${style}: item ids in the assets`);
      assert.ok(view.blocked.every((c) => !c.itemIds), 'blocked checks without item ids');
      if (hidesCategory(deck)) assert.doesNotMatch(JSON.stringify(view), new RegExp(deck.goal.slice(0, 20), 'i'), `${deck.id}: the hidden category`);
      // And the cohost: at its level, its briefing gives nothing away either.
      const cohostLevel = brief.policy.knowledge.cohost;
      assert.deepEqual(leaksIn(brief.briefing.cohost, deck, mayKnowItems(cohostLevel) ? 'blind' : cohostLevel).filter(() => !mayKnowItems(cohostLevel)), [], `${deck.id} ${style}: cohost briefing`);
      if (mayKnowItems(cohostLevel)) for (const item of deck.items) assert.ok(!brief.briefing.cohost.includes(item.name), `${deck.id} ${style}: a coached cohost is never told the lineup (${item.name})`);
    }
  }
  assert.ok(checked > 100, `checked ${checked} texts`);
});

/**
 * Whether a text names an item: as a whole word, never inside another (Death Note's "L" is not the L of
 * "PLANNED"). A name of one or two letters counts only in its own case. A name the deck's own title says
 * (Harry Potter in "Harry Potter characters") is public: everyone sees the title.
 */
function names(text: string, name: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`, name.length <= 2 ? 'u' : 'iu').test(text);
}

test('a coached cohost in a semi-scripted challenge is never told an item, even its own position', () => {
  for (const deck of repoDecks) {
    const { brief } = prepareChallenge(deck, 'semi-scripted', research, { cohost: 'gremlin', now: NOW, pictureExists: research.pictureExists });
    // (Checked by name: the fuzzy check also flags the briefing's own stock words, "change your mind" against a "Mind reading" card.)
    for (const item of deck.items) assert.ok(names(deck.title, item.name) || !names(brief.briefing.cohost, item.name), `${deck.id}: ${item.name}`);
    const position = brief.briefing.cohost.match(/Your position: ([^]*?)(?= Beats to look for| Never name|$)/)?.[1] ?? '';
    assert.deepEqual(leaksIn(position, deck, 'blind'), [], `${deck.id}: ${position}`);
  }
});

test('a planned stake beat is offered only when its item comes up, as a cue the creator sees then', () => {
  const { brief } = prepareChallenge(mystery, 'directed', research, { cohost: 'gremlin', now: NOW, pictureExists: research.pictureExists });
  const beat = brief.opportunities.find((o) => o.when.kind === 'item')!;
  const itemId = (beat.when as { itemId: string }).itemId;
  let current: { id: string } | null = null;
  const director = createDirector({ brief, policy: brief.policy, deck: mystery, showId: 's', segmentId: 'm', revision: () => 0, state: () => ({ format: 'blind-auction', phase: 'bidding', current } as never), quietFor: () => 0, now: () => NOW, ref: () => 'c#1' });
  const other = mystery.items.find((i) => i.id !== itemId)!;
  current = other;
  assert.equal(director.observe({ type: 'game', seq: 1 }, []).filter((p) => p.action.kind === 'cue').length, 0);
  current = mystery.items.find((i) => i.id === itemId)!;
  const cues = director.observe({ type: 'game', seq: 2 }, []).filter((p) => p.action.kind === 'cue');
  assert.equal(cues.length, 1);
  assert.equal((cues[0]!.action as { cue: { text: string } }).cue.text, beat.cue);
});

test('a batch: three to six challenges in different formats, one mystery draft at most, each with its saved brief', async () => {
  const batch = await makeBatch({ now: NOW, research, count: 5 });
  assert.equal(batch.challenges.length, 5);
  assert.equal(batch.day, dayOf(NOW));
  const kinds = batch.challenges.map((c) => c.format);
  assert.ok(kinds.filter((k) => k === 'mystery-draft').length <= 1);
  assert.ok(new Set(kinds).size >= 4, kinds.join());
  assert.ok(batch.challenges.some((c) => c.style === 'directed'));
  for (const c of batch.challenges) {
    const brief = await loadBrief(c.briefId);
    assert.equal(brief.deckId, c.deckId);
    if (brief.policy.reveal === 'curated') assert.ok(brief.order.committedAt);
    assert.equal(c.madeBy, 'plain rules on this computer');
  }
  assert.ok(fs.existsSync(path.join(batchesDir(), `${batch.id}.json`)));
  assert.ok(batch.sources.some((s) => s.name === "The producer's model" && s.state === 'unavailable'));
  // The topic on file wins a place: the GTA ranking rides it.
  const weighed = weighDecks(research, NOW);
  const gta = weighed.find((p) => p.reasons.some((r) => /rides "GTA 6 is out"/.test(r)));
  assert.ok(gta, 'a deck rides this week\'s topic');
  // Decks that block a recording go last.
  const blockedAt = weighed.findIndex((p) => p.blocked);
  if (blockedAt >= 0) assert.ok(weighed.slice(blockedAt).every((p) => p.blocked));
  assert.equal(chooseBatch(weighed, 3, research).length, 3);
  // A mystery draft is never coached (semi-scripted would tell Joel its secret category), whatever else is chosen.
  for (const count of [3, 4, 5, 6]) {
    for (const { deck, style } of chooseBatch(weighed, count, research)) if (hidesCategory(deck)) assert.notEqual(style, 'semi-scripted', `${deck.id} in a batch of ${count}`);
  }
  const noOtherAuction = weighed.filter((p) => !(p.deck.format === 'blind-auction' && !hidesCategory(p.deck)) && p.deck.format !== 'blind-ranking' || hidesCategory(p.deck));
  for (const { deck, style } of chooseBatch(noOtherAuction, 6, research)) if (hidesCategory(deck)) assert.notEqual(style, 'semi-scripted');
  assert.equal(fetched, 0);
});

test('a model writes the briefs\' words only when given; one that fails leaves the plain brief and says so', async () => {
  let asked = 0;
  const writer = { name: 'model fake', write: async () => ((asked += 1), JSON.stringify({ promise: 'Two friends bid on mystery things.', opening: 'Who blinks first on the first item.' })) };
  const good = await makeBatch({ now: NOW + 1000, research, count: 3, writer });
  assert.equal(asked, 3);
  assert.ok(good.challenges.every((c) => c.madeBy === 'model fake'));
  const broken = await makeBatch({ now: NOW + 2000, research, count: 3, writer: { name: 'model broken', write: async () => 'nonsense' } });
  assert.ok(broken.challenges.every((c) => c.madeBy.startsWith('plain')));
  assert.match(broken.sources.find((s) => s.name === "The producer's model")!.detail, /gave no usable brief for 3 of 3/);
});

async function serve(handle: ReturnType<typeof batchRoutes>) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://x');
    handle(req, res, url, { tooMany: () => false })
      .then((done) => {
        if (!done) res.writeHead(404).end('{}');
      })
      .catch((err) => res.writeHead(err.status ?? 400).end(JSON.stringify({ error: err.message })));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  return {
    get: async (p: string) => {
      const res = await new Promise<http.IncomingMessage>((resolve) => http.get(`http://127.0.0.1:${port}${p}`, resolve));
      let body = '';
      for await (const chunk of res) body += chunk;
      return { status: res.statusCode!, body: JSON.parse(body) };
    },
    post: async (p: string, data: unknown) => {
      const res = await new Promise<http.IncomingMessage>((resolve) => {
        const req = http.request(`http://127.0.0.1:${port}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' } }, resolve);
        req.end(JSON.stringify(data));
      });
      let body = '';
      for await (const chunk of res) body += chunk;
      return { status: res.statusCode!, body: JSON.parse(body) };
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test('routes: today\'s batch is made once by the plain rules, shown as Joel may see it; the model is used only when switched on', async () => {
  // A fresh projects folder of its own, so "today" has no batch yet.
  const before = (await listBatches()).length;
  let asked = 0;
  let refreshed = 0;
  let on = false;
  const handle = batchRoutes({
    getDeck,
    modelOn: () => on,
    writer: async () => ({ name: 'model fake', write: async () => ((asked += 1), '{"promise":"A fake promise."}') }),
    refreshTrends: async () => ((refreshed += 1), null),
    cohost: async () => 'gremlin',
    researchOptions: { pictureExists: research.pictureExists },
    now: () => NOW + 86_400_000 * 3,
  });
  const api = await serve(handle);
  try {
    const first = await api.get('/api/production/batches/today');
    assert.equal(first.status, 200);
    const again = await api.get('/api/production/batches/today');
    assert.equal(again.body.id, first.body.id, 'one batch a day');
    assert.equal((await listBatches()).length, before + 1);
    assert.equal(first.body.view, 'creator');
    assert.equal(first.body.model.on, false);
    assert.equal(asked + refreshed, 0, 'opening Today costs nothing');
    for (const c of first.body.challenges as PreparedBatch['challenges']) {
      const deck = await getDeck(c.deckId);
      const level = PRESETS[c.preset].knowledge.creator;
      if (!mayKnowItems(level)) for (const text of textsOf(c)) assert.deepEqual(leaksIn(text, deck, level), [], `${c.deckId}: ${text}`);
    }
    const whole = await api.get(`/api/production/batches/${first.body.id}?view=full`);
    assert.equal(whole.body.view, 'full');
    // A new batch, switch off: plain rules even if asked.
    const plain = await api.post('/api/production/batches', { count: 3 });
    assert.equal(plain.status, 200);
    assert.equal(asked, 0);
    // Switch on: the model writes, and the topics are looked again.
    on = true;
    const made = await api.post('/api/production/batches', { count: 3 });
    assert.equal(made.status, 200);
    assert.equal(asked, 3);
    assert.equal(refreshed, 1);
    // Switch on, but this request says no.
    await api.post('/api/production/batches', { count: 3, useModel: false });
    assert.equal(asked, 3);
    assert.equal((await api.post('/api/production/batches', { count: 9 })).status, 400);
    // The Live screen asks for the challenge behind a brief.
    const c = (made.body.challenges as PreparedBatch['challenges'])[0]!;
    const behind = await api.get(`/api/production/prepared/${c.briefId}`);
    assert.equal(behind.status, 200);
    assert.equal(behind.body.briefId, c.briefId);
    assert.equal((await api.get('/api/production/prepared/no-such-brief')).status, 404);
    assert.equal(fetched, 0);
  } finally {
    await api.close();
  }
});

test('todayBatch makes one batch for two asks at once', async () => {
  const later = NOW + 86_400_000 * 9;
  const [a, b] = await Promise.all([todayBatch({ now: later, research }), todayBatch({ now: later, research })]);
  assert.equal(a.id, b.id);
  assert.ok(emptyResearch().decks.length === 0);
  assert.ok(orderNames(mystery, (prepareChallenge(mystery, 'directed', research, { cohost: 'gremlin', now: NOW })).brief).length === dealCount(mystery));
});

test('a mystery draft already recorded is spent: never put in a batch, and its notes do not claim nobody knows', () => {
  // mystery-b94d was played on 2026-11-27 (above): its category came out at the end, and Gremlin's memory keeps it.
  const weighed = weighDecks(research, NOW);
  const played = weighed.find((p) => p.deck.id === 'mystery-b94d')!;
  assert.equal(played.spent, true);
  assert.ok(played.reasons.some((r) => /already known/.test(r)));
  const fresh = weighed.find((p) => hidesCategory(p.deck) && p.deck.id !== 'mystery-b94d');
  if (fresh) assert.equal(fresh.spent, false);
  for (const count of [3, 4, 5, 6]) {
    const ids = chooseBatch(weighed, count, research).map((c) => c.deck.id);
    assert.ok(!ids.includes('mystery-b94d'), `a batch of ${count} offers a spent mystery draft: ${ids.join()}`);
  }
  // Every mystery draft played: the batch has none, rather than a replay sold as blind.
  const allPlayed = { ...research, past: [...research.past, ...weighed.filter((p) => hidesCategory(p.deck)).map((p) => ({ ...research.past[0]!, deckId: p.deck.id }))] };
  for (const count of [3, 6]) assert.ok(chooseBatch(weighDecks(allPlayed, NOW), count, allPlayed).every((c) => !hidesCategory(c.deck)));
  // Prepared anyway (by hand), its hooks no longer say neither knows.
  const { challenge } = prepareChallenge(mystery, 'authentic', research, { cohost: 'gremlin', now: NOW, pictureExists: research.pictureExists });
  assert.ok(!challenge.hooks.some((h) => /Neither of them knows/.test(h)));
  const unplayed = prepareChallenge(mystery, 'authentic', { ...research, past: [] }, { cohost: 'gremlin', now: NOW, pictureExists: research.pictureExists }).challenge;
  assert.ok(unplayed.hooks.some((h) => /Neither of them knows/.test(h)));
});

test('every mystery draft and Who Am I in a batch is played authentic (blind both ways), whatever ranks first', () => {
  const unplayed = { ...research, past: [] };
  const weighed = weighDecks(unplayed, NOW);
  for (const count of [3, 4, 5, 6]) {
    for (const { deck, style } of chooseBatch(weighed, count, unplayed)) {
      if (hidesCategory(deck) || deck.format === 'who-am-i') assert.equal(style, 'authentic', `${deck.id} in a batch of ${count}`);
    }
  }
});

test('the model path: a coached cohost is never told an item, whatever the model wrote', async () => {
  const { prepareWithModel } = await import('../src/production/prepared.js');
  for (const deck of repoDecks.filter((d) => d.format === 'blind-auction' || d.format === 'blind-ranking')) {
    const item = deck.items[deck.items.length - 1]!;
    const writer = {
      name: 'model fake',
      write: async () =>
        JSON.stringify({
          promise: `A planned bit about ${item.name}.`,
          opportunities: [
            { when: { kind: 'disagreement' }, cue: 'Ask him why', cohost: `Push hard for ${item.name} when it comes up later. Stay stubborn.`, why: 'A side to take.' },
            { when: { kind: 'item', itemId: item.id }, cohost: 'Jump on this one.', why: 'His favourite.' },
          ],
          positions: { cohost: `Always defend ${item.name}.` },
        }),
    };
    const { brief } = await prepareWithModel(deck, 'semi-scripted', research, { cohost: 'gremlin', now: NOW, pictureExists: research.pictureExists }, writer);
    assert.equal(brief.madeBy, 'model fake', deck.id);
    assert.equal(brief.policy.knowledge.cohost === 'coached' || brief.policy.knowledge.cohost === 'scripted', true);
    for (const one of deck.items) assert.ok(names(deck.title, one.name) || !names(brief.briefing.cohost, one.name), `${deck.id}: "${one.name}" in ${brief.briefing.cohost}`);
    assert.ok(!leaksIn(brief.briefing.cohost, deck, 'blind').some((l) => l.id === item.id), `${deck.id}: ${brief.briefing.cohost}`);
    // What names nothing is kept: the cohost still has its beat.
    assert.match(brief.briefing.cohost, /Stay stubborn/, deck.id);
  }
  assert.equal(fetched, 0);
});

test('a batch spreads the running bits not about a particular deck: each goes to one challenge while others are left', async () => {
  // Three bits that fit any format and name no deck's things: before, every challenge was handed all three.
  const bits = [
    { kind: 'running-bit', text: 'Joel bids before he has looked and then asks one more question about it, you rank that a classic.', at: '2026-11-30T00:00:00Z' },
    { kind: 'running-bit', text: 'You still say his last guess was paid for by luck, and he will rank you below the toaster for it.', at: '2026-11-29T00:00:00Z' },
    { kind: 'running-bit', text: 'Joel swore off overpaying, then bid $9 on the first lot; any question about it and you rank it top.', at: '2026-11-28T00:00:00Z' },
  ];
  const withBits = { ...research, bits };
  const ofBatch = (batch: PreparedBatch) => batch.challenges.map((c) => c.plan.callbacks.filter((line) => line.startsWith('Running bit: ')).map((line) => line.slice(13)));
  const general = (lines: string[]) => lines.filter((line) => bits.some((b) => b.text === line));

  const three = ofBatch(await makeBatch({ now: NOW + 5000, research: withBits, count: 3 }));
  const given = three.flatMap(general);
  assert.equal(given.length, 3, JSON.stringify(three));
  assert.equal(new Set(given).size, 3, 'no bit twice while another is left');
  assert.ok(three.every((lines) => general(lines).length === 1), JSON.stringify(three));

  // More challenges than bits: every bit once before any is given again, and none more than twice.
  const six = ofBatch(await makeBatch({ now: NOW + 6000, research: withBits, count: 6 })).flatMap(general);
  const counts = bits.map((b) => six.filter((line) => line === b.text).length);
  assert.ok(counts.every((n) => n >= 1 && n <= 2), JSON.stringify(counts));

  // A challenge prepared on its own (no batch) is as it was: all three are its notes.
  const alone = prepareChallenge(deckById('mystery-b94d'), 'authentic', withBits, { cohost: 'gremlin', now: NOW, pictureExists: research.pictureExists }).challenge;
  assert.equal(general(alone.plan.callbacks.filter((l) => l.startsWith('Running bit: ')).map((l) => l.slice(13))).length, 3);
  assert.equal(fetched, 0);
});

test("a deck's short subject is matched as a word: 'Guess the age' is not in 'garbage', 'message' or 'average'", async () => {
  const { mentions } = await import('../src/production/research.js');
  assert.equal(mentions('You keep saying the garbage pick was a steal.', 'age'), false);
  assert.equal(mentions('Joel never reads the message before he bids.', 'age'), false);
  assert.equal(mentions('Gremlin still brags about its average.', 'age'), false);
  assert.equal(mentions('He guessed the age of the Eiffel Tower off by a century.', 'age'), true);
  assert.equal(mentions('Two more ages and he would have had it.', 'age'), true);
  // So such bits stay general on the Guess the age deck, and are spread over a batch, not kept by it.
  const deck = deckById('number-age');
  const bits = [
    { kind: 'running-bit', text: 'You keep saying his garbage guess was a steal, any question and you bring it up.', at: '2026-11-30T00:00:00Z' },
    { kind: 'running-bit', text: 'Joel never reads the message before he answers a question; you guess he never will.', at: '2026-11-29T00:00:00Z' },
  ];
  const used = new Map<string, number>([[bits[0]!.text, 1]]);
  const made = prepareChallenge(deck, 'directed', { ...research, bits }, { cohost: 'gremlin', now: NOW, pictureExists: research.pictureExists, bitsUsed: used }).challenge;
  const given = made.plan.callbacks.filter((l) => l.startsWith('Running bit: ')).map((l) => l.slice(13));
  assert.ok(!given.includes(bits[0]!.text), `a bit already given elsewhere is not taken as about this deck: ${JSON.stringify(given)}`);
  assert.equal(fetched, 0);
});

test('a batch with more bits than challenges gives each its share, still with no bit twice', async () => {
  const bits = Array.from({ length: 9 }, (_, i) => ({ kind: 'running-bit', text: `Bit ${'abcdefghi'[i]}: Joel bids, asks a question, and you rank and guess it all the same way.`, at: `2026-11-${String(20 + i).padStart(2, '0')}T00:00:00Z` }));
  const withBits = { ...research, bits };
  const batch = await makeBatch({ now: NOW + 7000, research: withBits, count: 3 });
  const per = batch.challenges.map((c) => c.plan.callbacks.filter((l) => l.startsWith('Running bit: ')).map((l) => l.slice(13)));
  const all = per.flat();
  assert.equal(new Set(all).size, all.length, JSON.stringify(per));
  assert.ok(per.every((lines) => lines.length >= 2), `nine bits over three challenges: more than one each (${JSON.stringify(per)})`);
  assert.equal(fetched, 0);
});

test('a deck added to a batch later gets running bits the batch has not given yet', async () => {
  const { addToBatch, loadBatch } = await import('../src/production/showrunner.js');
  // Bits only a ranking takes (they say "rank" and nothing a bid or a guess game takes), named for no deck.
  const bits = ['one', 'two', 'three', 'four', 'five', 'six'].map((n, i) => ({ kind: 'running-bit', text: `Running joke ${n}: you rank everything Joel loves dead last, and he swears he will rank you lower.`, at: `2026-11-${String(20 + i).padStart(2, '0')}T00:00:00Z` }));
  const withBits = { ...research, bits };
  const batch = await makeBatch({ now: NOW + 8000, research: withBits, count: 3 });
  const bitLines = (lines: string[]) => lines.filter((l) => l.startsWith('Running bit: ')).map((l) => l.slice(13));
  const before = batch.challenges.flatMap((c) => bitLines(c.plan.callbacks));
  assert.ok(batch.challenges.some((c) => c.format === 'blind-ranking') && before.length >= 1, `the batch has a ranking that took some: ${JSON.stringify(before)}`);
  assert.ok(before.length < bits.length, 'and some are left');
  const extra = repoDecks.find((d) => !batch.challenges.some((c) => c.deckId === d.id) && d.format === 'blind-ranking')!;
  const { challengeId } = await addToBatch(extra, { batchId: batch.id, now: NOW + 9000, research: withBits });
  const after = (await loadBatch(batch.id)).challenges.find((c) => c.id === challengeId)!;
  const added = bitLines(after.plan.callbacks).filter((t) => bits.some((b) => b.text === t));
  assert.ok(added.length >= 1, JSON.stringify(after.plan.callbacks));
  assert.ok(added.every((t) => !before.includes(t)), `the added deck repeats none of ${JSON.stringify(before)}: ${JSON.stringify(added)}`);
  assert.equal(fetched, 0);
});

// ---------- The day's mix, Short-readiness and stock (P06, 2026-12-09) ----------

test('with one auction deck and one scale battle of equal footing, the auction ranks first and the scale card says it gives no rule-built Short', async () => {
  const { readiness } = await import('../src/production/showrunner.js');
  const pair = { ...emptyResearch(NOW), decks: [deckById('draft-bunker'), deckById('scale-food')], pictureExists: research.pictureExists, deckWrittenAt: research.deckWrittenAt };
  const picks = weighDecks(pair, NOW);
  assert.deepEqual(picks.map((p) => p.deck.id), ['draft-bunker', 'scale-food']);
  assert.ok(picks[1]!.reasons.includes('gives no rule-built Short'));
  assert.ok(!picks[0]!.reasons.includes('gives no rule-built Short'));
  // Even when the scale battle weighs more (it rides a fresh topic), it ranks below the auction.
  const food = { topic: 'Food prices this week', what: 'Snacks cost more.', argued: '', things: ['Guessing scale battle', 'Food'] };
  const heavier = weighDecks({ ...pair, trends: [{ ...food, topic: 'Scale battle food' }], trendsAt: new Date(NOW - 3_600_000).toISOString() }, NOW);
  const scale = heavier.find((p) => p.deck.id === 'scale-food')!;
  const auction = heavier.find((p) => p.deck.id === 'draft-bunker')!;
  if (scale.score > auction.score) assert.equal(heavier[0]!.deck.id, 'draft-bunker', 'a higher score does not lift it over a deck with a rule-built Short');
  const batch = await makeBatch({ now: NOW + 11_000, research: pair, count: 3, drafts: 0 });
  const card = batch.challenges.find((c) => c.deckId === 'scale-food')!;
  assert.ok(card.why.some((w) => /^This game gives no rule-built Short/.test(w.text)), JSON.stringify(card.why));
  assert.ok(!batch.challenges.find((c) => c.deckId === 'draft-bunker')!.why.some((w) => /rule-built/.test(w.text)));
  const ready = readiness(batch);
  assert.equal(ready.challenges.find((c) => c.deckId === 'scale-food')!.ruleBuiltShort, false);
  assert.equal(ready.challenges.find((c) => c.deckId === 'draft-bunker')!.ruleBuiltShort, true);
  assert.ok(ready.lines.includes('1 game gives no rule-built Short.'), ready.lines.join('\n'));
  assert.equal(fetched, 0);
});

test('readiness says what is ready to record, from the challenge\'s own assets and blocks, and a mystery draft gives a rule-built Short as an auction does', async () => {
  const { readiness } = await import('../src/production/showrunner.js');
  const base = prepareChallenge(deckById('marvel-team'), 'directed', research, { cohost: 'gremlin', now: NOW }).challenge;
  const blocked = { ...base, id: 'pc-blocked', blocked: [{ code: 'x', severity: 'block' as const, message: 'Two items sound alike.' }] };
  const missing = { ...base, id: 'pc-missing', assets: [{ state: 'missing' as const, detail: '1 item has no picture and no name card.' }] };
  const mystery = { ...base, id: 'pc-mystery', format: 'mystery-draft' as const, assets: [{ state: 'fallback' as const, detail: '2 items show a name card instead of a picture.' }] };
  const ready = readiness({ challenges: [base, blocked, missing, mystery] }, research);
  assert.deepEqual(ready.challenges.map((c) => [c.challengeId, c.ready, c.pictures]), [[base.id, true, 'ready'], ['pc-blocked', false, 'ready'], ['pc-missing', false, 'missing'], ['pc-mystery', true, 'fallback']]);
  assert.deepEqual(ready.challenges[1]!.blocked, ['Two items sound alike.']);
  assert.equal(ready.challenges[3]!.ruleBuiltShort, true);
  assert.equal(ready.lines[0], 'Ready to record: 2 of 4.');
  assert.ok(ready.lines.some((line) => /^Mystery draft: /.test(line)), 'and the stock lines, with research');
});

test('stock: decks per kind, how many are unplayed, and the days they last at two a day; a played mystery draft is spent', async () => {
  const { stock } = await import('../src/production/showrunner.js');
  const counted = stock(research);
  const mystery = counted.kinds.find((k) => k.kind === 'mystery-draft')!;
  const mysteries = repoDecks.filter((d) => hidesCategory(d)).length;
  assert.equal(mystery.decks, mysteries);
  assert.equal(mystery.unplayed, mysteries - 1, 'mystery-b94d was played');
  assert.equal(mystery.line, `Mystery draft: ${mysteries - 1} unplayed deck${mysteries - 1 === 1 ? '' : 's'}, ${Math.floor((mysteries - 1) / 2)} day${Math.floor((mysteries - 1) / 2) === 1 ? '' : 's'} left at two a day.`);
  const auctions = counted.kinds.find((k) => k.kind === 'blind-auction')!;
  assert.equal(auctions.decks, repoDecks.filter((d) => d.format === 'blind-auction' && !hidesCategory(d)).length);
  assert.equal(counted.decks, repoDecks.length);
  assert.equal(counted.lines.length, counted.kinds.length);
  // A kind with no deck at all is still listed when a new deck can be drafted in it.
  const none = stock({ decks: [deckById('marvel-team')], past: [] });
  assert.equal(none.kinds.find((k) => k.kind === 'who-am-i')!.line, 'Who Am I: 0 unplayed decks, 0 days left at two a day.');
});

test('a day of four: at most two ride this week\'s topics, the rest stand on evergreen themes, no kind more than twice', async () => {
  // Three topics on file this hour, ridden by decks of three kinds: more than two could ride.
  const topics = { ...research, trends: [
    ...research.trends,
    { topic: 'Marvel casts a new Avengers film', what: 'The cast was announced this week.', argued: 'Who should lead it.', things: ['Thor', 'Hulk', 'Iron Man', 'Spider-Man', 'Captain America', 'Black Widow'] },
    { topic: 'Fast food chain price war', what: 'The chains cut prices this week.', argued: 'Who has the best deal.', things: ["McDonald's", 'Taco Bell', "Wendy's", 'Burger King', 'KFC', 'Subway'] },
  ] };
  const riders = repoDecks.filter((d) => trendOf(d, topics.trends));
  assert.ok(new Set(riders.map((d) => d.format)).size >= 3, riders.map((d) => d.id).join(', '));
  const plan = chooseBatch(weighDecks(topics, NOW), 4, topics);
  assert.equal(plan.length, 4);
  const riding = plan.filter(({ deck }) => trendOf(deck, topics.trends));
  assert.equal(riding.length, 2, plan.map((p) => p.deck.id).join(', '));
  const kinds = plan.map(({ deck }) => (hidesCategory(deck) ? 'mystery' : deck.format));
  for (const k of new Set(kinds)) assert.ok(kinds.filter((x) => x === k).length <= 2, kinds.join(', '));
  assert.ok(new Set(kinds).size >= 3, 'spread over the kinds of game');
  // The evergreen themes are said: Marvel is one.
  assert.ok(weighDecks(research, NOW).find((p) => p.deck.id === 'marvel-team')!.reasons.includes('evergreen: marvel'));
  // A mystery draft's theme is its secret: never said.
  assert.ok(weighDecks(research, NOW).filter((p) => hidesCategory(p.deck)).every((p) => !p.reasons.some((r) => r.startsWith('evergreen'))));
});

test('never a deck Joel has played while an unplayed one is left; a replay says so first on its card', async () => {
  // Every deck but two has been played (a session each, an hour ago).
  const fresh = ['who-marvel', 'rank-superpowers'];
  const past = repoDecks.filter((d) => !fresh.includes(d.id) && !hidesCategory(d)).map((d, i) => ({ sessionId: `2026-12-03-10-00-${String(i).padStart(2, '0')}-abcdef`, deckId: d.id, format: d.format, at: `2026-12-03T10:00:${String(i).padStart(2, '0')}Z`, creator: [], cohost: [], shorts: [] }));
  const played = { ...research, past: [...research.past, ...past] };
  const plan = chooseBatch(weighDecks(played, NOW), 4, played);
  assert.equal(plan.length, 4);
  const firstTwo = plan.filter((p) => !p.replay).map((p) => p.deck.id).sort();
  // (The unplayed mystery draft is the third unplayed deck.)
  const unplayed = repoDecks.filter((d) => !played.past.some((p) => p.deckId === d.id)).map((d) => d.id);
  assert.deepEqual(firstTwo, [...unplayed].sort().filter((id) => firstTwo.includes(id)));
  assert.ok(unplayed.every((id) => plan.some((p) => p.deck.id === id)), `every unplayed deck is in: ${plan.map((p) => p.deck.id).join(', ')}`);
  assert.equal(plan.filter((p) => p.replay).length, 4 - unplayed.length);
  const batch = await makeBatch({ now: NOW + 12_000, research: played, count: 4, drafts: 0 });
  const replays = batch.challenges.filter((c) => played.past.some((p) => p.deckId === c.deckId));
  assert.equal(replays.length, 4 - unplayed.length);
  for (const c of replays) assert.match(c.why[0]!.text, /^A replay: you have played this deck before\. Only \d unplayed decks? (?:was|were) left for today's 4 games, so the stock has run out/);
  for (const c of batch.challenges.filter((x) => !replays.includes(x))) assert.ok(!c.why.some((w) => /^A replay/.test(w.text)));
  assert.ok(batch.sources.some((s) => s.name === 'The mix' && /are replays|is a replay/.test(s.detail)));
  assert.equal(fetched, 0);
});

test("Joel's picks lead the batch, in the order he was last shown them, and a played pick drops out", () => {
  const weighed = weighDecks(research, NOW);
  const ids = weighed.filter((p) => !p.blocked && !p.spent && !research.past.some((g) => g.deckId === p.deck.id)).map((p) => p.deck.id);
  assert.ok(ids.length >= 5, ids.join(', '));
  // Five picks; yesterday's list showed three of them in this order.
  const picks = [ids[4]!, ids[3]!, ids[2]!, ids[1]!, ids[0]!];
  const withPicks = { ...research, picked: new Set(picks) };
  const lead = [ids[2]!, 'not-a-deck', ids[4]!, ids[3]!];
  const plan = chooseBatch(weighDecks(withPicks, NOW), 4, withPicks, lead).map((p) => p.deck.id);
  assert.deepEqual(plan.slice(0, 3), [ids[2], ids[4], ids[3]]);
  assert.ok(picks.includes(plan[3]!), 'the fourth is still a pick');
  // One played since: it is no longer a pick to lead with.
  const played = { ...withPicks, past: [...research.past, { sessionId: '2026-12-03-10-00-00-abcdef', deckId: ids[2]!, format: 'blind-ranking', at: '2026-12-03T10:00:00Z', creator: [], cohost: [], shorts: [] }] } as typeof research;
  const after = chooseBatch(weighDecks(played, NOW), 4, played, lead).map((p) => p.deck.id);
  assert.equal(after[0], ids[4]);
  assert.ok(!after.slice(0, 3).includes(ids[2]!));
});
