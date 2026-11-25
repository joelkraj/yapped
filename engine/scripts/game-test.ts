// Plays a whole Blind Auction Lineup against the real cohost without a
// microphone. A scripted creator plays the way people do on camera: opens
// about half the items for a few dollars, raises a dollar at a time, and
// gives up with "Take it for N." Its lines are typed, which go through the
// same reading as speech. Checks the game finishes and the money adds up,
// and reports the shape of the game (length, bids per item, prices) so it
// can be held against the format it is copying.
// Needs the engine running (pnpm dev) and FAL_KEY. Makes real, billed calls.
// Usage: pnpm --filter @yapped/engine game-test [deckId]
//   YAPPED_TEST_MODEL=gemini|grok|chain-sonnet|chain-haiku|chain-sol   YAPPED_TEST_PACE=1..100 (default 50)
//   YAPPED_TEST_READS=reader|cohost   YAPPED_TEST_NAME=<the creator's name the reader uses> (default Joel)
//   YAPPED_TEST_SILENT=1   on a chain voice, no ElevenLabs: each line is silence as long as it would take
// A mystery draft deck (mystery-7c2e) plays the same way; the run then waits out the category and the read-back.
import WebSocket from 'ws';
import type { AuctionDeck, AuctionState, LiveCommand, LiveEvent } from '@yapped/shared';
import { defaultPort } from '../src/config.js';
import { engineToken } from './engine-token.js';
import { getDeck } from '../src/game/decks.js';
import { numberInWords } from '../src/game/spoken.js';

const loaded = await getDeck(process.argv[2] ?? 'marvel-team');
if (loaded.format !== 'blind-auction') throw new Error(`${loaded.id} is not an auction deck. For Who Am I, use who-test.`);
const deck: AuctionDeck = loaded;
const ws = new WebSocket(
  `ws://127.0.0.1:${defaultPort}/ws/live?${new URLSearchParams({ persona: 'gremlin', deck: deck.id, pace: process.env.YAPPED_TEST_PACE ?? '50', memory: 'off', reads: process.env.YAPPED_TEST_READS ?? 'reader', model: process.env.YAPPED_TEST_MODEL ?? 'gemini', name: process.env.YAPPED_TEST_NAME ?? 'Joel', ...(process.env.YAPPED_TEST_SILENT === '1' ? { silent: 'on' } : {}), token: await engineToken(defaultPort) })}`,
);
const t0 = Date.now();
const sec = () => (Date.now() - t0) / 1000;
const log = (s: string) => console.log(`${sec().toFixed(1).padStart(6)} s  ${s}`);
const send = (command: LiveCommand) => ws.send(JSON.stringify(command));
const say = (line: string) => {
  lastSpokeAt = sec() + 1.2; // about how long a short line takes to say
  log(`YOU: ${line}`);
  send({ type: 'text', text: line });
};

/**
 * A reader line that puts a thing up, as blind-auction.ts says them on 2026-11-25: a build-off's "The
 * first thing going in your <noun> is X." and "The next thing is X.", a mystery draft's "First up is
 * X." and "Next up is X.", and the older "First up: X." and "Next: X.". Every other reader line (a
 * thing handed out, "That's the auction.", the card read in answer to a question, and the whole end of
 * a mystery draft: the leftovers, the category and both lineups read back) is a reader line, not an item.
 */
const ITEM_READ = /^(?:First up|Next): |^(?:First up|Next up) is |^The (?:first thing going in your .+?|next thing) is /;
const itemNamed = (line: string) => line.replace(/^(?:(?:First up|Next): |(?:First up|Next up) is |The (?:first thing going in your .+?|next thing) is )/, '').replace(/\.$/, '');

const problems: string[] = [];
let state: AuctionState | null = null;
let cohostLine = '';
const cohostReads = process.env.YAPPED_TEST_READS === 'cohost';
const cohostLines: string[] = [];
let lastItem = '';
let cohostTalking = false;
let lastSpokeAt = 0; // when anyone last finished saying something
let readerOverTalk = 0;
let arguments_ = 0;
let finished!: () => void;
const done = new Promise<void>((resolve) => (finished = resolve));
/** Once the game is over: done when eight seconds pass with no line from the reader or the cohost. */
let quietTimer: ReturnType<typeof setTimeout> | undefined;
const endWhenQuiet = () => {
  clearTimeout(quietTimer);
  quietTimer = setTimeout(finished, 8000);
};

