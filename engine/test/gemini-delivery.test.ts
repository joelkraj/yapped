import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import type { LiveEvent } from '@yapped/shared';
import { getPersona } from '../src/cohost/persona.js';
import { openGeminiCohost } from '../src/live/gemini-live.js';
import type { LiveCohostHandlers, LiveCohostOptions } from '../src/live/grok-voice.js';

/**
 * How cues reach Gemini Live (study of 2026-11-25): never in the second it is about to answer the
 * creator by itself, a reaction-only cue not at all once it has answered them in its own words, a
 * reply with no words asked again when a move is owed, and the line handed over for its move as soon
 * as all of it is written.
 */

const VOICE = Buffer.alloc(4800, 20); // 100 ms of sound
const LONG_VOICE = Buffer.alloc(24_000, 20); // half a second of it

async function open(t: TestContext, handlers: Partial<LiveCohostHandlers>, options: LiveCohostOptions) {
  const savedKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'offline-test';
  const sent: string[] = [];
  const events: LiveEvent[] = [];
  const traces: string[] = [];
  const wire = Object.assign(new EventEmitter(), { readyState: WebSocket.OPEN, send: (data: string) => sent.push(data), close() {} });
  const cohost = openGeminiCohost(
    await getPersona('gremlin'),
    '',
    { onEvent: (event) => events.push(event), onAudio() {}, onTrace: (what) => traces.push(what), ...handlers },
    options,
    () => wire as unknown as WebSocket,
  );
  t.after(() => {
    cohost.close();
    if (savedKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = savedKey;
  });
  const receive = (message: object) => wire.emit('message', JSON.stringify(message));
  receive({ setupComplete: {} });
  /** Everything sent to the service as text, in order. */
  const asked = () => sent.flatMap((line) => (JSON.parse(line) as { realtimeInput?: { text?: string } }).realtimeInput?.text ?? []);
  /** What went in as context that asks for no turn (clientContent with the turn left open), in order. */
  const context = () =>
    sent.flatMap((line) => {
      const content = (JSON.parse(line) as { clientContent?: { turns?: { parts?: { text?: string }[] }[]; turnComplete?: boolean } }).clientContent;
      return content && content.turnComplete === false ? (content.turns ?? []).flatMap((turn) => (turn.parts ?? []).flatMap((part) => part.text ?? [])) : [];
    });
  /** One whole reply of the service's own: its voice, its words, the end of its turn. */
  const replies = (words: string, pcm = VOICE) => {
    receive({ serverContent: { modelTurn: { parts: [{ inlineData: { data: pcm.toString('base64') } }] }, outputTranscription: { text: words } } });
    receive({ serverContent: { turnComplete: true } });
  };
  return { cohost, receive, asked, context, replies, events, traces };
}

test('a cue is not sent in the second Gemini is about to answer them, and goes when that answer is over', async (t) => {
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  let theirVoice = 0;
  const { cohost, asked, replies, traces } = await open(t, {}, { creatorLastVoiceAt: () => theirVoice });
  // Nobody has spoken: a cue goes at once, as it always did.
  cohost.note('Next: a generator. Open if you want it.', true);
  assert.deepEqual(asked(), ['PRODUCER: Next: a generator. Open if you want it.']);
  replies('Two dollars.');
  // They said something 0.6 s ago, since its last turn ended: it is about to answer that by itself.
  now += 3000;
  theirVoice = now - 600;
  cohost.note('They have gone quiet on your bid. Lean on them.', true);
  assert.equal(asked().length, 1);
  assert.equal(traces.filter((what) => what.startsWith('cue held: their voice was on the microphone 600 ms ago')).length, 1);
  // Its own answer to them, and then the cue: one turn later, not on top of it.
  now += 900;
  replies('Scared of a generator?');
  assert.deepEqual(asked().slice(1), ['PRODUCER: They have gone quiet on your bid. Lean on them.']);
  replies('Going once.');
  // Their voice from before its last turn ended is not something it is about to answer.
  now += 400;
  cohost.note('The auction is over.', true);
  assert.equal(asked().at(-1), 'PRODUCER: The auction is over.');
});

test('held for that second and no answer begins: the cue is asked when the second is up', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 2_000_000 });
  let theirVoice = 0;
  const { cohost, asked } = await open(t, {}, { creatorLastVoiceAt: () => theirVoice });
  t.mock.timers.tick(5000);
  theirVoice = Date.now() - 500;
  cohost.note('A flamethrower went to them for $4.', true);
  assert.deepEqual(asked(), []);
  t.mock.timers.tick(1300);
  assert.deepEqual(asked(), [], 'still inside the second');
  t.mock.timers.tick(200);
  assert.deepEqual(asked(), ['PRODUCER: A flamethrower went to them for $4.']);
});

