import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { Deck } from '@yapped/shared';

/**
 * The plain logic behind "Prepared for today" on the Live screen's Production panel
 * (studio/src/production/prepared-view.ts), fed the engine's own creator view of real prepared
 * challenges: which one is offered for the chosen deck, what Use it sets, and that the producer's notes
 * Joel sees for a blind or outline style never carry an item or the hidden category.
 */
process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-prepared-view-'));
globalThis.fetch = (async () => {
  throw new Error('no network in a test');
}) as typeof fetch;

const { challengeForDeck, choiceOf, noteSections, whyLine } = await import('../../studio/src/production/prepared-view.js');
const { prepareChallenge, creatorChallenge } = await import('../src/production/prepared.js');
const { emptyResearch } = await import('../src/production/research.js');
const { decksDir } = await import('../src/game/decks.js');

const NOW = Date.parse('2026-12-04T15:00:00Z');
const deck = JSON.parse(fs.readFileSync(path.join(decksDir, 'mystery-b94d.json'), 'utf8')) as Deck;
const research = { ...emptyResearch(NOW), decks: [deck], wants: { 'your childhood teddy bear': { want: 8, why: 'Missing an eye is the original' }, 'clean shirt': { want: 1, why: 'Ironed and boring' } } };
const opts = { cohost: 'gremlin', now: NOW, pictureExists: () => true };

const shown = (style: 'authentic' | 'directed' | 'semi-scripted') => creatorChallenge(prepareChallenge(deck, style, research, opts).challenge, deck);

test('a note Joel may not see in full is left out whole, never shown as a cut fragment', () => {
  const full = prepareChallenge(deck, 'directed', research, opts).challenge;
  const view = creatorChallenge(full, deck);
  const fullLines = new Set([...noteSections(full).flatMap((s) => s.lines), ...full.why.map((w) => w.text)]);
  for (const line of [...noteSections(view).flatMap((s) => s.lines), ...view.why.map((w) => w.text)]) assert.ok(fullLines.has(line), `"${line}" is a whole note`);
  assert.ok(noteSections(view).flatMap((s) => s.lines).length < noteSections(full).flatMap((s) => s.lines).length, 'the notes naming an item are left out');
});

test('the prepared challenge is offered only for its own deck, and Use it picks its preset and saved brief', () => {
  const challenge = shown('directed');
  const batch = { v: 1 as const, id: '2026-12-04-abcdef', createdAt: new Date(NOW).toISOString(), day: '2026-12-04', challenges: [challenge], sources: [], view: 'creator' as const };
  assert.equal(challengeForDeck(batch, deck.id)?.briefId, challenge.briefId);
  assert.equal(challengeForDeck(batch, 'some-other-deck'), null);
  assert.equal(challengeForDeck(null, deck.id), null);
  assert.equal(challengeForDeck({ ...batch, challenges: [{ ...challenge, blocked: ['An item has no picture.'] }] }, deck.id), null, 'one Start would refuse is not offered');
  assert.deepEqual(choiceOf(challenge), { preset: 'produced-challenge', briefId: challenge.briefId });
});

test('the notes Joel sees for a blind or outline style name no item and not the hidden category', () => {
  const names = deck.items.map((i) => i.name.toLowerCase());
  const secret = 'category' in deck && typeof deck.category === 'string' ? deck.category.toLowerCase() : '';
  for (const style of ['authentic', 'directed'] as const) {
    const challenge = shown(style);
    assert.ok(noteSections(challenge).length > 0, `${style}: there are notes to show`);
    const lines = [...noteSections(challenge).flatMap((s) => [s.title, ...s.lines]), whyLine(challenge), challenge.title].join('\n').toLowerCase();
    for (const name of names) assert.ok(!lines.includes(name), `${style}: "${name}" is not in what Joel sees`);
    if (secret) assert.ok(!lines.includes(secret), `${style}: the hidden category is not shown`);
  }
});

test('empty note sections are left out, and each kept one has its heading', () => {
  const sections = noteSections({ plan: { conflicts: [], talkingPoints: ['One'], callbacks: [], clipBets: [] }, hooks: ['Hook'] } as never);
  assert.deepEqual(sections.map((s) => s.title), ['Talking points', 'Hooks for the Short']);
});

test('opening the Live screen only reads: the Production panel never asks for today\'s batch by the path that makes one, and stays folded until Joel chooses', () => {
  const source = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'studio', 'src', 'production', 'PrepPanel.tsx'), 'utf8');
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(code, /batches\/today|PREPARE_TODAY_PATH|prepareTodayBatch/, 'GET .../batches/today makes a batch and its briefs');
  assert.match(code, /findTodayBatch\(/, 'today\'s batch is found by the plain reads');
  // Folded unless a preset or a brief is chosen: a prepared challenge on offer does not open it.
  assert.match(code, /<details className="panel prep" open=\{produced\}>/);
});