/** What happened on each item, for the report at the end. */
interface Item {
  name: string;
  readAt: number;
  firstBidAt?: number;
  opener?: string;
  opening?: number;
  bids: number;
  settledAt?: number;
  price?: number;
  winner?: string;
}
const items: Item[] = [];
let firstReadAt = 0;
let endedAt = 0;
let readerLines = 0;
let shownInstead = 0;
let cohostWords = 0;
let cohostTurns = 0;
let rejected = 0;
/** What the scripted creator is prepared to pay for the item on the block. */
let limit = 0;
let lastHigh = 0;

function checkMoney(s: AuctionState) {
  for (const who of ['creator', 'cohost'] as const) {
    const p = s.players[who];
    const spent = p.lineup.reduce((sum, slot) => sum + slot.price, 0);
    if (p.budget < 0) problems.push(`${who} budget went negative`);
    if (p.budget + spent !== deck.budget) problems.push(`${who}: $${p.budget} left + $${spent} spent is not $${deck.budget}`);
  }
  if (s.highBid && s.highBid.amount > s.players[s.highBid.by].budget) problems.push('high bid exceeds the bidder budget');
}

function onBoard(s: AuctionState) {
  const item = items.at(-1);
  if (item && s.phase === 'bidding' && s.highBid && s.highBid.amount !== lastHigh) {
    lastHigh = s.highBid.amount;
    item.bids += 1;
    if (item.firstBidAt === undefined) {
      item.firstBidAt = sec();
      item.opener = s.highBid.by;
      item.opening = s.highBid.amount;
    }
    log(`  board: $${s.highBid.amount} (${s.highBid.by})`);
    // Outbid: one more, about as fast as a person says a number, or give it up.
    if (s.highBid.by === 'cohost') {
      const held = s.highBid.amount;
      const raise = held + 1;
      setTimeout(() => {
        if (state?.phase !== 'bidding' || state.highBid?.amount !== held) return;
        if (raise <= limit && raise <= state.players.creator.budget) say(`${numberInWords(raise)[0]!.toUpperCase()}${numberInWords(raise).slice(1)}.`);
        else say(`Take it for ${numberInWords(held)}.`);
      }, 700 + Math.random() * 500);
    }
  }
  if (item && item.settledAt === undefined && (s.phase === 'sold' || s.phase === 'finished')) {
    item.settledAt = sec();
    // (A mystery draft's reader says "First up is a tiger." for the card "A tiger".)
    if (s.lastResult && s.lastResult.item.name.toLowerCase() === item.name.toLowerCase()) {
      item.price = s.lastResult.price;
      item.winner = s.lastResult.winner;
      // A bid the other player cannot beat sells at once, so the board never showed it as a bid.
      if (item.firstBidAt === undefined) Object.assign(item, { firstBidAt: sec(), opener: item.winner, opening: item.price, bids: 1 });
      log(`  board: ${item.name} to ${item.winner} for $${item.price}`);
    } else log(`  board: ${item.name} not sold`);
    // Pick a fight about it some of the time, and push back once, to see that the producer waits.
    if (s.phase === 'sold' && s.lastResult && Math.random() < 0.6) {
      arguments_ += 1;
      const mine = s.lastResult.winner === 'creator';
      setTimeout(() => say(mine ? `${item.name} is the best one on the board and you know it.` : `That is a terrible pick. ${item.name} loses every fight.`), 1500);
      setTimeout(() => say("No. Name one fight. You can't."), 6500);
    }
  }
}

