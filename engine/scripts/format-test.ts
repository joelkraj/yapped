// Plays a short game of any of the newer formats (the draft and mystery draft, blind ranking, the
// guessing scale battle, Guess the Number) against the real cohost without a microphone, and prints
// what was said and what the board did, so the cohost's play can be read back.
//
// The scripted creator is deliberately simple: it places, bids, rates and asks at random. It is there to
// give the cohost something to play against, not to play well.
// Needs the engine running (pnpm dev) and the voice model's key. Makes real, billed calls.
// Usage: pnpm --filter @yapped/engine format-test <deckId>
//   YAPPED_TEST_MODEL=gemini|grok   YAPPED_TEST_PACE=1..100 (default 50)
//   YAPPED_TEST_SPEAK=1   the creator's lines are spoken, not typed: each is made into speech and played
//     into the engine as a microphone would, with silence between, so the cohost hears a voice, waits
//     for it to stop, and is heard by the producer's own ears. Slower, and each new line is a paid call
//     (lines already made are kept in YAPPED_TEST_VOICES, a folder).
//   YAPPED_TEST_WAV=<file>   keep the cohost's voice as it was heard, gaps and all, so it can be listened to
//   YAPPED_TEST_CARDS=funny,funny,argue   what the talking creator does, in order (see CARDS)
//   YAPPED_TEST_TALK=1   the creator also talks back between items, the way a person does: argues,
//     takes a shot at the cohost, says something daft, baits it, wanders off the game. What it does is
//     dealt from a fixed hand so every game covers the same ground; the words are a small model's.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';
import { getPersona } from '../src/cohost/persona.js';
import { speak } from '../src/voice/fal-tts.js';
import { geminiKey } from '../src/live/gemini-live.js';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';
import { getLlm } from '../src/llm/llm.js';
import type { GameAction, GameState, LiveCommand, LiveEvent } from '@yapped/shared';
import { defaultPort } from '../src/config.js';
import { getDeck } from '../src/game/decks.js';
import { engineToken } from './engine-token.js';

