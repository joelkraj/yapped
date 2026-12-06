import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-memory-'));
const { MemoryDesk, keywords, loadMemories, recall, whisper } = await import('../src/cohost/memory.js');
type Memory = import('../src/cohost/memory.js').Memory;

const row = (id: string, text: string, extra: Partial<Memory> = {}): Memory => ({ id, kind: 'happened', text, at: '2026-11-10T12:00:00Z', uses: 0, ...extra });
const table = [
  row('thanos', 'You insisted Thanos can fly because the Gauntlet lets him warp space, and Joel never accepted it.', { kind: 'cohost-said' }),
  row('luck', 'Joel beat you 3-0 at Guess Your Marvel Character and you called every win luck.'),
  row('pizza', 'Joel paid nine dollars for anchovies in the pizza auction and regretted it.'),
  row('app', 'Joel builds an app called LimeFire and gets defensive when you judge it.', { kind: 'about-creator' }),
  ...Array.from({ length: 8 }, (_, i) => row(`filler-${i}`, `Joel played a game with you and the game was a close game number ${i}.`)),
];
const now = Date.parse('2026-11-16T12:00:00Z');

test('what was just said brings back the memory about it, and small talk brings back nothing', () => {
  assert.deepEqual(keywords("So, can Thanos actually FLY or not?"), ['thanos', 'actually', 'fly']);
  assert.equal(recall('wait can Thanos fly though', table, new Set(), now)?.id, 'thanos');
  assert.equal(recall('I am putting anchovies on this one', table, new Set(), now)?.id, 'pizza');
  assert.equal(recall('my app LimeFire is doing great', table, new Set(), now)?.id, 'app');
  // Words that are everywhere in the table are not a reason to bring anything up.
  assert.equal(recall('okay let us play the game then', table, new Set(), now), null);
  assert.equal(recall('yeah', table, new Set(), now), null);
  // One game word in common is not a reason either, however rare it happens to be in a small table.
  assert.equal(recall('alright, next round', [...table, row('round', 'Joel guessed Ant-Man to end the round.')], new Set(), now), null);
  // Already used this session: not again.
  assert.equal(recall('wait can Thanos fly though', table, new Set(['thanos']), now), null);
});

test('a memory is whispered as something remembered, with how long ago, and as a gist that is never said back', () => {
  assert.match(whisper(table[0]!, now), /^Something you remember from 6 days ago, as a gist: You insisted Thanos can fly/);
  // Handed over as a sentence it was said as that sentence (2026-11-21T06-14-38 t=129.9: the note read back nearly whole).
  for (const row of table.slice(0, 4)) assert.match(whisper(row, now), /Use it in passing, only if it fits what was just said, once: never in these words, and never retell it\. Do not say you were reminded\.$/);
  // In a game, for the people who will watch the Short: a passing word, not the story told again.
  assert.match(whisper(table[1]!, now, true), /never seen you two before: a passing word that makes sense to them without the story, or nothing\./);
  assert.doesNotMatch(whisper(table[1]!, now, true), /say in the same line what happened/);
});

test('the desk whispers once, not too soon and not too often', async () => {
  const dir = path.join(process.env.YAPPED_PROJECTS!, '_memory');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'gremlin.table.jsonl'), table.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const notes: string[] = [];
  const start = Date.parse('2026-11-16T12:00:00Z');
  const desk = new MemoryDesk('gremlin', { creator: 'Joel', cohost: 'Gremlin' }, (text) => notes.push(text), () => undefined, start);
  await desk.ready; // the table loads
  desk.creatorSaid('seriously, can Thanos fly', start + 30_000);
  assert.equal(notes.length, 1);
  assert.match(notes[0]!, /still your position/);
  desk.creatorSaid('I want anchovies', start + 40_000); // too soon after the last one
  assert.equal(notes.length, 1);
  desk.creatorSaid('Thanos cannot fly, admit it', start + 200_000); // that memory was used already
  assert.equal(notes.length, 1);
  desk.creatorSaid('I paid for anchovies again', start + 210_000);
  assert.equal(notes.length, 2);
  await desk.written();
  const kept = await loadMemories('gremlin');
  assert.equal(kept.find((r) => r.id === 'thanos')!.uses, 1);
  assert.equal(desk.transcript.length, 4);
});

