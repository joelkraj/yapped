import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { AuctionDeck, Deck, GameState, LiveEvent, Proposal } from '@yapped/shared';

/**
 * The cohost's show story and the bounds on what it is handed (brief 5.2, 11.2, and the acceptance case
 * "cue or memory contains a hidden answer"): a story that survives a segment change without the
 * transcript, stays a size however long the show runs, never carries a count of views or a push to
 * escalate, and never hands a blind cohost what the next game is about to deal. And the memory desk's own
 * summary, which is written by a model from what was said, filtered the way its rows are.
 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-story-'));
process.env.YAPPED_PROJECTS = root;
const { createStoryKeeper, emptyStory, storyText, STORY_SIZES, sanitiseStory } = await import('../src/cohost/story.js');
const { CONTEXT_CHARS, contextBlock, playsToTheCount, withoutTheCount } = await import('../src/cohost/context.js');
const { loadShowStory, saveShowStory, storyFile } = await import('../src/production/story-store.js');
const { createDirection, checkProposal } = await import('../src/production/direction.js');
const { createLedger, LEDGER_KEPT } = await import('../src/production/ledger.js');
const { plainBrief } = await import('../src/production/brief.js');
const { MemoryDesk } = await import('../src/cohost/memory.js');
const { deckSeal } = await import('../src/live/socket.js');
const { decksDir } = await import('../src/game/decks.js');
type Game = import('../src/game/game.js').Game;
type ShowStory = import('../src/cohost/story.js').ShowStory;

const deckOf = <D extends Deck = Deck>(id: string): D => JSON.parse(fs.readFileSync(path.join(decksDir, `${id}.json`), 'utf8')) as D;
const IN_LAWS = deckOf<AuctionDeck>('mystery-b94d');
const LIFT = deckOf<AuctionDeck>('mystery-7c2e');
const names = { creator: 'Joel', cohost: 'Gremlin' };

/** The three summaries the memory desk wrote in the long talk session of 2026-11-17 (_live-logs/2026-11-17T05-20-09-992Z.jsonl), as written. */
const SUMMARIES_17_NOV = [
  'Joel kicked off by defending pineapple on pizza and calling hot dogs sandwiches—both Gremlin vehemently rejects. They’ve debated superhero movies and human versus AI dominance. Currently, Joel is ranking pets while Gremlin mocks his "sad" breakfast choices and questionable logic. The ongoing bet remains whether humans can beat AI at chess, which Gremlin considers a delusional stance. Gremlin is clearly winning the argument through constant, biting mockery.',
  'Joel is ranking pets after defending pineapple pizza and hot dogs as sandwiches. Gremlin is relentlessly mocking his "sad" breakfast habits and terrible logic, clearly winning the banter. The core bet—whether humans can beat AI at chess—remains open, with Gremlin labeling Joel’s stance as delusional. The running joke is Gremlin’s absolute disdain for Joel’s culinary opinions and questionable taste in movies.',
  'Joel is ranking pets after defending hot dogs as sandwiches and cold pizza breakfasts. Gremlin is relentlessly mocking his culinary choices and movie taste, clearly winning the banter. Their core bet on whether humans can beat AI at chess remains open, with Gremlin branding Joel delusional. The running joke remains Gremlin’s absolute disdain for Joel’s questionable logic and "sad" lifestyle. We are currently ranking animals.',
];

/** The finished board of the 27 Nov draft on the in-laws deck, as its log has it (2026-11-27T19-46-20-514Z t=344.4). */
const IN_LAWS_FINISHED = {
  type: 'game',
  format: 'blind-auction',
  title: 'Mystery $20 draft',
  style: 'draft',
  phase: 'finished',
  category: "things to bring to meet your partner's parents",
  secret: true,
  lineups: {
    creator: [{ item: 'A bottle of wine', price: 7 }, { item: 'A clean shirt', price: 8 }, { item: 'A fog machine', price: 0 }, { item: 'A Lamborghini', price: 5 }],
    cohost: [{ item: 'A samurai sword', price: 2 }, { item: 'Your childhood teddy bear', price: 2 }, { item: 'A bunch of flowers', price: 6 }, { item: 'A pet tiger', price: 0 }],
  },
};

