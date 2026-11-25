import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-player-layer-'));
const { FACE_THEM, PLAYER_LAYER, PRODUCER_ANSWERS, PRODUCER_VOICE, playerLayer } = await import('../src/game/player.js');
const { createGame } = await import('../src/game/game.js');
type Deck = import('@yapped/shared').Deck;
type Set = import('../src/game/game.js').Set;

/** What stood in both layers until 2026-11-25, when the creator decided the other way (see player.ts). */
const RANK = /pulling rank|outgrown|just an AI|made you/;

test('being in the room with the creator: four rules, and no standing rule about digs', () => {
  assert.equal(FACE_THEM.length, 4);
  assert.match(FACE_THEM[0]!, /^- THEY OUTRANK THE GAME\./);
  assert.match(FACE_THEM[1]!, /^- You are talking TO them\./);
  assert.match(FACE_THEM[2]!, /^- NOBODY IS IN A HURRY\./);
  assert.match(FACE_THEM[3]!, /^- IN AN ARGUMENT answer their actual point in one line, or give them the point they just made\. Never repeat the verdict in different words\.$/);
  // (Never two digs in a row: measured when it was added, the digs went from 37% of its lines to 41%.)
  assert.doesNotMatch(FACE_THEM.join('\n'), /TWO DIGS|A dig is a line about them|Damn it/);
  // Nothing in it asks for a third or a fourth line in an argument (H8): the auction caps one at two a side.
  assert.doesNotMatch(FACE_THEM[3]!, /new reason|ask about their pick|A concession ends there/);
});

test('the producer reads the items; that it answers what a thing is is a line of its own, for a game whose reader can', () => {
  assert.equal(PRODUCER_ANSWERS, 'Asked what a thing is, the producer answers in a few words.');
  assert.ok(!PRODUCER_VOICE.includes(PRODUCER_ANSWERS));
  // The rule that nobody is in a hurry is FACE_THEM's, in every game that takes this.
  assert.doesNotMatch(PRODUCER_VOICE, /hurry/);
  assert.match(PRODUCER_VOICE, /Never tell the creator to read it or deal it, and never ask them what is next/);
});

test('the auction takes those four rules as they are', () => {
  const deck = { id: 'a', title: 'Test bunker', format: 'blind-auction', goal: 'the best bunker', budget: 20, slots: 2, items: ['a', 'b', 'c', 'd'].map((id) => ({ id, name: `Item ${id.toUpperCase()}` })) } as Deck;
  const set = { announce: () => undefined, read: () => 0, sound: () => undefined, cue: () => undefined, publish: () => undefined, recentLines: () => [], interject: () => undefined, creatorTalkingFor: () => 0, quietFor: () => 0, pace: () => 1, judgeBid: async () => null } as unknown as Set;
  const rules = createGame(deck, set, 'Gremlin', [], { moveFirst: true, spokenMoves: true }).rules;
  for (const line of FACE_THEM) assert.ok(rules.includes(line), line);
  assert.doesNotMatch(rules, /TWO DIGS|HOW YOU PLAY/);
  assert.ok(rules.includes(PRODUCER_VOICE));
});