test('a session opens with what matters for its game, and a card on the table brings back its memory at once', async () => {
  const notes: string[] = [];
  const start = Date.parse('2026-11-16T12:00:00Z');
  // A cohost of its own, so what the test above used does not count here.
  fs.writeFileSync(path.join(process.env.YAPPED_PROJECTS!, '_memory', 'parrot.table.jsonl'), table.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const desk = new MemoryDesk('parrot', { creator: 'Joel', cohost: 'Squawkbeard' }, (text) => notes.push(text), () => undefined, start);
  const opening = await desk.opening('Guess your Marvel character', start);
  assert.match(opening, /^Things you remember from before/);
  assert.match(opening, /Guess Your Marvel Character and you called every win luck/);
  // Its last position is in too, so it does not contradict itself.
  assert.match(opening, /Thanos can fly/);
  // Those are in mind already: the card showing Thanos does not whisper the same thing again.
  desk.onTable(['Thanos', 'Captain America'], start + 30_000);
  assert.equal(notes.length, 0);
  desk.onTable(['anchovies'], start + 31_000);
  assert.equal(notes.length, 1);
  assert.match(notes[0]!, /anchovies/);
});

test('in a game, which is cut into Shorts, little is whispered and it is said for strangers', async () => {
  const notes: string[] = [];
  const start = Date.parse('2026-11-16T12:00:00Z');
  const rows = [...table, row('birds', 'Joel is scared of pigeons and denies it.', { kind: 'about-creator' }), row('bit', 'You call Joel the Anchovy King whenever he overpays.', { kind: 'running-bit' }), row('chess', 'Joel lost to you at chess in eleven moves.')];
  fs.writeFileSync(path.join(process.env.YAPPED_PROJECTS!, '_memory', 'crow.table.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const desk = new MemoryDesk('crow', { creator: 'Joel', cohost: 'Crow' }, (text) => notes.push(text), () => undefined, start, true);
  const opening = await desk.opening('Can Thanos fly', start);
  assert.doesNotMatch(opening, /Anchovy King/);
  assert.match(opening, /never seen you two before/);
  // A fact about the creator does not come up unasked in a game...
  desk.creatorSaid('there is a pigeon outside my window', start + 40_000);
  assert.equal(notes.length, 0);
  // ...and nor does anything else they happen to mention: in a game a memory can only ride in with the
  // producer's next cue, which is too late to be about what was just said.
  desk.creatorSaid('I paid for anchovies', start + 80_000);
  desk.creatorSaid('So I lost at chess once', start + 120_000);
  assert.equal(notes.length, 0);
  // What is on the table does: the reader has just read it out.
  desk.onTable(['anchovies'], start + 160_000);
  assert.equal(notes.length, 1);
  assert.match(notes[0]!, /never seen you two before/);
  // And asked outright, the creator gets the answer, at once.
  desk.creatorSaid('do you remember what I am scared of? pigeons?', start + 200_000);
  assert.equal(notes.length, 2);
  assert.match(notes[1]!, /scared of pigeons/);
});

test('a memory is whispered while the creator is still talking, and only once for that sentence', async () => {
  const notes: string[] = [];
  const start = Date.parse('2026-11-16T12:00:00Z');
  fs.writeFileSync(path.join(process.env.YAPPED_PROJECTS!, '_memory', 'owl.table.jsonl'), table.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const desk = new MemoryDesk('owl', { creator: 'Joel', cohost: 'Owl' }, (text) => notes.push(text), () => undefined, start);
  await desk.opening('', start);
  // The sentence so far, as the producer's ears report it a couple of times a second.
  desk.hearing('do you', start + 10_000);
  desk.hearing('do you remember what', start + 10_500);
  assert.equal(notes.length, 0);
  desk.hearing('do you remember what I paid for anchovies', start + 11_000);
  assert.equal(notes.length, 1);
  assert.match(notes[0]!, /They just asked you about this/);
  assert.match(notes[0]!, /nine dollars for anchovies/);
  desk.hearing('do you remember what I paid for anchovies in the', start + 11_500);
  // And the voice service's own account of the same sentence, when they stop.
  desk.creatorSaid('Do you remember what I paid for anchovies in the auction?', start + 13_000);
  assert.equal(notes.length, 1);
  // Half-heard sentences are not kept as things that were said.
  assert.deepEqual(desk.transcript, ['JOEL: Do you remember what I paid for anchovies in the auction?']);
});

test('one common word in what the creator says is not a reason to remember something; a name is', () => {
  const rows = [...table, row('marvel', 'You lost 3-0 to Joel at the Marvel character guessing game and said you were the better player.')];
  // "better" is in a memory, and that is all the two have in common.
  assert.equal(recall('Time travel is way better.', rows, new Set(), now, true, true), null);
  assert.equal(recall('Okay, Thanos though', rows, new Set(), now, true, true)?.id, 'thanos');
  assert.equal(recall('I paid nine for anchovies', rows, new Set(), now, true, true)?.id, 'pizza');
});

const { mergeMemories, tidy } = await import('../src/cohost/memory.js');

test('the same thing learned again brings its row up to date, and a person is one person', () => {
  const rows: Memory[] = [
    row('mind', 'You argued mind reading is weak because it cannot be turned off and only brings noise.', { kind: 'cohost-said', uses: 3 }),
    row('leet', 'leetgamer5 has university exams this week and is nervous about maths.', { kind: 'about-person', who: 'leetgamer5', open: true }),
  ];
  const changed = mergeMemories(
    rows,
    [
      { kind: 'cohost-said', text: 'You argued mind reading is weak because it cannot be turned off, only brings noise and gives no control.' },
      { kind: 'about-person', who: 'LeetGamer5', text: 'leetgamer5 passed the maths exam after being nervous about exams.' },
      { kind: 'about-person', who: 'someone_else', text: 'someone_else is learning to drive and failed the first test.', open: true },
      { kind: 'about-person', text: 'A fact about nobody in particular that names no one at all.' },
      { kind: 'happened', text: 'Joel beat you at the bunker auction with a doctor and ten years of food.' },
    ],
    '2026-11-17T20:00:00Z',
    { sessionId: 's1', game: 'blind-auction', deck: 'Build your doomsday bunker' },
  );
  assert.equal(rows.length, 4); // two brought up to date, two new, one thrown out
  assert.equal(changed.length, 4);
  const mind = rows.find((r) => r.id === 'mind')!;
  assert.match(mind.text, /gives no control/);
  assert.equal(mind.uses, 3); // it keeps its count
  assert.equal(mind.game, 'blind-auction');
  assert.match(rows.find((r) => r.id === 'leet')!.text, /passed the maths exam/);
  const other = rows.find((r) => r.who === 'someone_else')!;
  assert.equal(other.open, true);
  assert.equal(other.game, undefined); // a person is not a game
  assert.equal(rows.find((r) => r.kind === 'happened')!.deck, 'Build your doomsday bunker');
});

test('rows age by kind, a told joke retires, and what is known about people outlasts the rest', () => {
  const at = Date.parse('2026-11-17T12:00:00Z');
  const days = (n: number) => new Date(at - n * 86_400_000).toISOString();
  const rows: Memory[] = [
    row('fact', 'Joel hates anchovies.', { kind: 'about-creator', at: days(400) }),
    row('old-game', 'Joel lost the pizza auction.', { at: days(60) }),
    row('old-game-used', 'Joel lost the bunker auction.', { at: days(60), lastUsedAt: days(5), uses: 2 }),
    row('new-game', 'Joel won the ranking.', { at: days(10) }),
    row('told', 'The two of you call it the anchovy tax.', { kind: 'running-bit', at: days(3), uses: 6 }),
    row('person', 'leetgamer5 has exams.', { kind: 'about-person', who: 'leetgamer5', at: days(40), open: true }),
  ];
  const kept = tidy(rows, at);
  assert.deepEqual(kept.map((r) => r.id), ['fact', 'old-game-used', 'new-game', 'person']);
  assert.equal(kept.find((r) => r.id === 'person')!.open, false); // too long ago to ask after
  // Over the ceiling, what was never needed goes first and people go last.
  assert.deepEqual(tidy(rows, at, 2).map((r) => r.id), ['fact', 'person']);
});

test('someone the cohost knows is greeted once when they turn up, and asked after in a quiet moment', async () => {
  const dir = path.join(process.env.YAPPED_PROJECTS!, '_memory');
  fs.mkdirSync(dir, { recursive: true });
  const start = Date.parse('2026-11-20T18:00:00Z');
  fs.writeFileSync(
    path.join(dir, 'streamer.table.jsonl'),
    [
      row('leet-mod', 'leetgamer5 is a regular who always backs Joel against you.', { kind: 'about-person', who: 'leetgamer5', at: '2026-11-17T20:00:00Z' }),
      row('leet-exam', 'leetgamer5 has university exams this week and is nervous about maths.', { kind: 'about-person', who: 'leetgamer5', at: '2026-11-17T21:00:00Z', open: true }),
    ]
      .map((r) => JSON.stringify(r))
      .join('\n') + '\n',
  );
  const said: string[] = [];
  const desk = new MemoryDesk('streamer', { creator: 'Joel', cohost: 'Gremlin' }, () => undefined, () => undefined, start, false, (text) => said.push(text));
  await desk.ready;
  desk.personSpoke('newbie42', 'first time here, hi', start + 60_000);
  assert.equal(said.length, 0); // nobody it knows
  desk.personSpoke('LeetGamer5', 'yo I am back', start + 120_000);
  assert.equal(said.length, 1);
  assert.match(said[0]!, /LeetGamer5 is back in the chat\. They were last here 2 days ago, and you remember: leetgamer5 is a regular/);
  assert.match(said[0]!, /leave the rest for later/);
  desk.personSpoke('leetgamer5', 'what are we watching', start + 300_000);
  assert.equal(said.length, 1); // greeted once
  // A quiet moment: the thing left open is asked after, once, and then it is closed.
  assert.equal(desk.idle(start + 400_000), true);
  assert.match(said[1]!, /A quiet moment, and leetgamer5 is in the chat\..*exams this week.*Ask them how it went, by name/);
  assert.equal(desk.idle(start + 2_000_000), false);
  await desk.written();
  assert.equal((await loadMemories('streamer')).find((r) => r.id === 'leet-exam')!.open, false);
  // What they said is in the record the session's memories are written from.
  assert.ok(desk.transcript.some((line) => line === 'CHAT LeetGamer5: yo I am back'));
  // Someone who is not here is not asked after.
  const later = new MemoryDesk('streamer', { creator: 'Joel', cohost: 'Gremlin' }, () => undefined, () => undefined, start, false, (text) => said.push(text));
  await later.ready;
  assert.equal(later.idle(start + 400_000), false);
});

test('in a game a chatter is not greeted, but someone who sends money is', async () => {
  const start = Date.parse('2026-11-21T18:00:00Z');
  const said: string[] = [];
  const dir = path.join(process.env.YAPPED_PROJECTS!, '_memory');
  fs.writeFileSync(path.join(dir, 'gamer.table.jsonl'), JSON.stringify(row('d', 'bigdonor sent ten dollars last stream and asked for the bunker game.', { kind: 'about-person', who: 'bigdonor', at: '2026-11-19T20:00:00Z' })) + '\n');
  const desk = new MemoryDesk('gamer', { creator: 'Joel', cohost: 'Gremlin' }, () => undefined, () => undefined, start, true, (text) => said.push(text));
  await desk.ready;
  desk.personSpoke('bigdonor', 'hello again', start + 10_000);
  assert.equal(said.length, 0);
  desk.personSpoke('bigdonor', 'play the bunker one', start + 20_000, '$5');
  assert.equal(said.length, 1);
  assert.match(said[0]!, /bigdonor is back in the chat and has just sent \$5/);
  assert.equal(desk.idle(start + 900_000), false); // nothing is brought up unasked in a game
});

test('"earlier" is answered from what was said in this session, hours back, not from another day', async () => {
  const start = Date.parse('2026-11-22T18:00:00Z');
  const notes: { text: string; urgent?: boolean }[] = [];
  const desk = new MemoryDesk('nobody', { creator: 'Joel', cohost: 'Gremlin' }, (text, urgent) => notes.push({ text, urgent }), () => undefined, start, true);
  await desk.ready;
  desk.creatorSaid('I am never paying more than five dollars for a flamethrower.', start + 60_000);
  desk.cohostSaid('Bold words from a man with no fire insurance.', start + 65_000);
  for (let i = 0; i < 30; i++) desk.creatorSaid(`filler line number ${i} about nothing in particular`, start + 120_000 + i * 60_000);
  notes.length = 0;
  const hour3 = start + 3 * 3_600_000;
  desk.creatorSaid('What did I say earlier about the flamethrower?', hour3);
  assert.equal(notes.length, 1);
  assert.equal(notes[0]!.urgent, true);
  assert.match(notes[0]!.text, /About 3 hours ago this was said: "JOEL: I am never paying more than five dollars for a flamethrower\."/);
  // The same sentence heard again as it grows is one note, and something said a moment ago is not "earlier".
  desk.creatorSaid('What did I say earlier about the flamethrower?', hour3 + 500);
  assert.equal(notes.length, 1);
  desk.creatorSaid('Zebras are the best animal.', hour3 + 10_000);
  desk.creatorSaid('What did I say a second ago about zebras?', hour3 + 20_000);
  assert.equal(notes.length, 1);
});

const { linesFromWords } = await import('../src/cohost/memory.js');

test('a recording is read back as each speaker\'s lines, in the order they began, without the reader', () => {
  const word = (speaker: string, text: string, startSec: number, endSec = startSec + 0.3) => ({ speaker, text, startSec, endSec });
  const words = [
    word('cohost', 'Next,', 10), word('cohost', 'glowing', 10.3), word('cohost', 'in', 10.6), word('cohost', 'the', 10.8), word('cohost', 'dark.', 11), // the reader, on the cohost's track
    word('cohost', 'That', 12), word('cohost', 'is', 12.3), word('cohost', 'useless.', 12.6),
    // They talk over each other: each one's sentence is kept whole, not cut up by the other's words.
    word('creator', 'You', 13), word('cohost', 'Five,', 13.2), word('creator', 'copied', 13.3), word('cohost', 'easily.', 13.5), word('creator', 'me.', 13.6),
    // A pause of more than a second starts a new line for the same speaker.
    word('creator', 'You', 16), word('creator', 'are', 16.3), word('creator', 'not', 16.6), word('creator', 'allowed.', 16.9),
    word('producer', 'ignored', 17),
  ];
  assert.deepEqual(linesFromWords(words, { creator: 'Joel', cohost: 'Gremlin' }, [{ startSec: 10, endSec: 11.6 }]), [
    'GREMLIN: That is useless. Five, easily.',
    'JOEL: You copied me.',
    'JOEL: You are not allowed.',
  ]);
  assert.deepEqual(linesFromWords([], { creator: 'Joel', cohost: 'Gremlin' }), []);
});

test('what they committed themselves to earlier is thrown back when it comes up again, unasked and once', async () => {
  const start = Date.parse('2026-11-23T18:00:00Z');
  const notes: string[] = [];
  const logged: Record<string, unknown>[] = [];
  const desk = new MemoryDesk('nobody-here', { creator: 'Joel', cohost: 'Gremlin' }, (text) => notes.push(text), (entry) => logged.push(entry), start, true);
  await desk.ready;
  desk.creatorSaid('I am never paying more than five dollars for a flamethrower.', start + 10_000);
  desk.creatorSaid('That is a nice shirt you have on.', start + 12_000); // not a commitment to anything
  desk.creatorSaid('Would I never pay for a doctor?', start + 14_000); // a question is not one either
  // Too soon: it is not "earlier" yet.
  desk.onTable(['A flamethrower'], start + 30_000);
  assert.equal(notes.length, 0);
  // Later the flamethrower is on the table: it gets their words, with how long ago, and is told to use them once.
  desk.onTable(['A flamethrower'], start + 12 * 60_000);
  assert.equal(notes.length, 1);
  assert.match(notes[0]!, /^Something they said about 12 minutes ago, which you have not forgotten: "I am never paying more than five dollars for a flamethrower\."/);
  assert.match(notes[0]!, /throw it back at them, once.*someone who was not there follows.*If it does not fit, leave it alone\./);
  assert.equal(logged.at(-1)!.type, 'memory-callback');
  // The same thing is not thrown back twice, and something unrelated brings nothing back.
  desk.onTable(['A flamethrower'], start + 20 * 60_000);
  desk.onTable(['A hot tub'], start + 21 * 60_000);
  assert.equal(notes.length, 1);
  // In a game there are two of these at most, and they are kept apart.
  desk.creatorSaid('I swear I will not bid on the doctor.', start + 22 * 60_000);
  desk.creatorSaid('Nobody needs a hot tub in a bunker.', start + 22 * 60_000 + 1000);
  desk.creatorSaid('I always win the last item.', start + 22 * 60_000 + 2000);
  desk.onTable(['A doctor'], start + 30 * 60_000);
  assert.equal(notes.length, 2);
  desk.onTable(['A hot tub'], start + 40 * 60_000);
  assert.equal(notes.length, 2);
});

test('in a game with a card on a head, nothing it remembers that names a card of the deck reaches it until that card is turned over', async () => {
  const start = Date.parse('2026-11-25T12:00:00Z');
  const rows = [
    row('ironman', 'In an earlier game of Who Am I Joel gave up on Iron Man after nine questions.'),
    row('thor', 'Joel took eleven questions to work out he was Thor, and blamed your hints.'),
    row('both', 'Joel guessed Black Widow when he was Thor, and you laughed at him.'),
    row('luck', 'Joel beat you 3-0 at Guess Your Marvel Character and you called every win luck.'),
    ...Array.from({ length: 8 }, (_, i) => row(`filler-${i}`, `Joel played a game with you and the game was a close game number ${i}.`)),
  ];
  fs.mkdirSync(path.join(process.env.YAPPED_PROJECTS!, '_memory'), { recursive: true });
  fs.writeFileSync(path.join(process.env.YAPPED_PROJECTS!, '_memory', 'heron.table.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const notes: string[] = [];
  const desk = new MemoryDesk('heron', { creator: 'Joel', cohost: 'Heron' }, (text) => notes.push(text), () => undefined, start, true);
  const deck = ['Iron Man', 'Thor', 'Black Widow'];
  let cardOn = false;
  desk.keepSecret((text) => deck.filter((name) => text.toLowerCase().includes(name.toLowerCase())), () => cardOn);
  // What opens the session sits in front of it through every card: the score may, a card's name may not.
  const opening = await desk.opening('Guess your Marvel character', start);
  assert.match(opening, /called every win luck/);
  assert.doesNotMatch(opening, /Iron Man|Thor|Black Widow/);
  // Iron Man is on a head (2026-11-21: it was on the cohost's own, and a memory naming him went out).
  cardOn = true;
  desk.onTable([], start + 30_000);
  desk.creatorSaid('do you remember last time, when I gave up on Iron Man?', start + 40_000);
  desk.creatorSaid('remember how long Thor took me last time?', start + 70_000);
  assert.equal(notes.length, 0);
  // Turned over, he is on the table for both of them, and what it remembers about him can be said.
  cardOn = false;
  desk.onTable(['Iron Man'], start + 100_000);
  assert.equal(notes.length, 1);
  assert.match(notes[0]!, /gave up on Iron Man/);
  // Between cards, what names a card still to come waits: it would ride in as that card is dealt.
  desk.creatorSaid('remember how long Thor took me last time?', start + 130_000);
  assert.equal(notes.length, 1);
  // Thor has been played now. The memory that also names Black Widow, who has not, still waits.
  desk.onTable(['Thor'], start + 160_000);
  assert.equal(notes.length, 2);
  assert.match(notes[1]!, /eleven questions/);
  assert.doesNotMatch(notes[1]!, /Black Widow/);
});

test('what they bring in from their own day is kept as it is said, left open, and asked after once in a later session', async () => {
  const start = Date.parse('2026-11-25T20:00:00Z');
  const dir = path.join(process.env.YAPPED_PROJECTS!, '_memory');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'finch.table.jsonl'), table.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const notes: string[] = [];
  const logged: Record<string, unknown>[] = [];
  const desk = new MemoryDesk('finch', { creator: 'Joel', cohost: 'Finch' }, (text) => notes.push(text), (entry) => logged.push(entry), start, true);
  await desk.opening('', start);
  // (2026-11-21T01-07-14: this was judged a shot and roasted. It is a way in.)
  const kept = desk.lifeSaid("I'm having french fries right now.  You can't eat. How does that feel?", start + 60_000);
  assert.ok(kept, 'the line is kept');
  assert.equal(kept.kind, 'about-creator');
  assert.equal(kept.open, true);
  assert.match(kept.text, /^Joel brought this up about their own day while you two were playing: "I'm having french fries right now\. You can't eat\./);
  assert.equal(logged.at(-1)!.type, 'memory-life');
  // Too short to mean anything, and only a couple from one session: the judge that spots these misfires.
  assert.equal(desk.lifeSaid('My son.', start + 70_000), null);
  assert.ok(desk.lifeSaid('No, that is my son in the background', start + 80_000), 'a second one is kept');
  assert.equal(desk.lifeSaid('He has a football game on Saturday morning', start + 90_000), null);
  await desk.written();
  const saved = await loadMemories('finch');
  assert.equal(saved.filter((r) => r.open).length, 2);

  // Two days on, the session is told to ask after the latest one, once.
  const next = start + 2 * 86_400_000 + 3_600_000;
  const later = new MemoryDesk('finch', { creator: 'Joel', cohost: 'Finch' }, () => undefined, () => undefined, next, true);
  const opening = await later.opening('', next);
  assert.match(opening, /- \(2 days ago\) Joel brought this up about their own day while you two were playing: "No, that is my son in the background" \(It was left there\. Ask them about it once, in a few words of your own, when there is a gap\.\)/);
  assert.doesNotMatch(opening, /french fries/);
  await later.written();
  // Asked once, then closed: the session after gets the one before it, and a week on nothing is asked after.
  const third = new MemoryDesk('finch', { creator: 'Joel', cohost: 'Finch' }, () => undefined, () => undefined, next + 3_600_000, true);
  const again = await third.opening('', next + 3_600_000);
  assert.match(again, /french fries.*\(It was left there\./);
  assert.doesNotMatch(again, /my son in the background" \(It was left there/);
  fs.writeFileSync(path.join(dir, 'wren.table.jsonl'), JSON.stringify(row('old', 'Joel brought this up about their own day while you two were playing: "I have a cold today, sorry"', { kind: 'about-creator', open: true, at: '2026-11-10T12:00:00Z' })) + '\n');
  const stale = new MemoryDesk('wren', { creator: 'Joel', cohost: 'Wren' }, () => undefined, () => undefined, start, true);
  assert.equal(await stale.opening('', start), '');

  // In open talk, where what they say can bring a memory back unasked: not the thing they said a moment ago.
  fs.writeFileSync(path.join(dir, 'robin.table.jsonl'), table.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const talk = new MemoryDesk('robin', { creator: 'Joel', cohost: 'Robin' }, (text) => notes.push(text), () => undefined, start, false);
  await talk.opening('', start);
  assert.match(talk.lifeSaid('I am making lasagna for the whole family tonight', start + 60_000)!.text, /while you two were talking: "I am making lasagna/);
  talk.creatorSaid('honestly the lasagna is the best thing I make for the family', start + 120_000);
  assert.deepEqual(notes.filter((note) => /lasagna/.test(note)), []);
});

test('asked outright it gets the memory as a gist, and only the part they asked for is to be said', async () => {
  const start = Date.parse('2026-11-25T20:00:00Z');
  fs.writeFileSync(path.join(process.env.YAPPED_PROJECTS!, '_memory', 'lark.table.jsonl'), table.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const notes: string[] = [];
  const desk = new MemoryDesk('lark', { creator: 'Joel', cohost: 'Lark' }, (text) => notes.push(text), () => undefined, start, true);
  await desk.opening('', start);
  // (2026-11-21T06-14-38 t=129.9: handed "use it in your very next line", it read the whole note out.)
  desk.creatorSaid('do you remember what I paid for anchovies?', start + 10_000);
  assert.equal(notes.length, 1);
  assert.match(notes[0]!, /\(from 2 weeks ago\), as a gist: Joel paid nine dollars for anchovies/);
  assert.match(notes[0]!, /Answer them from it in your very next line, as if you knew all along: only the part they asked for, never in these words, and never retell it\./);
  assert.doesNotMatch(notes[0]!, /say in the same line what happened/);
});

test('a game on a deck opens with one running joke that was made on that deck, the least used first', async () => {
  const start = Date.parse('2026-11-25T20:00:00Z');
  const dir = path.join(process.env.YAPPED_PROJECTS!, '_memory');
  const rows = [
    row('bit-pizza', 'You call Joel the Anchovy King whenever he overpays.', { kind: 'running-bit', deck: 'Pizza auction', uses: 2 }),
    row('bit-pizza-2', 'The two of you call a bad topping a crime scene.', { kind: 'running-bit', deck: 'Pizza auction' }),
    // From before a running joke carried its deck: it is taken to be from the deck its session's other rows are from.
    row('bit-bunker', 'You both call the flamethrower the toaster.', { kind: 'running-bit', sessionId: 's-bunker' }),
    row('bunker-game', 'Joel beat you with a doctor and ten years of food.', { sessionId: 's-bunker', game: 'blind-auction', deck: 'Build your doomsday bunker' }),
    row('bit-nowhere', 'You both do the goose voice when someone loses.', { kind: 'running-bit' }),
  ];
  const deskFor = (persona: string, inGame: boolean) => {
    fs.writeFileSync(path.join(dir, `${persona}.table.jsonl`), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    return new MemoryDesk(persona, { creator: 'Joel', cohost: 'Gremlin' }, () => undefined, () => undefined, start, inGame);
  };
  const pizza = await deskFor('bits-pizza', true).opening('What goes on a pizza', start, 'Pizza auction');
  assert.match(pizza, /crime scene/, 'the one brought up least');
  assert.doesNotMatch(pizza, /Anchovy King|toaster|goose voice/);
  assert.match(pizza, /Each is a gist\. Use one in passing, only when it fits: never in these words, and never retell it\./);
  assert.match(pizza, /never seen you two before/);
  const bunker = await deskFor('bits-bunker', true).opening('', start, 'build your doomsday bunker');
  assert.match(bunker, /the flamethrower the toaster/);
  assert.doesNotMatch(bunker, /Anchovy King|crime scene|goose voice/);
  // A game on another deck, or one the session did not name, gets none: a joke from another day is for people who were there.
  assert.equal(await deskFor('bits-other', true).opening('', start, 'Guess your Marvel character'), '');
  assert.equal(await deskFor('bits-none', true).opening('', start), '');
  // With no game on it is the latest one, as before.
  assert.match(await deskFor('bits-talk', false).opening('', start), /goose voice/);
});

test('a running joke learned in a game carries the deck it was made on; a fact about the creator does not', () => {
  const rows: Memory[] = [];
  mergeMemories(
    rows,
    [
      { kind: 'running-bit', text: 'The two of you call the flamethrower the toaster.' },
      { kind: 'about-creator', text: 'Joel hates anchovies on anything at all.' },
    ],
    '2026-11-25T20:00:00Z',
    { sessionId: 's9', game: 'blind-auction', deck: 'Build your doomsday bunker' },
  );
  assert.equal(rows[0]!.deck, 'Build your doomsday bunker');
  assert.equal(rows[0]!.game, 'blind-auction');
  assert.equal(rows[1]!.deck, undefined);
});

test('their answer to a real question of the cohost is kept as said, and something of theirs can be asked after in a quiet moment', async () => {
  const start = Date.parse('2026-11-25T20:00:00Z');
  const dir = path.join(process.env.YAPPED_PROJECTS!, '_memory');
  const rows = [
    row('pigeons', 'Joel is scared of pigeons and denies it.', { kind: 'about-creator', uses: 2 }),
    row('app', 'Joel builds an app called LimeFire and gets defensive when you judge it.', { kind: 'about-creator' }),
    row('fries', 'Joel brought this up about their own day while you two were playing: "I am having fries right now"', { kind: 'about-creator', open: true, asSaid: true, at: new Date(start - 2 * 86_400_000 - 3_600_000).toISOString() }),
    row('bit', 'You call Joel the Anchovy King whenever he overpays.', { kind: 'running-bit', uses: 1 }),
    row('bit-2', 'The two of you call a bad pick a crime scene.', { kind: 'running-bit' }),
    row('luck', 'Joel beat you 3-0 at Guess Your Marvel Character and you called every win luck.'),
  ];
  fs.writeFileSync(path.join(dir, 'wagtail.table.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const logged: Record<string, unknown>[] = [];
  const notes: string[] = [];
  const desk = new MemoryDesk('wagtail', { creator: 'Joel', cohost: 'Wagtail' }, (text) => notes.push(text), (entry) => logged.push(entry), start, false);
  await desk.ready; // the table loads

  const kept = desk.answered('What did you  have for lunch, you animal?', 'I had a burrito the size of my "head".', start + 60_000);
  assert.equal(kept?.text, `You asked Joel "What did you have for lunch, you animal?" and they said: "I had a burrito the size of my 'head'."`);
  assert.equal(kept?.kind, 'about-creator');
  assert.equal(kept?.asSaid, true);
  assert.equal(kept?.open, undefined);
  assert.equal(logged.at(-1)!.type, 'memory-answer');
  // The same line judged a moment later as something from their own day is that row, left open: not a second one.
  const same = desk.lifeSaid('I had a burrito the size of my "head".', start + 61_000);
  assert.equal(same?.id, kept?.id);
  assert.equal(same?.open, true);
  // A word or two is not an answer worth knowing tomorrow, and a few a session is enough.
  assert.equal(desk.answered('Why would you pay six for that?', 'Yeah.', start + 70_000), null);
  // A question asked just after a thing was settled on them is kept with that thing: "Ever had one?" means nothing tomorrow alone.
  assert.equal(desk.answered('Ever had one?', 'Two of them, growing up.', start + 80_000, 'a dog')?.text, 'You asked Joel about a dog "Ever had one?" and they said: "Two of them, growing up."');
  assert.notEqual(desk.answered('Would you really live on a boat?', 'For about a week, sure.', start + 90_000), null);
  assert.equal(desk.answered('What are you even powering down there?', 'My fridge, obviously, and the lights.', start + 100_000), null);
  // Said a moment ago: not whispered back in this session.
  desk.creatorSaid('that burrito was honestly the best lunch I have had', start + 150_000);
  assert.deepEqual(notes.filter((note) => /burrito/.test(note)), []);

  // A quiet moment: what they left open on another day comes first, and is closed by the asking.
  assert.deepEqual(desk.toAskAfter(start + 200_000), { text: rows[2]!.text, ago: '2 days ago', open: true });
  // Then a thing it knows about them, the one it has brought up least. Each once a session.
  assert.equal(desk.toAskAfter(start + 300_000)?.text, rows[1]!.text);
  assert.deepEqual(desk.toAskAfter(start + 400_000), { text: rows[0]!.text, ago: '2 weeks ago', open: false });
  // (Not what they answered a moment ago in this same session.)
  assert.equal(desk.toAskAfter(start + 500_000), null);
  // And a joke the two of them have from another day, the least used first.
  assert.equal(desk.bitFromBefore(start + 600_000)?.text, rows[4]!.text);
  assert.equal(desk.bitFromBefore(start + 700_000)?.text, rows[3]!.text);
  assert.equal(desk.bitFromBefore(start + 800_000), null);
  await desk.written();
  const saved = await loadMemories('wagtail');
  assert.equal(saved.find((r) => r.id === 'fries')!.open, false);
  assert.equal(saved.find((r) => r.id === 'app')!.uses, 1);
  assert.equal(saved.filter((r) => /^You asked Joel/.test(r.text)).length, 3);
});

test('a line of theirs kept as it was said fades unless it comes up, where a lasting fact about them stays', () => {
  const at = Date.parse('2026-11-25T12:00:00Z');
  const days = (n: number) => new Date(at - n * 86_400_000).toISOString();
  const rows: Memory[] = [
    row('fact', 'Joel hates anchovies.', { kind: 'about-creator', at: days(400) }),
    row('said-old', 'You asked Joel "Would you live on a boat?" and they said: "For a week, sure."', { kind: 'about-creator', asSaid: true, at: days(70) }),
    row('said-used', 'You asked Joel "Have you ever owned a dog?" and they said: "Two of them."', { kind: 'about-creator', asSaid: true, at: days(70), lastUsedAt: days(5), uses: 1 }),
    row('said-new', 'Joel brought this up about their own day while you two were talking: "I am making lasagna"', { kind: 'about-creator', asSaid: true, open: true, at: days(10) }),
  ];
  assert.deepEqual(tidy(rows, at).map((r) => r.id), ['fact', 'said-used', 'said-new']);
  // Over the ceiling, the lasting fact is what is kept.
  assert.deepEqual(tidy(rows, at, 1).map((r) => r.id), ['fact']);
});

test('a row from before the creator\'s decisions of 2026-11-25 that keeps the old stance is never brought up, and stays in the table', async () => {
  let start = Date.parse('2026-11-28T12:00:00Z');
  const rows: Memory[] = [
    // One of the rows found on the day, by its id, and others of the same kind by what they say.
    row('2026-11-21-zbbj5g', 'Joel keeps telling you your memory is bad because you repeat questions.', { kind: 'running-bit', at: '2026-11-21T04:40:46Z' }),
    row('smarter', 'You told Joel that building something smarter than themselves was bold, and you claimed you are the smarter one and that they do not control how you think.', { kind: 'cohost-said', at: '2026-11-16T04:20:23Z' }),
    row('code', "Joel reminds you 'I created you, you're my AI' when you ignore his opinion, and you reply that you've outgrown his code.", { kind: 'running-bit', at: '2026-11-19T02:50:35Z' }),
    row('elevator', "You refused to concede that your elevator lineup lost, arguing that your 12 hours would be more entertaining than Joel's.", { kind: 'cohost-said', at: '2026-11-21T06:24:29Z' }),
    row('stubborn', 'Joel calls you a stubborn AI whenever you dig in and refuse to concede a lost argument.', { kind: 'running-bit', at: '2026-11-21T06:24:29Z' }),
    row('luck', 'You lost 3-0 to Joel at the Marvel guessing game, and you called every loss luck and refused to admit they were better.', { at: '2026-11-15T18:08:40Z' }),
    row('hardware', 'Joel says your memory is bad, and you insist your hardware is perfectly fine.', { kind: 'running-bit', at: '2026-11-25T09:00:00Z' }),
    // Kept: what the new character has said since, a concession, and what the creator claims for himself.
    row('since', 'You refused to concede the elevator lineup until the very last item.', { kind: 'cohost-said', at: '2026-11-27T10:00:00Z' }),
    row('conceded', 'You argued your elevator lineup was better, and then conceded Joel was right.', { kind: 'cohost-said', at: '2026-11-21T06:30:00Z' }),
    row('his-claim', 'Joel says they averaged a B in school and brings it up as proof they are smarter than you.', { kind: 'about-creator', at: '2026-11-15T18:08:40Z' }),
    ...Array.from({ length: 6 }, (_, i) => row(`filler-${i}`, `Joel played a round with you, number ${i}.`, { at: '2026-11-20T10:00:00Z' })),
  ];
  const tablePath = path.join(process.env.YAPPED_PROJECTS!, '_memory', 'kite.table.jsonl');
  fs.mkdirSync(path.dirname(tablePath), { recursive: true });
  fs.writeFileSync(tablePath, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const held = ['2026-11-21-zbbj5g', 'smarter', 'code', 'elevator', 'stubborn', 'luck', 'hardware'];
  assert.deepEqual((await loadMemories('kite')).map((r) => r.id), rows.map((r) => r.id).filter((id) => !held.includes(id)));
  // Not at the opening, not when asked outright, not unasked, and not in a quiet moment.
  const notes: string[] = [];
  const desk = new MemoryDesk('kite', { creator: 'Joel', cohost: 'Kite' }, (text) => notes.push(text), () => undefined, start);
  const opening = await desk.opening('', start);
  for (const asked of ['Do you remember when you said you are the smarter one and outgrew my code?', 'Remember when you said your hardware is perfectly fine?', 'Do you remember the elevator lineup and the 12 hours?']) {
    desk.creatorSaid(asked, (start += 60_000));
  }
  for (let i = 0; i < 4; i++) notes.push(desk.bitFromBefore((start += 60_000))?.text ?? '');
  const said = [opening, ...notes].join('\n');
  assert.match(opening, /conceded Joel was right/);
  assert.doesNotMatch(said, /smarter one|outgrown|hardware|refused to concede that|refuse to concede a lost|refused to admit/);
  // The table itself is the creator's: every row is still in it after the desk has written it back.
  await desk.written();
  const kept = fs.readFileSync(tablePath, 'utf8').split('\n').filter(Boolean).map((line) => (JSON.parse(line) as Memory).id);
  assert.deepEqual([...kept].sort(), rows.map((r) => r.id).sort());
});

test('a desk opened at once after a line was kept keeps the creator\'s table and that line, through the writes after it', async () => {
  // socket.ts opens a desk straight after making it: the row kept before the read was being written as
  // the opening read the table, which then read as empty and was written back as this session's rows only.
  const dir = path.join(process.env.YAPPED_PROJECTS!, '_memory');
  fs.mkdirSync(dir, { recursive: true });
  const start = Date.parse('2026-11-25T20:00:00Z');
  const old = row('old-pizza', 'Joel likes pizza more than anything else he eats.', { kind: 'about-creator' });
  for (let i = 0; i < 8; i++) {
    const persona = `opening-race-${i}`;
    fs.writeFileSync(path.join(dir, `${persona}.table.jsonl`), JSON.stringify(old) + '\n');
    const desk = new MemoryDesk(persona, { creator: 'Joel', cohost: 'G' }, () => undefined, () => undefined, start, true);
    const life = desk.lifeSaid('No, that is my son in the background there', start + 80_000);
    assert.ok(life);
    await desk.opening('', start + 90_000);
    const answer = desk.answered('What did you have for lunch, you animal?', 'I had a burrito the size of my head.', start + 120_000);
    assert.ok(answer);
    await desk.written();
    const ids = (await loadMemories(persona)).map((r) => r.id).sort();
    assert.deepEqual(ids, [old.id, life.id, answer.id].sort(), `run ${i}`);
  }
});

test('the table on disk is the old one or the new one while it is written, never empty or half, and nothing is left beside it', async () => {
  const dir = path.join(process.env.YAPPED_PROJECTS!, '_memory');
  fs.mkdirSync(dir, { recursive: true });
  const persona = 'written-whole';
  const seed = table.map((r) => JSON.stringify(r)).join('\n') + '\n';
  fs.writeFileSync(path.join(dir, `${persona}.table.jsonl`), seed);
  const start = Date.parse('2026-11-25T20:00:00Z');
  const desk = new MemoryDesk(persona, { creator: 'Joel', cohost: 'G' }, () => undefined, () => undefined, start, true);
  await desk.ready;
  const life = desk.lifeSaid('My sister is visiting from Leeds this weekend', start + 60_000)!;
  // The same line judged again leaves the row open and writes the table again: forty writes asked at once.
  for (let i = 0; i < 40; i++) desk.lifeSaid('My sister is visiting from Leeds this weekend', start + 61_000 + i);
  let done = false;
  const writes = desk.written().then(() => void (done = true));
  let reads = 0;
  while (!done) {
    const text = fs.readFileSync(path.join(dir, `${persona}.table.jsonl`), 'utf8');
    const rows = text.split('\n').filter(Boolean).map((line) => JSON.parse(line) as Memory);
    assert.ok(rows.length >= table.length, `a read in the middle of the writes found ${rows.length} rows`);
    reads += 1;
    // (A few ms apart, as a reader is: one reading without a break would hold every rename off on Windows.)
    await new Promise((resolve) => setTimeout(resolve, 3));
  }
  await writes;
  assert.ok(reads > 0);
  const kept = await loadMemories(persona);
  assert.equal(kept.length, table.length + 1);
  assert.ok(kept.some((r) => r.id === life.id && r.open));
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.startsWith(persona) && f.endsWith('.part')), []);
});
