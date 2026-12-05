import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { AuctionDeck, Deck, GameItem, RankingDeck } from '@yapped/shared';
import { cardAss, cardSpec, deckColours, fitName, renderCard } from '../src/assets/card.js';
import { iconFor } from '../src/assets/icons.js';
import { matchFile, plainName } from '../src/assets/match.js';
import { fallbackPicture, isFallbackPicture, validPicture } from '../src/assets/paths.js';
import { freePicturePath, generateLimit, providerSwitches, switchedOnProviders, type PictureProvider } from '../src/assets/providers.js';
import { applyPlan, planDeck, planFromDisk, pictureState, withFallbackPictures } from '../src/assets/resolve.js';
import { deckChecks, getDeck, hasPicture, redactChecks } from '../src/game/decks.js';
import { addPictures, forgetCards, picturePath } from '../src/game/pictures.js';
import { seededOrder } from '../src/production/order.js';

/**
 * Deck pictures resolved on this computer: a picture file already here, else a fallback name card made
 * here; paid or online providers only behind switches that are off. No test here touches the network:
 * the providers are fakes, and the card renderer is a fake except where noted.
 */

const item = (id: string, name: string, more: Partial<GameItem> = {}): GameItem => ({ id, name, ...more });
const auction = (items: GameItem[], extra: Partial<AuctionDeck> = {}): AuctionDeck => ({ id: 'bunker', title: 'Bunker', format: 'blind-auction', goal: 'the best bunker', budget: 20, slots: 2, items, ...extra });
const ranking = (items: GameItem[], extra: Partial<RankingDeck> = {}): RankingDeck => ({ id: 'missions', title: 'Missions', format: 'blind-ranking', topic: 'missions, best to worst', slots: 3, items, ...extra });

test('picture paths: a real picture or a fallback card in its deck folder, nothing else', () => {
  assert.ok(validPicture('bunker/a-hot-tub.jpg'));
  assert.ok(validPicture('bunker/_fallback/a-hot-tub.jpg'));
  for (const bad of ['bunker/other/a.jpg', 'bunker/_fallback/../x.jpg', '_fallback/a.jpg', 'bunker/_fallback/a.png', 'a/b/c/d.jpg', '../x.jpg', '']) assert.equal(validPicture(bad), false, bad);
  assert.equal(isFallbackPicture('bunker/_fallback/a.jpg'), true);
  assert.equal(isFallbackPicture('bunker/a.jpg'), false);
  assert.equal(isFallbackPicture(''), false);
  assert.equal(fallbackPicture('bunker', 'a-hot-tub'), 'bunker/_fallback/a-hot-tub.jpg');
  // The engine serves both shapes (studio /api/pictures, the program, the renders all use picturePath).
  assert.ok(picturePath('bunker/_fallback/a-hot-tub.jpg')?.endsWith(path.join('bunker', '_fallback', 'a-hot-tub.jpg')));
  assert.equal(picturePath('bunker/x/a.jpg'), null);
});

test('step 1 finds a file already here by name, id or alias; another deck only for a long name; never a rejected or taken one', () => {
  const files = [
    { rel: 'bunker/a-hot-tub.jpg', deckId: 'bunker' },
    { rel: 'bunker/radio.jpg', deckId: 'bunker' },
    { rel: 'food/a-hot-dog.jpg', deckId: 'food' },
    { rel: 'cartoons/ren.jpg', deckId: 'cartoons' },
    { rel: 'pizza/olives.jpg', deckId: 'pizza' },
  ];
  const deck = auction([item('hot-tub', 'A Hot Tub'), item('radio', 'Radio', { picture: 'bunker/radio.jpg' }), item('wireless', 'Wireless', { aliases: ['radio'] }), item('roller', 'Hot dog roller', { aliases: ['Hot dog'] }), item('ren', 'Ren')]);
  assert.equal(plainName('A Hot-Tub.jpg'), 'hot tub');
  assert.deepEqual(matchFile(deck.items[0]!, deck, files), { rel: 'bunker/a-hot-tub.jpg', own: true, form: 'hot tub' });
  // "radio.jpg" already belongs to the Radio: the Wireless does not take it as well.
  assert.equal(matchFile(deck.items[2]!, deck, files), null);
  assert.deepEqual(matchFile(deck.items[3]!, deck, files), { rel: 'food/a-hot-dog.jpg', own: false, form: 'hot dog' });
  // Three letters in someone else's deck could be anything.
  assert.equal(matchFile(deck.items[4]!, deck, files), null);
  const pizza: AuctionDeck = { ...auction([item('olives', 'Black olives')]), id: 'pizza' };
  assert.equal(matchFile(pizza.items[0]!, pizza, files)?.rel, 'pizza/olives.jpg');
  assert.equal(matchFile(pizza.items[0]!, pizza, files, new Set(['pizza/olives.jpg'])), null);
});

