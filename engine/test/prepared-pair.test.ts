import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Deck, PreparedStyle } from '@yapped/shared';

/**
 * The pair record in a prepared challenge (production/prepared.ts): the score as the first callback, who
 * won the last game on the same deck, the stake, a rematch hook checked against the record, and the
 * producer's hints for the Short. With no record every line is what it was before there was one: a
 * snapshot of that output is kept in fixtures/prepared-pair-before.json (written by the code before the
 * record was read, with PREPARED_PAIR_SNAPSHOT=write). Nothing here leaves the machine.
 */
const projects = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-prepared-pair-'));
process.env.YAPPED_PROJECTS = projects;
globalThis.fetch = (async () => {
  throw new Error('no network in a test');
}) as typeof fetch;

const { emptyResearch } = await import('../src/production/research.js');
const { prepareChallenge, creatorChallenge } = await import('../src/production/prepared.js');
const { decksDir } = await import('../src/game/decks.js');
const { factsOf, checkPairClaims, rowOf, ruled } = await import('../src/cohost/pair.js');
const { hidesCategory } = await import('../src/production/knowledge.js');

const NOW = Date.parse('2026-12-09T15:00:00Z');
const deck = (id: string) => JSON.parse(fs.readFileSync(path.join(decksDir, `${id}.json`), 'utf8')) as Deck;
const DECKS: [string, PreparedStyle][] = [
  ['marvel-team', 'directed'],
  ['marvel-team', 'semi-scripted'],
  ['rank-fast-food', 'directed'],
  ['mystery-b94d', 'authentic'],
  ['who-marvel', 'authentic'],
  ['scale-food', 'directed'],
];
const NAMES = { creator: 'Joel', cohost: 'Gremlin' };

/** What this computer knows apart from the record: two past games and one running bit. */
function baseResearch() {
  const research = emptyResearch(NOW);
  research.decks = DECKS.map(([id]) => deck(id)).filter((d, i, all) => all.findIndex((x) => x.id === d.id) === i);
  research.past = [
    { sessionId: '2026-12-01-20-00-00-ffffff', deckId: 'marvel-team', format: 'blind-auction', at: '2026-12-01T20:00:00Z', creator: [{ item: 'Iron Man', price: 6 }], cohost: [{ item: 'Thor', price: 9 }], shorts: [] },
    { sessionId: '2026-12-02-19-00-00-bbbbbb', deckId: 'rank-fast-food', format: 'blind-ranking', at: '2026-12-02T19:00:00Z', creator: [{ item: 'Taco Bell' }], cohost: [{ item: 'Wendy\'s' }], shorts: [] },
  ];
  research.bits = [{ kind: 'running-bit', text: 'Joel overpaid $14 for the pizza guy in the auction, and you tease him about paying that much.', at: '2026-11-21T00:00:00Z' }];
  return research;
}

const prep = (research: ReturnType<typeof baseResearch>, [id, style]: [string, PreparedStyle]) =>
  prepareChallenge(deck(id), style, research, { cohost: 'gremlin', now: NOW, id: `snap-${id}-${style}`, pictureExists: () => true });

/** A record: Joel won the auction 2 games to Gremlin's 1, one disputed. */
function record(opts: { stake?: string } = {}) {
  const game = (sessionId: string, deckId: string, format: string, entry: Record<string, unknown>) => rowOf({ sessionId, at: `${sessionId.slice(0, 10)}T${sessionId.slice(11, 19).replace(/-/g, ':')}Z`, deckId, title: deckId, format, entry: { phase: 'finished', ...entry } })!;
  const rows = [
    game('2026-11-28-19-00-00-cccccc', 'who-marvel', 'who-am-i', { score: { creator: 1, cohost: 0 } }),
    game('2026-11-29-19-00-00-dddddd', 'scale-food', 'scale-battle', { score: { creator: 3, cohost: 1 } }),
    game('2026-11-30-19-00-00-eeeeee', 'mystery-b94d', 'blind-auction', { verdict: 'open' }),
    game('2026-12-01-19-00-00-aaaaaa', 'marvel-team', 'blind-auction', { verdict: 'claimed' }),
    // (An auction is won by its call: Gremlin claimed this one, and Joel ruled it Gremlin's.)
    ruled(game('2026-12-01-20-00-00-ffffff', 'marvel-team', 'blind-auction', { verdict: 'claimed' }), 'cohost'),
  ];
  // (The first marvel-team game is the disputed one; the second, the last on that deck, Gremlin won.)
  return factsOf(rows, { names: NAMES, ...(opts.stake ? { stake: { text: opts.stake, setAt: '2026-12-09T10:00:00Z' } } : {}) });
}

const SNAPSHOT = fileURLToPath(new URL('./fixtures/prepared-pair-before.json', import.meta.url));

if (process.env.PREPARED_PAIR_SNAPSHOT === 'write') {
  const out = Object.fromEntries(DECKS.map((pair) => {
    const { challenge } = prep(baseResearch(), pair);
    return [`${pair[0]} ${pair[1]}`, { callbacks: challenge.plan.callbacks, hooks: challenge.hooks, briefing: challenge.briefing }];
  }));
  fs.writeFileSync(SNAPSHOT, `${JSON.stringify(out, null, 2)}\n`);
}

