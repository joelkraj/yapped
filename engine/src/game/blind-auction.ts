import type { AuctionState, Deck, GameAction, GameItem, Player } from '@yapped/shared';
import type { Game, Set } from './game.js';
import { readSpokenMove } from './spoken.js';

// Pacing, in ms of nobody talking and nobody bidding.
/** Wait this long for a sentence to finish being transcribed before asking the referee about it. */
const SETTLE_BEFORE_JUDGING = 450;

// Pacing at normal speed, in ms of nobody talking and nobody bidding. The creator's pace setting scales all of it.
const PAUSE_BEFORE_NEXT_ITEM = 1200;
const OPENING_BID_AFTER = 6000;
const HECKLE_AFTER = 3000;
const GOING_ONCE_AFTER = 5000;
const SOLD_AFTER_GOING_ONCE = 3000;

type Result = { ok: true; result: string } | { ok: false; reason: string };
type Source = 'voice' | 'hand' | 'cohost';

const other = (player: Player): Player => (player === 'creator' ? 'cohost' : 'creator');

function shuffle<T>(items: T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/**
 * Blind Auction Lineup. Both players get the same budget and the same number
 * of slots. The producer reveals items one at a time from a sealed, shuffled
 * deck and runs open bidding on each. Nobody, including the cohost's model,
 * is told an item before its reveal.
 *
 * There is no passing: every item goes to someone. If nobody bids, the
 * producer puts a $1 opening bid on one player, taking turns. Bidding on an
 * item ends when the player who is behind lets it go, cannot beat the bid,
 * or says nothing until the producer counts it out.
 */
export function createBlindAuction(deck: Deck, set: Set, cohostName: string): Game {
  const sealed = shuffle(deck.items);
  const players: AuctionState['players'] = {
    creator: { budget: deck.budget, lineup: [] },
    cohost: { budget: deck.budget, lineup: [] },
  };
  let phase: AuctionState['phase'] = 'intro';
  let index = -1;
  let current: GameItem | null = null;
  let highBid: AuctionState['highBid'] = null;
  let lastResult: AuctionState['lastResult'] = null;

  let undoStack: AuctionState['highBid'][] = []; // the high bid before each bid on this item
  let revealedAt = 0;
  let lastMoveAt = Date.now();
  let advanceWhenQuiet = false;
  let goingOnce = false;
  let heckled = false; // the cohost has already needled the creator about this bid
  /** The cohost's temper, 0 (having a great time) to 10 (full tilt). It builds and cools with the game. */
  let tilt = 0;
  let inCohostMove = false; // a sale made by the cohost's own move is reported in that move's result
  let lastRejected = '';
  let judging = 0; // goes up whenever a newer line or a real bid makes a pending referee check stale
  let noPassingSaid = -1; // the item on which "no passing" was last pointed out
  /** Who gets the next forced opening bid; it alternates. */
  let opener: Player = Math.random() < 0.5 ? 'creator' : 'cohost';
  /** How each item went, for reading the cohost's mood: who got it and whether it was fought over. */
  const history: { winner: Player; fought: boolean; price: number }[] = [];

  const name = (player: Player) => (player === 'creator' ? 'You' : cohostName);
  const toCohost = (player: Player) => (player === 'cohost' ? 'you' : 'the creator');
  const hasRoom = (player: Player) => players[player].lineup.length < deck.slots;
  const canBid = (player: Player) => hasRoom(player) && players[player].budget >= 1;
  const whyNot = (player: Player) => (hasRoom(player) ? 'there is no money left' : 'the lineup is full');
  const lineupText = (player: Player) => players[player].lineup.map((slot) => `${slot.item.name} $${slot.price}`).join(', ') || 'nothing yet';
  const standing = () =>
    (['cohost', 'creator'] as const)
      .map((p) => `${p === 'cohost' ? 'You' : 'The creator'}: $${players[p].budget} left, ${players[p].lineup.length} of ${deck.slots} slots filled (${lineupText(p)}).`)
      .join(' ');

  /**
   * The cohost's mood, worked out from how the game is going. It is a stage
   * direction, so the cohost's feelings follow the game instead of resetting
   * to the same cheerful commentary every round.
   */
  function mood(): string {
    const me = players.cohost;
    const them = players.creator;
    const last = history[history.length - 1];
    const lostFights = history.slice(-2).filter((h) => h.fought && h.winner === 'creator').length;
    if (hasRoom('cohost') && me.budget < deck.budget * 0.15) return 'nearly broke with holes in your lineup, and bluffing hard so the creator does not notice';
    if (lostFights === 2) return 'rattled: you lost the last two fights and you are getting petty about it';
    if (last?.fought && last.winner === 'creator') return 'stung: you wanted that last one and they took it';
    if (last?.winner === 'cohost' && last.price <= deck.budget * 0.08) return 'insufferably smug about the bargain you just got';
    if (last?.fought && last.winner === 'cohost') return 'triumphant, and a little worried about what you just paid';
    if (them.lineup.length > me.lineup.length + 1) return 'behind and defensive: their lineup is filling up faster than yours';
    if (me.lineup.length > them.lineup.length + 1) return 'cocky: your lineup is ahead and you want them to know it';
    return 'hungry: you want the next good one';
  }

  /** How the cohost should sound right now, from its temper. */
  function delivery(): string {
    const t = Math.round(tilt);
    if (t <= 2) return 'How you sound right now: loose, laughing, cocky.';
    if (t <= 5) return 'How you sound right now: irritated and clipped. Less joking, more edge.';
    if (t <= 8) return 'How you sound right now: heated. Louder, swearing more, taking it personally.';
    return 'How you sound right now: full tilt. Yelling, blaming the deck, the producer and the lag, threatening to quit.';
  }

  /** The numbers the cohost needs to play well, marked as not for saying aloud. */
  const privately = () => `For your eyes only, never say these numbers: ${standing()}`;

  function reveal() {
    advanceWhenQuiet = false;
    index += 1;
    const item = sealed[index];
    if (!item || (!hasRoom('creator') && !hasRoom('cohost'))) return finish();
    current = item;
    highBid = null;
    undoStack = [];
    phase = 'bidding';
    goingOnce = heckled = false;
    tilt = Math.max(0, tilt - 0.5); // tempers cool a little between items
    revealedAt = lastMoveAt = Date.now();
    const blurb = item.blurb ? ` ${item.blurb}` : '';
    set.announce(`Item ${index + 1} of ${sealed.length}: ${item.name}.${blurb} Bidding is open.`);

    // With room in only one lineup there is nothing to bid against.
    const full = (['creator', 'cohost'] as const).find((p) => !hasRoom(p));
    if (full) {
      set.announce(`${name(full)}${full === 'creator' ? 'r' : "'s"} lineup is full, so this one goes straight across.`);
      set.cue(`The item on the block is ${item.name}.${blurb} ${full === 'cohost' ? 'Your lineup is full, so the creator gets it' : "The creator's lineup is full, so you get it"} for the opening bid. Do not bid.`);
      openingBid(other(full));
      return;
    }
    set.cue(
      `The item on the block is ${item.name}.${blurb} No bids yet. ${privately()} Your mood: ${mood()}. ${delivery()} ` +
        (canBid('cohost')
          ? 'Give your gut reaction as a player, in a few words: you want it for your lineup, you would not take it for free, or you want to bait the creator into overpaying. If you want it, bid now with place_bid.'
          : 'You have no money left, so you cannot bid. Give your gut reaction in a few words: jealous, or glad to watch them waste money.'),
      true,
    );
    set.publish();
  }

  /** Nobody bid: the producer puts the opening bid on one player. They take turns being that player. */
  function openingBid(forcedOn?: Player) {
    if (phase !== 'bidding' || !current || highBid) return;
    let by = forcedOn;
    if (!by) {
      by = hasRoom(opener) ? opener : other(opener);
      opener = other(by);
    }
    const amount = Math.min(1, players[by].budget); // a player with nothing left gets it for nothing
    undoStack.push(highBid);
    highBid = { by, amount, forced: true };
    lastMoveAt = Date.now();
    goingOnce = heckled = false;
    set.announce(`No bids. The opening bid of $${amount} goes to ${by === 'creator' ? 'you' : cohostName}.`);
    const rival = other(by);
    if (!canBid(rival) || players[rival].budget <= amount) return sell();
    set.cue(
      by === 'cohost'
        ? `Nobody bid on ${current.name}, so the producer put the $${amount} opening bid on you. It is yours unless the creator outbids you.`
        : `Nobody bid on ${current.name}, so the producer put the $${amount} opening bid on the creator. Beat it with place_bid if you want it or want them to pay more, or let them have it with let_it_go. A few words.`,
      by === 'creator',
    );
    set.publish();
  }

  function bid(by: Player, amount: number, source: Source): Result {
    if (phase !== 'bidding' || !current) return { ok: false, reason: 'Bidding is not open right now.' };
    if (!Number.isInteger(amount) || amount < 1) return { ok: false, reason: 'A bid must be a whole number of dollars.' };
    if (!canBid(by)) return { ok: false, reason: `No bid possible: ${whyNot(by)}.` };
    if (highBid && amount <= highBid.amount) return { ok: false, reason: `The bid must beat the high bid of $${highBid.amount}.` };
    if (amount > players[by].budget) return { ok: false, reason: `That is more than the $${players[by].budget} left.` };

    undoStack.push(highBid);
    highBid = { by, amount };
    lastMoveAt = Date.now();
    goingOnce = heckled = false;
    set.announce(`${name(by)} bid${by === 'creator' ? '' : 's'} $${amount}.`);

    const rival = other(by);
    if (!canBid(rival) || players[rival].budget <= amount) {
      if (canBid(rival)) set.announce(`${name(rival)} can't beat that.`);
      sell();
      return { ok: true, result: `Nobody can beat $${amount}, so it is SOLD to ${toCohost(by)}. ${standing()}` };
    }
    if (by === 'creator') {
      // A spoken bid already has the cohost composing a reply; a hand-made one needs a cue.
      set.cue(
        `The creator's bid of $${amount} on ${current.name} is confirmed and is now the high bid. For your eyes only: you have $${players.cohost.budget} left. Beat it with place_bid, or let them have it with let_it_go. Do not repeat the numbers; say what you think of them wanting it.`,
        source === 'hand',
      );
    }
    set.publish();
    return { ok: true, result: `The bid of $${amount} is the high bid.` };
  }

  /** The player who is behind lets the other have the item at the standing bid. */
  function letGo(by: Player): Result {
    if (phase !== 'bidding' || !current) return { ok: false, reason: 'Bidding is not open right now.' };
    if (!highBid) return { ok: false, reason: 'There is no passing in this game and nobody has bid yet. Bid, or the producer will put the $1 opening bid on one of you.' };
    if (highBid.by === by) return { ok: false, reason: 'You hold the high bid, so there is nothing to let go.' };
    set.announce(`${name(by)} let${by === 'creator' ? '' : 's'} it go.`);
    sell();
    return { ok: true, result: `${current.name} is SOLD to ${toCohost(other(by))} for $${lastResult?.price}. ${standing()}` };
  }

  function sell() {
    if (!current || !highBid) return;
    const { by, amount } = highBid;
    players[by].budget -= amount;
    players[by].lineup.push({ item: current, price: amount });
    lastResult = { item: current, winner: by, price: amount };
    const fought = undoStack.length >= 3;
    history.push({ winner: by, fought, price: amount });
    // What the sale means to the cohost: this moves its temper and tells it what to feel, not what to say.
    let beat: string;
    if (by === 'cohost') {
      if (highBid.forced) (tilt += 2), (beat = 'You got stuck with it and you did not want it. Be disgusted, and blame them.');
      else if (fought) (tilt -= 2), (beat = 'You won the fight. Be loud. Rub it in their face.');
      else (tilt -= 1), (beat = 'You got it without a fight. Laugh at them for letting you have it.');
    } else if (highBid.forced) (tilt -= 1), (beat = 'They got stuck with junk. Laugh at them, properly.');
    else if (fought) (tilt += 3), (beat = 'They took it from you after a fight. You are pissed, and it is personal.');
    else (tilt += 1), (beat = 'They got it and you let them. Tell them it was a garbage pick anyway, and sound like you only half believe it.');
    tilt = Math.max(0, Math.min(10, tilt));
    highBid = null;
    phase = 'sold';
    advanceWhenQuiet = true;
    set.announce(`SOLD: ${current.name} to ${by === 'creator' ? 'you' : cohostName} for $${amount}.`);
    set.cue(
      `${current.name} went to ${toCohost(by)} for $${amount}. ${privately()} ${beat} ${delivery()} They can already see the price and who got it, so say neither: just the feeling, aimed at them, in a few words. The next item has not been revealed yet, so do not bid.`,
      !inCohostMove,
    );
    set.publish();
  }

  function finish() {
    phase = 'finished';
    current = null;
    highBid = null;
    advanceWhenQuiet = false;
    set.announce("That's the auction. Viewers: whose lineup wins?");
    set.cue(
      `The auction is over. Your lineup: ${lineupText('cohost')}. The creator's lineup: ${lineupText('creator')}. Make your closing case in two sentences for why yours is ${deck.goal}. Viewers pick the winner in the comments.`,
      true,
    );
    set.publish();
  }

  /** Put the creator's spoken bid on the board, or say on screen why it does not count. */
  function creatorBids(amount: number) {
    // The same sentence arrives several times as it is transcribed; a bid already counted is not news.
    if (highBid && amount <= highBid.amount) return;
    const result = bid('creator', amount, 'voice');
    const key = `${index}:${amount}`;
    if (!result.ok && key !== lastRejected) {
      lastRejected = key;
      set.announce(`Your $${amount} doesn't count. ${result.reason}`);
    }
  }

  /**
   * A line that mentions money but is not plainly a bid goes to the referee
   * before anything is put on the board. The check waits for the sentence to
   * settle, and is dropped if the creator says more or the item moves on.
   */
  function askReferee(line: string) {
    const check = ++judging;
    const item = index;
    const stale = () => check !== judging || item !== index || phase !== 'bidding' || !current;
    setTimeout(() => {
      if (stale() || !current) return;
      const situation =
        `Item up for auction: ${current.name}. ` +
        (highBid ? `High bid: $${highBid.amount}, held by ${highBid.by === 'creator' ? 'the creator' : `the cohost (${cohostName})`}. ` : 'No bids yet. ') +
        `The creator has $${players.creator.budget} left; the cohost has $${players.cohost.budget} left.`;
      void set.judgeBid(line, situation).then((amount) => {
        if (amount !== null && !stale()) creatorBids(amount);
      });
    }, SETTLE_BEFORE_JUDGING);
  }

  /** Close the bidding now, whatever state it is in. */
  function closeBidding() {
    if (phase !== 'bidding') return;
    if (!highBid) openingBid();
    if (phase === 'bidding') sell();
  }

  const state = (): AuctionState => ({
    format: 'blind-auction',
    title: deck.title,
    goal: deck.goal,
    phase,
    itemNumber: index + 1,
    itemCount: sealed.length,
    slots: deck.slots,
    current,
    highBid,
    players,
    lastResult,
  });

  return {
    rules: [
      `You are playing BLIND AUCTION LINEUP against the creator: "${deck.title}".`,
      `- Goal: build ${deck.goal}. Viewers decide the winner afterwards.`,
      `- You each start with $${deck.budget} and have ${deck.slots} slots. There are ${sealed.length} items, revealed one at a time in a random order. Neither of you knows what is coming next, so you both have to budget blind.`,
      '- Bidding is open and out loud. A bid is whole dollars, must beat the current high bid, and must fit the money you have left. If you are outbid you can bid again.',
      '- There is NO passing. Every item goes to one of you. If nobody bids, the producer puts a $1 opening bid on one of you, taking turns, and that player is stuck with the item unless the other outbids them. So junk can land in your lineup: if you do not want something, make sure the creator ends up holding the bid.',
      '- Bidding on an item ends when the player who is behind lets it go, cannot beat the bid, or stays silent.',
      '- Money left over at the end is worth nothing. A slot wasted on junk is a hole in your lineup.',
      '- Letting the creator take something good for a low price is how you lose. If their bid is cheap, raise it, even if only to make them pay more.',
      'YOUR ROLE: you are a PLAYER, sitting across the table from the creator, and you badly want to beat them. You are not the host, the auctioneer or the commentator.',
      '- The producer and the on-screen board announce every item, bid, price, budget and sale. Viewers can already see all of it. So never say what just happened: do not announce or repeat bids, prices, budgets, slot counts, item numbers or who won. Never explain the rules, never recap, never ask the creator what they are going to do.',
      '- What you do say is how you FEEL and what you WANT: that you need this one, that their pick is trash, that they are about to regret that price, that your lineup beats theirs. Talk about your lineup as yours. Brag about it, defend its weak spots, hold grudges about the ones they took from you.',
      '- Each producer message gives you a mood. Play it. Your mood should swing with the game.',
      '- Each producer message also says how you sound right now. Your temper builds when you lose and cools when you win; let it show in your voice.',
      '- Short. Often a few words, a laugh or a groan is the whole reply. Never more than one sentence during bidding.',
      'A separate PRODUCER runs the game. Messages starting "PRODUCER:" are from the producer, not the creator. They are the true state of the game. Never read them aloud or mention them; just act on them. If what you heard and what the producer says differ, the producer is right.',
      'To bid you MUST call place_bid: saying a number out loud does not count. To let the creator have an item they are winning, call let_it_go. You can talk and act in the same turn.',
      'Always say "lineup", never "roster".',
      "Play to win and make it a show: trash-talk the creator's bids, bluff, drive the price up on things they obviously want, gloat when you steal one and sulk when you lose one.",
    ].join('\n'),

    tools: [
      {
        name: 'place_bid',
        description: 'Bid on the item currently up for auction. The amount is your total bid in whole dollars, not the raise.',
        parameters: { type: 'object', properties: { amount: { type: 'number', description: 'Your bid in whole dollars' } }, required: ['amount'] },
      },
      {
        name: 'let_it_go',
        description: 'Stop bidding and let the creator have the current item at their bid. Only possible while the creator holds the high bid.',
        parameters: { type: 'object', properties: {} },
      },
    ],

    start() {
      set.announce(`${deck.title}. $${deck.budget} each, ${deck.slots} slots, ${sealed.length} items. Nobody knows what's coming, and nobody gets to pass.`);
      set.cue('The game starts now. Open with one short line of trash talk aimed at the creator. Do not explain the game or mention the budget. No item has been revealed yet, so do not bid.', true);
      advanceWhenQuiet = true;
      set.publish();
    },

    onCreatorSaid(text, startedAt) {
      // A line the creator began before this item was revealed is about the last one.
      if (phase !== 'bidding' || startedAt < revealedAt) return;
      const move = readSpokenMove(text);
      if (!move) return;
      if (move.kind === 'let-go') {
        if (highBid?.by === 'cohost') letGo('creator');
        else if (!highBid && noPassingSaid !== index) {
          // Trying to pass with no bids just brings the opening bid forward.
          noPassingSaid = index;
          set.announce('No passing in this game.');
          openingBid();
        }
        return;
      }
      if (move.sure) {
        judging += 1; // a plain bid overrides any check still pending on an earlier, vaguer version of the line
        creatorBids(move.amount);
      } else askReferee(text);
    },

    onCohostMove(move, args) {
      inCohostMove = true;
      try {
        const result = move === 'place_bid' ? bid('cohost', Number(args.amount), 'cohost') : move === 'let_it_go' ? letGo('cohost') : ({ ok: false, reason: 'No such move.' } as Result);
        return result.ok ? result : { ...result, state: `${highBid ? `High bid is $${highBid.amount} by ${toCohost(highBid.by)}.` : 'No bids yet.'} ${standing()}` };
      } finally {
        inCohostMove = false;
      }
    },

    onAction(action: GameAction) {
      switch (action.kind) {
        case 'bid': {
          const result = bid('creator', action.amount, 'hand');
          if (!result.ok) set.announce(`Your $${action.amount} doesn't count. ${result.reason}`);
          break;
        }
        case 'let-go': {
          const result = letGo('creator');
          if (!result.ok) set.announce(result.reason);
          break;
        }
        case 'undo': {
          if (phase !== 'bidding' || undoStack.length === 0) break;
          highBid = undoStack.pop() ?? null;
          lastMoveAt = Date.now();
          goingOnce = false;
          const now = highBid ? `The high bid is back to $${highBid.amount}` : 'There are no bids';
          set.announce(`Correction: the last bid is withdrawn. ${now}${highBid ? ` (${highBid.by === 'creator' ? 'yours' : cohostName}).` : '.'}`);
          set.cue(`Correction: the last bid was a mistake and is withdrawn. ${now}${highBid ? ` by ${toCohost(highBid.by)}` : ''}. ${standing()}`);
          set.publish();
          break;
        }
        case 'sold':
          closeBidding();
          break;
        case 'next':
          // Nothing is skipped: moving on mid-item closes the bidding first.
          if (phase === 'bidding') closeBidding();
          else if (phase !== 'finished') reveal();
          break;
      }
    },

    tick() {
      const quiet = set.quietFor();
      const pace = set.pace();
      if (advanceWhenQuiet && quiet >= PAUSE_BEFORE_NEXT_ITEM * pace) return reveal();
      if (phase !== 'bidding' || !current) return;
      const idle = Math.min(quiet, Date.now() - lastMoveAt);
      if (!highBid) {
        if (idle >= OPENING_BID_AFTER * pace) openingBid();
      } else if (idle < GOING_ONCE_AFTER * pace) {
        goingOnce = false;
        // While the creator sits on the cohost's bid, the cohost does not wait politely.
        if (!heckled && highBid.by === 'cohost' && idle >= HECKLE_AFTER * pace) {
          heckled = true;
          set.cue(`The creator has gone quiet on your bid for ${current.name}. Needle them for stalling, in two to five words. ${delivery()}`, true);
        }
      } else if (!goingOnce) {
        goingOnce = true;
        set.announce(`$${highBid.amount} to ${highBid.by === 'creator' ? 'you' : cohostName}. Going once…`);
      } else if (idle >= (GOING_ONCE_AFTER + SOLD_AFTER_GOING_ONCE) * pace) sell();
    },

    state,
  };
}