test('the icon comes from the name, then aliases, then the line, then the deck, then the format; a secret category is never read', () => {
  const deck = auction([]);
  assert.equal(iconFor(item('a', 'Hot honey'), deck), '🍯');
  assert.equal(iconFor(item('a', 'Ren', { blurb: 'Angry chihuahua paired with a dim cat' }), deck), '🐕');
  assert.equal(iconFor(item('a', 'Ash Ketchum', { blurb: 'wants to catch Pokémon' }), deck), '⚡');
  assert.equal(iconFor(item('a', 'Zorblax'), { ...ranking([]), title: 'Things', topic: 'things, best to worst' }), '🏆');
  assert.equal(iconFor(item('a', 'Zorblax'), { ...ranking([]), topic: 'GTA 6 story missions, best to worst' }), '🎯');
  // A mystery draft's goal is the secret: an icon from it on every card would give it away.
  const secret = auction([], { secret: true, goal: 'the best pizza' });
  assert.equal(iconFor(item('a', 'Zorblax'), secret), '⭐');
});

test('a name card fits its name in at most three lines, escapes what libass would read, and uses the deck\'s colours', () => {
  for (const name of ['Tacos', 'A guy who knows karate', 'A ten-year food supply', 'Supercalifragilisticexpialidocious and a very long tail of words indeed']) {
    const { lines, size } = fitName(name);
    assert.ok(lines.length >= 1 && lines.length <= 3, name);
    assert.ok(size >= 28 && size <= 72, name);
  }
  assert.deepEqual(fitName('Tacos').lines, ['TACOS']);
  const spec = cardSpec(item('x', 'Evil {\\pos(0,0)} name'), auction([]));
  const ass = cardAss(spec);
  assert.ok(!ass.includes('pos(0,0)}'), 'an override in a name is not obeyed');
  assert.ok(ass.includes('EVIL\\NPOS(0,0)\\NNAME'), 'the words are kept, as plain text, one line each here');
  // #ffc145 is written as libass reads colours: blue, green, red.
  assert.ok(ass.includes('&H45C1FF&'));
  assert.deepEqual(deckColours({ ...auction([]), cardColours: { background: '#000000', ink: 'red' } } as Deck), { background: '#000000', ink: '#ffc145', text: '#ffffff' });
});

test('a card is drawn by ffmpeg in a scratch folder and copied into place', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'deck-assets-'));
  const calls: { args: string[]; cwd: string }[] = [];
  const out = path.join(dir, 'bunker', '_fallback', 'a.jpg');
  await renderCard(cardSpec(item('a', 'Radio'), auction([])), out, async (args, opts) => {
    calls.push({ args, cwd: opts.cwd });
    assert.ok(fs.existsSync(path.join(opts.cwd, 'card.ass')));
    await fsp.writeFile(path.join(opts.cwd, 'card.jpg'), 'jpeg');
  });
  assert.equal(calls.length, 1);
  assert.ok(calls[0]!.args.includes('subtitles=card.ass'));
  assert.ok(calls[0]!.args.some((arg) => arg.startsWith('color=c=0x1b2a41:s=512x512')));
  assert.equal(await fsp.readFile(out, 'utf8'), 'jpeg');
  assert.ok(!fs.existsSync(calls[0]!.cwd), 'the scratch folder is cleared away');
});