const before = JSON.parse(fs.readFileSync(SNAPSHOT, 'utf8')) as Record<string, { callbacks: string[]; hooks: string[]; briefing: { creator: string; cohost: string } }>;

/** The briefings without the viral playbook's moves (production-plays.test.ts checks those), as the record left them. */
const noPlays = (b: { creator: string; cohost: string }) => ({
  creator: b.creator.replace(/ ?Your play for the clip: .*$/, ''),
  cohost: b.cohost.replace(/ ?YOUR PLAY FOR THE CLIP .*ask who is right\.$/, ''),
});

test('with no pair record the callbacks, hooks and briefings are what they were before the record was read', () => {
  for (const pair of DECKS) {
    const { challenge } = prep(baseResearch(), pair);
    const was = before[`${pair[0]} ${pair[1]}`]!;
    assert.deepEqual(challenge.plan.callbacks, was.callbacks, `${pair.join(' ')} callbacks`);
    assert.deepEqual(challenge.hooks, was.hooks, `${pair.join(' ')} hooks`);
    assert.deepEqual(noPlays(challenge.briefing), noPlays(was.briefing), `${pair.join(' ')} briefing`);
  }
});

test('with a record of Joel 2, Gremlin 1 and 1 disputed, the first callback states those numbers, as the record says them', () => {
  const research = { ...baseResearch(), pair: record() };
  assert.deepEqual([research.pair.score.creator, research.pair.score.cohost, research.pair.score.disputed], [2, 1, 1]);
  for (const pair of DECKS) {
    const { challenge } = prep(research, pair);
    const first = challenge.plan.callbacks[0]!;
    assert.match(first, /Joel has won 2 and Gremlin 1/, `${pair.join(' ')}: ${first}`);
    assert.match(first, /1 more game is disputed/, first);
    assert.deepEqual(checkPairClaims(first, research.pair), [], first);
    assert.ok(challenge.plan.callbacks.length <= 5, `${pair.join(' ')}: ${challenge.plan.callbacks.length} lines`);
  }
});

test('the same deck\'s last game says who won it, a rematch hook names it truthfully, and the stake is on the line', () => {
  const research = { ...baseResearch(), pair: record({ stake: 'Loser wears the hat' }) };
  const { challenge } = prep(research, ['marvel-team', 'directed']);
  assert.ok(challenge.plan.callbacks.some((line) => /^Last time on this deck \(2026-12-01\): .+ Gremlin won, ruled on afterwards\.$/.test(line)), challenge.plan.callbacks.join('\n'));
  assert.ok(challenge.plan.callbacks.includes('On the line today: Loser wears the hat.'), challenge.plan.callbacks.join('\n'));
  assert.ok(challenge.plan.callbacks.length <= 5);
  // The rematch hook leads, true by the record of that deck; the rest are the hooks it had before.
  assert.equal(challenge.hooks[0], 'Rematch: Gremlin took the last one.');
  assert.deepEqual(checkPairClaims(challenge.hooks[0]!, research.pair, NAMES, { deckId: 'marvel-team' }), []);
  assert.deepEqual(challenge.hooks.slice(1), before['marvel-team directed']!.hooks);
  // The briefings carry the record: plainly for Joel, to a coached Gremlin as "you"; a blind one is told nothing here.
  assert.ok(noPlays(challenge.briefing).creator.endsWith('The record between you and Gremlin: Joel 2, Gremlin 1, 1 disputed (from 5 recorded games). On the line today: Loser wears the hat.'), challenge.briefing.creator);
  assert.ok(challenge.briefing.creator.startsWith(noPlays(before['marvel-team directed']!.briefing).creator));
  assert.equal(noPlays(challenge.briefing).cohost, '');
  const coached = prep(research, ['marvel-team', 'semi-scripted']).challenge;
  assert.ok(coached.briefing.cohost.startsWith(noPlays(before['marvel-team semi-scripted']!.briefing).cohost), coached.briefing.cohost);
  assert.match(coached.briefing.cohost, /Your record against Joel, from the recordings only: Joel has won 2 and you 1\./);
  assert.match(noPlays(coached.briefing).cohost, /You are behind: you want this one back, and it stings\.$/);
  // A deck never played has no rematch hook: its hooks are as before.
  const ranking = prep(research, ['rank-fast-food', 'directed']).challenge;
  assert.deepEqual(ranking.hooks, before['rank-fast-food directed']!.hooks, 'its last game was a ranking, which has no winner');
});

