import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { Timeline } from '@yapped/shared';
import type { SessionEvent } from '../src/render/autoedit.js';
import type { Unit } from '../src/render/moments.js';
import { noShorts } from '../src/produce.js';
import { cardShorts, planFullGame, PLAYED_LIMIT_SEC, playedFromLines, shortSpan, toLength, turnMoments, wholeGameMoment } from '../src/render/whole-game.js';

// What the editorial evaluation of 2026-12-05 found in the whole-game cut, each on a session shaped like
// the real one it was found in (docs/studio/editorial-eval.md, group 3).

type Line = [Unit['speaker'], number, string, number?];
const unitsOf = (lines: Line[]): Unit[] => lines.map(([speaker, at, text, sec = 1.2]) => ({ speaker, startSec: at, endSec: at + sec, text })).sort((a, b) => a.startSec - b.startSec);

/** A blind ranking played as 13dad1 was: a mic check and a hello before the first item, five ranks, then the talk after it. */
function ranking() {
  const events: Record<string, unknown>[] = [{ t: 2.5, type: 'game', format: 'blind-ranking', title: 'Blind ranking: YouTubers', phase: 'intro', itemNumber: 0 }];
  const lines: Line[] = [
    ['creator', 2.4, "All right, my mic wasn't working.", 1.4],
    ['creator', 3.9, 'Can you hear me now?', 1.3],
    ['cohost', 7.6, "You'll completely ruin your dead last pick, Joel.", 2.8],
    ['creator', 10.5, 'All right, whatever you say.', 1.3],
  ];
  ["Ryan's World", 'Jake Paul', 'PewDiePie', 'Cocomelon', 'Mark Rober'].forEach((name, n) => {
    const t = 12.4 + n * 40;
    events.push({ t, type: 'game', format: 'blind-ranking', phase: 'placing', itemNumber: n + 1, item: name });
    lines.push(['producer', t + 0.2, n === 0 ? `First up: ${name}.` : `Next: ${name}.`, 1.2]);
    lines.push(['cohost', t + 2, 'Five.', 0.4], ['creator', t + 4, 'I would put him at four.', 1.5]);
    events.push({ t: t + 6, type: 'game', format: 'blind-ranking', phase: 'placed', itemNumber: n + 1, item: name });
    // (The last item's answer is the end of the game, below.)
    if (n < 4) lines.push(['cohost', t + 8, 'Four? That is way too high.', 1.6], ['creator', t + 11, 'He earned it, honestly.', 1.4]);
  });
  // After the last rank (at 178.4): the first exchange, then more talk, then talk about the set.
  lines.push(
    ['cohost', 180.4, 'Two?', 0.3],
    ['cohost', 180.9, 'My list is still right.', 1.3],
    ['creator', 183.2, 'Nah, I think I have a better list than you.', 2.2],
    ['creator', 185.6, 'Mark Rober is nice and all.', 1.5],
    ['creator', 187.5, 'PewDiePie entertained way more people for a longer time.', 3.9],
    ['creator', 196, "All right, let's get on to the next game, see ya.", 3.1],
    ['cohost', 200, 'Good game.', 0.7],
  );
  return { events: events as unknown as SessionEvent[], units: unitsOf(lines) };
}

test('a ranking starts on the reader naming the first item, not on the mic check before it', () => {
  const { events, units } = ranking();
  const span = shortSpan(units, events);
  assert.ok(span, 'a ranking has a span of its own, as an auction does');
  assert.equal(units[span.first]!.text, "First up: Ryan's World.");
  const plan = planFullGame(units, events)!;
  const said = plan.kept.map((i) => units[i]!.text);
  assert.ok(!said.some((text) => /mic|hear me|dead last pick|whatever you say/.test(text)), said.join(' | '));
});

test('a ranking ends on the first exchange after its last rank, not on the talk after the game', () => {
  const { events, units } = ranking();
  const span = shortSpan(units, events)!;
  assert.equal(units[span.last]!.text, 'Nah, I think I have a better list than you.');
  const said = planFullGame(units, events)!.kept.map((i) => units[i]!.text);
  assert.ok(said.includes('My list is still right.'));
  assert.ok(!said.some((text) => /next game|entertained/.test(text)), said.join(' | '));
  // The game's sign-off, said once the talk has moved on, is the Short's last line (13dad1, 5 Dec).
  assert.equal(units[span.codaFirst!]!.text, 'Good game.');
  assert.equal(units[planFullGame(units, events)!.kept.at(-1)!]!.text, 'Good game.');
});

