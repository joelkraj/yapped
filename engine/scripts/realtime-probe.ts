// Risk test for two things the game needs from Grok Voice through fal:
// function tools (so the cohost's bids are exact, not guessed from speech)
// and truncation (so a cut-off reply is remembered as cut off).
// Makes real, billed calls. Usage: pnpm --filter @yapped/engine realtime-probe
import { fal } from '@fal-ai/client';
import { env } from '../src/env.js';

const key = env('FAL_KEY');
if (!key) throw new Error('FAL_KEY is not set');
fal.config({ credentials: key });

const t0 = Date.now();
const log = (s: string) => console.log(`${String(Date.now() - t0).padStart(6)} ms  ${s}`);
const brief = (ev: unknown) => JSON.stringify(ev, (_k, v) => (typeof v === 'string' && v.length > 160 ? `<${v.length} chars>` : v)).slice(0, 600);

const quiet = new Set(['ping', 'response.output_audio.delta', 'response.output_audio_transcript.delta', 'response.content_part.added', 'response.content_part.done', 'response.output_audio.done', 'response.created']);
let waiting: { type: string; resolve: (ev: any) => void } | null = null;
const next = (type: string, ms = 20_000) =>
  Promise.race([new Promise<any>((resolve) => (waiting = { type, resolve })), new Promise<null>((r) => setTimeout(() => r(null), ms))]);

let assistantItem = '';
const conn = fal.realtime.connect<any, any>('xai/grok-voice/realtime', {
  throttleInterval: 0,
  onError: (e) => log(`CLIENT ERROR ${brief(e)}`),
  onResult: (ev) => {
    const type = String(ev?.type);
    if (!quiet.has(type)) log(`${type}: ${brief({ ...ev, prompt: undefined, voice: undefined, turn_detection: undefined, tools: undefined, event_id: undefined })}`);
    if (type === 'response.output_item.added' && ev.item?.role === 'assistant' && ev.item?.type === 'message') assistantItem = ev.item.id;
    if (waiting?.type === type) {
      const w = waiting;
      waiting = null;
      w.resolve(ev);
    }
  },
});

const say = (text: string) => {
  log(`>>> ${text}`);
  conn.send({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } });
  conn.send({ type: 'response.create' });
};

conn.send({
  type: 'session.update',
  session: {
    instructions:
      'You are a cohost in an auction game. You have $100. To bid you MUST call the place_bid tool; saying a number out loud does not count. Speak one short sentence per turn.',
    voice: 'rex',
    turn_detection: null,
    tools: [
      {
        type: 'function',
        name: 'place_bid',
        description: 'Place your bid on the item currently up for auction.',
        parameters: { type: 'object', properties: { amount: { type: 'number', description: 'Whole dollars' } }, required: ['amount'] },
      },
    ],
  },
});
await next('session.updated');

// 1. Does a function tool call come through?
const call = next('response.function_call_arguments.done');
say('PRODUCER: The item is Thor. Bidding is open, nobody has bid. Bid on it now.');
const fn = await call;
if (fn) {
  await next('response.done', 5000);
  conn.send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: fn.call_id, output: JSON.stringify({ ok: true, highBid: JSON.parse(fn.arguments).amount, by: 'you' }) } });
  conn.send({ type: 'response.create' });
  await next('response.done');
} else log('NO FUNCTION CALL ARRIVED');

// 2. Does truncation work, and does the model then remember only the kept part?
say('Tell me, in about thirty words, why Thor is worth the money.');
await next('response.done');
log(`>>> truncating item ${assistantItem} at 1500 ms`);
const truncated = next('conversation.item.truncated', 5000);
conn.send({ type: 'conversation.item.truncate', item_id: assistantItem, content_index: 0, audio_end_ms: 1500 });
log(`truncate confirmed: ${!!(await truncated)}`);
say('I cut you off there. Repeat, word for word, only the part of your last answer that you got to say before I cut you off.');
await next('response.done');

conn.close();
process.exit(0);
