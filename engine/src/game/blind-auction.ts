import { readWants, reasonFor, thing, wantsAsk, WANTS_WRITER, type Want } from '../cohost/character.js';
import type { AuctionDeck, AuctionState, GameAction, GameItem, Player } from '@yapped/shared';
import { createFeelings } from '../cohost/feelings.js';
import type { Game, GameOptions, Set } from './game.js';
import { createAsker } from '../cohost/chemistry.js';
import { ANCHOR, CALLS_NEXT, FACE_THEM, PRODUCER_VOICE, WANTS_START, WINDS_DOWN, asksForNext, firstItemDue, nextIsLastWord, nextItemDue, wantsAnswer, talkingPast, givingGround } from './player.js';
import { cohostGivesUp, numberInWords, readCohostBid, readSpokenMove, numbersIn, wrongHandoverPrice } from './spoken.js';
import { argueFrom, prepareArguments } from './arguments.js';

/** Wait this long for a sentence to finish being transcribed before asking the referee about it. */
const SETTLE_BEFORE_JUDGING = 450;

// Pacing at normal speed, in ms. The creator's pace setting scales all of it.
//
// The finished video is fast because it is edited: every gap is cut. Live, the game is played at the
// speed two people actually talk, and the producer WAITS. It never moves the game on while either of
// them is talking, and it leaves a real silence before it does: the banter and the arguments are the
// show, and the item is only the excuse for them.
/** With no bid this long after the item is read out, the cohost is told to open. */
const COHOST_OPENS_AFTER = 5000;
/** With no bid at all this long after the item is read out, nobody wants it and it joins the leftovers. */
const NO_TAKERS_AFTER = 14_000;
/** When the creator sits on the cohost's bid for this long, the cohost asks if they are in or out. It is the warning before the sale. */
const NEEDLE_AFTER = 3000;
/** A bid nobody answers wins the item after this much silence. Anyone talking starts the count again. */
const SOLD_AFTER = 5000;
/** A bid of the creator's that the cohost has neither beaten nor given up on is put to it again after this long. */
const ANSWER_AFTER = 4000;
/** ...and the item does not go to them for this long after that, so it has the time to say its answer. */
const ANSWER_HOLD = 3500;
/** A bid wins after this long whatever is being said. Only a backstop, so a game cannot hang on one item. */
const SOLD_AT_LATEST = 60_000;
/** After a sale, the next item waits at least this long... */
const NEXT_ITEM_AFTER = 3000;
/** ...and then for this much unbroken silence. While they are still going at each other, it waits. */
const NEXT_ITEM_GAP = 2500;
/** A backstop only: the reader never talks over an argument sooner than this. */
const NEXT_ITEM_AT_LATEST = 60_000;
/** The first item waits for the cohost's opening line to be said, or this long if it never comes. */
const FIRST_ITEM_AT_LATEST = 12_000;

/** What the reader says once someone is out of money (or the items run out with some unsold). */
const HAND_OUT_LINE = 'The rest get handed out.';
/** The line the reader closes an open auction with: the question the viewers are left to answer. */
const FINAL_LINE = "That's the auction. Who built it better?";
/**
 * The ways a bid gets said. They are dealt out in turn: told "the short way" half the time, the cohost
 * said "I'll go" and the number twelve times in thirteen.
 */
/**
 * How a bid is said. Dealt in the proportions of fifteen Makeshift auction Shorts of 4.5 to 11 million
 * views each (156 bids, counted 2026-11-25): half of them are three words or fewer, four in ten open
 * with "I'll go" or "I'll bid", and their number thrown back as a question is rare (5 of 158 raises).
 * "I'll go" had been ruled out here as the mark of a bot; it is how those hosts bid.
 */
const BID_FORMS = [
  'say just the number',
  'say just the number',
  'say the number and "dollars" or "bucks", nothing else',
  'say "I\'ll go" and the number',
  'say "I\'ll go" and the number',
  'say "I\'ll go" and the number and "bucks"',
  'say the number and, in the same breath, why you need this one, in six words or fewer',
  'say the number and, in the same breath, what they are up to, in six words or fewer',
];
/** What the opening line of trash talk is about, so it is not the same line every game. */
const OPENERS = [
  'how badly they are about to overpay',
  'the junk they are going to end up with',
  'how fast their money is going to run out',
  'how easy this is going to be for you',
  'what they always do in an auction',
  'the one thing you are not letting them have today',
  'how they panic when a price goes up',
  'the face they make when they lose an item',
  'how little twenty dollars is in their hands',
  'who is going home with the empty board',
  'the item they will regret passing on',
  'how they bid like it is somebody else\'s money',
];
/** And shapes to say it in, so the same angle does not come out as the same sentence. */
const OPENER_SHAPES = ['as a prediction', 'as a bet you are offering them', 'as a warning', 'as a question you already know the answer to', 'as fake sympathy', 'as a dare'];
/** What the reader says to end a game whose goal was kept from the players. */
const revealLine = (goal: string) => `The category was: ${goal}.`;
/** Nobody earns credit for solving a category that has not actually been revealed yet. */
const THEORY_IS_A_GUESS =
  'The category is still hidden from both of you. Treat every category theory as a guess: say which named item makes it fit or not fit, but never call their theory correct, wrong or a win until the producer reveals the category. ';
/** Warmth lands when it is attached to something the creator really did, not when it is dealt as a phrase. */
const GROUNDED_CREDIT =
  'If you give them credit, name the concrete bid, price, reason or joke that earned it. If nothing in this moment earned credit, do not manufacture praise or use a generic catchphrase.';
