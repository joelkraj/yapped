/**
 * Two people at a table and nobody else: no cohost, no model, no credentials, no network, no studio.
 *
 * Each person sees only their own seat's view and can only press the buttons that view would show
 * them. A press is a command, exactly as a tap on a phone would send it. The harness plays the table
 * (the authority's timer): it moves the game on once a step is done and closes a lot when its time is
 * up, by an injected clock that only moves when the harness moves it. The same seed gives the same game.
 *
 * It imports the portable game API and nothing else. Run it on its own to watch a game of each:
 *   npx tsx core/harness/two-humans.ts [seed]
 */
import {
  auction,
  blindRanking,
  createRng,
  startGame,
  type AuctionCommand,
  type AuctionDeck,
  type AuctionOptions,
  type AuctionSeatView,
  type AuctionTypes,
  type Item,
  type ParticipantId,
  type RankingCommand,
  type RankingDeck,
  type RankingSeatView,
  type RankingTypes,
  type Rng,
  type Seat,
  type Session,
} from '../src/index.js';

/** A button on a seat's screen, and the command a tap on it sends. */
export interface Button<C> {
  label: string;
  command: C;
}

/** What happened at the table, in order: every press, every move of the table's, and what the rules said. */
export interface Press {
  at: number;
  who: string;
  label: string;
  ok: boolean;
  code?: string;
}

export interface Played<T extends RankingTypes | AuctionTypes> {
  session: Session<T>;
  presses: Press[];
  transcript: string[];
}

const PEOPLE: Seat[] = [
  { id: 'seat-1', participant: 'person-a', name: 'Ana' },
  { id: 'seat-2', participant: 'person-b', name: 'Ben' },
];

/** The buttons a seat's screen would show in a blind ranking, from that seat's view alone. */
export function rankingButtons(view: RankingSeatView, by: ParticipantId): Button<RankingCommand>[] {
  const mine = view.placed[view.you];
  if (view.phase === 'placing' && mine === null) return view.open.map((rank) => ({ label: `Rank ${rank}`, command: { type: 'place', by, rank } }));
  if (typeof mine === 'number' && (view.phase === 'placing' || !view.sealed)) return [{ label: 'Undo', command: { type: 'undo', by } }];
  return [];
}

/** The buttons a seat's screen would show in an auction, from that seat's view alone. */
export function auctionButtons(view: AuctionSeatView, by: ParticipantId): Button<AuctionCommand>[] {
  if (view.phase === 'choosing' && view.chooser === view.you) {
    return [
      { label: 'Keep', command: { type: 'keep', by } },
      { label: 'Give', command: { type: 'give', by } },
    ];
  }
  if (view.phase !== 'bidding') return [];
  const out: Button<AuctionCommand>[] = [];
  if (view.canBid) {
    const amounts = [...new Set([view.minBid, view.minBid + 1, view.minBid + 3].filter((amount) => amount <= view.maxBid))];
    out.push(...amounts.map((amount) => ({ label: `Bid $${amount}`, command: { type: 'bid', by, amount } as AuctionCommand })));
  }
  const holding = view.highBid?.seat === view.you;
  const canPass = view.bidding === 'open' ? !holding && !view.passed.includes(view.you) : view.yourBid === null;
  if (canPass) out.push({ label: 'Pass', command: { type: 'pass', by } });
  if (view.bidding === 'open' ? holding : view.yourBid !== null) out.push({ label: 'Undo', command: { type: 'undo', by } });
  return out;
}

/** A clock that only moves when it is told to. */
function manualClock(start: number) {
  let now = start;
  return { now: () => now, wait: (ms: number) => (now += ms), to: (at: number) => (now = Math.max(now, at)) };
}

const nameOf = (seat: Seat) => seat.name ?? seat.id;

/**
 * A blind ranking between two people. Each taps one of the open ranks on their screen (chosen from
 * their own stream of the seed), and now and then taps a rank by mistake and takes it back with Undo.
 */