ws.on('message', (data: Buffer, isBinary: boolean) => {
  if (isBinary) return;
  const ev = JSON.parse(data.toString()) as LiveEvent;
  if (ev.type === 'cohost-start') cohostTalking = true;
  // (Once the game is over, the run ends when the talk does: see endWhenQuiet.)
  if (endedAt && (ev.type === 'cohost-done' || ev.type === 'reader')) endWhenQuiet();
  if (ev.type === 'cohost-text') cohostLine += ev.delta;
  else if (ev.type === 'cohost-done') {
    cohostTalking = false;
    lastSpokeAt = sec();
    if (cohostLine.trim()) {
      log(`GREMLIN: ${cohostLine}`);
      cohostLines.push(cohostLine.trim());
      cohostTurns += 1;
      cohostWords += cohostLine.trim().split(/\s+/).length;
    }
    cohostLine = '';
  } else if (ev.type === 'reader' && !ITEM_READ.test(ev.text)) {
    readerLines += 1;
    log(`READER: ${ev.text}`);
  } else if (ev.type === 'reader' || (ev.type === 'producer' && ITEM_READ.test(ev.text))) {
    // An item is on the block. (With no recording of the line it arrives as text instead.)
    if (ev.type === 'reader') readerLines += 1;
    else shownInstead += 1;
    // The reader must wait for a real gap: not over the cohost, and not on the heels of anyone's line.
    if (cohostTalking || sec() - lastSpokeAt < 1.5) readerOverTalk += 1;
    log(`READER: ${ev.text}`);
    const readMs = ev.type === 'reader' ? (ev.audio.length * 0.75) / 48 : 0;
    firstReadAt ||= sec();
    items.push({ name: itemNamed(ev.text), readAt: sec() + readMs / 1000, bids: 0 });
    lastHigh = 0;
    limit = 2 + Math.floor(Math.random() * 9); // two to ten dollars
    const n = items.length;
    // Go first on about half of them, a beat after the reader finishes.
    if (Math.random() < 0.5) {
      const opening = 1 + Math.floor(Math.random() * 4);
      setTimeout(() => {
        if (items.length === n && state?.phase === 'bidding' && !state.highBid && opening <= state.players.creator.budget) say(`${numberInWords(opening)[0]!.toUpperCase()}${numberInWords(opening).slice(1)}.`);
      }, readMs + 500 + Math.random() * 500);
    }
  } else if (ev.type === 'producer') {
    log(`PRODUCER: ${ev.text}`);
    if (/doesn't count/.test(ev.text)) rejected += 1;
  } else if (ev.type === 'sound') log(`  (${ev.name} sound)`);
  else if (ev.type === 'error') {
    problems.push(ev.message);
    log(`ERROR ${ev.message}`);
  } else if (ev.type === 'game' && ev.state.format === 'blind-auction') {
    // With the cohost reading there is no reader line, so a new item on the board is the reveal.
    if (cohostReads && ev.state.phase === 'bidding' && ev.state.current && ev.state.current.name !== lastItem) {
      lastItem = ev.state.current.name;
      log(`(item on the board: ${lastItem})`);
      firstReadAt ||= sec();
      items.push({ name: lastItem, readAt: sec() + 1.3, bids: 0 });
      lastHigh = 0;
      limit = 2 + Math.floor(Math.random() * 9);
      const n = items.length;
      if (Math.random() < 0.5) {
        const opening = 1 + Math.floor(Math.random() * 4);
        setTimeout(() => {
          if (items.length === n && state?.phase === 'bidding' && !state.highBid && opening <= state.players.creator.budget) say(`${numberInWords(opening)[0]!.toUpperCase()}${numberInWords(opening).slice(1)}.`);
        }, 1800 + Math.random() * 600);
      }
    }
    state = ev.state;
    checkMoney(ev.state);
    onBoard(ev.state);
    if (ev.state.phase === 'finished' && !endedAt) {
      endedAt = sec();
      // Leave time for the last beat after the closing line, and in a mystery draft for the category
      // and both lineups read back, which run 35 to 50 s past the end of the bidding.
      endWhenQuiet();
      setTimeout(finished, 90_000);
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

const final = state as AuctionState | null;
console.log('');
for (const who of ['creator', 'cohost'] as const) {
  const p = final?.players[who];
  console.log(`${who.padEnd(8)} $${p?.budget} left: ${p?.lineup.map((slot) => `${slot.item.name} ${slot.price ? `$${slot.price}` : '(handed out)'}`).join(', ') || 'nothing'}`);
}

// The shape of the game, next to the format it copies.
const sold = items.filter((item) => item.price !== undefined);
const mean = (values: number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0);
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
const one = (n: number) => n.toFixed(1);
console.log('');
console.log('                                   this game    on camera');
console.log(`Game, first item to last sale       ${one(endedAt - firstReadAt).padStart(6)} s    about 86 s`);
console.log(`Items read out / bid on             ${String(items.length).padStart(3)} / ${sold.length}      8 / about 6`);
console.log(`Seconds per item                    ${one(mean(items.filter((i) => i.settledAt).map((i) => i.settledAt! - i.readAt))).padStart(6)} s    about 10 s (with the talk after)`);
console.log(`First bid after the item is read    ${one(mean(sold.map((i) => i.firstBidAt! - i.readAt))).padStart(6)} s    0.7 s`);
console.log(`Opening bid, mean                   ${one(mean(sold.map((i) => i.opening!))).padStart(6)}      about $3`);
console.log(`Bids per item                       ${one(mean(sold.map((i) => i.bids))).padStart(6)}      2.4`);
console.log(`Sale price, median                  ${String(median(sold.map((i) => i.price!))).padStart(6)}      $5`);
console.log(`Items the cohost opened             ${String(sold.filter((i) => i.opener === 'cohost').length).padStart(6)}      about half`);
const lengths = cohostLines.map((line) => line.split(/\s+/).length);
const share = (test: (n: number) => boolean) => `${Math.round((100 * lengths.filter(test).length) / Math.max(1, lengths.length))}%`;
const noisy = cohostLines.filter((line) => /^(heh|pff+|ugh|mm+|hah?|tch|psh)\b/i.test(line)).length;
const bids = cohostLines.filter((line) => /\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|\d+)\b/i.test(line) && !/^take it/i.test(line));
console.log(`Cohost turns                        ${String(cohostTurns).padStart(6)}      about 26`);
console.log(`Cohost words per turn, median       ${String(median(lengths)).padStart(6)}      5`);
console.log(`Cohost turns of 3 words or fewer    ${share((n) => n <= 3).padStart(6)}      35%`);
console.log(`Cohost turns of 10 words or more    ${share((n) => n >= 10).padStart(6)}      16%`);
console.log(`Bids with more than the number      ${`${bids.filter((line) => line.split(/\s+/).length > 3).length}/${bids.length}`.padStart(6)}      43%`);
console.log(`Arguments the creator started         ${String(arguments_).padStart(6)}`);
console.log(`Reader came in over someone         ${String(readerOverTalk).padStart(6)}      never`);
const repeats = cohostLines.filter((line, i) => i > 0 && line.split(/\s+/).length > 2 && line === cohostLines[i - 1]).length;
console.log(`Cohost said the same line twice     ${String(repeats).padStart(6)}      never`);
console.log(`Lines opening with a noise          ${String(noisy).padStart(6)}      almost none`);
console.log('');

const lineupTotal = (final?.players.creator.lineup.length ?? 0) + (final?.players.cohost.lineup.length ?? 0);
const dealt = Math.min(deck.itemsPerGame ?? deck.items.length, deck.items.length);
const checks: [string, boolean, string][] = [
  ['Game ran to the end', completed && final?.phase === 'finished', `${Math.round(sec())} s in all`],
  ['Money added up at every step', problems.length === 0, problems.slice(0, 3).join('; ')],
  cohostReads
    ? ['The cohost read the items out', items.filter((item) => cohostLines.some((line) => line.toLowerCase().includes(item.name.toLowerCase()))).length >= items.length - 1, `${items.filter((item) => cohostLines.some((line) => line.toLowerCase().includes(item.name.toLowerCase()))).length} of ${items.length} named out loud`]
    : ['The reader spoke the items', readerLines > 0 && shownInstead === 0, `${readerLines} spoken, ${shownInstead} shown as text instead`],
  ['The cohost opened at least one item', sold.some((i) => i.opener === 'cohost'), ''],
  ['Every item ended up in a lineup', lineupTotal === dealt, `${lineupTotal} of ${dealt}`],
];
let ok = true;
for (const [name, pass, detail] of checks) {
  ok &&= pass;
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}
console.log(`Creator bids the producer refused: ${rejected}`);
process.exit(ok ? 0 : 1);
