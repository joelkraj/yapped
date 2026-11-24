import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import type { LiveEvent } from '@yapped/shared';
import { getPersona } from '../src/cohost/persona.js';
import { createLaughs, LAUGH_EVERY_MS, verdictOf } from '../src/cohost/laughs.js';
import { expectsSpokenAnswer, heardAfterMs, openGeminiCohost, sameWords, whereSaid } from '../src/live/gemini-live.js';
import { finishedSentences, looksForeign, naturalReplyHoldMs, repeatsItself, samePunchline, settledJokeWindow, wordlessLaughCanStandAlone } from '../src/live/socket.js';

function useOfflineGeminiKey(t: TestContext) {
  const savedKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'offline-test';
  t.after(() => {
    if (savedKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = savedKey;
  });
}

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
  const elevator = 'twelve hours later the elevator music filed for workers compensation';
  assert.ok(samePunchline(elevator, "12 hours later the elevator music filed for workers' compensation."));
  assert.ok(samePunchline('by hour ten even the music gave up', 'By our 10:00 even the music gave up.'));
  const beans = 'beans with a side of smaller beans';
  assert.ok(samePunchline(beans, 'My restaurant has one menu item. Beans with a side of smaller beans.'));
  assert.ok(!samePunchline(beans, 'Beans with a side of smaller beans. Tell me your best pick.'));
  assert.ok(!samePunchline(beans, 'Did you pick the beans? Beans with a side of smaller beans.'));
  assert.ok(!samePunchline(beans, 'Give me your vote. Beans with a side of smaller beans.'));
});

