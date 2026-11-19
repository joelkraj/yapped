import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SessionEvent } from '../src/render/autoedit.js';
import type { Unit } from '../src/render/moments.js';
import { autoPicks } from '../src/autopilot.js';
import { gameItems, isMove, planWholeGame } from '../src/render/whole-game.js';

/** A four-item auction, a minute an item, the way one is played here. */
function auction() {
  const events: Record<string, unknown>[] = [{ t: 0.4, type: 'game', format: 'blind-auction', title: 'Build your bunker', phase: 'intro', itemNumber: 0 }];
  const units: Unit[] = [];
  const say = (speaker: Unit['speaker'], at: number, text: string, sec = 1.2) => units.push({ speaker, startSec: at, endSec: at + sec, text });
  const names = ['A doctor', 'A hot tub', 'Wi-Fi', 'A pet tiger'];
  names.forEach((name, n) => {
    const t = 10 + n * 60;
    events.push({ t, type: 'game', format: 'blind-auction', phase: 'bidding', itemNumber: n + 1, item: name });
    say('producer', t - 0.2, `Next: ${name}.`);
    say('cohost', t + 2, "I'll go four.");
    say('creator', t + 4, 'Five.');
    say('cohost', t + 6, 'Six. I need this one.', 1.8);
    say('creator', t + 8, 'Seven?');
    say('cohost', t + 10, 'Take it for seven.');
    events.push({ t: t + 12, type: 'sound', name: 'sale' }, { t: t + 12, type: 'game', format: 'blind-auction', phase: 'sold', itemNumber: n + 1, item: name });
    say('cohost', t + 13, 'Damn it. I wanted that.', 1.5);
    say('creator', t + 15, "Let's go.", 0.8);
    say('creator', t + 20, 'Okay, so, the reason that is a good buy is that in a bunker you are going to want it every single day for years and years.', 9);
    say('cohost', t + 31, 'A bunker door does not care about any of that, and neither do I, because mine is better in every way there is.', 8);
    say('creator', t + 45, "All right, let's have the next one.", 1.5);
  });
  events.push({ t: 252, type: 'game', format: 'blind-auction', phase: 'finished', itemNumber: 4 });
  say('producer', 252.2, 'That is all of them. Whose lineup wins?', 2);
  say('cohost', 255, 'Mine. Not close.', 1.2);
  say('creator', 257, 'You have a hot tub and a tiger.', 1.8);
  say('creator', 262, 'And then I think we should probably talk about why you always do this in every single game we play.', 7);
  return { events: events as unknown as SessionEvent[], units: units.sort((a, b) => a.startSec - b.startSec) };
}

test("the game's record gives each item its stretch", () => {
  const game = gameItems(auction().events)!;
  assert.equal(game.format, 'blind-auction');
  assert.deepEqual(game.items.map((item) => item.name), ['A doctor', 'A hot tub', 'Wi-Fi', 'A pet tiger']);
  assert.equal(game.items[0]!.settledSec, 22);
  assert.equal(game.items[0]!.endSec, game.items[1]!.startSec);
  assert.equal(game.items[3]!.endSec, 252);
  assert.equal(game.finishedSec, 252);
  // A game that does not go item by item is not cut this way.
  assert.equal(gameItems([{ t: 1, type: 'game', format: 'who-am-i', phase: 'asking' } as unknown as SessionEvent]), null);
});

test('a bid, a pass and a rank are moves; a feeling is not', () => {
  const unit = (text: string, speaker: Unit['speaker'] = 'creator'): Unit => ({ speaker, startSec: 0, endSec: 1, text });
  for (const text of ['Six.', "I'll go four.", '$1.', 'Take it, have fun.', "I'm gonna pass.", 'Dead last.', 'You can have him for nine.']) assert.ok(isMove(unit(text)), text);
  for (const text of ['Damn it.', "Let's go.", 'Who needs a hot tub?']) assert.ok(!isMove(unit(text)), text);
  assert.ok(!isMove(unit('Next: Wi-Fi. Item one.', 'producer')));
});

