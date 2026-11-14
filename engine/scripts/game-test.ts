// Plays a whole Blind Auction Lineup against the real cohost without a
// microphone: a scripted creator bids by typed line (which goes through the
// same reader as speech) and by hand controls, while the producer runs the
// game. Checks the game finishes and the money always adds up.
// Needs the engine running (pnpm dev) and FAL_KEY. Makes real, billed calls.
// Usage: pnpm --filter @yapped/engine game-test [deckId]
import WebSocket from 'ws';
import type { AuctionState, LiveCommand, LiveEvent } from '@yapped/shared';
import { defaultPort } from '../src/config.js';
import { engineToken } from './engine-token.js';
import { getDeck } from '../src/game/decks.js';

const deck = await getDeck(process.argv[2] ?? 'marvel-team');
const ws = new WebSocket(`ws://127.0.0.1:${defaultPort}/ws/live?${new URLSearchParams({ persona: 'gremlin', deck: deck.id, playback: 'instant', pace: '100', token: await engineToken(defaultPort) })}`);
const t0 = Date.now();
const log = (s: string) => console.log(`${String(Math.round((Date.now() - t0) / 100) / 10).padStart(6)} s  ${s}`);
const send = (command: LiveCommand) => ws.send(JSON.stringify(command));

const problems: string[] = [];
let state: AuctionState | null = null;
let cohostLine = '';
let cohostBids = 0;
let rejected = 0;
let handledItem = 0;
let raisedOn = 0;
let finished!: () => void;
const done = new Promise<void>((resolve) => (finished = resolve));

function checkMoney(s: AuctionState) {
  for (const who of ['creator', 'cohost'] as const) {
    const p = s.players[who];
    const spent = p.lineup.reduce((sum, slot) => sum + slot.price, 0);
    if (p.budget < 0) problems.push(`${who} budget went negative`);
    if (p.budget + spent !== deck.budget) problems.push(`${who}: $${p.budget} left + $${spent} spent is not $${deck.budget}`);
    if (p.lineup.length > deck.slots) problems.push(`${who} has more items than slots`);
  }
  if (s.highBid && s.highBid.amount > s.players[s.highBid.by].budget) problems.push('high bid exceeds the bidder budget');
}

/** The scripted creator: opens on odd items, stays silent on even ones, and raises once when outbid. */
function creatorActs(s: AuctionState) {
  if (s.phase !== 'bidding' || !s.current) return;
  const me = s.players.creator;
  const canBid = me.lineup.length < s.slots && me.budget >= 1;
  if (handledItem !== s.itemNumber) {
    handledItem = s.itemNumber;
    if (!canBid) return;
    const opening = Math.min(10, me.budget);
    // Odd items: bid the way the creator really talks. Even items: say nothing and let the producer open it.
    if (s.itemNumber % 2 === 0) return;
    const line = `${s.current.name}? I'll take him for ${opening}.`;
    log(`YOU (typed): ${line}`);
    send({ type: 'text', text: line });
  } else if (s.highBid?.by === 'cohost' && canBid) {
    const raise = s.highBid.amount + 3;
    if (raisedOn !== s.itemNumber && raise <= me.budget) {
      raisedOn = s.itemNumber;
      log(`YOU (by hand): bid $${raise}`);
      send({ type: 'game', action: { kind: 'bid', amount: raise } });
    } else {
      log('YOU (by hand): let it go');
      send({ type: 'game', action: { kind: 'let-go' } });
    }
  }
}

ws.on('message', (data: Buffer, isBinary: boolean) => {
  if (isBinary) return;
  const ev = JSON.parse(data.toString()) as LiveEvent;
  if (ev.type === 'cohost-text') cohostLine += ev.delta;
  else if (ev.type === 'cohost-done') {
    log(`GREMLIN: ${cohostLine}`);
    cohostLine = '';
  } else if (ev.type === 'producer') {
    log(`PRODUCER: ${ev.text}`);
    if (/^Gremlin bids/.test(ev.text)) cohostBids += 1;
    if (/doesn't count/.test(ev.text)) rejected += 1;
  } else if (ev.type === 'error') {
    problems.push(ev.message);
    log(`ERROR ${ev.message}`);
  } else if (ev.type === 'game') {
    state = ev.state;
    checkMoney(ev.state);
    if (ev.state.phase === 'finished') setTimeout(finished, 6000); // leave time for the closing line
    else setTimeout(() => state === ev.state && creatorActs(ev.state), 400);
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
const completed = await Promise.race([done.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 180_000))]);
ws.close();

const final = state as AuctionState | null;
console.log('');
for (const who of ['creator', 'cohost'] as const) {
  const p = final?.players[who];
  console.log(`${who.padEnd(8)} $${p?.budget} left: ${p?.lineup.map((slot) => `${slot.item.name} $${slot.price}`).join(', ') || 'nothing'}`);
}
const checks: [string, boolean, string][] = [
  ['Game ran to the end', completed && final?.phase === 'finished', `${Math.round((Date.now() - t0) / 1000)} s`],
  ['Money and slots added up at every step', problems.length === 0, problems.slice(0, 3).join('; ')],
  ['Cohost placed bids by calling the move', cohostBids > 0, `${cohostBids} bids`],
  ['Every item went to someone', !!final && final.players.creator.lineup.length + final.players.cohost.lineup.length === Math.min(deck.items.length, deck.slots * 2), ''],
];
let ok = true;
for (const [name, pass, detail] of checks) {
  ok &&= pass;
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}
console.log(`Creator bids the producer refused: ${rejected}`);
process.exit(ok ? 0 : 1);