export function playRanking(deck: RankingDeck, seed: string, options: { sealed?: boolean; seats?: Seat[] } = {}): Played<RankingTypes> {
  const seats = options.seats ?? PEOPLE;
  const clock = manualClock(Date.UTC(2026, 11, 4, 20, 0, 0));
  const started = startGame(blindRanking, { deck, seats, seed, options: { sealed: options.sealed } }, clock.now);
  if (!started.ok) throw new Error(`The game would not start: ${started.reason}`);
  const session = started.session;
  const presses: Press[] = [];
  const transcript: string[] = [];
  const minds = new Map(seats.map((seat) => [seat.id, createRng(`${seed}/${seat.participant}`)]));
  const slips = new Map<string, boolean>();

  const press = (who: string, label: string, command: RankingCommand) => {
    const outcome = session.command(command);
    presses.push({ at: clock.now(), who, label, ok: outcome.ok, ...(outcome.ok ? {} : { code: outcome.code }) });
    if (!outcome.ok) transcript.push(`${who} taps ${label}: refused (${outcome.reason})`);
    else
      for (const event of outcome.events) {
        if (event.type === 'revealed') transcript.push(`Next up: ${session.view({ kind: 'public' }).current?.name}.`);
        if (event.type === 'placed') transcript.push(`${who === 'table' ? `table settles ${event.seat}` : `${who} taps ${label}`}: ${itemName(session, event.item)} at ${event.rank}`);
        if (event.type === 'withdrawn') transcript.push(`${who} takes ${itemName(session, event.item)} back off rank ${event.rank}`);
        if (event.type === 'finished') transcript.push('That is all of them.');
      }
    return outcome;
  };

  let guard = 0;
  while (session.view({ kind: 'public' }).phase !== 'finished') {
    if (++guard > 500) throw new Error('The game went round too many times.');
    const table = session.view({ kind: 'public' });
    if (table.phase === 'intro' || table.phase === 'placed') {
      clock.wait(3000);
      press('table', 'Next', { type: 'next' });
      continue;
    }
    // Whoever leads on this item looks first; the other answers.
    const order = [...seats].sort((a, b) => (a.id === table.leads ? -1 : b.id === table.leads ? 1 : 0));
    for (const seat of order) {
      const view = session.view({ kind: 'seat', seat: seat.id });
      const buttons = rankingButtons(view, seat.participant);
      const mind = minds.get(seat.id)!;
      clock.wait(1000 + mind.int(4000));
      const placing = buttons.filter((button) => button.command.type === 'place');
      if (placing.length) {
        const key = `${seat.id}:${view.itemNumber}`;
        // One slip in eight: the wrong rank, taken back at once.
        if (!slips.has(key) && placing.length > 1 && mind.next() < 0.125) {
          slips.set(key, true);
          const wrong = placing[mind.int(placing.length)]!;
          if (press(nameOf(seat), wrong.label, wrong.command).ok) press(nameOf(seat), 'Undo', { type: 'undo', by: seat.participant });
          continue;
        }
        const pick = placing[mind.int(placing.length)]!;
        press(nameOf(seat), pick.label, pick.command);
      }
    }
  }
  return { session, presses, transcript };
}

/**
 * An auction between two people. Each puts a private value on every item (from their own stream of the
 * seed), bids the least they can while the price is under it, and lets it go once it is not (or sits
 * on their hands). When neither presses anything the table waits out the clock and closes the lot.
 */
export function playAuction(deck: AuctionDeck, seed: string, options: AuctionOptions & { seats?: Seat[] } = {}): Played<AuctionTypes> {
  const seats = options.seats ?? PEOPLE;
  const clock = manualClock(Date.UTC(2026, 11, 4, 21, 0, 0));
  const started = startGame(auction, { deck, seats, seed, options: { bidding: options.bidding, close: options.close } }, clock.now);
  if (!started.ok) throw new Error(`The game would not start: ${started.reason}`);
  const session = started.session;
  const presses: Press[] = [];
  const transcript: string[] = [];
  const minds = new Map(seats.map((seat) => [seat.id, createRng(`${seed}/${seat.participant}`)]));
  const worth = new Map<string, number>();
  const valueOf = (seat: Seat, item: Item, rng: Rng) => {
    const key = `${seat.id}:${item.id}`;
    if (!worth.has(key)) worth.set(key, rng.int(Math.max(2, Math.ceil(deck.budget / 2))));
    return worth.get(key)!;
  };

  const press = (who: string, label: string, command: AuctionCommand) => {
    const outcome = session.command(command);
    presses.push({ at: clock.now(), who, label, ok: outcome.ok, ...(outcome.ok ? {} : { code: outcome.code }) });
    if (!outcome.ok) transcript.push(`${who} taps ${label}: refused (${outcome.reason})`);
    else
      for (const event of outcome.events) {
        if (event.type === 'revealed' || event.type === 'offered') transcript.push(`Up next: ${itemName(session, event.item)}.`);
        if (event.type === 'bid') transcript.push(`${who} bids $${event.amount}`);
        if (event.type === 'sealed-bid') transcript.push(`${who} puts in a sealed bid`);
        if (event.type === 'passed') transcript.push(`${who} lets it go`);
        if (event.type === 'awarded') transcript.push(`${itemName(session, event.item)} goes to ${event.seat} for $${event.price}${event.how === 'bid' ? '' : ` (${event.how})`}`);
        if (event.type === 'unsold') transcript.push(`Nobody wanted ${itemName(session, event.item)}.`);
        if (event.type === 'finished') transcript.push(`That's the auction. The goal was: ${event.goal}.`);
      }
    return outcome;
  };

  let guard = 0;
  while (session.view({ kind: 'public' }).phase !== 'finished') {
    if (++guard > 2000) throw new Error('The auction went round too many times.');
    const table = session.view({ kind: 'public' });
    if (table.phase === 'intro' || table.phase === 'sold') {
      clock.wait(3000);
      press('table', 'Next', { type: 'next' });
      continue;
    }
    let pressed = false;
    for (const seat of seats) {
      const view = session.view({ kind: 'seat', seat: seat.id });
      if (view.phase !== 'bidding' && view.phase !== 'choosing') break;
      const buttons = auctionButtons(view, seat.participant);
      if (!buttons.length || !view.current) continue;
      const mind = minds.get(seat.id)!;
      const value = valueOf(seat, view.current, mind);
      clock.wait(500 + mind.int(1500));
      let pick: Button<AuctionCommand> | undefined;
      if (view.phase === 'choosing') pick = buttons[value >= deck.budget / 4 ? 0 : 1];
      else {
        const bids = buttons.filter((button) => button.command.type === 'bid');
        const affordable = bids.filter((button) => (button.command as { amount: number }).amount <= value);
        // Priced out, a person taps Pass, or one time in three just sits there and lets the clock run out.
        pick = affordable.length ? affordable[view.bidding === 'sealed' ? affordable.length - 1 : 0] : mind.next() < 1 / 3 ? undefined : buttons.find((button) => button.label === 'Pass');
      }
      if (pick) {
        press(nameOf(seat), pick.label, pick.command);
        pressed = true;
      }
    }
    // Nobody had anything to press: the table waits out the clock, then closes the lot.
    const after = session.view({ kind: 'public' });
    if (!pressed && after.phase === 'bidding' && after.closesAt !== null) {
      clock.to(after.closesAt);
      press('table', 'Close', { type: 'close' });
    }
  }
  return { session, presses, transcript };
}