test('a turn at a time, Who Am I takes its own layer, and the layer does not say again how long a line is', () => {
  const deck = { id: 'who', title: 'Guess your hero', format: 'who-am-i', noun: 'hero', rounds: 2, openers: ['Am I a guy?', 'Do I fly?'], items: ['Thor', 'Hulk', 'Loki', 'Groot'].map((name) => ({ id: name.toLowerCase(), name })) } as Deck;
  const set = { announce: () => undefined, read: () => 0, sound: () => undefined, cue: () => undefined, publish: () => undefined, recentLines: () => [], interject: () => undefined, creatorTalkingFor: () => 0, quietFor: () => 0, pace: () => 1, judgeBid: async () => null } as unknown as Set;
  const rules = createGame(deck, set, 'Gremlin', [], { whoStyle: 'turns' }).rules;
  assert.ok(rules.includes(playerLayer('who-am-i')));
  // (The character says how long a line is, once, and leaves an answer and a question to this game:
  // "Six times in ten that is the whole line." The layer's own count would be a second statement.)
  assert.doesNotMatch(rules, /About one turn in three|defend it when they laugh|eight at most|two or three sentences|shape the producer's message/);
});

test('every other game plays by the layer it always had, but for what it may not ask', () => {
  for (const game of [undefined, 'blind-ranking', 'top-ten', 'scale-battle', 'blind-auction']) assert.equal(playerLayer(game), PLAYER_LAYER);
  const lines = PLAYER_LAYER.split('\n');
  assert.match(lines[0]!, /^HOW YOU PLAY \(you are a PLAYER/);
  assert.equal(lines[1], '- React to what they just said. If the rules give you the next move, take it. While the turn is theirs, leave the floor with them.');
  assert.deepEqual(lines.slice(2, 6), FACE_THEM);
  assert.match(PLAYER_LAYER, /- About one turn in three, the reaction is everything you say before your move/);
  // Ahead it is pleased, not loud; behind it is sore and says so (the creator's decisions, 2026-11-25).
  assert.ok(lines.includes('- You are trying to win and it shows. When you are ahead you are pleased with yourself. When you are behind you are sore, and you say so. The score changes how you talk.'));
  assert.doesNotMatch(PLAYER_LAYER, /loud and pleased|sure the game is against you/);
  // A read is said as the hunch it is and held on to: the sureness is in what it will not give up (2026-11-25).
  assert.ok(lines.includes('- Wrong and committed beats right and careful. Say your read out loud as the hunch it is, and stick with it when they laugh, until the game proves it wrong.'));
  assert.doesNotMatch(PLAYER_LAYER, /Wrong and certain beats right and careful\. Say your bad read/);
  assert.match(PLAYER_LAYER, /in the shape the producer's message asks for/);
  // Being told it is just an AI is the character's to answer, once: the layer says nothing of it.
  assert.doesNotMatch(PLAYER_LAYER, RANK);
  // It asked the creator 6 real questions in 70 minutes: what stays ruled out is the host's question.
  assert.match(PLAYER_LAYER, /- The board and the reader tell everyone what is going on, so you never do: no rules, no score, no recap, no "your turn", no "good question", no asking what they will do next\.$/m);
  assert.doesNotMatch(PLAYER_LAYER, /asking what they think/);
  assert.equal(lines.length, 14);
});

test('Who Am I has lines of its own: the question first, sure of the guess and not of the facts, and length said once elsewhere', () => {
  const who = playerLayer('who-am-i');
  assert.equal(playerLayer('who-am-i-turns'), who);
  assert.notEqual(who, PLAYER_LAYER);
  const lines = who.split('\n');
  // (The game's own tests cut its rules at these words.)
  assert.match(lines[0]!, /^HOW YOU PLAY \(you are a PLAYER/);
  assert.equal(lines[1], '- React to what they just said when it is talk: a joke, a jab, a question for you. If the rules give you the next move, take it. While the turn is theirs, leave the floor with them.');
  assert.deepEqual(lines.slice(2, 6), FACE_THEM);
  // ("when you are handed that": a chain voice has no my_next_question, and is handed the name in its note. H31.)
  assert.equal(lines[6], '- Four of your questions in five start on the question itself ("Am I..." "Do I..."): no word for the answer you just got goes in front of it, and nothing about how the guessing is going. The fifth may start with what that answer just ruled out, when you are handed that.');
  assert.equal(lines[7], '- You want to win and it shows in how sure your guesses sound, never in talk about the score or the game being unfair.');
  assert.equal(lines[8], '- Wrong and certain beats right and careful, for the guess itself: say the name as if you know. It is never for an argument about a fact after it.');
  assert.match(who, /- The board tells everyone what is going on, so you never do: .* no asking what they will do next\.$/m);
  assert.equal(lines.length, 11);
  // What it shares with every game is word for word the same. (The line the creator had yet to rule on
  // was one of them until 2026-11-25: he ruled, and the character says it now, once.)
  const shared = PLAYER_LAYER.split('\n');
  assert.ok(lines.includes(shared[12]!), shared[12]);
  assert.doesNotMatch(who, RANK);
  // What the character says already is not said again here (2026-11-25): owning a repeated question or
  // a wrong fact, defending a taste, crediting a good play. The host's words are described, not quoted,
  // and a memory is used the way the note it comes in says, not thrown back.
  assert.doesNotMatch(who, /Defend a taste|own the specific mistake|"your turn"|"good question"|reminds you of from earlier games/);
  assert.equal(shared[12], '- You know this person: throw back what they did earlier in this game.');
  // What the layer asked of it in other games and must not here: a reaction in front of every move
  // (21 of its 40 questions opened on a word for the answer), loud when ahead, defending a bad read
  // (it argued a fact for a minute), and a second statement of how long a line is.
  assert.doesNotMatch(who, /About one turn in three|their own word thrown back|loud and pleased|sure the game is against you|defend it when they laugh|eight at most|two or three sentences|shape the producer|the reader/);
  // The words it put in front of its questions are named nowhere in it: a word named in the rules is a word it says.
  assert.doesNotMatch(who, /\b(?:okay|interesting|got it|cool|good to know|alright|narrow\w*)\b/i);
  // And the one quoted thing in its own lines is the question's own first words.
  assert.deepEqual(lines.slice(6, 9).join(' ').match(/"[^"]+"/g), ['"Am I..."', '"Do I..."']);
});
