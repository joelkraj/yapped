import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { LiveEvent, Persona } from '@yapped/shared';
import { BARE_LINES, chainSystem, habits, handedIn, handsBack, keptTakes, openChainCohost, saidAgain, sameLine, saysHanded, silence, spokenByAVoice, takeSentences, trimTake, withoutHandBack, withoutLaughWord, withoutSlangWords, withoutTags, withoutVocative, wornOut, type ChainOptions, type ChainTurn, type ChainWrite } from '../src/live/chain-voice.js';
import { MURMUR_LINES } from '../src/cohost/murmurs.js';
import { buildSystemPrompt } from '../src/cohost/persona.js';
import { cohostGivesUp } from '../src/game/spoken.js';

test('a line is handed to the voice a sentence at a time, as soon as each one is whole', () => {
  assert.deepEqual(takeSentences('Seven. And do', false), { sentences: ['Seven.'], rest: 'And do' });
  // The last sentence is not known to be over until more comes, or the line ends.
  assert.deepEqual(takeSentences('Take it.', false), { sentences: [], rest: 'Take it.' });
  assert.deepEqual(takeSentences('Take it.', true), { sentences: ['Take it.'], rest: '' });
  assert.deepEqual(takeSentences('Wi-Fi?! In a bunker? Bruh.', true).sentences, ['Wi-Fi?!', 'In a bunker?', 'Bruh.']);
  // A price is not the end of a sentence, and a direction to the voice goes with the words after it.
  assert.deepEqual(takeSentences('That is 3.5 at best. No.', true).sentences, ['That is 3.5 at best.', 'No.']);
  assert.deepEqual(takeSentences('[laughs] Joel. Who are you going to text?', true).sentences, ['[laughs] Joel.', 'Who are you going to text?']);
});

test('what is captioned and read by the game has no directions to the voice in it', () => {
  assert.equal(withoutTags('[annoyed] Ugh. I wanted that one.'), 'Ugh. I wanted that one.');
  assert.equal(withoutTags('Wait, you took Wi-Fi? [laughs] Joel.'), 'Wait, you took Wi-Fi? Joel.');
  assert.equal(withoutTags('*scoffs* Three for that?'), 'Three for that?');
  assert.equal(withoutTags('[sighs]'), '');
});

test('"you take it" gives an item up', () => {
  // (Claude's wording, in the first game on the chain: the vending machine sat on the creator's bid for seven seconds.)
  assert.equal(cohostGivesUp('Nah, you take it.'), true);
  assert.equal(cohostGivesUp('You take it.'), true);
  assert.equal(cohostGivesUp('You take it or leave it.'), false);
  assert.equal(cohostGivesUp('Would you take it?'), false);
  // Opening on its address word, as "Okay, take it." is read (review of 2026-11-25).
  for (const line of ['Bro, take it.', 'Dude, take it.', 'Man, take it.', "Dude, it's yours.", 'Brooo, you can have the tub.', "Bro, I'm out."]) assert.equal(cohostGivesUp(line), true, line);
  for (const line of ['Bro, take it or leave it.', 'Man, keep it coming.', 'Dude, would you take it?']) assert.equal(cohostGivesUp(line), false, line);
});

test('the creator giving an item up is read from one unbroken breath of it', async () => {
  const { readSpokenMove } = await import('../src/game/spoken.js');
  // As the ears wrote it in the first game on the chain (2026-11-24).
  assert.deepEqual(readSpokenMove('Let it pass I let it go you just take it'), { kind: 'let-go' });
  assert.deepEqual(readSpokenMove('I let it go.'), { kind: 'let-go' });
  assert.deepEqual(readSpokenMove('You just take it.'), { kind: 'let-go' });
  assert.equal(readSpokenMove('Should I let it go?'), null);
  assert.equal(readSpokenMove('I was just trying to bid you up.'), null);
});

test('a pass that names the thing, or opens on "alright", is a pass', async () => {
  const { readSpokenMove } = await import('../src/game/spoken.js');
  assert.deepEqual(readSpokenMove('Alright, I pass. You can have ten years of food.'), { kind: 'let-go' });
  assert.deepEqual(readSpokenMove('Alright, I pass.'), { kind: 'let-go' });
  assert.deepEqual(readSpokenMove('You can have the generator.'), { kind: 'let-go' });
  assert.equal(readSpokenMove('Can you have a look at this?'), null);
});

test('its habits are caught from its own last lines', async () => {
  const { habits, looksFinished } = await import('../src/live/chain-voice.js');
  // Haiku's first real game: the name in nearly every line, and one phrase ten times.
  const said = ['Five. Food is food, Joel.', 'Ten years of food, Joel. That is the whole bunker.', "Five? Six, Joel. You are not getting ten years of food for five.", "Eight. Ten years of food, you can't eat a vending machine.", 'Ten years, Joel. Nobody is living that long on cans.'];
  const told = habits(said);
  assert.match(told, /You have said "Joel" in most of your last few lines/);
  assert.match(told, /You keep saying "ten years of"/);
  assert.equal(habits(['Three. I need the lights.', 'Take it. Enjoy your little lights.', 'Ugh. I wanted that one.']), '');
  // A sentence that looks over is said without waiting for the next to begin.
  assert.equal(looksFinished('Take it.'), true);
  assert.equal(looksFinished('Take it. And'), false);
  assert.equal(looksFinished('[laughs]'), false);
});

test('a writer with a free hand gives an item up by naming it', () => {
  for (const line of ['You can have the tub.', "I'm out on the tub.", 'Keep the cinema.', 'Enjoy your movies.', "Fine, it's yours.", "He's all yours."]) assert.equal(cohostGivesUp(line), true, line);
  for (const line of ['Five? For Wi-Fi?', 'You can have the tub when I am done with it, maybe?', 'I want the tub.']) assert.equal(cohostGivesUp(line), false, line);
});

// ---- The chain as a whole, with a writer that is a script and a voice that makes no sound: nothing
// below reaches a service, and a request that tried to would fail the test it was made in.
let requests = 0;
globalThis.fetch = (() => {
  requests += 1;
  return Promise.reject(new Error('a test reached for the network'));
}) as typeof fetch;

const persona = {
  id: 'test', name: 'Gremlin', tagline: '', model: 'none', voice: { provider: 'fal-elevenlabs', model: 'none', voice: 'none' },
  drive: 'You want to win.', speakingStyle: [], comedyMoves: [], bannedPhrases: [], limits: [], takes: [], emotions: ['neutral'],
} as Persona;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
// (It returns as soon as the thing has happened; the deadline is only when to give up. 30 s, because under
// a loaded machine 4 s ran out before replies that do come had come.)
const until = async (what: () => boolean, ms = 30_000) => {
  const from = Date.now();
  while (!what() && Date.now() - from < ms) await pause(5);
  assert.ok(what(), 'waited for something that did not happen');
};
type Scripted = string | { text?: string; calls?: { id: string; name: string; input: Record<string, unknown> }[]; afterMs?: number };
/** A cohost whose writer says what it is handed, in order, and whose voice is silence. */
function chain(script: Scripted[], options: ChainOptions = {}, setup = 'Tonight: a game.', onToolCall?: (name: string) => unknown) {
  const events: (LiveEvent & { at: number })[] = [];
  const traces: string[] = [];
  const shown: ChainTurn[][] = [];
  const used: Record<string, unknown>[] = [];
  const sent: { kind: string; text: string }[] = [];
  let sound = 0;
  const write: ChainWrite = async (turns, _tools, stop, onText) => {
    shown.push(JSON.parse(JSON.stringify(turns)) as ChainTurn[]);
    const next = script.shift() ?? '';
    const { text = '', calls = [], afterMs = 5 } = typeof next === 'string' ? { text: next } : next;
    await pause(afterMs);
    if (stop.aborted) throw new DOMException('This operation was aborted', 'AbortError');
    if (text) onText(text);
    if (stop.aborted) throw new DOMException('This operation was aborted', 'AbortError');
    return { text, calls, usd: 0, counted: {} };
  };
  const cohost = openChainCohost(
    'sonnet',
    persona,
    setup,
    { onEvent: (event) => events.push({ ...event, at: Date.now() }), onAudio: (pcm) => (sound += pcm.length), onTrace: (what) => traces.push(what), onUsage: (usage) => used.push(usage), onSent: (kind, text) => sent.push({ kind, text }), ...(onToolCall ? { onToolCall } : {}) },
    // (Its sound arrives ten times sooner than a voice's unless a test is about when it arrives.)
    { silentVoice: true, silentRush: 10, instantPlayback: true, write, dice: () => 0.99, ...options },
  );
  const lines = () => {
    const out: string[] = [];
    for (const event of events) {
      if (event.type === 'cohost-start') out.push('');
      else if (event.type === 'cohost-text') out[out.length - 1] += event.delta;
    }
    return out;
  };
  const count = (type: LiveEvent['type']) => events.filter((event) => event.type === type).length;
  const starts = () => events.filter((event) => event.type === 'cohost-start').map((event) => event.at);
  return { cohost, events, traces, shown, used, sent, lines, count, starts, sound: () => sound };
}
/** What the writer was shown as the creator's and the producer's words, latest last. */
const lastShown = (turns: ChainTurn[]) => turns.filter((turn) => turn.role === 'user').map((turn) => (turn as { content: string }).content);

test('the silent voice is silence the length of the words, and asks nothing of anyone', async () => {
  const pieces: { at: number; bytes: number }[] = [];
  const from = Date.now();
  await silence('Ten letters', new AbortController().signal, (pcm) => pieces.push({ at: Date.now() - from, bytes: pcm.length }));
  // About 65 ms a character of 16-bit sound at 24 kHz, the first of it about 200 ms after it is asked for.
  assert.equal(pieces.reduce((sum, piece) => sum + piece.bytes, 0), 11 * 65 * 48);
  assert.ok(pieces[0]!.at >= 180 && pieces[0]!.at < 600, `first sound at ${pieces[0]!.at} ms`);
  assert.ok(pieces.every((piece) => piece.bytes % 2 === 0 && piece.bytes <= 4800));
  // It arrives faster than it plays, as a voice's sound does.
  assert.ok(pieces.at(-1)!.at < 11 * 65 + 200);
  // Stopped, it fails the way a request does.
  const stop = new AbortController();
  const cut = silence('A much longer line than that one was.', stop.signal, () => undefined);
  setTimeout(() => stop.abort(), 30);
  await assert.rejects(cut, { name: 'AbortError' });
  // A whole reply with it: started, its words, its sound, done, and its use counted as a voice's is.
  const game = chain(['Take that one.'], { silentRush: 1 });
  game.cohost.heard!('I never wanted the generator anyway, not really.');
  await until(() => game.count('cohost-done') === 1);
  assert.deepEqual(game.lines(), ['Take that one.']);
  assert.equal(game.sound(), 'Take that one.'.length * 65 * 48);
  assert.deepEqual(game.used.filter((usage) => (usage.chain as { chars?: number }).chars).map((usage) => (usage.chain as { chars: number }).chars), ['Take that one.'.length]);
  assert.equal(requests, 0);
  game.cohost.close();
});