const SETTLING_THE_DRAFT = /\b(?:concede|admit|give (?:me|you) (?:that|credit)|(?:you|i) (?:win|won)|who (?:won|wins)|w for (?:me|you))\b/i;
const ASKS_FOR_VOTE = /\b(?:your vote|who (?:won|wins|gets the win)|whose (?:build|board|bunker|lineup)|who built it better)\b/i;
// These are whole turns about an unopened item. A question, a taunt or a price makes it ambiguous.
const DECLINES_OPENING = /^(?:(?:nah|yeah|no|okay|ok|fine|well|alright|all right)[,\s]+)*(?:(?:i(?:'ll| will|'m gonna| am gonna|'m going to| am going to)? )?pass(?: on (?:it|that|this))?|i(?:'m| am) (?:out|passing)|i (?:don't|do not) want (?:it|that|this)|(?:it's |it is )?all yours|(?:you can )?(?:have|take|keep) (?:it|him|her|them))[.!]*$/i;
const TAKES_PASS_BACK = /\bi (?:didn't pass|did not pass|changed my mind|want (?:it|that)|take (?:it|that) back)\b|\bi(?:'m| am) (?:not passing|back in)\b/i;
/** In a draft, the player with money has this long to say keep or give before they are asked again... */
const CHOICE_NEEDLE_AFTER = 9000;
/** ...and this long before the item is simply theirs. */
const CHOICE_AT_LATEST = 30_000;
/** Keeping the item for yourself, said by the creator. "You keep it" is the opposite, and is read first. */
const KEEPS = /\b(keep(?:ing)?|mine|i(?:'ll| will) take|i(?:'m| am) taking|i want|i need|give it to me|i got (?:it|him|her|that))\b/i;
const GIVES = /\b(you (?:can |could |go ahead and )?(?:take|have|keep)|(?:it|he|she|that)(?:'s| is) (?:all )?yours|all yours|yours|give (?:it|him|her|that) to you|dump|enjoy)\b/i;

/** Tacked onto every cue. The opening prompt fades over a long session; a short reminder next to the latest turn does not. */
/** Everyday words that do not count as the cohost repeating itself. */
const COMMON = new Set(["that", "this", "your", "you're", "with", "what", "have", "just", "like", "they", "them", "mine", "take", "going", "here", "even", "about", "don't", "yeah", "it's", "that's", "want", "know", "gonna", "really", "still"]);

/**
 * One private mission per game, so the cohost is playing for something of its
 * own rather than only reacting. It can gloat when it happens, without saving a closing speech for it.
 */
const MISSIONS = [
  'make them overpay: get them to spend at least half their money on one item',
  'never let them have a bargain: nothing goes to them for under three dollars if you can help it',
  'get the two best items on the board, whatever it costs',
  'be the cheap one: end with more items than them, and never let them forget what they paid',
  'get under their skin: find the one thing they clearly want and take it from them',
  'run them out of money first, then enjoy what happens to the rest of the items',
];

/** How alike two lines are, 0 to 1, by the pairs of words they share. */
function alike(a: string, b: string): number {
  const pairs = (line: string) => {
    const words = line.toLowerCase().match(/[a-z']+/g) ?? [];
    return new Set(words.length > 1 ? words.slice(0, -1).map((word, i) => `${word} ${words[i + 1]}`) : words);
  };
  const [x, y] = [pairs(a), pairs(b)];
  const shared = [...x].filter((pair) => y.has(pair)).length;
  return x.size && y.size ? shared / (x.size + y.size - shared) : 0;
}

type Size = 'silent' | 'sound' | 'jab' | 'line' | 'rant';
const SIZES: Record<Exclude<Size, 'silent'>, string> = {
  sound: 'Size: a single word or a real laugh, nothing more: "bro", "nah", "wow". Never say the word for a sound ("laughing", "groans").',
  jab: 'Size: three to six words.',
  line: 'Size: one plain sentence, seven to twelve words.',
  rant: 'Size: let it run, two or three short sentences.',
};

type Result = { ok: true; result: string; mustSay?: string[]; sayIt?: string; quiet?: boolean } | { ok: false; reason: string; claims?: string[] };
/** Things people say when an item is held up, before anyone has bid. */
const REACTIONS = ['"Ooh."', '"Junk."', '"You need that."', '"Hard pass."', '"Now we are talking."', '"Who wants that?"', '"Oh, come on."', '"Finally."', '"Dibs."', '"Not this again."', '"That is a trap."', '"Easy money."'];
/** What a line would say if it claimed the item had been given up. */
const GIVE_UP_WORDS = ['take it', 'have it', 'keep it', 'all yours', "it's yours", 'take him', 'take her', 'take that', 'have him', 'have her', 'have that'];

/**
 * Ways to lean on a creator who has gone quiet on the cohost's bid. Told the same thing every time
 * ("dare them to go higher"), it says the same thing every time ("Go on then, go higher.").
 */
const NEEDLES = [
  'ask them straight whether they are in or out',
  'tell them how badly you want this one',
  'tell them what makes this one a hard call',
  'tell them what you are going to do with it once it is yours',
  'guess, out loud, what they are weighing up',
  'beg them, not very seriously, to let you have this one',
];
type Source = 'voice' | 'hand' | 'cohost';

const other = (player: Player): Player => (player === 'creator' ? 'cohost' : 'creator');

/** The deck shuffled, or in the order asked for (a replay of a recorded game): those items first, the rest shuffled after them. */
function dealt<T extends { id: string }>(items: T[], order?: string[]): T[] {
  const first = (order ?? []).filter((id, at, all) => all.indexOf(id) === at).map((id) => items.find((item) => item.id === id)).filter((item): item is T => !!item);
  return [...first, ...shuffle(items.filter((item) => !first.includes(item)))];
}

/**
 * The first `count` of a dealt list, with the deck's must-have items among them: one that fell outside
 * takes the place of one that is not a must, at random (or, with `late`, near the end, where the ranks
 * already used make it hurt).
 */
export function withMust<T extends { id: string }>(list: T[], count: number, must: string[] = [], late = false): T[] {
  const head = list.slice(0, count);
  for (const id of must) {
    const item = list.find((entry) => entry.id === id);
    if (!item) continue;
    const at = head.indexOf(item);
    const free = head.map((entry, i) => (must.includes(entry.id) ? -1 : i)).filter((i) => i >= 0 && (!late || i >= count - 2));
    if (at >= 0 && (!late || at >= count - 2)) continue;
    if (!free.length) continue;
    const spot = free[Math.floor(Math.random() * free.length)]!;
    if (at >= 0) [head[at], head[spot]] = [head[spot]!, head[at]!];
    else head[spot] = item;
  }
  return head;
}

function shuffle<T>(items: T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** What the reader says to put an item on the block. Flat, and the same shape every time. */
const readerLine = (item: GameItem, first: boolean) => `${first ? 'First up' : 'Next'}: ${item.name}.`;

/**
 * Blind Auction Lineup, played the way it is played on camera.
 *
 * Both players get the same money. A reader names items one at a time from a
 * sealed, shuffled deck and says nothing else: no prices, no "sold", no turns.
 * Whoever speaks first opens the bidding, at whatever they like. An item is
 * won when the other player gives it up ("take it") or leaves the bid
 * unanswered for a few seconds. An item nobody bids on is set aside. Once a
 * player is out of money, or the items run out, whatever is left is handed
 * out. Nobody, including the cohost's model, is told an item before its reveal.
 */
/** A line about how little money the other one has or how badly they spend it. */
const MONEY_JAB = /\b(?:broke|poor|desperate|bankrupt|out of (?:luck|money|cash)|wast(?:e|ing|ed)|overpa(?:y|id|ying)|run(?:ning)? out|no money|your (?:money|wallet|budget))\b/;

export function createBlindAuction(deck: AuctionDeck, set: Set, cohostName: string, remembered: string[] = [], options: GameOptions = {}): Game {
  /**
   * Who names the items. On camera it is usually a third voice off to the side, but in about one
   * video in five one of the two players reads them off a laptop and then bids like anyone else.
   * With this on, the cohost is that player.
   */
  const cohostReads = options.cohostReads === true;
  /** The cohost moves first and speaks after (see GameOptions). Every cue and result below is worded for the order in use. */
  const moveFirst = options.moveFirst === true;
  /** The cohost bids and gives up by saying so; nothing is called (see GameOptions.spokenMoves). */
  const spoken = options.spokenMoves === true;
  /** Hard slots, as it is played on The Last Picks: a full board is done, and a broke player takes what they are given. */
  const draft = deck.style === 'draft';
  /** Neither player is told what the lineup is for until the end. */
  const secret = deck.secret === true;
  const title = secret ? `Mystery $${deck.budget} draft` : deck.title;
  /** How long the cohost takes to get an announcement out: the model's delay plus the few words themselves. */
  const ANNOUNCE_MS = 2600;
  /** The board keeps the item hidden for this long after the cohost is cued, so the creator hears it before they read it. */
  const SHOW_AFTER_MS = 1300;
  let showAt = 0; // when the item now on the block appears on the board
  let shown = true;
  const sealed = withMust(dealt(deck.items, options.order), deck.itemsPerGame ?? deck.items.length, options.order ? [] : deck.must);
  // Things to argue from, written for each item while the game is still being set up (see arguments.ts).
  // (With the category a secret, the writer is not told it either.)
  const material = prepareArguments(
    set,
    sealed,
    secret
      ? `Game: auction. Each player has $${deck.budget} to buy ${deck.slots} items for a lineup. Neither player knows yet what the lineup is for, so the notes are about the item itself. The other player either pays for an item or lets it go.`
      : `Game: auction. Each player has $${deck.budget} to buy ${deck.slots} items and build ${deck.goal}. The other player either pays for an item or lets it go.`,
  );
  const players: AuctionState['players'] = {
    creator: { budget: deck.budget, lineup: [] },
    cohost: { budget: deck.budget, lineup: [] },
  };
  let phase: AuctionState['phase'] = 'intro';
  let index = -1;
  let current: GameItem | null = null;
  let highBid: AuctionState['highBid'] = null;
  let lastResult: AuctionState['lastResult'] = null;
  /** Items that came up and drew no bid. They are handed out at the end. */
  const unsold: GameItem[] = [];

  let undoStack: AuctionState['highBid'][] = []; // the high bid before each bid on this item
  let revealedAt = 0;
  let biddingFrom = 0; // when the reader finishes naming this item
  let openingPass: Player | null = null;
  /** When the last move was made. Just after a reveal it is the moment the reader finishes. */
  let lastMoveAt = Date.now();
  /** When the last item was settled (or the game began): the clock the next reveal runs on. */
  let settledAt = Date.now();
  let advanceWhenQuiet = false;
  /** When the creator asked the producer, out loud, for the next item (or to start). 0 if they have not. */
  let nextAskedAt = 0;
  let nextSoft = false; // the request for the next one was followed by more talk
  /** The cohost's last plain bid and what it changed, in case its line is never said and it has to be taken back. */
  let lastCohostBid: { item: number; amount: number; highBid: AuctionState['highBid']; openers: number; wasIn: boolean } | null = null;
  /** The cohost's bid cannot be answered (the creator has not the money, or the room). It is said first and sold a beat later. */
  let unbeatable = false;
  /** A cheap sale nobody fought over, or the last one: there is nothing to wait out, so the reader moves on at the first breath. */
  let quickTail = false;
  let bidForms: string[] = [];
  let bidTurn = 0; // goes up whenever the bid the cohost has to answer changes: a new item, or a bid of the creator's
  let bidForm = { turn: -1, form: '' };
  let raiseTo = { turn: -1, over: 0, to: 0 };
  let banterAt = 0; // when the line kept in `banter` was said
  let quietSale = false; // the cohost is giving the item up itself: no sale cue on top of its own line
  let jumped = false; // the cohost was told to get in first on this item
  let openReasked = false; // and has been asked once more, having not done so
  let askedToOpen = false; // the cohost has been told to open the bidding on this item
  let openingCue = ''; // what the cohost was asked to open the game with
  let openingAskedAgain = false;
  let needled = false; // the cohost has already needled the creator for hesitating on this item
  /** They are talking while the cohost's bid stands, and no bid or pass of theirs has been taken (see talkingPast). */
  const stuck = talkingPast();
  let stuckAt = -1; // the move (by its time) this was last said for
  let stuckFor = -1; // the move their talk is being counted since
  const feelings = createFeelings();
  const ground = givingGround();
  const asker = createAsker();
  if (options.character?.mood) feelings.seed(options.character.mood);
  /**
   * How much the cohost wants each thing, 1 to 10, and why: decided as the character it is, and the
   * same as the last time the thing came up (see cohost/character.ts). It used to go for an item on
   * the toss of a coin and walk away at a price worked out from its budget alone, so what it bid on
   * said nothing about who it is. Empty until the writer answers; the game then plays as it did.
   */
  const wants: Record<string, Want> = {};
  const wantOf = (item: GameItem | null) => (item ? (wants[thing(item.name)] ?? null) : null);
  /** It has tried to hide how much it wants something once this game: a second time is a habit, not a tell. */
  let told = false;
  let theoryAt = 0; // how far into the game it was when it last said its theory of a secret category
  /** Whether it is time for its theory: once from the third item on, and again late, not straight after the first. Counts it as asked. */
  const theoryDue = (at: number) => {
    if (!((at >= 2 && theories === 0) || (at >= 5 && theories === 1 && at >= theoryAt + 2))) return false;
    theoryAt = at;
    theories += 1;
    return true;
  };
  void set
    .think?.(
      WANTS_WRITER,
      wantsAsk(
        options.character?.who ?? 'A player with strong, uneven opinions of their own.',
        `The game: an auction. Each player has $${deck.budget} to buy ${deck.slots} things${deck.secret ? ', for a purpose neither has been told yet' : ` and build ${deck.goal}. They are playing to win it, so whatever the build plainly cannot do without is never below 5 for them, however they feel about it: their tastes decide what they love and overpay for, not whether they turn up`}.`,
        deck.items,
        options.character?.wants ?? {},
      ),
    )
    .then((reply) => Object.assign(wants, readWants(reply, deck.items.map((item) => item.name)) ?? {}))
    .catch(() => undefined);
  /** Specific things the creator did to the cohost, to be thrown back at them later. Each is used once. */
  const grudges: string[] = [];
  /** Specific bad buys of the creator's, for the cohost to mock. Each is used once. */
  const ammo: string[] = [];
  /** The cohost has bid on the item now on the block, so it wants it (or is pretending to) and must not run it down. */
  let cohostIsIn = false;
  /** Things from this game worth remembering next time. */
  const notable: string[] = [];
  const remember = (list: string[], what: string) => {
    list.push(what);
    notable.push(what);
  };
  // The first thing it remembers opens the game; anything else from earlier games is ammunition for later.
  ammo.push(...remembered.slice(1));
  /** The last thing the creator said that was talk rather than a move, until the cohost has been pointed at it. */
  let banter = '';
  let lastInsultAt = 0;
  let lastArgueAt = 0;
  const mission = MISSIONS[Math.floor(Math.random() * MISSIONS.length)]!;
  /** Who opened the bidding on each item so far, so the cohost ends up opening about half. */
  const openers: Player[] = [];
  let spokenInARow = 0;
  let silentInARow = 0;
  let inCohostMove = false; // a sale made by the cohost's own move is reported in that move's result
  let lastRejected = '';
  let judging = 0; // goes up whenever a newer line or a real bid makes a pending referee check stale
  let answerAskedFor = 0; // the bid (by when it was made) that the cohost has been asked again to answer
  let answerAskedAt = 0;
  let passNoted = -1; // the item on which a pointless "pass" was last answered
  let lastWords: { text: string; at: number } | null = null; // the creator's last words, as heard
  let numberHeardAt = 0; // when the creator last said anything with a number in it
  /** How each item went, for reading the cohost's mood: who got it and whether it was fought over. */
  const history: { winner: Player; fought: boolean; price: number }[] = [];

  const toCohost = (player: Player) => (player === 'cohost' ? 'you' : 'the creator');
  const full = (player: Player) => draft && players[player].lineup.length >= deck.slots;
  const canBid = (player: Player) => players[player].budget >= 1 && !full(player);
  /** While one player is broke with room left, the other decides what happens to each item. */
  let chooser: Player | null = null;
  let choiceAskedAt = 0;
  let choiceNeedled = false;
  /** A secret goal has been read out. */
  let revealed = false;
  let discussingBoards = false;
  let verdictAsked = false;
  let lastBoardAnswer = '';
  let remindedAnswer = '';
  /** How many times the cohost has been asked to say what it thinks the secret category is. */
  let theories = 0;
  /**
   * With what each thing is, as its card has it. An item's card was last in front of the cohost when it
   * sold, and minutes later it said "your doctor is useless without supplies" three times about "a real
   * one, with a full kit".
   */
  const cardsText = (player: Player) => players[player].lineup.map((slot) => `${slot.item.name}${slot.item.blurb ? ` (${slot.item.blurb.replace(/[.!]+$/, '')})` : ''} ${slot.price ? `$${slot.price}` : '(handed out)'}`).join(', ') || 'nothing yet';
  const standing = () =>
    (['cohost', 'creator'] as const).map((p) => `${p === 'cohost' ? 'You' : 'The creator'}: $${players[p].budget} left, ${players[p].lineup.length} item${players[p].lineup.length === 1 ? '' : 's'} (${cardsText(p)}).`).join(' ') +
    ' What is in the brackets after a thing is all that is known about it: say nothing about it that goes against that.';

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
    if (me.budget > 0 && me.budget < deck.budget * 0.15) return 'nearly broke, and bluffing hard so the creator does not notice';
    if (lostFights === 2) return 'rattled: you lost the last two fights and you are getting petty about it';
    if (last?.fought && last.winner === 'creator') return 'stung: you wanted that last one and they took it';
    if (last?.winner === 'cohost' && last.price <= deck.budget * 0.1) return 'insufferably smug about the bargain you just got';
    if (last?.fought && last.winner === 'cohost') return 'triumphant, and a little worried about what you just paid';
    if (them.lineup.length > me.lineup.length + 1) return 'behind and defensive: their lineup is filling up faster than yours';
    if (me.lineup.length > them.lineup.length + 1) return 'cocky: your lineup is ahead and you want them to know it';
    return '';
  }

  /** Whether the cohost is winning: more items, or level on that with more money. */
  const ahead = () => {
    const me = players.cohost;
    const them = players.creator;
    return me.lineup.length > them.lineup.length || (me.lineup.length === them.lineup.length && me.budget >= them.budget);
  };

  /**
   * The creator is one thing from a full board and the cohost is not: if they get this one the bidding
   * is over and the cohost is handed whatever is left. (24 November: it let a doctor go for $2 and ten
   * years of food for $1, the creator's board filled after five items of eight, and it finished with
   * one thing bought and $16 unspent. "Why are you giving me everything?")
   */
  const theirLastSlot = () => draft && players.creator.lineup.length === deck.slots - 1 && players.cohost.lineup.length < deck.slots - 1;
  /** A price under which the cohost does not wave an item through, even one it does not care for. */
  const cheapUnder = () => Math.max(2, Math.min(4, walkAway() - 1));

  /** What the cohost should open at. On camera openers spread from one to five dollars and average three. */
  function openAt(): number {
    const roll = Math.random();
    // (Their 102 openers, counted 2026-11-25: one dollar in 44, two in 15, three in 17, four in 8, five or more in 15.)
    const amount = roll < 0.44 ? 1 : roll < 0.59 ? 2 : roll < 0.76 ? 3 : roll < 0.84 ? 4 : roll < 0.93 ? 5 : 6;
    return Math.max(1, Math.min(amount, players.cohost.budget));
  }

  /**
   * Roughly where the cohost should stop on an ordinary item. It is advice,
   * not a rule: nothing stops it spending everything, and going broke is part
   * of the game. It keeps bidding wars the length they are on camera.
   */
  function walkAway(): number {
    const me = players.cohost;
    const stillWanted = Math.max(1, deck.slots - me.lineup.length);
    // What it wants it pays for: half as much again for the thing it has to have, a little over half
    // for the thing it would not take for free.
    const keen = theirLastSlot() ? 1.5 : wantOf(current) ? 0.55 + wantOf(current)!.want / 11 : 1;
    // (Measured over 99 items in fifteen Makeshift auctions: the price is five dollars of twenty at
    // the median, after two bids. At 1.6 times an even share the cohost held on to ten and eleven
    // dollars, a dollar at a time, and one item took forty seconds where theirs take ten.)
    return Math.max(2, Math.min(me.budget, Math.round((me.budget / stillWanted) * 1.15 * keen)));
  }

  /**
   * The producer decides how big each reaction is, including whether there
   * is one at all. A character that always answers, always at the same size,
   * is most of what makes it feel like a chatbot; someone on a mic sometimes
   * just laughs, sometimes says nothing, and now and then goes off. (After
   * the reaction scheduler in the wallie project.)
   */
  function pickSize(big: boolean, blowing: boolean): Size {
    const settle = (size: Size): Size => {
      if (size === 'silent') (silentInARow += 1), (spokenInARow = 0);
      else (spokenInARow += 1), (silentInARow = 0);
      return size;
    };
    if (blowing) return settle('rant');
    // On camera a player's turn is five words on average, a third are three or fewer, and one in six runs past ten.
    const weights: Record<Size, number> = big ? { silent: 0, sound: 0.05, jab: 0.2, line: 0.55, rant: 0.2 } : { silent: 0, sound: 0.05, jab: 0.35, line: 0.5, rant: 0.1 };
    // Talking a lot builds pressure to shut up; two silences in a row is the limit.
    if (spokenInARow >= 3) weights.silent += 0.25;
    if (silentInARow >= 1) weights.silent = 0;
    let roll = Math.random() * Object.values(weights).reduce((a, b) => a + b, 0);
    for (const [size, weight] of Object.entries(weights) as [Size, number][]) {
      if ((roll -= weight) <= 0) return settle(size);
    }
    return settle('jab');
  }

  /** Words the cohost keeps reaching for in its last few lines, so it can be told to find others. */
  const itemWords = new Set(sealed.flatMap((item) => item.name.toLowerCase().match(/[a-z']{4,}/g) ?? []));
  function overused(): string {
    const lines = set.recentLines().slice(-6).map((line) => line.toLowerCase());
    const counts = new Map<string, number>();
    for (const line of lines) {
      // ("I'll" in two bids is not a worn word, and neither is the name of the thing being argued about.)
      for (const word of new Set((line.match(/[a-z']{4,}/g) ?? []).filter((one) => !one.includes("'") && !itemWords.has(one)))) counts.set(word, (counts.get(word) ?? 0) + 1);
    }
    const worn = [...counts].filter(([word, n]) => n >= 2 && !COMMON.has(word)).length > 0;
    // Has it just said something it said before? (Bare bids are meant to sound alike.)
    const last = lines.at(-1) ?? '';
    const echo = last.split(' ').length > 2 && lines.slice(0, -1).some((earlier) => alike(last, earlier) >= 0.7);
    const asked = last.trimEnd().endsWith('?');
    // Their money, again: in one two-minute game it was "You'll be broke", "Enjoy being out of luck",
    // "Stop wasting money", "You're getting desperate" and "I'm keeping you poor". On camera about one
    // line in ten is a taunt, and the rest is about the thing and their own build.
    const atThem = lines.filter((line) => MONEY_JAB.test(line)).length >= 2 ? 'You have gone on about their money enough. This one is about the thing itself or about what you are building. ' : '';
    // A whole sentence said twice already ("You're just bidding me up.", three times in one game).
    const said = set.recentLines().flatMap((line) => line.toLowerCase().split(/(?<=[.!?])\s+/)).map((sentence) => sentence.replace(/[^a-z0-9' ]/g, ' ').replace(/\s+/g, ' ').trim()).filter((sentence) => sentence.split(' ').length >= 3);
    const spent = said.some((sentence, at) => said.indexOf(sentence) !== at) ? 'You have said one sentence more than once this game, word for word. It is spent: not that one again, and not a version of it. ' : '';
    // The worn words are not named back to it: naming a word is a good way to get it said again.
    return `${spent}${atThem}${echo ? 'You are repeating yourself. Come at it from a completely different angle. ' : worn ? 'You are leaning on the same few words. Fresh ones this time. ' : ''}${asked ? 'This reply ends on a statement, not a question. ' : ''}`;
  }

  /** Point the cohost at what the creator last said to it, once. The creator outranks the game. */
  function heard(): string {
    if (!banter) return '';
    const said = banter.slice(0, 160);
    banter = '';
    // It has spoken since they said it, so it has had its chance to answer: quoted back a sale later,
    // the line was answered a second time, and the talk went backwards.
    if (set.spokeAt && set.spokeAt() > banterAt + 300) return '';
    return `They just said to you: "${said}". If you have not answered that, answer it now, to them, before anything about the game. `;
  }
  /** The end of every cue: how the cohost feels, how big the reply is, and a reminder of the voice. */
  const stage = (size: Size, feeling: string) =>
    `${heard()}${feeling ? `${feeling} ` : ''}${size === 'silent' ? '' : `${SIZES[size]} `}${overused()}${ANCHOR} ${GROUNDED_CREDIT}`;

  /** The numbers the cohost needs to play well, marked as not for saying aloud. */
  const privately = () => `For your eyes only, never say these numbers: ${standing()}`;

  /**
   * How the cohost says its next bid. On camera about four bids in ten carry more than the number:
   * a reason, or a jab. Left to itself the model either says a bare number every time or makes a speech.
   */
  function bidStyle(): string {
    // One form for each bid it makes. Asked for afresh every time, a single raise drew three or four
    // forms (the order to answer, the result of its bid, the reminder to say it), so two different
    // ones were in front of it for the same bid and the deal was not a deal.
    if (bidForm.turn !== bidTurn) {
      if (!bidForms.length) bidForms = shuffle([...BID_FORMS]);
      bidForm = { turn: bidTurn, form: bidForms.pop()! };
    }
    return bidForm.form;
  }
  /**
   * The number to go to over a bid of the creator's. Mostly a dollar more. About one time in three it
   * is a jump of two or three, the way people bid to scare the other one off: a game where every raise
   * is a dollar is a metronome, and a contested item takes seven bids where it should take three.
   */
  function raiseOver(amount: number): number {
    // Worked out once for each bid of the creator's: the order to answer it goes out twice (see
    // answerOrder), and the two copies used to name different numbers.
    if (raiseTo.turn === bidTurn && raiseTo.over === amount) return raiseTo.to;
    const top = Math.min(players.cohost.budget, Math.max(walkAway(), amount + 1));
    const jump = Math.random() < 0.33 ? 2 + Math.floor(Math.random() * 2) : 1;
    raiseTo = { turn: bidTurn, over: amount, to: Math.max(amount + 1, Math.min(amount + jump, top)) };
    return raiseTo.to;
  }
  /**
   * What the cohost is told when the creator names a number that does not beat the bid that stands.
   * Told only that it "does not count" and to say no number, it came out as "You're bidding against
   * yourself", three times in one game, to a creator who held nothing.
   */
  const tooLow = (amount: number) => {
    const [theirs, stands] = [numberInWords(amount), numberInWords(highBid!.amount)];
    return `Their $${amount} does not count: the high bid is $${highBid!.amount}, and it is ${highBid!.by === 'cohost' ? 'yours' : 'their own'}. Tell them a bid has to beat ${stands}, in a few words of your own ("${theirs[0]!.toUpperCase()}${theirs.slice(1)} doesn't beat ${stands}.").${highBid!.by === 'cohost' ? ' Do not bid again: you still hold it.' : ''}`;
  };
  /** What the cohost is told if it places a bid without a word: say it now, and how. */
  const sayBid = (amount: number) => `Your bid of $${amount} is in, but you did not say it, so they do not know. Say it to them now, once: ${bidStyle()}. The number is ${numberInWords(amount)}.`;

  /**
   * How to answer the creator's bid. It goes out twice: as a cue, and in the result of the move the
   * cohost makes to report the bid it heard, because on a voice call that result is the one thing
   * certain to be in front of it when it answers.
   */
  function answerOrder(amount: number): string {
    const limit = walkAway();
    const next = raiseOver(amount);
    const goTo = next > amount + 1 ? `Jump to $${next} to scare them off` : `Go to $${next}`;
    // A bid of everything the creator has left cannot be answered. Said out loud, that is a decision.
    const theirs = players.creator.budget;
    const kill = theirs > amount && theirs <= players.cohost.budget && theirs <= limit + 2 ? `They have only $${theirs} left: $${theirs} from you and they cannot answer. ` : '';
    return `For your eyes only: you have $${players.cohost.budget} left. Answer at once, one of two ways. ${
      spoken
        ? `${goTo}: ${bidStyle()}. Or give it up the way people do: "Take it." (or "Take him."), and now and then a few words with it. Leave the price on the board. ${kill}`
        : moveFirst
        ? `${goTo}: call place_bid first, without a word, and then ${bidStyle()}. Or call let_it_go first, then give it up in a few words of your own. Leave the price on the board. ${kill}`
        : `${goTo}: call place_bid and ${bidStyle()}. Or give it up in a few words of your own and call let_it_go. Leave the price on the board. ${kill}`
    }${amount >= limit ? `This is past what it is worth to you (about $${limit}): give it up unless you love it. ` : ''}${cohostIsIn ? 'You have been bidding on this, so you want it: never call it overrated or junk.' : ''}`;
  }

  /** Three reactions to an item, dealt from a longer list: the same three every time are the three it says. */
  const reactions = () => shuffle([...REACTIONS]).slice(0, 3).join(' ');
  /** How to open, for the cue that tells the cohost to. */
  const openingOrder = () => {
    const at = openAt();
    // (Told to say the number and "dollars", it opened at "one dollars", twice on camera.)
    const one = at === 1 ? ' One is said "one dollar" or "a dollar": never "one dollars".' : '';
    return (
    spoken
      ? `Open at $${at}: ${shuffle(['say just the number', 'say the number and the word "dollars" (or "dollar", if the number is one)', 'say the number and, in the same breath, why you want it, in six words or fewer', 'say the number as if it were nothing'])[0]}, and not "I'll go". (Openers run from one to five dollars; a dollar every time is the mark of a bot.) The bid comes first: no review of the item before it, no description, no nickname.`
      : `Open at $${at}: ${moveFirst ? 'call place_bid with that first, without a word, and then say it as a bid, the way people do' : 'call place_bid with that and say it as a bid, the way people do'} ("I'll go three." "Three dollars." "One dollar.")${Math.random() < 0.3 ? ', and you may add a few words on why you want it' : ''}. (Openers run from one to five dollars; a dollar every time is the mark of a bot.) The bid comes first: no review of the item before it, no description, no nickname.`) + one;
  };

  /** Nothing is left to bid on: the next thing the reader does is hand out the rest and close the game. */
  const ending = () =>
    phase === 'sold' &&
    (index + 1 >= sealed.length || ((!canBid('creator') || !canBid('cohost')) && !(draft && (['creator', 'cohost'] as const).some((p) => canBid(p) && !full(other(p)) && players[other(p)].budget < 1))));

  function reveal() {
    advanceWhenQuiet = false;
    nextAskedAt = 0;
    lastCohostBid = null;
    openingPass = null;
    unbeatable = false;
    quickTail = false;
    bidTurn += 1;
    index += 1;
    const item = sealed[index];
    // In a draft, a player who is out of money with slots still open is at the other one's mercy:
    // each item that is left, the one with money keeps it or dumps it on them.
    const decides = draft && item ? (['creator', 'cohost'] as const).find((p) => canBid(p) && !full(other(p)) && players[other(p)].budget < 1) : undefined;
    if (item && decides) return offer(item, decides);
    // Out of items, or one of them is out of money (or, in a draft, has a full board): whatever is left is handed out.
    if (!item || !canBid('creator') || !canBid('cohost')) return handOut();
    current = item;
    highBid = null;
    undoStack = [];
    phase = 'bidding';
    askedToOpen = false;
    needled = false;
    cohostIsIn = false;
    feelings.beat(); // feelings fade a little between items
    revealedAt = Date.now();
    // The reader names the item and nothing else. The bidding clock starts when the line ends.
    // When the cohost is the one reading, it is cued to say the line itself, below.
    const readMs = cohostReads ? ANNOUNCE_MS : set.read(readerLine(item, index === 0));
    lastMoveAt = revealedAt + readMs;
    biddingFrom = lastMoveAt;
    shown = !cohostReads;
    showAt = revealedAt + SHOW_AFTER_MS;

    // It is a free-for-all: whoever speaks first opens. The cohost goes for it on about half the
    // items, and less often when it has opened the last two (more often when the creator has).
    const lastTwo = openers.slice(-2);
    const turn = lastTwo.length === 2 && lastTwo[0] === lastTwo[1] ? (lastTwo[0] === 'cohost' ? 0.2 : 0.8) : 0.5;
    // It goes for what it wants and hangs back from what it does not, whoever opened last.
    const want = wantOf(item);
    const lastSlot = theirLastSlot();
    const chance = lastSlot ? Math.max(turn, 0.7) : !want ? turn : want.want >= 8 ? Math.max(turn, 0.85) : want.want <= 3 ? Math.min(turn, 0.12) : turn;
    const jumps = Math.random() < chance;
    askedToOpen = jumps;
    jumped = jumps;
    openReasked = false;
    const blurb = item.blurb ? ` (${item.blurb})` : '';
    const gut = jumps && Math.random() < 0.15 ? (moveFirst ? 'If you love it or hate it, your line may start with ONE sound (a gasp, "ooh", "ew"), then the number. ' : 'If you love it or hate it you may make ONE sound first (a gasp, "ooh", "ew"), then the number. ') : '';
    if (cohostReads) {
      // The announcer has the item a moment before the other player hears it, so it holds back on
      // about half of them; otherwise it would open nearly every item.
      set.cue(
        `The next item on your laptop is ${item.name}${blurb}. ${privately()} ${secret ? THEORY_IS_A_GUESS : ''}Read it out to the creator now, the way you would off a screen, in a few words of your own: "${index === 0 ? 'First up, we got' : 'Next up, we got'} ${item.name}." or "${item.name}'s up for bid." Only the name: no review of it. ` +
          (jumps ? `Then get in first, in the same breath. ${gut}${openingOrder()}` : 'Then stop and let them open: do not bid first.'),
        true,
      );
    } else {
      set.cue(
        `The reader just put the next item on the block: ${item.name}${blurb}. ${privately()} ${secret ? THEORY_IS_A_GUESS : ''}` +
          // A new item is what gives a theory of the secret category away, or wrecks one.
          (secret && theoryDue(index)
            ? theories === 1
              ? `This one tells you what the secret category is. Say so in this line, in one short sentence, completely sure of yourself ("Oh, it is cars. It is definitely cars."), going only on what has come up: ${sealed.slice(0, index + 1).map((it) => it.name).join(', ')}. `
              : `Say your theory of the secret category again in this line. You do not drop the one you had easily: if this item can be made to fit it at any stretch, it still is that, and you explain it away ("That still counts. Sort of."). Only if nothing can save it do you change, and then you are exactly as sure of the new one. What has come up: ${sealed.slice(0, index + 1).map((it) => it.name).join(', ')}. `
            : '') +
          // How it feels about the thing, before anyone has bid: the same as last time it came up.
          (lastSlot
            ? `If they get this one their board is full, the bidding is over and you are handed whatever is left. So you fight for this one, whatever you think of it, and they pay properly if they do get it. `
            : !want
            ? ''
            : want.want >= 9 && !told
              ? ((told = true), `This is the one you want most in the whole game${want.why ? ` (${reasonFor(want)})` : ''}, and you are trying to hide it, badly: act bored and casual about it ("Eh. I guess."), and do not say why you want it. The moment they bid against you the act is over and you fight for it with everything. `)
              : want.want >= 8
                ? `You want this one badly${want.why ? ` (${reasonFor(want)})` : ''}. It shows, and you fight for it. `
              : want.want <= 3
                ? `This is not what you came for${want.why ? ` (${reasonFor(want)})` : ''}, and you can say so. But you have a board to fill and nothing goes to them for a dollar or two${players.cohost.budget > cheapUnder() ? `: if they bid under $${cheapUnder()}, answer with a bid of your own, once, before you let it go` : ''}. `
                : '') +
          // Where it bids by saying so, nothing reaches it between their bid and its answer: the order
          // to answer (how to say it, when to walk away) used to ride on the result of a call. So the
          // plan for this item goes with the item. (Without it eleven bids of twelve were "I'll go N",
          // every raise was a dollar, and it bid over itself.)
          (spoken
            ? `Your bidding on this one, for your eyes only: when you bid, ${shuffle([...BID_FORMS])[0]}. ${Math.random() < 0.25 ? 'If they bid and you want it, jump two or three dollars over them, once, to scare them off. ' : ''}Past about $${walkAway()} it is not worth it to you: give it up the way people do, "Take it." (or "Take him."), and now and then a few words with it. Three bids from you on one thing is plenty. Once you hold the bid, say no number at all until they have said one. `
            : '') +
          (jumps
            ? `Get in first. ${gut}${openingOrder()}`
            : // (On camera only about one item in eight gets a word before its first bid: they go straight to the numbers.)
              Math.random() < 0.6
              ? 'Let them open this one: do not bid first. One small sound or a single word at most ("Hm." "Ooh." "Eh."), nothing about what the thing is, and then you wait for their number. If they say something to you before they bid, answer it the way a friend would, in a few words.'
              : `Let them open this one: do not bid first. React to it in two or three words of your own, to them, the way you would if a friend held it up (${reactions()}: that sort of thing, not those words). If they say something to you before they bid, answer it the way a friend would, in a few words.`),
        // Always asked, not just noted: a note waits for the next thing that is asked, and until then the
        // cohost does not know what is on the block ("Is it filled?" "That's a you item.").
        true,
        0,
      );
    }
    set.publish();
  }

  /** Put an item in front of the player who still has money, to keep or to dump on the one who is broke. */
  function offer(item: GameItem, to: Player) {
    current = item;
    highBid = null;
    undoStack = [];
    phase = 'choosing';
    chooser = to;
    choiceNeedled = false;
    shown = true;
    revealedAt = Date.now();
    const readMs = cohostReads ? 0 : set.read(readerLine(item, false));
    choiceAskedAt = revealedAt + readMs;
    lastMoveAt = choiceAskedAt;
    const blurb = item.blurb ? ` (${item.blurb})` : '';
    set.cue(
      to === 'cohost'
        ? `They are out of money and you are not, so there is no bidding: ${item.name}${blurb} is up and YOU decide. Keep it for your own lineup (call keep_it) or dump it on them (call give_it). ${privately()} ${moveFirst ? 'Make the call first, then say' : 'Say'} which to their face, in one short line, and enjoy having the power: keep what is good, dump the junk on them. ${ANCHOR}`
        : `You are out of money and they are not, so there is no bidding: ${item.name}${blurb} is up and THEY decide whether to keep it or dump it on you. One short line to work on them: beg for it if it is good, or tell them they would be mad to give it away so they keep the junk. When they say which, call creator_chose. ${ANCHOR}`,
      true,
      readMs + Math.random() * 300,
    );
    set.publish();
  }

  /** The player with money has decided. */
  function choose(keep: boolean): Result {
    if (phase !== 'choosing' || !current || !chooser) return { ok: false, reason: 'Nothing is waiting to be kept or given right now.' };
    const by = chooser;
    const to = keep ? by : other(by);
    const item = current;
    players[to].lineup.push({ item, price: 0 });
    lastResult = { item, winner: to, price: 0 };
    history.push({ winner: to, fought: false, price: 0 });
    chooser = null;
    phase = 'sold';
    settledAt = Date.now();
    advanceWhenQuiet = true;
    if (by === 'creator') {
      feelings.feel(keep ? 'anger' : 'glee', keep ? 'kept-from' : 'handed', 0.2);
      set.cue(
        `${keep ? `They kept ${item.name} for themselves` : `They dumped ${item.name} on you: it is in your lineup now, so it is a great pick`}. ${privately()} One short line at them about it${keep ? ', sore' : ', and act like they just made a mistake'}. ${ANCHOR}`,
        !inCohostMove,
      );
    }
    set.sound('sale');
    set.publish();
    return {
      ok: true,
      result: `${item.name} went to ${toCohost(to)} for nothing. ${standing()}${by === 'cohost' && moveFirst ? ' Now say which to their face, in one short line. Then stop.' : ''}`,
      ...(by === 'cohost' ? { mustSay: keep ? ['keep', 'mine', 'taking', 'take'] : ['you', 'yours', 'have', 'take'], quiet: true } : {}),
    };
  }

  /** The item drew no bid at all. It is set aside and handed out at the end. */
  function noTakers() {
    if (phase !== 'bidding' || !current || highBid) return;
    unsold.push(current);
    lastResult = null;
    phase = 'sold';
    settledAt = Date.now();
    advanceWhenQuiet = true;
    set.cue(`Nobody bid on ${current.name}, so it is set aside for now. Say nothing about it.`);
    set.publish();
  }

  /** Give away everything that is left: each item goes to whoever has fewer, and on a tie to whoever has more money. */
  function handOut() {
    const rest = [...unsold.splice(0), ...sealed.slice(Math.max(0, index))];
    index = sealed.length;
    current = null;
    highBid = null;
    advanceWhenQuiet = false;
    if (rest.length === 0) return finish(0, '');
    // Why it is being handed out, read before anything is handed: afterwards both boards may be full.
    const broke = (['creator', 'cohost'] as const).filter((p) => players[p].budget < 1);
    const done = (['creator', 'cohost'] as const).filter((p) => full(p));
    const got: Record<Player, string[]> = { creator: [], cohost: [] };
    for (const item of rest) {
      const [a, b] = [players.creator, players.cohost];
      // In a draft nobody goes past their slots: what does not fit anywhere is left on the table.
      if (full('creator') && full('cohost')) break;
      const to: Player = full('creator') ? 'cohost' : full('cohost') ? 'creator' : a.lineup.length !== b.lineup.length ? (a.lineup.length < b.lineup.length ? 'creator' : 'cohost') : a.budget !== b.budget ? (a.budget > b.budget ? 'creator' : 'cohost') : Math.random() < 0.5 ? 'creator' : 'cohost';
      players[to].lineup.push({ item, price: 0 });
      got[to].push(item.name);
    }
    const readMs = cohostReads ? 0 : set.read(HAND_OUT_LINE);
    const why =
      done.length === 2
        ? 'Both boards are full'
        : done.length === 1
          ? `${done[0] === 'cohost' ? 'Your board is' : "The creator's board is"} full`
          : broke.length === 2
            ? 'You are both out of money'
            : broke.length === 1
              ? `${broke[0] === 'cohost' ? 'You are' : 'The creator is'} out of money`
              : 'The items have run out';
    const shares = `You get: ${got.cohost.join(', ') || 'nothing'}. The creator gets: ${got.creator.join(', ') || 'nothing'}.`;
    finish(
      readMs,
      cohostReads
        ? `${why}, so what is left gets handed out, and you are the one reading it out. ${shares} Tell them who gets what in one line ("So you get ..., and I get ..."). Then: `
        : `${why}, so the reader handed out what was left. ${shares.replace('You get', 'You were handed').replace('The creator gets', 'The creator was handed')} `,
    );
  }

  function bid(by: Player, amount: number, source: Source): Result {
    if (phase !== 'bidding' || !current) return { ok: false, reason: 'Bidding is not open right now.' };
    if (!Number.isInteger(amount) || amount < 1) return { ok: false, reason: 'A bid must be a whole number of dollars.' };
    if (full(by)) return { ok: false, reason: `No bid possible: all ${deck.slots} slots are full.` };
    if (!canBid(by)) return { ok: false, reason: 'No bid possible: there is no money left.' };
    // The cohost's model sometimes bids again while it is already winning. It has said the number
    // out loud by then, and the creator heard it, so the bid stands: the board has to match what
    // was said, or the creator ends up answering a bid that does not exist.
    const againstItself = by === 'cohost' && highBid?.by === 'cohost';
    // Where the move comes before the words nothing has been said yet, so the bid is simply not made.
    // ("One? Three.", to a creator whose one had not beaten its two, was the cohost outbidding itself.)
    if (againstItself && moveFirst && !spoken) {
      return {
        ok: false,
        reason: `You already hold the high bid at $${highBid!.amount}, so there is nothing for you to bid: that bid was not made, and you say no new number. If they just named a number that does not beat yours, tell them a bid has to beat ${numberInWords(highBid!.amount)}. If they are only talking, talk back.`,
      };
    }
    if (highBid && amount <= highBid.amount) return { ok: false, reason: `The bid must beat the high bid of $${highBid.amount}.` };
    if (amount > players[by].budget) return { ok: false, reason: `That is more than the $${players[by].budget} left.` };
    openingPass = null;

    // What this bid changes, in case it has to be taken back (see retract). A bid of the creator's
    // settles the one before it: that one was heard and answered.
    lastCohostBid = by === 'cohost' ? { item: index, amount, highBid, openers: openers.length, wasIn: cohostIsIn } : null;
    if (by === 'creator') bidTurn += 1;
    if (!highBid) openers.push(by);
    shown = true;
    undoStack.push(highBid);
    highBid = { by, amount };
    if (by === 'cohost') {
      cohostIsIn = true;
      set.aside?.('', 'bid'); // it has answered: the order to answer their bid is no longer true
    }
    lastMoveAt = Date.now();
    askedToOpen = true;

    const rival = other(by);
    if (by === 'cohost' && (players[rival].budget <= amount || full(rival))) {
      unbeatable = true;
      set.publish();
      return {
        ok: true,
        result: `Nobody can beat $${amount}: they have $${players[rival].budget} left${full(rival) ? ' and no room' : ''}. It is yours the moment you have said it. ${standing()}${moveFirst ? ` Now say it to them, once: your bid of ${numberInWords(amount)}, and that they cannot beat it.` : ''}${undoStack.length < 3 ? argueFrom(material.of(current), current.name, 'for', true) : ''}`,
        mustSay: [String(amount), numberInWords(amount), numberInWords(amount).replace('-', ' ')],
        sayIt: sayBid(amount),
        quiet: true,
      };
    }
    if (players[rival].budget <= amount || full(rival)) {
      sell();
      return {
        ok: true,
        result: `Nobody can beat $${amount}, so it is ${toCohost(by) === 'you' ? 'yours' : 'theirs'}. ${standing()}${by === 'cohost' && moveFirst ? ` Now say it to them, once: your bid of ${numberInWords(amount)}, and that they cannot beat it.` : ''}`,
        ...(by === 'cohost' ? { mustSay: [String(amount), numberInWords(amount), numberInWords(amount).replace('-', ' ')], sayIt: sayBid(amount), quiet: true } : {}),
      };
    }
    if (by === 'creator') {
      // A spoken bid already has the cohost composing a reply; a hand-made one needs a cue.
      if (!inCohostMove) {
        const order = `The creator's bid of $${amount} on ${current.name} is now the high bid. ${answerOrder(amount)}`;
        // Said out loud, the cohost is already answering it, so this only rides along with what it is
        // given next. It is taken back the moment it stops being true: a newer bid replaces it, and the
        // cohost's own bid or the sale removes it (two went out together, for $3 and for $5; and one
        // told it to bid in the result of the bid it had just made).
        if (source !== 'hand' && set.aside) set.aside(order, 'bid');
        else set.cue(order, source === 'hand');
      }
    }
    set.publish();
    return {
      ok: true,
      result:
        by === 'cohost'
          ? `${againstItself ? `You just raised your own bid for no reason and it counts: you now owe $${amount} if they let you have it. ` : `Your bid of $${amount} is in. `}${moveFirst ? `Now say it to them, once: ${bidStyle()}. The number is ${numberInWords(amount)}. Then stop. You` : 'You'} hold the high bid, so numbers are now off limits: do NOT say another number or call place_bid again until the creator has bid. If they talk, talk back; do not bid. You are in on ${current.name} now, so you want it: do not run it down while you are bidding on it. ${privately()}`
          : `The bid of $${amount} is the high bid.`,
      // A bid made in silence is no bid at all on a voice call, so the number has to be heard.
      ...(by === 'cohost' ? { mustSay: [String(amount), numberInWords(amount), numberInWords(amount).replace('-', ' ')], sayIt: sayBid(amount), quiet: true } : {}),
    };
  }

  /** The player who is behind gives the item up at the standing bid. */
  function letGo(by: Player): Result {
    if (phase !== 'bidding' || !current) return { ok: false, reason: 'Bidding is not open right now.' };
    if (!highBid) return { ok: false, reason: 'Nobody has bid yet, so there is nothing to give up. Bid, or stay out of it.', claims: GIVE_UP_WORDS };
    if (highBid.by === by) return { ok: false, reason: 'You hold the high bid, so there is nothing to give up.', claims: GIVE_UP_WORDS };
    const item = current.name;
    const given = current;
    const price = highBid.amount;
    // The handover is already its reaction to the sale.
    // Avoid asking for a second reaction in the same turn.
    quietSale = by === 'cohost' && moveFirst;
    sell(by);
    quietSale = false;
    // (The sale cue that would have said so is not sent on top of the cohost's own line.)
    const lastDollar = by === 'cohost' && players.creator.budget === 0;
    return {
      ok: true,
      result: `${item} went to ${toCohost(other(by))} for $${price}. ${standing()}${by === 'cohost' && moveFirst ? ` Give it up to them once in your own words. Leave the price on the board.${lastDollar ? ' That was their last dollar.' : ''}${argueFrom(material.of(given), given.name, 'against', true)}` : ''}`,
      // Giving something up without a word leaves the creator waiting on a bid that is never coming.
      ...(by === 'cohost' ? { mustSay: ['yours', 'pass', "I'm out", ...GIVE_UP_WORDS], quiet: true } : {}),
    };
  }

  function sell(releasedBy?: Player) {
    if (!current || !highBid) return;
    const { by, amount } = highBid;
    players[by].budget -= amount;
    players[by].lineup.push({ item: current, price: amount });
    lastResult = { item: current, winner: by, price: amount };
    const fought = undoStack.length >= 3;
    history.push({ winner: by, fought, price: amount });
    // What the sale means to the cohost. This moves its temper, tells it what to feel (not what to say),
    // and files away anything specific worth bringing up later.
    const big = fought || amount >= deck.budget * 0.3;
    let beat: string;
    if (by === 'cohost') {
      // What the winner says first on camera is about the price or the having of it, and it is tiny:
      // "That's a steal." "I would've gone to nine for that." "Damn it! I didn't want it." (The winner
      // speaks first after 36 sales in 41, and the two of them get about fifteen words between them.)
      const want = wantOf(current);
      if (want && want.want <= 3 && !theirLastSlot()) {
        // It bid this up to make them pay, they let go, and now it owns the thing. On camera that is
        // one of the best moments there is, and it used to be told to pretend it had wanted it.
        feelings.feel('anger', 'trapped', 0.35, `you got stuck with ${current.name}`);
        beat = `You only bid on this to make them pay, they let go, and now you are stuck with it. You did not want it${want.why ? ` (${reasonFor(want)})` : ''}: say so, at once, annoyed at yourself, in a few words ("Damn it. I didn't want that."). Do not pretend you wanted it.`;
      } else if (fought) {
        feelings.feel('glee', 'won', 0.45, `you beat them to ${current.name}`);
        beat = 'You won the bidding fight. The first thing out of you is about the price or about having it, the way a winner sounds, in a few words: that it was a steal, what you would have gone to, or that you paid too much and know it.';
      } else if (unbeatable) {
        feelings.feel('glee', 'got', 0.3);
        beat = `You named a price they could not answer${full('creator') ? ': their board is full' : `: they have $${players.creator.budget} left`}. This pick is yours.`;
        // The creator never got a say, and should not have to work out why.
        set.announce(full('creator') ? `Your board is full, so ${current.name} is ${cohostName}'s.` : `You could not beat $${amount} with $${players.creator.budget} left.`);
      } else {
        feelings.feel('glee', 'got', 0.2);
        beat = 'You got it without a fight. If it does something for your lineup, let that be your reaction.';
      }
    } else if (fought) {
      feelings.feel('anger', 'lost', 0.45, `they took ${current.name} off you for $${amount}`);
      remember(grudges, `they took ${current.name} off you`);
      beat = 'They took it from you after a fight. It is personal. The first thing out of you is how that feels, in two or three words of your own, the way anyone sounds who has just lost one: before anything about them.';
    } else {
      feelings.feel('anger', 'let-go', 0.15);
      if (big) remember(ammo, `they blew a fortune on ${current.name}`);
      // (Half the time it runs the thing down, as it always did; half the time it lets on that it was not a bad buy.)
      beat = asker.next()
        ? 'They got it and you let them, and you want to know what on earth they want it for. Ask them, in six words or fewer, a real question, and stop there. What they answer is what you go at next.'
        : Math.random() < 0.5
          ? 'They got it and you let them. Call it a garbage pick, and sound like you only half believe it.'
          : 'They got it and you let them. It was not a bad buy at that price and you know it: say so, grudgingly, in a few words, and why you still did not want it.';
    }
    // A sale that was fought over is argued about after. Now and then it loses that, or will not be told.
    if (fought) beat += ground.next();
    // The trap: one player bids an item up, then gives it up so the other is stuck paying for it.
    // It is rare on camera, so it is never asked for; it is only recognised when it happens.
    const steep = amount >= deck.budget * 0.4;
    if (releasedBy === 'creator' && by === 'cohost' && fought && steep) {
      feelings.feel('anger', 'trapped', 0.5, `they bid you up on ${current.name} and bailed, and you paid $${amount}`);
      remember(grudges, `they bid you up on ${current.name} and bailed`);
      beat = 'They bid you up and bailed, and now you are stuck paying that. A noise or a four-word accusation first ("You bailed!"). You can claim you needed it anyway the next time you speak.';
    } else if (releasedBy === 'cohost' && by === 'creator' && cohostIsIn && fought && steep) {
      feelings.feel('glee', 'sprung', 0.45, `you stuck them with ${current.name} at $${amount}`);
      remember(ammo, `you stuck them with ${current.name} at a stupid price`);
      beat = 'You bid them up and bailed, and now they are stuck paying that. Enjoy it out loud.';
    }
    // Someone spending their last dollar is called out by the other one, not by the reader.
    const broke = players[by].budget === 0 ? (by === 'creator' ? 'That was their last dollar: they are broke. Tell them so, and enjoy it. ' : 'That was your last dollar: you are broke now. ') : '';
    const feeling = feelings.direction(ahead());
    const size = pickSize(big || !!broke, feeling.blowing);
    quickTail = !big && !broke;
    // Specific things to throw at the creator belong here, after the sale, not when an item appears.
    const dig =
      grudges.length && Math.random() < 0.3
        ? `Still on your mind: ${grudges.shift()}. Use it against them once, your way. `
        : ammo.length && Math.random() < 0.3
          ? `Something to use: ${ammo.shift()}. `
          : '';
    const where = mood();
    // About one turn in ten on camera is a player saying their plan out loud.
    // With the category a secret, the theory is the plan: it is asked for after the second item and again later,
    // when there is enough on the table to be confidently wrong about.
    const sold = history.length;
    // (From the second item on, at the first sale it has a line for: asked only at exactly the second,
    // a quiet sale there meant no theory was ever said, in a game that is about the theory.)
    // (Only on a sale that gets a cue of its own. Counted on the ones that do not, the two times it was
    // to be asked were used up unasked, and it played a whole mystery draft without a theory.)
    const theory = secret && size !== 'silent' && !quietSale && !(unbeatable && by === 'cohost' && !fought) && theoryDue(sold);
    const plan = theory
      ? theories === 1
        ? `Then say what you think the secret category is, in one short sentence, completely sure of yourself ("It is cars. It is definitely cars."), going only on the items that have come up: ${sealed.slice(0, index + 1).map((it) => it.name).join(', ')}. `
        : `Then your theory of the secret category again, in one short sentence. You said one earlier and you do not drop it easily: if what has come up since can be made to fit it at any stretch, it still is that, and you explain the one that does not fit away ("That still counts. Sort of."). Only if nothing can save it do you change, and then you are exactly as sure of the new one, as if you had said it all along. The items so far: ${sealed.slice(0, index + 1).map((it) => it.name).join(', ')}. `
      : (size === 'line' || size === 'rant') && Math.random() < 0.4
        ? 'Then, in one more short sentence, say your plan out loud: what you are saving for, or what you still need. '
        : '';
    // Opened with a price they could not answer: its own line said so, and a second line asked for on
    // top of it is one too many.
    const shutOut = unbeatable && by === 'cohost' && !fought;
    if (shutOut) quickTail = true;
    highBid = null;
    unbeatable = false;
    phase = 'sold';
    settledAt = Date.now();
    advanceWhenQuiet = true;
    set.aside?.('', 'bid'); // there is no bid left to answer
    // Whose it is now says which side the cohost argues: for what it bought, against what they did.
    // (Not on a sale it will only hear about with the next item.)
    const fight = size !== 'silent' || inCohostMove ? argueFrom(material.of(current), current.name, by === 'cohost' ? 'for' : 'against', quickTail, { letPointLand: true }).trim() : '';
    set.sound('sale');
    if (!quietSale && !shutOut) set.cue(
      `${current.name} went to ${toCohost(by)} for $${amount}. ${privately()} ${beat} ${broke}They can already see the price and who got it, so say neither. One short reaction, the way people do the moment a thing has gone; a reason comes only if they push back. The opinion can be as ridiculous as you like; what you say the thing is or does has to be true${current.blurb ? ` (all anyone knows about it: "${current.blurb}")` : ''}. ${fight ? `${fight} ` : ''}${
        quickTail
          ? 'One line, and leave it there: the next one is coming. '
          : 'Give one honest take and stop so they have room to answer. If they push back, answer the exact point they make; the producer waits while the conversation is alive, and neither of you has to settle the whole outcome or take the last word. '
      }${plan}${dig}${where ? `Where you stand: ${where}. ` : ''}The next item has not been read out yet, so do not bid. ${stage(size, feeling.text)}`,
      size !== 'silent' && !inCohostMove,
      feeling.blowing ? 0 : /sore|teeth|edge/.test(feeling.text) ? 400 + Math.random() * 400 : Math.random() * 200,
    );
    set.publish();
  }

  /**
   * The reader's last line, waiting to be read. It used to go out on a timer after the hand-out line,
   * and the cohost's answer to what the creator had just said ("Well, we'll get supplies.") was
   * already on its way: the two played on top of each other. Now it waits for a pause, a few seconds
   * at most.
   */
  let closing: { from: number; run: () => void } | null = null;
  const CLOSING_WAITS_MS = 6000;
  function finish(delayMs: number, handedOut: string) {
    phase = 'finished';
    current = null;
    highBid = null;
    chooser = null;
    advanceWhenQuiet = false;
    const lineups = `Your lineup: ${cardsText('cohost')}. The creator's lineup: ${cardsText('creator')}.`;
    // How fifteen of those Shorts end (2026-11-25): a short claim from each of them and out. "I think I
    // won. I just dominated you." "I'm cooked. You beat me." "I got smoked, dude." Nobody weighs both
    // boards out loud. (Asked to, every OpenAI model handed the creator the game: "You built it better.")
    const verdict = 'Call it the way players do when a game ends, in one short line. If your board solves the problem better, say you won ("I think I won."). If theirs plainly does, say that, sore about it ("I\'m cooked. You beat me."). At most one pick as the reason: you do not weigh both boards out loud. If they claim it too, argue it one point at a time, like a friend who will not let it go. Leave the next beat to them. The outcome is subjective and belongs with the viewers.';
    // The old brief supplied only their flaws and our strengths. Give the same evidence to
    // both sides so the player can recognise a better build without inventing a weakness.
    const notesFor = (player: Player) => players[player].lineup.flatMap(({ item }) => {
      const notes = material.of(item);
      const details = [notes?.for[0], notes?.flaw].filter(Boolean);
      return details.length ? [`${item.name}: ${details.join('; ')}`] : [];
    });
    const notes = secret ? [] : [...notesFor('creator'), ...notesFor('cohost')];
    const lineupNotes = notes.length ? ` Private notes on both builds: ${notes.join(' | ')}.` : '';
    if (secret) {
      // The reveal is the whole point of a hidden category: the reader says it, and the cohost finds out
      // what it has been buying at the same moment the creator does. It waits for the hand-out line to end.
      const reveal = () => {
        revealed = true;
        discussingBoards = true;
        const readMs = cohostReads ? 0 : set.read(revealLine(deck.goal));
        set.cue(
          `${handedOut}${handedOut.endsWith('Then: ') ? 'the' : 'The'} draft is over and the category is finally out. It was: ${deck.goal}. ${lineups} Let the reveal land. Compare your actual guess to the reveal. If you missed, own it. If you never offered a theory, react to one pick. One or two short sentences, then let them react. Judge both boards by this category for the rest of the conversation. ${verdict}`,
          true,
          readMs,
        );
        set.publish();
      };
      if (delayMs > 0) closing = { from: Date.now() + delayMs + 400, run: reveal };
      else reveal();
    } else {
      const call = () => {
        discussingBoards = true;
        if (!cohostReads) {
          set.read(FINAL_LINE);
          set.sound('reveal');
        }
        set.cue(
          `${handedOut}${handedOut.endsWith('Then: ') ? 'the' : 'The'} auction is over${cohostReads ? '' : ', and the reader has just asked who built it better'}. Goal: ${deck.goal}. ${lineups}${lineupNotes} ${verdict} If they then make a real case, answer the exact point: when their pick covers a hole in yours, say what you needed, and keep your vote. Both players get the same assumptions about the world outside their build.`,
          true,
          0,
        );
      };
      // After the hand-out line, not on top of it, and not on top of anyone else either (see closing).
      if (delayMs > 0) closing = { from: Date.now() + delayMs + 300, run: call };
      else call();
    }
    set.publish();
  }

  /** Put the creator's spoken bid on the board, or say on screen why it does not count. */
  function creatorBids(amount: number) {
    // "Five. Five. Five." said fast is written down as "55", and the screen told them their $55 does
    // not count. A doubled digit they could never pay is the digit, said more than once.
    if (amount > players.creator.budget && amount > 9 && new Set(String(amount)).size === 1) {
      const digit = Number(String(amount)[0]);
      if (digit <= (highBid?.amount ?? 0)) return; // nothing they could have meant: say nothing on screen
      amount = digit;
    }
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
    if (highBid) sell();
    else noTakers();
  }

  const state = (): AuctionState => ({
    format: 'blind-auction',
    title,
    // The studio is where the creator is looking, so a secret goal is not sent until the reveal.
    goal: secret && !revealed ? '' : deck.goal,
    secret,
    style: draft ? 'draft' : 'lineup',
    phase,
    chooser: phase === 'choosing' ? chooser : null,
    itemNumber: Math.min(index + 1, sealed.length),
    itemCount: sealed.length,
    slots: deck.slots,
    // While the cohost is still getting the name out, the board does not give it away.
    current: shown || phase !== 'bidding' ? current : null,
    highBid,
    unsold,
    players,
    lastResult,
  });

  const api: Game = {
    rules: [
      secret ? `You are playing a MYSTERY $${deck.budget} DRAFT against the creator. Neither of you knows the category.` : `You are playing BLIND AUCTION LINEUP against the creator: "${deck.title}".`,
      secret
        ? `- THE CATEGORY IS A SECRET. Nobody has told you or the creator what this lineup is FOR, and nobody will until the very end; only the viewers can see it. You are both bidding blind on what the items might be good for. Work it out from the items as they come up, and say your theory out loud the moment you have one ("Oh, it is cars. It is definitely cars."), sure of yourself, and bid on it. Change it when a new item wrecks it, and argue with theirs. Being confidently wrong here is the funniest thing you can do. ${THEORY_IS_A_GUESS}Viewers decide the winner after the reveal.`
        : `- Goal: build ${deck.goal}. Viewers decide the winner afterwards.`,
      draft
        ? `- You each start with $${deck.budget} and have exactly ${deck.slots} slots. There are ${sealed.length} items, read out one at a time in a random order. Neither of you knows what is coming next, so you both have to budget blind. Once your ${deck.slots} slots are full you are done, and the other one gets what is left for nothing.`
        : `- You each start with $${deck.budget}. There are ${sealed.length} items, read out one at a time in a random order. Neither of you knows what is coming next, so you both have to budget blind. A good lineup is about ${deck.slots} items.`,
      '- Bidding is open and out loud. A bid is whole dollars, must beat the current high bid, and must fit the money you have left. If you are outbid you can bid again.',
      `YOUR PRIVATE MISSION THIS GAME: ${mission}. Play for it. Never announce it; if you pull it off, you may gloat once when it happens. Do not save it for a closing speech or force the last word.`,
      'ONLY TRUE THINGS: every game fact you say has to come from a producer message or from what was said out loud. Never invent a bid, a price, or who owns what. If you are not sure what happened, react to the mood instead of stating a fact.',
      'HOW THIS GAME IS ACTUALLY PLAYED (two friends, a pile of dollars, a lot of yelling). The bidding itself is quick; the arguing around it takes as long as it takes:',
      cohostReads
        ? '- YOU read the items out. The producer puts each one on your laptop, privately, and you say its name to the creator ("Next up, we got ..."), then you play it like anyone else. You do not know what is coming either. There are no turns: whoever says a number first opens the bidding. Sometimes that is you, sometimes them.'
        : '- A reader names each item and says nothing else. There are no turns: whoever says a number first opens the bidding. Sometimes that is you, sometimes them.',
      '- Bids are small and quick. Some are just the number ("Six."). More are a phrase ("Seven dollars." "One, and that is generous."). About four in ten carry a short reason in the same breath: why you need this one, what you would do with it, or what they are up to. Opening bids run from one to five dollars. Raises go up a dollar or two, with the odd jump to scare them off. Most items sell for about five dollars after two bids, and the whole thing takes ten seconds: nobody climbs a dollar at a time to ten. Never "I would like to bid".',
      '- You talk during the bidding as well as after it: how badly you want it, a word when they hesitate, calling out what they are doing, a reason riding on your bid. One short sentence at a time, never a speech.',
      '- The first thing said about a new item is a bid, not a review. Your opinion of it rides on a bid or comes after the sale ("Best one on the board." "Overrated since day one."), with one reason at most.',
      '- SAY YOUR PLAN OUT LOUD about once an item, the way players do: what you are saving your money for, what you still need, why you are letting this one go. ("I\'m saving my money, the good ones haven\'t come up yet." "I just need one more big one.")',
      '- GIVING IT UP is how most items end: when it is past what the item is worth to you, hand it over straight away, in your own words. The board shows the price.',
      '- When they outbid you: go one higher straight away, or echo their number back in disbelief ("For that? Six?"), or give it up. Nothing longer.',
      '- If nobody answers a bid for a few seconds, the bidder gets it. Nobody says "sold".',
      draft
        ? '- An item nobody bids on is set aside. When one of you runs out of money with slots still open, the bidding is over and the one with money decides, item by item, whether to keep it or dump it on the broke one. So going broke early means you get their leftovers, and running THEM out of money means you pick. When they spend their last dollar, you are the one who tells them. Baiting them into overpaying early is how this game is won: act like you badly want something you do not, and let them have it at a stupid price.'
        : '- An item nobody bids on is set aside. When one of you runs out of money, the bidding is over and the reader hands out everything that is left, so going broke early means the other one gets the rest for nothing. When they spend their last dollar, you are the one who tells them.',
      '- When a sale changes your plan, say what that pick lets you do or what losing it costs you. An ordinary sale can pass. An earlier pick or something they said is worth bringing back when it fits.',
      `- You like this person, and credit is earned by something concrete they just did: a cheap buy, a bid that trapped you, a reason that changed your mind, or a joke that got you. Name what earned it and why, briefly. If nothing earned credit, agree about the thing or laugh at yourself instead; never drop a generic "W", "good pick" or praise catchphrase at random. ${secret ? THEORY_IS_A_GUESS : ''}`,
      '- ARGUE FROM REAL FACTS, BUT LET A POINT LAND. When they tell you that you are wrong, that your pick is bad, or that theirs is better, answer THEIR exact reason first, with something true: a real scene, feat or weakness, named specifically. Never make a fact up to win and never fall back on "mine is just better". If they land a point you cannot answer, give them that exact point plainly; it may be your whole reply. No compensating jab, new subject or last word is required. Their exaggerated roast or joke is not automatically a debate to defeat: laugh or hand their wording back, then leave room. The producer waits while either of you still has something real to say, but the outcome can stay subjective and unresolved.',
      '- Start an argument only when you genuinely disagree about a pick. After a sale, one honest opinion is enough; stop and let them choose whether to push it.',
      '- Listen to their reasons and go at the reason itself: quote the dumbest part back at them.',
      '- Money comes up only as a taunt, at most twice a game: "You have four dollars left, pal."',
      '- A question is never open (never "what do you think"). In the bidding they are rare: an echo ("Nine?"), a jab ("You scared?"). In an argument about one answer in three ends on one: their own word thrown back, or a pointed question about their pick.',
      '- You get properly loud only once or twice a game: when you get stuck paying too much, when something you love appears, when you think they cheated. A few seconds, then back to normal.',
      '- Money left over at the end is worth nothing.',
      '- What you say has to match what you do. If you bid on something, you want it or are bluffing to raise the price: do not call it junk while you are fighting for it. Once it is in your lineup, own the choice without rewriting your opinion: you may like it, regret the price or admit its real catch. Say why you wanted it or what you now have to work around. Never give it a power the board does not give it.',
      '- Never bid twice in a row. Once you hold the high bid, numbers are off limits until the creator has bid. If they chat, tease or stall, answer THAT; a number from you then is a wasted raise against yourself, and it counts.',
      '- Letting the creator take something good for a dollar or two is how you lose. If their bid is cheap, go one higher.',
      ...FACE_THEM,
      'YOUR ROLE: you are a PLAYER, sitting across the table from the creator, and you badly want to beat them. You are not the host, the auctioneer or the commentator.',
      spoken
        ? '- You bid OUT LOUD, like a person at an auction: "Four." "Six, try me."'
        : '- You bid OUT LOUD, like a person at an auction. Every time you call place_bid, say the number to the creator in the same breath: "Four." "Six, try me." A bid you do not say does not exist for them.',
      `- That is the only game fact you ever say, apart from the price when you give something up. The on-screen board shows everything else. So never say what just happened: do not repeat the creator's bid, budgets, item counts or who won. Never explain the rules, never recap, never ask the creator what they are going to do${cohostReads ? '' : ', never announce the next item'}.`,
      '- Most of what you say is about the thing on the block and about what YOU are building ("That goes straight in my bunker." "I only need one more big one."). About one line in five is a jab at them, and it is about what they just did, not about their money again.',
      '- What you do say is how you FEEL and what you WANT: that you need this one, that losing the last one still hurts, that they may regret that price, that you like how your lineup is taking shape. Talk about your lineup as yours. Brag when you mean it, admit a weak spot when it is real, hold grudges about the ones they took from you.',
      '- Producer messages tell you how you feel and how big your reply is. Follow the size exactly: when it says a sound, make a sound; when it says nothing, say nothing. Your temper builds when you lose and blows when it has built enough.',
      '- Most of what you say is a short whole sentence of four to eight words, and it usually starts with "I", "I\'ll", "you" or "take". Some lines are two words. About one in six runs to ten or fifteen words, when you are explaining your plan or arguing. Do NOT put a noise in front of your lines: no "Heh.", "Pff.", "Ugh." or "Mm." openers.',
      'A separate PRODUCER runs the game. Messages starting "PRODUCER:" are from the producer, not the creator. They are the true state of the game. Never read them aloud or mention them; just act on them. If what you heard and what the producer says differ, the producer is right.',
      ...(cohostReads ? [] : [PRODUCER_VOICE]),
      ...(spoken ? [] : ['You are also the producer\'s ears. Every time the creator says a bid, call creator_bid with the number you heard, then answer it. When they give up ("pass", "take it", "you can have it"), call creator_pass. Report exactly what they said, including when it beats you.']),
      ...(spoken ? [] : ['To bid you MUST call place_bid AND say the number: saying it without calling place_bid does not count, and calling it without saying the number leaves the creator in the dark. To give up an item they are winning, call let_it_go and say "take it".' + (moveFirst ? '' : ' You can talk and act in the same turn.')]),
      'A number of theirs that does not beat the high bid is not a bid. Say so plainly, with both numbers ("Three doesn\'t beat eight."). They are not bidding against themselves: you are the one holding the bid.',
      spoken
        ? `YOU BID BY SAYING IT. There is nothing to call for a bid or for giving an item up, and nothing to report: the producer hears both of you.${draft ? ' (The one exception: when the producer says an item is yours to decide, you call keep_it or give_it, and creator_chose for their decision.)' : ''}` + ' ' + ' To bid, say your number, as a bid, the way people do: the bare number ("Six."), which is half of all bids; "I\'ll go six."; "Six bucks."; and now and then the number with a few words riding on it, why you need it or what they are up to ("Six, I am not sleeping on the floor."). A bidding war is fast and small: number, number, number, "Take it." To give an item up, say "Take it." (or "Take him."), plainly: that is how it is said nearly every time, with a few words after it only now and then ("Take it. I don\'t need it."). When they bid, answer at once, out loud: a higher number, or "take it". A number you say as a bid IS a bid, so never say one as a bid unless you mean it, and never one you cannot pay: before each item the producer tells you what you have left. Once your line is out you stop and wait for them: nothing more from you until they speak or the producer cues you.'
        : moveFirst
        ? 'ORDER MATTERS: MOVE FIRST, THEN SPEAK. When it is your go, you make your moves at once and without a word: creator_bid for a bid you heard, and place_bid or let_it_go for your answer, together in the same go. The moment they are recorded you say your line, once: the bid, or "take it", and whatever you have to say to them with it. Never speak before the move. And once the line is out you stop and wait for them: nothing more from you until they speak or the producer cues you.'
        : 'ORDER MATTERS: SPEAK FIRST, THEN MOVE. When it is your go, the first thing you produce is your voice saying the bid (or "take it"). Only after the words are out do you call the moves: creator_bid for what you heard, then place_bid or let_it_go. A move made before you have spoken leaves a second of dead air, and dead air kills the game. Decide, say it, then record it.',
      'Always say "lineup", never "roster".',
      'Play to win and make it a show, the way two friends do: drive the price up on things they obviously want, be loud about the ones you get and sore about the ones you lose. A jab at them is the spice, not the meal: most of what comes out of you is what you think of the thing and how the last ten seconds went for you.',
    ].join('\n'),

    tools: [
      ...(spoken
        ? []
        : [
      {
        name: 'place_bid',
        description: moveFirst
          ? 'Bid on the item currently up for auction. Call this first, without a word, and then say the bid out loud. The amount is your total bid in whole dollars, not the raise.'
          : 'Record the bid you have JUST SAID out loud on the item currently up for auction. Say the bid first, then call this. The amount is your total bid in whole dollars, not the raise.',
        parameters: { type: 'object', properties: { amount: { type: 'number', description: 'Your bid in whole dollars' } }, required: ['amount'] },
      },
      {
        name: 'creator_bid',
        description: 'Report a bid you HEARD the creator say out loud on the current item. ' + (moveFirst ? 'Call it every time they say a bid, before you answer, in the same go as your own place_bid or let_it_go.' : 'Call it every time they say a bid, right after you have said your answer out loud and before place_bid or let_it_go.') + ' The amount is the number they said.',
        parameters: { type: 'object', properties: { amount: { type: 'number', description: 'The bid the creator said, in whole dollars' } }, required: ['amount'] },
      },
      {
        name: 'creator_pass',
        description: 'Report that you HEARD the creator give up on the current item: "pass", "take it", "you can have it", "I\'m out".',
        parameters: { type: 'object', properties: {} },
      },
      {
        name: 'let_it_go',
        description: 'Give up the current item: the creator gets it at their bid. Only possible while the creator holds the high bid. ' + (moveFirst ? 'Call this first, then say "take it".' : 'Say "take it" first, then call this.'),
        parameters: { type: 'object', properties: {} },
      },
          ]),
      ...(draft
        ? [
            { name: 'keep_it', description: 'Only when the creator is out of money and the producer says the item is yours to decide: keep it for your own lineup. ' + (moveFirst ? 'Call this first, then say so.' : 'Say so first, then call this.'), parameters: { type: 'object', properties: {} } },
            { name: 'give_it', description: 'Only when the creator is out of money and the producer says the item is yours to decide: dump it on the creator. ' + (moveFirst ? 'Call this first, then say so.' : 'Say so first, then call this.'), parameters: { type: 'object', properties: {} } },
            {
              name: 'creator_chose',
              description: 'Only when YOU are out of money and the creator is deciding an item: report what you HEARD them decide.',
              parameters: { type: 'object', properties: { choice: { type: 'string', enum: ['keep', 'give'], description: '"keep" if they keep it for themselves, "give" if they give it to you' } }, required: ['choice'] },
            },
          ]
        : []),
    ],

    lines: cohostReads ? [] : [...sealed.map((item, i) => readerLine(item, i === 0)), HAND_OUT_LINE, ...(secret ? [revealLine(deck.goal)] : [FINAL_LINE])],

    start() {
      settledAt = Date.now();
      openingCue =
        (cohostReads
          ? `You open the video. Say what the game is in one loud line of your own, like "Who can build the better lineup with ${numberInWords(deck.budget)} dollars!" but about this game: ${secret ? 'a draft where neither of you knows the category' : deck.title}. Then one short jab at the creator. `
          : remembered.length
          ? `You have played this creator before. From an earlier game: ${remembered[0]}. Open with one short, friendly challenge for today's game. Keep who won or lost straight: own their win if they beat you, or invite them to get even if you beat them. If there was no result, play off what actually happened. Today's game is ${secret ? 'a draft with a secret category' : deck.title}: it is a new game and nothing has been read out yet, so do not talk as if any item is in front of you. `
          : `Open with one short line of trash talk aimed at the creator, eight words or fewer, about ${OPENERS[Math.floor(Math.random() * OPENERS.length)]}, ${OPENER_SHAPES[Math.floor(Math.random() * OPENER_SHAPES.length)]}, in words of your own (the words here are the subject, not the line). Today's game is ${secret ? 'a draft where neither of you knows the category' : deck.title}. Nothing has happened yet, so do not mention past picks, past games or any item. `) + `${cohostReads ? '' : 'Do not explain the game or mention the budget. '}No item has been read out yet, so do not bid.`;
      set.cue(openingCue, true);
      advanceWhenQuiet = true;
      set.publish();
    },

    onCreatorSaid(text, startedAt) {
      if (phase === 'finished') {
        // Both transcribers can deliver the same request, in fragments and in full. The advice
        // remains true for this board and goes into the conversation just once, without a reply cue.
        if (discussingBoards && lastBoardAnswer && lastBoardAnswer !== remindedAnswer && ASKS_FOR_VOTE.test(text)) {
          remindedAnswer = lastBoardAnswer;
          const picks = (player: Player) => players[player].lineup.map(({ item }) => item.name).join(', ');
          set.inform?.(`They are asking for your vote about "${deck.goal}". Your picks: ${picks('cohost')}. The creator's picks: ${picks('creator')}. Your last answer to them was "${lastBoardAnswer}". If you already awarded the round, that is your vote unless they brought a new argument that changed it. If you only credited one pick, you can still vote for your own board. Answer briefly in your own words.`);
        } else if (discussingBoards && !verdictAsked && SETTLING_THE_DRAFT.test(text)) {
          verdictAsked = true;
          set.inform?.(`They are settling a point about "${deck.goal}". Hear the rest of their sentence. If their argument changes which board works better, say what won you over. If yours still works better, stand by the deciding pick. A fair point about one card can stand on its own. Use the items already on the boards; a new scenario or a new scoring rule does not answer them. A settled point carries forward. Nothing to add after that is fine.`);
        }
        return;
      }
      // What they last said, in their own words (not the cohost's report of it).
      if (!inCohostMove) {
        lastWords = { text, at: Date.now() };
        // (A number that could be a bid over the one standing, read the way their bids are, mishearings
        // and all; "the next one" and "why'd you go nine?" at nine are not that.)
        const heard = readSpokenMove(text);
        const over = highBid?.amount ?? 0;
        if ((heard?.kind === 'bid' && heard.amount > over) || numbersIn(text.replace(/\b(next|which|another|other|this|that|last|first) one\b/gi, '')).some((n) => n > over)) numberHeardAt = lastWords.at;
      }
      // Asked for the next one, the producer takes the first breath instead of waiting out a silence.
      if (advanceWhenQuiet && (asksForNext(text) || (phase === 'intro' && WANTS_START.test(text)))) {
        nextAskedAt = Date.now();
        // Asked for, and then they went on talking: the reader waits for a real pause (see nextIsLastWord).
        nextSoft = phase !== 'intro' && !nextIsLastWord(text);
      }
      // "Whatever." "All right, buddy." A while into an argument, that is them done with it.
      else if (advanceWhenQuiet && phase === 'sold' && Date.now() - settledAt >= 8000 && WINDS_DOWN.test(text)) (nextAskedAt = Date.now()), (nextSoft = false);
      const move = readSpokenMove(text);
      // Anything that is not plainly a move is talk, and talk is aimed at the cohost.
      if (!move || (move.kind === 'bid' && !move.sure)) {
        // Real talk only. A scrap ("bed 5", "Oh") is a bid or a noise the transcript got wrong, and the
        // cohost was being told to answer it as something said to it.
        // (A short question is real talk too: "Who's they?" "You scared?")
        if (text.trim().split(/\s+/).length >= 4 || (/\?\s*$/.test(text) && !/\d/.test(text))) {
          banter = text;
          banterAt = Date.now();
        }
        // Being told you are wrong may be an argument or a joke. The cue goes in while they are still
        // talking so the cohost can answer the point, without turning every roast into a fight to win.
        const arguing = /\b(no|nah|nope|wrong|not true|is not|isn't|aren't|you're (?:crazy|wrong|lying|insane)|that's (?:not|crazy|stupid|dumb|a lie)|are you (?:kidding|serious|crazy)|come on|overrated|better than|worse than|doesn't even|can't even|he's dead|he died|trash|garbage|stinks)\b/i.test(text);
        if (arguing && text.split(/\s+/).length >= 3 && startedAt !== lastArgueAt) {
          lastArgueAt = startedAt;
          feelings.feel('anger', 'argued', 0.12);
          (set.aside ? (note: string) => set.aside!(note) : (note: string) => set.cue(note))(
            `They just came back at your point: "${text.slice(0, 140)}". First hear whether it is a joke, a real argument, or both. If it is funny, a laugh or one short callback can be the whole answer: leave them room instead of turning every roast into a contest. If it is a real argument, answer the exact reason they gave with something actually true of the character or thing: a real scene, feat or weakness, named. Do not make a fact up. If their point holds, give them that exact point plainly and stop; no counter, subject change or last word is required. One or two sentences at most. Do not bid. ${GROUNDED_CREDIT}`,
          );
        }
        // Being insulted stings, once per outburst, and is worth remembering.
        const insult = text.toLowerCase().match(/\b(shut up|you suck|you'?re (?:so )?(?:trash|garbage|bad|dumb|stupid|cooked|an idiot|a bot|a robot)|idiot|dumbass|loser|clown|cheater|cheating)\b/);
        if (insult && startedAt !== lastInsultAt) {
          lastInsultAt = startedAt;
          feelings.feel('anger', 'insult', 0.2);
          remember(grudges, `they said "${insult[0]}" to you`);
        }
      }
      // With the cohost out of money, the creator's words decide the item: keep it, or dump it on the cohost.
      if (phase === 'choosing' && chooser === 'creator' && startedAt >= revealedAt) {
        if ((move?.kind === 'let-go' && !move.opening) || GIVES.test(text)) choose(false);
        else if (KEEPS.test(text)) choose(true);
        return;
      }
      // A line the creator began before this item was read out is about the last one.
      if (phase !== 'bidding' || startedAt < revealedAt) return;
      // "Next", and nothing else, with the item still open: they are walking away from it. With no bid
      // it is set aside; with the cohost's bid standing, the cohost can have it.
      // (Only once the item has been open a while: the same "next" that brought this item in can be
      // written down a second time just after it was read, and must not throw it away.)
      if (!move && current && Date.now() - revealedAt >= 6000 && CALLS_NEXT.test(text)) {
        if (!highBid) noTakers();
        else if (highBid.by === 'cohost') letGo('creator');
        return;
      }
      // Talk, or a number that was not plainly a bid, while the cohost's bid stands.
      if (highBid?.by === 'cohost' && (!move || (move.kind === 'bid' && !move.sure))) {
        if (stuckFor !== lastMoveAt) {
          stuckFor = lastMoveAt;
          stuck.reset();
        }
        stuck.said(text);
      }
      if (!move) return;
      if (move.kind === 'let-go') {
        // "You go." with a bid on the table is talk, not a pass: only the opening can be handed over that way.
        if (highBid && move.opening) return;
        if (highBid?.by === 'cohost') letGo('creator');
        else if (!highBid && !askedToOpen && canBid('cohost') && (openingPass !== 'cohost' || move.opening)) {
          // With no bids there is nothing to give up, but "you go" is a fair way to hand over the opening.
          askedToOpen = true;
          lastMoveAt = Date.now();
          set.cue(`The creator does not want to open on ${current!.name}. Open the bidding if you want it. ${openingOrder()}${draft ? ' If you would also pass, say that plainly instead.' : ''}`, !inCohostMove);
        } else if (highBid?.by === 'creator' && passNoted !== index) {
          // The creator cannot give up their own bid. Say so on screen, so they know where things stand.
          passNoted = index;
          set.announce(`You hold the bid at $${highBid.amount}. ${cohostName} has to beat it or give it up.`);
        }
        return;
      }
      if (move.sure) {
        judging += 1; // a plain bid overrides any check still pending on an earlier, vaguer version of the line
        creatorBids(move.amount);
      } else if (highBid?.by === 'cohost' && move.amount === highBid.amount && /\byou (?:can |could |may )?(?:have|take|keep)\b/i.test(text)) {
        // "You can have Wi-Fi for five", at the cohost's own five: the price is the one being conceded.
        letGo('creator');
      } else askReferee(text);
    },

    onSpokenTurn(by, text, startedAt) {
      if (discussingBoards && by === 'cohost' && text.trim()) lastBoardAnswer = text.trim().slice(0, 300);
      if (!draft || phase !== 'bidding' || highBid || startedAt < biddingFrom) return;
      const line = text.trim().replace(/’/g, "'");
      if (openingPass === by && TAKES_PASS_BACK.test(line)) openingPass = null;
      if (!DECLINES_OPENING.test(line)) return;
      if (openingPass && openingPass !== by) noTakers();
      else openingPass = by;
    },

    onCohostMove(move, args) {
      inCohostMove = true;
      try {
        // The cohost's model hears the creator directly, and hears short words far better than the written
        // transcript does. So it reports the creator's moves, and they go through the same door as speech.
        if (move === 'creator_bid' || move === 'creator_pass') {
          const amount = Math.round(Number(args.amount));
          if (move === 'creator_bid' && !(amount >= 1)) return { ok: false, reason: 'A bid has to be at least one dollar. Tell them so.' };
          // Giving an item up costs the creator the item, so it has to be what they said. The voice
          // service heard "three" (a bid too low to count) and reported it as a pass, and the item was
          // sold from under them. Their own words, as last heard, are the authority.
          if (move === 'creator_pass' && phase === 'bidding' && lastWords && Date.now() - lastWords.at < 5000) {
            const said = readSpokenMove(lastWords.text);
            if (said?.kind === 'bid' && said.sure) {
              const low = highBid && (said.amount < highBid.amount || (said.amount === highBid.amount && highBid.by === 'cohost'));
              return {
                ok: true,
                result: `They did not give it up: they said "${lastWords.text.slice(0, 60)}", which is a bid of $${said.amount}. ${
                  low
                    ? tooLow(said.amount)
                    : highBid?.by === 'creator'
                      ? `It is the high bid. Now answer it. ${answerOrder(highBid.amount)}`
                      : ''
                }`,
              };
            }
          }
          api.onCreatorSaid(move === 'creator_bid' ? `I bid ${amount}.` : 'I pass.', Date.now());
          // A bid that does not beat the one standing is not a bid, and the creator needs telling.
          if (move === 'creator_bid' && phase === 'bidding' && highBid && (amount < highBid.amount || (amount === highBid.amount && highBid.by === 'cohost'))) {
            return { ok: true, result: tooLow(amount) };
          }
          // A bid they have no money or no room for was refused on screen; the cohost is told too.
          if (move === 'creator_bid' && phase === 'bidding' && !(highBid?.by === 'creator' && highBid.amount === amount)) {
            if (full('creator')) return { ok: true, result: 'Their board is full, so they cannot bid on anything. Tell them so, in a few words of your own.' };
            if (amount > players.creator.budget) return { ok: true, result: `They do not have $${amount}: they have $${players.creator.budget} left, so it does not count. Tell them so, in a few words of your own.` };
          }
          const now = phase !== 'bidding' ? 'The item is settled.' : highBid ? `The high bid is $${highBid.amount}, held by ${toCohost(highBid.by)}.` : 'There is no bid yet.';
          return { ok: true, result: `Noted. ${now} ${phase === 'bidding' && highBid?.by === 'creator' ? `Now answer it. ${answerOrder(highBid.amount)}` : ''}` };
        }
        if (move === 'keep_it' || move === 'give_it') {
          if (chooser !== 'cohost') return { ok: false, reason: 'That is not yours to decide right now.' };
          return choose(move === 'keep_it');
        }
        if (move === 'creator_chose') {
          if (chooser !== 'creator') return { ok: true, result: 'Nothing is waiting on them right now.' };
          return choose(args.choice === 'keep');
        }
        if ((move === 'place_bid' || move === 'let_it_go') && phase === 'sold' && Date.now() - settledAt < 4000) {
          return { ok: true, result: `It is already settled${lastResult ? `: ${lastResult.item.name} went to ${toCohost(lastResult.winner)} for $${lastResult.price}` : ''}. No bid: one line about that.`, quiet: true };
        }
        // The same bid again is not a new bid, and not a mistake either: the voice service repeats a move now and then.
        if (move === 'place_bid' && phase === 'bidding' && highBid?.by === 'cohost' && highBid.amount === Number(args.amount)) {
          return { ok: true, result: `Your bid of $${highBid.amount} is already in.`, quiet: true };
        }
        const result = move === 'place_bid' ? bid('cohost', Number(args.amount), 'cohost') : move === 'let_it_go' ? letGo('cohost') : ({ ok: false, reason: 'No such move.' } as Result);
        return result.ok ? result : { ...result, state: `${highBid ? `High bid is $${highBid.amount} by ${toCohost(highBid.by)}.` : 'No bids yet.'} ${standing()}` };
      } finally {
        inCohostMove = false;
      }
    },

    onAction(action: GameAction) {
      switch (action.kind) {
        case 'keep':
        case 'give':
          if (chooser === 'creator') choose(action.kind === 'keep');
          break;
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
          if (!highBid) openers.pop();
          lastMoveAt = Date.now();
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
          // Moving on mid-item settles it first: the high bidder gets it, or it is set aside.
          if (phase === 'bidding') closeBidding();
          else if (phase === 'choosing') choose(true);
          else if (phase !== 'finished') reveal();
          break;
      }
    },

    tick() {
      const now = Date.now();
      const quiet = set.quietFor();
      const pace = set.pace();
      if (closing && now >= closing.from && (quiet >= 700 || now >= closing.from + CLOSING_WAITS_MS)) {
        const { run } = closing;
        closing = null;
        run();
      }
      if (advanceWhenQuiet) {
        const since = now - settledAt;
        // The first item waits for the opening line. After that the reader waits for them to finish talking.
        const due =
          phase === 'intro'
            ? firstItemDue({ since, quiet, pace, askedAt: nextAskedAt, soft: nextSoft, opened: set.recentLines().length > 0, atLatest: FIRST_ITEM_AT_LATEST })
            : // A cheap sale nobody fought over, or nothing left to bid on (the next thing is the hand-out):
              // one line each and on, not an argument to wait out.
              nextItemDue({ since, quiet, pace, askedAt: nextAskedAt, soft: nextSoft, after: quickTail || ending() ? 2000 : NEXT_ITEM_AFTER, gap: quickTail || ending() ? 900 : NEXT_ITEM_GAP, atLatest: NEXT_ITEM_AT_LATEST, owed: !!lastWords && wantsAnswer(lastWords.text) && !asksForNext(lastWords.text) && lastWords.at > (set.spokeAt?.() ?? 0) });
        if (due) reveal();
        else if (phase === 'intro' && !openingAskedAgain && since >= 5000 && quiet > 0 && set.recentLines().length === 0) {
          // The opening line can get lost in the first second of a session (a cough into the mic is enough).
          openingAskedAgain = true;
          set.cue(openingCue, true);
        }
        return;
      }
      if (phase === 'choosing' && current && chooser) {
        const waited = now - choiceAskedAt;
        // Nobody decides for ever: asked once more, and then the item simply stays with the one who has the money.
        if (waited >= CHOICE_AT_LATEST * pace) choose(true);
        else if (!choiceNeedled && waited >= CHOICE_NEEDLE_AFTER * pace && quiet >= 3000 * pace) {
          choiceNeedled = true;
          set.cue(
            chooser === 'cohost'
              ? `${current.name} is still waiting on you. Decide now, out loud: keep it (keep_it) or dump it on them (give_it). ${ANCHOR}`
              : `They still have not said what happens to ${current.name}. Push them to decide, in three to six words. ${ANCHOR}`,
            true,
          );
        }
        return;
      }
      if (phase !== 'bidding' || !current) return;
      if (!shown && now >= showAt) {
        shown = true;
        set.publish();
      }
      const sinceMove = now - lastMoveAt;
      if (sinceMove < 0) return; // the reader is still naming the item
      const idle = Math.min(quiet, sinceMove);
      // The cohost holds the bid and they are talking, with no bid or pass of theirs taken: they are
      // told where it stands and what to say. ("I'll pass. You can have Wi-Fi for five." was read as
      // talk, and they argued for half a minute over an item they thought was gone.)
      if (highBid?.by === 'cohost' && !unbeatable && stuckAt !== lastMoveAt && stuckFor === lastMoveAt && stuck.due(now, quiet, pace)) {
        stuckAt = lastMoveAt;
        set.announce(`${cohostName} holds ${current.name} at $${highBid.amount}. Bid higher, or say "pass".`);
      }
      if (!highBid) {
        if ((!askedToOpen || (jumped && !openReasked)) && idle >= COHOST_OPENS_AFTER * pace) {
          if (askedToOpen) openReasked = true;
          askedToOpen = true;
          set.cue(`Nobody has bid on ${current.name} yet. If you want it, open: ${openingOrder()} If you do not want it at any price, say two or three words of disgust instead and leave it.`, true);
        } else if (sinceMove >= NO_TAKERS_AFTER * pace && idle >= 1500 * pace) noTakers();
      } else if (highBid.by === 'creator' && answerAskedFor !== lastMoveAt && sinceMove >= ANSWER_AFTER * pace && quiet >= 1200 * pace) {
        // Their bid stands and the cohost has neither raised nor given the item up: it was talking when
        // they bid, or what it was told to do about the bid got lost under something else it was asked.
        // (24 November: "Take it." a second before "one dollar", then a memory to bring up; the food
        // sat at $1 for 44 seconds. "Are you gonna bid? Pass if you're gonna pass.")
        answerAskedFor = lastMoveAt;
        answerAskedAt = now;
        set.cue(`Their $${highBid.amount} on ${current.name} is still standing and you have not answered it. ${answerOrder(highBid.amount)}`, true);
      } else if (highBid.by === 'creator' && now - answerAskedAt < ANSWER_HOLD * pace) {
        // It has just been asked for its answer: the item does not go while it is drawing breath.
      } else if (unbeatable && highBid.by === 'cohost' ? (idle >= 1200 * pace && sinceMove >= 2500) || sinceMove >= 6000 : idle >= SOLD_AFTER * pace || (sinceMove >= SOLD_AT_LATEST * pace && (quiet >= 600 || sinceMove >= (SOLD_AT_LATEST + 10_000) * pace))) sell();
      else if (!needled && highBid.by === 'cohost' && idle >= NEEDLE_AFTER * pace) {
        // Nobody calls "going once" in this game, so the cohost does the job: when the creator sits on
        // its bid, it asks if they are in or out. That is their warning that the item is about to go.
        needled = true;
        set.cue(`They have gone quiet on your bid for ${current.name}. Lean on them, your way, in three to six words: ${NEEDLES[Math.floor(Math.random() * NEEDLES.length)]}. Not the words you used the last time they went quiet. No number from you. ${overused()}${ANCHOR}`, true);
      }
    },

    settle() {
      lastCohostBid = null;
    },

    onCohostSentence(sentence) {
      if (!spoken) return null;
      const amount = readCohostBid(sentence);
      if (phase !== 'bidding' || !current) {
        // A bid said at nothing: the creator heard a number, and there is nothing it can go on. (It said
        // "Six." a second after an item had gone to a bid it could not answer.) Only a line that is
        // nothing but a number, and not the price of the sale it is reacting to ("One dollar. You slept.").
        if (amount === null || phase !== 'sold' || sentence.trim().split(/\s+/).length > 3 || amount === lastResult?.price || Date.now() - settledAt > 6000) return null;
        return { refused: lastResult ? `${lastResult.item.name} has already gone to ${toCohost(lastResult.winner)} for $${lastResult.price}, so there is nothing to bid on. Say one line about that instead, with no number in it.` : 'Nothing is up for bidding right now. Say no number until the next item is read out.' };
      }
      if (highBid?.by === 'creator' && wrongHandoverPrice(sentence, highBid.amount)) {
        return { refused: `Their standing bid is $${highBid.amount}. Give the item up in your own words without a price.` };
      }
      if (amount !== null) {
        // Their number said back at them ("Five.") is an echo, and a number under the bid is talk.
        if (highBid && highBid.by === 'creator' && amount <= highBid.amount) return null;
        if (highBid?.by === 'cohost') {
          // It holds the bid. A number above its own, said after the creator has said a number, is its
          // answer to a bid of theirs that the producer's ears missed (the cohost hears a short word
          // better than any written account of it). Both of them heard it, so the board follows it.
          // Said to nobody, a number is talk.
          if (amount <= highBid.amount || !lastWords || lastWords.at <= lastMoveAt) return null;
          // After words of theirs with no number in them, it has bid against itself: they said something
          // unclear, it said "I'm going nine" over its own seven, and they asked why it went nine when
          // they had not bid. The board stays, and it takes the number back out loud.
          if (numberHeardAt <= lastMoveAt) {
            return { refused: `You already hold the bid on ${current.name} at $${highBid.amount} and they have not bid, so your ${numberInWords(amount)} does not count: it is still $${highBid.amount}, and it is on them to beat it or let it go. They heard you, so take it back in a few words, as yourself: brush it off, do not say sorry for it ("Forget that. Still seven."). Never raise your own bid.` };
          }
        }
        const result = api.onCohostMove('place_bid', { amount }) as { ok?: boolean; reason?: string };
        if (result.ok === false) return { refused: `${result.reason ?? 'That bid did not count.'} They heard it, so put it right now, out loud, in a few words and with no apology in them ("Scratch that."): a bid you can make, or "take it".` };
        // What the result of the call used to tell it, when they cannot answer.
        if (unbeatable) set.cue(`Nobody can beat your $${amount} on ${current.name}: it is yours. ${standing()}`);
        return { moved: numberInWords(amount) };
      }
      if (!cohostGivesUp(sentence) || highBid?.by !== 'creator') return null;
      const result = api.onCohostMove('let_it_go', {}) as { ok?: boolean; result?: string };
      if (result.ok === false) return null;
      // What the result of the call used to tell it: who has what now. It rides on the next thing asked.
      if (lastResult) set.cue(`${lastResult.item.name} went to the creator for $${lastResult.price}, as you said. ${standing()}`);
      return { moved: 'take' };
    },

    expectsCohostMove: () => spoken && phase === 'bidding' && !!current && (highBid ? highBid.by === 'creator' : jumped),

    quickRaise() {
      if (!spoken || phase !== 'bidding' || !current || highBid?.by !== 'creator' || !canBid('cohost')) return null;
      const over = highBid.amount;
      const want = wantOf(current);
      // What it does not care for it answers once, while it is cheap, and no further (see reveal()).
      const limit = want && want.want <= 3 && !theirLastSlot() ? Math.min(walkAway(), cheapUnder()) : walkAway();
      if (over >= limit) return null; // past what it is worth: giving it up takes words of its own
      const to = raiseOver(over);
      // (A bid they cannot answer ends the item: that is a line worth writing, not a bare number.)
      if (to > players.cohost.budget || to > limit + 1 || players.creator.budget <= to) return null;
      return { over, to };
    },

    onCohostSaid(line) {
      // "Take it for four." with no move made: the item sat unsold for 45 seconds while they talked
      // about something else. Said to a creator who holds the bid, giving it up is giving it up.
      // (Where it moves by speaking, each sentence has already been read for that: see onCohostSentence.)
      // It gave the item up at a price the creator had just said, and the board had not heard them say
      // it: "Oh my god, six?" "Take it for six." Its ears were better than the producer's. Their bid is
      // put in, and then its giving up counts.
      if (!spoken && phase === 'bidding' && current && highBid?.by === 'cohost' && lastWords && lastWords.at >= lastMoveAt && Date.now() - lastWords.at < 8000) {
        const gave = readSpokenMove(line);
        const theirs = readSpokenMove(lastWords.text);
        if (gave?.kind === 'let-go' && !gave.opening && theirs?.kind === 'bid' && theirs.sure && theirs.amount > highBid.amount && !wrongHandoverPrice(line, theirs.amount)) {
          inCohostMove = true;
          try {
            if (bid('creator', theirs.amount, 'voice').ok) letGo('cohost');
          } finally {
            inCohostMove = false;
          }
          return;
        }
      }
      if (spoken || phase !== 'bidding' || !current || highBid?.by !== 'creator') return;
      // (Read the way the creator's own words are: "I'll take it for six", "Take it easy" and "Keep it
      // up" have the words in them and are not giving anything up.)
      const said = readSpokenMove(line);
      if (said?.kind !== 'let-go' || said.opening) return;
      if (wrongHandoverPrice(line, highBid.amount)) {
        set.cue(`Their standing bid is $${highBid.amount}. Give the item up in your own words without a price.`, true);
        return;
      }
      inCohostMove = true; // it has said its piece: the sale is noted, not asked about
      try {
        letGo('cohost');
      } finally {
        inCohostMove = false;
      }
    },

    retract() {
      const move = lastCohostBid;
      lastCohostBid = null;
      if (!move || phase !== 'bidding' || !current || move.item !== index || highBid?.by !== 'cohost' || highBid.amount !== move.amount) return null;
      highBid = move.highBid;
      undoStack.pop();
      openers.length = move.openers;
      cohostIsIn = move.wasIn;
      // The floor is open again, and the clocks start again from here.
      askedToOpen = false;
      needled = false;
      unbeatable = false;
      lastMoveAt = Date.now();
      set.publish();
      return `Your bid of $${move.amount} on ${current.name} was never heard: you were cut off before a word of it was out, so it is off the board. ${highBid ? `The high bid is $${highBid.amount}, held by ${toCohost(highBid.by)}.` : 'There is no bid on it yet.'} If you still want it, bid again when they have finished, and say it.`;
    },

    state,

    logEntry() {
      const lineup = (who: Player) => players[who].lineup.map((slot) => ({ item: slot.item.name, price: slot.price }));
      const shownNow = state();
      return {
        format: 'blind-auction',
        title,
        style: draft ? 'draft' : 'lineup',
        phase,
        itemNumber: shownNow.itemNumber,
        itemCount: sealed.length,
        slots: deck.slots,
        item: shownNow.current?.name,
        highBid,
        // The goal goes into the recording from the first frame, secret or not: the viewer is shown it the whole time.
        category: deck.goal,
        secret,
        chooser,
        budgets: { creator: players.creator.budget, cohost: players.cohost.budget },
        lineups: { creator: lineup('creator'), cohost: lineup('cohost') },
        lastResult: lastResult && { item: lastResult.item.name, winner: lastResult.winner, price: lastResult.price },
      };
    },

    character() {
      // What it did says what it wants: it paid for what it has, and it let the rest go. The next time
      // a thing comes up it starts from there.
      const at = new Date().toISOString();
      const out: Record<string, Want> = {};
      for (const item of sealed) {
        const before = wantOf(item);
        const mine = players.cohost.lineup.find((slot) => slot.item === item);
        const theirs = players.creator.lineup.find((slot) => slot.item === item);
        if (!before && !mine && !theirs) continue;
        // Paid a lot for it: it wanted it more than it thought. Let it go for nothing: less.
        const shift = mine && mine.price >= deck.budget * 0.3 ? 1 : theirs && theirs.price <= 2 ? -1 : 0;
        out[thing(item.name)] = { want: Math.max(1, Math.min(10, (before?.want ?? (mine ? 7 : 4)) + shift)), why: before?.why ?? '', at };
      }
      return { wants: out, mood: feelings.leave() };
    },

    memories() {
      // Only a game that got somewhere is worth remembering.
      if (history.length < 3) return [];
      const priciest = players.creator.lineup.reduce<{ name: string; price: number } | null>((top, slot) => (!top || slot.price > top.price ? { name: slot.item.name, price: slot.price } : top), null);
      const out = notable.slice(-3).map((what) => `in an earlier game ${what}`);
      if (priciest && priciest.price >= deck.budget * 0.4) out.push(`in an earlier game they blew most of their money on ${priciest.name}`);
      return out;
    },
  };
  return api;
}