test('a mystery draft gets no line that could name its category: no rematch, no line about its deck, only the score and the stake', () => {
  const research = { ...baseResearch(), pair: record({ stake: 'Loser wears the hat' }) };
  const mystery = deck('mystery-b94d');
  assert.ok(hidesCategory(mystery));
  const was = before['mystery-b94d authentic']!;
  const { challenge } = prep(research, ['mystery-b94d', 'authentic']);
  // Its hooks are untouched; its callbacks are the score and the stake in front of what it had.
  assert.deepEqual(challenge.hooks, was.hooks);
  const score = challenge.plan.callbacks[0]!;
  assert.match(score, /Joel has won 2 and Gremlin 1/);
  assert.deepEqual(challenge.plan.callbacks, [score, 'On the line today: Loser wears the hat.', ...was.callbacks].slice(0, 5));
  const goalWords = mystery.goal.toLowerCase().split(/\W+/).filter((w) => w.length > 4);
  for (const line of [score, challenge.plan.callbacks[1]!]) for (const word of goalWords) assert.ok(!line.toLowerCase().includes(word), `"${word}" in "${line}"`);
  // The blind cohost is told nothing in its brief, record or not (the session gives it the record).
  assert.equal(noPlays(challenge.briefing).cohost, '');
  // Played before, with a result on the record: still no rematch and no result on the line about its deck.
  research.past.push({ sessionId: '2026-11-30-19-00-00-eeeeee', deckId: 'mystery-b94d', format: 'blind-auction', at: '2026-11-30T19:00:00Z', creator: [{ item: 'A clean shirt', price: 8 }], cohost: [{ item: 'A samurai sword', price: 2 }], shorts: [] });
  const won = { ...research, pair: { ...research.pair, rows: research.pair.rows.map((row) => (row.deckId === 'mystery-b94d' ? { ...row, winner: 'cohost' as const, score: { creator: 0, cohost: 1 } } : row)) } };
  const again = prep(won, ['mystery-b94d', 'authentic']).challenge;
  assert.ok(!again.hooks.some((h) => /^Rematch/.test(h)), again.hooks.join(' | '));
  assert.ok(again.plan.callbacks.some((line) => line === 'Last time on this deck (2026-11-30): Joel ended with A clean shirt; Gremlin with A samurai sword.'), again.plan.callbacks.join(' | '));
});

test('never more than five callbacks, with the score, the stake, the same deck and every running bit wanting a line', () => {
  const research = { ...baseResearch(), pair: record({ stake: 'Loser wears the hat' }) };
  research.bits = Array.from({ length: 6 }, (_, i) => ({ kind: 'running-bit', text: `You keep bringing up auction bid number ${i + 1}.`, at: `2026-11-2${i}T00:00:00Z` }));
  for (const pair of DECKS) assert.ok(prep(research, pair).challenge.plan.callbacks.length <= 5, pair.join(' '));
});

test('every challenge carries the producer\'s hints: a hook, the heat, the payoff, what Gremlin will needle Joel about, and the likely clips', () => {
  const research = { ...baseResearch(), pair: record() };
  for (const pair of DECKS) {
    const { challenge } = prep(research, pair);
    const where = pair.join(' ');
    assert.ok(challenge.hooks.length >= 1, `${where}: a hook for the first two seconds`);
    assert.ok(challenge.plan.talkingPoints.some((t) => /^Bring the heat on /.test(t)), `${where}: ${challenge.plan.talkingPoints.join(' | ')}`);
    assert.ok(challenge.plan.talkingPoints.some((t) => /^Payoff to land: /.test(t)), `${where}: payoff`);
    assert.ok(challenge.plan.talkingPoints.some((t) => /^Gremlin will needle Joel about /.test(t)), `${where}: needle`);
    assert.ok(challenge.plan.clipBets.length >= 1 && /^Likely Short: /.test(challenge.plan.clipBets[0]!), `${where}: likely clips`);
    for (const line of challenge.plan.talkingPoints) assert.deepEqual(checkPairClaims(line, research.pair), [], `${where}: ${line}`);
  }
  // Gremlin behind: the needle is about the game, the record said as it stands. Ahead: the record itself.
  const behind = prep(research, ['who-marvel', 'authentic']).challenge;
  assert.ok(behind.plan.talkingPoints.includes('Gremlin will needle Joel about this game, not the record, since Gremlin is behind: Joel 2, Gremlin 1, 1 disputed (from 5 recorded games).'), behind.plan.talkingPoints.join(' | '));
  const ahead = { ...baseResearch(), pair: factsOf(record().rows.map((row) => (row.winner === 'creator' ? { ...row, winner: 'cohost' as const, score: { creator: 0, cohost: 1 } } : row)), { names: NAMES }) };
  const needled = prep(ahead, ['who-marvel', 'authentic']).challenge.plan.talkingPoints.find((t) => /^Gremlin will needle/.test(t))!;
  assert.equal(needled, 'Gremlin will needle Joel about the record: Gremlin 3, Joel 0, 1 disputed (from 5 recorded games).');
  // No record and no past price: the needle is about the game itself.
  const plain = prep(baseResearch(), ['who-marvel', 'authentic']).challenge.plan.talkingPoints.find((t) => /^Gremlin will needle/.test(t));
  assert.equal(plain, 'Gremlin will needle Joel about how many questions he needs.');
});