test('each game gets its own block of how two people play it, and open talk gets none', () => {
  const head = 'HOW TWO PEOPLE PLAY THIS ON CAMERA';
  assert.match(spokenByAVoice('blind-auction'), /Now and then a word about the thing rides in front of your number\./);
  assert.match(spokenByAVoice('blind-auction'), /unless the producer has asked you to think out loud first/);
  // (About a third of the time since the review of 2026-11-25, as the auction's own rule says: rank 9.)
  assert.match(spokenByAVoice('mystery-draft'), /About a third of the time, when a thing is read out, a word or two of your own on it before any number; the rest of the time the number alone\./);
  assert.doesNotMatch(spokenByAVoice('mystery-draft'), /more often than not/);
  assert.doesNotMatch(spokenByAVoice('mystery-draft'), /rides in front of your number|what you make of what they just bought/);
  for (const game of ['who-am-i', 'who-am-i-turns']) {
    assert.match(spokenByAVoice(game), /"and my" at the start of a line is "am I"/);
    assert.doesNotMatch(spokenByAVoice(game), /bid|Take it/);
  }
  for (const game of [undefined, 'top-ten', 'blind-ranking']) assert.equal(spokenByAVoice(game).includes(head), false, String(game));
  // Said once, wherever it is: how much to say, and nothing that forbids a sum in passing.
  for (const game of [undefined, 'blind-auction', 'who-am-i-turns']) {
    assert.match(spokenByAVoice(game), /One sentence\. A second about one line in four/);
    assert.doesNotMatch(spokenByAVoice(game), /Never say their price or yours in passing/);
  }
});

test('one sentence is the rule, with a second when they asked or about one reply in four', async () => {
  const written = 'You got that one cheap. I hate it. Really.';
  const one = chain([written]);
  one.cohost.heard!('That was a steal for me and you know it.');
  await until(() => one.count('cohost-done') === 1);
  assert.deepEqual(one.lines(), ['You got that one cheap.']);
  // What was written and not said was never said.
  one.cohost.heard!('Say that again and see what happens to you.');
  await until(() => one.shown.length === 2);
  assert.deepEqual(one.shown[1]!.filter((turn) => turn.role === 'assistant').map((turn) => (turn as { content: string }).content), ['You got that one cheap.']);
  one.cohost.close();
  const asked = chain([written]);
  asked.cohost.heard!('Why would you even want a generator?');
  await until(() => asked.count('cohost-done') === 1);
  assert.deepEqual(asked.lines(), ['You got that one cheap. I hate it.']);
  asked.cohost.close();
  const lucky = chain([written], { dice: () => 0.1 });
  lucky.cohost.heard!('That was a steal for me and you know it.');
  await until(() => lucky.count('cohost-done') === 1);
  assert.deepEqual(lucky.lines(), ['You got that one cheap. I hate it.']);
  lucky.cohost.close();
  // Let run by the producer: three, and no more.
  const long = chain(['First of all, one. Then two of them. Then three of them. Then four of them.']);
  long.cohost.note('The auction is over. Size: let it run, two or three short sentences.', true);
  await until(() => long.count('cohost-done') === 1);
  assert.deepEqual(long.lines(), ['First of all, one. Then two of them. Then three of them.']);
  long.cohost.close();
});

test('a first sentence of a few words is not counted, and a long one ends the line', async () => {
  for (const [written, said] of [['No. That thing is junk. And you know it.', 'No. That thing is junk.'], ["A hot tub? That's just soup. Nobody needs it.", "A hot tub? That's just soup."]]) {
    const flat = chain([written!]);
    flat.cohost.heard!('That was a steal for me and you know it.');
    await until(() => flat.count('cohost-done') === 1);
    assert.deepEqual(flat.lines(), [said]);
    flat.cohost.close();
  }
  // Past twelve words there is no second sentence, even when one was due.
  const long = chain(['This is a very long first sentence that goes on for fourteen whole words. Second one.'], { dice: () => 0.1 });
  long.cohost.heard!('That was a steal for me and you know it.');
  await until(() => long.count('cohost-done') === 1);
  assert.deepEqual(long.lines(), ['This is a very long first sentence that goes on for fourteen whole words.']);
  long.cohost.close();
});

test('to a few words of theirs, a word or two back is dealt about one time in three', async () => {
  const rolls = [0.1];
  const dealt = chain(['Right?'], { dice: () => rolls.shift() ?? 0.99 });
  dealt.cohost.heard!('That is wild.');
  await until(() => dealt.count('cohost-done') === 1);
  assert.match(lastShown(dealt.shown[0]!).at(-1)!, /^PRODUCER: This line: one to three words and nothing more\.$/);
  dealt.cohost.close();
  // Not to a question, not to a move, not on a cue, and not when the dice say no.
  for (const [said, options] of [['Is that wild?', {}], ['Six.', {}], ['That is wild.', { moveJustMade: () => true }], ['That is wild.', { dice: () => 0.5 }], ['That is wild.', { game: 'who-am-i-turns' }]] as [string, ChainOptions][]) {
    const not = chain(['Right?'], { dice: () => 0.1, ...options });
    not.cohost.heard!(said);
    await until(() => not.count('cohost-done') === 1);
    assert.equal(not.shown[0]!.some((turn) => turn.role === 'user' && /one to three words/.test(turn.content)), false, said);
    not.cohost.close();
  }
});

test('their name called out again within ninety seconds comes out of the sentence', async () => {
  const game = chain(['Take that, Joel.', 'Joel, come on. Nice one, Joel.', "Joel's bunker is a hole."], {}, "Tonight: a game.\nThe creator's name is Joel. Use it sparingly, the way you would with a friend.");
  game.cohost.heard!('I never wanted the generator anyway, not really.');
  await until(() => game.count('cohost-done') === 1);
  game.cohost.heard!('What do you make of my bunker so far?');
  await until(() => game.count('cohost-done') === 2);
  game.cohost.heard!('What do you make of it now, then?');
  await until(() => game.count('cohost-done') === 3);
  // The first is its to say. After that the name goes where it is only called out, and stays where it is part of what is said.
  assert.deepEqual(game.lines(), ['Take that, Joel.', 'Come on. Nice one.', "Joel's bunker is a hole."]);
  game.cohost.close();
  assert.equal(withoutVocative('Okay, Joel, listen.', 'Joel'), 'Okay, listen.');
  assert.equal(withoutVocative('[laughs] Joel, no.', 'Joel'), '[laughs] No.');
  assert.equal(withoutVocative('Six, Joel!', 'Joel'), 'Six!');
  assert.equal(withoutVocative('Joel.', 'Joel'), 'Joel.');
});

test('a sentence built on a phrase it has worn out is left out, unless it is all there is', async () => {
  // (The phrase rides in sentences that are otherwise new: since 2026-11-25 one said again near word for
  // word is not said at all, see the saidAgain test below.)
  const before = ['That vending machine is junk.', 'I bet that vending machine eats coins.'];
  assert.equal(wornOut('Nobody wants that vending machine, though.', before), true);
  assert.equal(wornOut('Nobody wants that vending machine, though.', before.slice(1)), false);
  assert.equal(wornOut('I want it.', before), false);
  const game = chain([before[0]!, before[1]!, 'Nobody wants that vending machine, though. I mean it.', 'That vending machine again.']);
  for (let i = 1; i <= 4; i++) {
    game.cohost.heard!(`Why do you keep going on about it, take ${i}?`);
    await until(() => game.count('cohost-done') === i);
  }
  assert.deepEqual(game.lines().slice(2), ['I mean it.', 'That vending machine again.']);
  game.cohost.close();
});

test('a line does not end by handing them the turn or wishing them luck', async () => {
  for (const line of ['Your move.', 'Beat it or don\'t.', 'Good luck with that.', 'Go on, ask.', 'Next question.', 'Okay, your turn, Joel.', '[smug] Your move.']) assert.equal(handsBack(line), true, line);
  for (const line of ['Your move was terrible.', 'Good luck charm, that one.', 'I am not going to beat that.', 'Your call.', 'Go on.']) assert.equal(handsBack(line), false, line);
  const game = chain(['I want that one. Your move.'], { dice: () => 0.1 });
  game.cohost.heard!('That was a steal for me and you know it.');
  await until(() => game.count('cohost-done') === 1);
  assert.deepEqual(game.lines(), ['I want that one.']);
  game.cohost.close();
});

test('in Who Am I a small word alone before its own question is dropped, and its questions are not called a habit', async () => {
  const who = chain(['Interesting. Am I a human?', 'Okay. That one hurt.', 'Hm.'], { game: 'who-am-i-turns' });
  who.cohost.heard!('No, you are not from space at all.');
  await until(() => who.count('cohost-done') === 1);
  who.cohost.heard!('You are never going to get this one.');
  await until(() => who.count('cohost-done') === 2);
  who.cohost.heard!('It is not a robot, I can tell you that.');
  await until(() => who.count('cohost-done') === 3);
  assert.deepEqual(who.lines(), ['Am I a human?', 'Okay. That one hurt.', 'Hm.']);
  who.cohost.close();
  // In an auction the same two sentences are both said.
  const auction = chain(['Interesting. Am I paying for that?'], { game: 'blind-auction', dice: () => 0.1 });
  auction.cohost.heard!('That was a steal for me and you know it.');
  await until(() => auction.count('cohost-done') === 1);
  assert.deepEqual(auction.lines(), ['Interesting. Am I paying for that?']);
  auction.cohost.close();
  // The question itself is said however much came before it.
  const late = chain(['That narrows it down a lot. Am I from a film?'], { game: 'who-am-i-turns' });
  late.cohost.heard!('No, you are not from space at all.');
  await until(() => late.count('cohost-done') === 1);
  assert.deepEqual(late.lines(), ['That narrows it down a lot. Am I from a film?']);
  late.cohost.close();
  const questions = ['Am I from space?', 'Am I from a film?', 'Am I from this planet?'];
  assert.match(habits(questions), /You keep saying "am i from"/);
  assert.equal(habits(questions, false), '');
  // The same small word opening two of its last four lines is told to it, without the word.
  assert.equal(habits(['Okay, fine.', 'I wanted that.', 'Okay, that hurt.']), 'You have opened your last few lines on the same small word. Not this one.');
  assert.equal(habits(['Okay, fine.', 'Ha, no.', 'Ugh, that hurt.']), '');
});

