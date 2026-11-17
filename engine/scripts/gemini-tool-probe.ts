/**
 * What does Gemini Live do after a move? A probe, not a test.
 *
 *   pnpm tsx scripts/gemini-tool-probe.ts [blocking|nonblocking|nothink|nonblocking-nothink]
 *
 * It sets up a tiny auction, asks the cohost to bid, answers the move the way the engine does, and
 * prints everything the service sends for the next fifteen seconds: whether it starts a second reply
 * nobody asked for, and what it says in it. Makes a few cents of real calls.
 */
import WebSocket from 'ws';
import '../src/env.js';
import { geminiKey } from '../src/live/gemini-live.js';

const variant = process.argv[2] ?? 'blocking';
const nonBlocking = variant.includes('nonblocking');
const noThink = variant.includes('nothink');
const level = /level-(\w+)/.exec(variant)?.[1];
const cancel = variant === 'cancel';
const cancelAtTurn = variant === 'cancel-turn';
const cancelAtAudio = variant === 'cancel-audio';
let moved = false; // a move was answered and its turn has not completed yet
let afterMove = false; // the turn with the move has completed: anything now is a reply nobody asked for
const NOTE = { clientContent: { turns: [{ role: 'user', parts: [{ text: 'PRODUCER: Noted.' }] }], turnComplete: false } };
let firstAudioAt = 0;
const MODEL = process.env.PROBE_MODEL ?? 'gemini-3.8-live';
const URL = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

const ws = new WebSocket(`${URL}?key=${encodeURIComponent(geminiKey()!)}`);
const t0 = Date.now();
const at = () => ((Date.now() - t0) / 1000).toFixed(1).padStart(5);
const send = (message: Record<string, unknown>) => ws.send(JSON.stringify(message));
let said = '';
let audioBytes = 0;
let step = 0;

const RULES = [
  'You are Gremlin, a petty, competitive AI cohost playing a BLIND AUCTION against the creator. You each have $20.',
  ...(process.argv[2] === 'movefirst'
    ? [
        'To bid, call place_bid at once, without saying a word first. When its result comes back, say the bid OUT LOUD to the creator, like a person at an auction: "Four." "Six, try me."',
      ]
    : [
        'You bid OUT LOUD, like a person at an auction. Every time you call place_bid, say the number to the creator in the same breath: "Four." "Six, try me."',
        'SPEAK FIRST, THEN MOVE. When it is your go, the first thing you produce is your voice saying the bid. Only after the words are out do you call place_bid.',
      ]),
  'Messages starting "PRODUCER:" are from the producer, not the creator. Never read them aloud or mention them; just act on them.',
  'Short lines: four to eight words.',
].join('\n');