test('a cue does not cut off a reply whose opening sound has arrived and whose words have not', async (t) => {
  let now = 2_500_000;
  t.mock.method(Date, 'now', () => now);
  const { cohost, receive, asked, traces } = await open(t, {}, {});
  const breath = { serverContent: { modelTurn: { parts: [{ inlineData: { data: Buffer.alloc(4800).toString('base64') } }] } } };
  receive(breath);
  cohost.note('They have gone quiet on your bid.', true);
  assert.deepEqual(asked(), []);
  assert.equal(traces.filter((what) => what.startsWith('cue held: a reply of the service')).length, 1);
  // The reply comes: the cue follows it.
  receive({ serverContent: { modelTurn: { parts: [{ inlineData: { data: VOICE.toString('base64') } }] }, outputTranscription: { text: 'Six. You heard me.' }, turnComplete: true } });
  assert.deepEqual(asked(), ['PRODUCER: They have gone quiet on your bid.']);
  receive({ serverContent: { modelTurn: { parts: [{ inlineData: { data: VOICE.toString('base64') } }] }, outputTranscription: { text: 'Going once.' }, turnComplete: true } });
  // Or it stops on its opening breath, as it does when it hears them just then: the cue goes when that is plain.
  receive(breath);
  cohost.note('Next: a doctor.', true);
  assert.equal(asked().length, 1);
  now += 1000;
  cohost.floorBusy();
  assert.equal(asked().at(-1), 'PRODUCER: Next: a doctor.');
});

test('a cue that only asks for a reaction is not asked once it has answered them in its own words', async (t) => {
  let now = 3_000_000;
  t.mock.method(Date, 'now', () => now);
  let theirVoice = 0;
  const { cohost, asked, replies, traces } = await open(t, {}, { creatorLastVoiceAt: () => theirVoice });
  // "You can have it." Gemini heard that, and the sale cue arrives half a second after their voice.
  now += 5000;
  theirVoice = now - 500;
  const sale = 'A generator went to you for $6. One beat: gloat in three words.';
  cohost.note(sale, true, 0, false, true);
  assert.deepEqual(asked(), []);
  now += 1000;
  replies('Mine. Six well spent.');
  // Not asked on top of that. What it says happened rides on the next thing asked, marked as dealt with.
  assert.deepEqual(asked(), []);
  assert.equal(traces.filter((what) => what.includes('is only noted')).length, 1);
  now += 3000;
  cohost.note('Next: a doctor.', true);
  const next = asked().at(-1)!;
  assert.match(next, /^PRODUCER: This was for a moment you have since answered in words of your own\. Keep what it tells you, and react to it no further: A generator went to you for \$6\./);
  // Only the fact: its ask, passed on with it, was said one item late (rank 13, review of 2026-11-25).
  assert.doesNotMatch(next, /One beat/);
  assert.equal(next.split('\n').at(-1), 'PRODUCER: Next: a doctor.');
  replies('Three.');

  // The same cue, and this time its turn has a voice and no words: the reaction is asked for.
  now += 5000;
  theirVoice = now - 500;
  cohost.note(sale, true, 0, false, true);
  now += 1000;
  replies('', LONG_VOICE);
  assert.equal(asked().at(-1), `PRODUCER: ${sale}`);
  replies('Mine.');

  // Marked as worth nothing after that answer (a word about how to take their line): dropped, not kept.
  now += 5000;
  theirVoice = now - 500;
  cohost.note('They have caught you getting something wrong. Own it.', true, 0, true, true);
  now += 1000;
  replies('Oh. Yeah, that is on me.');
  now += 3000;
  cohost.note('Next: a hot tub.', true);
  assert.equal(asked().at(-1), 'PRODUCER: Next: a hot tub.');
});