test('what an item shows: a real picture, else its fallback card, else nothing; a loaded deck shows the card', () => {
  const on = new Set(['bunker/radio.jpg', 'bunker/_fallback/tub.jpg']);
  const exists = (rel: string) => on.has(rel);
  const deck = auction([item('radio', 'Radio', { picture: 'bunker/radio.jpg' }), item('tub', 'Hot tub', { picture: '' }), item('gone', 'Gone', { picture: 'bunker/gone.jpg' })]);
  assert.deepEqual(deck.items.map((it) => pictureState('bunker', it, exists)), ['real', 'fallback', 'none']);
  const shown = withFallbackPictures(deck, exists, {});
  assert.deepEqual(shown.items.map((it) => it.picture), ['bunker/radio.jpg', 'bunker/_fallback/tub.jpg', 'bunker/gone.jpg']);
  assert.equal(deck.items[1]!.picture, '', 'the deck itself is not changed');
  assert.equal(withFallbackPictures(deck, exists, { YAPPED_FALLBACK_PICTURES: 'off' }), deck);
});

test('the plan: step 1 where a file is here, a card where not, a card made again only when its name or look changed', () => {
  const deck = auction([item('radio', 'Radio', { picture: 'bunker/radio.jpg' }), item('hot-tub', 'A hot tub', { picture: '' }), item('karate', 'A guy who knows karate', { picture: '' })]);
  const files = [{ rel: 'bunker/radio.jpg', deckId: 'bunker' }, { rel: 'bunker/a-hot-tub.jpg', deckId: 'bunker' }];
  const exists = (rel: string) => files.some((f) => f.rel === rel);
  const plan = planDeck(deck, { files, exists });
  assert.deepEqual(plan.real, { now: 1, after: 2 });
  assert.deepEqual(plan.items.map((step) => [step.itemId, step.link?.rel ?? null, step.card?.rel ?? null]), [
    ['hot-tub', 'bunker/a-hot-tub.jpg', null],
    ['karate', null, 'bunker/_fallback/karate.jpg'],
  ]);
  // Already made from the same name and look: nothing to do. Renamed: made again.
  const made = { karate: cardSpec(deck.items[2]!, deck) };
  const withCard = (rel: string) => exists(rel) || rel === 'bunker/_fallback/karate.jpg';
  const again = planDeck(deck, { files, exists: withCard, made, madeLook: 2 });
  assert.equal(again.items.find((s) => s.itemId === 'karate'), undefined);
  const renamed = planDeck({ ...deck, items: [deck.items[0]!, deck.items[1]!, { ...deck.items[2]!, name: 'A karate master' }] }, { files, exists: withCard, made, madeLook: 2 });
  assert.equal(renamed.items.find((s) => s.itemId === 'karate')?.card?.remake, true);
  // A format with no pictures plans nothing.
  assert.equal(planDeck({ id: 'n', title: 'N', format: 'guess-number', noun: 'age', items: [item('n-1', '1', { value: 1 })] } as Deck, { files }).pictured, false);
});

