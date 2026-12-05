import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { AuctionDeck, Deck, ProductionBrief } from '@yapped/shared';

/**
 * The preproduction brief (production brief, section 4): made from a deck and a preset, by a model when
 * there is one and by plain rules when not, and what each performer is told stays within what they may
 * know. The risk it is tested against: a blind round spoiled before the camera starts, by a briefing
 * that names an item, the hidden category or an answer, whoever wrote it.
 */
process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-brief-'));
const { deckChecks, decksDir } = await import('../src/game/decks.js');
const { applyEdit, briefsDir, creatorView, cueFits, goalAsSaid, listBriefs, loadBrief, makeBrief, plainBrief, saveBrief, sayable } = await import('../src/production/brief.js');
const { leaksIn, publicPhrases } = await import('../src/production/knowledge.js');
const { PRESET_IDS } = await import('../src/production/policy.js');

const NOW = Date.parse('2026-12-04T12:00:00Z');
const decks: Deck[] = fs
  .readdirSync(decksDir)
  .filter((f) => f.endsWith('.json'))
  .map((f) => JSON.parse(fs.readFileSync(path.join(decksDir, f), 'utf8')) as Deck);
const deckOf = (id: string) => decks.find((deck) => deck.id === id)!;
const allPictured = () => true;

const norm = (text: string) => ` ${text.toLowerCase().replace(/['’]s\b/g, '').replace(/[^a-z0-9]+/g, ' ').trim()} `;

/**
 * What a text names that a blind performer may not know, found plainly and apart from knowledge.ts: an
 * item's name or alias, a mystery draft's goal, a top ten's list, a secret number. (What the studio
 * already shows them, the title and the premise, is taken out first.)
 */
function spoils(text: string, deck: Deck): string[] {
  let rest = norm(text);
  for (const phrase of publicPhrases(deck)) rest = rest.split(norm(phrase)).join(' ');
  const found: string[] = [];
  for (const item of deck.items) for (const form of [item.name, ...(item.aliases ?? [])]) if (norm(form).trim().length >= 3 && rest.includes(norm(form))) found.push(form);
  if (deck.format === 'blind-auction' && deck.secret) {
    if (rest.includes(norm(deck.goal))) found.push(deck.goal);
    // The goal's own words: "lift" gives the lift away.
    for (const word of norm(deck.goal).trim().split(' ').filter((w) => w.length >= 5 && !['people', 'things', 'hours', 'bring'].includes(w))) if (rest.includes(` ${word} `)) found.push(word);
  }
  if (deck.format === 'top-ten') for (const list of deck.lists) if (rest.includes(norm(list))) found.push(list);
  if (deck.format === 'guess-number') for (const item of deck.items) if (new RegExp(`(?<![\\d.])${item.value}(?![\\d])`).test(text.replace(/,/g, ''))) found.push(String(item.value));
  return found;
}