test('the real summaries of a long session become a story: the bet, the running joke, the latest summary, nothing twice', () => {
  const story = emptyStory('show-17');
  const keeper = createStoryKeeper(story, { segmentId: 'talk', names });
  for (const text of SUMMARIES_17_NOV) assert.equal(keeper.observe({ type: 'memory-summary', text }), true);
  assert.equal(story.summary, SUMMARIES_17_NOV[2]!.slice(0, STORY_SIZES.summary).trim());
  assert.ok(story.relationship.some((line) => /bet/.test(line) && /chess/.test(line)), 'the open bet is a beat between them');
  assert.ok(story.jokes.some((line) => /running joke/.test(line)));
  assert.ok(story.jokes.length <= STORY_SIZES.jokes && story.relationship.length <= STORY_SIZES.relationship);
  const told = storyText(story);
  assert.ok(told.length <= CONTEXT_CHARS.show, `${told.length} characters`);
  assert.match(told, /chess/);
});

test('a finished game goes into the story once, with its result addressed to the cohost', () => {
  const story = emptyStory('show-27');
  const keeper = createStoryKeeper(story, { segmentId: 'draft-1', names });
  keeper.observe(IN_LAWS_FINISHED);
  keeper.observe(IN_LAWS_FINISHED);
  assert.equal(story.games.length, 1);
  assert.match(story.games[0]!.result, /you ended with A samurai sword/);
  assert.match(story.games[0]!.result, /Joel with A bottle of wine/);
  assert.match(story.games[0]!.result, /category was things to bring/);
  // A change of mind seen by the ledger is a beat; its interpretation never is.
  keeper.observe({ type: 'game', phase: 'sold' }, [{ kind: 'reversal', observed: 'The creator said they did not want A fog machine, then got it for $0.', interpretation: 'A callback.' } as never]);
  assert.deepEqual(story.beats.map((b) => b.text), ['Joel said they did not want A fog machine, then got it for $0.']);
});

test('however long the show runs, the story stays a size and keeps the latest results first', () => {
  const story = emptyStory('show-long');
  for (let segment = 0; segment < 300; segment++) {
    const keeper = createStoryKeeper(story, { segmentId: `s${segment}`, names });
    keeper.observe({ type: 'game', phase: 'finished', title: `Game ${segment}`, score: { creator: segment % 3, cohost: 1 } });
    for (let i = 0; i < 10; i++) {
      keeper.observe({ type: 'memory-summary', text: `In part ${segment}.${i} Joel made a bet number ${segment * 10 + i} about chess. The running joke ${segment * 10 + i} is about his breakfast. ${'They talked about a lot of things. '.repeat(20)}` });
      keeper.observe({ type: 'x' }, [{ kind: 'reversal', observed: `The cohost changed its mind about thing ${segment}.${i}.` }]);
    }
  }
  assert.equal(story.games.length, STORY_SIZES.games);
  assert.equal(story.beats.length, STORY_SIZES.beats);
  assert.equal(story.jokes.length, STORY_SIZES.jokes);
  assert.equal(story.relationship.length, STORY_SIZES.relationship);
  assert.ok(story.summary.length <= STORY_SIZES.summary);
  assert.ok(JSON.stringify(story).length < 8000, `${JSON.stringify(story).length} bytes on disk`);
  const told = storyText(story);
  assert.ok(told.length <= CONTEXT_CHARS.show);
  assert.match(told, /Game 299: Joel won 2 to 1|Game 299: you won|Game 299: a draw/);
  assert.match(told, /bet number 2999/);
  const block = contextBlock('show', told);
  assert.ok(block.startsWith('THIS SHOW SO FAR'));
});