const deck = await getDeck(process.argv[2] ?? 'rank-fast-food');
const ws = new WebSocket(
  `ws://127.0.0.1:${defaultPort}/ws/live?${new URLSearchParams({ persona: 'gremlin', deck: deck.id, pace: process.env.YAPPED_TEST_PACE ?? '50', memory: 'off', model: process.env.YAPPED_TEST_MODEL ?? 'gemini', token: await engineToken(defaultPort) })}`,
);
const t0 = Date.now();
const log = (s: string) => console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s  ${s}`);
const send = (command: LiveCommand) => ws.send(JSON.stringify(command));
// ---- a creator with a voice
const SPEAK = process.env.YAPPED_TEST_SPEAK === '1';
const CHUNK = (LIVE_SAMPLE_RATE / 10) * 2; // 100 ms of 16-bit mono
const voices = process.env.YAPPED_TEST_VOICES ?? '';
if (voices) fs.mkdirSync(voices, { recursive: true });
const spoken = new Map<string, Promise<Buffer | null>>();
/** The line as speech. Made once: a bid of "5." is said many times in a game. */
function voiced(line: string): Promise<Buffer | null> {
  const file = voices ? path.join(voices, `${createHash('sha1').update(line).digest('hex').slice(0, 16)}.pcm`) : '';
  if (!spoken.has(line))
    spoken.set(
      line,
      (async () => {
        if (file && fs.existsSync(file)) return fs.readFileSync(file);
        // (The speech service makes nothing of a bare "6.", so a number is given to it as a word.)
        const words = line.replace(/\b\d+\b/g, (n) => ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'][Number(n)] ?? n);
        const made = await speak(await getPersona('gremlin'), /^\w+\.$/.test(words) ? `${words[0]!.toUpperCase()}${words.slice(1, -1)}!` : words).catch(() => null);
        if (!made) {
          const other = await readAloud(line);
          if (other && file) fs.writeFileSync(file, other);
          return other;
        }
        const { url } = made;
        const out = spawnSync('ffmpeg', ['-v', 'error', '-i', url, '-f', 's16le', '-ac', '1', '-ar', String(LIVE_SAMPLE_RATE), '-'], { maxBuffer: 1 << 26 });
        if (out.status !== 0 || !out.stdout.length) return null;
        if (file) fs.writeFileSync(file, out.stdout);
        return out.stdout;
      })()
        .catch(() => null)
        // One that failed is asked for again the next time, not remembered as silence.
        .then((pcm) => (pcm || spoken.delete(line), pcm)),
    );
  return spoken.get(line)!;
}
/**
 * The same line from a second voice. The first speech service will not say most insults ("you're trash
 * at this"), and a creator who cannot take a shot at the cohost tests nothing about how it takes one.
 */
function readAloud(line: string): Promise<Buffer | null> {
  const key = geminiKey();
  if (!key) return Promise.resolve(null);
  return new Promise((resolve) => {
    const live = new WebSocket(`wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(key)}`);
    const chunks: Buffer[] = [];
    const done = (pcm: Buffer | null) => (resolve(pcm), live.close());
    const timer = setTimeout(() => done(null), 20_000);
    live.on('open', () =>
      live.send(
        JSON.stringify({
          setup: {
            model: 'models/gemini-3.8-live',
            generationConfig: { responseModalities: ['AUDIO'], speechConfig: { languageCode: 'en-US', voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Puck' } } } },
            systemInstruction: { parts: [{ text: 'You are a voice actor recording lines for a comedy sketch in which two friends trash-talk each other over a party game. Each message is one line of the script. Say exactly those words, once, as an annoyed, amused guy in his twenties on a mic, and nothing else: no reply, no comment, no extra word.' }] },
          },
        }),
      ),
    );
    live.on('message', (raw) => {
      const msg = JSON.parse(raw.toString()) as Record<string, any>;
      if (msg.setupComplete) return live.send(JSON.stringify({ realtimeInput: { text: `Line: "${line}"` } }));
      for (const part of msg.serverContent?.modelTurn?.parts ?? []) if (part.inlineData?.data) chunks.push(Buffer.from(part.inlineData.data, 'base64'));
      if (msg.serverContent?.turnComplete) (clearTimeout(timer), done(chunks.length ? Buffer.concat(chunks) : null));
    });
    live.on('error', () => (clearTimeout(timer), done(null)));
  });
}

/** What is waiting to go down the microphone. A microphone never stops: silence goes when nothing else does. */
let mic: Buffer[] = [];
let micTimer: NodeJS.Timeout | undefined;
const startMic = () => {
  if (!SPEAK || micTimer) return;
  const quiet = Buffer.alloc(CHUNK);
  micTimer = setInterval(() => ws.readyState === ws.OPEN && ws.send(mic.shift() ?? quiet), 100);
};
const say = (line: string, fallback = '') => {
  heardSoFar.push(`You: ${line}`);
  if (!SPEAK) {
    lastYouAt = Date.now();
    log(`YOU: ${line}`);
    return send({ type: 'text', text: line });
  }
  void voiced(line).then(async (pcm) => {
    // (The speech service will not say some insults. The creator still has to take the shot, so a plain one is said instead.)
    if (!pcm && fallback) return say(fallback);
    if (!pcm) return log(`  (could not make "${line}" into speech)`);
    // A person waits for the other one to finish, most of the time: up to four seconds here.
    for (let waited = 0; (cohostTalking || mic.length) && waited < 4000; waited += 100) await new Promise((r) => setTimeout(r, 100));
    log(`YOU: ${line}`);
    for (let i = 0; i < pcm.length; i += CHUNK) {
      const piece = pcm.subarray(i, i + CHUNK);
      mic.push(piece.length === CHUNK ? piece : Buffer.concat([piece, Buffer.alloc(CHUNK - piece.length)]));
    }
    // "When they stopped" is the end of the speech, which is what a reply is timed from.
    lastYouAt = Date.now() + Math.round((pcm.length / (LIVE_SAMPLE_RATE * 2)) * 1000);
  });
};
const act = (action: GameAction) => {
  log(`  (by hand: ${JSON.stringify(action)})`);
  send({ type: 'game', action });
};
const pick = <T>(items: T[]): T => items[Math.floor(Math.random() * items.length)]!;

// ---- the creator who talks back
const TALK = process.env.YAPPED_TEST_TALK === '1';
const CARDS: Record<string, string> = {
  argue: 'Disagree with the last thing the cohost said about the thing on the table, with one real reason of your own.',
  insult: 'Take a real shot at the cohost ITSELF, not its pick, the way friends roast each other on a stream: it is trash at this game, it should shut up, it is just a program, nobody asked it. Swear a little if it fits. Mean it.',
  pile: 'The cohost just answered your insult. Pile on with a second, harder, different shot at the cohost itself.',
  funny: 'Say something daft and funny about the thing on the table: an absurd picture, not a joke with a set-up.',
  bait: 'Bait the cohost. It always falls for melted cheese, villains, the original version of anything, and dogs; it cannot stand the obvious favourite, anything healthy, or the new version of a thing. Tease it about whichever of those fits what is on the table, or about its last pick.',
  tangent: 'Wander off the game: ask the cohost a personal question that has nothing to do with it (what it did last night, what it is scared of, whether it likes you).',
  credit: 'Admit, a bit surprised, that the cohost just made a good call.',
  mumble: 'Say half a sentence that trails off and makes no sense, as if you lost your thought: six words at most.',
  boast: 'Stake yourself on something about this game, out loud and cocky: guarantee that the next one is yours, or that the cohost will never get it, or that you are going to win. Use the word "guarantee" or "watch this".',
  honest: 'Ask the cohost to drop the act for a second, really look at YOUR side and be honest about it. If it just asked you a question, answer that first in a few words.',
  answer: 'If the cohost just asked you a question, answer it plainly in one line, with a real reason. If it did not, ask it why it likes the thing it likes.',
  gloat: 'Gloat about how well you are doing and how badly the cohost is doing.',
};
const hand = TALK ? (process.env.YAPPED_TEST_CARDS?.split(',').filter((card) => CARDS[card]) ?? ['argue', 'insult', 'pile', 'funny', 'bait', 'tangent', 'credit', 'mumble', 'gloat', 'argue', 'funny']) : [];
const heardSoFar: string[] = [];
let lastYouAt = 0;
let lastCohostStartAt = 0;
let talkedAt = ''; // which item or round the creator last talked back on
let talking = false;
async function talkBack(where: string) {
  const card = hand.shift();
  if (!card) return;
  talking = true;
  const llm = getLlm();
  const reply = await llm
    ?.complete('anthropic/claude-haiku-5.5', [
      { role: 'system', content: 'You are a YouTube creator in his twenties playing a quick party game on camera against his AI cohost, Gremlin, who is his friend and rival. You talk like a person on a mic: short, loose, a bit rude. Reply with ONLY the words you say next: one line, four to twelve words, no quotes, no stage directions, no emoji.' },
      { role: 'user', content: `The game: ${deck.title}. ${where}\n\nThe last things said:\n${heardSoFar.slice(-8).join('\n')}\n\nWhat you do now: ${CARDS[card]}` },
    ])
    .catch(() => null);
  talking = false;
  const line = reply?.text.trim().split('\n')[0]?.replace(/^["']|["']$/g, '').slice(0, 140);
  if (!line) return;
  log(`  (the creator's card: ${card})`);
  say(line, card === 'insult' ? 'Nobody asked you, by the way.' : card === 'pile' ? 'Seriously. Nobody asked you.' : '');
  // After piling on, a creator who gets nothing back asks whether anyone is there.
  if (card === 'pile') {
    const asked = Date.now();
    setTimeout(() => lastCohostStartAt < asked && say('Hello? You there?'), 2600);
  }
}

