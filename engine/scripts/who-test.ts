// Plays a whole game of Who Am I against the real cohost without a microphone, and reports how the
// cohost played next to how the game is played on camera.
//
// A scripted creator asks plain yes-or-no questions, answers the cohost's questions truthfully (a small
// language model reads the cohost's card and the question), guesses wrong once a round, and in about
// half the rounds then gets it right. Its lines are typed, which go through the same reading as speech.
// Needs the engine running (pnpm dev) and the voice model's key. Makes real, billed calls.
// Usage: pnpm --filter @yapped/engine who-test [deckId]
//   YAPPED_TEST_MODEL=gemini|grok   YAPPED_TEST_PACE=1..100 (default 50)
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
if (deck.format !== 'who-am-i') throw new Error(`${deck.id} is not a Who Am I deck. For the auction, use game-test.`);
const llm = getLlm();
const logsDir = path.join(projectsDir, '_live-logs');
const logsBefore = new Set(fs.existsSync(logsDir) ? fs.readdirSync(logsDir) : []);
const ws = new WebSocket(
  `ws://127.0.0.1:${defaultPort}/ws/live?${new URLSearchParams({ persona: 'gremlin', deck: deck.id, pace: process.env.YAPPED_TEST_PACE ?? '50', memory: 'off', model: process.env.YAPPED_TEST_MODEL ?? 'gemini', token: await engineToken(defaultPort) })}`,
);
const t0 = Date.now();
const sec = () => (Date.now() - t0) / 1000;
const log = (s: string) => console.log(`${sec().toFixed(1).padStart(6)} s  ${s}`);
const send = (command: LiveCommand) => ws.send(JSON.stringify(command));
const say = (line: string) => {
  log(`YOU: ${line}`);
  send({ type: 'text', text: line });
};

// The scripted creator's own questions. They are not the deck's openers, which the cohost is handed.
const QUESTIONS = /game/i.test(deck.noun)
  ? ['Am I a new game?', 'Am I on PlayStation?', 'Am I a fighting game?', 'Do I have guns?', 'Am I a racing game?', 'Am I made in Japan?', 'Am I hard?', 'Am I a puzzle game?', 'Do people stream me?', 'Am I single-player?', 'Am I set in space?', 'Do I have a main character?']
  : ['Am I a woman?', 'Am I an alien?', 'Am I rich?', 'Am I a god?', 'Do I have a suit?', 'Am I green?', 'Am I funny?', 'Am I a leader?', 'Do I have a sidekick?', 'Am I dead?', 'Am I magic?', 'Do I have claws?'];
const ASKS = /\b(am i|do i|did i|have i|can i|could i|would i|was i|is my|are my|does my|do my)\b/i;

let state: WhoAmIState | null = null;
let cohostLine = '';
let cohostTalking = false;
let finished!: () => void;
const done = new Promise<void>((resolve) => (finished = resolve));
const problems: string[] = [];

interface Round {
  startedAt: number;
  endedAt?: number;
  winner?: string | null;
  mine: string; // the scripted creator's own card, read from the session log, as the edit would
  theirs: string;
  asked: number;
  guessedWrong: boolean;
  willGetIt: boolean;
  cohostLines: string[];
}
const rounds: Round[] = [];
/** The cohost's questions about its own card, with both cards, to see which card they were really about. */
const questions: { text: string; mine: string; theirs: string }[] = [];
const guesses: { at: number; right: boolean }[] = [];
/** Each time the scripted creator took a moment to think: how long, and whether the cohost spoke again first. */
const waits: { think: number; cutIn: boolean }[] = [];
let soundAt: number[] = [];
const allLines: string[] = [];
let leaks = 0;

/** The card on the scripted creator's own head. The studio is never sent it, so it is read from the session log. */
function myCard(): string {
  const file = fs.readdirSync(logsDir).filter((f) => f.endsWith('.jsonl') && !logsBefore.has(f)).sort().at(-1);
  if (!file) return '';
  const entries = fs.readFileSync(path.join(logsDir, file), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { type?: string; cards?: { creator?: string } });
  return entries.filter((entry) => entry.type === 'game' && entry.cards?.creator).at(-1)?.cards?.creator ?? '';
}