test('applying changes only the picture fields of matched items, makes the cards, and asks a switched-on provider (a fake)', async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'deck-assets-root-'));
  await fsp.mkdir(path.join(root, 'bunker'), { recursive: true });
  await fsp.writeFile(path.join(root, 'bunker', 'a-hot-tub.jpg'), 'tub');
  const deck = auction([item('hot-tub', 'A hot tub', { picture: '', blurb: 'Bubbles.' }), item('karate', 'A guy who knows karate', { picture: '' }), item('fog', 'A fog machine', { picture: '' })]);
  const deckFile = path.join(root, 'bunker.json');
  await fsp.writeFile(deckFile, `${JSON.stringify(deck, null, 2)}\n`);
  const asked: string[] = [];
  const fake: PictureProvider = {
    id: 'generate',
    switchName: 'YAPPED_PICTURES_GENERATE',
    cost: 'free (a fake)',
    async find(it) {
      asked.push(it.id);
      if (it.id !== 'fog') return null;
      await fsp.writeFile(path.join(root, 'bunker', 'fog.jpg'), 'painted');
      return 'bunker/fog.jpg';
    },
  };
  const rendered: string[] = [];
  const render = async (_spec: unknown, out: string) => {
    rendered.push(path.relative(root, out).split(path.sep).join('/'));
    await fsp.mkdir(path.dirname(out), { recursive: true });
    await fsp.writeFile(out, 'card');
  };
  const plan = await planFromDisk(deck, { root, providers: [fake], rejected: new Set() });
  const result = await applyPlan(plan, deck, { root, deckFile, render, providers: [fake] });
  assert.deepEqual(result.linked, ['hot-tub']);
  assert.deepEqual(result.provided, ['fog']);
  assert.deepEqual(asked.sort(), ['fog', 'karate'], 'only items with no file here are asked');
  assert.deepEqual(rendered.sort(), ['bunker/_fallback/fog.jpg', 'bunker/_fallback/karate.jpg']);
  const written = JSON.parse(await fsp.readFile(deckFile, 'utf8')) as AuctionDeck;
  assert.deepEqual(written.items.map((it) => it.picture), ['bunker/a-hot-tub.jpg', '', 'bunker/fog.jpg'], 'a fallback card is never written into the deck');
  assert.equal(written.items[0]!.blurb, 'Bubbles.');
  const manifest = JSON.parse(await fsp.readFile(path.join(root, 'bunker', '_fallback', 'cards.json'), 'utf8')) as { cards: Record<string, { icon: string }> };
  assert.equal(manifest.cards.karate?.icon, '🥋');
  // Run again: nothing left to do.
  const next = await planFromDisk(JSON.parse(await fsp.readFile(deckFile, 'utf8')) as Deck, { root, rejected: new Set() });
  assert.deepEqual(next.items, []);
});

test('the paid and online providers are off unless switched on, and switching on only builds them (nothing is called)', () => {
  assert.deepEqual(providerSwitches({}), { generate: false, web: false });
  assert.deepEqual(providerSwitches({ YAPPED_PICTURES_GENERATE: 'yes', YAPPED_PICTURE_DOWNLOAD: '1' }), { generate: false, web: false });
  assert.deepEqual(switchedOnProviders({}), []);
  const both = switchedOnProviders({ YAPPED_PICTURES_GENERATE: 'on', YAPPED_PICTURE_DOWNLOAD: 'licensed' });
  assert.deepEqual(both.map((p) => p.id), ['web', 'generate']);
  assert.ok(both.every((p) => p.cost.length > 20));
});

test('deck checks: a fallback card stands in for a missing picture with a warning, unless the deck requires real pictures', () => {
  const items = [item('a', 'Generator', { picture: 'bunker/a.jpg' }), item('b', 'Water filter', { picture: '' }), item('c', 'Radio', { picture: 'bunker/c.jpg' }), item('d', 'Shotgun', { picture: '' })];
  const deck = auction(items, { itemsPerGame: 4 });
  const noCards = (rel: string) => rel === 'bunker/a.jpg' || rel === 'bunker/c.jpg';
  const withCards = (rel: string) => noCards(rel) || rel === 'bunker/_fallback/b.jpg' || rel === 'bunker/_fallback/d.jpg';
  const codes = (d: Deck, exists: (rel: string) => boolean, dealt?: string[]) => deckChecks(d, { pictureExists: exists, ...(dealt ? { dealt } : {}) }).filter((c) => c.code.includes('picture'));
  // No cards: two of four dealt items have nothing to show, which blocks, as before.
  assert.deepEqual(codes(deck, noCards).map((c) => `${c.severity}:${c.code}`), ['block:too-few-pictures']);
  assert.deepEqual(codes(deck, noCards, ['a', 'b', 'c', 'd']).map((c) => `${c.severity}:${c.code}`), ['block:missing-picture']);
  assert.match(codes(deck, noCards, ['a', 'b', 'c', 'd'])[0]!.message, /resolve-pictures/);
  // Cards made: it records, with a warning naming them.
  const warned = codes(deck, withCards, ['a', 'b', 'c', 'd']);
  assert.deepEqual(warned.map((c) => `${c.severity}:${c.code}`), ['warn:fallback-picture']);
  assert.deepEqual(warned[0]!.itemIds, ['b', 'd']);
  assert.deepEqual(codes(deck, withCards).map((c) => `${c.severity}:${c.code}`), ['warn:fallback-picture']);
  // Only the dealt part matters.
  assert.deepEqual(codes({ ...deck, itemsPerGame: 2 }, withCards, ['a', 'c', 'b', 'd']), []);
  // A deck that requires real pictures still blocks, cards or not.
  const strict = { ...deck, picturesRequired: true } as Deck;
  assert.deepEqual(codes(strict, withCards, ['a', 'b', 'c', 'd']).map((c) => `${c.severity}:${c.code}`), ['block:missing-picture']);
  assert.match(codes(strict, withCards)[0]!.message, /requires them/);
  // A blind creator is told cards are standing in, never which items.
  const told = redactChecks(deckChecks(deck, { dealt: ['a', 'b', 'c', 'd'], pictureExists: withCards })).find((c) => c.code === 'fallback-picture');
  assert.equal(told?.message, 'Some items show a name card instead of a picture.');
  assert.ok(!JSON.stringify(told).includes('Shotgun'));
});