test('a reply of a word or two runs on to the end of its breath, within about ten seconds', () => {
  // 424877: after the last rank Joel talks for seven seconds, and Gremlin answers "Five." and then the reason.
  const events = [{ t: 2.4, type: 'game', format: 'blind-ranking', phase: 'intro', itemNumber: 0 }] as Record<string, unknown>[];
  const lines: Line[] = [];
  ['Jordan', 'LeBron', 'Iverson'].forEach((name, n) => {
    const t = 12 + n * 20;
    events.push({ t, type: 'game', format: 'blind-ranking', phase: 'placing', itemNumber: n + 1, item: name });
    lines.push(['producer', t + 0.2, `Next: ${name}.`], ['creator', t + 2, 'Two.', 0.4]);
    events.push({ t: t + 3, type: 'game', format: 'blind-ranking', phase: 'placed', itemNumber: n + 1, item: name });
  });
  lines.push(
    ['creator', 56, 'No, you got that wrong, I think my ranking is way better, your end of the list is all wonky.', 6.9],
    ['cohost', 64.4, 'Five.', 0.4],
    ['cohost', 65, 'He only played basketball for one team.', 2.4],
    ['creator', 68, 'Whatever.', 0.5],
  );
  const units = unitsOf(lines);
  const span = shortSpan(units, events as unknown as SessionEvent[])!;
  assert.equal(units[span.last]!.text, 'He only played basketball for one team.');
});

test("a mystery draft read back to its last line ends on the exchange after it, and never on talk about the set", () => {
  // f9340e: the read-back ends "And finally, the Rock.", Gremlin and Joel answer it, and Joel goes on
  // about the producer being sluggish. The old span counted eight seconds of anything and ended there.
  const events: Record<string, unknown>[] = [{ t: 20, type: 'game', format: 'blind-auction', title: 'Mystery draft', phase: 'intro', itemNumber: 0, secret: true }];
  const lines: Line[] = [['creator', 20.4, 'Hello.', 0.5]];
  ['A comedian', 'A pizza guy', 'The Rock'].forEach((name, n) => {
    const t = 22 + n * 25;
    events.push({ t, type: 'game', format: 'blind-auction', phase: 'bidding', itemNumber: n + 1, item: name, secret: true });
    lines.push(['producer', t, `Next up is ${name}.`, 1.6], ['creator', t + 3, 'One dollar.', 0.8], ['cohost', t + 5, 'Take it.', 0.6]);
    events.push({ t: t + 7, type: 'game', format: 'blind-auction', phase: 'sold', itemNumber: n + 1, item: name, secret: true });
  });
  events.push({ t: 100, type: 'game', format: 'blind-auction', phase: 'finished', itemNumber: 3, secret: true, ending: 'reveal' });
  lines.push(
    ['producer', 100.1, 'The category was: people to be stuck in a lift with.', 4.3],
    ['cohost', 105, 'Twelve hours.', 1.1],
    ['producer', 108, 'Joel, you got a comedian.', 1.4],
    ['producer', 112, 'And finally, the Rock.', 1],
    ['cohost', 113.3, "Okay, the Rock's good.", 1.5],
    ['creator', 115.6, 'All right.', 0.4],
    ['creator', 116, 'We need to fix this interaction between the producer, me and Gremlin.', 3.5],
    ['creator', 120.1, "It's kind of sluggish.", 1.6],
  );
  const units = unitsOf(lines);
  const span = shortSpan(units, events as unknown as SessionEvent[])!;
  assert.equal(units[span.first]!.text, 'Next up is A comedian.');
  // ("All right." runs straight on into the talk about the set, 0 s later: the Short cannot end between
  // them, so it ends on the line before, which a pause follows.)
  assert.equal(units[span.last]!.text, "Okay, the Rock's good.");
});

