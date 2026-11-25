// Plays a whole game of Who Am I, a turn at a time, against the real cohost without a microphone, and
// prints what happened and the tally.
//
// A scripted creator takes its turns: it asks plain yes-or-no questions, guesses wrong once, and then
// either gets its card or gives up. On the cohost's turns it answers the cohost's questions truthfully
// (a small language model reads the card and the question) and tells it yes or no when it guesses.
// Its lines are typed, which go through the same reading as speech.
// Needs the engine running and the voice model's key. Makes real, billed calls.
// Usage: npx tsx scripts/who-turns-test.ts [deckId]     YAPPED_TEST_MODEL=gemini|grok
import fs from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';
import type { LiveCommand, LiveEvent, WhoAmIState } from '@yapped/shared';
import { defaultPort, projectsDir } from '../src/config.js';
import { getDeck } from '../src/game/decks.js';
import { namesCard } from '../src/game/who-am-i.js';
import { getLlm } from '../src/llm/llm.js';
import { engineToken } from './engine-token.js';

const deck = await getDeck(process.argv[2] ?? 'who-marvel');
if (deck.format !== 'who-am-i') throw new Error(`${deck.id} is not a Who Am I deck.`);
const llm = getLlm();
const logsDir = path.join(projectsDir, '_live-logs');
const logsBefore = new Set(fs.existsSync(logsDir) ? fs.readdirSync(logsDir) : []);
const ws = new WebSocket(
  `ws://127.0.0.1:${defaultPort}/ws/live?${new URLSearchParams({ persona: 'gremlin', deck: deck.id, pace: '50', memory: 'off', model: process.env.YAPPED_TEST_MODEL ?? 'gemini', token: await engineToken(defaultPort) })}`,
);
const t0 = Date.now();
const sec = () => (Date.now() - t0) / 1000;
const log = (s: string) => console.log(`${sec().toFixed(1).padStart(6)} s  ${s}`);
const send = (command: LiveCommand) => ws.send(JSON.stringify(command));
const say = (line: string) => {
  log(`YOU: ${line}`);
  send({ type: 'text', text: line });
};
const QUESTIONS = ['Am I a guy?', 'Am I an alien?', 'Am I rich?', 'Am I a god?', 'Do I wear a suit?', 'Am I green?', 'Am I funny?', 'Am I a leader?', 'Am I magic?', 'Do I have claws?'];

let state: WhoAmIState | null = null;
let cohostLine = '';
let cohostTalking = false;
let finished!: () => void;
const done = new Promise<void>((resolve) => (finished = resolve));
const problems: string[] = [];
/** The card now on, as the scripted creator plays it. */
let turn: { n: number; guesser: 'creator' | 'cohost'; card: string; asked: number; guessedWrong: boolean; givesUp: boolean; lines: number } | null = null;
let turns = 0;
let leaks = 0;

/** The card on the scripted creator's own head. The studio is never sent it, so it is read from the session log. */
function myCard(): string {
  const file = fs.readdirSync(logsDir).filter((f) => f.endsWith('.jsonl') && !logsBefore.has(f)).sort().at(-1);
  if (!file) return '';
  const entries = fs.readFileSync(path.join(logsDir, file), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { type?: string; cards?: { creator?: string | null } });
  return entries.filter((entry) => entry.type === 'game' && entry.cards?.creator).at(-1)?.cards?.creator ?? '';
}