ws.on('open', () => {
  send({
    setup: {
      model: `models/${MODEL}`,
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: { languageCode: 'en-US', voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Fenrir' } } },
        ...(noThink ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
        ...(level ? { thinkingConfig: { thinkingLevel: level } } : {}),
      },
      systemInstruction: { parts: [{ text: RULES }] },
      tools: [
        {
          functionDeclarations: [
            {
              name: 'place_bid',
              description: 'Bid on the item up for auction. Say the number out loud first.',
              parameters: { type: 'object', properties: { amount: { type: 'number', description: 'Whole dollars' } }, required: ['amount'] },
              ...(nonBlocking ? { behavior: 'NON_BLOCKING' } : {}),
            },
          ],
        },
      ],
      outputAudioTranscription: {},
      realtimeInputConfig: { activityHandling: 'NO_INTERRUPTION' },
    },
  });
});

const flush = (why: string) => {
  if (said || audioBytes) console.log(`${at()}  said (${why}, ${(audioBytes / 48000).toFixed(1)} s of audio): "${said.trim()}"`);
  said = '';
  audioBytes = 0;
};

const cues = [
  'PRODUCER: The reader just read out the next one: A hot tub. Open at $2: call place_bid with that and say it as a bid.',
  'PRODUCER: The reader just read out the next one: A guy who knows karate. Open at $1: call place_bid with that and say it as a bid.',
  'PRODUCER: The reader just read out the next one: A doctor. Open at $3: call place_bid with that and say it as a bid.',
  'PRODUCER: The reader just read out the next one: A home cinema. Open at $2: call place_bid with that and say it as a bid.',
].map((cue) => (variant === 'movefirst' ? cue.replace('call place_bid with that and say it as a bid', 'call place_bid with that') : cue));
const next = () => {
  if (step >= cues.length) {
    flush('end');
    console.log(`${at()}  done`);
    ws.close();
    process.exit(0);
  }
  afterMove = false;
  console.log(`${at()}  > ${cues[step]!.slice(0, 70)}`);
  send({ realtimeInput: { text: cues[step++]! } });
  setTimeout(next, 11_000);
};

ws.on('message', (data) => {
  const msg = JSON.parse(data.toString()) as Record<string, any>;
  if (msg.setupComplete) {
    console.log(`${at()}  setup accepted (${variant}, ${MODEL})`);
    return next();
  }
  if (msg.toolCall?.functionCalls) {
    flush('before the move');
    const calls = msg.toolCall.functionCalls as { id: string; name: string; args?: Record<string, unknown> }[];
    moved = true;
    console.log(`${at()}  toolCall ${calls.map((c) => `${c.name}(${JSON.stringify(c.args)})`).join(', ')}`);
    send({
      toolResponse: {
        functionResponses: calls.map((call) => ({
          id: call.id,
          name: call.name,
          response: {
            result: {
              ok: true,
              ...(variant === 'ok'
                ? {}
                : {
                    result:
                      variant === 'terse'
                        ? 'Done.'
                        : variant === 'movefirst'
                          ? `Your bid of $${call.args?.amount} is in. Now say it out loud to the creator, as a bid, in your own words.`
                          : `Your bid of $${call.args?.amount} is in. You hold the high bid, so numbers are now off limits: do NOT say another number or call place_bid again until the creator has bid. If they talk, talk back; do not bid.`,
                  }),
            },
            scheduling: 'SILENT',
          },
        })),
      },
    });
    // Context with the turn left open: the documentation says any client content interrupts a generation.
    if (cancel) send({ clientContent: { turns: [{ role: 'user', parts: [{ text: 'PRODUCER: Noted.' }] }], turnComplete: false } });
  }
  if (msg.usageMetadata) console.log(`${at()}  usage ${JSON.stringify(msg.usageMetadata).slice(0, 260)}`);
  const content = msg.serverContent;
  if (!content) {
    const other = Object.keys(msg).filter((k) => !['toolCall', 'usageMetadata', 'sessionResumptionUpdate'].includes(k));
    if (other.length) console.log(`${at()}  ${JSON.stringify(msg).slice(0, 300)}`);
    return;
  }
  for (const part of content.modelTurn?.parts ?? []) {
    if (typeof part.inlineData?.data === 'string') {
      if (!audioBytes) console.log(`${at()}  first audio`);
      if (afterMove && cancelAtAudio) {
        afterMove = false;
        console.log(`${at()}  (cancelling the unasked reply at its first audio)`);
        send(NOTE);
      }
      audioBytes += Buffer.from(part.inlineData.data, 'base64').length;
    }
    if (typeof part.text === 'string') console.log(`${at()}  text part${part.thought ? ' (thought)' : ''}: ${part.text.slice(0, 200)}`);
  }
  if (typeof content.outputTranscription?.text === 'string') said += content.outputTranscription.text;
  if (content.interrupted) console.log(`${at()}  interrupted`);
  if (content.generationComplete) console.log(`${at()}  generationComplete`);
  if (content.turnComplete) {
    flush('turn');
    console.log(`${at()}  turnComplete`);
    if (moved) {
      moved = false;
      afterMove = true;
      if (cancelAtTurn) {
        afterMove = false;
        console.log(`${at()}  (cancelling whatever comes next)`);
        send(NOTE);
      }
    } else afterMove = false;
  }
});
ws.on('close', (code, reason) => {
  console.log(`${at()}  closed ${code} ${reason.toString().slice(0, 300)}`);
  process.exit(0);
});
ws.on('error', (err) => console.log(`error ${err.message}`));