test('the whole game is every item in about ten seconds each, and the end', () => {
  const { events, units } = auction();
  const plan = planWholeGame(units, events)!;
  const said = plan.kept.map((i) => units[i]!.text);
  // Every item is read, ends on its last move, and has the first thing said once it had gone.
  assert.equal(said.filter((text) => /^Next: /.test(text)).length, 4);
  assert.equal(said.filter((text) => text === 'Take it for seven.').length, 4);
  assert.equal(said.filter((text) => text === 'Damn it. I wanted that.').length, 4);
  for (const item of plan.items) assert.ok(item.sec >= 5 && item.sec <= 17, `${item.name}: ${item.sec}`);
  // The speeches and the housekeeping are what it leaves out.
  assert.ok(!said.some((text) => /every single day|bunker door|next one|always do this/.test(text)));
  // It closes on the reader's last line and a line each.
  assert.deepEqual(plan.ending.map((i) => units[i]!.text), ['That is all of them. Whose lineup wins?', 'Mine. Not close.', 'You have a hot tub and a tiger.']);
  assert.ok(plan.sec > 40 && plan.sec <= 100, String(plan.sec));
  assert.deepEqual(plan.kept, [...plan.kept].sort((a, b) => a - b));
});

test("a reader's choice of lines is used, unless it is no line at all", () => {
  const { events, units } = auction();
  const find = (text: string, nth = 0) => units.map((unit, i) => ({ unit, i })).filter(({ unit }) => unit.text === text)[nth]!.i;
  const plan = planWholeGame(units, events, { 1: [find("Let's go.")], 2: [find("All right, let's have the next one.", 1)] })!;
  const first = plan.items[0]!.kept.map((i) => units[i]!.text);
  assert.ok(first.includes("Let's go.") && !first.includes('Damn it. I wanted that.'));
  // Asked to keep "let's have the next one", it falls back to what was said as the item went.
  const second = plan.items[1]!.kept.map((i) => units[i]!.text);
  assert.ok(!second.some((text) => /next one/.test(text)) && second.includes('Damn it. I wanted that.'));
});

test('a tighter target keeps the reads and the last moves and drops the rest', () => {
  const { events, units } = auction();
  const loose = planWholeGame(units, events)!;
  const tight = planWholeGame(units, events, {}, 30)!;
  assert.ok(tight.sec < loose.sec);
  const said = tight.kept.map((i) => units[i]!.text);
  assert.equal(said.filter((text) => /^Next: /.test(text)).length, 4);
  assert.equal(said.filter((text) => text === 'Take it for seven.').length, 4);
});

test('a game that stopped after two items is not cut whole', () => {
  const { events, units } = auction();
  const early = events.filter((event) => event.t < 125);
  assert.equal(planWholeGame(units.filter((unit) => unit.startSec < 125), early), null);
});

test('autopilot never posts the whole-game Short', () => {
  const short = (id: string, extra = {}) => ({ id, title: id, rank: 1, score: 8, why: '', rendered: true, ...extra });
  assert.deepEqual(autoPicks([short('a'), short('whole-game', { whole: true })], 0, 5), ['a']);
});

test('a rank said after the item settled (a sealed one, opened) is still in the cut', () => {
  const events = [{ t: 0.4, type: 'game', format: 'blind-ranking', phase: 'intro', itemNumber: 0 }] as Record<string, unknown>[];
  const units: Unit[] = [];
  ['Time travel', 'Glowing', 'Flying'].forEach((name, n) => {
    const t = 10 + n * 30;
    events.push({ t, type: 'game', format: 'blind-ranking', phase: 'placing', itemNumber: n + 1, item: name });
    units.push({ speaker: 'producer', startSec: t - 0.2, endSec: t + 1, text: `Next: ${name}.` });
    units.push({ speaker: 'creator', startSec: t + 3, endSec: t + 4, text: 'I would put it at five.' });
    events.push({ t: t + 4.5, type: 'game', format: 'blind-ranking', phase: 'placed', itemNumber: n + 1, item: name });
    units.push({ speaker: 'cohost', startSec: t + 6, endSec: t + 6.8, text: 'Five?' });
    units.push({ speaker: 'cohost', startSec: t + 8, endSec: t + 10, text: 'Four. It ruins stealth.' });
  });
  // (The recording runs on after the last rank: this game never reached its ending.)
  events.push({ t: 95, type: 'you-stop' });
  const plan = planWholeGame(units, events as unknown as SessionEvent[])!;
  const said = plan.kept.map((i) => units[i]!.text);
  assert.equal(said.filter((text) => text === 'Four. It ruins stealth.').length, 3);
  assert.equal(said.filter((text) => text === 'I would put it at five.').length, 3);
});
