import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { GameState, LiveEvent, ProgramScene, ProgramSnapshot, PublicItem, ShowState, StreamItem } from '@yapped/shared';
import { publicItem } from '../src/show/items.js';
import { createProgram, type ProgramClock } from '../src/show/program.js';

/**
 * The public program names the stream item being reacted to, and may carry one line about the pair.
 * Both are copied field by field: an item's address, its summary and everybody's notes on it can never
 * reach a broadcast, whatever is handed to the program.
 */

const MARK = 'PRIVATE';
const clock: ProgramClock = { now: () => Date.parse('2026-12-09T19:00:00Z'), later: () => () => undefined };

/** An item as a show carries it, with everything that is not for viewers marked. */
const ITEM: StreamItem = {
  id: 'bridge',
  kind: 'headline',
  title: 'Storm closes the bridge for a third day',
  source: 'BBC News',
  url: `https://news.example/${MARK}-url`,
  summary: `${MARK}-summary: the feed's own description of it.`,
  why: `${MARK}-why: everyone is talking about it.`,
  angle: `${MARK}-angle: Joel thinks the ferry is the story.`,
  cohost: `${MARK}-cohost: Gremlin thinks the bridge had it coming.`,
  beats: [{ note: `${MARK}-beat: the cost of the ferry` }],
  picture: { id: `${MARK}_picture` },
  embed: { provider: 'youtube', videoId: 'dQw4w9WgXcQ' },
  rights: 'link-only',
  origin: { from: 'news-rss', at: '2026-12-09T15:00:00.000Z', id: `${MARK}-origin` },
};

function onAir() {
  const program = createProgram(clock);
  const seen: ProgramSnapshot[] = [];
  program.subscribe((snapshot) => seen.push(snapshot));
  return { program, seen };
}

test("the program names the item by its title and source, and nothing of its address, its summary or anyone's notes", () => {
  const { program, seen } = onAir();
  assert.equal(program.snapshot().item, null, 'none until a show puts one on');

  program.setItem(publicItem(ITEM));
  const shown = JSON.stringify(program.snapshot());
  assert.equal(shown.includes('Storm closes the bridge for a third day'), true, 'the title is there');
  assert.equal(shown.includes('BBC News'), true, 'and the source');
  for (const secret of [ITEM.cohost!, ITEM.angle!, ITEM.why, ITEM.summary!, ITEM.url!, MARK]) assert.equal(shown.includes(secret), false, secret);
  assert.deepEqual(program.snapshot().item, { kind: 'headline', title: 'Storm closes the bridge for a third day', source: 'BBC News' });

  // The whole item handed over by mistake: still only the public fields, copied by name.
  program.setItem(ITEM as unknown as PublicItem);
  assert.deepEqual(program.snapshot().item, { kind: 'headline', title: 'Storm closes the bridge for a third day', source: 'BBC News' });
  assert.equal(JSON.stringify(seen).includes(MARK), false, 'nothing private was ever given out');
  assert.equal(seen.filter((snapshot) => snapshot.item).length, 1, 'the same item is not announced twice');
});

test("a post's words, author and where it is from are shown, cleaned and cut to length", () => {
  const { program } = onAir();
  program.setItem({
    kind: 'post',
    title: '  A post\u0000 about\n the bridge  ',
    source: `Bluesky‮${'x'.repeat(80)}`,
    text: `Third day\twithout the bridge  and I have started rowing. ${'y'.repeat(700)}`,
    author: ` ana​ ${'z'.repeat(80)}`,
    via: 'Bluesky, or thereabouts, give or take',
  });
  const item = program.snapshot().item!;
  assert.deepEqual(Object.keys(item).sort(), ['author', 'kind', 'source', 'text', 'title', 'via']);
  assert.equal(item.title, 'A post about the bridge');
  assert.equal(item.source.length, 60);
  assert.equal(item.source.slice(0, 9), 'Bluesky x', 'a direction mark is not passed on');
  assert.equal(item.text!.length, 600);
  assert.equal(item.text!.slice(0, 57), 'Third day without the bridge and I have started rowing. y');
  assert.equal(item.author!.length, 60);
  assert.equal(item.author!.slice(0, 5), 'ana z');
  assert.equal(item.via, 'Bluesky, or thereabo');

  // Empty words are no words; something that is not an item is no item.
  program.setItem({ kind: 'post', title: 'A post', source: 'X', text: ' \n ', author: '', via: undefined });
  assert.deepEqual(program.snapshot().item, { kind: 'post', title: 'A post', source: 'X' });
  program.setItem({ kind: 'advert', title: 'Buy now', source: 'X' } as unknown as PublicItem);
  assert.equal(program.snapshot().item, null);
  program.setItem({ kind: 'topic', title: '\u0000', source: 'Joel' });
  assert.equal(program.snapshot().item, null);
  program.setItem({ kind: 'topic', title: 'What counts as a sandwich', source: 'Joel' });
  program.setItem(null);
  assert.equal(program.snapshot().item, null);
});