test('the repo decks that were refused for pictures now record, with name cards standing in (the cards are committed)', async () => {
  const pizza = await getDeck('dream-pizza');
  assert.equal(pizza.items.find((it) => it.id === 'hot-honey')?.picture, 'dream-pizza/_fallback/hot-honey.jpg');
  assert.equal(pizza.items.find((it) => it.id === 'bacon')?.picture, 'dream-pizza/bacon.jpg');
  // The olives file there is a prune: it was rejected, so the olives show a card.
  assert.equal(pizza.items.find((it) => it.id === 'olives')?.picture, 'dream-pizza/_fallback/olives.jpg');
  for (const id of ['dream-pizza', 'rank-gta-6-story-missions-cd0a', 'draft-bunker']) {
    const deck = await getDeck(id);
    const blocks = deckChecks(deck).filter((c) => c.severity === 'block' && c.code.includes('picture'));
    assert.deepEqual(blocks, [], id);
    for (const it of deck.items) assert.ok(it.picture && fs.existsSync(picturePath(it.picture)!), `${id}/${it.id}`);
  }
  const bunker = await getDeck('draft-bunker');
  assert.equal(bunker.items.find((it) => it.id === 'a-hot-tub')?.picture, 'draft-bunker/a-hot-tub.jpg');
  assert.ok(isFallbackPicture(bunker.items.find((it) => it.id === 'a-guy-who-knows-karate')?.picture));
});

test('a produced order still deals real pictures ahead of name cards, as it did before cards existed', async () => {
  // Cards stand in where a deck has none; they must not push a real picture out of the deal.
  const real = (rel: string) => !rel.includes('/_fallback/');
  for (const id of ['draft-the-next-james-bond-c192', 'scale-food', 'rank-superpowers']) {
    const deck = await getDeck(id);
    assert.ok(deck.items.some((it) => isFallbackPicture(it.picture)), `${id} shows at least one card`);
    const pictured = deck.items.filter((it) => it.picture && !isFallbackPicture(it.picture)).map((it) => it.id);
    for (let i = 0; i < 40; i++) {
      const order = seededOrder(deck, `s${i}`);
      const dealt = deckChecks(deck, { dealt: order.ids }).find((c) => c.code === 'fallback-picture');
      assert.equal(dealt, undefined, `${id} seed s${i} deals a name card while ${pictured.length} real pictures exist`);
    }
  }
  const card = item('b', 'Water filter', { picture: 'bunker/_fallback/b.jpg' });
  assert.equal(hasPicture(card, () => true), false, 'a name card is not a real picture');
  assert.equal(hasPicture(item('a', 'Generator', { picture: 'bunker/a.jpg' }), () => true), true);
});

