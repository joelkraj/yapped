import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTrends } from '../src/trends.js';
import { trendOf } from '../src/production/research.js';
import type { Deck } from '../src/game/decks.js';

const NOW = Date.parse('2026-12-09T20:00:00Z');
const things = ['One', 'Two', 'Three', 'Four', 'Five'];
const reply = (entries: object[]) => JSON.stringify({ trends: entries });

test("a topic dated outside this week, or naming an earlier year, is not this week's", () => {
  const got = parseTrends(
    reply([
      { topic: 'Drake Fortnite concert record', date: '2026-12-06', what: 'Drake drew 19 million players.', argued: 'Was it a concert?', things },
      { topic: 'Spotify Wrapped Top Lists', date: '2024-12-04', what: 'Wrapped came out.', argued: 'Whose was worst?', things },
      { topic: 'Spotify Wrapped 2024 Top Lists', what: 'Wrapped came out.', argued: 'Whose was worst?', things },
      { topic: 'The Game Awards nominees', what: 'The nominees for 2026 are out.', argued: 'Who was snubbed?', things },
    ]),
    NOW,
  );
  assert.deepEqual(
    got.map((t) => t.topic),
    ['Drake Fortnite concert record', 'The Game Awards nominees'],
  );
});

test("a word several of a topic's names share is no hit: Ohio State and Penn State are not the state of Leonida", () => {
  const deck = {
    format: 'blind-ranking',
    id: 'rank-gta-6',
    title: 'Blind ranking: GTA 6 story missions',
    topic: 'GTA 6 story missions, best to worst',
    news: 'GTA 6 is set across the state of Leonida.',
    items: [{ id: 'lab-fees', name: 'Lab Fees', blurb: 'A mission' }],
  } as unknown as Deck;
  const football = { topic: 'College Football Playoff Final Bracket', what: 'The field is out.', argued: 'SMU or Alabama?', things: ['Boise State Broncos', 'Arizona State Sun Devils', 'Penn State Nittany Lions', 'Ohio State Buckeyes', 'Alabama Crimson Tide'] };
  assert.equal(trendOf(deck, [football]), null);
  const gta = { topic: 'GTA 6 story missions out', what: 'GTA 6 came out.', argued: 'Best mission?', things: ['Jason', 'Lucia', 'Leonida', 'Vice City', 'Lab Fees'] };
  assert.equal(trendOf(deck, [football, gta])?.topic, 'GTA 6 story missions out');
});
