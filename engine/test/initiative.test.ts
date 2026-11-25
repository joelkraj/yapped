import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { GameState } from '@yapped/shared';

process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-initiative-'));
const { createInitiative, mayStartItself, NEW_THREAD_EVERY_MS, openerCue, QUIET_BEFORE_IT_SPEAKS_MS, SELF_START_QUIET_MS, STAY_ON_IT, threadClause, waitsOnThem } = await import('../src/cohost/initiative.js');
const { createWorn, earlierLines, plainOnDeck, recited, RECITED, runsOfThree, SAID_BEFORE, saidAgain, SPENT, wornIn } = await import('../src/cohost/worn.js');
type Thread = import('../src/cohost/initiative.js').Thread;

const board = (state: Record<string, unknown>) => state as unknown as GameState;

test('a line the cohost starts by itself waits for four seconds of quiet, for the ears, and on a voice that hears the room for the game', () => {
  const room = { micQuietMs: 4000, earsBusy: false, sounding: false, chain: false, waitsOnThem: false };
  assert.equal(SELF_START_QUIET_MS, 4000);
  assert.equal(mayStartItself(room), true);
  assert.equal(mayStartItself({ ...room, micQuietMs: 3999 }), false);
  assert.equal(mayStartItself({ ...room, earsBusy: true }), false, 'the ears are in the middle of a line of theirs');
  assert.equal(mayStartItself({ ...room, sounding: true }), false);
  // A voice that hears the room is deaf for the length of its own line: never while the game waits on their move.
  assert.equal(mayStartItself({ ...room, waitsOnThem: true }), false);
  // A voice that is handed its words: their move reaches the game through the ears whatever it is saying.
  assert.equal(mayStartItself({ ...room, chain: true, waitsOnThem: true }), true);
  // A game that fills a gap of its own may ask for less quiet than the clock does.
  assert.equal(mayStartItself({ ...room, micQuietMs: 2600 }, 2500), true);
});

test('the game is waiting on the creator through a live bid, a card on a head, and a rank or a choice that is theirs', () => {
  assert.equal(waitsOnThem(undefined), false);
  assert.equal(waitsOnThem(board({ format: 'blind-auction', phase: 'bidding' })), true);
  assert.equal(waitsOnThem(board({ format: 'blind-auction', phase: 'sold' })), false);
  assert.equal(waitsOnThem(board({ format: 'blind-auction', phase: 'choosing', chooser: 'creator' })), true);
  assert.equal(waitsOnThem(board({ format: 'blind-auction', phase: 'choosing', chooser: 'cohost' })), false);
  assert.equal(waitsOnThem(board({ format: 'blind-auction', phase: 'finished' })), false);
  assert.equal(waitsOnThem(board({ format: 'who-am-i', phase: 'asking', guesser: 'cohost' })), true);
  assert.equal(waitsOnThem(board({ format: 'who-am-i', phase: 'solved' })), false);
  assert.equal(waitsOnThem(board({ format: 'blind-ranking', phase: 'placing', placed: { creator: null, cohost: 2 } })), true);
  assert.equal(waitsOnThem(board({ format: 'blind-ranking', phase: 'placing', placed: { creator: 3, cohost: null } })), false);
  assert.equal(waitsOnThem(board({ format: 'top-ten', phase: 'guessing', guesser: 'creator' })), true);
  assert.equal(waitsOnThem(board({ format: 'top-ten', phase: 'guessing', guesser: 'cohost' })), false);
  assert.equal(waitsOnThem(board({ format: 'guess-number', phase: 'guessing' })), true);
});