test('a deck requiring real pictures lists its carded items as missing in the brief, as the checks block them', async () => {
  const items = [item('a', 'Generator', { picture: 'bunker/a.jpg' }), item('b', 'Water filter', { picture: 'bunker/_fallback/b.jpg' })];
  const exists = (rel: string) => rel === 'bunker/a.jpg' || rel === 'bunker/_fallback/b.jpg';
  const strict = { ...auction(items, { itemsPerGame: 2 }), picturesRequired: true } as Deck;
  assert.ok(deckChecks(strict, { pictureExists: exists, dealt: ['a', 'b'] }).some((c) => c.severity === 'block' && c.code === 'missing-picture'));
  assert.deepEqual(strict.items.filter((it) => !hasPicture(it, exists)).map((it) => it.id), ['b']);
});

test('addPictures never saves a card, searches an item never searched, and makes cards with no Gemini key', async () => {
  // forgetCards: what the deck file says comes back; a card never stays.
  const deck = auction([item('a', 'Generator', { picture: 'bunker/_fallback/a.jpg' }), item('b', 'Water filter', { picture: 'bunker/_fallback/b.jpg' }), item('c', 'Radio', { picture: 'bunker/c.jpg' }), item('d', 'Rope', { picture: 'bunker/_fallback/d.jpg' })]);
  forgetCards(deck, [{ id: 'a' }, { id: 'b', picture: '' }, { id: 'c', picture: 'bunker/c.jpg' }]);
  assert.deepEqual(deck.items.map((it) => it.picture), [undefined, '', 'bunker/c.jpg', undefined], 'never searched stays unsearched, tried stays tried, no file means never searched');
  assert.ok(!('picture' in deck.items[0]!), 'the field is gone, so the search takes it (picture === undefined)');
  // With no Gemini key there is no search, but the local name cards are still made (a fake maker here).
  const keys = { GEMINI_API_KEY: process.env.GEMINI_API_KEY, GOOGLE_API_KEY: process.env.GOOGLE_API_KEY };
  delete process.env.GEMINI_API_KEY;
  delete process.env.GOOGLE_API_KEY;
  try {
    const made: string[] = [];
    const fresh = auction([item('x', 'Ladder', { picture: 'not-a-deck-here-zz/_fallback/x.jpg' })], { id: 'not-a-deck-here-zz' });
    const found = await addPictures(fresh, { cards: async (d) => void made.push(d.id) });
    assert.equal(found, 0);
    assert.deepEqual(made, ['not-a-deck-here-zz']);
    assert.ok(!('picture' in fresh.items[0]!), 'the card it was loaded with is not kept');
    assert.ok(!fs.existsSync(path.join(path.dirname(picturePath('not-a-deck-here-zz/x.jpg')!), '..', '..', 'not-a-deck-here-zz.json')), 'no deck file written');
  } finally {
    for (const [k, v] of Object.entries(keys)) if (v !== undefined) process.env[k] = v;
  }
});

test('the image provider never paints over a file already there, and a blank run limit means the default', () => {
  const taken = new Set(['dream-pizza/olives.jpg']);
  assert.equal(freePicturePath('dream-pizza', 'olives', (rel) => taken.has(rel)), 'dream-pizza/olives-2.jpg');
  assert.equal(freePicturePath('dream-pizza', 'hot-honey', (rel) => taken.has(rel)), 'dream-pizza/hot-honey.jpg');
  assert.equal(freePicturePath('dream-pizza', 'olives', () => true), null);
  assert.equal(generateLimit({}), 10);
  assert.equal(generateLimit({ YAPPED_PICTURES_GENERATE_MAX: '' }), 10);
  assert.equal(generateLimit({ YAPPED_PICTURES_GENERATE_MAX: '  ' }), 10);
  assert.equal(generateLimit({ YAPPED_PICTURES_GENERATE_MAX: '3' }), 3);
  assert.equal(generateLimit({ YAPPED_PICTURES_GENERATE_MAX: '0' }), 0);
  assert.equal(generateLimit({ YAPPED_PICTURES_GENERATE_MAX: 'lots' }), 10);
});
