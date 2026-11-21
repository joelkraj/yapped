import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import type { LiveEvent } from '@yapped/shared';
import { getPersona } from '../src/cohost/persona.js';
import { verdictOf } from '../src/cohost/laughs.js';
import { expectsSpokenAnswer, heardAfterMs, openGeminiCohost, sameWords, whereSaid } from '../src/live/gemini-live.js';
import { finishedSentences, looksForeign, naturalReplyHoldMs, repeatsItself, samePunchline, wordlessLaughCanStandAlone } from '../src/live/socket.js';

test('only an unusually quick natural reply waits for the rest of a breath', () => {
  const now = 10_000;
  // The two premature replies in the replay began after 303 ms and 171 ms of quiet.
  assert.equal(naturalReplyHoldMs(now, now - 303, 303, false), 297);
  assert.equal(naturalReplyHoldMs(now, now - 171, 171, false), 429);
  // Once the mic has stayed quiet for the full gap, an already-complete turn is not slowed.
  assert.equal(naturalReplyHoldMs(now, now - 600, 303, false), 0);
  assert.equal(naturalReplyHoldMs(now, now - 300, 900, false), 0);
  // Bids, ranks and other game moves always bypass the conversational hold.
  assert.equal(naturalReplyHoldMs(now, now - 100, 100, true), 0);
  assert.equal(naturalReplyHoldMs(now, now - 100, null, false), 0);
});

test('open-mic recovery distinguishes questions from remarks and jokes', () => {
  for (const line of ['What are you doing?', 'Am I a villain', 'Why would you buy that?', 'Can I fly']) assert.ok(expectsSpokenAnswer(line), line);
  for (const line of ['I think I overpaid.', 'Five dollars for a clanker connection.', 'That was ridiculous.', 'Okay buddy, I win.']) assert.ok(!expectsSpokenAnswer(line), line);
  // A question already followed by a new remark is not chased as if it were still the open turn.
  assert.ok(!expectsSpokenAnswer('What are you doing? Never mind, I see it now.'));
});

test('a selected laugh may answer a wordless joke but never replace a game turn', () => {
  assert.ok(wordlessLaughCanStandAlone('', false, false, false));
  assert.ok(!wordlessLaughCanStandAlone('Nice one.', false, false, false));
  assert.ok(!wordlessLaughCanStandAlone('', true, false, false));
  assert.ok(!wordlessLaughCanStandAlone('', false, true, false));
  assert.ok(!wordlessLaughCanStandAlone('', false, false, true));
});

test('only the same self-contained punchline remains eligible after another transcript arrives', () => {
  const joke = 'i m going to drink toilet water for ten years';
  assert.equal(verdictOf('PUNCHLINE'), 'punchline');
  assert.equal(verdictOf('FUNNY'), 'funny');
  assert.ok(samePunchline(joke, "I'm going to drink toilet water. For ten years."));
  assert.ok(!samePunchline(joke, "I'm going to drink toilet water for ten years?"));
  assert.ok(!samePunchline(joke, "I'm going to drink toilet water for ten years. How do you top that?"));
  assert.ok(!samePunchline(joke, 'Wait, I take it back.'));
});