test('a plain brief is made for every deck in the repo under every preset, with every part the brief asks for', () => {
  for (const deck of decks) {
    for (const preset of PRESET_IDS) {
      const brief = plainBrief({ deck, preset, cohost: 'gremlin', now: NOW, pictureExists: allPictured });
      const where = `${deck.id} / ${preset}`;
      for (const field of ['promise', 'rule', 'opening', 'ending', 'fallback'] as const) assert.ok(brief[field].trim(), `${where}: ${field}`);
      assert.equal(brief.items.length, deck.items.length, where);
      assert.ok(brief.items.every((item) => Array.isArray(item.aliases)), where);
      assert.ok(brief.opportunities.length > 0, where);
      for (const o of brief.opportunities) {
        assert.ok(['spend-over', 'claim-contradicted', 'item', 'disagreement', 'quiet', 'phase'].includes(o.when.kind), `${where}: ${o.when.kind}`);
        if (o.cue) assert.ok(cueFits(o.cue), `${where}: "${o.cue}"`);
        assert.ok(o.why.trim(), where);
      }
      assert.ok(brief.deliverables.length > 0, where);
      assert.equal(brief.prep.readerLinesCached, null, 'not known until the session makes the lines');
      assert.ok(Array.isArray(brief.checks), where);
      assert.equal(brief.madeBy, 'plain');
      // A seeded order is drawn at Start; a curated one is planned now and committed later.
      if (brief.policy.reveal === 'seeded') assert.deepEqual(brief.order, { source: 'seeded', ids: [] }, where);
      else {
        assert.equal(brief.order.source, 'curated');
        assert.equal(brief.order.committedAt, undefined, `${where}: planned, not yet committed`);
        assert.ok(brief.order.ids.length > 0, where);
      }
      assert.ok(brief.briefing.creator.trim(), `${where}: the creator is always told something`);
      // A blind cohost is told nothing beyond the game's own rules, exactly as before.
      if (brief.policy.knowledge.cohost === 'blind') assert.equal(brief.briefing.cohost, '', where);
      else assert.ok(brief.briefing.cohost.trim(), where);
    }
  }
});

test('a blind or outline briefing never names an item, a hidden category or an answer, on any deck in the repo', () => {
  let checked = 0;
  for (const deck of decks) {
    for (const preset of PRESET_IDS) {
      const brief = plainBrief({ deck, preset, cohost: 'gremlin', now: NOW, pictureExists: allPictured });
      for (const who of ['creator', 'cohost'] as const) {
        const level = brief.policy.knowledge[who];
        if (level !== 'blind' && level !== 'outline') continue;
        checked += 1;
        assert.deepEqual(spoils(brief.briefing[who], deck), [], `${deck.id} / ${preset} / ${who}: ${brief.briefing[who]}`);
        assert.deepEqual(leaksIn(brief.briefing[who], deck, level), [], `${deck.id} / ${preset} / ${who}`);
      }
    }
  }
  assert.ok(checked >= decks.length * 4);
});