test("a Who Am I card given up on ends counted from the line that reveals it, so the reaction to the reveal is kept", () => {
  // 0130bf who-2: Gremlin gives up, Joel says who it was four seconds later, and Gremlin answers that.
  const events: Record<string, unknown>[] = [{ t: 0.5, type: 'game', format: 'who-am-i', style: 'turns', phase: 'intro', guesser: null }];
  events.push({ t: 5, type: 'game', format: 'who-am-i', style: 'turns', phase: 'asking', guesser: 'cohost', cards: { creator: null, cohost: 'Iron Man' } });
  const lines: Line[] = [];
  for (let k = 0; k < 5; k++) lines.push(['cohost', 6 + k * 4, 'Am I a villain?', 1.4], ['creator', 8 + k * 4, 'No.', 0.4]);
  events.push({ t: 30, type: 'game', format: 'who-am-i', style: 'turns', phase: 'finished', guesser: 'cohost', cards: { creator: null, cohost: 'Iron Man' } });
  lines.push(
    ['cohost', 30.4, 'Fine.', 0.4],
    ['cohost', 31.1, 'I give up.', 0.8],
    ['cohost', 32.2, 'Tell me who I am.', 1.2],
    ['creator', 33.5, 'Iron Man, you were Iron Man.', 1.7],
    ['cohost', 37.6, 'Seriously?', 0.5],
    ['cohost', 38.8, 'Nobody could have got that from your answers.', 1.9],
    ['creator', 40.4, 'I would have got it off two questions.', 1.7],
    ['creator', 43.2, "The first two questions, no powers and part of the Avengers, the first person I think of is Iron Man, I don't know what's wrong with you.", 5.7],
  );
  const units = unitsOf(lines);
  const [card] = cardShorts(units, events as unknown as SessionEvent[], 60);
  const said = card!.units.map((i) => units[i]!.text);
  assert.ok(said.includes('Seriously?') && said.includes('Nobody could have got that from your answers.'), said.join(' | '));
  assert.ok(!said.some((text) => /first person I think of/.test(text)), said.join(' | '));
});

test('a game cut down for length keeps its ending: the reaction to the last result never goes first', () => {
  // b6e509: fitted to the limit, the longest lines went first, and the reply to the category was one of them.
  // Since 2026-12-07 nothing inside an item gives way either: only whole exchanges between items are
  // dropped, and a game still over the limit is cut into parts (whole-game-parts.test.ts).
  const { events, units } = ranking();
  const said = planFullGame(units, events, 30)!.kept.map((i) => units[i]!.text);
  for (const text of ['Two?', 'My list is still right.', 'Nah, I think I have a better list than you.']) assert.ok(said.includes(text), `${text}: ${said.join(' | ')}`);
  assert.equal(said.filter((text) => text === 'He earned it, honestly.').length, 4, 'each item keeps its reaction');
});

test('a whole game is fitted to the length it plays at, not its seconds of speech', () => {
  const { events, units } = ranking();
  // Every line kept plays with a second of pause either side of it: well over the limit at the first try.
  const slow = (beats: { startSec: number; endSec: number }[]) => playedFromLines(units)(beats) * 3;
  const fitted = toLength((limitSec) => {
    const plan = planFullGame(units, events, limitSec);
    return plan ? { plan, beats: plan.kept.map((i) => ({ startSec: units[i]!.startSec, endSec: units[i]!.endSec })) } : null;
  }, slow, 172);
  assert.ok(fitted, 'a cut that fits was found');
  assert.ok(fitted.playedSec <= PLAYED_LIMIT_SEC && fitted.playedSec > 0, String(fitted.playedSec));
  assert.equal(fitted.playedSec, slow(fitted.beats));
});

/** A session folder with only what the whole-game rules read: the events, the words, and the timeline. */
function sessionDir(events: Record<string, unknown>[], units: Unit[], durationSec: number) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whole-game-'));
  fs.mkdirSync(path.join(dir, 'events'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'edits'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'events', 'session.jsonl'), events.map((event) => JSON.stringify(event)).join('\n') + '\n');
  fs.writeFileSync(path.join(dir, 'events', 'words.json'), JSON.stringify(units.map(({ speaker, startSec, endSec, text }) => ({ speaker, startSec, endSec, text }))));
  const timeline = { durationSec, tracks: [], events: 'events/session.jsonl' } as unknown as Timeline;
  fs.writeFileSync(path.join(dir, 'timeline.json'), JSON.stringify(timeline));
  return { dir, timeline };
}

