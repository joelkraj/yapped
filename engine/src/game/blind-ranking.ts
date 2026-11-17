import type { GameAction, GameItem, Player, RankingDeck, RankingState } from '@yapped/shared';
import { createFeelings } from '../cohost/feelings.js';
import type { Game, GameOptions, Set } from './game.js';
import { ANCHOR, PLAYER_LAYER } from './player.js';
import { numberInWords } from './spoken.js';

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
/** The cohost is due to place and has not. It is told again after this much silence. */
const COHOST_OWES_AFTER = 2800;
/** The creator is deciding. After this long the cohost needles them, once. */
const NEEDLE_AFTER = 15_000;

const other = (player: Player): Player => (player === 'creator' ? 'cohost' : 'creator');

const WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const ORDINALS: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10 };
const N = `(\\d{1,2}|${Object.keys(WORDS).join('|')})`;
const FILLER = '(?:like |probably |maybe |about |definitely |easily |my |a |number |spot |at |in |as )*';
/** A number said as a rank: "number three", "put him at two", "that goes at four", "it's a five". */
const AS_RANK = new RegExp(`\\b(?:number|spot|slot|rank|position|at|put(?:ting)?(?: (?:it|him|her|that|them|this))?|goes?|going|it'?s|that'?s|he'?s|she'?s|they'?re|i(?:'ll| will) (?:go|say)|i(?:'m| am) (?:going|saying))\\s+${FILLER}${N}\\b(?!\\s+(?:of|more|time|thing|point|second|sec|minute|day|dollar|buck|percent|or|and)s?\\b)`, 'g');
const AS_ORDINAL = new RegExp(`\\b(${Object.keys(ORDINALS).join('|')}|last|bottom|top)\\b(?!\\s+(?:of all|time|thing|off))`, 'g');
const BARE = new RegExp(`^(?:okay|ok|um|uh|yeah|fine|easy|no|nah|\\s)*(?:number\\s+)?${N}[.!]*$`);
const NEGATED = /\b(?:not|never|no way|ain't|can't|cannot|won't)\b|n't\b/;

/** The rank the creator is giving the item in this line, 1-based, if they are giving one. With several, the last wins. */
export function spokenRank(said: string, slots: number): number | null {
  const toRank = (word: string) => (word in WORDS ? WORDS[word]! : word in ORDINALS ? ORDINALS[word]! : word === 'last' || word === 'bottom' ? slots : word === 'top' ? 1 : Number(word));
  let found: number | null = null;
  for (const raw of said.toLowerCase().replace(/,/g, '').split(/(?<=[.!?])\s+/)) {
    const sentence = raw.trim();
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

function shuffle<T>(items: T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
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
  const sealed = shuffle(deck.items).slice(0, slots);
  const boards: RankingState['boards'] = { creator: Array<GameItem | null>(slots).fill(null), cohost: Array<GameItem | null>(slots).fill(null) };
  let placed: RankingState['placed'] = { creator: null, cohost: null };
  let phase: RankingState['phase'] = 'intro';
  let index = -1;
  let current: GameItem | null = null;

  let settledAt = Date.now();
  let advanceWhenQuiet = false;
  let readAt = 0; // when the reader finishes naming the item
  let openingCue = '';
  let openingAskedAgain = false;
  let cohostDueAt = 0; // when the cohost was last told to place
  let cohostProdded = false;
  let needled = false;
  let inCohostMove = false;
  let lastRefused = '';
  const feelings = createFeelings();
  const stung = new Set<number>();
  /** Placements worth bringing up next time. */
  const notable: string[] = [];

  const open = (player: Player) => boards[player].flatMap((slot, i) => (slot ? [] : [i + 1]));
  const boardText = (player: Player) => boards[player].map((slot, i) => `${i + 1}. ${slot?.name ?? '(open)'}`).join(', ');
  const privately = () => `For your eyes only. Your board: ${boardText('cohost')}. Their board: ${boardText('creator')}.`;
  /** How far apart the two of them put the item that was just placed. */
  const gap = () => Math.abs((placed.creator ?? 0) - (placed.cohost ?? 0));

  function reveal() {
    advanceWhenQuiet = false;
    index += 1;
    const item = sealed[index];
    if (!item) return finish();
    current = item;
    placed = { creator: null, cohost: null };
    phase = 'placing';
    needled = false;
    cohostProdded = false;
    feelings.beat();
    const readMs = set.read(readerLine(item, index === 0));
    readAt = Date.now() + readMs;
    // They take it in turns to commit first, starting with the creator.
    const cohostFirst = index % 2 === 1;
    const lastOne = open('cohost').length === 1;
    const blurb = item.blurb ? ` (${item.blurb})` : '';
    cohostDueAt = cohostFirst ? readAt : 0;
    set.cue(
      `The reader just read out the next one: ${item.name}${blurb}. ${privately()} Your open ranks: ${open('cohost').join(', ')}. ` +
        (lastOne
          ? `You have one rank left, so it goes at ${open('cohost')[0]} whether you like it or not. ${moveFirst ? 'Call place_item first, without a word, then say what you think of that in one line.' : 'Say what you think of that in one line, and call place_item.'}`
          : cohostFirst
            ? moveFirst
              ? 'You commit first on this one. Call place_item with your rank first, without a word. Then, in one breath: a reaction to it in a few words, where you put it, and why. You do not know what is still to come, and that is the whole problem: say so if this one scares you.'
              : 'You commit first on this one. React to it in a few words, then say where it goes and why in the same breath, and call place_item. You do not know what is still to come, and that is the whole problem: say so if this one scares you.'
            : 'They commit first on this one. Do not place yours yet. If you say anything, make it a few words about the item, or pressure on them to hurry up.') +
        ` ${ANCHOR}`,
      cohostFirst || lastOne,
      readMs + Math.random() * 300,
    );
    set.publish();
  }

  type Result = { ok: true; result: string; mustSay?: string[]; sayIt?: string; quiet?: boolean } | { ok: false; reason: string };

  function place(by: Player, rank: number, source: 'voice' | 'hand' | 'cohost'): Result {
    if (phase !== 'placing' || !current) return { ok: false, reason: 'Nothing is waiting to be ranked right now.' };
    if (!Number.isInteger(rank) || rank < 1 || rank > slots) return { ok: false, reason: `A rank is a whole number from 1 to ${slots}.` };
    if (placed[by] !== null) return { ok: false, reason: `${current.name} is already locked in at ${placed[by]}. Nothing moves once it is placed.` };
    const there = boards[by][rank - 1];
    if (there) return { ok: false, reason: `Rank ${rank} already has ${there.name} in it. Open ranks: ${open(by).join(', ')}.` };
    boards[by][rank - 1] = current;
    placed[by] = rank;
    const item = current;
    // A first or last place is the kind of thing that gets thrown back at someone.
    if (by === 'creator' && (rank === 1 || rank === slots)) notable.push(`they put ${item.name} ${rank === 1 ? 'at number one' : 'dead last'} in a blind ranking of ${deck.topic}`);

    if (placed[other(by)] !== null) return bothPlaced(by);

    set.publish();
    if (by === 'creator') {
      cohostDueAt = Date.now();
      cohostProdded = false;
      // A spoken rank already has the cohost composing a reply; one made by hand needs a cue.
      set.cue(
        `They locked ${item.name} in at ${rank}. ${privately()} ${
          moveFirst
            ? `Now yours: call place_item with your rank first, without a word. Then, in one breath, react to where they put it${rank === 1 || rank === slots ? ', because that is a wild place for it' : ''}, and say your own rank and why.`
            : `Now yours. React to where they put it first, in a few words${rank === 1 || rank === slots ? ', because that is a wild place for it' : ''}, then say your own rank and why, and call place_item.`
        } Your open ranks: ${open('cohost').join(', ')}. ${ANCHOR}`,
        source === 'hand',
      );
      return { ok: true, result: `Locked in at ${rank}.` };
    }
    return {
      ok: true,
      result: moveFirst
        ? `${item.name} is locked in at ${rank} on your board, and it can never move. Now say it to them, once: a reaction to it in a word or three, then your rank and why, in a short sentence. Then stop and let them place theirs: they are thinking.`
        : `${item.name} is locked in at ${rank} on your board, and it can never move. Now stop and let them place theirs: they are thinking. If they take a while, pressure them.`,
      quiet: true,
      mustSay: [String(rank), numberInWords(rank), Object.keys(ORDINALS)[rank - 1] ?? ''].filter(Boolean),
      sayIt: `You locked ${item.name} in at ${rank} but did not say so, so they do not know. Tell them now, once: where you put it, and why in a few words.`,
    };
  }

  /** Both have locked the item in. This is where they argue. */
  function bothPlaced(last: Player): Result {
    const item = current!;
    const [mine, theirs] = [placed.cohost!, placed.creator!];
    phase = 'placed';
    settledAt = Date.now();
    advanceWhenQuiet = true;
    const apart = gap();
    if (apart >= 2) feelings.feel('anger', 'disagreed', 0.15);
    const lastItem = index >= sealed.length - 1;
    const feeling = feelings.direction(true);
    const told =
      `Both in: you have ${item.name} at ${mine}, they have it at ${theirs}. ${privately()} ` +
      (apart === 0
        ? 'You agree, which is no fun: one short line on why you are both right, or why they only copied you.'
        : apart >= 2
          ? `You are ${numberInWords(apart)} places apart, so one of you is badly wrong, and it is them. Tell them why, with a real reason you fully believe, the more specific the better. They will argue, and that is the point.`
          : 'You are a place apart. One line on why yours is the right one.') +
      ` They can see both boards, so do not read them out. ${lastItem ? '' : 'Nothing happens until the two of you are done, so there is no hurry. The next one has not been read yet, so do not rank anything. '}${feeling.text ? `${feeling.text} ` : ''}${ANCHOR}`;
    set.sound('lock');
    set.publish();
    if (last === 'creator') {
      set.cue(told, !inCohostMove);
      return { ok: true, result: `Locked in at ${theirs}.` };
    }
    return {
      ok: true,
      result: moveFirst ? `${item.name} is locked in at ${mine} on your board. Now say your line to them, once: your rank first (${numberInWords(mine)}), then this. ${told} Then stop and let them come back at you.` : told,
      mustSay: [String(mine), numberInWords(mine), Object.keys(ORDINALS)[mine - 1] ?? ''].filter(Boolean),
      sayIt: `You locked ${item.name} in at ${mine} but did not say so, so they do not know. Tell them now, once: where you put it, and why theirs is the wrong place for it.`,
      quiet: true,
    };
  }

  function finish() {
    phase = 'finished';
    current = null;
    advanceWhenQuiet = false;
    const worst = boards.creator[0] && boards.cohost.findIndex((slot) => slot === boards.creator[0]);
    set.cue(
      `That was the last one: both boards are full and locked. ${privately()} End it by going at THEIR list: pick the single worst placement on it${typeof worst === 'number' && worst >= 2 ? ` (they have ${boards.creator[0]!.name} at number one, and you had it at ${worst + 1})` : ''} and say why it is a crime, then say yours is the correct list. Two short sentences. Then argue for as long as they do: the viewers pick whose list is right, and you want their vote. No summary, no reading the lists out, no thanks, no sign-off.`,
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
  });

  const api: Game = {
    rules: [
      `You are playing a BLIND RANKING against the creator: "${deck.title}".`,
      `- You are both ranking ${deck.topic}. Rank 1 is the top of the list and rank ${slots} is the bottom. You each have your own board with ${numberInWords(slots)} ranks.`,
      `- A reader names ${numberInWords(slots)} things, one at a time, in a random order. Neither of you knows what is coming. Each one has to be locked into an open rank on your board before the next is read, and once it is in, it NEVER moves.`,
      '- That is the whole trap: put something at number one and a better one may be read out next, with nowhere to go but down. Save your top rank and you may get stuck putting junk in it at the end.',
      '- Nobody wins on points. Both boards are shown side by side at the end and the viewers decide whose list is right. You want that vote.',
      'HOW IT IS ACTUALLY PLAYED (two friends, one list, a lot of yelling):',
      ...(moveFirst
        ? [
            '- When an item is read and it is your go to place it, you lock it in first, in silence (place_item), and then you speak: a reaction to it in a word or three ("Oh no." "Easy." "Why is that even on here?"), then your rank and one reason.',
            '- You commit OUT LOUD, the moment the rank is locked: the rank and one reason, in a short sentence ("Two. I am saving one for something better." "Dead last, and it is not close."). A rank you do not say does not exist for them.',
          ]
        : [
            '- When an item is read, the first thing out of you is a reaction to it, in a word or three ("Oh no." "Easy." "Why is that even on here?").',
            '- Then you commit OUT LOUD: the rank and one reason, in a short sentence ("Two. I am saving one for something better." "Dead last, and it is not close."). Then you call place_item. A rank you do not say does not exist for them.',
          ]),
      '- SAY YOUR PLAN AND YOUR FEAR: what you are saving your top rank for, what you are praying does not come up, what you regret already ("I should not have used my one on that.").',
      '- When a better thing arrives and its rank is gone, suffer out loud. That is the best moment in the game. Do not be a good sport about it.',
      '- React to THEIR placement before anything else, every time: where they put it is either correct (because it matches yours) or a crime.',
      '- ARGUE, AND JUSTIFY THE UNJUSTIFIABLE. When they say your rank is wrong you defend it with a specific, confident reason, however ridiculous: a statistic you made up, something that happened to your cousin. When they knock it down, find a wilder one. You never say they have a point, and you never move a rank, because you cannot.',
      '- Your own list is correct. Whatever rank a thing landed in, including the ones you were forced into at the end, that is exactly where it belongs and you will say why.',
      '- They take turns with you to commit first. When they go first, wait for them: do not place yours until they have.',
      '- Never read out the boards, never explain the rules, never say what is left: the screen shows all of it.',
      'You are also the producer\'s ears. When the creator says where they are putting the item ("number three", "that is my one", "dead last"), call creator_placed with the rank you heard, then answer it.',
      moveFirst
        ? 'MOVE FIRST, THEN SPEAK: make your moves at once and without a word (creator_placed for a rank you heard, and place_item for yours, together when both are due). The moment they are locked you say your line, once. Never speak before the move. And once the line is out you stop and let them answer: nothing more from you until they speak or the producer cues you.'
        : 'SPEAK FIRST, THEN MOVE: the words come out before the call, so there is no dead air.',
      PLAYER_LAYER,
      'ONLY TRUE THINGS: every fact about the boards comes from a producer message or from what was said out loud. Never invent a rank or an item. If you are not sure what happened, react to the mood instead of stating a fact.',
      'A separate PRODUCER runs the game. Messages starting "PRODUCER:" are from the producer, not the creator. They are the true state of the game. Never read them aloud or mention them; just act on them. If what you heard and what the producer says differ, the producer is right.',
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

    lines: sealed.map((item, i) => readerLine(item, i === 0)),

    start() {
      settledAt = Date.now();
      openingCue =
        (remembered.length
          ? `You have played this creator before, and one thing from an EARLIER game still stands between you: ${remembered[0]}. Open with one short line that throws it at them and says today goes differently, in your own words ("You got lucky last time. Not today."). Today you are ranking ${deck.topic}. `
          : `Open with one short line of trash talk aimed at the creator about what you are ranking today (${deck.topic}), eight words or fewer: their taste is about to be exposed. Do not mention past games. `) +
        'Do not explain the game. Nothing has been read out yet, so do not rank anything.';
      set.cue(openingCue, true);
      advanceWhenQuiet = true;
      set.publish();
    },

    onCreatorSaid(text, startedAt) {
      if (/\b(shut up|you suck|you'?re (?:so )?(?:trash|garbage|bad|dumb|stupid|cooked|an idiot|a bot|a robot)|idiot|dumbass|loser|clown)\b/i.test(text) && !stung.has(startedAt)) {
        stung.add(startedAt);
        feelings.feel('anger', 'insult', 0.2);
      }
      // A line the creator began before this item was read out is about the last one.
      if (phase !== 'placing' || !current || placed.creator !== null || startedAt < readAt - 500) return;
      const rank = spokenRank(text, slots);
      if (rank === null) return;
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
          const result = place('creator', rank, 'voice');
          if (!result.ok) return { ok: true, result: `That did not count: ${result.reason} Tell them so in a few words.` };
          return { ok: true, result: placed.cohost === null ? `Noted: they have it at ${rank}. ${moveFirst ? 'Now place yours: call place_item first, then say your rank and why.' : 'Now place yours: say your rank and why, then call place_item.'} Your open ranks: ${open('cohost').join(', ')}.` : 'Noted. Both are in: say what you think of where they put it.' };
        }
        if (move !== 'place_item') return { ok: false, reason: 'No such move.' };
        return place('cohost', rank, 'cohost');
      } finally {
        inCohostMove = false;
      }
    },

    onAction(action: GameAction) {
      switch (action.kind) {
        case 'place': {
          const result = place('creator', action.rank, 'hand');
          if (!result.ok) set.announce(result.reason);
          break;
        }
        case 'undo': {
          // For a rank that was misheard: the creator's placement of the current item comes back off the board.
          if (!current || placed.creator === null || phase === 'finished') break;
          boards.creator[placed.creator - 1] = null;
          placed.creator = null;
          phase = 'placing';
          advanceWhenQuiet = false;
          needled = true;
          set.announce(`Correction: ${current.name} is back off your board. Place it again.`);
          set.cue(`Correction: their rank for ${current.name} was misheard and is withdrawn. They have not placed it yet. Say nothing about it.`);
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
      const now = Date.now();
      const quiet = set.quietFor();
      const pace = set.pace();
      if (advanceWhenQuiet) {
        const since = now - settledAt;
        const due = phase === 'intro' ? (set.recentLines().length > 0 && quiet >= 1500 * pace) || since >= FIRST_ITEM_AT_LATEST * pace : (since >= NEXT_ITEM_AFTER * pace && quiet >= NEXT_ITEM_GAP * pace) || since >= NEXT_ITEM_AT_LATEST * pace;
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
      } else if (placed.creator === null && !needled && quiet >= NEEDLE_AFTER * pace && (placed.cohost !== null || !cohostDueAt)) {
        // They are agonising over it. Leave them to it for a good while, then lean on them, once.
        needled = true;
        set.cue(`They have been stuck on where to put ${current.name} for a long time. Needle them about it in three to six words${placed.cohost !== null ? ', or dare them to match yours' : ''}. Do not place anything. ${ANCHOR}`, true);
      }
    },

    state,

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
        boards: { creator: names('creator'), cohost: names('cohost') },
      };
    },

    memories() {
      // Only a game that got somewhere is worth remembering.
      if (index < 2) return [];
      return notable.slice(-2).map((what) => `in an earlier game ${what}`);
    },
  };
  return api;
}