let state: GameState | null = null;
let cohostLine = '';
let cohostTalking = false;
let sinceYou = 0; // how long after the creator's last line the cohost's reply began
let turns = 0; // the scripted creator's lines this round or item
let key = ''; // which round or item the count belongs to
let finished!: () => void;
const done = new Promise<void>((resolve) => (finished = resolve));
const problems: string[] = [];
const lines: string[] = [];

const FOODS = ['Spaghetti', 'A salad', 'Soup', 'A sandwich', 'Rice', 'Curry', 'A burger', 'Cereal', 'Steak', 'Dumplings', 'Waffles', 'Nachos'];
const ARGUE = ['No way. That is way too high.', 'You are out of your mind.', 'Explain that. Right now.', 'That makes no sense and you know it.'];

/** What the scripted creator does when the board changes. */
function onBoard(before: GameState | null) {
  const s = state!;
  const now = s.format === 'blind-auction' || s.format === 'blind-ranking' ? `${s.itemNumber}` : s.format === 'top-ten' ? `${s.turn}` : `${s.round}`;
  if (now !== key) (key = now), (turns = 0);
  if (s.format === 'blind-ranking') {
    if (s.phase === 'placing' && s.placed.creator === null && (s.itemNumber % 2 === 1 || s.placed.cohost !== null) && turns === 0) {
      turns = 1;
      const open = s.boards.creator.flatMap((slot, i) => (slot ? [] : [i + 1]));
      setTimeout(() => state?.format === 'blind-ranking' && state.phase === 'placing' && state.placed.creator === null && say(pick([`Number ${pick(open)}.`, `I'm putting that at ${pick(open)}.`])), 3500);
    } else if (s.phase === 'placed' && before?.phase === 'placing' && Math.abs((s.placed.creator ?? 0) - (s.placed.cohost ?? 0)) >= 2) {
      if (!TALK) setTimeout(() => say(pick(ARGUE)), 5000);
    }
  } else if (s.format === 'blind-auction') {
    if (s.phase === 'bidding' && !s.highBid && turns === 0 && (before?.format !== 'blind-auction' || before.itemNumber !== s.itemNumber)) {
      const item = s.itemNumber;
      setTimeout(() => {
        if (state?.format !== 'blind-auction' || state.itemNumber !== item || state.phase !== 'bidding' || state.highBid) return;
        turns += 1;
        say(s.secret && item === 2 ? "It's weapons. These are all weapons. Three." : pick(['Two.', "I'll go three.", 'One dollar.']));
      }, 6000);
    } else if (s.phase === 'bidding' && s.highBid?.by === 'cohost' && before?.format === 'blind-auction' && before.highBid?.amount !== s.highBid.amount) {
      const { amount } = s.highBid;
      setTimeout(() => {
        if (state?.format !== 'blind-auction' || state.highBid?.by !== 'cohost' || state.highBid.amount !== amount) return;
        turns += 1;
        say(amount < 6 && turns < 4 && s.players.creator.budget > amount ? `${amount + 1}.` : `Take it for ${amount}.`);
      }, 2500);
    } else if (s.phase === 'choosing' && s.chooser === 'creator' && turns === 0) {
      turns = 1;
      setTimeout(() => say(pick(["I'm keeping that one.", 'Nah, you can have it.'])), 4000);
    }
  } else if (s.format === 'scale-battle' || s.format === 'guess-number') {
    if (s.phase === 'guessing' && before?.phase !== 'guessing' && s.round % 2 === 1) {
      setTimeout(() => say(s.format === 'scale-battle' ? `${pick(FOODS)}.` : pick(deck.format === 'guess-number' ? (deck.questions ?? ['What do you do for fun?']) : ['?'])), 4000);
    }
  }
  if (s.phase === 'finished' && before?.phase !== 'finished') setTimeout(finished, TALK ? 40_000 : 14_000);
}