test('the whole game and each card keep the same id on every run, so a re-run never makes an -again copy', async () => {
  const names = { creator: 'Joel', cohost: 'Gremlin' };
  const was = process.env.YAPPED_MOCK_LLM;
  // (No real model: the title it would write is not what this is about.)
  process.env.YAPPED_MOCK_LLM = '1';
  try {
    const { events, units } = ranking();
    const game = sessionDir(events as unknown as Record<string, unknown>[], units, 210);
    fs.writeFileSync(path.join(game.dir, 'edits', 'whole-game.json'), '{}');
    // (Played as its stretches run: there are no tracks to measure here.)
    const whole = await wholeGameMoment(game.dir, game.timeline, names, (beats) => beats.reduce((sum, beat) => sum + beat.endSec - beat.startSec, 0));
    assert.equal(whole?.id, 'whole-game');
    assert.match(whole!.why, /seconds as it plays/);

    const cards: Record<string, unknown>[] = [{ t: 0.5, type: 'game', format: 'who-am-i', style: 'turns', phase: 'intro', guesser: null }];
    cards.push({ t: 5, type: 'game', format: 'who-am-i', style: 'turns', phase: 'asking', guesser: 'creator', cards: { creator: 'Thor', cohost: null } });
    const lines: Line[] = [];
    for (let k = 0; k < 4; k++) lines.push(['creator', 6 + k * 3, 'Am I a god?', 1], ['cohost', 7.5 + k * 3, 'Yes.', 0.4]);
    lines.push(['creator', 18, 'Am I Thor?', 0.8]);
    cards.push({ t: 19, type: 'game', format: 'who-am-i', style: 'turns', phase: 'solved', guesser: 'creator', cards: { creator: 'Thor', cohost: null } });
    lines.push(['cohost', 19.5, 'Yes, there it is.', 1]);
    const turns = sessionDir(cards, unitsOf(lines), 30);
    fs.writeFileSync(path.join(turns.dir, 'edits', 'who-1-creator.json'), '{}');
    const [card] = await turnMoments(turns.dir, turns.timeline, names);
    assert.equal(card?.id, 'who-1-creator');
  } finally {
    if (was === undefined) delete process.env.YAPPED_MOCK_LLM;
    else process.env.YAPPED_MOCK_LLM = was;
  }
});

test('the whole game it makes plays inside the limit, measured as the edit will play it (b6e509 played 182 s)', async () => {
  const names = { creator: 'Joel', cohost: 'Gremlin' };
  const was = process.env.YAPPED_MOCK_LLM;
  process.env.YAPPED_MOCK_LLM = '1';
  try {
    const { events, units } = ranking();
    const game = sessionDir(events as unknown as Record<string, unknown>[], units, 210);
    // The edit plays every stretch at its length plus a second for each line in it: the whole game, one
    // stretch of about 200 s, plays well over three minutes unless it is cut down to fit.
    const measured: number[] = [];
    const slow = (beats: { startSec: number; endSec: number }[]) => {
      const sec = beats.reduce((sum, beat) => sum + beat.endSec - beat.startSec + units.filter((unit) => unit.startSec < beat.endSec && unit.endSec > beat.startSec).length, 0);
      measured.push(sec);
      return sec;
    };
    assert.ok(slow([{ startSec: units[0]!.startSec, endSec: units.at(-1)!.endSec }]) > PLAYED_LIMIT_SEC, 'the uncut game is over the limit as it plays');
    const whole = await wholeGameMoment(game.dir, game.timeline, names, slow);
    assert.ok(whole, 'a whole game is made');
    assert.ok(measured.length > 1, 'it was measured as it plays');
    const playedSec = slow(whole.beats!);
    assert.ok(playedSec <= PLAYED_LIMIT_SEC, `plays ${playedSec} s`);
    assert.match(whole.why, new RegExp(`in ${Math.round(playedSec)} seconds as it plays`));
  } finally {
    if (was === undefined) delete process.env.YAPPED_MOCK_LLM;
    else process.env.YAPPED_MOCK_LLM = was;
  }
});

test('a session with no Shorts says why: no model key, or a format with no Short made by rule', () => {
  const game = (format: string) => [{ t: 1, type: 'game', format, phase: 'intro' }] as unknown as SessionEvent[];
  const noKey = noShorts(false, game('scale-battle'));
  assert.doesNotMatch(noKey, /worth a Short/);
  assert.match(noKey, /no model key/);
  assert.match(noKey, /scale-battle game has no Short made by rule/);
  assert.match(noShorts(false, game('blind-ranking')), /stopped too early/);
  assert.match(noShorts(false, game('blind-auction'), ['No whole-game Short: an edit needs the creator mic']), /could not be cut \(an edit needs the creator mic\)/);
  // A model that looked and chose nothing, in a session with no game, is the plain answer.
  assert.equal(noShorts(true, []), 'Nothing in this session was worth a Short');
});
