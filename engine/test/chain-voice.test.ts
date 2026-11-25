import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LiveEvent, Persona } from '@yapped/shared';
import { habits, handsBack, openChainCohost, silence, spokenByAVoice, takeSentences, withoutTags, withoutVocative, wornOut, type ChainOptions, type ChainTurn, type ChainWrite } from '../src/live/chain-voice.js';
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
const until = async (what: () => boolean, ms = 4000) => {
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
    { onEvent: (event) => events.push({ ...event, at: Date.now() }), onAudio: (pcm) => (sound += pcm.length), onTrace: (what) => traces.push(what), onUsage: (usage) => used.push(usage), ...(onToolCall ? { onToolCall } : {}) },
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
  return { cohost, events, traces, shown, used, lines, count, starts, sound: () => sound };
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
  assert.match(spokenByAVoice('mystery-draft'), /more often than not you say one line about it before any number/);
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
  const before = ['That vending machine is junk.', 'I said that vending machine is junk.'];
  assert.equal(wornOut('That vending machine is junk, though.', before), true);
  assert.equal(wornOut('That vending machine is junk, though.', before.slice(1)), false);
  assert.equal(wornOut('I want it.', before), false);
  const game = chain([before[0]!, before[1]!, 'That vending machine is junk, though. I mean it.', 'That vending machine is junk.']);
  for (let i = 1; i <= 4; i++) {
    game.cohost.heard!(`Why do you keep going on about it, take ${i}?`);
    await until(() => game.count('cohost-done') === i);
  }
  assert.deepEqual(game.lines().slice(2), ['I mean it.', 'That vending machine is junk.']);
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
    game.cohost.note('A generator went to you for $6. One short line about that.', true);
    await pause(60);
    // And they talk over whatever is sounding by then.
    game.cohost.interrupted(40);
    await pause(700);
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
  // All of it has arrived, and a quarter of it has been played, when they cut in.
  game.cohost.interrupted(Math.round((line.length * 65) / 4));
  game.cohost.heard!('Stop counting, that is plenty for me.');
  await until(() => game.count('cohost-done') === 2);
  assert.match(lastShown(game.shown[1]!).join('\n'), /The only part of your last reply anyone heard was: "One two three"/);
  game.cohost.close();
  // Cut off while it is still arriving: the reply ends there, and is said to have.
  const mid = chain([line], { instantPlayback: false, silentRush: 1 });
  mid.cohost.heard!('Count to twelve for me, would you please?');
  await until(() => mid.count('cohost-start') === 1);
  await pause(80);
  mid.cohost.interrupted(80);
  await until(() => mid.count('cohost-done') === 1);
  mid.cohost.close();
});
