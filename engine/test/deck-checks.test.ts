import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import type { AuctionDeck, Deck, RankingDeck } from '@yapped/shared';
import { check, deckChecks, decksDir, redactChecks } from '../src/game/decks.js';

/**
 * The deck checks a produced recording is held to (production brief, section 5.2): what blocks it, what
 * is worth fixing, and that a blind creator is told what is wrong without being told which item.
 */

const realDeck = <D extends Deck = Deck>(id: string): D => JSON.parse(fs.readFileSync(path.join(decksDir, `${id}.json`), 'utf8')) as D;
const codes = (deck: Deck, opts: Parameters<typeof deckChecks>[1] = {}) => deckChecks(deck, opts).map((c) => `${c.severity}:${c.code}`);
const allPictured = () => true;

const auction = (items: AuctionDeck['items'], extra: Partial<AuctionDeck> = {}): AuctionDeck => ({
  id: 'test-auction',
  title: 'Test auction',
  format: 'blind-auction',
  goal: 'the best bunker',
  budget: 20,
  slots: 2,
  items,
  ...extra,
});
const item = (id: string, name: string, more: Partial<AuctionDeck['items'][number]> = {}) => ({ id, name, blurb: `A line about ${name}.`, aliases: [`the ${name}`], picture: `test-auction/${id}.jpg`, ...more });

test('two items with one id, or one name, block a produced recording', () => {
  const deck = auction([item('a', 'Generator'), item('a', 'Water filter'), item('c', 'The Generator'), item('d', 'Radio')]);
  const found = deckChecks(deck, { pictureExists: allPictured });
  // (Both items called "a" are still told apart by name.)
  const byCode = (code: string) => found.find((c) => c.code === code);
  assert.equal(byCode('duplicate-id')?.severity, 'block');
  assert.deepEqual(byCode('duplicate-id')?.itemIds, ['a']);
  // "The Generator" and "Generator" are the same name said two ways.
  assert.equal(byCode('duplicate-name')?.severity, 'block');
  assert.match(byCode('duplicate-name')!.message, /"Generator", "The Generator" have the same name/);
});

test('a near-duplicate name (a typo) blocks, and names that sound alike are worth fixing', () => {
  const deck = auction([item('a', 'Flamethrower'), item('b', 'Flamethrowr'), item('c', 'Night vision goggles'), item('d', 'Night vision gogles')]);
  assert.ok(codes(deck, { pictureExists: allPictured }).includes('block:near-duplicate-name'));
  const sounds = auction([item('a', 'Kobe'), item('b', 'Coby'), item('c', 'Radio')]);
  assert.ok(codes(sounds, { pictureExists: allPictured }).includes('warn:sounds-alike'), 'Kobe and Coby');
});

test('must-haves the deck does not have, more of them than a game deals, or left out of an order, block', () => {
  const items = [item('a', 'Generator'), item('b', 'Water filter'), item('c', 'Radio'), item('d', 'Shotgun')];
  assert.ok(codes(auction(items, { must: ['zzz'] }), { pictureExists: allPictured }).includes('block:must-missing'));
  assert.ok(codes(auction(items, { must: ['a', 'b', 'c'], itemsPerGame: 2 }), { pictureExists: allPictured }).includes('block:must-too-many'));
  const deck = auction(items, { must: ['d'], itemsPerGame: 2 });
  assert.ok(codes(deck, { dealt: ['a', 'b', 'c', 'd'], pictureExists: allPictured }).includes('block:must-left-out'));
  assert.ok(!codes(deck, { dealt: ['d', 'b', 'c', 'a'], pictureExists: allPictured }).some((code) => code.startsWith('block')));
  assert.ok(codes(deck, { dealt: ['d', 'nope'], pictureExists: allPictured }).includes('block:order-unknown-item'));
});

test('a dealt item with no picture blocks; one that will not be dealt does not; formats with no pictures are not asked for any', () => {
  const items = [item('a', 'Generator'), item('b', 'Water filter', { picture: '' }), item('c', 'Radio'), item('d', 'Shotgun')];
  const deck = auction(items, { itemsPerGame: 2 });
  // The file for "a" has gone missing on disk: a picture that is named but not there is no picture.
  // (No fallback name cards have been made for this deck: those are tested on their own below.)
  const exists = (rel: string) => rel !== 'test-auction/a.jpg' && !rel.includes('/_fallback/');
  const dealt = deckChecks(deck, { dealt: ['a', 'c', 'b', 'd'], pictureExists: exists }).find((c) => c.code === 'missing-picture');
  assert.equal(dealt?.severity, 'block');
  assert.deepEqual(dealt?.itemIds, ['a']);
  assert.ok(!codes(deck, { dealt: ['c', 'd', 'a', 'b'], pictureExists: exists }).includes('block:missing-picture'));
  // With no order yet, too few pictured items for a game blocks; a few gaps only warn.
  assert.ok(codes(deck, { pictureExists: () => false }).includes('block:too-few-pictures'));
  assert.ok(codes(deck, { pictureExists: exists }).includes('warn:missing-picture'));
  const numbers = realDeck('number-age');
  assert.ok(!codes(numbers, { pictureExists: () => false }).some((code) => code.includes('picture')));
});

