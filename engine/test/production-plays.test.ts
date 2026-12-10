import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Deck } from '@yapped/shared';
import { PLAY, prepareChallenge } from '../src/production/prepared.js';
import { emptyResearch } from '../src/production/research.js';

const decks = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'games', 'decks');
const NOW = Date.parse('2026-12-09T12:00:00Z');

test('the viral playbook: direct moves for Joel and Gremlin lead the notes, and Gremlin is told its own, blind, with no item named', () => {
  const deck = JSON.parse(fs.readFileSync(path.join(decks, 'rank-superpowers.json'), 'utf8')) as Deck;
  const { challenge, brief } = prepareChallenge(deck, 'authentic', emptyResearch(NOW), { cohost: 'gremlin', now: NOW, pictureExists: () => true });
  const points = challenge.plan.talkingPoints;
  for (const [i, prefix] of [PLAY.joel, PLAY.gremlin, PLAY.comments, PLAY.retention, PLAY.subs].entries()) assert.ok(points[i]!.startsWith(prefix), prefix);
  assert.match(brief.briefing.creator, /Your play for the clip: /);
  assert.match(brief.briefing.cohost, /YOUR PLAY FOR THE CLIP/);
  assert.match(brief.briefing.cohost, /ask who is right/);
  for (const item of deck.items) assert.ok(!brief.briefing.cohost.toLowerCase().includes(item.name.toLowerCase()), item.name);
});