test('a coached creator is told the lineup; a coached cohost is never told it', () => {
  const deck = deckOf('draft-bunker') as AuctionDeck;
  const brief = plainBrief({ deck, preset: 'planned-entertainment', cohost: 'gremlin', now: NOW, pictureExists: allPictured });
  const first = deck.items.find((item) => item.id === brief.order.ids[0])!.name;
  assert.match(brief.briefing.creator, new RegExp(`The items, in order: ${first.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.match(brief.briefing.creator, /Nothing here is decided/);
  assert.deepEqual(spoils(brief.briefing.cohost, deck), [], 'a voice that knows what is coming is apt to say it before the reader does');
  assert.match(brief.briefing.cohost, /PLANNED BIT, NOT A BLIND GAME/);
});

/** A model that puts every secret it was shown into every field it writes. */
function hostile(deck: Deck) {
  const names = deck.items.map((item) => item.name);
  const secret = deck.format === 'blind-auction' ? deck.goal : deck.format === 'top-ten' ? deck.lists[0]! : deck.format === 'guess-number' ? `the answer is ${deck.items[0]!.value}` : names[0]!;
  const all = `${secret}. ${names.join(', ')}.`;
  return {
    name: 'hostile model',
    write: async () =>
      JSON.stringify({
        promise: `Everyone wants ${names[0]}: ${all}`,
        rule: `Bid on ${names[1]} first. ${all}`,
        opening: `Open on ${names[0]}, which is perfect for ${secret}.`,
        ending: `${names[0]} wins.`,
        fallback: `Bring up ${names[2]}.`,
        opportunities: deck.items.slice(0, 4).map((item, i) => ({
          id: item.name,
          when: i % 2 ? { kind: 'item', itemId: item.id } : { kind: 'disagreement' },
          cue: `Push ${item.name} hard now`.split(' ').slice(0, 7).join(' '),
          cohost: `Say ${item.name} is perfect for ${secret}.`,
          why: `${item.name} is the key to ${secret}.`,
        })),
        items: deck.items.map((item) => ({ id: item.id, say: item.name, aliases: [secret] })),
        positions: { creator: `Defend ${names[0]} for ${secret}.`, cohost: `Hate ${names[1]}.` },
      }),
  };
}

test('a model that stuffs the items and the hidden category into every field still gives nothing away to a blind or outline performer', async () => {
  for (const deck of decks) {
    for (const preset of PRESET_IDS) {
      const brief = await makeBrief({ deck, preset, cohost: 'gremlin', now: NOW, pictureExists: allPictured }, hostile(deck));
      assert.equal(brief.madeBy, 'hostile model');
      // (Its words did go into the producer's plan: it is what each performer is told that keeps them out.)
      assert.match(brief.promise, /^Everyone wants/);
      for (const who of ['creator', 'cohost'] as const) {
        const level = brief.policy.knowledge[who];
        if (level !== 'blind' && level !== 'outline') continue;
        assert.deepEqual(spoils(brief.briefing[who], deck), [], `${deck.id} / ${preset} / ${who}: ${brief.briefing[who]}`);
      }
      // What the studio shows a creator who may not know the items: no item, no order, no seed, and no names in the checks.
      if (brief.policy.knowledge.creator === 'blind' || brief.policy.knowledge.creator === 'outline') {
        const view = creatorView(brief, deck);
        assert.deepEqual(view.items, []);
        assert.deepEqual(view.order.ids, []);
        assert.equal(view.order.seed, undefined);
        assert.ok(view.opportunities.every((o) => o.when.kind !== 'item'));
        // (Its id, deck id, date and cue timings are the brief's own, not the deck's: a "12" in a date is no secret age.)
        const shown = JSON.stringify({ ...view, id: '', deckId: '', createdAt: '', policy: null });
        assert.deepEqual(spoils(shown, deck), [], `${deck.id} / ${preset}: the creator's view`);
      }
    }
  }
});

test('a model that fails, says nothing usable, or breaks a rule leaves the plain brief in its place', async () => {
  const deck = deckOf('draft-bunker') as AuctionDeck;
  const input = { deck, preset: 'produced-challenge', cohost: 'gremlin', now: NOW, pictureExists: allPictured, id: 'fixed-id' };
  const plain = plainBrief(input);
  for (const [name, write] of [
    ['a model that throws', async () => Promise.reject(new Error('down'))],
    ['a model with nothing to say', async () => null],
    ['a model that chats', async () => 'Sure! Here is a fun plan for your show.'],
    ['a model that cuts off', async () => '{"promise": "Build the best'],
  ] as const) {
    const brief = await makeBrief(input, { name, write });
    assert.equal(brief.madeBy, `plain (${name} gave no usable brief)`);
    assert.equal(brief.promise, plain.promise);
    assert.deepEqual(brief.order, plain.order);
  }
  // A good answer is taken where it keeps the rules, and dropped where it does not.
  const brief = await makeBrief(input, {
    name: 'model test',
    write: async () =>
      JSON.stringify({
        promise: 'Two players build a bunker with twenty dollars.',
        opportunities: [
          { id: 'big', when: { kind: 'spend-over', player: 'creator', amount: 8 }, cue: 'Ask what that buys him', why: 'A big spend is a choice.' },
          { id: 'long', when: { kind: 'disagreement' }, cue: 'Make him explain in detail exactly why he thinks that', why: 'Too long for a monitor.' },
          { id: 'mood', when: { kind: 'feels-sad' }, cue: 'Make him cry now', why: 'Nothing observable.' },
          { id: 'rich', when: { kind: 'spend-over', player: 'creator', amount: 500 }, cue: 'Ask what that buys him', why: 'More than the budget.' },
        ],
        order: ['not-an-item'],
      }),
  });
  assert.equal(brief.madeBy, 'model test');
  assert.equal(brief.promise, 'Two players build a bunker with twenty dollars.');
  assert.deepEqual(brief.opportunities.map((o) => o.id), ['big']);
  assert.deepEqual(brief.order, plain.order, 'an order that is not whole is not taken');
});