test('names likely to be misheard, items with no aliases, and the other gaps are warnings', () => {
  const deck = auction([item('a', 'XJ-9000', { aliases: [] }), item('b', 'Water filter', { blurb: '' }), item('c', 'Radio')], { goal: 'the strongest lineup to survive the first winter of a long nuclear war in a bunker under a city' });
  const found = codes(deck, { pictureExists: allPictured });
  assert.ok(found.includes('warn:misheard-name'));
  assert.ok(found.includes('info:no-aliases'), 'aliases matter less where the name is not the move');
  assert.ok(found.includes('warn:no-blurb'));
  assert.ok(found.includes('warn:long-premise'));
  // Where saying the name is the move, a missing alias is worth fixing.
  assert.ok(codes(realDeck('who-marvel'), { pictureExists: allPictured }).includes('warn:no-aliases'));
  // A ranking that does not say which way it goes.
  const ranking: RankingDeck = { id: 'r', title: 'Rank snacks', format: 'blind-ranking', topic: 'gas station snacks', slots: 2, items: [item('a', 'Jerky'), item('b', 'Slushie')] };
  assert.ok(codes(ranking, { pictureExists: allPictured }).includes('warn:unclear-ranking'));
});

test('facts looked up for a deck go stale after two weeks', () => {
  const deck = auction([item('a', 'Generator', { facts: ['Runs on diesel.'] }), item('b', 'Radio')]);
  const now = Date.parse('2026-12-04T12:00:00Z');
  assert.ok(codes(deck, { pictureExists: allPictured, now }).includes('info:facts-undated'));
  assert.ok(codes(deck, { pictureExists: allPictured, now, writtenAt: now - 20 * 24 * 3600_000 }).includes('warn:stale-facts'));
  assert.ok(!codes(deck, { pictureExists: allPictured, now, writtenAt: now - 3 * 24 * 3600_000 }).some((code) => code.includes('facts')));
});

test('on the real decks: a numbered series is one note, not every pair, and a mystery item that points at the goal is caught', () => {
  // Grand Theft Auto IV, V and VI differ only by a number; each has an alias as it is said, so it is a note for the reader.
  const gta = deckChecks(realDeck('rank-gta-games-9269'), { pictureExists: allPictured });
  const byNumber = gta.filter((c) => c.code === 'differ-by-number');
  assert.equal(byNumber.length, 1);
  assert.equal(byNumber[0]!.severity, 'info');
  assert.ok(byNumber[0]!.itemIds!.includes('grand-theft-auto-vi'));
  assert.ok(!gta.some((c) => c.severity === 'block'));
  // A copy of the mystery draft about a lift: "A lift repairman" gives the hidden category away when read.
  const mystery = realDeck<AuctionDeck>('mystery-7c2e');
  const hint = deckChecks(mystery, { pictureExists: allPictured }).find((c) => c.code === 'hints-category');
  assert.equal(hint?.severity, 'warn');
  assert.deepEqual(hint?.itemIds, ['a-lift-repairman']);
});

test('a blind creator is told what is wrong, never which item', () => {
  const mystery = realDeck<AuctionDeck>('mystery-7c2e');
  const shown = redactChecks(deckChecks(mystery, { dealt: mystery.items.map((i) => i.id), pictureExists: (rel) => !rel.includes('mime') }));
  const text = JSON.stringify(shown).toLowerCase();
  for (const it of mystery.items) assert.ok(!text.includes(it.name.toLowerCase()), it.name);
  assert.ok(!text.includes('lift'));
  assert.ok(shown.every((c) => !('itemIds' in c)));
  assert.ok(shown.some((c) => c.code === 'missing-picture' && c.severity === 'block'));
});

test('every deck in the repo still loads, and its checks never throw', () => {
  for (const file of fs.readdirSync(decksDir).filter((f) => f.endsWith('.json'))) {
    const deck = check(JSON.parse(fs.readFileSync(path.join(decksDir, file), 'utf8')) as Deck, file);
    assert.ok(Array.isArray(deckChecks(deck)), file);
  }
});

test('the deck loader\'s own messages are as they were', () => {
  assert.throws(() => check({ ...auction([item('a', 'Generator'), item('b', 'Radio')]), goal: '' }, 'x.json'), /^Error: x\.json: an auction deck needs a goal\.$|x\.json: an auction deck needs a goal\./);
  assert.throws(() => check(auction([item('a', 'Generator')]), 'x.json'), /x\.json: a deck needs at least as many items as slots, each with an id and a name\./);
  assert.throws(() => check({ ...realDeck('number-age'), items: [{ id: 'a', name: '20', value: 20 }, { id: 'b', name: 'twenty', value: 20 }] } as Deck, 'n.json'), /n\.json: two secrets have the same value\./);
});