test('in the read-back of a mystery draft, a run that leans on the category is spent at its second use (rank 20, review of 2026-11-25)', async () => {
  // mystery-sonnet-scripted 152.6 and 160.7, then "Twelve hours. With her." at 167.6.
  const goal = 'people to be stuck in a lift with for twelve hours';
  const said = ['Twelve hours with the bagpipes.', 'Twelve hours with free pizza.'];
  assert.match(habits(said, true, goal), /You keep saying "twelve hours with"\. That is spent/);
  // Before the category is out, and with any other run, it waits for a third, as before.
  assert.equal(habits(said), '');
  assert.equal(habits(['That bagpipe guy is loud.', 'That bagpipe guy again.'], true, goal), '');
  // The chain reads the category from the session, with a secret deck only.
  let category = '';
  const game = chain([...said, 'Unused.'], { game: 'mystery-draft', category: () => category });
  game.cohost.heard!('The bagpipe player, then.');
  await until(() => game.count('cohost-done') === 1);
  category = goal;
  game.cohost.heard!('And the pizza.');
  await until(() => game.count('cohost-done') === 2);
  game.cohost.heard!('Your ex, Gremlin.');
  await until(() => game.shown.length === 3);
  assert.match(lastShown(game.shown[2]!).join('\n'), /You keep saying "twelve hours with"/);
  game.cohost.close();
});

test('a sentence that contradicts the board is not said: the line is written once more, and then not at all', async () => {
  const vet = (sentence: string) => (/take it/i.test(sentence) ? 'You hold the high bid, $6, on the generator: it is theirs to beat.' : null);
  const game = chain(['Ugh. Take it.', 'Seven.'], { vet, game: 'blind-auction' });
  game.cohost.heard!('I am not paying seven dollars for a generator.');
  await until(() => game.count('cohost-done') === 1);
  assert.deepEqual(game.lines(), ['Ugh. Seven.']);
  assert.equal(game.shown.length, 2);
  assert.match(lastShown(game.shown[1]!).at(-1)!, /PRODUCER: You hold the high bid, \$6, on the generator/);
  // What it said before the sentence stands in the conversation; the sentence does not.
  assert.deepEqual(game.shown[1]!.filter((turn) => turn.role === 'assistant').map((turn) => (turn as { content: string }).content), ['Ugh.']);
  game.cohost.close();
  const twice = chain(['Take it.', 'Fine, take it.', 'Unused.'], { vet, game: 'blind-auction' });
  twice.cohost.heard!('I am not paying seven dollars for a generator.');
  await until(() => twice.traces.some((trace) => /still wrong about the board/.test(trace)));
  await pause(300);
  assert.equal(twice.count('cohost-start'), 0);
  assert.equal(twice.shown.length, 2);
  twice.cohost.close();
  // A check that fails is a check that found nothing: the line is said, and nothing falls over.
  const broken = chain(['Seven.'], { game: 'blind-auction', vet: () => { throw new Error('no board'); } });
  broken.cohost.heard!('I am not paying seven dollars for a generator.');
  await until(() => broken.count('cohost-done') === 1);
  assert.deepEqual(broken.lines(), ['Seven.']);
  assert.ok(broken.traces.some((trace) => /asking the session something failed \(no board\)/.test(trace)));
  broken.cohost.close();
});

test('a move that asks for quiet ends the reply, and a turn with nothing in it is never kept', async () => {
  const results: Record<string, unknown> = {
    wait: { ok: true, result: 'They have heard the question. Wait silently for their answer.', quiet: true },
    guess: { ok: true, result: 'Your guess is in.', mustSay: ['thor'], sayIt: 'Ask it out loud now: "Am I Thor?"' },
  };
  const call = (name: string) => ({ id: `call-${name}`, name, input: {} });
  const tools = [{ name: 'wait', description: 'x', parameters: {} }, { name: 'guess', description: 'x', parameters: {} }];
  const game = chain([{ calls: [call('wait')] }, { calls: [call('guess')] }, '', 'Hi.'], { tools, game: 'top-ten' }, 'Tonight: a game.', (name) => results[name]);
  // Quiet, and nothing owed: no second round for the writer to fill.
  game.cohost.heard!('Go on then, I am listening to you.');
  await until(() => game.shown.length === 1);
  await pause(120);
  assert.equal(game.shown.length, 1);
  // A move with words still owed gets its round, and the writer says nothing in it.
  game.cohost.heard!('Have a guess at it, whenever you like.');
  await until(() => game.shown.length === 3);
  await pause(120);
  game.cohost.heard!('Are you still there or not?');
  await until(() => game.count('cohost-done') === 1);
  assert.deepEqual(game.lines(), ['Hi.']);
  for (const turn of game.shown[3]!) if (turn.role === 'assistant') assert.ok(turn.content.trim() || turn.calls?.length, 'an empty turn was shown to the writer');
  assert.equal(game.count('error'), 0);
  game.cohost.close();
});

test('the words a move has to be heard with are said, whatever was said before the move', async () => {
  const tools = [{ name: 'ask', description: 'x', parameters: {} }];
  const game = chain([{ text: 'I got you there. That was easy.', calls: [{ id: 'c1', name: 'ask', input: {} }] }, 'Good to know, I suppose. Am I a human?'], { tools, game: 'top-ten' }, 'Tonight: a game.', () => ({ ok: true, result: 'Ask it.', mustSay: ['human'] }));
  game.cohost.heard!('No, you are not from space at all.');
  await until(() => game.count('cohost-done') === 1);
  // (One sentence before the move, one after it, and then the question, which is past the count.)
  assert.deepEqual(game.lines(), ['I got you there. Good to know, I suppose. Am I a human?']);
  game.cohost.close();
});

test('in the mystery draft its moves are read as the game reads them there, and said after a first line', async () => {
  // (2026-11-25: the game reads a secret deck with its own reader, where "You got it." gives a thing up and
  // "Zero." opens. Read here with the build-off's, they were cut by the one-sentence cap, and the item was
  // left on their bid.)
  for (const [written, cue] of [
    ['Honestly no clue what a brass compass does for us. You got it.', ''],
    ["What on earth is a lantern going to do for us. I'll go four, I don't know what it is.", ''],
    ['A rubber duck with a crown, what is that even for. Zero.', 'A rubber duck with a crown is up. Before any number, one line of ten words or fewer: that you cannot see what it is for. Then say "Zero."'],
  ]) {
    const game = chain([written!], { game: 'mystery-draft' });
    if (cue) game.cohost.note(cue, true);
    else game.cohost.heard!('Three.');
    await until(() => game.count('cohost-done') === 1);
    assert.deepEqual(game.lines(), [written]);
    game.cohost.close();
  }
  // In the build-off "You got it." gives nothing up, so it is talk there, and the cap holds.
  const open = chain(['Honestly no clue what a brass compass does for us. You got it.'], { game: 'blind-auction' });
  open.cohost.heard!('Three.');
  await until(() => open.count('cohost-done') === 1);
  assert.deepEqual(open.lines(), ['Honestly no clue what a brass compass does for us.']);
  open.cohost.close();
});

test('in Who Am I the word that answers them is said however much came before it, and only the first such word', async () => {
  // (2026-11-25: the game reads its answer from its line. Cut by the cap, the creator heard no answer and the game kept none.)
  // Their question as the ears write it, with no question mark: one sentence of room.
  const plain = chain(['You would love to be something that cuddly, mate. No.'], { game: 'who-am-i-turns' });
  plain.cohost.heard!('And my an animal.');
  await until(() => plain.count('cohost-done') === 1);
  assert.deepEqual(plain.lines(), ['You would love to be something that cuddly, mate. No.']);
  plain.cohost.close();
  // Two sentences asked for, and a first one past twelve words.
  const funny = chain(['Oh you would absolutely love to be a big fluffy animal with those ears of yours. No.'], { game: 'who-am-i-turns' });
  funny.cohost.note('If this question is funny against their card, enjoy it first and then give the word, in two short sentences; otherwise the one word.', false, 0, true);
  funny.cohost.heard!('Am I an animal?');
  await until(() => funny.count('cohost-done') === 1);
  assert.deepEqual(funny.lines(), ['Oh you would absolutely love to be a big fluffy animal with those ears of yours. No.']);
  funny.cohost.close();
  // A second word of the same answer is held to the count like anything else.
  const twice = chain(['You would love that, mate. No. Nope.'], { game: 'who-am-i-turns' });
  twice.cohost.heard!('And my an animal.');
  await until(() => twice.count('cohost-done') === 1);
  assert.deepEqual(twice.lines(), ['You would love that, mate. No.']);
  twice.cohost.close();
});

test('a reply written again before a sound of it is heard is handed again what was for that answer only', async () => {
  // (2026-11-25: written again because something came in while it waited at the floor, it lost where the
  // game stands and, in Who Am I, the answer it was to give and the question it was handed.)
  let quiet = 0;
  const stands = chain(['They hold it, I do not.', 'Rewritten.'], { instantPlayback: false, creatorQuietMs: () => quiet });
  stands.cohost.note('Where it stands, for your eyes only: they hold the bid on a generator, at $6.', false, 0, true);
  stands.cohost.heard!('So who has the generator right now?');
  await until(() => stands.shown.length === 1);
  await pause(100);
  assert.equal(stands.count('cohost-start'), 0);
  stands.cohost.note('The reader has put up the next thing. One line about it.', true);
  await until(() => stands.shown.length === 2);
  quiet = 10_000;
  assert.match(lastShown(stands.shown[1]!).at(-1)!, /PRODUCER: Where it stands, for your eyes only: they hold the bid on a generator/);
  stands.cohost.close();
  // An older word on where it stands is not handed back over a newer one.
  quiet = 0;
  const newer = chain(['They hold it.', 'Rewritten.'], { instantPlayback: false, creatorQuietMs: () => quiet });
  newer.cohost.note('Where it stands, for your eyes only: they hold the bid on a generator, at $6.', false, 0, true);
  newer.cohost.heard!('So who has the generator right now?');
  await until(() => newer.shown.length === 1);
  newer.cohost.note('Where it stands, for your eyes only: they hold the bid on a generator, at $7.', false, 0, true);
  newer.cohost.heard!('Seven, by the way.');
  await until(() => newer.shown.length === 2);
  quiet = 10_000;
  const now = lastShown(newer.shown[1]!).join('\n');
  assert.match(now, /at \$7\./);
  assert.doesNotMatch(now, /at \$6\./);
  newer.cohost.close();
  quiet = 0;
  const who = chain(['Nope. Am I from a film?', 'Nope, and a hint already. Am I from a film?'], { game: 'who-am-i', instantPlayback: false, creatorQuietMs: () => quiet });
  // (As the game hands it to a chain voice: Game.quickLine puts it aside, a note for this answer only.)
  who.cohost.note('Answer with the one word and nothing else. Then ask this, word for word: "Am I from a film?" Then stop and wait for their answer.', false, 0, true);
  who.cohost.heard!('Am I a superhero?');
  await until(() => who.shown.length === 1);
  await pause(100);
  who.cohost.note('They asked for a hint. Give them one about their card.', true);
  await until(() => who.shown.length === 2);
  quiet = 10_000;
  assert.match(lastShown(who.shown[1]!).join('\n'), /word for word: "Am I from a film\?"/);
  await until(() => who.count('cohost-done') === 1);
  assert.deepEqual(who.lines(), ['Nope, and a hint already. Am I from a film?']);
  who.cohost.close();
  // Written again because the line before it was cut off: the same.
  quiet = 10_000;
  const cut = chain(['First line here.', 'Second.', 'Rewritten.'], { instantPlayback: false, creatorQuietMs: () => quiet });
  cut.cohost.heard!('Tell me about the generator, would you?');
  await until(() => cut.count('cohost-done') === 1);
  cut.cohost.note('Where it stands, for your eyes only: nothing yet.', false, 0, true);
  cut.cohost.heard!('And the vending machine, what about that?');
  await until(() => cut.shown.length === 2);
  await pause(50);
  assert.equal(cut.count('cohost-start'), 1, 'the second reply waits for the first line to be heard');
  cut.cohost.interrupted(200);
  await until(() => cut.shown.length === 3);
  const riding = lastShown(cut.shown[2]!).join('\n');
  assert.match(riding, /The creator cut you off/);
  assert.match(riding, /Where it stands, for your eyes only: nothing yet\./);
  cut.cohost.close();
});