test('cues are three to seven words, and names are given a way to be said', () => {
  assert.equal(cueFits('Ask what he is thinking'), true);
  assert.equal(cueFits('Go'), false);
  assert.equal(cueFits('Make him explain in detail exactly why he thinks that'), false);
  assert.equal(sayable('Grand Theft Auto VI'), 'Grand Theft Auto six');
  assert.equal(sayable('Mac & Cheese'), 'Mac and Cheese');
  assert.equal(sayable('Shrek'), undefined);
  const brief = plainBrief({ deck: deckOf('rank-gta-games-9269'), preset: 'blind-challenge', cohost: 'gremlin', now: NOW, pictureExists: allPictured });
  const six = brief.items.find((item) => item.id === 'grand-theft-auto-vi')!;
  assert.equal(six.say, 'Grand Theft Auto six');
  assert.ok(six.aliases.includes('GTA 6'), 'the deck\'s own aliases are kept');
});

test('an edit is checked: a briefing that tells a blind creator an item is refused without naming it', () => {
  const deck = deckOf('mystery-7c2e') as AuctionDeck;
  const brief = plainBrief({ deck, preset: 'produced-challenge', cohost: 'gremlin', now: NOW, pictureExists: allPictured });
  assert.throws(
    () => applyEdit(brief, { briefing: { creator: 'Watch out for Shrek in the middle.' } }, deck),
    (err: Error) => /would tell the creator an item, and you go in outline/.test(err.message) && !/shrek/i.test(err.message),
  );
  const parents = deckOf('mystery-b94d') as AuctionDeck;
  const other = plainBrief({ deck: parents, preset: 'produced-challenge', cohost: 'gremlin', now: NOW, pictureExists: allPictured });
  assert.throws(() => applyEdit(other, { briefing: { creator: 'Think about what would impress the parents.' } }, parents), /would tell the creator the hidden category/);
  const fine = applyEdit(brief, { briefing: { creator: 'Spend early, and say why.' }, title: 'Friday mystery' }, deck);
  assert.equal(fine.briefing.creator, 'Spend early, and say why.');
  assert.equal(fine.title, 'Friday mystery');
  assert.throws(() => applyEdit(brief, { opportunities: [{ id: 'x', when: { kind: 'quiet', ms: 20_000 }, cue: 'Go', why: 'Short.' }] }, deck), /three to seven words/);
  assert.throws(() => applyEdit(brief, { opportunities: [{ id: 'x', when: { kind: 'vibes' } as never, why: 'None.' }] }, deck), /cannot be observed/);
  assert.throws(() => applyEdit(brief, { promise: '   ' }, deck), /cannot be empty/);
  // Changing how the order is chosen starts it again: a seeded deal is drawn at Start.
  const policy = { ...brief.policy, reveal: 'seeded' as const };
  const reseeded = applyEdit(brief, { policy }, deck);
  assert.deepEqual(reseeded.order, { source: 'seeded', ids: [] });
  // A coached creator may be told anything.
  const planned = plainBrief({ deck, preset: 'planned-entertainment', cohost: 'gremlin', now: NOW, pictureExists: allPictured });
  assert.equal(applyEdit(planned, { briefing: { creator: 'Shrek comes up third.' } }, deck).briefing.creator, 'Shrek comes up third.');
});