function itemName(session: Session<RankingTypes> | Session<AuctionTypes>, id: string): string {
  return (session.view({ kind: 'privileged' }) as { items: Item[] }).items.find((item) => item.id === id)?.name ?? id;
}

/** A small deck of each kind, so the harness runs with nothing else on the machine. */
export const SAMPLE_RANKING: RankingDeck = {
  id: 'sample-snacks',
  title: 'Blind ranking: snacks',
  format: 'blind-ranking',
  topic: 'snacks, best to worst',
  slots: 5,
  items: [
    { id: 'crisps', name: 'Crisps' },
    { id: 'popcorn', name: 'Popcorn' },
    { id: 'pretzels', name: 'Pretzels' },
    { id: 'nachos', name: 'Nachos' },
    { id: 'chocolate', name: 'Chocolate' },
    { id: 'rice-cakes', name: 'Rice cakes' },
    { id: 'trail-mix', name: 'Trail mix' },
  ],
};

export const SAMPLE_AUCTION: AuctionDeck = {
  id: 'sample-camping',
  title: 'Mystery $20 draft',
  format: 'blind-auction',
  goal: 'a weekend camping in the rain',
  budget: 20,
  slots: 3,
  itemsPerGame: 7,
  style: 'draft',
  secret: true,
  items: [
    { id: 'tent', name: 'A tent' },
    { id: 'umbrella', name: 'An umbrella' },
    { id: 'board-games', name: 'A stack of board games' },
    { id: 'speaker', name: 'A loud speaker' },
    { id: 'wellies', name: 'Wellies' },
    { id: 'kettle', name: 'A camping kettle' },
    { id: 'sunscreen', name: 'Sunscreen' },
    { id: 'tarp', name: 'A tarp' },
  ],
};

// Run on its own: play one of each and print what happened. (No node types are needed to build this file.)
const host = globalThis as { process?: { argv?: string[] }; console?: { log(...args: unknown[]): void } };
const script = host.process?.argv?.[1] ?? '';
if (/two-humans\.[cm]?[jt]s$/.test(script)) {
  const seed = host.process?.argv?.[2] ?? 'harness';
  const print = (line: string) => host.console?.log(line);
  const ranking = playRanking(SAMPLE_RANKING, seed);
  print(`-- ${SAMPLE_RANKING.title} (seed ${seed}) --`);
  ranking.transcript.forEach(print);
  const boards = ranking.session.view({ kind: 'public' }).boards;
  for (const seat of PEOPLE) print(`${nameOf(seat)}: ${boards[seat.id]!.map((item, i) => `${i + 1}. ${item?.name ?? '-'}`).join('  ')}`);
  const bidding = playAuction(SAMPLE_AUCTION, seed);
  print(`\n-- ${SAMPLE_AUCTION.title} (seed ${seed}) --`);
  bidding.transcript.forEach(print);
  const end = bidding.session.view({ kind: 'public' });
  for (const seat of PEOPLE) print(`${nameOf(seat)}: $${end.players[seat.id]!.budget} left, ${end.players[seat.id]!.lineup.map((entry) => `${entry.item.name} ($${entry.price})`).join(', ')}`);
}