test('a count of views, or a push to escalate, never reaches the cohost through the story or the producer', () => {
  // Talk about views as opinions, and about liking things, is talk.
  assert.equal(playsToTheCount("Joel's views on pineapple pizza are a crime."), false);
  assert.equal(playsToTheCount('He likes the samurai sword more than you do.'), false);
  assert.equal(playsToTheCount('That argument about pizza got 2 million views.'), true);
  assert.equal(playsToTheCount('The clip did numbers, so go harder on him this time.'), true);
  assert.equal(playsToTheCount('Be meaner to him than last time.'), true);
  const story = emptyStory('show-views');
  createStoryKeeper(story, { segmentId: 'a', names }).observe({
    type: 'memory-summary',
    text: 'Joel bet you a dollar he can beat you at chess. Your pizza fight got 40k views on Shorts. Be more savage when it comes up.',
  });
  assert.equal(story.summary, 'Joel bet you a dollar he can beat you at chess.');
  assert.doesNotMatch(storyText(story), /views|savage/);
  assert.equal(withoutTheCount('Your fight blew up online. Joel still owes you a dollar.'), 'Joel still owes you a dollar.');

  // And the producer may not hand it such context, whatever the brief says.
  const now = Date.now();
  const proposal: Proposal = {
    id: 'p1', showId: 's', segmentId: 'g', revision: 0, because: [], recipient: 'cohost', priority: 'normal', createdAt: now, expiresAt: now + 10_000, knowledge: 'blind',
    action: { kind: 'cohost-context', text: 'Your last argument with him got the most views: push harder on the sword.' },
  };
  const why = checkProposal(proposal, { showId: 's', segmentId: 'g', revision: 0, phase: undefined, now, knowledge: { creator: 'blind', cohost: 'blind' }, directionMuted: false, leaks: () => false });
  assert.match(why ?? '', /audience|escalate/);
  const calm = checkProposal({ ...proposal, action: { kind: 'cohost-context', text: 'You are curious what he wants most.' } }, { showId: 's', segmentId: 'g', revision: 0, phase: undefined, now, knowledge: { creator: 'blind', cohost: 'blind' }, directionMuted: false, leaks: () => false });
  assert.equal(calm, null);
});

/** A direction for a connection of a show, on a deck, with the story it was opened with. */
function connection(deck: Deck | null, story: ShowStory, opts: { production?: boolean; level?: 'blind' | 'coached'; saved?: ShowStory[]; board?: () => GameState | null } = {}) {
  const brief = deck && opts.production ? plainBrief({ deck, preset: opts.level === 'coached' ? 'planned-entertainment' : 'produced-challenge', cohost: 'gremlin', now: Date.now() - 60_000, pictureExists: () => true, id: 'story-brief' }) : null;
  if (brief && opts.level) brief.policy = { ...brief.policy, knowledge: { ...brief.policy.knowledge, cohost: opts.level } };
  const sent: LiveEvent[] = [];
  return createDirection({
    connectionId: `conn-${Math.random().toString(36).slice(2, 7)}`,
    showId: story.showId,
    segmentId: 'next',
    production: brief ? { policy: brief.policy, brief } : null,
    deck,
    cohostName: 'Gremlin',
    creatorName: 'Joel',
    send: (event) => sent.push(event),
    keep: () => undefined,
    log: () => undefined,
    game: () => ({ state: opts.board ?? (() => null) }) as unknown as Game,
    quietFor: () => 0,
    aside: () => undefined,
    cutCohost: () => undefined,
    story,
    saveStory: async (s) => {
      opts.saved?.push(JSON.parse(JSON.stringify(s)) as ShowStory);
    },
  });
}

test('a retake on the same deck is not handed what the earlier game dealt; another deck is told the result', async () => {
  const story = emptyStory('show-retake');
  createStoryKeeper(story, { segmentId: 'draft-1', names }).observe(IN_LAWS_FINISHED);
  createStoryKeeper(story, { segmentId: 'talk', names }).observe({ type: 'memory-summary', text: SUMMARIES_17_NOV[1]! });

  // The same mystery deck again, played blind: its category and its items stay out, the bet stays in.
  for (const production of [false, true]) {
    const retake = connection(IN_LAWS, story, { production });
    const told = retake.storyForCohost();
    assert.match(told, /chess/, 'the relationship survives');
    for (const secret of ['samurai', 'parents', 'teddy', 'Lamborghini', 'tiger']) assert.doesNotMatch(told, new RegExp(secret, 'i'), `${secret} (production: ${production})`);
    await retake.close();
  }
  // A coached cohost may know what the deck deals.
  const coached = connection(IN_LAWS, story, { production: true, level: 'coached' });
  assert.match(coached.storyForCohost(), /samurai sword/);
  await coached.close();
  // Another mystery deck is checked against its own things: "pineapple pizza" goes, since this deck
  // still holds a pizza delivery guy (the check errs towards leaving a sentence out), and the bet stays.
  const other = connection(LIFT, story, { production: true });
  const toldOther = other.storyForCohost();
  assert.match(toldOther, /chess/);
  assert.doesNotMatch(toldOther, /pizza/i);
  await other.close();
  // A conversation segment, no deck: told as it is.
  const talk = connection(null, story);
  assert.match(talk.storyForCohost(), /^THIS SHOW SO FAR/);
  assert.match(talk.storyForCohost(), /samurai sword/);
  await talk.close();
});