test('the open-talk clock: a thread after eight to ten seconds of quiet, one a minute, a line that stays on it in between, never two without their answer', () => {
  const [least, most] = QUIET_BEFORE_IT_SPEAKS_MS;
  assert.deepEqual([least, most], [8000, 10_000]);
  const clock = createInitiative(() => 0.5); // the quiet it waits for is nine seconds
  const t0 = 1_000_000;
  const spoke = { theySpokeAt: 0, itSpokeAt: 0, talked: false };
  assert.equal(clock.due(t0, { ...spoke, quietMs: 8999 }), null);
  // Nothing has been said at all: it opens.
  assert.equal(clock.due(t0, { ...spoke, quietMs: 9000 }), 'thread');
  clock.started(t0, 'own');
  assert.equal(clock.lastThread(), 'own');
  // They have not said a word since: nothing more from it, however long the quiet (they may be away from the microphone).
  assert.equal(clock.due(t0 + 30_000, { theySpokeAt: 0, itSpokeAt: t0, talked: true, quietMs: 30_000 }), null);
  assert.equal(clock.due(t0 + 300_000, { theySpokeAt: t0 - 1, itSpokeAt: t0, talked: true, quietMs: 300_000 }), null);
  // They answered, it answered that, and it has gone quiet again inside the minute: it stays on the thread.
  const answered = { theySpokeAt: t0 + 5000, itSpokeAt: t0 + 7000, talked: true };
  assert.equal(clock.due(t0 + 20_000, { ...answered, quietMs: 8000 }), null, 'not quiet for long enough yet');
  assert.equal(clock.due(t0 + 20_000, { ...answered, quietMs: 9500 }), 'more');
  clock.started(t0 + 20_000);
  assert.equal(clock.lastThread(), 'own', 'a line that stays on the thread is not a new one');
  assert.equal(clock.due(t0 + 40_000, { ...answered, quietMs: 15_000 }), null, 'never two in a row without their answer');
  // A minute after the thread, with their answer in between: a new one.
  const later = { theySpokeAt: t0 + 45_000, itSpokeAt: t0 + 47_000, talked: true };
  assert.equal(clock.due(t0 + NEW_THREAD_EVERY_MS - 1, { ...later, quietMs: 9000 }), 'more');
  assert.equal(clock.due(t0 + NEW_THREAD_EVERY_MS, { ...later, quietMs: 9000 }), 'thread');
  // But a line of theirs it never answered is what it stays on, whatever the clock says.
  assert.equal(clock.due(t0 + 90_000, { theySpokeAt: t0 + 80_000, itSpokeAt: t0 + 47_000, talked: true, quietMs: 9000 }), 'more');
  // The quiet it waits for is drawn afresh each time, between eight and ten seconds.
  const rolls = [0, 0.999];
  const drawn = createInitiative(() => rolls.shift() ?? 0);
  assert.equal(drawn.due(t0, { ...spoke, quietMs: 8000 }), 'thread');
  drawn.started(t0, 'theirs');
  assert.equal(drawn.due(t0 + 20_000, { theySpokeAt: t0 + 1000, itSpokeAt: t0 + 2000, talked: true, quietMs: 9900 }), null);
  assert.equal(drawn.due(t0 + 20_000, { theySpokeAt: t0 + 1000, itSpokeAt: t0 + 2000, talked: true, quietMs: 9999 }), 'more');
});

test('what a new thread is made of is dealt, never the same kind twice running', () => {
  let roll = 0;
  const clock = createInitiative(() => roll);
  const all: Thread[] = ['theirs', 'own', 'topic', 'chat', 'bit'];
  assert.equal(clock.deal([]), null);
  assert.equal(clock.deal(all), 'theirs');
  roll = 0.999;
  assert.equal(clock.deal(all), 'bit');
  clock.started(0, 'bit');
  assert.equal(clock.deal(all), 'chat', 'not a bit again');
  roll = 0;
  clock.started(0, 'theirs');
  assert.equal(clock.deal(['theirs', 'own']), 'own');
  // The only thing there is to bring up is brought up again.
  assert.equal(clock.deal(['theirs']), 'theirs');
  // A question about them is dealt most (weights 3, 2, 2, 2, 1 of 10).
  const counts: Record<string, number> = {};
  const even = createInitiative(() => roll);
  for (let i = 0; i < 100; i++) {
    roll = (i + 0.5) / 100;
    const kind = even.deal(all)!;
    counts[kind] = (counts[kind] ?? 0) + 1;
  }
  assert.deepEqual(counts, { theirs: 30, own: 20, topic: 20, chat: 20, bit: 10 });
  // Its ways into its own life, and what a plain question about them is about, never come the same way twice running.
  roll = 0;
  const ways = [clock.ownLife(), clock.ownLife(), clock.ownLife(), clock.theirDay(), clock.theirDay()];
  assert.notEqual(ways[0], ways[1]);
  assert.notEqual(ways[1], ways[2]);
  assert.notEqual(ways[3], ways[4]);
});