test('a finished joke belongs to the same settled round, sale, or already-delivered verdict', () => {
  const sale = { format: 'blind-auction', phase: 'sold', itemNumber: 2 };
  const round = { format: 'who-am-i', phase: 'solved', round: 1 };
  assert.ok(settledJokeWindow(sale, false));
  assert.notEqual(settledJokeWindow(sale, false), settledJokeWindow({ ...sale, itemNumber: 3 }, false));
  assert.equal(settledJokeWindow({ ...sale, phase: 'bidding' }, false), null);
  assert.ok(settledJokeWindow(round, false));
  assert.equal(settledJokeWindow({ ...round, phase: 'asking' }, false), null);
  assert.equal(settledJokeWindow({ ...round, phase: 'finished' }, false), null);
  assert.ok(settledJokeWindow({ ...round, phase: 'finished' }, true));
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
  useOfflineGeminiKey(t);
  let optionsToLaugh = 0;
  let release!: () => void;
  let judging = new Promise<void>((resolve) => { release = resolve; });
  const cohost = openGeminiCohost(await getPersona('gremlin'), '', {
    onEvent: (event) => events.push(event),
    onAudio: (pcm) => audio.push(pcm),
    waitForPunchline: () => judging,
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
  // In the replay Gemini had already generated its words while the studio held the first sound.
  assert.deepEqual(audio, []);
  assert.deepEqual(replies(), []);
  release();
  await Promise.resolve();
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
  events.length = audio.length = 0;
  judging = new Promise<void>((resolve) => { release = resolve; });
  receive({ serverContent: { inputTranscription: { text: 'The elevator ate my lunch.' } } });
  receive({ serverContent: generated });
  receive({ serverContent: { inputTranscription: { text: ' What did you buy?' } } });
  receive({ serverContent: { ...generated, outputTranscription: { text: 'A radio.' }, turnComplete: true } });
  release();
  await Promise.resolve();
  assert.equal(optionsToLaugh, 1, 'a question added during the wait must keep its answer');
  assert.deepEqual(audio, [voice, voice]);
  assert.deepEqual(replies().map((e) => e.type), ['cohost-start', 'cohost-text', 'cohost-done']);
  events.length = audio.length = 0;
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  receive({ serverContent: { inputTranscription: { text: 'My resume says assistant manager of snacks.' } } });
  receive({ serverContent: { ...generated, outputTranscription: { text: 'Oh wow.' } } });
  await Promise.resolve();
  now += 5000;
  cohost.floorBusy(); // the local laugh is over but the provider has not closed its turn
  receive({ serverContent: { turnComplete: true } });
  assert.deepEqual(audio, [laugh]);
  assert.deepEqual(replies().map((e) => e.type), ['cohost-start', 'cohost-done']);
  assert.ok(!messages.some((message) => message.includes('You went quiet')));
});

test('a selected setup can grow into a two-sentence mic joke before its one laugh spends the cooldown', async (t) => {
  useOfflineGeminiKey(t);
  const laugh = Buffer.alloc(4800, 30);
  const takes = createLaughs([laugh, Buffer.alloc(4800, 35)]);
  const setup = 'my basketball team has five imaginary friends';
  const whole = setup + ' even they called in sick';
  let take = takes.choose(128200, 0);
  assert.equal(take, laugh);
  const wire = Object.assign(new EventEmitter(), { readyState: WebSocket.OPEN, close() {}, send() {} });
  let words = '';
  const audio: Buffer[] = [];
  const cohost = openGeminiCohost(await getPersona('gremlin'), '', {
    onEvent(event) { if (event.type === 'you-text') words = event.text; },
    takePunchlineLaugh: () => samePunchline(whole, words) ? take : null,
    onAudio(pcm, recorded) {
      audio.push(pcm);
      if (recorded) takes.played(pcm, 132600);
    },
  }, {}, () => wire as unknown as WebSocket);
  t.after(() => cohost.close());
  const receive = (message: object) => wire.emit('message', JSON.stringify(message));
  const hears = (text: string) => receive({ serverContent: { inputTranscription: { text } } });
  receive({ setupComplete: {} });
  hears('My basketball team has five imaginary friends.');
  hears(' Even they');
  assert.ok(!samePunchline(setup, words) && !samePunchline(whole, words));
  hears(' called in sick.');
  assert.ok(samePunchline(whole, words));
  take = takes.choose(131600, 0);
  assert.equal(take, laugh, 'the unheard setup spent neither the cooldown nor the take');
  receive({ serverContent: { outputTranscription: { text: 'Bro.' }, turnComplete: true } });
  assert.deepEqual(audio, [laugh]);
  assert.equal(takes.choose(132600 + LAUGH_EVERY_MS - 1), null);
  assert.notEqual(takes.choose(132600 + LAUGH_EVERY_MS, 0), laugh);
});

test('identical single-card requests read the current score and the question that was heard', async (t) => {
  const answers: string[] = [];
  const wire = Object.assign(new EventEmitter(), {
    readyState: WebSocket.OPEN, close() {},
    send(data: string) {
      const response = JSON.parse(data).toolResponse?.functionResponses[0];
      if (response) answers.push(response.response.result.result);
    },
  });
  useOfflineGeminiKey(t);
  let boardReply = '';
  const cohost = openGeminiCohost(await getPersona('gremlin'), '', {
    onEvent() {}, onAudio() {}, onToolCall: () => ({ ok: true, result: boardReply }),
  }, { game: 'who-am-i-turns' }, () => wire as unknown as WebSocket);
  t.after(() => cohost.close());
  wire.emit('message', JSON.stringify({ setupComplete: {} }));
  const call = (name: string, args: Record<string, string>, reply: string) => {
    boardReply = reply;
    wire.emit('message', JSON.stringify({ toolCall: { functionCalls: [{ id: String(answers.length), name, args }] } }));
  };
  call('my_next_question', { their_answer: 'none' }, 'Ask about the Avengers.');
  call('my_next_question', { their_answer: 'none' }, 'They heard that question. Wait for their answer.');
  call('creator_guessed', { name: 'Hulk' }, 'They got Hulk.');
  call('creator_guessed', { name: 'Hulk' }, 'Their score already stands.');
  assert.deepEqual(answers, ['Ask about the Avengers.', 'They heard that question. Wait for their answer.', 'They got Hulk.', 'Their score already stands.']);
});

test('a missing end packet after an audible Who guess leaves the ruling to the creator', async (t) => {
  const messages: string[] = [];
  const events: LiveEvent[] = [];
  const wire = Object.assign(new EventEmitter(), { readyState: WebSocket.OPEN, close() {}, send: (data: string) => messages.push(data) });
  useOfflineGeminiKey(t);
  const cohost = openGeminiCohost(await getPersona('gremlin'), '', {
    onEvent: (e) => events.push(e), onAudio() {},
  }, { game: 'who-am-i-turns' }, () => wire as unknown as WebSocket);
  t.after(() => cohost.close());
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  wire.emit('message', JSON.stringify({ setupComplete: {} }));
  wire.emit('message', JSON.stringify({ serverContent: {
    modelTurn: { parts: [{ inlineData: { data: Buffer.alloc(4800, 20).toString('base64') } }] },
    outputTranscription: { text: 'Am I Scarlet Witch?' },
  } }));
  assert.ok(events.some((e) => e.type === 'cohost-start'));
  now += 5000;
  cohost.floorBusy();
  assert.ok(events.some((e) => e.type === 'cohost-done'));
  assert.ok(!messages.some((message) => message.includes('You went quiet')));
});

test('an incorrect handover reaches neither playback nor the board, and a replacement passes at the standing bid', async (t) => {
  const sent: string[] = [];
  const events: LiveEvent[] = [];
  const audio: Buffer[] = [];
  const voice = Buffer.alloc(4800, 20);
  const wire = Object.assign(new EventEmitter(), {
    readyState: WebSocket.OPEN, send: (data: string) => sent.push(data), close() {},
  });
  useOfflineGeminiKey(t);
  let bid = { item: 1, price: 5, sold: false };
  const cohost = openGeminiCohost(await getPersona('gremlin'), '', {
    onEvent: (e) => events.push(e), onAudio: (pcm) => audio.push(pcm),
  }, { handoverPrice: () => bid }, () => wire as unknown as WebSocket);
  t.after(() => cohost.close());
  const packet = (delta: string, complete = false) => wire.emit('message', JSON.stringify({ serverContent: {
    modelTurn: { parts: [{ inlineData: { data: voice.toString('base64') } }] },
    outputTranscription: { text: delta }, turnComplete: complete,
  } }));
  const words = () => events.flatMap((e) => e.type === 'cohost-text' ? [e.delta] : []).join('');
  const replies = () => events.filter((e) => e.type.startsWith('cohost-'));
  const retries = () => sent.filter((line) => line.includes('Hand this item to them'));
  wire.emit('message', JSON.stringify({ setupComplete: {} }));
  packet('');
  packet('Take it');
  packet(' for ');
  assert.equal(replies().length, 0);
  packet('six.', true);
  assert.deepEqual(audio, []);
  assert.deepEqual(replies(), []);
  assert.equal(retries().length, 1);
  packet('I pass. You can have it for $6.', true);
  assert.deepEqual(audio, []);
  assert.equal(retries().length, 1);
  packet('Take it for five.', true);
  assert.deepEqual(audio, [voice]);
  assert.equal(words(), 'Take it for five.');
  assert.deepEqual(replies().map((e) => e.type), ['cohost-start', 'cohost-text', 'cohost-done']);
  audio.length = events.length = 0;
  packet("I'll take it for six.");
  assert.deepEqual(audio, []);
  wire.emit('message', JSON.stringify({ serverContent: { generationComplete: true } }));
  assert.deepEqual(audio, [voice]);
  assert.equal(words(), "I'll take it for six.");
  packet('', true);
  audio.length = events.length = 0;
  packet('Six.');
  packet(' Actually, take it for six.', true);
  assert.deepEqual(audio, []);
  assert.deepEqual(replies(), []);
  packet('Take it');
  bid = { item: 2, price: 5, sold: false };
  packet(' for five.', true);
  assert.deepEqual(audio, []);
  assert.deepEqual(replies(), []);
  assert.equal(retries().length, 1, 'an old handover is never chased on a new item');
  packet('Take it for');
  wire.emit('message', JSON.stringify({ serverContent: { interrupted: true } }));
  packet(' six.', true);
  assert.deepEqual(audio, []);
  assert.deepEqual(replies(), []);
  wire.emit('message', JSON.stringify({ serverContent: { outputTranscription: { text: 'Take it.' }, turnComplete: true } }));
  assert.deepEqual(replies(), [], 'a transcript without any voice cannot sell an item');
  packet('All yours.', true);
  assert.equal(words(), 'All yours.');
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