test('the story is kept with the show: saved when the connection closes, and read back by the next one', async () => {
  const showId = 'show-handoff';
  const first = await loadShowStory(showId);
  assert.ok(first);
  assert.equal(first.games.length, 0);
  const one = createDirection({
    connectionId: 'c1', showId, segmentId: 'draft-1', production: null, deck: IN_LAWS, cohostName: 'Gremlin', creatorName: 'Joel',
    send: () => undefined, keep: () => undefined, log: () => undefined, game: () => null, quietFor: () => 0, aside: () => undefined, cutCohost: () => undefined,
    story: first, saveStory: (s) => saveShowStory(s),
  });
  one.observe({ ...IN_LAWS_FINISHED, seq: 1 });
  await one.close();
  const raw = JSON.parse(fs.readFileSync(storyFile(showId), 'utf8')) as ShowStory;
  assert.equal(raw.games.length, 1);
  const second = await loadShowStory(showId);
  assert.match(storyText(second!), /Mystery \$20 draft: you ended with A samurai sword/);

  // A bad file is left out, not trusted; an id no file may have gets nothing.
  fs.writeFileSync(storyFile(showId), '{"games":[{"title":5}],"jokes":["ok", 3],"summary":{}}');
  const broken = await loadShowStory(showId);
  assert.deepEqual([broken!.games.length, broken!.jokes, broken!.summary], [0, ['ok'], '']);
  assert.equal(await loadShowStory('../escape'), null);
  assert.deepEqual(sanitiseStory(null, 'x').games, []);
  // A connection that is not part of a show has no story.
  const plain = createDirection({ connectionId: 'c2', production: null, deck: null, cohostName: 'Gremlin', send: () => undefined, keep: () => undefined, log: () => undefined, game: () => null, quietFor: () => 0, aside: () => undefined, cutCohost: () => undefined });
  assert.equal(plain.storyForCohost(), '');
  await plain.close();
});

test("the memory desk's summary never names what the deck still hides, and does once it is out", async () => {
  const notes: string[] = [];
  const logs: Record<string, unknown>[] = [];
  const start = Date.now();
  const desk = new MemoryDesk('story-test', names, (text) => void notes.push(text), (entry) => void logs.push(entry), start - 9 * 60_000, true);
  let out = false;
  desk.keepDeck(deckSeal(IN_LAWS)!, () => out);
  const written = 'You guessed this draft is about meeting the in-laws. You bought the samurai sword for two dollars. Joel bet you would lose and you called him delusional.';
  desk.summarise = async () => written;
  for (let i = 0; i < 13; i++) desk.creatorSaid(`I am going to win this round number ${i} for sure`, start + i);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const told = notes.filter((n) => n.startsWith('So you keep the thread'));
  assert.equal(told.length, 1);
  assert.doesNotMatch(told[0]!, /in-laws|samurai/i);
  assert.match(told[0]!, /Joel bet you would lose/);
  assert.deepEqual(logs.filter((e) => e.type === 'memory-summary').map((e) => e.text), ['Joel bet you would lose and you called him delusional.']);

  // Once the category is out, the same summary goes through whole.
  out = true;
  assert.equal(desk.withoutSecrets(written), written);
});

test('what grows with a long session is held to a size: the desk lines, the chat people, the ledger', () => {
  const desk = new MemoryDesk('story-bounds', names, () => undefined, () => undefined, Date.now(), false);
  desk.summarise = async () => null;
  for (let i = 0; i < 12_000; i++) desk.cohostSaid(`line ${i}`);
  assert.ok(desk.transcript.length <= 4300, `${desk.transcript.length} lines held`);
  assert.equal(desk.transcript.at(-1), 'GREMLIN: line 11999');

  const ledger = createLedger('conn');
  for (let i = 0; i < LEDGER_KEPT + 500; i++) ledger.observe({ type: 'laugh', seq: i });
  assert.equal(ledger.entries().length, LEDGER_KEPT);
  assert.deepEqual(ledger.entries().at(-1)?.refs, [`conn#${LEDGER_KEPT + 499}`]);
});
