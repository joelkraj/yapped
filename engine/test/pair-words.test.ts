import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

/**
 * The words that sell the two of them (publish/pair-words.ts): the show is said from the persona's own
 * tagline and never as "a smug AI cohost", the opening card carries the true score going into its own
 * game or nothing, and a reader's stake that says something false about them gives way to the record.
 * Fixtures only; no model is asked.
 */
process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-pair-words-'));
for (const key of ['YAPPED_MOCK_LLM', 'OPENROUTER_API_KEY', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'FAL_KEY']) delete process.env[key];

const { captionContext, cardStake, pairOn, pairStakeOn, showLine, showLineFor, stakeFrom, wordsAtProduce } = await import('../src/publish/pair-words.js');
const { factsBefore, factsOf } = await import('../src/cohost/pair.js');
const { captionPrompt } = await import('../src/posting.js');
const { writePrompt } = await import('../src/episode.js');
const { WHOLE_GAME_ASK } = await import('../src/render/whole-game.js');
type PairRow = import('../src/cohost/pair.js').PairRow;

const names = { creator: 'Joel', cohost: 'Gremlin' };
const row = (sessionId: string, winner: PairRow['winner'], score?: { creator: number; cohost: number }): PairRow => {
  const m = /^(\d{4})-(\d\d)-(\d\d)-(\d\d)-(\d\d)-(\d\d)-/.exec(sessionId)!;
  return { sessionId, at: `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`, deckId: 'bunker', title: 'Bunker', format: 'who-am-i', winner, ...(score ? { score } : {}), why: 'test' };
};
// Joel 2, Gremlin 1 going into the fourth session; the fourth itself Gremlin won.
const rows = [row('2026-12-01-19-00-00-aaaaaa', 'creator', { creator: 3, cohost: 1 }), row('2026-12-02-19-00-00-bbbbbb', 'cohost', { creator: 0, cohost: 2 }), row('2026-12-03-19-00-00-cccccc', 'creator', { creator: 2, cohost: 1 }), row('2026-12-04-19-00-00-dddddd', 'cohost', { creator: 1, cohost: 4 })];
const record = { rows, names };
const FOURTH = '2026-12-04-19-00-00-dddddd';
const NEXT = '2026-12-05-19-00-00-eeeeee';

test('the show is said from the persona file, never as an AI cohost or smug, and for any persona', async () => {
  const gremlin = await showLineFor('gremlin', names);
  assert.match(gremlin, /^Joel plays party games against Gremlin, his AI friend, who hates losing/);
  assert.match(gremlin, /and they argue\.$/);
  const parrot = await showLineFor('squawkbeard', { creator: 'Joel', cohost: 'Squawkbeard' });
  assert.match(parrot, /^Joel plays party games against Squawkbeard, a moth-eaten pirate parrot who is certain every game is rigged/);
  // A persona with no file, and a tagline that says what the show is not.
  assert.equal(await showLineFor('nobody-here', { creator: 'Joel', cohost: 'Nobody' }), 'Joel plays party games against Nobody, his AI friend, and they argue.');
  assert.equal(showLine({ tagline: 'A smug AI cohost.' }, names), 'Joel plays party games against Gremlin, his AI friend, and they argue.');
  // The placeholder a show carries with no name set is not a name.
  assert.match(showLine({}, { creator: 'Me', cohost: 'Gremlin' }), /^A creator plays party games against Gremlin, an AI friend/);

  for (const prompt of [captionPrompt(gremlin), captionPrompt(gremlin, { kind: 'item', title: 'A new phone', source: 'The Verge', itemKind: 'video' }), captionPrompt(parrot), writePrompt(gremlin), writePrompt(parrot)]) {
    assert.doesNotMatch(prompt, /AI cohost/i);
    assert.doesNotMatch(prompt, /smug/i);
  }
  assert.ok(captionPrompt(gremlin).includes(gremlin));
  assert.ok(writePrompt(gremlin).includes(gremlin));
  assert.doesNotMatch(WHOLE_GAME_ASK, /Human vs AI/);
});