test('words it is handed are said as they are, and what it is to make of them is written after them', async () => {
  const game = chain(['Took you long enough.'], { instantPlayback: false });
  assert.equal(game.cohost.sayNow!('Yes!', 'Am I Thor?', 'They got their card. One line about how long it took them.'), true);
  await until(() => game.count('cohost-done') === 2);
  assert.deepEqual(game.lines(), ['Yes!', 'Took you long enough.']);
  // In the order it happened: their words, the fixed words, then the note the next line is written from.
  const tail = game.shown[0]!.slice(-3).map((turn) => `${turn.role}: ${(turn as { content: string }).content}`);
  assert.deepEqual(tail, ['user: Am I Thor?', 'assistant: Yes!', 'user: PRODUCER: They got their card. One line about how long it took them.']);
  // And heard after them, not on top of them.
  const [first, second] = game.starts();
  assert.ok(second! - first! >= 'Yes!'.length * 65 + 100, `the second line began ${second! - first!} ms after the first`);
  game.cohost.close();
});

test('its next reply does not sound until its last line has been heard', async () => {
  const line = 'This one is quite a long line, it is.';
  // They answer it while it is being said: one more reply, and only when the line is over. Whether
  // the line is still arriving when they do (a voice's pace) or has all arrived and is only playing.
  for (const silentRush of [1, 10]) {
    const game = chain([line, 'Second.'], { instantPlayback: false, silentRush });
    game.cohost.heard!('Tell me what you think of the generator, would you?');
    await until(() => game.count('cohost-start') === 1);
    if (silentRush === 1) await pause(60);
    else await until(() => game.count('cohost-done') === 1);
    assert.equal(game.count('cohost-done'), silentRush === 1 ? 0 : 1);
    game.cohost.heard!('And what about the vending machine, while you are at it?');
    game.cohost.heard!('Or the hot tub, come to think of it.');
    // Nothing is written yet: one answer to all of it is, a little before the line ends.
    await pause(200);
    assert.equal(game.shown.length, 1);
    await until(() => game.count('cohost-done') === 2);
    assert.equal(game.shown.length, 2);
    const [first, second] = game.starts();
    assert.ok(second! - first! >= line.length * 65 + 100, `the second reply began ${second! - first!} ms after the first, which plays for ${line.length * 65} ms`);
    assert.deepEqual(game.lines(), [line, 'Second.']);
    game.cohost.close();
  }
});

test('a line the studio held back and started again is waited out from where it started again', async () => {
  const line = 'This one is a long line.';
  const game = chain([line, 'Second.'], { instantPlayback: false });
  game.cohost.heard!('Tell me what you think of the generator, would you?');
  await until(() => game.count('cohost-done') === 1);
  // Stopped under their voice as it began, and begun again 400 ms later: it plays for its whole length from there.
  game.cohost.heldBack!(false);
  await pause(400);
  const again = Date.now();
  game.cohost.heldBack!(true);
  game.cohost.heard!('And what about the vending machine, while you are at it?');
  await until(() => game.count('cohost-done') === 2);
  assert.ok(game.starts()[1]! - again >= line.length * 65 + 100, `the second reply began ${game.starts()[1]! - again} ms after the line started again`);
  game.cohost.close();
});

test('a free reply is dealt what it is about only when that is switched on', async () => {
  const aim = () => 'What it is about: the thing itself.';
  const said = 'That thing is enormous, look at the size of it.';
  const off = chain(['It is.'], { game: 'blind-auction', aim });
  off.cohost.heard!(said);
  await until(() => off.count('cohost-done') === 1);
  assert.equal(off.shown[0]!.some((turn) => turn.role === 'user' && /What it is about/.test(turn.content)), false);
  off.cohost.close();
  process.env.YAPPED_CHAIN_SUBJECT = 'on';
  try {
    const on = chain(['It is.', 'Because.'], { game: 'blind-auction', aim });
    on.cohost.heard!(said);
    await until(() => on.count('cohost-done') === 1);
    assert.equal(lastShown(on.shown[0]!).at(-1), 'PRODUCER: What it is about: the thing itself.');
    // Not when they asked something: that is answered.
    on.cohost.heard!('Why do you even want it?');
    await until(() => on.count('cohost-done') === 2);
    assert.equal(lastShown(on.shown[1]!).at(-1), 'Why do you even want it?');
    on.cohost.close();
  } finally {
    delete process.env.YAPPED_CHAIN_SUBJECT;
  }
});

test('a word or two under its own line is not answered, and is shown with their next sentence', async () => {
  const game = chain(['This one is a long line.', 'What?'], { instantPlayback: false });
  game.cohost.heard!('Tell me what you think of the generator, would you?');
  await until(() => game.count('cohost-start') === 1);
  game.cohost.heard!('you');
  game.cohost.heard!('Thank you.');
  await until(() => game.count('cohost-done') === 1);
  await pause(250);
  assert.equal(game.shown.length, 1);
  // A question, a move, or anything once the line is over, is answered.
  game.cohost.heard!('What?');
  await until(() => game.count('cohost-done') === 2);
  assert.equal(lastShown(game.shown[1]!).at(-1), 'you\nThank you.\nWhat?');
  game.cohost.close();
  const move = chain(['This one is a long line.', 'Seven.'], { instantPlayback: false, moveJustMade: () => true });
  move.cohost.heard!('Tell me what you think of the generator, would you?');
  await until(() => move.count('cohost-start') === 1);
  move.cohost.heard!('Six.');
  await until(() => move.shown.length === 2);
  move.cohost.close();
});

test('a reply that is not a move does not start under their voice', async () => {
  let quiet = 0;
  const held = chain(['Fine by me.'], { creatorQuietMs: () => quiet });
  const asked = Date.now();
  held.cohost.note('The generator went to them for $6. One short line about that.', true);
  // They stop 700 ms in: its sound has been ready for most of that, and goes out only then.
  setTimeout(() => (quiet = 1000), 700);
  await until(() => held.count('cohost-start') === 1);
  assert.ok(held.starts()[0]! - asked >= 690, `it began ${held.starts()[0]! - asked} ms after it was asked, under their voice`);
  assert.ok(held.traces.some((trace) => /ms for their voice to stop/.test(trace)));
  held.cohost.close();
  // The answer to a bid is not held for their voice, and neither are words it is handed.
  const bid = chain(['Seven.'], { creatorQuietMs: () => 0, holdsFloor: () => true });
  const from = Date.now();
  bid.cohost.note('Their $6 is the high bid. Answer at once.', true);
  await until(() => bid.count('cohost-start') === 1);
  assert.ok(Date.now() - from < 690, `the answer to a bid took ${Date.now() - from} ms to start`);
  bid.cohost.close();
  const fixed = chain([], { creatorQuietMs: () => 0 });
  const then = Date.now();
  fixed.cohost.sayNow!('Seven.', 'Six.');
  await until(() => fixed.count('cohost-start') === 1);
  assert.ok(Date.now() - then < 690, `words it was handed took ${Date.now() - then} ms to start`);
  fixed.cohost.close();
});

test('new words before a word of the answer is out have it written again, and a reply stopped part way fails nothing', async () => {
  let unhandled = 0;
  const count = () => (unhandled += 1);
  process.on('unhandledRejection', count);
  // (The crash of 2026-11-24: a cue lands on an answer whose voice has been asked for and not heard.)
  for (const afterMs of [0, 20, 120, 190, 230, 320]) {
    const game = chain(['You are losing the plot here, you know that.', 'Six for a generator.', 'What now.'], { instantPlayback: false, silentRush: 1 });
    game.cohost.heard!('You paid six for a generator. You are losing the plot here.');
    await pause(afterMs);
    // (The sale cue as the game words it, and as scripts/chain-cut-probe.ts sends it.)
    game.cohost.note('A generator went to you for $6. You won it after a fight. One line about the price or about having it, six words or fewer, starting with "I".', true);
    await pause(60);
    // And they talk over whatever is sounding by then.
    game.cohost.interrupted(40);
    await pause(700);
    // (Every reply begun is ended: on a busy machine the last may begin late and need longer than that.)
    await until(() => game.count('cohost-start') === game.count('cohost-done'), 4000).catch(() => undefined);
    assert.equal(game.count('error'), 0);
    assert.equal(game.count('cohost-start'), game.count('cohost-done'), `cue ${afterMs} ms into the answer`);
    game.cohost.close();
  }
  await pause(50);
  process.off('unhandledRejection', count);
  assert.equal(unhandled, 0);
  assert.equal(requests, 0);
});

