import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SessionEvent } from '../src/render/autoedit.js';
import type { Unit } from '../src/render/moments.js';
import { autoPicks } from '../src/autopilot.js';
import { cardShorts, gameItems, isMove, lastWithin, planFullGame, planWholeGame, shortSpan } from '../src/render/whole-game.js';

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

test('autopilot posts the whole-game Short first, as it is ranked (2026-12-07: the game is the Short)', () => {
  const short = (id: string, rank: number, extra = {}) => ({ id, title: id, rank, score: 8, why: '', rendered: true, ...extra });
  assert.deepEqual(autoPicks([short('a', 2), short('whole-game', 1, { whole: true })], 0, 5), ['whole-game', 'a']);
  assert.deepEqual(autoPicks([short('a', 2), short('whole-game', 1, { whole: true })], 0, 1), ['whole-game']);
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

/**
 * A build-off as it is played from 2026-11-25: a hello before anything is read, the reader's first
 * line naming the game and the first thing, two leftovers handed out by name with a line each, the
 * reader's closing line, the last beat, and then the talk that goes on after a game.
 */
function buildOff() {
  const events: Record<string, unknown>[] = [{ t: 0.4, type: 'game', format: 'blind-auction', title: 'Build your bunker', phase: 'intro', itemNumber: 0, secret: false }];
  const units: Unit[] = [];
  const say = (speaker: Unit['speaker'], at: number, text: string, sec = 1.2) => units.push({ speaker, startSec: at, endSec: at + sec, text });
  say('cohost', 1, "Hey. I'm after the doctor today.", 1.8);
  say('creator', 3.5, 'Oh, here we go.', 1);
  ['A doctor', 'A hot tub', 'Wi-Fi'].forEach((name, n) => {
    const t = 10 + n * 30;
    events.push({ t, type: 'game', format: 'blind-auction', phase: 'bidding', itemNumber: n + 1, item: name, secret: false });
    say('producer', t - 0.2, n === 0 ? `The first thing going in your bunker is ${name}.` : `The next thing is ${name}.`, 2);
    say('cohost', t + 3, "I'll go two.");
    say('creator', t + 5, 'Three.');
    say('cohost', t + 7, 'Take it.', 0.8);
    events.push({ t: t + 9, type: 'game', format: 'blind-auction', phase: 'sold', itemNumber: n + 1, item: name, secret: false });
    say('creator', t + 10, 'Love that, mine now.', 1.4);
  });
  // The leftovers, each on its board as it is named: a thing gone for nothing under the last item's number.
  [['A generator', 'Gremlin', 'It will do, I guess.'], ['Canned beans', 'Joel', 'Enjoy your beans, buddy.']].forEach(([thing, to, line], k) => {
    const t = 85 + k * 6;
    events.push({ t, type: 'game', format: 'blind-auction', phase: 'sold', itemNumber: 3, item: thing, handOut: true, secret: false });
    say('producer', t, `${thing} goes to ${to}.`, 1.6);
    say('cohost', t + 2.5, line!, 1.3);
  });
  events.push({ t: 100, type: 'game', format: 'blind-auction', phase: 'finished', itemNumber: 3, secret: false });
  say('producer', 100.1, "That's the auction.", 1.2);
  say('cohost', 103, 'I won that, easy.', 1.3);
  say('creator', 105.5, 'You have a hot tub.', 1.2);
  // The next conversation.
  say('creator', 118, 'Anyway, what did you eat today?', 1.6);
  say('cohost', 121, 'Nothing, I am a puppet.', 1.4);
  return { events: events as unknown as SessionEvent[], units: units.sort((a, b) => a.startSec - b.startSec) };
}

test("a build-off's Short starts on the reader's first line and ends on the last beat after its closing line", () => {
  const { events, units } = buildOff();
  const span = shortSpan(units, events)!;
  assert.equal(units[span.first]!.text, 'The first thing going in your bunker is A doctor.');
  assert.equal(units[span.last]!.text, 'You have a hot tub.');
  const plan = planFullGame(units, events)!;
  const said = plan.kept.map((i) => units[i]!.text);
  // The hello was for the call, and the talk after the game is the next conversation.
  assert.ok(!said.some((text) => /after the doctor|here we go|eat today|puppet/.test(text)), said.join(' | '));
  // Everything between is kept: each leftover by name and the line said to it, the closing line and the claim.
  for (const text of ['A generator goes to Gremlin.', 'It will do, I guess.', 'Canned beans goes to Joel.', 'Enjoy your beans, buddy.', "That's the auction.", 'I won that, easy.']) assert.ok(said.includes(text), text);
  // A leftover handed out is not one of the items, and does not move the last item's sale.
  const game = gameItems(events)!;
  assert.deepEqual(game.items.map((item) => item.name), ['A doctor', 'A hot tub', 'Wi-Fi']);
  assert.equal(game.items[2]!.settledSec, 79);
  const unsold = gameItems((events as unknown as Record<string, unknown>[]).filter((event) => !(event.phase === 'sold' && event.item === 'Wi-Fi')) as unknown as SessionEvent[])!;
  assert.equal(unsold.items[2]!.settledSec, unsold.items[2]!.endSec, 'a hand-out is not the sale of the item before it');
});

test("the tight cut keeps each thing handed out and the line said to it, and nothing before the reader's first line", () => {
  const { events, units } = buildOff();
  const plan = planWholeGame(units, events)!;
  const ending = plan.ending.map((i) => units[i]!.text);
  assert.deepEqual(ending, ['A generator goes to Gremlin.', 'It will do, I guess.', 'Canned beans goes to Joel.', 'Enjoy your beans, buddy.', "That's the auction.", 'I won that, easy.', 'You have a hot tub.']);
  const said = plan.kept.map((i) => units[i]!.text);
  assert.ok(!said.some((text) => /after the doctor|here we go|eat today/.test(text)), said.join(' | '));
});

test('a mystery draft ends within about eight seconds of the last line read back, as it will play', () => {
  const events: Record<string, unknown>[] = [{ t: 0.4, type: 'game', format: 'blind-auction', title: 'Mystery draft', phase: 'intro', itemNumber: 0, secret: true }];
  const units: Unit[] = [];
  const say = (speaker: Unit['speaker'], at: number, text: string, sec = 1.2) => units.push({ speaker, startSec: at, endSec: at + sec, text });
  ['A doctor', 'Wi-Fi', 'A hot tub'].forEach((name, n) => {
    const t = 3 + n * 25;
    events.push({ t, type: 'game', format: 'blind-auction', phase: 'bidding', itemNumber: n + 1, item: name, secret: true });
    say('producer', t - 0.2, `${n === 0 ? 'First up' : 'Next up'} is ${name}.`, 1.6);
    say('creator', t + 2, 'One.', 0.5);
    say('cohost', t + 4, 'You got it.', 0.8);
    events.push({ t: t + 6, type: 'game', format: 'blind-auction', phase: 'sold', itemNumber: n + 1, item: name, secret: true });
  });
  say('producer', 84, 'Joel, your list is done.', 1.5);
  events.push({ t: 87, type: 'game', format: 'blind-auction', phase: 'sold', itemNumber: 3, item: 'A tent', handOut: true, secret: true });
  say('producer', 87, "Gremlin, you're left with A tent.", 1.8);
  say('cohost', 89.5, 'A tent. Sure.', 1);
  events.push({ t: 93, type: 'game', format: 'blind-auction', phase: 'finished', itemNumber: 3, secret: true, ending: 'reveal' });
  say('producer', 93, 'The category was: things for a first date.', 2.5);
  say('cohost', 97, 'Oh no.', 0.6);
  say('producer', 100, 'Joel, you got A doctor.', 1.5);
  say('cohost', 103, 'Romantic.', 0.8);
  say('producer', 106, 'Then Wi-Fi.', 1);
  say('producer', 109, 'And finally, A hot tub.', 1.5);
  say('cohost', 112.5, 'A hot tub? On a date?', 1.2);
  events.push({ t: 115, type: 'game', format: 'blind-auction', phase: 'finished', itemNumber: 3, secret: true });
  say('cohost', 116, 'Fine, you win this one.', 1.4);
  say('creator', 118.5, 'Told you.', 0.7);
  say('creator', 135, "So what's next?", 1);
  units.sort((a, b) => a.startSec - b.startSec);
  const span = shortSpan(units, events as unknown as SessionEvent[])!;
  assert.equal(units[span.first]!.text, 'First up is A doctor.');
  assert.equal(units[span.last]!.text, 'Told you.');
  // As it will play: speech, and what is left of the pauses (a second at most each).
  const after = units.slice(units.findIndex((unit) => unit.text === 'And finally, A hot tub.') + 1, span.last + 1);
  const played = after.reduce((sum, unit, k) => sum + Math.min(1.1, unit.startSec - (k ? after[k - 1]!.endSec : 110.5)) + unit.endSec - unit.startSec, 0);
  assert.ok(played <= 8, String(played));
  // Every line read back is in the Short, the reader's and the reactions.
  const plan = planFullGame(units, events as unknown as SessionEvent[])!;
  const said = plan.kept.map((i) => units[i]!.text);
  for (const text of ['The category was: things for a first date.', 'Joel, you got A doctor.', 'Then Wi-Fi.', 'And finally, A hot tub.', 'Fine, you win this one.']) assert.ok(said.includes(text), text);
  assert.ok(!said.includes("So what's next?"));
});

test('what is said after a moment is counted as the Short will play it, and a speech or a long silence ends it', () => {
  const unit = (startSec: number, endSec: number): Unit => ({ speaker: 'cohost', startSec, endSec, text: 'Something.' });
  // Pauses of three seconds count as about one each, so all four lines of a second begin inside eight seconds.
  assert.equal(lastWithin([unit(3, 4), unit(7, 8), unit(11, 12), unit(15, 16)], 0, 8), 3);
  // A speech begun inside the time that runs well past it is left out.
  assert.equal(lastWithin([unit(1, 2), unit(3, 13)], 0, 8), 0);
  // Six seconds of nobody is the moment over.
  assert.equal(lastWithin([unit(1, 2), unit(9, 10)], 0, 8), 0);
  assert.equal(lastWithin([unit(9, 10)], 0, 8), -1);
});

test("a Who Am I card's Short starts on the title line and ends within six seconds of the reveal", () => {
  const events: Record<string, unknown>[] = [{ t: 0.5, type: 'game', format: 'who-am-i', style: 'turns', phase: 'intro', guesser: null }];
  const units: Unit[] = [];
  const say = (speaker: Unit['speaker'], at: number, text: string, sec = 1) => units.push({ speaker, startSec: at, endSec: at + sec, text });
  say('creator', 1, 'Okay, let us do this.', 1.5);
  events.push({ t: 5, type: 'game', format: 'who-am-i', style: 'turns', phase: 'asking', guesser: 'creator', cards: { creator: 'Thor', cohost: null } });
  say('cohost', 6.2, 'Guess your superhero.', 1);
  say('cohost', 7.3, 'Fewest questions wins.', 1);
  say('creator', 10, 'Am I a guy?');
  say('cohost', 12, 'Yeah.', 0.4);
  say('creator', 14, 'Do I have a hammer?');
  say('cohost', 16, 'Yes.', 0.4);
  say('creator', 18, 'Am I Thor?');
  events.push({ t: 19.2, type: 'game', format: 'who-am-i', style: 'turns', phase: 'solved', guesser: 'creator', cards: { creator: 'Thor', cohost: null } });
  say('cohost', 20.5, 'Yes! There it is.', 1);
  say('creator', 22.5, "Let's go!", 0.7);
  say('cohost', 24.3, 'Okay, fine.', 0.7);
  say('creator', 26, 'Wait, how did you even answer that so fast?', 2);
  events.push({ t: 40, type: 'game', format: 'who-am-i', style: 'turns', phase: 'asking', guesser: 'cohost', cards: { creator: null, cohost: 'Hulk' } });
  say('cohost', 41.5, 'Am I green?', 0.8);
  say('creator', 43, 'Yeah.', 0.4);
  say('cohost', 45, 'Am I angry a lot?', 1);
  say('creator', 47, 'Yes.', 0.4);
  say('cohost', 50, 'Am I Hulk?', 0.8);
  say('creator', 52, 'Yes!', 0.4);
  events.push({ t: 52.6, type: 'game', format: 'who-am-i', style: 'turns', phase: 'finished', guesser: 'cohost', cards: { creator: null, cohost: 'Hulk' } });
  say('cohost', 54, 'Hulk smash, baby.', 1);
  say('creator', 70, 'Good game.', 0.8);
  units.sort((a, b) => a.startSec - b.startSec);
  const cards = cardShorts(units, events as unknown as SessionEvent[], 80);
  assert.deepEqual(cards.map((card) => [card.guesser, card.card]), [['creator', 'Thor'], ['cohost', 'Hulk']]);
  const [thor, hulk] = cards;
  assert.equal(units[thor!.units[0]!]!.text, 'Guess your superhero.');
  assert.ok(thor!.startSec > 1.5 && thor!.startSec <= 6.2, String(thor!.startSec));
  const thorSaid = thor!.units.map((i) => units[i]!.text);
  assert.ok(thorSaid.includes('Okay, fine.') && !thorSaid.some((text) => /how did you|let us do this/.test(text)), thorSaid.join(' | '));
  assert.ok(thor!.endSec <= 25.4, String(thor!.endSec));
  // A later card starts where it goes on: nothing is read out between cards.
  assert.equal(units[hulk!.units[0]!]!.text, 'Am I green?');
  assert.ok(hulk!.endSec < 56 && !hulk!.units.some((i) => units[i]!.text === 'Good game.'));
});

test("the first card's Short starts with the card when he asks before the title, and a line that says the rule again later is no title", () => {
  const firstCard = (lines: [Unit['speaker'], number, string, number?][]) => {
    const events: Record<string, unknown>[] = [{ t: 0.5, type: 'game', format: 'who-am-i', style: 'turns', phase: 'intro', guesser: null }];
    events.push({ t: 5, type: 'game', format: 'who-am-i', style: 'turns', phase: 'asking', guesser: 'creator', cards: { creator: 'Thor', cohost: null } });
    const units: Unit[] = lines.map(([speaker, at, text, sec = 1]) => ({ speaker, startSec: at, endSec: at + sec, text }));
    units.push({ speaker: 'creator', startSec: 17, endSec: 18, text: 'Am I Thor?' });
    events.push({ t: 18.2, type: 'game', format: 'who-am-i', style: 'turns', phase: 'finished', guesser: 'creator', cards: { creator: 'Thor', cohost: null } });
    units.push({ speaker: 'cohost', startSec: 19, endSec: 20, text: 'Yes! There it is.' }, { speaker: 'creator', startSec: 21, endSec: 21.7, text: "Let's go!" });
    units.sort((a, b) => a.startSec - b.startSec);
    const [card] = cardShorts(units, events as unknown as SessionEvent[], 40);
    return card!.units.map((i) => units[i]!.text);
  };
  // He reads the screen and asks at once; the title it was cued for at the deal lands after his question.
  const asked = firstCard([
    ['creator', 6, 'Am I a guy?'],
    ['cohost', 7.6, 'Guess your Marvel character.', 1.2],
    ['cohost', 8.9, 'Fewest questions wins. Yeah.', 1.3],
    ['creator', 11, 'Am I an Avenger?'],
    ['cohost', 12.5, 'Yep.', 0.4],
  ]);
  assert.equal(asked[0], 'Am I a guy?', asked.join(' | '));
  // Its first line once the card is on is not the title; a later one says the rule again.
  const taunted = firstCard([
    ['cohost', 6.2, 'Okay, your card is on.', 1.2],
    ['cohost', 9.5, 'Fewest questions wins, by the way.', 1.5],
    ['creator', 12, 'Am I an Avenger?'],
    ['cohost', 13.5, 'Yep.', 0.4],
  ]);
  assert.equal(taunted[0], 'Okay, your card is on.', taunted.join(' | '));
  // The title said in one breath after a word of its own is still where the Short starts.
  const breath = firstCard([
    ['cohost', 6.2, 'Okay!', 0.4],
    ['cohost', 6.8, 'Guess your Marvel character.', 1.2],
    ['cohost', 8.1, 'Fewest questions wins.', 1],
    ['creator', 11, 'Am I an Avenger?'],
    ['cohost', 12.5, 'Yep.', 0.4],
  ]);
  assert.equal(breath[0], 'Guess your Marvel character.', breath.join(' | '));
});

test('a card it gets on its first question is still a Short of its own', () => {
  const events: Record<string, unknown>[] = [{ t: 0.5, type: 'game', format: 'who-am-i', style: 'turns', phase: 'intro', guesser: null }];
  const units: Unit[] = [];
  const say = (speaker: Unit['speaker'], at: number, text: string, sec = 1) => units.push({ speaker, startSec: at, endSec: at + sec, text });
  // A first card, played out, so that the card below is not the first.
  events.push({ t: 5, type: 'game', format: 'who-am-i', style: 'turns', phase: 'asking', guesser: 'creator', cards: { creator: 'Thor', cohost: null } });
  say('cohost', 6, 'Guess your Marvel character.', 1.2);
  for (let k = 0; k < 6; k++) {
    say('creator', 9 + k * 4, 'Am I a guy?');
    say('cohost', 11 + k * 4, 'Yeah.', 0.4);
  }
  events.push({ t: 34, type: 'game', format: 'who-am-i', style: 'turns', phase: 'solved', guesser: 'creator', cards: { creator: 'Thor', cohost: null } });
  say('cohost', 35, 'Yes! Thor.', 1);
  // Its card: it guesses right on its first question, the strongest Short a "fewest questions wins" game makes.
  events.push({ t: 40, type: 'game', format: 'who-am-i', style: 'turns', phase: 'asking', guesser: 'cohost', cards: { creator: null, cohost: 'Hulk' } });
  say('cohost', 41.5, 'Am I Hulk?', 0.8);
  say('creator', 43, 'What? Yes!', 0.8);
  events.push({ t: 43.9, type: 'game', format: 'who-am-i', style: 'turns', phase: 'solved', guesser: 'cohost', cards: { creator: null, cohost: 'Hulk' } });
  say('cohost', 45, 'First try, baby.', 1);
  say('creator', 46.5, 'No way.', 0.7);
  // The next card goes on after three seconds and two and a half of quiet (NEXT_CARD_AFTER, NEXT_CARD_GAP).
  events.push({ t: 51, type: 'game', format: 'who-am-i', style: 'turns', phase: 'asking', guesser: 'creator', cards: { creator: 'Iron Man', cohost: null } });
  for (let k = 0; k < 6; k++) {
    say('creator', 52 + k * 4, 'Do I fly?');
    say('cohost', 54 + k * 4, 'Yes.', 0.4);
  }
  events.push({ t: 77, type: 'game', format: 'who-am-i', style: 'turns', phase: 'finished', guesser: 'creator', cards: { creator: 'Iron Man', cohost: null } });
  units.sort((a, b) => a.startSec - b.startSec);
  const cards = cardShorts(units, events as unknown as SessionEvent[], 90);
  const hulk = cards.find((card) => card.card === 'Hulk');
  assert.ok(hulk, cards.map((card) => `${card.card} ${(card.endSec - card.startSec).toFixed(1)}s`).join(', '));
  assert.deepEqual(hulk.units.map((i) => units[i]!.text), ['Am I Hulk?', 'What? Yes!', 'First try, baby.', 'No way.']);
});

test("an item's result is kept in the cut when the lines chosen for it are all from before it went", () => {
  // b6e509 (5 Dec, arm C): the lasagne was given up at 102.5 s and logged sold at 142.05 s; both lines
  // chosen for it were from before 115 s, and the tight cut went to the next item with the sale never rung.
  const { events, units } = auction();
  for (const event of events) if (event.t === 22 && (event.type === 'sound' || event.phase === 'sold')) event.t = 50;
  units.push({ speaker: 'cohost', startSec: 50.6, endSec: 51.6, text: 'Fine. It is yours.' });
  units.sort((a, b) => a.startSec - b.startSec);
  const find = (text: string) => units.findIndex((unit) => unit.text === text);
  const plan = planWholeGame(units, events, { 1: [find("Let's go.")] }, 30)!;
  const first = plan.items[0]!.kept.map((i) => units[i]!);
  assert.ok(first.some((unit) => unit.endSec >= 47 && unit.startSec < 55), first.map((unit) => `${unit.startSec} ${unit.text}`).join(' | '));
});
