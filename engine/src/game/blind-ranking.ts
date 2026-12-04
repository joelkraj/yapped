import { readWants, reasonFor, thing, wantsAsk, WANTS_WRITER, type Want } from '../cohost/character.js';
import type { RankingCommand } from '@yapped/game-core';
import { dealt, shuffle, withMust } from './deal.js';
import type { GameAction, GameItem, Player, RankingDeck, RankingState } from '@yapped/shared';
import { createFeelings } from '../cohost/feelings.js';
import type { Game, GameOptions, Set } from './game.js';
import { createAsker } from '../cohost/chemistry.js';
import { ANCHOR, CALLS_NEXT, PLAYER_LAYER, PRODUCER_VOICE, WANTS_START, WINDS_DOWN, asksForNext, firstItemDue, nextIsLastWord, nextItemDue, wantsAnswer, talkingPast, givingGround } from './player.js';
import { numberInWords } from './spoken.js';
import { argueAhead, argueFrom, prepareArguments } from './arguments.js';
import { openRankingTable } from './ranking-table.js';

// Pacing at normal speed, in ms. The creator's pace setting scales all of it. The producer waits: the
// agonising over where something goes, and the argument after, are the show.
/** The first item waits for the cohost's opening line to be said, or this long if it never comes. */
const FIRST_ITEM_AT_LATEST = 12_000;
/** After both have placed, the next item waits at least this long... */
const NEXT_ITEM_AFTER = 3500;
/** ...and then for this much unbroken silence. While they are still going at each other, it waits. */
const NEXT_ITEM_GAP = 3000;
/** A backstop only. */
const NEXT_ITEM_AT_LATEST = 90_000;
/** After the last item has been argued this long, the ending takes a shorter breath than a next item does. */
const LAST_ITEM_ARGUED = 20_000;
const LAST_ITEM_GAP = 1500;
/** The cohost is due to place and has not. It is told again after this much silence. */
const COHOST_OWES_AFTER = 2800;
/** The creator is deciding. After this long the cohost needles them, once. */
const NEEDLE_AFTER = 15_000;

const other = (player: Player): Player => (player === 'creator' ? 'cohost' : 'creator');

const WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const ORDINALS: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10 };
const N = `(\\d{1,2}|${Object.keys(WORDS).join('|')})`;
const FILLER = '(?:like |probably |maybe |about |definitely |easily |my |a |number |spot |at |in |as |gotta be |got to be |has to be |have to be |gonna be |going to be |should be |must be )*';
/**
 * A rank as a transcriber writes it down when it mishears one: "that's true" for "that's two". Only
 * trusted for a line that is nothing else, and only while the creator's rank is owed.
 */
const SOUNDS_LIKE: Record<string, number> = { won: 1, tu: 2, tree: 3, fore: 4, fife: 5, ate: 8 };
/**
 * Words that are sometimes a number heard wrong and are just as often talk: "That's true." is what a
 * person says back to "that sounds like torture". These lock nothing. The screen asks for the number.
 */