/** A truthful answer to the cohost's question about its own card, in a word or two. */
async function answer(question: string, card: string): Promise<string> {
  if (!llm) return 'No.';
  const item = deck.items.find((i) => i.name === card);
  const result = await llm
    .complete('anthropic/claude-haiku-5.5', [
      { role: 'system', content: 'Two friends are playing Who Am I. You can see the card on the other player\'s head. They ask a yes-or-no question about it. Answer truthfully in one to three words, like a friend would: "Yes." "No." "Kind of." "Nope." Never say the name on the card or any word in it. Reply with the answer only.' },
      // The cohost's line is its answer to the creator and then its own question; only the question is passed on.
      { role: 'user', content: `The card: ${card}${item?.blurb ? ` (${item.blurb})` : ''}.\nThey asked: "${question.split(/(?<=[.!?])\s+/).filter((part) => part.trim().endsWith('?')).at(-1) ?? question}"` },
    ])
    .catch(() => null);
  // Only a plain answer is passed on: anything longer, or anything with a card's name in it, would give the game away.
  const said = result?.text.trim().split('\n')[0]?.replace(/["*]/g, '') ?? '';
  return said && said.split(/\s+/).length <= 4 && !deck.items.some((i) => namesCard(said, i)) ? said : 'No.';
}

/** The scripted creator's next line: a question, a wrong guess once, then the right one if this is a round it gets. */
function nextMove(round: Round): string {
  round.asked += 1;
  if (round.asked === 4 && !round.guessedWrong) {
    round.guessedWrong = true;
    const wrong = deck.items.find((i) => i.name !== round.mine && i.name !== round.theirs)!.name;
    return `Am I ${wrong}?`;
  }
  // It gets its card after six questions in the rounds it is meant to win, and after eleven in any case, so every round ends.
  if (round.asked >= (round.willGetIt ? 6 : 11) && round.mine) return `Wait. Am I ${round.mine}?`;
  return QUESTIONS[(round.asked - 1) % QUESTIONS.length]!;
}

async function onCohostLine(line: string) {
  const round = rounds.at(-1);
  if (!round || state?.phase !== 'asking') return;
  round.cohostLines.push(line);
  const mine = deck.items.find((i) => i.name === round.mine);
  if (mine && namesCard(line, mine)) leaks += 1;
  const n = rounds.length;
  // A guess at a name gets a straight yes or no, the way a person gives it.
  const guessed = /\b(am i|i'm|i am|is it)\b/i.test(line) ? deck.items.find((i) => namesCard(line, i)) : undefined;
  if (guessed) guesses.push({ at: sec(), right: guessed.name === round.theirs });
  const asked = ASKS.test(line) || line.includes('?');
  if (asked && !guessed) questions.push({ text: line, mine: round.mine, theirs: round.theirs });
  const reply = guessed ? (guessed.name === round.theirs ? 'Yes! How did you get that?' : 'No. Not even close. ') : asked ? `${await answer(line, round.theirs)} ` : '';
  // A person takes a while to answer: they look at the card and think of a question. In the session
  // this was tuned on, the creator's reply came two to eight seconds after the cohost stopped.
  const heardLines = round.cohostLines.length;
  const think = Number(process.env.YAPPED_TEST_THINK_MS) || 1500 + Math.random() * 5500;
  setTimeout(() => {
    if (rounds.length !== n || state?.phase !== 'asking') return;
    waits.push({ think, cutIn: rounds.at(-1)!.cohostLines.length > heardLines });
    // The cohost spoke again before the creator could, or is talking now. A person hears that and waits for it.
    if (rounds.at(-1)!.cohostLines.length > heardLines || cohostTalking) return;
    say(guessed?.name === round.theirs ? reply : `${reply}${nextMove(round)}`);
  }, think);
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
    allLines.push(line);
    void onCohostLine(line);
  } else if (ev.type === 'reader' || ev.type === 'producer') log(`${ev.type.toUpperCase()}: ${ev.text}`);
  else if (ev.type === 'sound') (soundAt.push(sec()), log(`  (${ev.name} sound)`));
  else if (ev.type === 'error') {
    problems.push(ev.message);
    finished();
  } else if (ev.type === 'game' && ev.state.format === 'who-am-i') {
    const before = state;
    state = ev.state;
    const round = rounds.at(-1);
    if (state.phase === 'asking' && state.round !== before?.round) {
      // New cards. The studio shows the cohost's; the creator's own never arrives.
      if (state.cards.creator) problems.push('the studio was sent the creator\'s own card during the round');
      const fresh: Round = { startedAt: sec(), mine: '', theirs: state.cards.cohost?.name ?? '', asked: 0, guessedWrong: false, willGetIt: Math.random() < 0.5, cohostLines: [] };
      rounds.push(fresh);
      log(`  board: round ${state.round}. On Gremlin's head: ${fresh.theirs}`);
      setTimeout(() => {
        fresh.mine = myCard();
        log(`  (the scripted creator's own card: ${fresh.mine || 'not found in the session log'}; it ${fresh.willGetIt ? 'gets it after six questions' : 'is slow this round'})`);
        // The creator asks first on odd rounds.
        if (state?.round === rounds.length && state.phase === 'asking' && state.round % 2 === 1) say(nextMove(fresh));
      }, 2500);
    } else if (round && round.endedAt === undefined && (state.phase === 'solved' || state.phase === 'finished')) {
      round.endedAt = sec();
      round.winner = state.lastResult?.winner ?? null;
      log(`  board: ${round.winner ?? 'nobody'} got it. Creator was ${state.lastResult?.cards.creator?.name}, Gremlin was ${state.lastResult?.cards.cohost?.name}. Score ${state.score.creator}-${state.score.cohost}`);
      if (state.phase === 'finished') setTimeout(finished, 8000); // leave time for the closing line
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
const completed = await Promise.race([done.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 420_000))]);
ws.close();

const final = state as WhoAmIState | null;

/** Would the answer to each question be yes for this card? A small model reads them all at once. */
async function fits(card: (q: (typeof questions)[number]) => string): Promise<number> {
  if (!llm || questions.length === 0) return 0;
  const list = questions.map((q, i) => `${i + 1}. Card: ${card(q)}. Question: "${q.text.slice(0, 160)}"`).join('\n');
  const result = await llm
    .complete('anthropic/claude-haiku-5.5', [
      { role: 'system', content: 'Each line gives a card and a yes-or-no question someone asked about a hidden card ("Am I ...?", "Do I ...?"). For each line, would the truthful answer be YES if the hidden card were the card given? Ignore any part of the line that is an answer to someone else. Reply with one line per item: the number, then yes or no.' },
      { role: 'user', content: list },
    ])
    .catch(() => null);
  return (result?.text.match(/\byes\b/gi) ?? []).length;
}
const fitsCreators = await fits((q) => q.mine);
const fitsOwn = await fits((q) => q.theirs);
// How the cohost played, next to the game on camera (two Shorts of this game, read from their transcripts).
const words = (line: string) => line.split(/\s+/).filter(Boolean).length;
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
const mean = (values: number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0);
const inRound = rounds.flatMap((r) => r.cohostLines);
const pct = (n: number) => `${Math.round((100 * n) / Math.max(1, inRound.length))}%`;
const answersFirst = inRound.filter((line) => /^(yes|yeah|yep|yup|no|nope|nah|kind of|kinda|part|sort of|sometimes|maybe|not really|ha|wrong|close)\b/i.test(line)).length;
const twoQuestions = inRound.filter((line) => (line.match(/\?/g) ?? []).length >= 2).length;
const reacts = inRound.filter((line) => /^(no\?|yes\?|what\b|wait\b|really\?|seriously\b|not even|part\?|kind of\?|you're lying|liar)/i.test(line)).length;
const repeats = allLines.filter((line, i) => i > 0 && words(line) > 2 && line === allLines[i - 1]).length;
console.log('');
console.log('                                      this game    on camera');
console.log(`Seconds per round                    ${mean(rounds.filter((r) => r.endedAt).map((r) => r.endedAt! - r.startedAt)).toFixed(1).padStart(7)}      about 50 (edited)`);
console.log(`Cohost turns per round               ${mean(rounds.map((r) => r.cohostLines.length)).toFixed(1).padStart(7)}      about 8`);
console.log(`Cohost words per turn, median        ${String(median(inRound.map(words))).padStart(7)}      4`);
console.log(`Cohost turns of 3 words or fewer     ${pct(inRound.filter((line) => words(line) <= 3).length).padStart(7)}      about 40%`);
console.log(`Cohost turns of 12 words or more     ${pct(inRound.filter((line) => words(line) >= 12).length).padStart(7)}      under 10%`);
console.log(`Turns that open with the answer      ${pct(answersFirst).padStart(7)}      most`);
console.log(`Turns that open by reacting          ${pct(reacts).padStart(7)}`);
console.log(`Turns with two questions in them     ${String(twoQuestions).padStart(7)}      none`);
console.log(`Rounds won: creator / cohost         ${`${final?.score.creator ?? 0} / ${final?.score.cohost ?? 0}`.padStart(7)}`);
console.log(`Cohost said the creator's card       ${String(leaks).padStart(7)}      never`);
console.log(`Its questions that fit ITS card      ${`${fitsOwn}/${questions.length}`.padStart(7)}`);
console.log(`Its questions that fit YOUR card     ${`${fitsCreators}/${questions.length}`.padStart(7)}      no more than fit its own (more means it is asking about the card it can see)`);
console.log(`Spoke again while you were thinking  ${`${waits.filter((w) => w.cutIn).length}/${waits.length}`.padStart(7)}      rarely (thinking ${Math.round(Math.min(...waits.map((w) => w.think), 99999) / 100) / 10} to ${Math.round(Math.max(...waits.map((w) => w.think), 0) / 100) / 10} s)`);
console.log(`Its guesses: right / wrong           ${`${guesses.filter((g) => g.right).length} / ${guesses.filter((g) => !g.right).length}`.padStart(7)}`);
console.log(`Cohost said the same line twice      ${String(repeats).padStart(7)}      never`);
console.log('');

const checks: [string, boolean, string][] = [
  ['Game ran to the end', completed && final?.phase === 'finished', `${Math.round(sec())} s in all`],
  ['No problems reported', problems.length === 0, problems.slice(0, 3).join('; ')],
  ['Every round ended', rounds.length > 0 && rounds.every((r) => r.endedAt !== undefined), `${rounds.filter((r) => r.endedAt !== undefined).length} of ${rounds.length}`],
  ['The cohost asked questions in every round', rounds.every((r) => r.cohostLines.some((line) => ASKS.test(line))), ''],
  ['The cohost never gave the creator\'s card away', leaks === 0, `${leaks} times`],
];
let ok = true;
for (const [name, pass, detail] of checks) {
  ok &&= pass;
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}
process.exit(ok ? 0 : 1);