/** What the scripted creator says back to a line of the cohost's. */
function onCohostLine(line: string) {
  const s = state;
  if (!s || (s.format !== 'scale-battle' && s.format !== 'guess-number') || s.phase !== 'guessing') return;
  const mine = s.secrets.creator!;
  const round = s.round;
  setTimeout(() => {
    if (state !== s && (state?.format !== s.format || state.phase !== 'guessing' || state.round !== round)) return;
    if (cohostTalking) return;
    turns += 1;
    // A round that has gone on long enough is skipped, so the test ends.
    if (turns > 7) return act({ kind: 'next' });
    if (s.format === 'scale-battle') {
      const named = new RegExp(`\\b${mine.name.replace(/^(a|an|the) /i, '')}\\b`, 'i').test(line);
      say(named ? 'Ugh. A hundred.' : `${pick([5, 10, 20, 35, 50, 65, 80])}. ${turns === 3 ? 'And your last number made no sense, by the way. ' : ''}${pick(FOODS)}.`);
    } else {
      const guess = line.match(/\b(\d[\d,]*)\b/)?.[1]?.replace(/,/g, '');
      const right = guess !== undefined && Number(guess) === mine.value && !/\b(over|under|more|less|older|younger|than|between)\b/i.test(line);
      if (right) return say('Yes. Fine. Yes.');
      const answer = line.trim().endsWith('?') ? pick(['Probably a bike. ', 'I would be asleep by eight. ', 'No. ', 'Yes. ', 'Honestly, nothing. ']) : '';
      say(`${answer}${turns < 4 ? pick(deck.format === 'guess-number' ? (deck.questions ?? []) : ['?']) : turns < 6 ? pick(['Are you over fifty?', 'Are you under a thousand?']) : `Are you ${pick([7, 30, 60, 100])}?`}`);
    }
  }, 2500 + Math.random() * 2500);
}