test('the item stays up through a change of scene, and comes down with the ending', () => {
  const { program } = onAir();
  const state = (scene: ShowState['scene']): ShowState => ({ showId: '2026-12-09-abc123', segmentId: 'hits', segmentIndex: 0, startedAt: 0, revision: 1, participation: 'active', scene, directionMuted: false, cohostMuted: false, itemId: 'bridge' });
  program.open('session', () => ({ personaId: 'gremlin', cohostName: 'Gremlin', creatorName: 'Joel' }), 'hits');
  program.setItem(publicItem(ITEM));
  program.event('session', { type: 'show', state: state('react') });
  assert.equal(program.snapshot().scene, 'react', 'the react scene is one of the program scenes');
  assert.equal(program.snapshot().item!.title, ITEM.title);
  // Joel picks another scene by hand: the item is still what is being talked about.
  program.event('session', { type: 'show', state: state('chat') });
  assert.equal(program.snapshot().item!.title, ITEM.title);
  // The show ends on its last segment's own connection.
  program.event('session', { type: 'show', state: state('ending') });
  assert.equal(program.snapshot().scene, 'ending');
  assert.equal(program.snapshot().item, null);

  // By hand, the same.
  program.setItem(publicItem(ITEM));
  program.setScene('react');
  assert.equal(program.snapshot().item!.title, ITEM.title);
  program.setScene('ending');
  assert.equal(program.snapshot().item, null);
});

test("an ordinary session opening takes down the item a show left up, and a show's own session does not", () => {
  const { program } = onAir();
  const cast = () => ({ personaId: 'gremlin', cohostName: 'Gremlin', creatorName: 'Joel' });
  program.setItem(publicItem(ITEM));
  // One segment's session closes and the next one's opens: the item is the show's, and stays.
  program.open('hits-session', cast, 'hits');
  program.close('hits-session');
  assert.equal(program.snapshot().item!.title, ITEM.title);
  program.open('hits-again', cast, 'hits');
  assert.equal(program.snapshot().item!.title, ITEM.title);
  program.close('hits-again');
  // The show was left open (its tab closed, never ended). A game played later is not under its headline.
  program.open('a-game', cast, null);
  assert.equal(program.snapshot().item, null);
  program.close('a-game');
  assert.equal(program.snapshot().item, null, 'and it does not come back when that session ends');
  // A session whose opener did not say what it is for is an ordinary one too.
  program.setItem(publicItem(ITEM));
  program.open('unsaid', cast);
  assert.equal(program.snapshot().item, null);
});

test('a show with no session open says its scene itself: never over a session that is on, and never with a board that is not its own', () => {
  const { program } = onAir();
  const cast = () => ({ personaId: 'gremlin', cohostName: 'Gremlin', creatorName: 'Joel' });
  const game = {
    format: 'blind-auction',
    title: 'Build a life',
    goal: '',
    secret: false,
    style: 'lineup',
    phase: 'bidding',
    chooser: null,
    itemNumber: 2,
    itemCount: 5,
    slots: 3,
    current: { id: 'wine', name: 'A bottle of wine' },
    highBid: null,
    unsold: [],
    players: { creator: { budget: 80, lineup: [] }, cohost: { budget: 100, lineup: [] } },
    lastResult: null,
  } as unknown as GameState;
  const showState = (segmentId: string, scene: ProgramScene): LiveEvent => ({
    type: 'show',
    state: { showId: 'show-1', segmentId, segmentIndex: 0, startedAt: 0, revision: 1, participation: 'active', scene, directionMuted: false, cohostMuted: false } as ShowState,
  });

  // A game's session is on. The show moving on (to a break, say) does not take the page from it.
  program.open('game', cast, 'game');
  program.event('game', showState('game', 'challenge'));
  program.event('game', { type: 'game', state: game } as LiveEvent);
  program.sceneOfShow('break');
  assert.deepEqual([program.snapshot().scene, program.snapshot().board?.title], ['challenge', 'Build a life']);
  // The session closes: now the show says it. The break keeps the board the game left, as any session's end does.
  program.close('game');
  program.sceneOfShow('break');
  assert.deepEqual([program.snapshot().scene, program.snapshot().board?.title, program.snapshot().cohost], ['break', 'Build a life', null]);
  // The break ends, and the next part has had no session yet: its scene is not drawn with the last game's board or title.
  program.sceneOfShow('challenge', true);
  assert.deepEqual([program.snapshot().scene, program.snapshot().board, program.snapshot().title], ['challenge', null, '']);
  // The ending names no item, whoever says it.
  program.setItem(publicItem(ITEM));
  program.sceneOfShow('react');
  assert.equal(program.snapshot().item!.title, ITEM.title);
  program.sceneOfShow('ending');
  assert.deepEqual([program.snapshot().scene, program.snapshot().item], ['ending', null]);
  // A part whose own session dropped keeps what that session left: Joel carries on in front of his own board.
  program.open('second', cast, 'second');
  program.event('second', showState('second', 'challenge'));
  program.event('second', { type: 'game', state: game } as LiveEvent);
  program.close('second');
  program.sceneOfShow('challenge');
  assert.deepEqual([program.snapshot().scene, program.snapshot().board?.title], ['challenge', 'Build a life']);
});

test('the line about the pair is plain words, sixty characters at most, and off unless it is set', () => {
  const { program, seen } = onAir();
  assert.equal(program.snapshot().pairLine, null);
  program.setPairLine('  Gremlin\u0000 leads\n\n 4-2‮  ');
  assert.equal(program.snapshot().pairLine, 'Gremlin leads 4-2');
  program.setPairLine(`Joel has won ${'every single game '.repeat(8)}`);
  assert.equal(program.snapshot().pairLine!.length <= 60, true, program.snapshot().pairLine!);
  assert.equal(program.snapshot().pairLine!.slice(0, 30), 'Joel has won every single game');
  assert.equal(seen.at(-1)!.pairLine, program.snapshot().pairLine, 'whoever watches the program is told');
  program.setPairLine(' ​ ');
  assert.equal(program.snapshot().pairLine, null, 'nothing but marks is no line');
  program.setPairLine('Level at 3 all');
  program.setPairLine(null);
  assert.equal(program.snapshot().pairLine, null);
  assert.equal(program.snapshot().item, null, 'a line about the pair puts no item up');
});