test('an edit made from the creator view never writes over what was kept from them', () => {
  // A producer's plan for an outline creator, with sentences that name an item (as a model writes them).
  const deck = deckOf('mystery-7c2e') as AuctionDeck;
  const made = plainBrief({ deck, preset: 'produced-challenge', cohost: 'gremlin', now: NOW, pictureExists: allPictured });
  const brief: ProductionBrief = { ...made, promise: 'A draft where the goal stays hidden. Shrek turns up in the middle.', opening: 'Shrek turns up in the middle.' };
  const shown = creatorView(brief, deck);
  assert.equal(shown.view, 'creator');
  assert.doesNotMatch(shown.promise, /shrek/i);
  assert.equal(shown.opening, '', 'all of the opening was kept from them');
  // The studio's old save sent the whole view back: an unchanged field comes back as shown, and only
  // the field they changed is written. The producer's text stays whole.
  const saved = applyEdit(brief, { promise: shown.promise, opening: shown.opening, ending: 'Whoever spent least wins.' }, deck, { view: 'creator' });
  assert.equal(saved.promise, brief.promise);
  assert.equal(saved.opening, brief.opening, 'an emptied field no longer stops the save, or empties the plan');
  assert.equal(saved.ending, 'Whoever spent least wins.');
  // Rewriting a field they were shown cut down would replace text they never saw: refused, without naming it.
  assert.throws(
    () => applyEdit(brief, { promise: 'A quick draft.' }, deck, { view: 'creator' }),
    (err: Error) => /kept from you/.test(err.message) && !/shrek/i.test(err.message),
  );
  // A field nothing was kept from is theirs to change; and from the full view, everything is.
  assert.equal(applyEdit(brief, { rule: 'Twenty dollars each, no going over.' }, deck, { view: 'creator' }).rule, 'Twenty dollars each, no going over.');
  assert.equal(applyEdit(brief, { promise: 'A quick draft.' }, deck, { view: 'full' }).promise, 'A quick draft.');
  // A coached creator sees it all, so their edit is an edit.
  const planned = { ...plainBrief({ deck, preset: 'planned-entertainment', cohost: 'gremlin', now: NOW, pictureExists: allPictured }), promise: brief.promise };
  assert.equal(applyEdit(planned, { promise: 'A quick draft.' }, deck, { view: 'creator' }).promise, 'A quick draft.');
});

test('briefs are kept under projects/_briefs, read back whole, listed newest first and refused by an unknown id', async () => {
  const deck = deckOf('rank-fast-food');
  const older = await saveBrief(plainBrief({ deck, preset: 'produced-challenge', cohost: 'gremlin', now: NOW - 60_000, pictureExists: allPictured }));
  const newer = await saveBrief(plainBrief({ deck, preset: 'blind-challenge', cohost: 'gremlin', now: NOW, pictureExists: allPictured }));
  assert.ok(fs.existsSync(path.join(briefsDir(), `${older.id}.json`)));
  assert.equal(path.dirname(briefsDir()), process.env.YAPPED_PROJECTS);
  assert.deepEqual(await loadBrief(older.id), older);
  const listed = (await listBriefs()).filter((b) => [older.id, newer.id].includes(b.id));
  assert.deepEqual(listed.map((b) => b.id), [newer.id, older.id]);
  assert.equal(listed[1]!.committed, false, 'a curated order not yet committed');
  assert.equal(listed[0]!.committed, true, 'a seeded one has nothing to commit');
  await assert.rejects(loadBrief('no-such-brief'), /Unknown brief/);
  await assert.rejects(loadBrief('../../etc/passwd'), /Unknown brief/);
  // Nothing half-written is left behind.
  assert.deepEqual(fs.readdirSync(briefsDir()).filter((f) => f.endsWith('.part')), []);
});