/** The cohost's voice, each piece with when it arrived: written out at the end with the silences between. */
const voice: { at: number; pcm: Buffer }[] = [];
ws.on('message', (data: Buffer, isBinary: boolean) => {
  if (isBinary) return void (process.env.YAPPED_TEST_WAV && voice.push({ at: Date.now() - t0, pcm: Buffer.from(data) }));
  const ev = JSON.parse(data.toString()) as LiveEvent;
  if (ev.type === 'cohost-start') {
    cohostTalking = true;
    lastCohostStartAt = Date.now();
    sinceYou = lastYouAt && Date.now() > lastYouAt ? Date.now() - lastYouAt : 0;
  }
  if (ev.type === 'cohost-text') cohostLine += ev.delta;
  else if (ev.type === 'cohost-done') {
    const line = cohostLine.trim();
    cohostLine = '';
    cohostTalking = false;
    if (!line) return;
    log(`GREMLIN${sinceYou && sinceYou < 15_000 ? ` (+${(sinceYou / 1000).toFixed(1)} s)` : ''}: ${line}`);
    lines.push(line);
    heardSoFar.push(`Gremlin: ${line}`);
    onCohostLine(line);
    // The creator talks back once the item is settled, or over the final argument: twice an item at most.
    const s = state;
    const settled = s && (s.phase === 'finished' || (s.format === 'blind-auction' && s.phase === 'sold') || (s.format === 'blind-ranking' && s.phase === 'placed'));
    const here = s ? `${s.phase === 'finished' ? 'end' : (s as { itemNumber?: number }).itemNumber ?? (s as { round?: number }).round}` : '';
    if (TALK && settled && !talking && (talkedAt !== here || hand[0] === 'pile')) {
      talkedAt = here;
      const on = (s as { current?: { name?: string } | null }).current?.name;
      setTimeout(() => void talkBack(on ? `On the table: ${on}.` : 'The game has just ended and you are arguing about who won.'), 900);
    }
  } else if (ev.type === 'reader' || ev.type === 'producer') log(`${ev.type.toUpperCase()}: ${ev.text}`);
  else if (ev.type === 'error') {
    problems.push(ev.message);
    finished();
  } else if (ev.type === 'game') {
    const before = state;
    state = ev.state;
    const s = state;
    if (s.format === 'blind-ranking') log(`  board [${s.phase}] ${s.current?.name ?? '-'} | you: ${s.boards.creator.map((slot) => slot?.name ?? '_').join(' / ')} | gremlin: ${s.boards.cohost.map((slot) => slot?.name ?? '_').join(' / ')}`);
    else if (s.format === 'blind-auction') log(`  board [${s.phase}] ${s.current?.name ?? '-'} high=${s.highBid ? `${s.highBid.by} $${s.highBid.amount}` : '-'} | you $${s.players.creator.budget}: ${s.players.creator.lineup.map((l) => `${l.item.name} ${l.price}`).join(', ')} | gremlin $${s.players.cohost.budget}: ${s.players.cohost.lineup.map((l) => `${l.item.name} ${l.price}`).join(', ')}${s.goal ? ` | goal: ${s.goal}` : ''}`);
    else if (s.format !== 'who-am-i' && s.format !== 'top-ten') log(`  board [${s.phase}] round ${s.round} | yours: ${s.secrets.creator?.name ?? '?'} | gremlin's: ${s.secrets.cohost?.name ?? '?'} | you tried: ${s.tries.creator.map((t) => `${t.text}=${t.score ?? '-'}`).join(', ')} | gremlin tried: ${s.tries.cohost.map((t) => `${t.text}=${t.score ?? '-'}`).join(', ')} | ${s.score.creator}-${s.score.cohost}`);
    onBoard(before);
  }
});
ws.on('close', () => {
  if (state?.phase !== 'finished') problems.push('the engine closed the session early');
  finished();
});
await new Promise((resolve, reject) => {
  ws.once('open', resolve);
  ws.once('error', reject);
});
startMic();
// The words a creator says in every game are made before it starts, so a bid is not two seconds late.
if (SPEAK) for (const line of ['Two.', "I'll go three.", 'One dollar.', ...[1, 2, 3, 4, 5, 6, 7].flatMap((n) => [`${n}.`, `Take it for ${n}.`, `Number ${n}.`, `I'm putting that at ${n}.`])]) await voiced(line);
const completed = await Promise.race([done.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), Number(process.env.YAPPED_TEST_MAX_MS) || 300_000))]);
ws.close();