const MAYBE_RANK = /^\W*(?:(?:that'?s|it'?s|uh+|um+|okay|ok|so|yeah|i'?d say|i say)\W+)*(?:true|too|to|free|for|sex)\W*$/i;
const MISHEARD = new RegExp(`^\\W*(?:(?:that'?s|it'?s|uh+|um+|okay|ok|so|yeah|i'?d say|i say)\\W+)*(${Object.keys(SOUNDS_LIKE).join('|')})\\W*$`, 'i');
/** The line the reader closes the game with: the question the viewers are left to answer. */
const FINAL_LINE = "That's all of them. Whose list is right?";
/** What the opening line of trash talk is about, so it is not the same line every game. */
const OPENERS = [
  'what they are about to overrate',
  'which one they will waste their number one on',
  'how fast they are going to regret their first pick',
  'how easy this is going to be for you',
  'the mess their last list was',
  'how they always save number one for nothing',
  'the pick they will put dead last and be wrong about',
  'how long they take to say one number',
  'the excuse they will make when the last one has nowhere to go',
  'which of you the viewers are going to side with',
];
/** And shapes to say it in, so the same angle does not come out as the same sentence. */
const OPENER_SHAPES = ['as a prediction', 'as a bet you are offering them', 'as a warning', 'as a question you already know the answer to', 'as fake sympathy', 'as a dare'];
/** A number said as a rank: "number three", "put him at two", "that goes at four", "it's a five". */
const AS_RANK = new RegExp(`\\b(?:number|spot|slot|rank|position|at|(?:i|we)(?:'ll| will|'d| would)? take|give (?:it|him|her|that|them|this) (?:a |an )?|give me|put(?:ting)?(?: (?:it|him|her|that|them|this))?|goes?|going|it'?s|that'?s|he'?s|she'?s|they'?re|i(?:'ll| will) (?:go|say)|i(?:'m| am) (?:going|saying))\\s+${FILLER}${N}\\b(?!\\s+(?:of|more|time|thing|point|second|sec|minute|day|dollar|buck|percent|or|and)s?\\b)`, 'g');
const AS_ORDINAL = new RegExp(`\\b(${Object.keys(ORDINALS).join('|')}|last|bottom|top)\\b(?!\\s+(?:of all|time|thing|off))`, 'g');
const BARE = new RegExp(`^(?:okay|ok|um|uh|yeah|fine|easy|no|nah|\\s)*(?:number\\s+)?${N}[.!]*$`);
const NEGATED = /\b(?:not|never|no way|ain't|can't|cannot|won't)\b|n't\b/;
/** Asks for an order a person with opinions would give, not the safe one. */
const TASTE_WRITER = `You are one of two players in a party game where each ranks a short list of things from best to worst and then has to defend it out loud. Give YOUR order. Have real opinions: rank by what you would honestly rather have or live with, and let one or two of your places be ones most people would argue with, as long as you could defend them in a sentence. Reply with the names only, exactly as given, one per line, best first, numbered. Nothing else.`;

/** The names from a numbered list, in order. Null unless every name is there exactly once. */
export function readTaste(reply: string | null | undefined, names: string[]): string[] | null {
  if (!reply) return null;
  const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const byPlain = new Map(names.map((name) => [plain(name), name]));
  const order: string[] = [];
  for (const raw of reply.split(/\r?\n/)) {
    const name = byPlain.get(plain(raw.replace(/^\s*\d+[.):-]?\s*/, '').replace(/\s*\(.*$/, '')));
    if (name && !order.includes(name)) order.push(name);
  }
  return order.length === names.length ? order : null;
}

/** A refusal right behind a leading number: "Three I don't think so", "Two, never". A "not" further on is in the reasons. */
const REFUSES = /\b(?:don't|do not|wouldn't|would not|won't|can't|cannot|never|not sure|not putting|not going|i'?m not)\b/i;
/** A rank that opens a sentence, with the talk about it following: "Three I'm pretty sure...", "Two because it is useless". */
const HEAD = new RegExp(`^(?:okay|ok|um|uh|yeah|fine|easy|so|\\s)*${N}\\s+(?:i|i'm|im|i am|it|it's|its|that|that's|because|cause|for sure|easy|obviously|definitely|no question|pretty)\\b`);

/** The rank the creator is giving the item in this line, 1-based, if they are giving one. With several, the last wins. */
export function spokenRank(said: string, slots: number): number | null {
  const toRank = (word: string) => (word in WORDS ? WORDS[word]! : word in ORDINALS ? ORDINALS[word]! : word === 'last' || word === 'bottom' ? slots : word === 'top' ? 1 : Number(word));
  let found: number | null = null;
  for (const raw of said.toLowerCase().replace(/,/g, '').split(/(?<=[.!?])\s+/)) {
    const sentence = raw.trim();
    // The rank said first and the reasons after it, in one breath with no full stop: "Three I'm pretty
    // sure you can turn it off I don't know what you're talking about". The "don't" in the reasons
    // used to make the whole sentence a refusal, and the creator had to say the rank again a minute later.
    const head = HEAD.exec(sentence);
    if (head && !REFUSES.test(`${head[0]} ${sentence.slice(head[0].length).split(/\s+/).slice(0, 3).join(' ')}`) && !(/^one$/i.test(head[1]!) && /\s(?:i|i'm|im|i am|it|it's|its|that|that's)$/i.test(head[0]))) {
      const rank = toRank(head[1]!);
      if (rank >= 1 && rank <= slots) found = rank;
      continue;
    }
    // A question or a refusal is not a placement: "Should I put him at one?" "I'm not putting that at two."
    if (!sentence || sentence.endsWith('?') || NEGATED.test(sentence)) continue;
    const bare = BARE.exec(sentence);
    const hits = bare ? [bare[1]!] : [...sentence.matchAll(AS_RANK)].map((m) => m[1]!).concat([...sentence.matchAll(AS_ORDINAL)].map((m) => m[1]!));
    for (const hit of hits) {
      const rank = toRank(hit);
      if (rank >= 1 && rank <= slots) found = rank;
    }
  }
  return found;
}

const readerLine = (item: GameItem, first: boolean) => `${first ? 'First up' : 'Next'}: ${item.name}.`;

/**
 * Blind ranking, played the way it is played on camera.
 *
 * A reader names things one at a time from a sealed, shuffled deck. Each player locks every one into a
 * rank on their own board before the next is known, and nothing ever moves. So an early generous rank is
 * regretted out loud two items later, and that regret, and the argument over where each thing went, is
 * the game. Nobody wins on points: the two boards are shown side by side and the viewers decide.
 *
 * Nobody, including the cohost's model, is told an item before the reader says it.
 */
export function createBlindRanking(deck: RankingDeck, set: Set, remembered: string[] = [], options: GameOptions = {}): Game {
  /** The cohost moves first and speaks after (see GameOptions). Every cue and result below is worded for the order in use. */
  const moveFirst = options.moveFirst === true;
  const slots = Math.max(2, Math.min(deck.slots ?? 5, deck.items.length, 10));
  // Its luck and its clock: Math.random and Date.now unless the session hands it others (a replay, a
  // test). Looked up as they are used, so a test that swaps the globals still reaches the game.
  const dice = options.dice ?? (() => Math.random());
  const clock = options.now ?? (() => Date.now());
  // The new thing a game of this week is about comes late, when the good ranks are gone.
  const sealed = withMust(dealt(deck.items, options.order, dice), slots, options.order ? [] : deck.must, true, dice);
  // Things to argue from, written for each item while the game is still being set up (see arguments.ts).
  const material = prepareArguments(set, sealed, `Game: blind ranking. Each player ranks ${deck.topic}, 1 is best and ${slots} is worst. The other player either ranks an item high or ranks it low.`);
  /**
   * The rules are the portable core's (see ranking-table.ts): every move below is made through `play`,
   * and the boards, the ranks and the phase are what its events leave. Everything else here (what the
   * cohost is told, when the reader goes on, the cohost's sealed rank) is the studio's own.
   */
  const table = openRankingTable(
    deck,
    sealed,
    slots,
    {
      // A curated or seeded order keeps its own name; only an order with no production behind it is a replay.
      source: options.order ? (options.production?.order?.source === 'curated' || options.production?.order?.source === 'seeded' ? options.production.order.source : 'replay') : 'shuffle',
      ...(options.order && options.production?.order?.committedAt ? { committedAt: options.production.order.committedAt } : {}),
      seed: options.production?.order?.seed ?? `${deck.id}@${new Date(clock()).toISOString()}`,
    },
    clock,
    (entry) => set.record?.(entry),
  );
  const { boards, placed } = table;
  let phase: RankingState['phase'] = table.phase();
  /** A move through the rules: refused, with the reason, or made, and the phase brought up to date with it. */
  const play = (command: RankingCommand) => {
    const moved = table.play(command);
    phase = table.phase();
    return moved;
  };
  let index = -1;
  let current: GameItem | null = null;

  let settledAt = clock();
  let advanceWhenQuiet = false;
  /** When the creator asked the producer, out loud, for the next item (or to start). 0 if they have not. */
  let nextAskedAt = 0;
  let nextSoft = false; // the request for the next one was followed by more talk
  /** The rank the cohost last locked in ahead of the creator, in case its line is never said and it has to be taken back. */
  let lastCohostPlace: { item: number; rank: number } | null = null;
  let nextNoted = -1; // the item on which the creator was last told to rank it before asking for the next
  /** An item they agreed on, or the last one: there is nothing to wait out, so the reader moves on at the first breath. */
  let quickTail = false;
  const ground = givingGround(dice);
  const asker = createAsker();
  let owedAt = 0; // when the creator last said something an answer is owed to
  let owedText = ''; // and what it was
  /** They are talking about the item and their rank has not been taken (see talkingPast). Said once an item. */
  const stuck = talkingPast();
  let stuckSaid = false;
  /** Which of them had only one rank left for the item on the table, and so did not choose it. */
  let forced: Record<Player, boolean> = { creator: false, cohost: false };
  /** The creator ranked out loud and the cohost was left to answer what it heard. If it turns out to say nothing, it is asked. */
  let reactionOwed: { at: number; lines: number; last: string; cue: string } | null = null;
  let readAt = 0; // when the reader finishes naming the item
  let openingCue = '';
  let openingAskedAgain = false;
  let cohostDueAt = 0; // when the cohost was last told to place
  let cohostProdded = false;
  let needled = false;
  let inCohostMove = false;
  let lastRefused = '';
  let maybeAsked = -1; // the item on which the creator was last asked whether a line was a rank
  const feelings = createFeelings();
  const stung = new Set<number>();
  /** Placements worth bringing up next time. */
  const notable: string[] = [];

  const open = (player: Player) => boards[player].flatMap((slot, i) => (slot ? [] : [i + 1]));
  /** The words that show a rank has been said: the number, and the ways the rules themselves say the top and the bottom ("Dead last"). */
  const saysRank = (rank: number) => [String(rank), numberInWords(rank), Object.keys(ORDINALS)[rank - 1] ?? '', ...(rank === slots ? ['last', 'bottom'] : []), ...(rank === 1 ? ['top'] : [])].filter(Boolean);
  const boardText = (player: Player) => boards[player].map((slot, i) => `${i + 1}. ${slot?.name ?? '(open)'}`).join(', ');
  /**
   * The cohost's own order for the things in this game, best first, written before the first one is
   * read. Where the creator commits first, the cohost used to hear their rank and then choose its own,
   * and it chose theirs both times ("You copied me. You're not allowed to do that."). Now its rank for
   * such an item is set before they speak. Empty until the order is in, and the game runs as it did.
   */
  const taste: string[] = [];
  /**
   * How much it wants each thing, and why: decided as the character it is, and the same as it decided
   * the last time the thing came up (see cohost/character.ts). Its order is these, best first.
   */
  const wants: Record<string, Want> = {};
  if (options.character?.mood) feelings.seed(options.character.mood);
  void set
    .think?.(WANTS_WRITER, wantsAsk(options.character?.who ?? 'A player with strong, uneven opinions of their own.', `The game: each player ranks ${deck.topic}, 1 is best and ${slots} is worst.`, shuffle(sealed, dice), options.character?.wants ?? {}))
    .then((reply) => {
      const read = readWants(reply, sealed.map((item) => item.name));
      if (!read) return;
      Object.assign(wants, read);
      // (Ties keep the order they were dealt in.)
      taste.push(...[...sealed].sort((a, b) => read[thing(b.name)]!.want - read[thing(a.name)]!.want).map((item) => item.name));
    })
    .catch(() => undefined);
  /** The open rank nearest to where the cohost's own order has this item, or null when there is no order. */
  const ownRank = (name: string): number | null => {
    const at = taste.indexOf(name);
    const free = open('cohost');
    if (at < 0 || !free.length) return null;
    const ideal = 1 + Math.round((at / Math.max(1, taste.length - 1)) * (slots - 1));
    return free.reduce((best, rank) => (Math.abs(rank - ideal) < Math.abs(best - ideal) ? rank : best));
  };
  let decided: number | null = null; // its rank for the current item, where it was set before they spoke
  /**
   * That rank, locked by the game itself when the item is read and kept off both boards until the
   * creator's is in. Told only to "keep it to yourself and place it after them", the cohost did, but
   * nobody could see that it had not simply followed them: "you copied me" had no answer. Now the
   * screen shows a sealed rank from the moment the item is read, and it opens when theirs lands.
   */
  let sealedRank: number | null = null;
  /**
   * The seal has opened and the cohost has yet to say its rank out loud. They can see it; a viewer of
   * the Short should hear it too, and told only once, at the reveal, it said it one time in two. Its
   * next line is looked at: if the number is not in it, it is asked for, once.
   */
  let rankOwed: { rank: number; item: number; lines: number; last: string; unsaid: boolean } | null = null;
  const saidRank = (line: string, rank: number) => new RegExp(`\\b(?:${saysRank(rank).join('|')})\\b`, 'i').test(line);
  /** Open the seal: the cohost's rank goes on its board. Called with the creator's rank just placed. */
  const unseal = () => {
    const rank = sealedRank;
    sealedRank = null;
    if (rank === null || !current || placed.cohost !== null || boards.cohost[rank - 1]) return;
    // The seal opening is the cohost's move, made for it: a place like any other.
    if (!play({ type: 'place', seat: 'cohost', rank }).ok) return;
    forced.cohost = false;
  };
  const privately = () => `For your eyes only. Your board: ${boardText('cohost')}. Their board: ${boardText('creator')}.`;
  /** How far apart the two of them put the item that was just placed. */
  const gap = () => Math.abs((placed.creator ?? 0) - (placed.cohost ?? 0));

  function reveal() {
    advanceWhenQuiet = false;
    nextAskedAt = 0;
    lastCohostPlace = null;
    quickTail = false;
    reactionOwed = null;
    rankOwed = null;
    stuck.reset();
    stuckSaid = false;
    forced = { creator: false, cohost: false };
    index += 1;
    const item = sealed[index];
    // The rules name the next item, or end the game after the last.
    play({ type: 'next' });
    if (!item) return finish();
    current = item;
    needled = false;
    cohostProdded = false;
    feelings.beat();
    const readMs = set.read(readerLine(item, index === 0));
    readAt = clock() + readMs;
    // They take it in turns to commit first, starting with the creator.
    const cohostFirst = index % 2 === 1;
    const lastOne = open('cohost').length === 1;
    const blurb = item.blurb ? ` (${item.blurb})` : '';
    decided = cohostFirst || lastOne ? null : ownRank(item.name);
    sealedRank = decided;
    // What it thinks of the thing goes with every item, not only the ones it ranks second: committing
    // first it was told nothing, put a thing it liked last, and later defended one it cannot stand.
    const want = wants[thing(item.name)];
    const feels = !want ? '' : want.want >= 8 ? 'you love this one' : want.want <= 3 ? 'you cannot stand this one' : 'you can take or leave this one';
    const lean = want && !lastOne ? ` Privately: ${feels}${want.why ? ` (${reasonFor(want)})` : ''}, so of your open ranks it belongs at ${ownRank(item.name) ?? open('cohost')[0]}.` : '';
    const noChoice = !want || !lastOne ? '' : want.want <= 3 && open('cohost')[0]! <= Math.ceil(slots / 2) ? ` You cannot stand this thing${want.why ? ` (${reasonFor(want)})` : ''} and you are stuck putting it that high: you are sore about it, you blame the order they came in, and you do NOT say anything good about it.` : want.want >= 8 && open('cohost')[0]! > Math.ceil(slots / 2) ? ` You love this thing${want.why ? ` (${reasonFor(want)})` : ''} and you are stuck putting it that low: it hurts, and you say so.` : '';
    cohostDueAt = cohostFirst ? readAt : 0;
    set.cue(
      `The reader just read out the next one: ${item.name}${blurb}. ${privately()} Your open ranks: ${open('cohost').join(', ')}. ` +
        (lastOne
          ? `You have one rank left, so it goes at ${open('cohost')[0]} whether you like it or not.${noChoice} ${moveFirst ? 'Call place_item first, without a word, then say what you think of that in one line.' : 'Say what you think of that in one line, and call place_item.'}`
          : cohostFirst
            ? moveFirst
              ? 'You commit first on this one. Call place_item with your rank first, without a word. Then, in one breath: a reaction to it in a few words, where you put it, and why. You do not know what is still to come, and that is the whole problem: say so if this one scares you.' + lean
              : 'You commit first on this one. React to it in a few words, then say where it goes and why in the same breath, and call place_item. You do not know what is still to come, and that is the whole problem: say so if this one scares you.' + lean
            : `They commit first on this one, so do NOT place yours yet. React to it, to them, in two or three words of your own (${shuffle(['"Oh no."', '"Easy."', '"That one hurts."', '"Finally."', '"Here we go."', '"You will get this wrong."', '"Careful."', '"Big one."'], dice).slice(0, 3).join(' ')}: that sort of thing, not those words), and stop there.${
                decided === null
                  ? ''
                  : ` Your own rank for it is already locked, before they have said a word: ${decided}. It is sealed: they can see that you have one, not what it is. Do not say it or hint at it yet, and call nothing for it. On this item you make NO calls at all, not place_item and not creator_placed: the producer hears their rank, and the moment it is in, your seal opens by itself. When you hear them say their rank, answer at once, out loud: your first word is your rank ("${numberInWords(decided)}"), then why, then go at where they put it. ${wants[thing(item.name)]?.why ? `Why it is there: ${reasonFor(wants[thing(item.name)])}. ` : ''}If they land on ${decided} too, you had it there first, and the screen shows it: say so.${argueAhead(material.of(item), item.name, open('creator').some((free) => free > decided!), open('creator').some((free) => free < decided!))}`
              }`) +
        ` ${ANCHOR}`,
      // Always asked, not just noted: a note waits for the next thing that is asked, and until then the
      // cohost does not know what the reader has read.
      true,
      0,
    );
    set.publish();
  }

  type Result = { ok: true; result: string; mustSay?: string[]; sayIt?: string; quiet?: boolean } | { ok: false; reason: string };

  function place(by: Player, rank: number, source: 'voice' | 'hand' | 'cohost'): Result {
    // (Whether it had any choice, from the board as it stood.)
    const onlyOne = open(by).length === 1;
    // Said, tapped or called, it is the same move, and the rules give the reason when it does not count.
    const moved = play({ type: 'place', seat: by, rank });
    if (!moved.ok) return { ok: false, reason: moved.reason };
    forced[by] = onlyOne;
    const item = current!;
    // A first or last place is the kind of thing that gets thrown back at someone.
    if (by === 'creator' && (rank === 1 || rank === slots)) notable.push(`they put ${item.name} ${rank === 1 ? 'at number one' : 'dead last'} in a blind ranking of ${deck.topic}`);

    const opening = by === 'creator' && sealedRank !== null;
    if (opening) unseal();
    if (placed[other(by)] !== null) {
      const result = bothPlaced(by, source);
      // Its rank is on the board now and it has not said it. (Where it reported their rank itself,
      // what it got back for that asks for the number, and chases it.)
      if (opening && !inCohostMove && placed.cohost !== null) rankOwed = { rank: placed.cohost, item: index, lines: set.recentLines().length, last: set.recentLines().at(-1) ?? '', unsaid: false };
      return result;
    }

    set.publish();
    if (by === 'creator') {
      cohostDueAt = clock();
      cohostProdded = false;
      // A spoken rank already has the cohost composing a reply; one made by hand needs a cue.
      if (!inCohostMove) set.cue(
        `They locked ${item.name} in at ${rank}. ${privately()} ${
          moveFirst
            ? `Now yours: call place_item with your rank first, without a word. Then, in one breath, react to where they put it${rank === 1 || rank === slots ? ', because that is a wild place for it' : ''}, and say your own rank and why.`
            : `Now yours. React to where they put it first, in a few words${rank === 1 || rank === slots ? ', because that is a wild place for it' : ''}, then say your own rank and why, and call place_item.`
        } Your open ranks: ${open('cohost').join(', ')}.${decided !== null && open('cohost').includes(decided) ? ` Your own rank for it was settled before they spoke: ${decided}.` : ''} ${ANCHOR}`,
        source === 'hand',
      );
      return { ok: true, result: `Locked in at ${rank}.` };
    }
    lastCohostPlace = { item: index, rank };
    // It has committed before they have. If they then rank by voice, nothing else reaches it before the
    // argument, so what it may need goes with this: for the thing if they can still go lower, against
    // it if they can still go higher.
    const ahead = argueAhead(material.of(item), item.name, open('creator').some((free) => free > rank), open('creator').some((free) => free < rank));
    return {
      ok: true,
      result:
        (moveFirst
          ? `${item.name} is locked in at ${rank} on your board, and it can never move. Now say it to them, once: a reaction to it in a word or three, then your rank and why, in a short sentence. Then stop: it is their turn to place it.`
          : `${item.name} is locked in at ${rank} on your board, and it can never move. Now stop: it is their turn to place it. If they take a while, pressure them.`) + ahead,
      quiet: true,
      mustSay: saysRank(rank),
      sayIt: `You locked ${item.name} in at ${rank} but did not say so, so they do not know. Tell them now, once: where you put it, and why in a few words.`,
    };
  }

  /** Both have locked the item in. This is where they argue. */
  function bothPlaced(last: Player, source: 'voice' | 'hand' | 'cohost'): Result {
    const item = current!;
    const [mine, theirs] = [placed.cohost!, placed.creator!];
    lastCohostPlace = null;
    settledAt = clock();
    advanceWhenQuiet = true;
    const apart = gap();
    if (apart >= 2) feelings.feel('anger', 'disagreed', 0.15);
    const lastItem = index >= sealed.length - 1;
    // (The last one used to be hurried on like an agreed one. Their best point of a game, "what am I
    // going to do with invisibility? I already have shape-shifting", was answered by the reader asking
    // whose list is right.)
    quickTail = apart === 0;
    const feeling = feelings.direction(true);
    // (Where its rank was sealed, it has not said it yet: nothing it called put it there.)
    const wasSealed = last === 'creator' && decided === mine && source !== 'cohost';
    let asking = false; // this time it asks them how they got there, and argues with the answer
    const told =
      `Both in: ${wasSealed ? `your sealed rank is open, and it shows ${item.name} at ${mine}; they put it at ${theirs}. Say yours out loud first ("${numberInWords(mine)}"), then the rest.` : `you have ${item.name} at ${mine}, they have it at ${theirs}. You have said your ${numberInWords(mine)} out loud already, so this line does not open with your number again: it starts from THEIR ${numberInWords(theirs)}.`} ${privately()} ` +
      // A rank that was the only one left was not a choice, and arguing with it as one misses the moment.
      (forced.creator && !forced.cohost ? `They did not choose ${theirs}: it was the only rank they had left, and they know it is wrong. Do not argue as if they picked it: rub in what they spent the better rank on. ` : '') +
      (apart === 0
        ? wasSealed
          ? // Its rank was in before theirs and they could not see it: nobody copied anybody, and the screen showed as much.
            'You agree, which is no fun. Yours was sealed before they said a word, and they saw the lock: you had it there first, so nobody copied anybody. One short line saying so, and why it belongs there.'
          : last === 'creator'
          ? 'You agree, which is no fun: one short line on why you are both right, or why they only copied you.'
          : // They went first. "Two. You just can't stop copying me." was said to a creator who had said two before it had.
            `You agree, which is no fun. They said theirs first, so never say they copied you. One short line${decided === mine ? ': you had it there before they opened their mouth, and say why it belongs there' : ' on why it belongs there, in your own reason, not theirs'}.`
        : (asking = !(forced.creator && !forced.cohost) && asker.next(dice()))
          ? `You are ${numberInWords(apart)} place${apart === 1 ? '' : 's'} apart, and you want to know how they got there. Do not argue yet: ask them, in six words or fewer, a real question about THEIR ${numberInWords(theirs)}, and stop there. What they answer is what you argue with next.`
        : apart >= 2
          ? `You are ${numberInWords(apart)} places apart, so one of you is badly wrong, and it is them. Tell them why, with a real reason you fully believe, the more specific the better. They will argue, and that is the point.`
          : // (In a list of five most disagreements are one place, and they are argued like any other.)
            'You are a place apart, and a place is worth fighting for. Say why yours is the right one, with a real reason. They will argue, and that is the point.') +
      // Which side it is on is known now: it has the thing higher than they do, or lower.
      (apart === 0 || (forced.creator && !forced.cohost) ? '' : argueFrom(material.of(item), item.name, mine < theirs ? 'for' : 'against')) +
      // Now and then it loses one, or will not be told (see givingGround).
      (apart === 0 || asking || forced.cohost ? '' : ground.next()) +
      ` They can see both boards, so do not read them out. ${lastItem ? '' : 'Nothing happens until the two of you are done, so there is no hurry. The next one has not been read yet, so do not rank anything. '}${feeling.text ? `${feeling.text} ` : ''}${ANCHOR}`;
    set.sound('lock');
    set.publish();
    if (last === 'creator') {
      // Made by hand, nothing has prompted the cohost, so it is asked. Said out loud, the cohost is
      // already answering what it heard: asked as well, it reacts twice. So the cue goes along as a
      // note, and is only asked if it turns out to have said nothing (see tick).
      if (source === 'hand') set.cue(told, true);
      else if (!inCohostMove) {
        // (For that answer only: left to ride on the next thing asked, it drew a second reaction, or
        // reached the cohost with the next item, still saying nothing had been read.)
        if (set.aside) set.aside(told);
        else set.cue(told, false);
        reactionOwed = { at: clock(), lines: set.recentLines().length, last: set.recentLines().at(-1) ?? '', cue: told };
      }
      return { ok: true, result: `Locked in at ${theirs}.` };
    }
    return {
      ok: true,
      result: moveFirst ? `${item.name} is locked in at ${mine} on your board. Now say your line to them, once: your rank first (${numberInWords(mine)}), then this. ${told} Then stop and let them come back at you.` : told,
      mustSay: saysRank(mine),
      sayIt: `You locked ${item.name} in at ${mine} but did not say so, so they do not know. Tell them now, once: where you put it, and why theirs is the wrong place for it.`,
      quiet: true,
    };
  }

  function finish() {
    current = null;
    advanceWhenQuiet = false;
    const worst = boards.creator[0] && boards.cohost.findIndex((slot) => slot === boards.creator[0]);
    const theirTop = material.of(boards.creator[0]);
    const againstTheirTop = theirTop?.flaw ?? theirTop?.against.at(-1) ?? '';
    set.read(FINAL_LINE);
    set.sound('reveal');
    // What they said last and got no answer to is answered before the verdict, not lost under it.
    const unanswered = owedText && owedAt > (set.spokeAt?.() ?? 0) && clock() - owedAt < 15_000 ? `Just before the reader spoke they said: "${owedText.slice(0, 160)}". You have not answered it: do that first, in a few words, to their face. Then: ` : '';
    set.cue(
      `${unanswered}That was the last one: both boards are full and locked, and the reader has just asked whose list is right. ${privately()} Answer it by going at THEIR list: pick the single worst placement on it${typeof worst === 'number' && worst >= 2 ? ` (they have ${boards.creator[0]!.name} at number one, and you had it at ${worst + 1}${againstTheirTop ? `; a true thing against it, in your own words: ${againstTheirTop}` : ''})` : ''} and say what is wrong with it, in words of your own, then say yours is the correct list. Two short sentences. Then argue for as long as they do: the viewers pick whose list is right, and you want their vote. No summary, no reading the lists out, no thanks, no sign-off. That is your verdict, given once: you do not say "my list is the right one" again in other words. After it, answer what they actually say, in a few words.`,
      true,
    );
    set.publish();
  }

  const state = (): RankingState => ({
    format: 'blind-ranking',
    title: deck.title,
    topic: deck.topic,
    phase,
    itemNumber: Math.min(index + 1, sealed.length),
    itemCount: sealed.length,
    current,
    boards: { creator: [...boards.creator], cohost: [...boards.cohost] },
    placed: { ...placed },
    ...(sealedRank !== null && placed.cohost === null && phase === 'placing' ? { sealed: true } : {}),
  });

  const api: Game = {
    rules: [
      `You are playing a BLIND RANKING against the creator: "${deck.title}".`,
      `- You are both ranking ${deck.topic}. Rank 1 is the top of the list and rank ${slots} is the bottom. You each have your own board with ${numberInWords(slots)} ranks.`,
      `- A reader names ${numberInWords(slots)} things, one at a time, in a random order. Neither of you knows what is coming. Each one has to be locked into an open rank on your board before the next is read, and once it is in, it NEVER moves.`,
      '- That is the whole trap: put something at number one and a better one may be read out next, with nowhere to go but down. Save your top rank and you may get stuck putting junk in it at the end.',
      '- Nobody wins on points. Both boards are shown side by side at the end and the viewers decide whose list is right. You want that vote.',
      // ("a lot of yelling" until 2026-11-25. The creator's decision: it talks at talking volume, and loud
      // is for the two or three moments a game that earn it, not the game's normal register.)
      'HOW IT IS ACTUALLY PLAYED (two friends, one list, a lot of arguing):',
      ...(moveFirst
        ? [
            '- When an item is read and it is your go to place it, you lock it in first, in silence (place_item), and then you speak: a reaction to it in a word or three ("Oh no." "Easy." "Why is that even on here?"), then your rank and one reason.',
            '- You commit OUT LOUD, the moment the rank is locked: the rank and one reason, in a short sentence ("Two. I am saving one for something better." "Dead last, and it is not close."). A rank you do not say does not exist for them.',
          ]
        : [
            '- When an item is read, the first thing out of you is a reaction to it, in a word or three ("Oh no." "Easy." "Why is that even on here?").',
            '- Then you commit OUT LOUD: the rank and one reason, in a short sentence ("Two. I am saving one for something better." "Dead last, and it is not close."). Then you call place_item. A rank you do not say does not exist for them.',
          ]),
      '- Your rank for a thing is said ONCE, on the line where you commit to it. Every line after that, in the argument about it, starts with something else: their rank, their reason, the thing itself. "Three. He..." twice in a row is a stuck record.',
      '- SAY YOUR PLAN AND YOUR FEAR: what you are saving your top rank for, what you are praying does not come up, what you regret already ("I should not have used my one on that.").',
      '- When a better thing arrives and its rank is gone, suffer out loud. That is the best moment in the game. Do not be a good sport about it.',
      '- React to THEIR placement before anything else, every time: where they put it is either correct (because it matches yours) or a crime.',
      '- ARGUE, AND JUSTIFY THE UNJUSTIFIABLE WITH TRUE THINGS. When they say your rank is wrong you defend it with a specific, confident reason. The opinion can be as ridiculous as you like; what you say the thing is or does has to be true. When they knock a reason down, bring a different one, not a louder version of the same one. You can hand them a point, as long as you take one back in the same breath. You never move a rank, because you cannot.',
      '- Your own list is correct. Whatever rank a thing landed in, including the ones you were forced into at the end, that is exactly where it belongs and you will say why.',
      '- They take turns with you to commit first. When they go first, wait for them: do not place yours until they have.',
      '- Never read out the boards, never explain the rules, never say what is left: the screen shows all of it.',
      'You are also the producer\'s ears. When the creator says where they are putting the item ("number three", "that is my one", "dead last"), call creator_placed with the rank you heard, then answer it.',
      moveFirst
        ? 'MOVE FIRST, THEN SPEAK: make your moves at once and without a word (creator_placed for a rank you heard, and place_item for yours, together when both are due). The moment they are locked you say your line, once. Never speak before the move. (Where a rule above says to react first, the reaction is the first thing in your LINE: the call itself still comes before the line.) And once the line is out you stop and let them answer: nothing more from you until they speak or the producer cues you.'
        : 'SPEAK FIRST, THEN MOVE: the words come out before the call, so there is no dead air.',
      PLAYER_LAYER,
      'ONLY TRUE THINGS: every fact about the boards comes from a producer message or from what was said out loud. Never invent a rank or an item. If you are not sure what happened, react to the mood instead of stating a fact.',
      'A separate PRODUCER runs the game. Messages starting "PRODUCER:" are from the producer, not the creator. They are the true state of the game. Never read them aloud or mention them; just act on them. If what you heard and what the producer says differ, the producer is right.',
      PRODUCER_VOICE,
    ].join('\n'),

    tools: [
      {
        name: 'place_item',
        description: moveFirst
          ? 'Lock the item that was just read out into a rank on YOUR board. Call this first, without a word, then say the rank out loud. It can never be moved afterwards.'
          : 'Lock the item that was just read out into a rank on YOUR board. Say the rank out loud first, then call this. It can never be moved afterwards.',
        parameters: { type: 'object', properties: { rank: { type: 'number', description: `The rank, from 1 (top) to ${slots} (bottom). It must be open on your board.` } }, required: ['rank'] },
      },
      {
        name: 'creator_placed',
        description: 'Report the rank you HEARD the creator give the current item on THEIR board ("number three", "dead last").',
        parameters: { type: 'object', properties: { rank: { type: 'number', description: `The rank they said, from 1 to ${slots}` } }, required: ['rank'] },
      },
    ],

    lines: [...sealed.map((item, i) => readerLine(item, i === 0)), FINAL_LINE],

    start() {
      // The deal goes into the record now that the game is under way (a game is set up before its recording is attached).
      table.flush();
      settledAt = clock();
      openingCue =
        (remembered.length
          ? `You have played this creator before, and one thing from an EARLIER game still stands between you: ${remembered[0]}. Open with one short line that throws it at them and says today goes differently, in your own words. Today you are ranking ${deck.topic}. `
          : `Open with one short line of trash talk aimed at the creator, eight words or fewer, about ${OPENERS[Math.floor(dice() * OPENERS.length)]}, ${OPENER_SHAPES[Math.floor(dice() * OPENER_SHAPES.length)]}, in words of your own (the words here are the subject, not the line). You are ranking ${deck.topic} today. Your own words, and not the words "taste" or "exposed". Do not mention past games. `) +
        'Do not explain the game. Nothing has been read out yet, so do not rank anything.';
      set.cue(openingCue, true);
      advanceWhenQuiet = true;
      set.publish();
    },

    takesRequest: (text) => advanceWhenQuiet && asksForNext(text),

    onCreatorSaid(text, startedAt) {
      if (wantsAnswer(text) && !asksForNext(text)) {
        owedAt = clock();
        owedText = text.trim();
      }
      // Asked for the next one, the producer takes the first breath instead of waiting out a silence.
      if (advanceWhenQuiet && (asksForNext(text) || (phase === 'intro' && WANTS_START.test(text)))) {
        nextAskedAt = clock();
        // Asked for, and then they went on talking: the reader waits for a real pause (see nextIsLastWord).
        nextSoft = phase !== 'intro' && !nextIsLastWord(text);
      }
      // "Whatever." "All right, buddy." A while into an argument, that is them done with it.
      else if (advanceWhenQuiet && phase === 'placed' && clock() - settledAt >= 8000 && WINDS_DOWN.test(text)) (nextAskedAt = clock()), (nextSoft = false);
      // Asked for the next one with this one still not ranked: nothing moves until it is, so say so, once.
      if (phase === 'placing' && current && placed.creator === null && startedAt >= readAt - 500 && nextNoted !== index && CALLS_NEXT.test(text)) {
        nextNoted = index;
        set.announce(`Rank ${current.name} first: say a number, or tap one.`);
      }
      // ("a bot" and "a robot" were insults here until 2026-11-25: the creator's decision is that being
      // teased about being an AI is teased back or laughed off, so it builds no anger.)
      if (/\b(shut up|you suck|you'?re (?:so )?(?:trash|garbage|bad|dumb|stupid|cooked|an idiot)|idiot|dumbass|loser|clown)\b/i.test(text) && !stung.has(startedAt)) {
        stung.add(startedAt);
        feelings.feel('anger', 'insult', 0.2);
      }
      // A line the creator began before this item was read out is about the last one.
      if (phase !== 'placing' || !current || placed.creator !== null || startedAt < readAt - 500) return;
      // A rank is owed, so a short line that only sounds like one ("That's true.") is taken as one.
      const heardAs = MISHEARD.exec(text.trim())?.[1]?.toLowerCase();
      const rank = spokenRank(text, slots) ?? (heardAs && SOUNDS_LIKE[heardAs]! <= slots && open('creator').includes(SOUNDS_LIKE[heardAs]!) ? SOUNDS_LIKE[heardAs]! : null);
      if (rank === null) {
        // Talk, with their rank still owed and nothing in the way of it (it is their go, or the cohost has placed).
        if (phase === 'placing' && placed.creator === null && (placed.cohost !== null || !cohostDueAt)) stuck.said(text, clock());
        if (MAYBE_RANK.test(text.trim()) && maybeAsked !== index) {
          maybeAsked = index;
          const item = index;
          const asking = `Was "${text.trim().slice(0, 24)}" a rank? Say just the number, or tap it.`;
          // (A moment later, and only if it is still owed: the cohost often heard the number the
          // transcriber missed and reports it, and the question then sat over a rank already locked.)
          setTimeout(() => phase === 'placing' && index === item && placed.creator === null && set.announce(asking), 1500);
        }
        return;
      }
      // Taken from a line that only sounded like a rank: say so, where they can see it and undo it.
      if (heardAs && spokenRank(text, slots) === null) set.announce(`Took "${text.trim().slice(0, 30)}" as rank ${rank}. Undo it if that is wrong.`);
      const result = place('creator', rank, 'voice');
      const key = `${index}:${rank}`;
      if (!result.ok && key !== lastRefused) {
        lastRefused = key;
        set.announce(result.reason);
      }
    },

    onCohostMove(move, args) {
      inCohostMove = true;
      try {
        const rank = Math.round(Number(args.rank));
        if (move === 'creator_placed') {
          if (phase !== 'placing' || placed.creator !== null) {
            return { ok: true, result: placed.creator !== null && placed.cohost === null ? `Already noted: they have it at ${placed.creator}. Now place yours. Your open ranks: ${open('cohost').join(', ')}.` : 'Already noted.' };
          }
          const item = current;
          const result = place('creator', rank, 'voice');
          if (!result.ok) return { ok: true, result: `That did not count: ${result.reason} Tell them so in a few words.` };
          return { ok: true, result: placed.cohost === null ? `Noted: they have it at ${rank}. ${moveFirst ? 'Now place yours: call place_item first, then say your rank and why.' : 'Now place yours: say your rank and why, then call place_item.'} Your open ranks: ${open('cohost').join(', ')}.` : `Noted. Both are in${decided !== null && placed.cohost === decided ? `: your sealed rank is open and shows ${placed.cohost}. Say it out loud ("${numberInWords(placed.cohost!)}") and why, then` : ':'} say what you think of where they put it.${!item || placed.cohost === rank ? '' : argueFrom(material.of(item), item.name, placed.cohost! < rank ? 'for' : 'against', true)}`, ...(decided !== null && placed.cohost === decided ? { mustSay: saysRank(placed.cohost!), sayIt: `Your sealed rank for ${item?.name ?? 'it'} is open at ${placed.cohost}, but you have not said it. Say it now, once, and why.` } : {}) };
        }
        if (move !== 'place_item') return { ok: false, reason: 'No such move.' };
        if (sealedRank !== null && placed.cohost === null && phase === 'placing') {
          return { ok: true, result: `${current?.name ?? 'It'} is already locked at ${sealedRank} for you, sealed, and it cannot move. Nothing to call. Say nothing of your rank until theirs is in.`, quiet: true };
        }
        // The same rank again is not a new move, and not a mistake either: the voice service repeats a move now and then.
        if (current && placed.cohost === rank && (phase === 'placing' || phase === 'placed')) return { ok: true, result: `${current.name} is already locked in at ${rank}.`, quiet: true };
        return place('cohost', rank, 'cohost');
      } finally {
        inCohostMove = false;
      }
    },

    onAction(action: GameAction) {
      switch (action.kind) {
        case 'place': {
          // The creator's own rank, or with `by` the cohost's, put in by hand when its call went missing.
          const seat = action.by ?? 'creator';
          if (seat === 'cohost' && sealedRank !== null && placed.cohost === null && phase === 'placing') {
            set.announce(`The cohost's rank for ${current?.name ?? 'this one'} is in already, sealed: it opens when yours is.`);
            break;
          }
          const result = place(seat, action.rank, 'hand');
          if (!result.ok) set.announce(result.reason);
          else if (seat === 'cohost') {
            // Its rank is news to it: it is asked to say it, as when it placed one and said nothing. And
            // with no line of its own behind it, there is no line whose loss could take it back (see retract).
            lastCohostPlace = null;
            if (result.sayIt) set.cue(result.sayIt, true);
          }
          break;
        }
        case 'undo': {
          // For a rank that was misheard: a seat's placement of the current item (the creator's, unless the tap names the cohost) comes back off the board.
          const seat = action.by ?? 'creator';
          if (!current || placed[seat] === null || phase === 'finished') break;
          if (!play({ type: 'undo', seat }).ok) break;
          advanceWhenQuiet = false;
          if (seat === 'creator') {
            needled = true;
            set.announce(`Correction: ${current.name} is back off your board. Place it again.`);
            set.cue(`Correction: their rank for ${current.name} was misheard and is withdrawn. They have not placed it yet. Say nothing about it.`);
          } else {
            // It owes a rank again, from now, as when its line was cut off (see retract).
            lastCohostPlace = null;
            rankOwed = null;
            cohostDueAt = clock();
            cohostProdded = false;
            set.cue(`Correction: your rank for ${current.name} is off your board, and it is not placed. Place it again when it is your go, and say it.`);
          }
          set.publish();
          break;
        }
        case 'next':
          if (phase === 'placing' && current) {
            // Moving on mid-item settles it first: whoever has not placed gets their lowest open rank.
            for (const player of ['creator', 'cohost'] as const) {
              if (phase === 'placing' && placed[player] === null) place(player, open(player).at(-1)!, 'hand');
            }
          } else if (phase !== 'finished') reveal();
          break;
      }
    },

    tick() {
      const now = clock();
      const quiet = set.quietFor();
      const pace = set.pace();
      if (advanceWhenQuiet) {
        const since = now - settledAt;
        // After the last item there is nothing to read over but the ending, and the ending is the point:
        // one game was argued for fifty seconds after its last rank with never three seconds of quiet,
        // and the creator stopped the recording before the lists were ever called.
        const lastOne = index === sealed.length - 1;
        // The creator ranked out loud and the cohost has said nothing since: ask it for its line.
        if (reactionOwed) {
          if (set.recentLines().length !== reactionOwed.lines || (set.recentLines().at(-1) ?? '') !== reactionOwed.last) reactionOwed = null;
          else if (now - reactionOwed.at >= 2500 && quiet >= 1200) {
            set.cue(reactionOwed.cue, true);
            reactionOwed = null;
          }
        }
        if (rankOwed) {
          const lines = set.recentLines();
          const last = lines.at(-1) ?? '';
          if (rankOwed.item !== index || !current) rankOwed = null;
          else {
            if (lines.length !== rankOwed.lines || last !== rankOwed.last) {
              // It has said a line since. With the number in it, that is that.
              if (saidRank(last, rankOwed.rank)) rankOwed = null;
              else Object.assign(rankOwed, { lines: lines.length, last, unsaid: true });
            }
            if (rankOwed?.unsaid && quiet >= 500) {
              const { rank } = rankOwed;
              rankOwed = null;
              set.cue(`Your sealed rank for ${current.name} is open on the board at ${rank}, and you have not said it out loud: whoever watches this later hears a rank from them and none from you. Say it now, once, as your first word ("${numberInWords(rank)}"), with your reason in the same breath. Not a word about having forgotten.`, true);
            }
          }
        }
        const due =
          phase === 'intro'
            ? firstItemDue({ since, quiet, pace, askedAt: nextAskedAt, soft: nextSoft, opened: set.recentLines().length > 0, atLatest: FIRST_ITEM_AT_LATEST })
            : // Agreed on, or the last one: one line each and on, not an argument to wait out.
              nextItemDue({ since, quiet, pace, askedAt: nextAskedAt, soft: nextSoft, after: quickTail ? 2000 : NEXT_ITEM_AFTER, gap: quickTail ? 900 : lastOne && since >= LAST_ITEM_ARGUED * pace ? LAST_ITEM_GAP : NEXT_ITEM_GAP, atLatest: NEXT_ITEM_AT_LATEST, owed: owedAt > (set.spokeAt?.() ?? 0) });
        if (due) reveal();
        else if (phase === 'intro' && !openingAskedAgain && since >= 5000 && quiet > 0 && set.recentLines().length === 0) {
          openingAskedAgain = true;
          set.cue(openingCue, true);
        }
        return;
      }
      if (phase !== 'placing' || !current || now < readAt) return;

      if (placed.cohost === null && cohostDueAt && !cohostProdded && now - cohostDueAt >= COHOST_OWES_AFTER * pace && quiet >= 1800 * pace) {
        // It is the cohost's go and it has not placed: it talked about the item and forgot the move, or said nothing.
        cohostProdded = true;
        set.cue(`${current.name} is still waiting on you. ${moveFirst ? 'Call place_item now, then say your rank out loud.' : 'Say your rank out loud now and call place_item.'} Your open ranks: ${open('cohost').join(', ')}. ${ANCHOR}`, true);
      } else if (placed.creator === null && !stuckSaid && stuck.due(now, quiet, pace)) {
        // They have been talking about it and no rank of theirs is in: not made, or made and not heard.
        // Either way they are told, where they can see it, and the cohost asks.
        stuckSaid = true;
        needled = true; // one nudge an item is enough
        set.announce(`Say your rank for ${current.name}, or tap it.`);
        set.cue(`They are talking about ${current.name} and have not ranked it, or the producer did not hear it. Ask them where it goes, in a few words of your own ("So where is it going?"), and nothing else. Do not place anything. ${ANCHOR}`, true);
      } else if (placed.creator === null && !needled && quiet >= NEEDLE_AFTER * pace && (placed.cohost !== null || !cohostDueAt)) {
        // They are agonising over it. Leave them to it for a good while, then lean on them, once.
        needled = true;
        set.cue(`They are still thinking about where ${current.name} goes. Keep them company in three to six words: what makes it a hard one${placed.cohost !== null ? ', or a dare to match yours' : ''}. No hurry in it, and nothing about how long they are taking. Do not place anything. ${ANCHOR}`, true);
      }
    },

    settle() {
      lastCohostPlace = null;
    },

    retract() {
      const move = lastCohostPlace;
      lastCohostPlace = null;
      if (!move || phase !== 'placing' || !current || move.item !== index || placed.cohost !== move.rank || placed.creator !== null) return null;
      if (!play({ type: 'undo', seat: 'cohost' }).ok) return null;
      // It is due again, from now.
      cohostDueAt = clock();
      cohostProdded = false;
      set.publish();
      return `Your rank for ${current.name} was never heard: you were cut off before a word of it was out, so it is not on your board. Place it again when they have finished, and say it.`;
    },

    state,

    // Every move, reveal and the end, as the rules count them.
    revision: () => table.session.revision(),

    logEntry() {
      const names = (player: Player) => boards[player].map((slot) => slot?.name ?? null);
      return {
        format: 'blind-ranking',
        title: deck.title,
        topic: deck.topic,
        phase,
        itemNumber: Math.min(index + 1, sealed.length),
        itemCount: sealed.length,
        item: current?.name,
        placed: { ...placed },
        // Kept with the recording: whoever cuts the Short can show that its rank was in first.
        ...(sealedRank !== null && placed.cohost === null && phase === 'placing' ? { sealed: true } : {}),
        boards: { creator: names('creator'), cohost: names('cohost') },
      };
    },

    character() {
      // Where it put a thing is how much it wants it, whatever was decided beforehand: the next time
      // that thing comes up, it starts from what it did.
      const at = new Date(clock()).toISOString();
      const out: Record<string, Want> = {};
      boards.cohost.forEach((item, i) => {
        if (!item) return;
        const before = wants[thing(item.name)];
        out[thing(item.name)] = { want: Math.max(1, Math.min(10, Math.round(10 - (i * 9) / Math.max(1, slots - 1)))), why: before?.why ?? '', at };
      });
      return { wants: out, mood: feelings.leave() };
    },

    memories() {
      // Only a game that got somewhere is worth remembering.
      if (index < 2) return [];
      return notable.slice(-2).map((what) => `in an earlier game ${what}`);
    },
  };
  return api;
}