test("the opening card says the score going into its own game, never that game's result, and nothing for a test or with the switch off", () => {
  // Going into the fourth session: Joel 2, Gremlin 1. Its own win for Gremlin is not on its card.
  assert.equal(cardStake({ record, sessionId: FOURTH, env: {} }), 'Joel leads 2-1');
  assert.equal(cardStake({ record, sessionId: NEXT, env: {} }), 'Tied 2-2');
  // The same answer whenever it is asked, however many games are played after it.
  assert.equal(cardStake({ record: { rows: [...rows, row('2026-12-09-19-00-00-ffffff', 'cohost', { creator: 0, cohost: 1 })], names }, sessionId: FOURTH, env: {} }), 'Joel leads 2-1');
  assert.equal(cardStake({ record, sessionId: FOURTH, test: true, env: {} }), '');
  assert.equal(cardStake({ record, sessionId: FOURTH, env: { YAPPED_PAIR_STAKE: 'off' } }), '');
  assert.equal(cardStake({ record, sessionId: FOURTH, env: { YAPPED_PAIR: 'off' } }), '');
  assert.equal(cardStake({ record: null, sessionId: FOURTH, env: {} }), '');
  // One game before it is not enough for a line; nor is a creator with no name.
  assert.equal(cardStake({ record, sessionId: '2026-12-02-19-00-00-bbbbbb', env: {} }), '');
  assert.equal(cardStake({ record: { rows, names: { creator: '', cohost: 'Gremlin' } }, sessionId: FOURTH, env: {} }), '');
  assert.equal(pairOn({}), true);
  assert.equal(pairStakeOn({ YAPPED_PAIR: 'OFF' }), false);
  assert.equal(wordsAtProduce({ YAPPED_WORDS_AT_PRODUCE: 'off' }), false);
  assert.equal(wordsAtProduce({}), true);
});

test("a reader's stake that claims what the record does not hold gives way to the record's line", () => {
  const facts = factsBefore(rows, FOURTH, { names });
  assert.equal(stakeFrom('Gremlin 5-0', 'Joel leads 2-1', facts), 'Joel leads 2-1');
  assert.equal(stakeFrom('Gremlin leads', 'Joel leads 2-1', facts), 'Joel leads 2-1');
  assert.equal(stakeFrom('Joel leads 2-1', '', facts), 'Joel leads 2-1');
  assert.equal(stakeFrom('Loser buys pizza', 'Joel leads 2-1', facts), 'Loser buys pizza');
  assert.equal(stakeFrom('', 'Joel leads 2-1', facts), 'Joel leads 2-1');
  assert.equal(stakeFrom(undefined, '', facts), '');
  // With no record to check against, any score is a claim nobody can back.
  assert.equal(stakeFrom('Gremlin 5-0', '', null), '');
  assert.equal(stakeFrom('Winner takes all', '', null), 'Winner takes all');
  // (The facts of every game, not only those before it, hold the fourth game's 4-1 as a game's own score.)
  assert.equal(stakeFrom('Gremlin won 4-1', '', factsOf(rows, { names })), 'Gremlin won 4-1');
});

test('a cut that starts inside a stream item is captioned as a reaction to it; anything else is a game', () => {
  const events = [
    { t: 1, type: 'trace' },
    { t: 10, type: 'item', id: 'phone', kind: 'video', title: 'A new phone', source: 'The Verge', state: 'on' },
    { t: 70, type: 'item', id: 'phone', kind: 'video', title: 'A new phone', source: 'The Verge', state: 'off' },
    { t: 100, type: 'item', id: 'post', kind: 'post', title: 'A post about pizza', source: 'X', state: 'on' },
  ];
  assert.deepEqual(captionContext(events, { cuts: [{ startSec: 20, endSec: 40 }] }), { kind: 'item', title: 'A new phone', source: 'The Verge', itemKind: 'video' });
  assert.deepEqual(captionContext(events, { cuts: [{ startSec: 75, endSec: 90 }] }), { kind: 'game' });
  // An item never put off runs to the end of the recording.
  assert.deepEqual(captionContext(events, { cuts: [{ startSec: 300, endSec: 320 }] }), { kind: 'item', title: 'A post about pizza', source: 'X', itemKind: 'post' });
  assert.deepEqual(captionContext([], { cuts: [{ startSec: 20, endSec: 40 }] }), { kind: 'game' });
  assert.deepEqual(captionContext(events, { cuts: [] }), { kind: 'game' });
});
