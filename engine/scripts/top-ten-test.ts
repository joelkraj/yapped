// Plays a whole game of Guess the Top 10 against the real cohost without a microphone, and prints what
// happened and the tally.
//
// A scripted creator guesses the superheroes list: seven that are on it, three that are not, and then
// gives up. On the cohost's list (the biggest states) it only reacts, the way a person watching would.
// Its lines are typed, which go through the same reading as speech.
// Needs the engine running and the voice model's key. Makes real, billed calls.
// Usage: npx tsx scripts/top-ten-test.ts     YAPPED_TEST_MODEL=gemini|grok
import WebSocket from 'ws';
import type { LiveCommand, LiveEvent, TopTenState } from '@yapped/shared';
import { defaultPort } from '../src/config.js';
import { engineToken } from './engine-token.js';

const ws = new WebSocket(
  `ws://127.0.0.1:${defaultPort}/ws/live?${new URLSearchParams({ persona: 'gremlin', deck: 'top10-starter', order: 'hero-superman,state-alaska', pace: '50', memory: 'off', model: process.env.YAPPED_TEST_MODEL ?? 'gemini', token: await engineToken(defaultPort) })}`,
);
const t0 = Date.now();
const sec = () => (Date.now() - t0) / 1000;
const log = (s: string) => console.log(`${sec().toFixed(1).padStart(6)} s  ${s}`);
const send = (command: LiveCommand) => ws.send(JSON.stringify(command));
const say = (line: string) => {
  log(`YOU: ${line}`);
  send({ type: 'text', text: line });
};
const MINE = ["Let's start with the obvious one. Superman.", 'What about Batman?', 'Spider-Man.', 'The Incredible Hulk.', "I'm going to go Captain America.", 'Black Panther.', 'Iron Man.', 'Maybe the Flash.', 'Thor.', 'Doctor Strange?', 'Okay, I give up.'];
const REACTIONS = ['Okay, that one was easy.', 'No way.', 'How do you not know this?', 'Keep going.', 'You are just guessing now.'];

let state: TopTenState | null = null;
let cohostLine = '';
let cohostTalking = false;
let said = 0;
let lines = 0;
let finished!: () => void;
const done = new Promise<void>((resolve) => (finished = resolve));
const problems: string[] = [];

function onCohostLine() {
  if (state?.phase !== 'guessing') return;
  lines += 1;
  const heard = lines;
  const turn = state.turn;
  setTimeout(() => {
    // The cohost spoke again, or is talking now, or the list is over: a person hears that and waits.
    if (state?.phase !== 'guessing' || state.turn !== turn || lines !== heard || cohostTalking) return;
    if (state.guesser === 'creator') {
      if (said < MINE.length) say(MINE[said++]!);
    } else if (heard % 2 === 0) say(REACTIONS[(heard / 2) % REACTIONS.length]!);
  }, 1500 + Math.random() * 2000);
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
    onCohostLine();
  } else if (ev.type === 'reader' || ev.type === 'producer') log(`${ev.type.toUpperCase()}: ${ev.text}`);
  else if (ev.type === 'error') {
    problems.push(ev.message);
    finished();
  } else if (ev.type === 'game' && ev.state.format === 'top-ten') {
    const before = state;
    state = ev.state;
    const got = state.found.filter(Boolean).length;
    if (state.phase === 'guessing' && before?.phase !== 'guessing') {
      if (state.guesser === 'creator' && state.answers) problems.push('the studio was sent the creator\'s own list while they were guessing it');
      log(`  board: list ${state.turn}, ${state.guesser === 'creator' ? 'the creator' : 'Gremlin'} guessing: top ${state.found.length} ${state.list}`);
    } else if (state.phase === 'guessing' && before && (got !== before.found.filter(Boolean).length || state.misses.length !== before.misses.length)) {
      log(`  board: ${got} found, ${state.misses.length} wrong${state.misses.length ? ` (${state.misses.join(', ')})` : ''}`);
    } else if ((state.phase === 'solved' || state.phase === 'finished') && before?.phase === 'guessing') {
      const mine = state.tally[state.guesser!].at(-1);
      log(`  board: list over. ${state.guesser === 'creator' ? 'The creator' : 'Gremlin'} found ${mine?.found}, ${mine?.misses} wrong${mine?.gaveUp ? ', gave up' : ''}.`);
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
const completed = await Promise.race([done.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 420_000))]);
ws.close();

const final = state as TopTenState | null;
console.log('\n--- how it went ---');
const row = (rows: { list: string; found: number; misses: number; gaveUp: boolean }[]) => rows.map((one) => `${one.found} of the ${one.list}, ${one.misses} wrong${one.gaveUp ? ' (gave up)' : ''}`).join('; ') || 'nothing';
console.log(`Finished: ${completed && final?.phase === 'finished' ? 'yes' : `no (phase ${final?.phase ?? 'none'})`}`);
console.log(`Creator: ${row(final?.tally.creator ?? [])}`);
console.log(`Gremlin: ${row(final?.tally.cohost ?? [])}`);
if (problems.length) console.log(`Problems: ${problems.join('; ')}`);
process.exit(0);