test('the creator\'s view of a coached brief is the whole of it; a blind one has the redacted checks', () => {
  const deck = deckOf('dream-pizza');
  const planned = plainBrief({ deck, preset: 'planned-entertainment', cohost: 'gremlin', now: NOW, pictureExists: () => false });
  assert.equal(creatorView(planned, deck).view, 'full');
  assert.equal(creatorView(planned, deck).items.length, deck.items.length);
  const produced: ProductionBrief = plainBrief({ deck, preset: 'produced-challenge', cohost: 'gremlin', now: NOW, pictureExists: () => false });
  const view = creatorView(produced, deck);
  assert.equal(view.view, 'creator');
  assert.equal(view.itemCount, deck.items.length);
  assert.ok(view.checks.some((c) => c.severity === 'block'));
  assert.ok(view.checks.every((c) => !c.itemIds));
  assert.deepEqual(view.prep.picturesMissing, []);
});

test('a produced auction\'s premise is said in one breath, and only a premise that is long as said is flagged', () => {
  // The deck writer's goals end on "against the other lineup": every auction is two lineups, so it goes unsaid.
  assert.equal(goalAsSaid('the GTA protagonist lineup that would win a heist against the other lineup'), 'the GTA protagonist lineup that would win a heist');
  assert.equal(goalAsSaid("the 007 production that would make the best Bond movie, beating the other lineup's"), 'the 007 production that would make the best Bond movie');
  assert.equal(goalAsSaid('the pizza people would actually want to eat'), 'the pizza people would actually want to eat');
  // Where beating or going over the other lineup is the goal's own verb, the goal is said whole: never "the squad that".
  for (const goal of ['the Premier League side that would beat the other lineup', 'the squad that beats the other team', 'the crew that would win over the other side', 'the team you would pick over the other player']) {
    assert.equal(goalAsSaid(goal), goal, goal);
  }
  // A comma tail goes; a cut that would leave the clause hanging does not.
  assert.equal(goalAsSaid('the band that would sell out a stadium, over the other lineup'), 'the band that would sell out a stadium');
  assert.equal(goalAsSaid('the crew that would win a heist versus the other team'), 'the crew that would win a heist');
  assert.equal(goalAsSaid('the side you would bet on against the other side'), 'the side you would bet on');
  assert.equal(goalAsSaid('the five you would want to face against the other lineup'), 'the five you would want to face');
  // Every screen weighs the premise the same way: the deck's own checks (HQ, Learning) agree with the brief's.
  for (const deck of decks.filter((d): d is AuctionDeck => d.format === 'blind-auction')) {
    assert.ok(!deckChecks(deck, { pictureExists: allPictured }).some((c) => c.code === 'long-premise'), deck.id);
  }
  for (const deck of decks.filter((d): d is AuctionDeck => d.format === 'blind-auction')) {
    for (const preset of ['produced-challenge', 'blind-challenge', 'planned-entertainment']) {
      const brief = plainBrief({ deck, preset, cohost: 'gremlin', now: NOW, pictureExists: allPictured });
      assert.ok(!brief.checks.some((c) => c.code === 'long-premise'), `${deck.id} ${preset}: ${brief.checks.find((c) => c.code === 'long-premise')?.message}`);
      // "A $20 draft: ..." the way the reference channels title the game ("Muted $20 Draft"), not the old run-on.
      assert.match(brief.promise, new RegExp(`^A \\$${deck.budget} (?:draft|auction)\\b`), deck.id);
      assert.doesNotMatch(brief.promise, /other lineup|one bid at a time/, deck.id);
    }
  }
  // A goal that is long even as said is still worth a look, quoting the words that are said.
  const long: AuctionDeck = { ...(deckOf('marvel-team') as AuctionDeck), id: 'long-goal', goal: 'the strongest lineup to survive the first winter of a long nuclear war in a bunker under a city, against the other lineup' };
  const flagged = plainBrief({ deck: long, preset: 'produced-challenge', cohost: 'gremlin', now: NOW, pictureExists: allPictured }).checks.find((c) => c.code === 'long-premise');
  assert.equal(flagged?.severity, 'warn');
  assert.match(flagged!.message, /^"the strongest lineup to survive .* under a city" takes too long/);
  assert.doesNotMatch(flagged!.message, /other lineup/);
});