test('talked over, it is told what of its line was heard, and the reply is closed', async () => {
  const line = 'One two three four five six seven eight nine ten eleven twelve.';
  const game = chain([line, 'Fine.'], { instantPlayback: false });
  game.cohost.heard!('Count to twelve for me, would you please?');
  await until(() => game.count('cohost-done') === 1);
  // All of it has arrived, and a quarter of it has been played, when they cut in. It is one sentence,
  // and the voice does not say when each word ended: it is told it was cut part way through that
  // sentence. (It used to be told "One two three" was heard, a guess from the share of the letters.)
  game.cohost.interrupted(Math.round((line.length * 65) / 4));
  game.cohost.heard!('Stop counting, that is plenty for me.');
  await until(() => game.count('cohost-done') === 2);
  assert.match(lastShown(game.shown[1]!).join('\n'), /cut you off part way through your first sentence, "One two three four five six seven eight nine ten eleven twelve\."/);
  game.cohost.close();
  // Two sentences, cut just after the first one's sound: the first was heard whole, the second in part.
  const first = 'One two three.';
  const two = chain([`${first} Four five six seven eight nine ten eleven twelve.`, 'Fine.'], { instantPlayback: false });
  two.cohost.heard!('Count to twelve for me, would you please?');
  await until(() => two.count('cohost-done') === 1);
  two.cohost.interrupted(first.length * 65 + 300);
  two.cohost.heard!('Stop counting, that is plenty for me.');
  await until(() => two.count('cohost-done') === 2);
  const told = lastShown(two.shown[1]!).join('\n');
  assert.match(told, /They heard all of: "One two three\." Then they cut in part way through "Four five six seven eight nine ten eleven twelve\."/);
  two.cohost.close();
  // Cut off while it is still arriving: the reply ends there, and is said to have.
  const mid = chain([line], { instantPlayback: false, silentRush: 1 });
  mid.cohost.heard!('Count to twelve for me, would you please?');
  await until(() => mid.count('cohost-start') === 1);
  await pause(80);
  mid.cohost.interrupted(80);
  await until(() => mid.count('cohost-done') === 1);
  mid.cohost.close();
});

test('a writer is told the character as a chain: its words carry a bid, not its voice', () => {
  const setup = 'Tonight: Build your doomsday bunker.';
  // (What a voice that acts its own lines is told, and a writer was until 2026-11-25.)
  assert.match(buildSystemPrompt(persona, setup, 'voice', 'blind-auction'), /What changes is your voice, not the words/);
  const system = chainSystem(persona, setup, 'blind-auction');
  assert.doesNotMatch(system, /What changes is your voice/);
  assert.match(system, /HOW YOUR WORDS BECOME SOUND/);
  assert.match(system, /Now and then a word about the thing rides in front of your number\./);
  // The deck's things find the takes on what is in it, and are not written in themselves (2026-11-25).
  const marvel = 'Tonight: Build your Marvel team.';
  const fan = { ...persona, takes: [{ topic: 'Thor', stance: 'Overrated.', conviction: 7 }] } as Persona;
  assert.doesNotMatch(chainSystem(fan, marvel, 'blind-auction'), /\n- Thor:/);
  const withThings = chainSystem(fan, marvel, 'blind-auction', ['Thor', 'Iron Man']);
  assert.match(withThings, /\n- Thor:/);
  assert.doesNotMatch(withThings, /Iron Man/);
});

test('words a note hands it to say as they are are said after its reaction, and nothing after them when it is told to stop', async () => {
  assert.deepEqual(handedIn('Their last answer means you are not Thor: say that in three or four words of your own. Then ask this, word for word: "Am I from a film?" Then stop and wait for their answer.'), [{ words: 'Am I from a film?', stop: true, alone: false }]);
  assert.deepEqual(handedIn('They threw it back. Then ask your question again, word for word: "Am I a villain?"'), [{ words: 'Am I a villain?', stop: false, alone: false }]);
  assert.deepEqual(handedIn('Your next line is this, word for word, with nothing in front of it: Yes!'), [{ words: 'Yes!', stop: false, alone: true }]);
  assert.deepEqual(handedIn('Your next line is exactly this, with nothing in front of it: Seven.'), [{ words: 'Seven.', stop: false, alone: true }]);
  assert.deepEqual(handedIn('One line about that.'), []);
  assert.equal(saysHanded('I am Thor!', "I'm Thor."), true);
  assert.equal(saysHanded('So, am I from a film?', 'Am I from a film?'), true);
  assert.equal(saysHanded('A film, maybe.', 'Am I from a film?'), false);
  // The question, after a reaction it was asked for, and not a word after it even with room for one.
  const ask = chain(['Not Thor, then. Am I from a film? Come on, tell me.'], { game: 'who-am-i-turns', dice: () => 0.1 });
  ask.cohost.note('Their last answer means you are not Thor: say that in three or four words of your own. Then ask this, word for word: "Am I from a film?" Then stop and wait for their answer.', true);
  await until(() => ask.count('cohost-done') === 1);
  assert.deepEqual(ask.lines(), ['Not Thor, then. Am I from a film?']);
  assert.ok(ask.traces.some((trace) => /left out "Come on, tell me\." \(it was to stop after the words it was handed\)/.test(trace)));
  ask.cohost.close();
  // A flat guess is no question about itself, and is said after a reaction that used up the one sentence.
  const guess = 'Say what got you there in a few words of your own, from these two: a hammer, the sky. Then your guess, word for word: "I\'m Thor." Then stop: they tell you out loud whether you are right.';
  const flat = chain(['That was a huge clue for me. I am Thor.'], { game: 'who-am-i-turns' });
  flat.cohost.note(guess, true);
  await until(() => flat.count('cohost-done') === 1);
  assert.deepEqual(flat.lines(), ['That was a huge clue for me. I am Thor.']);
  flat.cohost.close();
  // And a small word alone in front of it goes, as it does in front of its own question.
  const filler = chain(['Okay. I am Thor.'], { game: 'who-am-i-turns' });
  filler.cohost.note(guess, true);
  await until(() => filler.count('cohost-done') === 1);
  assert.deepEqual(filler.lines(), ['I am Thor.']);
  filler.cohost.close();
  // Words it is to say with nothing in front of them have nothing in front of them, in any game.
  const alone = chain(['That one is a classic. Am I a villain?'], { game: 'top-ten' });
  alone.cohost.note('Your next line is this, word for word, with nothing in front of it: Am I a villain?', true);
  await until(() => alone.count('cohost-done') === 1);
  assert.deepEqual(alone.lines(), ['Am I a villain?']);
  assert.ok(alone.traces.some((trace) => /left out "That one is a classic\." \(in front of words it was to say with nothing in front of them\)/.test(trace)));
  alone.cohost.close();
});

test('every note put in front of the writer is logged as sent when it is put there, and a cue only as asked', async () => {
  const game = chain(['Fine.', 'Sure.'], { game: 'blind-auction' });
  game.cohost.note('Where it stands: you hold the bid at $6.', false);
  game.cohost.note('Their $6 is the high bid. Go to $7.', false, 0, 'bid');
  game.cohost.note('They pushed back on the price.', false, 0, true);
  // A named note replaced before a writer reads it never reached one.
  game.cohost.note('Their $7 is the high bid. Go to $8.', false, 0, 'bid');
  assert.equal(game.sent.length, 0);
  game.cohost.heard!('Seven dollars, and you know it is worth more.');
  await until(() => game.count('cohost-done') === 1);
  assert.deepEqual(
    game.sent.filter((one) => one.kind === 'note').map((one) => one.text),
    ['PRODUCER: Where it stands: you hold the bid at $6.', 'PRODUCER: Their $7 is the high bid. Go to $8.', 'PRODUCER: They pushed back on the price.'],
  );
  game.cohost.note('One line about the generator.', true);
  await until(() => game.count('cohost-done') === 2);
  assert.deepEqual(game.sent.filter((one) => /One line about the generator/.test(one.text)).map((one) => one.kind), ['asked']);
  game.cohost.close();
  // What the chain adds for one answer itself is logged too: here, a word or two back to a few words.
  const short = chain(['Right?'], { dice: () => 0.1 });
  short.cohost.heard!('That is wild.');
  await until(() => short.count('cohost-done') === 1);
  assert.deepEqual(short.sent.filter((one) => one.kind === 'note').map((one) => one.text), ['PRODUCER: This line: one to three words and nothing more.']);
  short.cohost.close();
});

test('a reaction cue that came in under a line which had answered them is not asked for on top of it', async () => {
  const line = 'A long enough line.';
  const tease = 'They were handed a generator. Tease them about it in five words or fewer, or laugh.';
  let voiceAt = Date.now();
  const game = chain([line, 'Oh. You wish.', 'Unused.'], { instantPlayback: false, creatorLastVoiceAt: () => voiceAt });
  game.cohost.heard!('I got the generator for nothing, look at that.');
  await until(() => game.count('cohost-start') === 1);
  game.cohost.note(tease, true, 0, false, true);
  await until(() => game.count('cohost-done') === 1);
  await pause(line.length * 65 + 300);
  assert.equal(game.shown.length, 1);
  assert.ok(game.traces.some((trace) => /reaction it was to be asked for is only noted: They were handed a generator/.test(trace)));
  // What it says happened rides with the next answer, marked as dealt with.
  game.cohost.heard!('Say something about it, then.');
  await until(() => game.count('cohost-done') === 2);
  assert.match(lastShown(game.shown[1]!).at(-1)!, /^PRODUCER: This was for a moment you have since answered in words of your own\. .*They were handed a generator\./);
  // Only the fact, not its ask (rank 13 of the second judging, review of 2026-11-25).
  assert.doesNotMatch(lastShown(game.shown[1]!).at(-1)!, /Tease them/);
  game.cohost.close();
  // Their voice came after its line began: the line did not answer that, so the reaction is asked for when it is over.
  const late = chain([line, 'Oh. You wish.'], { instantPlayback: false, creatorLastVoiceAt: () => voiceAt });
  late.cohost.heard!('I got the generator for nothing, look at that.');
  await until(() => late.count('cohost-start') === 1);
  await pause(30);
  voiceAt = Date.now();
  late.cohost.note(tease, true, 0, false, true);
  await until(() => late.count('cohost-done') === 2, line.length * 65 + 3000);
  assert.deepEqual(late.lines(), [line, 'Oh. You wish.']);
  late.cohost.close();
  // With no line of its own out, it is asked for at once.
  const now = chain(['Oh. You wish.'], { creatorLastVoiceAt: () => voiceAt });
  now.cohost.note(tease, true, 0, false, true);
  await until(() => now.count('cohost-done') === 1);
  assert.deepEqual(now.lines(), ['Oh. You wish.']);
  now.cohost.close();
});

test('a cue asked after a pause is not asked again when a reply took it in meanwhile', async () => {
  const game = chain(['Fine, enjoy it.', 'Extra.']);
  game.cohost.note('A generator went to them for $6. Five words or fewer.', true, 300);
  game.cohost.heard!('Ha, the generator is mine now.');
  await until(() => game.count('cohost-done') === 1);
  await pause(500);
  assert.equal(game.shown.length, 1);
  assert.deepEqual(game.lines(), ['Fine, enjoy it.']);
  // Their sentence and the cue went to the writer together.
  assert.match(lastShown(game.shown[0]!).at(-1)!, /^Ha, the generator is mine now\.\nPRODUCER: A generator went to them/);
  game.cohost.close();
  // With nothing in between, the pause is held and the cue is then asked.
  const held = chain(['Fine, enjoy it.']);
  const from = Date.now();
  held.cohost.note('A generator went to them for $6. Five words or fewer.', true, 300);
  await until(() => held.count('cohost-start') === 1);
  assert.ok(held.starts()[0]! - from >= 290, `asked ${held.starts()[0]! - from} ms after the cue`);
  held.cohost.close();
});