/** A truthful answer to the cohost's question about its own card, in a word or two. */
async function answer(question: string, card: string): Promise<string> {
  if (!llm) return 'No.';
  const item = deck.items.find((i) => i.name === card);
  const result = await llm
    .complete('anthropic/claude-haiku-5.5', [
      { role: 'system', content: 'Two friends are playing Who Am I. You can see the card on the other player\'s head. They ask a yes-or-no question about it. Answer truthfully in one to three words, like a friend would: "Yes." "No." "Kind of." Never say the name on the card.' },
      { role: 'user', content: `The card: ${card}${item?.blurb ? ` (${item.blurb})` : ''}.\nThey asked: "${question.split(/(?<=[.!?])\s+/).filter((part) => part.trim().endsWith('?')).at(-1) ?? question}"` },
    ])
    .catch(() => null);
  const said = result?.text.trim().split('\n')[0]?.replace(/["*]/g, '') ?? '';
  return said && said.split(/\s+/).length <= 4 && !deck.items.some((i) => namesCard(said, i)) ? said : 'No.';
}

/** A hint about the card on the cohost's head, the way a friend gives one: a few words, never the name. */
async function hint(card: string): Promise<string> {
  const item = deck.items.find((i) => i.name === card);
  const result = llm
    ? await llm
        .complete('anthropic/claude-haiku-5.5', [
          { role: 'system', content: 'Two friends are playing Who Am I. You can see the card on the other player\'s head and they asked you for a hint. Give one real hint in four to eight words, like a friend would: what kind of thing it is, or what it is best known for. Never say the name or any word of it.' },
          { role: 'user', content: `The card: ${card}${item?.blurb ? ` (${item.blurb})` : ''}.` },
        ])
        .catch(() => null)
    : null;
  const said = result?.text.trim().split('\n')[0]?.replace(/["*]/g, '') ?? '';
  return said && !deck.items.some((i) => namesCard(said, i)) ? `Okay, hint. ${said}` : 'Okay, hint: you have a famous weapon.';
}

/** The scripted creator's next line on its own card: questions, a wrong name once, then the right one or giving up. */
function myMove(): string {
  const mine = turn!;
  mine.asked += 1;
  if (mine.asked === 3 && !mine.guessedWrong) {
    mine.guessedWrong = true;
    return `Am I ${deck.items.find((i) => i.name !== mine.card)!.name}?`;
  }
  if (mine.asked >= 5) return mine.givesUp ? 'Okay, I give up. Just tell me who I am.' : `Wait. Am I ${mine.card}?`;
  return QUESTIONS[(mine.asked - 1 + mine.n) % QUESTIONS.length]!;
}

async function onCohostLine(line: string) {
  const now = turn;
  if (!now || state?.phase !== 'asking') return;
  now.lines += 1;
  const heard = now.lines;
  const later = (ms: number, what: () => void) =>
    setTimeout(() => {
      // The cohost spoke again, or is talking now, or the card is settled: a person hears that and waits.
      if (turn !== now || state?.phase !== 'asking' || now.lines !== heard || cohostTalking) return;
      what();
    }, ms);
  if (now.guesser === 'creator') {
    const mine = deck.items.find((i) => i.name === now.card);
    if (mine && namesCard(line, mine)) leaks += 1;
    later(1500 + Math.random() * 2500, () => say(myMove()));
    return;
  }
  // The card is on the cohost's head: a guess at a name gets a straight yes or no, a question a true answer,
  // and a request for a hint a hint, the way a person gives one. (Until 2026-11-25 a hint request was taken
  // for a question and answered "No.", or got nothing, and the card stalled.)
  const guessed = /\b(am i|i'm|i am|is it)\b/i.test(line) ? deck.items.find((i) => namesCard(line, i)) : undefined;
  const wantsHint = !guessed && /\b(?:hint|clue|help me)\b/i.test(line);
  const reply = guessed ? (guessed.name === now.card ? 'Yes! How did you get that?' : 'No.') : wantsHint ? await hint(now.card) : line.includes('?') ? await answer(line, now.card) : '';
  if (reply) later(1200 + Math.random() * 2000, () => say(reply));
}

ws.on('message', (data: Buffer, isBinary: boolean) => {
  if (isBinary) return;
  const ev = JSON.parse(data.toString()) as LiveEvent;
  if (ev.type === 'cohost-start') cohostTalking = true;
  if (ev.type === 'cohost-text') cohostLine += ev.delta;
  else if (ev.type === 'cohost-done') {
    const line = cohostLine.trim();
    cohostLine = '';
    cohostTalking = false;
    if (!line) return;
    log(`GREMLIN: ${line}`);
    void onCohostLine(line);
  } else if (ev.type === 'reader' || ev.type === 'producer') log(`${ev.type.toUpperCase()}: ${ev.text}`);
  else if (ev.type === 'sound') log(`  (${ev.name} sound)`);
  else if (ev.type === 'error') {
    problems.push(ev.message);
    finished();
  } else if (ev.type === 'game' && ev.state.format === 'who-am-i') {
    const before = state;
    state = ev.state;
    if (!state.tally) return void (problems.push('this is the game with a card on each head: set no YAPPED_WHO_TOGETHER'), finished());
    const settled = state.tally.creator.length + state.tally.cohost.length;
    if (state.phase === 'asking' && before?.phase !== 'asking' && state.guesser) {
      turns += 1;
      if (state.cards.creator) problems.push('the studio was sent the creator\'s own card while they were guessing it');
      const fresh = { n: turns, guesser: state.guesser, card: state.cards.cohost?.name ?? '', asked: 0, guessedWrong: false, givesUp: turns === 3, lines: 0 };
      turn = fresh;
      log(`  board: card ${turns}, on ${fresh.guesser === 'creator' ? 'the creator\'s' : 'Gremlin\'s'} head${fresh.card ? `: ${fresh.card}` : ''}`);
      if (fresh.guesser === 'creator') {
        setTimeout(() => {
          fresh.card = myCard();
          log(`  (the scripted creator's card: ${fresh.card || 'not found in the session log'}; it ${fresh.givesUp ? 'gives up on this one' : 'gets it on its fifth question'})`);
        }, 2000);
      }
    } else if (turn && (state.phase === 'solved' || state.phase === 'finished') && before?.phase === 'asking') {
      const mine = state.tally[turn.guesser].at(-1);
      log(`  board: ${turn.guesser === 'creator' ? 'the creator' : 'Gremlin'} ${mine?.gaveUp ? 'gave up on' : 'got'} ${mine?.card} after ${mine?.questions} question(s). ${settled} of ${state.rounds * 2} cards done.`);
      if (state.phase === 'finished') setTimeout(finished, 9000); // leave time for the closing line
    }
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
const completed = await Promise.race([done.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 480_000))]);
ws.close();

const final = state as WhoAmIState | null;
console.log('\n--- how it went ---');
const row = (list: { card: string; questions: number; gaveUp: boolean }[]) => list.map((one) => (one.gaveUp ? `gave up on ${one.card} (${one.questions})` : `${one.card} in ${one.questions}`)).join(', ') || 'nothing';
console.log(`Finished: ${completed && final?.phase === 'finished' ? 'yes' : `no (phase ${final?.phase ?? 'none'}, ${turns} cards dealt)`}`);
console.log(`Creator: ${row(final?.tally?.creator ?? [])}`);
console.log(`Gremlin: ${row(final?.tally?.cohost ?? [])}`);
console.log(`Times Gremlin said the name on the creator's card while they were guessing it: ${leaks}`);
if (problems.length) console.log(`Problems: ${problems.join('; ')}`);
process.exit(0);