test('a new thread is made of what the session has to hand, and a kind with nothing behind it is dealt past', () => {
  let roll = 0;
  const clock = createInitiative(() => roll);
  const taken: string[] = [];
  const nothing = { theirs: () => (taken.push('theirs'), null), bit: () => (taken.push('bit'), null), oldBit: () => (taken.push('oldBit'), null) };
  // Nothing remembered, no chat, no topics, no bit: a plain question about them, then its own small life, in turn.
  const first = clock.thread(nothing);
  assert.equal(first.kind, 'theirs');
  assert.equal(first.cue, 'It has gone quiet. Bring something up yourself, one line: a small real question about them: how their day has gone.');
  clock.started(0, first.kind);
  const second = clock.thread(nothing);
  assert.equal(second.kind, 'own');
  assert.equal(second.cue, 'It has gone quiet. Bring something up yourself, one line: something from your own small life last night.');
  clock.started(0, second.kind);
  // A bit is dealt and there is none, from this session or another day: it is dealt past, to what there is.
  roll = 0.999;
  taken.length = 0;
  const third = clock.thread(nothing);
  assert.deepEqual(taken, ['bit', 'oldBit', 'theirs']);
  assert.equal(third.kind, 'theirs');
  clock.started(0, third.kind);
  // With everything to hand, each kind is made of its own material, and only the one dealt is used up.
  const used: string[] = [];
  const full = {
    theirs: () => (used.push('theirs'), { text: 'Joel is scared of pigeons and denies it.', ago: '2 weeks ago', open: false }),
    topic: () => (used.push('topic'), { topic: 'GTA 6 is out', what: 'It came out on 19 November 2026.' }),
    chat: () => (used.push('chat'), { who: 'leetgamer5', text: 'ask him about the boat' }),
    bit: () => (used.push('bit'), 'I got beat up by a goose once'),
    oldBit: () => (used.push('oldBit'), { text: 'You call Joel the Anchovy King.', ago: '3 weeks ago' }),
  };
  roll = 0.999;
  const bit = clock.thread(full);
  assert.equal(bit.kind, 'bit');
  assert.match(bit.cue, /they said "I got beat up by a goose once"\.$/);
  assert.deepEqual(used, ['bit'], 'a bit of this session comes before a joke from another day');
  clock.started(0, bit.kind);
  roll = 0.6; // of theirs 3, own 2, topic 2, chat 2 (a bit was the last one): the topic
  used.length = 0;
  const topic = clock.thread(full);
  assert.equal(topic.kind, 'topic');
  assert.deepEqual(used, ['topic']);
  clock.started(0, topic.kind);
  // With no topic to hand it is not dealt at all, and its own small life uses nothing up.
  roll = 0.5; // of theirs 3, own 2, chat 2, bit 1: its own life
  used.length = 0;
  const own = clock.thread({ theirs: full.theirs, chat: full.chat, bit: full.bit, oldBit: full.oldBit });
  assert.equal(own.kind, 'own');
  assert.equal(used.length, 0);
  clock.started(0, own.kind);
  // The topics turn out to be all used: dealt, it has nothing, and something else is brought up.
  const chat = clock.thread({ ...full, topic: () => (used.push('topic'), null) }); // of theirs 3, topic 2, chat 2, bit 1: the topic
  assert.deepEqual(used, ['topic', 'chat']);
  assert.equal(chat.kind, 'chat');
  assert.match(chat.cue, /what leetgamer5 said in the chat a moment ago/);
});