test('a sentence leaning on a run it wore out in earlier sessions on the deck is left out, unless it is all there is', async () => {
  const earlier = new Set(['useless without supplies']);
  assert.equal(wornOut('Useless without supplies, that thing.', [], earlier), true);
  assert.equal(wornOut('I want the lights.', [], earlier), false);
  const game = chain(['Useless without supplies, that thing. I want the lights.'], { game: 'blind-auction', dice: () => 0.1, wornBefore: () => earlier });
  game.cohost.heard!('Why would you even bid on a generator at all?');
  await until(() => game.count('cohost-done') === 1);
  assert.deepEqual(game.lines(), ['I want the lights.']);
  game.cohost.close();
  const alone = chain(['Useless without supplies.'], { game: 'blind-auction', wornBefore: () => earlier });
  alone.cohost.heard!('Why would you even bid on a generator at all?');
  await until(() => alone.count('cohost-done') === 1);
  assert.deepEqual(alone.lines(), ['Useless without supplies.']);
  alone.cohost.close();
  // A session that cannot say is a session with nothing worn out.
  const broken = chain(['Useless without supplies, that thing. I want the lights.'], { game: 'blind-auction', dice: () => 0.1, wornBefore: () => { throw new Error('no logs'); } });
  broken.cohost.heard!('Why would you even bid on a generator at all?');
  await until(() => broken.count('cohost-done') === 1);
  assert.deepEqual(broken.lines(), ['Useless without supplies, that thing. I want the lights.']);
  broken.cohost.close();
});

// ---- Takes made once in its voice (rank 41 and 44 of 2026-11-25), with a voice that is a stub: each
// request is written down, and answers with 50 ms of silence, 300 ms of sound and 50 ms of silence, a
// little louder each time so that one take can be told from another.
function stubVoice() {
  const asked: string[] = [];
  let made = 0;
  const voiceSays: NonNullable<ChainOptions['voiceSays']> = async (text, _before, stop, onAudio) => {
    asked.push(text);
    await pause(1);
    if (stop.aborted) throw new DOMException('This operation was aborted', 'AbortError');
    made += 1;
    const pcm = Buffer.alloc(400 * 48);
    for (let at = 50 * 48; at < 350 * 48; at += 2) pcm.writeInt16LE(1000 + made, at);
    onAudio(pcm);
  };
  return { asked, voiceSays };
}
const levelOf = (pcm: Buffer) => Math.max(...Array.from({ length: pcm.length / 2 }, (_, at) => pcm.readInt16LE(at * 2)));
const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-takes-'));

test('a take has the voice service\'s silence cut off, and two takes of a line are played in turn', async () => {
  const pcm = Buffer.alloc(400 * 48);
  for (let at = 50 * 48; at < 350 * 48; at += 2) pcm.writeInt16LE(3000, at);
  // 300 ms of it, and 30 ms of the silence either side.
  assert.equal(trimTake(pcm).length, 360 * 48);
  const dir = tempDir();
  const takes = keptTakes(dir);
  assert.equal(takes.take('Seven.'), null);
  assert.deepEqual(takes.next(['Seven.', 'Eight.']), { text: 'Seven.', take: 0 });
  assert.equal(await takes.keep('Seven.', pcm.subarray(0, 40 * 48)), false, 'too short to be the words');
  assert.equal(await takes.keep('Seven.', Buffer.from(pcm)), true);
  // The first take of every line before a second of any.
  assert.deepEqual(takes.next(['Seven.', 'Eight.']), { text: 'Eight.', take: 0 });
  const second = Buffer.from(pcm);
  second.writeInt16LE(3001, 100 * 48);
  assert.equal(await takes.keep('Seven.', second), true);
  assert.equal(await takes.keep('Seven.', second), false, 'two takes each');
  const played = [takes.take('Seven.'), takes.take('Seven.'), takes.take('Seven.')].map((one) => levelOf(one!));
  assert.deepEqual(played, [3000, 3001, 3000]);
  // Kept on disk: another session in the same voice finds them.
  const again = keptTakes(dir);
  assert.equal(await again.load(['Seven.', 'Eight.']), 2);
  assert.equal(again.has('Seven.'), true);
  assert.equal(again.has('Eight.'), false);
});

test('in an auction its bare lines are made once in its voice, two takes each, and words it is handed are played from them', async () => {
  // What is made: the bare raises in the shares socket.ts deals them, and the words that give a thing up or open at a dollar.
  for (const line of ['Seven.', "I'll go seven.", 'Seven dollars.', 'Seven bucks.', 'Twenty.', 'Take it.', 'You got it.', 'You can have it.', 'One dollar.']) assert.ok(BARE_LINES.includes(line), line);
  assert.equal(BARE_LINES.includes("I'll go one."), false);
  assert.equal(BARE_LINES.length, 81);
  const dir = tempDir();
  const { asked, voiceSays } = stubVoice();
  const audio: Buffer[] = [];
  const traces: string[] = [];
  const used: Record<string, unknown>[] = [];
  const events: LiveEvent[] = [];
  const open = () =>
    openChainCohost('sonnet', persona, 'Tonight: a game.', { onEvent: (event) => events.push(event), onAudio: (pcm) => audio.push(pcm), onTrace: (what) => traces.push(what), onUsage: (usage) => used.push(usage) }, { game: 'blind-auction', voiceSays, takesDir: dir, instantPlayback: true, write: async () => ({ text: '', calls: [], usd: 0, counted: {} }) });
  const cohost = open();
  await until(() => fs.readdirSync(dir).length === 2 * BARE_LINES.length, 20_000);
  await until(() => used.some((usage) => (usage.chain as { takes?: number } | undefined)?.takes === 2 * BARE_LINES.length));
  // One request a take, the first take of every line before the second of any, the most said first.
  assert.equal(asked.length, 2 * BARE_LINES.length);
  assert.deepEqual(asked.slice(0, BARE_LINES.length), BARE_LINES);
  assert.equal(asked[0], 'Take it.');
  // Handed "Seven.", it is played from a take: no request, and its two takes in turn.
  const before = asked.length;
  assert.equal(cohost.sayNow!('Seven.', 'Six.'), true);
  await until(() => events.filter((event) => event.type === 'cohost-done').length === 1);
  assert.equal(cohost.sayNow!('Seven.'), true);
  await until(() => events.filter((event) => event.type === 'cohost-done').length === 2);
  assert.equal(asked.length, before);
  assert.equal(audio.length, 2);
  assert.notEqual(levelOf(audio[0]!), levelOf(audio[1]!));
  assert.equal(audio[0]!.length, 360 * 48);
  assert.ok(traces.some((trace) => trace === 'chain: "Seven." is played from a kept take, with no request to the voice'));
  // Words with no take go to the voice as they always did.
  assert.equal(cohost.sayNow!('Six? Seven.'), true);
  await until(() => events.filter((event) => event.type === 'cohost-done').length === 3);
  assert.equal(asked.at(-1), 'Six? Seven.');
  cohost.close();
  // The next session in the same voice makes none.
  const next = open();
  await pause(300);
  assert.equal(asked.length, before + 1);
  next.close();
  // The silent voice makes none, and plays none.
  const quiet = path.join(tempDir(), 'never');
  const silent = chain([], { game: 'blind-auction', takesDir: quiet });
  await pause(200);
  assert.equal(fs.existsSync(quiet), false);
  silent.cohost.close();
});

test('its small sounds are made in its own voice once asked for, and played in turn; the silent voice has silence of their length', async () => {
  const dir = tempDir();
  const { asked, voiceSays } = stubVoice();
  const cohost = openChainCohost('sonnet', persona, 'Tonight: a game.', { onEvent: () => undefined, onAudio: () => undefined }, { game: 'top-ten', voiceSays, takesDir: dir, write: async () => ({ text: '', calls: [], usd: 0, counted: {} }) });
  await pause(100);
  // (Not an auction, and not asked for: nothing is made.)
  assert.equal(asked.length, 0);
  assert.deepEqual(cohost.murmurs(), []);
  await until(() => cohost.murmurs().length === MURMUR_LINES.length, 10_000);
  await until(() => asked.length === 2 * MURMUR_LINES.length);
  const played = [cohost.murmur('Mm.'), cohost.murmur('Mm.'), cohost.murmur('Mm.')].map((one) => levelOf(one!));
  assert.notEqual(played[0], played[1]);
  assert.equal(played[0], played[2]);
  assert.equal(cohost.murmur('Hello.'), null);
  cohost.close();
  const silent = chain([]);
  assert.deepEqual(silent.cohost.murmurs(), MURMUR_LINES);
  assert.equal(silent.cohost.murmur('Mm.')!.length, 'Mm.'.length * 65 * 48);
  silent.cohost.close();
});

test('a line of theirs is the same line at its final reading when four in five words agree both ways, and it is at most a word longer', () => {
  assert.equal(sameLine('That generator is useless.', 'That generator is useless.'), true);
  assert.equal(sameLine('That generator is useless', 'That generator is useless, man.'), true);
  assert.equal(sameLine('I paid 7 for that', 'I paid seven for that.'), true);
  assert.equal(sameLine('That generator is', 'That generator is useless and you know it.'), false);
  assert.equal(sameLine('I want the hot tub.', 'I want the cinema.'), false);
  assert.equal(sameLine('', 'Anything.'), false);
});

test('an answer begun at their pause is written at once and heard only once the final reading confirms the words', async () => {
  const game = chain(['I hate that thing.']);
  game.cohost.note('Where it stands, for your eyes only: they hold the bid on a generator, at $6.', false, 0, true);
  const line = game.cohost.heardEarly('That generator is useless.');
  assert.ok(line);
  await until(() => game.shown.length === 1);
  assert.match(lastShown(game.shown[0]!).join('\n'), /That generator is useless\./);
  await pause(250);
  assert.equal(game.count('cohost-start'), 0, 'not a sound of it before the final reading');
  assert.equal(game.sent.filter((one) => one.kind === 'asked').length, 0);
  assert.equal(line!.confirm('That generator is useless!'), true);
  await until(() => game.count('cohost-done') === 1);
  assert.deepEqual(game.lines(), ['I hate that thing.']);
  // Logged as shown when it is confirmed, in the final reading's words, which the conversation keeps.
  assert.deepEqual(game.sent.filter((one) => one.kind === 'asked').map((one) => one.text), ['That generator is useless!']);
  game.cohost.heard!('What do you mean you hate it?');
  await until(() => game.shown.length === 2);
  assert.match(lastShown(game.shown[1]!).join('\n'), /That generator is useless!/);
  assert.ok(game.traces.some((trace) => /the final reading is the line it began at their pause, \d+ ms on: its answer goes out/.test(trace)));
  game.cohost.close();
});

