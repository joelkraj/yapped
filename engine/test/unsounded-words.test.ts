import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test, type TestContext } from 'node:test';
import WebSocket from 'ws';
import { fal } from '@fal-ai/client';
import type { LiveEvent } from '@yapped/shared';
import { getPersona } from '../src/cohost/persona.js';
import { openGeminiCohost } from '../src/live/gemini-live.js';
import { openLiveCohost } from '../src/live/grok-voice.js';

/**
 * Words a voice writes down before any sound of its reply are handed over with that reply's start,
 * and dropped if the turn ends with no sound. Handed over at once, they waited in the live socket
 * for the next reply that did start, and opened that reply's record with words nobody heard
 * (review of cd40ab9: a Gemini turn whose sound never reached its 60 ms lead, one talked over before
 * its first sound, a Grok response cancelled before its audio).
 */

const VOICE = Buffer.alloc(4800, 20); // 100 ms of sound

/** The words each reply was handed, in the order the events came: text with no reply open is "orphan". */
function wordsByReply(events: LiveEvent[]) {
  const replies: { reply: number | 'orphan'; text: string }[] = [];
  let open: number | null = null;
  for (const event of events) {
    if (event.type === 'cohost-start') {
      open = event.reply;
      replies.push({ reply: open, text: '' });
    } else if (event.type === 'cohost-done') open = null;
    else if (event.type === 'cohost-text') {
      if (open === null) replies.push({ reply: 'orphan', text: event.delta });
      else replies.at(-1)!.text += event.delta;
    }
  }
  return replies;
}

async function openGemini(t: TestContext) {
  const savedKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'offline-test';
  const events: LiveEvent[] = [];
  const traces: string[] = [];
  const wire = Object.assign(new EventEmitter(), { readyState: WebSocket.OPEN, send() {}, close() {} });
  const cohost = openGeminiCohost(
    await getPersona('gremlin'),
    '',
    { onEvent: (event) => events.push(event), onAudio() {}, onTrace: (what) => traces.push(what) },
    {},
    () => wire as unknown as WebSocket,
  );
  t.after(() => {
    cohost.close();
    if (savedKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = savedKey;
  });
  const receive = (message: object) => wire.emit('message', JSON.stringify(message));
  receive({ setupComplete: {} });
  const sound = (pcm = VOICE) => receive({ serverContent: { modelTurn: { parts: [{ inlineData: { data: pcm.toString('base64') } }] } } });
  const words = (text: string) => receive({ serverContent: { outputTranscription: { text } } });
  const turnEnds = () => receive({ serverContent: { turnComplete: true } });
  return { receive, sound, words, turnEnds, events, traces };
}

test('Gemini: words written before the first sound are handed over just after the reply starts', async (t) => {
  const { sound, words, turnEnds, events } = await openGemini(t);
  words('Real words of reply one.');
  assert.equal(events.filter((event) => event.type === 'cohost-text').length, 0, 'nothing handed over before a sound');
  sound();
  turnEnds();
  assert.deepEqual(wordsByReply(events), [{ reply: 1, text: 'Real words of reply one.' }]);
});

test('Gemini: a turn that ends with words and no sound hands none of them over', async (t) => {
  const { sound, words, turnEnds, events, traces } = await openGemini(t);
  words('Reply one.');
  sound();
  turnEnds();
  // A turn whose sound never came (or never reached the 60 ms lead).
  words('Never heard line.');
  sound(Buffer.alloc(960, 20)); // 20 ms: not enough to start a reply
  turnEnds();
  words('Real words of reply two.');
  sound();
  turnEnds();
  assert.deepEqual(wordsByReply(events), [
    { reply: 1, text: 'Reply one.' },
    { reply: 2, text: 'Real words of reply two.' },
  ]);
  assert.ok(traces.some((what) => what.includes('never made a sound') && what.includes('Never heard line.')));
});

test('Gemini: words of a turn talked over before its first sound are not handed over', async (t) => {
  const { receive, sound, words, turnEnds, events } = await openGemini(t);
  words('Cut before it began.');
  receive({ serverContent: { interrupted: true } });
  words('Answer to them.');
  sound();
  turnEnds();
  assert.deepEqual(wordsByReply(events), [{ reply: 1, text: 'Answer to them.' }]);
});

async function openGrok(t: TestContext) {
  let onResult: ((ev: Record<string, any>) => void) | null = null;
  // No connection is made: the service is played from here. (fal.config would swap in a new client,
  // and with it a real connect, so it is held off too.)
  t.mock.method(fal, 'config', () => {});
  t.mock.method(fal.realtime, 'connect', ((_app: string, handlers: { onResult: (ev: Record<string, any>) => void }) => {
    onResult = handlers.onResult;
    return { send() {}, close() {} };
  }) as unknown as typeof fal.realtime.connect);
  const savedKey = process.env.FAL_KEY;
  if (!process.env.FAL_KEY) process.env.FAL_KEY = 'offline-test';
  const events: LiveEvent[] = [];
  const traces: string[] = [];
  const cohost = openLiveCohost(await getPersona('gremlin'), '', { onEvent: (event) => events.push(event), onAudio() {}, onTrace: (what) => traces.push(what) }, { instantPlayback: true });
  t.after(() => {
    cohost.close();
    if (savedKey === undefined) delete process.env.FAL_KEY;
    else process.env.FAL_KEY = savedKey;
  });
  const receive = (ev: Record<string, any>) => onResult!(ev);
  const audio = () => receive({ type: 'response.output_audio.delta', delta: VOICE.toString('base64') });
  const transcript = (delta: string) => receive({ type: 'response.output_audio_transcript.delta', delta });
  return { receive, audio, transcript, events, traces };
}

test('Grok: a response cancelled before its audio hands none of its words over, and the next reply keeps only its own', async (t) => {
  const { receive, audio, transcript, events, traces } = await openGrok(t);
  receive({ type: 'response.created' });
  transcript('Reply one.');
  audio();
  receive({ type: 'response.done' });
  receive({ type: 'response.created' });
  transcript('Never heard line.');
  receive({ type: 'response.done' }); // cancelled before any audio
  receive({ type: 'response.created' });
  transcript('Real words ');
  audio();
  transcript('of reply two.');
  receive({ type: 'response.done' });
  assert.deepEqual(wordsByReply(events), [
    { reply: 1, text: 'Reply one.' },
    { reply: 2, text: 'Real words of reply two.' },
  ]);
  assert.ok(traces.some((what) => what.includes('never made a sound') && what.includes('Never heard line.')));
});