test('every opener is the same ask with a clause for what of, a memory goes as a gist, and none tells them what to do', () => {
  const own = openerCue(threadClause.own('something from your own small life last night'));
  assert.equal(own, 'It has gone quiet. Bring something up yourself, one line: something from your own small life last night.');
  const left = openerCue(threadClause.theirs({ text: 'Joel brought this up about their own day while you two were playing: "I am having fries right now"', ago: '2 days ago', open: true }));
  assert.match(left, /one line: a question to them about something of theirs from 2 days ago that was left there, in a few words of your own and never in these words: Joel brought this up.*fries right now"\.$/);
  const known = openerCue(threadClause.theirs({ text: 'Joel is scared of pigeons and denies it.', ago: '2 weeks ago', open: false }));
  assert.match(known, /a question to them about something you know about them, in a few words of your own and never in these words: Joel is scared of pigeons and denies it\.$/);
  const day = openerCue(threadClause.theirDay('what they ate today'));
  assert.equal(day, 'It has gone quiet. Bring something up yourself, one line: a small real question about them: what they ate today.');
  const topic = openerCue(threadClause.topic({ topic: 'GTA 6 is out', what: 'It came out on 19 November 2026.' }));
  assert.match(topic, /put to them as a question: GTA 6 is out\. It came out on 19 November 2026\. That is newer than you know, and true\.$/);
  const chat = openerCue(threadClause.chat({ who: 'leetgamer5', text: 'ask him about the "boat" thing' }));
  assert.match(chat, /what leetgamer5 said in the chat a moment ago, answered for everyone to hear: "ask him about the 'boat' thing"\.$/);
  const long = 'I got beat up by a goose once, a goose, in front of my whole family at the lake';
  const bit = openerCue(threadClause.bit(long));
  // (Their own words, sixty characters of them at the most.)
  assert.match(bit, /a running bit from earlier, brought back changed and in a few words: they said "I got beat up by a goose once, a goose, in front of my whole"\.$/);
  const old = openerCue(threadClause.oldBit({ text: 'You call Joel the Anchovy King whenever he overpays.', ago: '3 weeks ago' }));
  assert.match(old, /a running joke the two of you have from 3 weeks ago, in passing and never in these words: You call Joel the Anchovy King whenever he overpays\.$/);
  // The creator's rule: company (itself, a thing, a question about them), never what they should do next.
  for (const cue of [own, left, known, day, topic, chat, bit, old, STAY_ON_IT]) {
    assert.match(cue, /^It has gone quiet\. /);
    assert.match(cue, /one line: /);
    assert.doesNotMatch(cue, /hurry|your (?:move|turn|go)\b|decide|guess|move on|next (?:item|card|round|question)|waiting on|get back to/i, cue);
  }
});

test('three words in a row it has said in two or more earlier sessions on the deck are worn, and the deck own names and bids are not', () => {
  assert.deepEqual([...runsOfThree("Big fire, and I'm the one holding it.")], ['big fire and', 'the one holding', 'one holding it']);
  const sessions = [
    ["Big fire, and I'm the one holding it.", 'Six.', 'A golden retriever eats a lot.', "I'll go six dollars.", 'Take it, big man.'],
    ['Big fire, and I am holding it.', 'A golden retriever eats a lot though.', "I'll go six dollars.", 'Take it.'],
    ["Big fire, and I'm the one holding it!", 'Useless without supplies.'],
  ];
  // Every game on the deck names its things and is full of bids: those are no habit.
  const plain = plainOnDeck(['Build your doomsday bunker', 'A golden retriever', 'Loyal. Eats a lot.']);
  assert.equal(plain('a golden retriever'), true);
  assert.equal(plain('retriever eats a'), true);
  assert.equal(plain("i'll go six"), true, 'a number');
  assert.equal(plain("fine i'll go"), true, 'how a bid opens');
  assert.equal(plain('the one holding'), false, '"one" is mostly not a number');
  assert.equal(plain('take it big'), true, 'the words of a move');
  assert.equal(plain('big fire and'), false);
  assert.deepEqual([...wornIn(sessions, plain)].sort(), ['big fire and', 'one holding it', 'the one holding']);
  // Said in one session only, it is not worn.
  assert.equal(wornIn(sessions, plain).has('useless without supplies'), false);

  const worn = createWorn(wornIn(sessions, plain));
  assert.equal(worn.said('Big fire, and I get to hold it.'), 'big fire and');
  // Told once, it is not told again for eight of its lines.
  for (let i = 0; i < 7; i++) assert.equal(worn.said("Big fire, and I'm the one holding it."), null);
  assert.equal(worn.said("Big fire, and I'm the one holding it."), 'big fire and');
  assert.equal(createWorn(new Set()).said("Big fire, and I'm the one holding it."), null);
  // What it is told names no words: a word named to it is a word it says.
  assert.doesNotMatch(SAID_BEFORE, /"|big fire/i);
});

test('a sentence said again a moment ago is known, and bare moves are not (rank 4 of 2026-11-25, second judging)', () => {
  // auction-gemini-scripted t=141.1 and 155.8, auction-gemini-replay t=144.1 and 146.6.
  assert.equal(saidAgain("I can't. I have one dollar.", ["I can't. I have one dollar.", 'Take it.']), 'I have one dollar.');
  assert.equal(saidAgain("The bid's already at four.", ['Two.', "The bid's already at four."]), "The bid's already at four.");
  // Near enough is enough.
  assert.equal(saidAgain('Honestly, the generator runs as long as the fuel lasts.', ['It runs as long as the fuel lasts.']), null, 'under 0.7 alike');
  assert.equal(saidAgain('It runs as long as the fuel lasts!', ['Okay. It runs as long as the fuel lasts.']), 'It runs as long as the fuel lasts!');
  // Bids, give-ups and two-word lines are meant to sound alike.
  for (const move of ['Take it.', "I'll go two.", 'Take it for four.', 'Six dollars, fine.', 'Wow. Okay.']) assert.equal(saidAgain(move, [move]), null, move);
  assert.equal(saidAgain('A new thing entirely.', []), null);
  // What it is told names no sentence.
  assert.doesNotMatch(SPENT, /"/);
});

test('a line of its own that was one of the examples it was shown is known, five words in order or 0.7 alike (rank 1 of 2026-11-25, second judging)', () => {
  const shown = ['I hate that that was smart.', "I didn't even want it. I wanted you to pay.", 'Nope.', "I'm going eight."];
  // auction-haiku-scripted t=124.0 and auction-gemini-scripted t=43.2, each said where it did not fit.
  assert.equal(recited('I hate that that was smart.', shown), 'I hate that that was smart.');
  assert.equal(recited("I didn't even want it. I wanted you to pay.", shown), "I didn't even want it. I wanted you to pay.");
  assert.equal(recited("Okay. I didn't even want it, honestly.", shown), "I didn't even want it. I wanted you to pay.", 'five words in order');
  assert.equal(recited('Six. I hate that, that was smart of you.', shown), 'I hate that that was smart.', 'one sentence of the line');
  // A short example is how anyone talks, and a bid is a bid.
  assert.equal(recited('Nope.', shown), null);
  assert.equal(recited("I'm going eight.", shown), null);
  assert.equal(recited('That was a smart pick, I hate it.', shown), null);
  assert.doesNotMatch(RECITED, /"/);
});

test('its lines in earlier sessions on a deck are read from the logs of those sessions, and nobody else\'s', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-logs-'));
  const log = (name: string, entries: (Record<string, unknown> | string)[]) => fs.writeFileSync(path.join(dir, name), entries.map((entry) => (typeof entry === 'string' ? entry : JSON.stringify(entry))).join('\n') + '\n');
  const bunker = { type: 'game', format: 'blind-auction', title: 'Build your "doomsday" bunker', phase: 'intro' };
  // An old log: no word on whose session it was.
  log('2026-11-20T01-00-00-000Z.jsonl', [{ type: 'reads', who: 'reader' }, bunker, { t: 5, type: 'cohost-said', text: 'Big fire, and I hold it.' }, { t: 6, type: 'cohost-said', text: '  ' }, { t: 7, type: 'you-text', text: 'Six.' }]);
  // A newer one says so, and its last line was cut short as the session ended.
  log('2026-11-21T01-00-00-000Z.jsonl', [{ type: 'session', persona: 'gremlin', deck: 'bunker' }, bunker, { t: 5, type: 'cohost-said', text: 'Take it.' }, '{"t":9,"type":"cohost-said","text":"Big fi']);
  // Another deck, another cohost, the session now running, and a file that is not a session.
  log('2026-11-22T01-00-00-000Z.jsonl', [{ type: 'game', title: 'Pizza auction' }, { t: 5, type: 'cohost-said', text: 'Anchovies. No.' }]);
  log('2026-11-23T01-00-00-000Z.jsonl', [{ type: 'session', persona: 'parrot' }, bunker, { t: 5, type: 'cohost-said', text: 'Squawk.' }]);
  log('2026-11-25T01-00-00-000Z.jsonl', [bunker, { t: 5, type: 'cohost-said', text: 'This very session.' }]);
  log('usage.jsonl', [bunker, { type: 'cohost-said', text: 'Not a session.' }]);
  const found = await earlierLines(dir, 'Build your "doomsday" bunker', { except: '2026-11-25T01-00-00-000Z.jsonl', persona: 'gremlin' });
  assert.deepEqual(found, [['Big fire, and I hold it.'], ['Take it.']]);
  // Only the latest few are read: this runs as a session starts.
  assert.deepEqual(await earlierLines(dir, 'Build your "doomsday" bunker', { except: '2026-11-25T01-00-00-000Z.jsonl', persona: 'gremlin', most: 3 }), [['Take it.']]);
  assert.deepEqual(await earlierLines(path.join(dir, 'nowhere'), 'Build your "doomsday" bunker'), []);
});

test('this week\'s topics are read from what is on file, never looked up, and not once they are a week old', async () => {
  const { keptTrends } = await import('../src/trends.js');
  const now = Date.parse('2026-11-25T20:00:00Z');
  assert.deepEqual(await keptTrends(now), [], 'nothing on file');
  const file = path.join(process.env.YAPPED_PROJECTS!, '_plan', 'trends.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const trends = [{ topic: 'GTA 6 is out', what: 'It came out on 19 November 2026.', argued: 'Whether the map is too big.', things: ['Jason', 'Lucia', 'Vice City', 'Leonida', 'Cal'] }];
  fs.writeFileSync(file, JSON.stringify({ at: new Date(now - 2 * 86_400_000).toISOString(), trends }));
  assert.deepEqual(await keptTrends(now), trends);
  fs.writeFileSync(file, JSON.stringify({ at: new Date(now - 9 * 86_400_000).toISOString(), trends }));
  assert.deepEqual(await keptTrends(now), []);
});

test('a running bit is from three of its lines back at least and never their latest line, and the first line after a game keeps how it was called (rank 26, review of 2026-11-25)', async () => {
  const { bitReady, calledGame } = await import('../src/cohost/initiative.js');
  // auction-sonnet-scripted 144.4 and 162.6: his last sentence said back as a bit.
  const latest = "You didn't win, you just stacked movies on a dead generator, Gremlin.";
  assert.equal(bitReady({ text: latest, lines: 30 }, 36, latest), false, 'their latest line');
  assert.equal(bitReady({ text: 'You bid like a scared accountant.', lines: 34 }, 36, latest), false, 'two of its lines back');
  assert.equal(bitReady({ text: 'You bid like a scared accountant.', lines: 33 }, 36, latest), true);
  // auction-haiku-scripted 155.0 and 172.8: conceded, then ran down what he had won with.
  assert.equal(calledGame('conceded'), 'You conceded this game: they won. Do not run down what they won with.');
  assert.equal(calledGame('claimed'), 'You claimed this game.');
  assert.equal(calledGame('open'), '');
  assert.equal(calledGame(undefined), '');
});