test('an answer begun at their pause is dropped, and all it was shown taken back, when the final reading has other words', async () => {
  const game = chain(['Early answer.', 'Real answer.']);
  game.cohost.note('Their $6 on a generator is the high bid.', false, 0, 'bid');
  game.cohost.note('Where it stands, for your eyes only: they hold the bid on a generator, at $6.', false, 0, true);
  const line = game.cohost.heardEarly('That generator is');
  await until(() => game.shown.length === 1);
  assert.equal(line!.confirm('That generator is useless and you know it, man.'), false);
  assert.ok(game.traces.some((trace) => /dropped the answer begun at their pause on "That generator is" \(the final reading was/.test(trace)));
  // As the session goes on after a drop: the final reading, as a line of theirs.
  game.cohost.heard!('That generator is useless and you know it, man.');
  await until(() => game.count('cohost-done') === 1);
  assert.deepEqual(game.lines(), ['Real answer.']);
  assert.equal(game.count('cohost-start'), 1);
  const shown = lastShown(game.shown[1]!);
  assert.equal(shown.some((turn) => /^That generator is$/m.test(turn)), false, 'the words at the pause are taken back');
  // What it was told to keep goes with the next thing it is shown; what was for that answer alone does not.
  assert.match(shown.at(-1)!, /That generator is useless and you know it, man\.\nPRODUCER: Their \$6 on a generator is the high bid\./);
  assert.equal(shown.some((turn) => /Where it stands/.test(turn)), false);
  game.cohost.close();
});

test('a cue that comes in while an answer begun at their pause waits is in it; dropped, the cue is answered by itself', async () => {
  const cue = 'A generator went to them for $6. One short line about that.';
  const kept = chain(['Early.', 'Both at once.']);
  const one = kept.cohost.heardEarly('I think the hot tub is overrated.');
  await until(() => kept.shown.length === 1);
  kept.cohost.note(cue, true);
  await until(() => kept.shown.length === 2);
  await pause(100);
  assert.equal(kept.count('cohost-start'), 0);
  assert.equal(one!.confirm('I think the hot tub is overrated.'), true);
  await until(() => kept.count('cohost-done') === 1);
  assert.deepEqual(kept.lines(), ['Both at once.']);
  kept.cohost.close();
  const dropped = chain(['Early.', 'Rewritten.', 'About the sale.']);
  const two = dropped.cohost.heardEarly('I think the hot tub is overrated.');
  await until(() => dropped.shown.length === 1);
  dropped.cohost.note(cue, true);
  await until(() => dropped.shown.length === 2);
  two!.drop('they went on talking');
  await until(() => dropped.count('cohost-done') === 1);
  assert.deepEqual(dropped.lines(), ['About the sale.']);
  const shown = lastShown(dropped.shown[2]!);
  assert.equal(shown.at(-1), `PRODUCER: ${cue}`);
  assert.equal(shown.some((turn) => /hot tub is overrated/.test(turn)), false);
  dropped.cohost.close();
});

test('a small sound of its own still playing does not stop an answer being begun at their pause, and its first sound waits it out', async () => {
  const ends = Date.now() + 400;
  const game = chain(['Fine.'], { instantPlayback: false, soundingUntil: () => ends });
  const line = game.cohost.heardEarly('I think the hot tub is overrated.');
  assert.ok(line);
  assert.equal(line!.confirm('I think the hot tub is overrated.'), true);
  await until(() => game.count('cohost-start') === 1);
  assert.ok(game.starts()[0]! >= ends + 140, `began ${game.starts()[0]! - ends} ms after its sound ended`);
  game.cohost.close();
});

test('an answer begun at their pause and put off behind a small sound is taken back whole when it is dropped', async () => {
  // (2026-11-25: Sonnet writes 1.5 s ahead of the end of a sound, and each one here ends 2.2 s after its
  // chain opens, so the answer is not written yet when the line is dropped. The words at the pause and what came with them
  // stayed queued, and were written later anyway.)
  const sound = () => {
    const ends = Date.now() + 2200;
    return () => ends;
  };
  const other = chain(['Answer.'], { instantPlayback: false, soundingUntil: sound() });
  const line = other.cohost.heardEarly('I want the hot tub', 'Where it stands, for your eyes only: nothing yet.');
  assert.ok(line);
  assert.equal(other.shown.length, 0);
  assert.equal(line!.confirm('I won the hot tub, it was mine all along.'), false);
  other.cohost.heard!('I won the hot tub, it was mine all along.');
  await until(() => other.shown.length === 1);
  const shown = lastShown(other.shown[0]!);
  assert.equal(shown.some((turn) => /I want the hot tub/.test(turn)), false, 'the words at the pause are taken back');
  assert.equal(shown.some((turn) => /nothing yet/.test(turn)), false, 'and what was for that answer alone');
  other.cohost.close();
  // Dropped with nothing after it: nothing is written, and the next pause can begin an answer at once.
  const nothing = chain(['Half an answer.', 'x'], { instantPlayback: false, soundingUntil: sound() });
  const half = nothing.cohost.heardEarly('I think the hot tub is');
  assert.ok(half);
  assert.equal(nothing.shown.length, 0);
  half!.drop('they went on talking');
  assert.ok(nothing.cohost.heardEarly('I think the hot tub is overrated.'), 'nothing is left waiting');
  nothing.cohost.close();
  const quiet = chain(['Half an answer.'], { instantPlayback: false, soundingUntil: sound() });
  const typed = quiet.cohost.heardEarly('I think the hot tub is');
  assert.equal(quiet.shown.length, 0);
  typed!.drop('they typed a line');
  await pause(1000);
  assert.equal(quiet.shown.length, 0, 'nothing is written on dropped words');
  quiet.cohost.close();
});

test('what came in with the final reading has the answer begun at their pause written again with it', async () => {
  const game = chain(['Early.', 'With their point in it.']);
  game.cohost.note('Where it stands, for your eyes only: they hold the bid on a generator, at $6.', false, 0, true);
  const line = game.cohost.heardEarly('That generator is useless.');
  await until(() => game.shown.length === 1);
  // (The game's word on their line, given as it takes the final reading.)
  game.cohost.note('They pushed back on the price. Answer their actual point.', false, 0, true);
  assert.equal(line!.confirm('That generator is useless.'), true);
  await until(() => game.count('cohost-done') === 1);
  assert.deepEqual(game.lines(), ['With their point in it.']);
  const riding = lastShown(game.shown[1]!).at(-1)!;
  assert.match(riding, /PRODUCER: Where it stands/);
  assert.match(riding, /PRODUCER: They pushed back on the price/);
  game.cohost.close();
});

test('no answer is begun at their pause while it is busy, something waits, or a move by a call could be wanted; one never confirmed is dropped', async () => {
  const busy = chain(['A long enough line, this.', 'x'], { instantPlayback: false });
  busy.cohost.heard!('Tell me what you think of the generator, would you?');
  await until(() => busy.count('cohost-start') === 1);
  assert.equal(busy.cohost.heardEarly('And the hot tub too.', 'Where it stands: not for this answer.'), null);
  // (What was to go with it goes nowhere when it is not begun.)
  busy.cohost.heard!('And the hot tub too, while you are at it.');
  await until(() => busy.shown.length === 2, 8000);
  assert.equal(busy.shown[1]!.some((turn) => turn.role === 'user' && /not for this answer/.test(turn.content)), false);
  busy.cohost.close();
  const waiting = chain(['x']);
  waiting.cohost.note('Their $6 is the high bid. Answer at once.', true, 500);
  assert.equal(waiting.cohost.heardEarly('And the hot tub too.'), null);
  waiting.cohost.close();
  const tools = [{ name: 'let_it_go', description: 'x', parameters: {} }];
  const calls = chain(['x'], { tools, toolsNow: () => true });
  assert.equal(calls.cohost.heardEarly('And the hot tub too.'), null);
  calls.cohost.close();
  // (A move by a call not in reach now: it goes ahead, with no tools offered.)
  const spoken = chain(['Fine.'], { tools, toolsNow: () => false });
  assert.ok(spoken.cohost.heardEarly('And the hot tub too.'));
  spoken.cohost.close();
  // Never confirmed: dropped after four seconds, with nothing said.
  const lost = chain(['Never heard.']);
  lost.cohost.heardEarly('And the hot tub too.');
  await until(() => lost.traces.some((trace) => /dropped the answer begun at their pause .*\(no final reading came\)/.test(trace)), 6000);
  await pause(100);
  assert.equal(lost.count('cohost-start'), 0);
  lost.cohost.close();
});

// ---- 2026-11-25, the second run's judging: what gave the chain away between moves, held in code before the voice.

test('it never tells them to ask, and in Who Am I never waits on their question out loud; a clause that does comes off (rank 10)', async () => {
  // Said on the chain in who-sonnet-replay, or written there and cut only by the one-sentence cap.
  for (const line of ["Take your time, I'm not going anywhere.", "It's still your turn, I'm just sitting here.", "You're up."]) assert.equal(handsBack(line), true, line);
  // On their card only: in an auction these are a dare, and in plain talk "Ask me." can be the answer
  // to "Can I ask you something?" (review of 2026-11-25).
  for (const line of ['Ask me.', "Okay, ask me when you're ready.", "Ask me one and I'll answer it.", "Just say it as a question and I'll give you the answer.", 'You gonna ask me something?', 'Hit me with one.', 'Then ask me something about your card.', 'Go ahead, ask me.', 'Keep going, or ask me for a hint.', "Okay, I'm ready.", "Whenever you want, I'm ready.", "Your card's still on, ask away."]) {
    assert.equal(handsBack(line, true), true, line);
    assert.equal(handsBack(line), false, line);
  }
  // A real question of its own, the answer to "are you there?", and a tease answered stay.
  for (const line of ['Wait, was that a question?', "Yeah, I'm here, I keep leaving you hanging.", 'Go ahead, retune me.', "Go for it, I'm not stopping you.", 'Ask me nicely.']) assert.equal(handsBack(line, true), false, line);
  // "I'm ready." answers "Are you ready?".
  assert.equal(handsBack("I'm ready.", true, true), false);
  assert.equal(withoutHandBack("Yeah, I'm here, ask me.", true), "Yeah, I'm here.");
  assert.equal(withoutHandBack('Yeah, still here, just waiting for your next question, bro.', true), 'Yeah, still here.');
  assert.equal(withoutHandBack('That is mine, good luck charm.'), 'That is mine, good luck charm.');
  // A line that only handed the turn back is silence, and is not written again: leaving him be is the point.
  const who = chain(["Okay, I'm ready. Ask me.", "Yeah, I'm here, I keep leaving you hanging. Ask me.", 'Unused.'], { game: 'who-am-i-turns', dice: () => 0.1 });
  who.cohost.heard!('Ok, come on.');
  await until(() => who.traces.filter((trace) => /\(it hands them the turn\)/.test(trace)).length === 2);
  await pause(150);
  assert.equal(who.count('cohost-start'), 0);
  assert.equal(who.shown.length, 1);
  who.cohost.heard!('Are you still there?');
  await until(() => who.count('cohost-done') === 1);
  assert.deepEqual(who.lines(), ["Yeah, I'm here, I keep leaving you hanging."]);
  assert.equal(who.shown.length, 2);
  who.cohost.close();
});

test('asked "Can I ask you something?", its "Yeah, ask me." is said, in plain talk and on their card (review of 2026-11-25)', async () => {
  // Left out as handing the turn back, it was never written again: silence where the answer was.
  const talk = chain(['Yeah, ask me.']);
  talk.cohost.heard!('Can I ask you something?');
  await until(() => talk.count('cohost-done') === 1);
  assert.deepEqual(talk.lines(), ['Yeah, ask me.']);
  talk.cohost.close();
  // "Ask away." hands back in every game, but not as the answer to asking leave.
  const who = chain(['Ask away.'], { game: 'who-am-i-turns', dice: () => 0.1 });
  who.cohost.heard!('Could I ask you something real quick?');
  await until(() => who.count('cohost-done') === 1);
  assert.deepEqual(who.lines(), ['Ask away.']);
  assert.ok(!who.traces.some((trace) => /\(it hands them the turn\)/.test(trace)));
  who.cohost.close();
});

test('a laugh written as a word opening a sentence is the voice\'s laugh at most once in twenty seconds, and otherwise goes (rank 12)', async () => {
  assert.deepEqual(withoutLaughWord('Ha, retune me all you want.', true), { sentence: '[laughs] Retune me all you want.', had: true });
  assert.deepEqual(withoutLaughWord("Ha, you're not even close on this one.", false), { sentence: "You're not even close on this one.", had: true });
  // Never a second direction in a sentence.
  assert.deepEqual(withoutLaughWord('[smug] Haha, no.', true), { sentence: '[smug] No.', had: true });
  assert.deepEqual(withoutLaughWord('Hahaha.', true), { sentence: '[laughs]', had: true });
  assert.deepEqual(withoutLaughWord('Ha, ha, ha, okay.', false), { sentence: 'Okay.', had: true });
  for (const line of ['Hate that.', 'Huh?', 'Hal is a robot.', 'Oh, ha.']) assert.equal(withoutLaughWord(line, true).had, false, line);
  const { asked, voiceSays } = stubVoice();
  const game = chain(["Ha, that one's on the producer, not me.", 'Ha, retune me all you want.'], { game: 'who-am-i-turns', silentVoice: false, voiceSays, takesDir: tempDir() });
  game.cohost.heard!('The producer takes way too long, honestly.');
  await until(() => game.count('cohost-done') === 1);
  game.cohost.heard!('I can retune you right now, in five seconds.');
  await until(() => game.count('cohost-done') === 2);
  // The voice laughs once, the second time within twenty seconds the word only goes, and no caption has the word.
  assert.deepEqual(asked, ["[laughs] That one's on the producer, not me.", 'Retune me all you want.']);
  assert.deepEqual(game.lines(), ["That one's on the producer, not me.", 'Retune me all you want.']);
  game.cohost.close();
  // A sentence that is the laugh and nothing else goes in front of the next one, and is not counted as one.
  const alone = stubVoice();
  const laugh = chain(['Hahaha! Fine, you win that one. Not the next.'], { silentVoice: false, voiceSays: alone.voiceSays, takesDir: tempDir() });
  laugh.cohost.heard!('That was a steal for me and you know it.');
  await until(() => laugh.count('cohost-done') === 1);
  assert.deepEqual(alone.asked, ['[laughs] Fine, you win that one.']);
  laugh.cohost.close();
});

test('past its share of online words and stand-in swears it loses the address word, or the sentence; a line left with nothing is written once more (rank 11)', async () => {
  assert.equal(withoutSlangWords('Bro, that was your guess, not mine.'), 'That was your guess, not mine.');
  assert.equal(withoutSlangWords("I didn't start a sentence, bro."), "I didn't start a sentence.");
  assert.equal(withoutSlangWords("Dude, you're eating them anyway."), "You're eating them anyway.");
  assert.equal(withoutSlangWords('Damn it, I wanted that.'), 'I wanted that.');
  assert.equal(withoutSlangWords('[sighs] Brooo, come on.'), '[sighs] Come on.');
  assert.equal(withoutSlangWords('Bruh.'), '');
  for (const line of ['Your karate guy is cooked.', 'My brother would buy it.', 'okay.']) assert.equal(withoutSlangWords(line), line);
  // The session keeps the count and the words: here bro, dude and cooked, and the share is spent after the first line.
  let spent = false;
  const slangSpent = (sentence: string) => spent && /\b(?:bro+|du+de+|cooked)\b/i.test(sentence);
  const game = chain(['Bro, that was a steal.', "Dude, you're eating them anyway.", 'Your karate guy is cooked. Mine is not.', 'Cooked, bro.', 'Fine, you got me there.', 'Cooked.', 'Still cooked.', 'Unused.'], { slangSpent, dice: () => 0.1 });
  const says = async (theirs: string, done: number) => {
    game.cohost.heard!(theirs);
    await until(() => game.count('cohost-done') === done);
  };
  await says('I got the generator for two, a total steal.', 1);
  spent = true;
  await says('I am eating fries while we play, by the way.', 2);
  await says('My karate guy beats your whole bunker.', 3);
  await says('You are finished in this game, you know that.', 4);
  assert.deepEqual(game.lines(), ['Bro, that was a steal.', "You're eating them anyway.", 'Mine is not.', 'Fine, you got me there.']);
  // Nothing of the fourth line was left: it was written once more, told why in words that name none of them.
  const told = lastShown(game.shown[4]!).at(-1)!;
  assert.match(told, /PRODUCER: What you just wrote had one of your online words or stand-in swears in it/);
  assert.doesNotMatch(told, /\bbro\b|\bcooked\b/i);
  assert.ok(game.sent.some((one) => one.kind === 'note' && /online words or stand-in swears/.test(one.text)));
  // Written again and left out again: nothing, and no third writing.
  game.cohost.heard!('Say something, anything at all, come on.');
  await until(() => game.shown.length === 7);
  await pause(200);
  assert.equal(game.count('cohost-done'), 4);
  assert.equal(game.shown.length, 7);
  game.cohost.close();
  // A move is said whatever it carries: a give-up left unsaid leaves the game waiting.
  const move = chain(["Bro, I'm out."], { game: 'blind-auction', slangSpent: (sentence) => /\bbro\b|\bout\b/i.test(sentence) });
  move.cohost.heard!('Seven dollars for the generator.');
  await until(() => move.count('cohost-done') === 1);
  assert.deepEqual(move.lines(), ["I'm out."]);
  move.cohost.close();
});

test('a sentence it said a moment ago, or the point its last line made, is not said again; a line left with nothing is written once more (rank 4)', async () => {
  // From the second run: the same words, near enough, or said whole inside a longer one; and the same point twice running.
  assert.equal(saidAgain("The bid's already at four.", ["The bid's already at four."]), "The bid's already at four.");
  assert.equal(saidAgain('I have one dollar.', ["I can't. I've only got one dollar left."]), "I've only got one dollar left.");
  assert.equal(saidAgain("Wolverine's your guess, not mine.", ['That was your guess, not mine.', 'No.']), 'That was your guess, not mine.');
  assert.equal(saidAgain("It's not dead, it runs as long as the fuel lasts, and that's plenty.", ['It runs as long as the fuel lasts.']), 'It runs as long as the fuel lasts.');
  assert.equal(saidAgain('You just handed me every movie ever made.', ['Every movie ever made, Joel.']), 'Every movie ever made, Joel.');
  // And within the line being said.
  assert.equal(saidAgain('I wanted that one, honestly.', [], 'Ugh. I wanted that one, honestly.'), 'I wanted that one, honestly.');
  // Not: another number, another point in the same frame, a few words, a point two lines back, or past its last twelve lines.
  assert.equal(saidAgain("The bid's already at four.", ["The bid's already at six."]), null);
  assert.equal(saidAgain('Is that a hint?', ['Is that a joke?']), null);
  assert.equal(saidAgain('Not for me.', ['Not for me.']), null);
  assert.equal(saidAgain('You just handed me every movie ever made.', ['Every movie ever made, Joel.', 'That dog is a menace.']), null);
  assert.equal(saidAgain("The bid's already at four.", ["The bid's already at four.", ...Array.from({ length: 12 }, (_, n) => `Line ${n}.`)]), null);
  const game = chain(['I wanted that one, honestly.', 'I wanted that one, honestly. Next time, then.', 'I wanted that one, honestly.', 'Fair enough, you earned it.'], { dice: () => 0.1 });
  for (let n = 1; n <= 3; n++) {
    game.cohost.heard!(`That one is mine now and you know it, round ${n}.`);
    await until(() => game.count('cohost-done') === n);
  }
  assert.deepEqual(game.lines(), ['I wanted that one, honestly.', 'Next time, then.', 'Fair enough, you earned it.']);
  assert.match(lastShown(game.shown[3]!).at(-1)!, /PRODUCER: What you just wrote, you had said a moment ago, so none of it was said\./);
  assert.ok(game.traces.some((trace) => /none of it was said \(again\), so the line is written once more/.test(trace)));
  game.cohost.close();
  // A move is said however often it has been: bids are meant to sound alike.
  const bids = chain(["I'll go four, I need that doctor.", "I'll go four, I need that doctor."], { game: 'blind-auction' });
  for (let n = 1; n <= 2; n++) {
    bids.cohost.heard!(`Three dollars for the doctor, take ${n}.`);
    await until(() => bids.count('cohost-done') === n);
  }
  assert.deepEqual(bids.lines(), ["I'll go four, I need that doctor.", "I'll go four, I need that doctor."]);
  bids.cohost.close();
  // Written once more and talked over before a sound of it: stopped, and nothing fails (the crash of 2026-11-24 stays fixed).
  const over = chain(['Every single time, honestly.', 'Every single time, honestly.', { text: 'Something new.', afterMs: 300 }, 'After that.']);
  over.cohost.heard!('You always do this to me, every time.');
  await until(() => over.count('cohost-done') === 1);
  over.cohost.heard!('No, really, you always do this to me.');
  await until(() => over.shown.length === 3);
  over.cohost.heard!('Hello? Are you listening to me?');
  await until(() => over.count('cohost-done') === 2);
  assert.deepEqual(over.lines(), ['Every single time, honestly.', 'After that.']);
  over.cohost.close();
});