test('"Take it." alone is no answer to a sale it won: the line about winning is still asked (rank 18, review of 2026-11-25)', async (t) => {
  // mystery-gemini-scripted 27.4 and 47.3: "Take it for 6." got "Take it.", and that counted as its line.
  let now = 3_200_000;
  t.mock.method(Date, 'now', () => now);
  let theirVoice = 0;
  const { cohost, asked, replies, traces } = await open(t, {}, { creatorLastVoiceAt: () => theirVoice });
  now += 5000;
  theirVoice = now - 500;
  const sale = 'The Rock went to you for $6. One beat: gloat in three words.';
  cohost.note(sale, true, 0, false, true);
  assert.deepEqual(asked(), []);
  now += 1000;
  replies('Take it.');
  assert.equal(asked().at(-1), `PRODUCER: ${sale}`);
  assert.equal(traces.filter((what) => what.includes('is only noted')).length, 0);
  replies('Mine. Six well spent.');
  // A sale to them is answered by its give-up all the same.
  now += 5000;
  theirVoice = now - 500;
  cohost.note('Shrek went to them for $7. One beat.', true, 0, false, true);
  now += 1000;
  replies('Take it.');
  assert.equal(asked().length, 1);
  assert.equal(traces.filter((what) => what.includes('is only noted')).length, 1);
});

test('a thing put up while their voice holds the cue back goes in at once as context, its first sentence only (rank 5f, review of 2026-11-25)', async (t) => {
  // mystery-gemini-replay 39.6: "There's nothing on the board right now." with Gordon Ramsay up and bid on.
  let now = 3_300_000;
  t.mock.method(Date, 'now', () => now);
  let theirVoice = 0;
  const { cohost, asked, context, replies } = await open(t, {}, { creatorLastVoiceAt: () => theirVoice });
  now += 5000;
  theirVoice = now - 500;
  cohost.note('Next: Wi-Fi (Works. Nobody else is online). You $20, them $17. Let them open.', true);
  assert.deepEqual(asked(), []);
  assert.deepEqual(context(), ['PRODUCER: Next: Wi-Fi (Works. Nobody else is online).']);
  // The whole cue is still asked, once its answer to them is over; the first sentence went in once.
  now += 1000;
  replies('Yeah, whatever.');
  assert.equal(asked().at(-1), 'PRODUCER: Next: Wi-Fi (Works. Nobody else is online). You $20, them $17. Let them open.');
  assert.equal(context().length, 1);
  // Any other cue held that way goes in whole when it is asked, and not ahead.
  replies('Two.');
  now += 5000;
  theirVoice = now - 500;
  cohost.note('They have gone quiet on your bid.', true);
  assert.equal(context().length, 1);
});

test('a reaction it was never asked for is old news once it has spoken again unasked', async (t) => {
  let now = 3_500_000;
  t.mock.method(Date, 'now', () => now);
  let theirVoice = 0;
  const { cohost, asked, replies } = await open(t, {}, { creatorLastVoiceAt: () => theirVoice });
  now += 5000;
  theirVoice = now - 500;
  cohost.note('A generator went to you for $6. One beat: gloat in three words.', true, 0, false, true);
  now += 1000;
  replies('Mine. Six well spent.');
  // They say something else and it answers that by itself, before the game asks it for anything.
  now += 4000;
  replies('It runs on spite, obviously.');
  now += 3000;
  cohost.note('Next: a doctor.', true);
  assert.deepEqual(asked(), ['PRODUCER: Next: a doctor.']);
});

test('a reaction cue that arrives during a line it began before they spoke is still asked', async (t) => {
  let now = 4_000_000;
  t.mock.method(Date, 'now', () => now);
  let theirVoice = 0;
  const { cohost, receive, asked } = await open(t, {}, { creatorLastVoiceAt: () => theirVoice });
  cohost.note('Say what you are saving for.', true);
  receive({ serverContent: { modelTurn: { parts: [{ inlineData: { data: VOICE.toString('base64') } }] }, outputTranscription: { text: 'I am saving for the doctor,' } } });
  // They pass under its line; the service is not listening while it speaks.
  now += 800;
  theirVoice = now;
  now += 600;
  const sale = 'A generator went to you for $6. One beat.';
  cohost.note(sale, true, 0, false, true);
  receive({ serverContent: { outputTranscription: { text: ' obviously.' }, turnComplete: true } });
  assert.equal(asked().at(-1), `PRODUCER: ${sale}`);
});