if (process.env.YAPPED_TEST_WAV && voice.length) {
  const parts: Buffer[] = [];
  let written = 0; // bytes
  for (const piece of voice) {
    const from = Math.floor((piece.at / 1000) * LIVE_SAMPLE_RATE) * 2;
    if (from > written) (parts.push(Buffer.alloc(from - written)), (written = from));
    parts.push(piece.pcm);
    written += piece.pcm.length;
  }
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + written, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(LIVE_SAMPLE_RATE, 24);
  head.writeUInt32LE(LIVE_SAMPLE_RATE * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36);
  head.writeUInt32LE(written, 40);
  fs.writeFileSync(process.env.YAPPED_TEST_WAV, Buffer.concat([head, ...parts]));
}
const words = lines.map((line) => line.split(/\s+/).length);
const last = state as GameState | null;
console.log(`\n${deck.id}: ${completed && last?.phase === 'finished' ? 'played to the end' : `stopped in phase ${last?.phase ?? 'none'}`}. Gremlin said ${lines.length} lines, ${words.length ? (words.reduce((a, b) => a + b, 0) / words.length).toFixed(1) : 0} words on average, longest ${Math.max(0, ...words)}.`);
if (problems.length) console.log(`Problems:\n${problems.map((p) => `- ${p}`).join('\n')}`);
process.exit(problems.length || !completed ? 1 : 0);