test('a selected punchline plays only the recorded laugh and remembers it, then the next game cue gets its spoken reply', async (t) => {
  const messages: string[] = [];
  const events: LiveEvent[] = [];
  const audio: Buffer[] = [];
  const laugh = Buffer.alloc(4800, 30);
  const voice = Buffer.alloc(4800, 20);
  const wire = Object.assign(new EventEmitter(), {
    readyState: WebSocket.OPEN, send: (data: string) => messages.push(data), close() {},
  });
  const savedKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'offline-test';
  t.after(() => {
    if (savedKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = savedKey;
  });
  let optionsToLaugh = 0;
  const cohost = openGeminiCohost(await getPersona('gremlin'), '', {
    onEvent: (event) => events.push(event),
    onAudio: (pcm) => audio.push(pcm),
    takePunchlineLaugh: () => { optionsToLaugh++; return laugh; },
  }, {}, () => wire as unknown as WebSocket);
  t.after(() => cohost.close());
  const receive = (message: object) => wire.emit('message', JSON.stringify(message));
  const generated = { modelTurn: { parts: [{ inlineData: { data: voice.toString('base64') } }] } };
  const replies = () => events.filter((e) => e.type.startsWith('cohost-'));
  receive({ setupComplete: {} });
  receive({ serverContent: { inputTranscription: { text: 'The toilet water is my backup.' } } });
  receive({ serverContent: generated }); // opening PCM may arrive ahead of the first word
  receive({ serverContent: { ...generated, outputTranscription: { text: 'Haha.' } } });
  receive({ serverContent: { ...generated, outputTranscription: { text: ' You are cooked.' }, turnComplete: true } });
  assert.deepEqual(audio, [laugh]);
  assert.deepEqual(replies().map((e) => e.type), ['cohost-start', 'cohost-done']);
  assert.ok(messages.some((line) => line.includes('None of the words you composed were spoken') && JSON.parse(line).clientContent.turnComplete === false));
  events.length = audio.length = 0;
  cohost.note('Give your ruling.', true);
  receive({ serverContent: { ...generated, outputTranscription: { text: 'You got it.' }, turnComplete: true } });
  assert.equal(optionsToLaugh, 1);
  assert.deepEqual(audio, [voice]);
  assert.deepEqual(replies().map((e) => e.type), ['cohost-start', 'cohost-text', 'cohost-done']);
  events.length = audio.length = 0;
  receive({ serverContent: { inputTranscription: { text: 'What was my best pick?' } } });
  receive({ serverContent: { ...generated, outputTranscription: { text: 'Radio.' }, turnComplete: true } });
  assert.equal(optionsToLaugh, 1);
  assert.deepEqual(audio, [voice]);
  assert.deepEqual(replies().map((e) => e.type), ['cohost-start', 'cohost-text', 'cohost-done']);
});

test('the board follows the voice to the number, not the written words', () => {
  // Where the voice reached the number in recorded lines, in seconds from the start of the line.
  const heard: [string, string, number][] = [
    ['One. We both got it right.', 'one', 0.1],
    ["I'll go four.", 'four', 0.5],
    ["I'll go six. You can't survive offline.", 'six', 0.58],
    ['Take it for seven. You paid way too much.', 'seven', 0.59],
    ['Stop stalling and read the next one.', 'one', 1.57],
  ];
  for (const [line, word, at] of heard) {
    const guess = heardAfterMs(line, whereSaid(line, word)) / 1000;
    assert.ok(Math.abs(guess - at) <= 0.25, `"${line}": ${guess.toFixed(2)} s, heard at ${at} s`);
  }
  // A number after a whole sentence is a sentence and a breath away, not at the top of the line.
  const late = 'My code is smarter than you. Two dollars.';
  assert.ok(heardAfterMs(late, whereSaid(late, 'two')) > 1500);
  // "one" is not said in "someone", and a number that is not there is nowhere.
  assert.equal(whereSaid('Someone is bluffing.', 'one'), -1);
  assert.equal(whereSaid('No bid from me.', 'three'), -1);
});

test('two accounts of the same sentence are known for the same sentence', () => {
  const ears = "Alright, you can have it, I pass. I'm just trying to make sure you overpay for useless items. Water is the only essential thing.";
  const service = "All right, you can have it. I pass. I'm just trying to make sure you overpay for useless items. Water is the only essential thing. And then I guess food, but vending machine food is whack.";
  assert.ok(sameWords(ears, service));
  // A bid the service wrote down as something else is not the same sentence: it still has to be passed on.
  assert.ok(!sameWords('7.', 'wenn'));
  assert.ok(!sameWords('I bid five.', 'So you are saying you already took over?'));
});

test('a line in another language is known for one, and English is left alone', () => {
  // What it said after "Nine." was heard as "Nein.".
  for (const line of ['Du kannst da nicht mithalten.', 'No puedes con eso, es todo.', 'Ça ne marche pas.', 'Das ist nicht gut.']) assert.ok(looksForeign(line), line);
  for (const line of ['Nine? Ten dollars.', 'You bailed! You totally bailed on me.', 'Take it for three. Enjoy being broke.', 'No.', 'Nein.', 'I need a doctor, not a hot tub.', 'What a waste.']) {
    assert.ok(!looksForeign(line), line);
  }
});

test('a sentence the cohost has already said is known for a repeat, and a short bid is not', () => {
  const said = ['My ten-year food supply crushes your useless Wi-Fi. Yeah, I cooked you. Not close.', 'Violence does not change facts. My bunker wins.', 'Four dollars.'];
  assert.equal(repeatsItself('My ten-year food supply crushes your useless Wi-Fi. Yeah, I cooked you. Not close.', said), 'My ten-year food supply crushes your useless Wi-Fi.');
  assert.equal(repeatsItself('That dog is your problem. Yeah, I cooked you.', said), 'Yeah, I cooked you.');
  // A bid said the same way twice is a bid, and a new sentence is new.
  assert.equal(repeatsItself('Four dollars.', said), null);
  assert.equal(repeatsItself('Your hot tub is dead weight.', said), null);
});

test('a line is given to the game a finished sentence at a time, as it is written down', () => {
  const texts = (line: string, from: number, over: boolean) => finishedSentences(line, from, over).sentences.map((sentence) => sentence.text);
  // A sentence is finished when more of the line follows it; the last one waits for the end of the line.
  assert.deepEqual(texts('Five? Six dollars.', 0, false), ['Five?']);
  assert.deepEqual(texts('Five? Six dollars.', 0, true), ['Five?', 'Six dollars.']);
  // "Five." at the end of what has arrived so far may yet be "Five... for that?".
  assert.deepEqual(texts('Five.', 0, false), []);
  assert.deepEqual(texts('Five... for a vending machine? No.', 0, true), ['Five... for a vending machine?', 'No.']);
  // Nothing is given twice: the next call starts where the last one stopped.
  const first = finishedSentences('Six. You really ', 0, false);
  assert.deepEqual(first.sentences.map((sentence) => sentence.text), ['Six.']);
  assert.deepEqual(texts('Six. You really want it?', first.next, true), ['You really want it?']);
  // Where each one starts, so the board can go up as the voice reaches it.
  assert.equal(finishedSentences('Five? Six dollars.', 0, true).sentences[1]!.at, 6);
});