test('a reply with a voice and no words is asked again when a move is owed, not only after a question', async (t) => {
  let owed = false;
  const { asked, replies, traces } = await open(t, {}, { creatorSaidSince: () => "I'm gonna pass.", moveJustMade: () => owed });
  // A pass is not a question: with no word that a move was taken from it, nobody asked again (10.9 s of
  // nothing in the session of 2026-11-21T06-24-47).
  replies('', LONG_VOICE);
  assert.deepEqual(asked(), []);
  assert.equal(traces.filter((what) => what.startsWith('the unheard line was not a question or a move')).length, 1);
});

test('with a move just taken from their line, a wordless reply is put right at once', async (t) => {
  const { asked, replies } = await open(t, {}, { creatorSaidSince: () => "I'm gonna pass.", moveJustMade: () => true });
  replies('', LONG_VOICE);
  assert.equal(asked().length, 1);
  assert.match(asked()[0]!, /^PRODUCER: They just said to you: "I'm gonna pass\."\. You gave them nothing back/);
});

test('with its own move due and no account of their words, it is asked for the move and not offered silence', async (t) => {
  const { asked, replies } = await open(t, {}, { holdsFloor: () => true });
  replies('', LONG_VOICE);
  assert.equal(asked().length, 1);
  assert.doesNotMatch(asked()[0]!, /say nothing/i);
  assert.match(asked()[0]!, /^PRODUCER: They are waiting on you\./);
});

test('a cue held behind a reply that turns out to be a voice with no words is what is asked, and nothing more on top of it (review of 2026-11-25)', async (t) => {
  let now = 5_000_000;
  t.mock.method(Date, 'now', () => now);
  // They have just bid: the game waits on the cohost's answer, and has just taken their move.
  const { cohost, receive, asked, traces } = await open(t, {}, { holdsFloor: () => true, moveJustMade: () => true, creatorSaidSince: () => 'Seven.' });
  // Its answer's sound arrives, with no words written for it yet, and a cue comes in meanwhile: it waits behind that reply.
  receive({ serverContent: { modelTurn: { parts: [{ inlineData: { data: LONG_VOICE.toString('base64') } }] } } });
  cohost.note('They bid $7 on a generator. Answer it.', true);
  assert.deepEqual(asked(), []);
  // No words ever come for that voice: the turn is ended from here, and the cue goes.
  now += 1000;
  cohost.floorBusy();
  assert.deepEqual(asked(), ['PRODUCER: They bid $7 on a generator. Answer it.']);
  // Its answer to the cue is the one line: nothing was queued behind it.
  receive({ serverContent: { modelTurn: { parts: [{ inlineData: { data: VOICE.toString('base64') } }] }, outputTranscription: { text: 'Eight.' }, turnComplete: true } });
  assert.deepEqual(asked(), ['PRODUCER: They bid $7 on a generator. Answer it.']);
  assert.equal(traces.filter((what) => what === 'a reply had a voice and no words: not played').length, 1);
});

test('the line is handed over for its move as soon as all of it is written, once, and only a line being spoken', async (t) => {
  let written = 0;
  const { receive, events } = await open(t, { onWritten: () => (written += 1) }, {});
  // Nothing is being said: a stray end-of-writing is nobody's line.
  receive({ serverContent: { generationComplete: true } });
  assert.equal(written, 0);
  receive({ serverContent: { modelTurn: { parts: [{ inlineData: { data: VOICE.toString('base64') } }] }, outputTranscription: { text: 'Five.' } } });
  assert.equal(written, 0, 'more of the line may be coming');
  receive({ serverContent: { generationComplete: true } });
  assert.equal(written, 1);
  // Its voice goes on arriving, and the turn ends later: that is the end of the line, as before.
  receive({ serverContent: { modelTurn: { parts: [{ inlineData: { data: VOICE.toString('base64') } }] } } });
  receive({ serverContent: { turnComplete: true } });
  assert.equal(written, 1);
  assert.deepEqual(events.filter((event) => event.type.startsWith('cohost-')).map((event) => event.type), ['cohost-start', 'cohost-text', 'cohost-done']);
  // Both in one message is simply the end of the turn.
  receive({ serverContent: { modelTurn: { parts: [{ inlineData: { data: VOICE.toString('base64') } }] }, outputTranscription: { text: 'Six.' }, generationComplete: true, turnComplete: true } });
  assert.equal(written, 1);
});
