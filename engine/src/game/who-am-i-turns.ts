import type { GameAction, GameItem, Player, WhoAmIDeck, WhoAmIState } from '@yapped/shared';
import { boastWords } from '../cohost/chemistry.js';
import { caughtAt } from '../cohost/dig.js';
import { createFeelings } from '../cohost/feelings.js';
import type { Game, GameOptions, Set } from './game.js';
import { playerLayer } from './player.js';
import { numberInWords } from './spoken.js';
import { thinkWell } from './think.js';

/**
 * What is true of a card, written before it is dealt by the careful model. The voice model answers the
 * creator's questions the instant they are asked, from a name and half a line, and it answered wrong:
 * that Black Panther has no powers, that Deadpool has none. One wrong answer sends the guesser the wrong
 * way for the rest of the card, and they cannot know it. So the answers are checked ahead of time and
 * put in front of it with the card.
 */
const SHEET_WRITER = `You are the fact-checker for a game of Who Am I. One player has a card on their head and asks yes-or-no questions to work out who or what is on it; the other answers. A wrong answer ruins the game, so the answers are written down ahead of time, by you.

For the card you are given, write the true answer to what a guesser is most likely to ask, one per line, as "thing asked: yes | no | kind of, and the reason in a few words". Cover every one of these that applies: real or made up; a person, an animal, a machine or something else; male or female; a hero, a villain or neither; powers or special abilities (say exactly which, and whether they are natural, from a suit or gadget, magic or training: a healing factor, enhanced strength from a herb and a suit that takes a hit are all powers); what it looks like (hair, colours, costume, mask, size); where it comes from (the maker, the network, the series, the team, the country); when it is from; what it is best known for; who it is usually with. Then four more questions a guesser would ask about this kind of card.

Only what is true and well known. Where people would honestly argue the answer, write "kind of" and give both sides in a few words. Sixteen lines at most, no heading, nothing else.`;
import {
  ANSWERS,
  ANSWER_NOTES,
  ASKED_HINTS,
  ASKS_ABOUT_SELF,
  ASKS_FOR_HINT,
  ASK_ALOUD,
  ASK_FOR_A_HINT,
  CLOSE_TO,
  COHOST_ASKS_AGAIN_AFTER,
  COHOST_ASKS_HINT_AT,
  COHOST_ASKS_HINT_AT_WRONG,
  COLD_GUESS_SHARE,
  FLAT_GUESS_SHARE,
  GUESSES_SELF,
  GUESS_ALOUD,
  GUESS_AT_MOST,
  HANDED_HINTS,
  HINT_AGAIN_AFTER,
  HINT_AGAIN_QUESTIONS,
  HINT_PAUSE,
  IF_RIGHT,
  JOKE_HINT_FIRST,
  JOKE_NO_HOLD,
  LOUD_YES,
  PICKER,
  PRAISE,
  PRAISE_WITHIN,
  RULES_OUT,
  SELF_STARTS,
  STUCK_AFTER,
  STUCK_AT_NAMES,
  STUCK_AT_QUESTIONS,
  TAKES_IT_BACK,
  TAKING_TIME,
  WANTS_CARDS,
  WANTS_NO_HINTS,
  answerAnywhere,
  answerIn,
  argues,
  asMove,
  asksSomething,
  guessable,
  guessedIn,
  namesCard,
  namesIn,
  readAnswer,
  rewordsQuestion,
  sameQuestion,
  shuffle,
  firstAsked,
  thinksAloud,
  thrownBackTold,
  tokens,
  wantsHint,
  watchLines,
  type Answer,
  type Move,
  type WrongKind,
} from './who-am-i.js';
import { answerKnown, ruledOutBy, splitters, tableFor, tellers, type AnswerTable } from './who-table.js';

/** Check the clause that asks the question. A lead-in must not turn a cut-off "Am I" into a clue. */
function questionSaid(text: string): string {
  for (const sentence of text.trim().split(/(?<=[.!?])\s+/).reverse()) {
    if (!asksSomething(sentence)) continue;
    const start = sentence.search(ASKS_ABOUT_SELF);
    const question = start >= 0 && !/^(?:what|which|who|where|how)\b/i.test(sentence) ? sentence.slice(start) : sentence;
    const words = tokens(question);
    if (words.length < 3 || /^(?:am i|was i|do i|did i|is my|are my) (?:a|an|the|from|in|on|have|wear|use)(?: a| an| the)?$/.test(words.join(' '))) continue;
    return question;
  }
  return '';
}

/** Tool arguments contain a name, so a longer, different name containing this one is not a match. */
function reportedCard(name: string, card: GameItem): boolean {
  const key = (value: string) => tokens(value).filter((word, i) => i !== 0 || word !== 'the').join('');
  const report = key(name);
  return !!report && [card.name, ...(card.aliases ?? [])].some((candidate) => key(candidate) === report);
}

/**
 * @param notName a name their last answer ruled out, on the one question in five that may start by
 * saying so (29 lines of thinking aloud in 11 reference Shorts; the cohost had none). It is about
 * itself, in the first person: told "you are not Groot", Gemini said "You're not Groot. Am I in the
 * Avengers?" on its own card, as if about his (who-gemini-scripted 41.7, 2026-11-25). The hosts say
 * "I'm not an aquatic bear." (Described, not quoted: a line quoted to it comes back word for word.)
 */
function askQueued(question: string, notName = '') {
  const words = tokens(question);
  return {
    ok: true,
    result: `Your next question (keep what it asks, say it your way): "${question}" ${notName ? `This once, say first, about yourself, in the first person and in three or four words of your own, that their last answer means you yourself are not ${notName}. Then the question, once, and wait for their answer.` : 'Ask it once, then wait for their answer.'}`,
    mustSay: [...new Set([...words.filter((word) => word.length > 3), words.at(-1) ?? '', ...SELF_STARTS])].filter(Boolean),
    sayIt: `Ask your question now: "${question}" Then stop and wait for their answer.`,
  };
}

// Pacing at normal speed, in ms. The creator's pace setting scales all of it. As in the game where both
// have a card, nothing fires on silence alone: someone working out what to ask next is the game.
/**
 * The first card goes on at the first breath: there is no opening line to wait for. (In ten of the
 * eleven card-on-the-head Shorts measured on 2026-11-25 the first words are the name of the game and
 * the stake, and the first question comes two seconds in. Ours came at 20 to 40 s, after a line of
 * trash talk, the reader and an invitation to ask.)
 */
const FIRST_CARD_QUIET = 800;
const FIRST_CARD_AT_LATEST = 12_000;
/**
 * But not before its checked answers are back, for this long at most: they are what it answers from,
 * and without them it argued that Black Panther has no powers (21 Nov). They are asked for as the game
 * is made, a second or more before it starts, so the wait is usually short; when they are later than
 * this, the card goes on and they follow it.
 */
const FIRST_CARD_SHEET_WAIT = 4000;
/**
 * After a card is settled, the next one waits at least this long, and then for this much unbroken
 * silence. (In the reference Shorts the next move starts inside 3.5 s of a right guess a third of the
 * time, and after one to three lines the rest. Ours took 68, 66, 26 and 79 s in four sessions of four,
 * at 5 s and 5 s with a two-minute backstop: any line of the creator's began the silence again, and
 * the creator said so. "Like I shouldn't be waiting around for a whole minute of silence.")
 */
const NEXT_CARD_AFTER = 3000;
const NEXT_CARD_GAP = 2500;
const NEXT_CARD_GAP_ARGUING = 4000;
/** Past this the next card takes the first breath, and only an argument about the last one holds it longer. */
const NEXT_CARD_AT_LATEST = 12_000;
const NEXT_CARD_AT_LATEST_ARGUING = 25_000;
const NEXT_CARD_BREATH = 600;
/** Asked for by the creator, the next card takes the first half second of quiet, as the next item does in the auction. */
const NEXT_CARD_ON_REQUEST = 500;
/** The cohost asking for its own card gets it once the yes to theirs has had this long to be said. */
const OWN_CARD_AFTER = 2000;
/** The cohost has asked the creator something about their card: the next card waits this long for the answer, at most. */
const ANSWER_TO_IT_WITHIN = 8000;
/**
 * The creator has said something the cohost has not answered: the next card leaves room for the answer
 * to start. (The reader came in on, or within 1.2 s of, talk aimed at the cohost 8 times in 46: the
 * game learns they spoke from the ears, a second late.) The same figures as the reader's ANSWER_ROOM in
 * player.ts: Gemini Live starts in about 1.5 s, a chain voice in 2.2 to 3.3 s.
 */
const ANSWER_ROOM_LIVE = 2200;
const ANSWER_ROOM_CHAIN = 3000;
const UNANSWERED_VOICE_MS = 600;
/** The creator has said something and the cohost has not answered. */
const COHOST_OWES_AFTER = 4000;
/** The creator is thinking about the cohost's question. After this long, and once, it may ask it again in case it was not heard. */
const NEEDLE_AFTER = 16_000;
const NEEDLE_AGAIN_AFTER = 20_000;
/** Nobody is asking anything on the cohost's card. */
const NOBODY_ASKING_AFTER = 8000;
/**
 * The cohost asked them for a hint and nothing has come in this long of quiet: it takes that as no hint
 * and carries on with its own card. (With no such end the card waited for ever: a scripted game of
 * 2026-11-25 asked twice, 39 s apart, and was still waiting when it was stopped at eight minutes.) It is
 * its own card, so going on is no push on them.
 */
const HINT_NOT_COMING = 12_000;
/**
 * The cohost has guessed a name. After this long the screen says what it guessed; silence is not a
 * ruling. (6 s, with "Please answer ... yes or no", until 2026-11-25: they may be holding back for the
 * reveal, and nothing tells them to decide.)
 */
const GUESS_ANSWER_AFTER = 15_000;
/** A human answer can begin over the tail of the spoken guess before its completed line reaches tick(). */
const QUICK_RULING_GRACE = 700;
/** A prepared guess that still has not been spoken gets one reminder. It is never ruled on in silence. */
const QUEUED_GUESS_REMINDER_AFTER = 12_000;
// (The hints and their thresholds, the joke no, and the dealt forms of its own moves are shared with the
// game where both cards are on at once, and live in who-am-i.ts since 2026-11-25.)
/** It asks to be told only after two hints and this many questions. */
const COHOST_GIVES_UP_AT = 14;
// How the cohost plays its own card: see who-table.ts for what it plays from, and who-am-i.ts for the
// dealt forms of a move (COLD_GUESS_SHARE and the ones after it).
//
// (An order stood here until 2026-11-25, added behind the picker's own "Guess early": every wrong guess
// counts against you, so do not guess early. The two contradicted each other. There is one order now,
// in the picker itself: guess at two names left.)
/**
 * A voice that is handed its words owes a move (it has taken a hint, or a miss was ruled on between
 * two of the creator's sentences): it is handed over at this much quiet, once the picker has had this
 * long with what was just said.
 */
const OWED_MOVE_QUIET = 1500;
const OWED_MOVE_WAIT = 3000;
/**
 * A chain voice takes a hint it asked for in one fixed word, said at once in place of its writer's
 * answer to the hint, and the move after it (usually the guess) follows at this much quiet, the floor
 * of every move on its card. (The writer was handed "One surprised word" with the hint, and said "Wait,
 * what?" as a line of its own, the guess coming 2.5 s later as another: who-sonnet-scripted 60.7 and
 * 63.2, 2026-11-25. The hosts' guess carries the surprise: "Oh, am I a snake?" 3 s after the hint,
 * 3ePGs3_6Oa0 118.8. A chain voice answers every sentence of theirs, and the picker is not back by then,
 * so the word and the guess cannot be one line: the word comes first, and the guess as soon after it as
 * the picker allows. At talking volume: a hint taken is not one of the moments that earn a loud word.)
 */
const TAKES_HINT = ['Ohh.', 'Ohhh.'];
const HINT_TAKEN_QUIET = 1000;
/**
 * A question may start by saying what the last answer ruled out only while that answer is their last
 * word and this fresh. (It was said whenever one was owed: "I'm not Venom. Am I a guy?" came 78 s after
 * the answer that ruled Venom out, with fries and producer talk between, who-gemini-replay 154.3,
 * 2026-11-25. The hosts say it straight after the answer: "I'm not an aquatic bear.", 3ePGs3_6Oa0 28.1.)
 */
const RULED_OUT_FRESH = 8000;
/**
 * When its own guess is ruled right and the line that does it asks something ("Yes! How did you get
 * that?"), its line is the loud word and then how it got there; on its last card, with the game theirs,
 * the line that they beat it waits for the line after, at this much quiet, and is dropped if they speak
 * first. (The cue asked for the whoop and the concession with nothing after it, and the how went
 * unanswered: "LET'S GO! I'm Rocket! You beat me, Joel.", who-sonnet-scripted 67.1, and "Yes! You
 * definitely beat me this time.", who-gemini-scripted 88.6, 2026-11-25.) Their yes is often taken from
 * the first sentence of the line before the rest is written down, so a question that follows inside
 * OWN_SOLVE_HOW_WITHIN, before its line is out, counts the same.
 */
// (With a word of how in it since the review of 2026-11-25: any question counted, and "Yes! Did I win?"
// held the concession back, with "Nothing about who won in this line" told to it as they asked who won.)
const asksHow = (text: string) =>
  /\?["')\]]*$/.test(text.trim()) && text.trim().split(/\s+/).length > 1 && /\b(?:how|cheat(?:ed|ing)?|peek(?:ed|ing)?|see|saw|know|knew|figured?|get (?:it|that))\b/i.test(text);
const OWN_SOLVE_HOW_WITHIN = 5000;
const CONCEDE_AFTER = 1000;
const CONCEDE = 'That was the last card, and they won the game: one line that they beat you, and you mean it. Nothing after it, and how many each card took is on the board.';
const NOT_WHO_WON = 'Nothing about who won in this line: that is for your next one.';
// (answerAnywhere and wantsHint moved to who-am-i.ts with the rest of what both ways of playing share. They are still to be had from here.)
export { answerAnywhere, wantsHint };

/** The creator giving up on their card, in so many words. */
export const GIVES_UP = /\b(i give up|i'?m giving up|i quit|i surrender|i'?m out|just tell me|tell me (?:who|what) (?:i am|it is)|i (?:have|got) no (?:idea|clue)\b.*\b(?:tell|what is it|who is it)|what(?:'s| is) the answer)\b/i;
/** Whether a line of the creator's gives their card up. "Do I give up easily?" is a question about the card. */
export const givesUp = (text: string) => GIVES_UP.test(text) && !/\b(?:do|did|would|could|should|can|will) i (?:ever )?(?:give up|quit|surrender)\b/i.test(text);
/** A handoff spoken to the cohost after the creator's card, even when nobody says "next card". */
const PASSES_TURN = /(?:^|[.!?,:]\s*|\b(?:okay|alright|now)\s+)(?:your (?:turn|go)(?: to (?:guess|play))?(?: now)?|you['’]re up|let['’]?s see (?:if you (?:can )?do (?:any )?better|how you do))(?=$|[.!?,]|\s+and\b)/i;
/**
 * What the creator actually said between cards on 21 Nov, of which the patterns before these matched 2
 * in 11: "Pull your card put your card on your head. Hurry up", "Next next card. Why is it taking so
 * long?". Handing the game over to the cohost counts after their own card only. A push ("come on") is
 * also what people shout at a card they have just lost, so it only counts in a line that is not arguing.
 */
const HANDS_OVER = /\b(?:your card|put (?:it|the card|your card|yours) on|let['’]?s see what you(?:['’]ve| have)? (?:have|got)|you go|go ahead)\b/i;
const PUSHES_ON = /\b(?:hurry up|come on)\b/i;
/** The cohost telling the creator they got it. */
const SAYS_YES = /\b(yes|yeah|yep|yup|correct|right|got it|you got|lucky|finally)\b/i;
/**
 * A line thrown back at it on its own card, and not one asking for time. "Hold on.", "Hang on, let me
 * think." and a "Why..." that trails off are the creator thinking about its question, which is theirs
 * to answer in their own time: they were taken as thrown back, and the question asked again at them the
 * moment they asked for time (review of 2026-11-25).
 */
// (TAKING_TIME lives in who-am-i.ts since 2026-11-25: the game with a card on each head needs it too.)
const challenges = (text: string) => argues(text.replace(TAKING_TIME, ' '));

/**
 * How this game is played, and for its tests the dice: every draw in it (the cards, the dealt answers,
 * the form of its own moves, whether a miss of its own gets a line) comes from here.
 */
export type WhoTurnsOptions = GameOptions & {
  dice?: () => number;
  /** In place of the careful model, for the checked answers of a card (see SHEET_WRITER). In tests none are written unless this is given. */
  writeSheet?: (system: string, user: string) => Promise<string | null>;
};

/**
 * The cohost's next move on its own card, as the engine makes it: a question (with a name the last
 * answer ruled out, when it is the one in five that may say so first), a name to guess (the words of
 * the guess, and two of the things it was told when it is to say those first), a hint to ask for, the
 * card given up (what it is told), or nothing prepared.
 */
type OwnMove = { kind: 'ask'; question: string; notName: string } | { kind: 'guess'; name: string; line: string; from: string } | { kind: 'hint' } | { kind: 'told'; text: string } | { kind: 'none' };
/** The same wrong name heard again within this long is the same guess, not a second one. */
const SAME_GUESS_WITHIN = 8000;

export type Tally = { card: string; questions: number; gaveUp: boolean };

/** Who is ahead on the tally: more cards worked out, and between equals, fewer questions asked on them. Null for a tie. */
export function leader(tally: Record<Player, Tally[]>): Player | null {
  const got = (player: Player) => tally[player].filter((one) => !one.gaveUp).length;
  const asked = (player: Player) => tally[player].reduce((sum, one) => sum + one.questions, 0);
  if (got('creator') !== got('cohost')) return got('creator') > got('cohost') ? 'creator' : 'cohost';
  if (asked('creator') !== asked('cohost')) return asked('creator') < asked('cohost') ? 'creator' : 'cohost';
  return null;
}

/**
 * Who Am I played a turn at a time, the way it goes in the clips that do best ("Heads up").
 *
 * One card, on one head. The one wearing it asks yes-or-no questions about it, one after another, and
 * the other only answers, heckles and now and then gives a hint, until the card is named or given up
 * on. Then the next card goes on the other head. Nobody is asking and answering in the same breath,
 * which is what made the game with two cards at once hard to follow: there, every line was an answer
 * to their question and a question of one's own.
 *
 * What is kept is a tally: for each card, how many questions it took, or that it was given up on.
 * More cards worked out wins; between equals, fewer questions. It is on the board and in the record, and
 * nobody says it: the cohost is never handed a number of questions (2026-11-25).
 *
 * The secret is kept the same way as before. On the creator's turn the cohost's model is told their
 * card and the studio is not shown it. On the cohost's turn the studio is shown its card and its model
 * is never told: its questions come from the engine, which plays from a table of the deck written
 * before any card is dealt (see who-table.ts), or failing that from a second small model that has seen
 * no card at all (the question-picker in who-am-i.ts). Neither can leak what it is looking at.
 *
 * A voice that hears the room (Gemini Live) collects each move by calling for it. A voice that is
 * handed its words (a chain voice, GameOptions.chain) has nothing to call: the engine makes the move
 * the moment the creator has answered, and says it in fixed words or hands it to the writer (see
 * chainMove and Game.quickLine).
 */
export function createWhoAmITurns(deck: WhoAmIDeck, set: Set, cohostName: string, remembered: string[] = [], options: WhoTurnsOptions = {}): Game {
  const dice = options.dice ?? Math.random;
  // (One card each unless the deck asks for more: the creator guesses until they have it or give up, then
  // the cohost does, and each of those is a Short of its own.)
  // (Every deck written so far says three, from when a game was three cards each. YAPPED_WHO_CARDS asks for more.)
  const rounds = Math.max(1, Math.min(Number(process.env.YAPPED_WHO_CARDS) || (process.env.NODE_TEST_CONTEXT ? (deck.rounds ?? 1) : 1), Math.floor(deck.items.length / 2)));
  const turns = rounds * 2;
  const sealed = firstAsked(shuffle(deck.items, dice), options.order).slice(0, turns);
  /** A chain voice is handed fixed words and silent notes; a live one can only be asked for a line (see GameOptions.chain). */
  const chain = options.chain === true;
  const answerRoom = chain ? ANSWER_ROOM_CHAIN : ANSWER_ROOM_LIVE;
  let phase: WhoAmIState['phase'] = 'intro';
  let turn = 0;
  let guesser: Player = 'creator';
  let toldNoCardAt = 0;
  // The checked answers for the cards that will go on the creator's head, in the order they are dealt,
  // written while the game opens. (It was every card in the deck, three at a time in the deck's order:
  // twenty calls to the careful model for a game that answers from one of them, and the first card's
  // was seldom back before it was dealt. Now that the first card goes on at once, its answers are
  // written first, and the deal waits a moment for them: see FIRST_CARD_SHEET_WAIT.)
  const sheets = new Map<string, string>();
  const sheetsDue = new Set<string>();
  const writeSheet = options.writeSheet ?? (process.env.NODE_TEST_CONTEXT ? null : (system: string, user: string) => thinkWell(system, user, 20_000));
  if (writeSheet) {
    const queue = sealed.filter((_, i) => i % 2 === 0);
    for (const item of queue) sheetsDue.add(item.id);
    const worker = async () => {
      for (let item = queue.shift(); item; item = queue.shift()) {
        const sheet = await writeSheet(SHEET_WRITER, `The cards are ${deck.noun}s.\nCard: ${item.name}${item.blurb ? `\nAbout it: ${item.blurb}` : ''}${item.facts?.length ? `\nLooked up, and true: ${item.facts.join('; ')}` : ''}`).catch(() => null);
        sheetsDue.delete(item.id);
        if (!sheet?.trim()) continue;
        sheets.set(item.id, sheet.trim().split(/\r?\n/).filter(Boolean).slice(0, 16).join(' | '));
        // Late: its card is already on. It goes to the cohost as soon as anything does.
        if (card === item && guesser === 'creator' && phase === 'asking') set.cue(`THE ANSWERS for the card on their head, now checked, for your eyes only: ${sheets.get(item.id)}. From here on answer from these and not from memory.`);
      }
    };
    void Promise.all([worker(), worker(), worker()]).catch(() => undefined);
  }
  let card: GameItem | null = null;
  let asked = 0; // questions asked about the card now on, guesses at its name included; a hint is free
  const tally: Record<Player, Tally[]> = { creator: [], cohost: [] };
  const score: Record<Player, number> = { creator: 0, cohost: 0 };
  let lastResult: WhoAmIState['lastResult'] = null;

  let settledAt = Date.now();
  let advanceWhenQuiet = false;
  let dealtAt = 0;
  /** The cue that puts the first card on and asks for the name of the game: asked once more if nothing comes of it. */
  let titleCue = '';
  let titleAskedAgain = false;
  /** When the creator asked for the next card (0 for not since the last one). It is dealt at the first half second of quiet. */
  let nextAskedAt = 0;
  /**
   * When the creator last spoke between cards; whether its line after their card may ask them something
   * (how they got it); and when it did: the next card waits for that answer.
   */
  let betweenCardsAt = 0;
  let asksThem = false;
  let askedThemAt = 0;
  /**
   * The game is held still until then: the creator has brought their own life in, and nothing is dealt
   * or handed over meanwhile (see Game.pause). It ends early at four seconds of quiet.
   */
  let pausedUntil = 0;
  const PAUSE_ENDS_AT_QUIET = 4000;
  /** What it remembers from an earlier game, handed over once, with the first card that is settled. */
  let memoryOwed = remembered[0] ?? '';
  // (A question about them and their card was dealt here at their solve, six games in ten, until
  // 2026-11-25. It came out as a talk-show question in the cue's own words, "Yes! Would you want her
  // powers?" and "Yes. Have you watched the movies lately?", and was never answered before the next card:
  // who-gemini-scripted 24.7, who-gemini-replay 60.8. At a solve the hosts ask how, or accuse: see settle.)
  // The cohost's lines the game has looked at. (Its words were compared until 2026-11-25, and a second
  // "No." straight after a first was never seen: see watchLines.)
  const itsLines = watchLines(() => set.recentLines());
  const counted = new Set<number>();
  const stung = new Set<number>();
  const feelings = createFeelings();
  // It walks in the way its last game left it (see cohost/character.ts).
  if (options.character?.mood) feelings.seed(options.character.mood);
  let last: { by: Player | 'nobody'; asked: boolean; text: string } = { by: 'nobody', asked: false, text: '' };
  let prodded = 0;
  let prodAt = 0;
  let arguedAt = 0;
  /**
   * The creator named their card, or gave up on it, and the cohost has yet to say so. It heard them, so
   * it usually does by itself: "Yes." or "It was Black Panther." Holds what it is told if its next line
   * does not (asked as well as left to it, it said it twice).
   */
  let unconfirmed: { told: string; said: (line: string) => boolean } | null = null;
  /** What it is told once its yes to their right guess is out (a voice that was handed the yes): the line after it. */
  let afterYes = '';
  /**
   * The one line that they beat it, held back from its line on its own last card when they asked how it
   * got it (see settle), for the line after: `seenAt` is when that line of its own was out. Dropped if
   * they speak first.
   */
  let concession: { text: string; seenAt: number } | null = null;
  /** Its own guess was just ruled right by their yes: when, whether they asked how (see asksHow), and whether its line about it is out. */
  let ownSolve: { at: number; askedHow: boolean; answered: boolean } | null = null;
  /**
   * Something they staked themselves on about this game ("I'm gonna smoke you at this."), held by the
   * game to give back the moment it goes wrong: one a game (see Game.onJudged). In the reference Shorts a
   * guarantee is thrown back in the same words the moment it fails; of three boasts held in fifteen of
   * our sessions, none was ever given back (study of 2026-11-25).
   */
  let boast: { words: string; done: boolean } | null = null;
  /**
   * The one line its solve is about when their boast is decided by it: it has gone wrong for them (the
   * board is the cohost's: it took fewer questions than they did, or they gave up), or it came true on
   * the last card. '' otherwise, and once it has been said.
   */
  const boastBack = (ahead: Player | null, lastCard: boolean): string =>
    !boast || boast.done
      ? ''
      : ahead === 'cohost'
        ? `Earlier in this game they said "${boast.words}", and it has just gone wrong for them: give them their own words back, once, in one line.`
        : ahead === 'creator' && lastCard
          ? `Earlier in this game they said "${boast.words}", and they called it: one line, and it stings.`
          : '';
  /**
   * What goes with a guess, for the moment they say it is right (see IF_RIGHT): their boast, when that
   * right guess decides it. (Worked out the same for a right guess and a wrong one, so nothing about
   * which it is can be read from it.)
   */
  const ifRight = (): string => {
    const back = boastBack(leader({ creator: tally.creator, cohost: [...tally.cohost, { card: '', questions: asked + 1, gaveUp: false }] }), turn >= turns);
    return back ? ` If they say you are right: ${back} No number.` : IF_RIGHT;
  };

  // The creator's turn to guess: what the cohost has answered, and the hints.
  /** Their question that the cohost's next line answers; whether their last line was a move on the card, and whether its last line was the answer to one. */
  let openQuestion = '';
  let lastWasMove = false;
  let answeredMove = false;
  /** Its answers on this card, each with the question: what a wrong name is held against. */
  let answersGiven: { q: string; a: Answer }[] = [];
  /** Names an answer of its own has ruled out (by card id), with that answer in words; and names near enough to the card to be called close. */
  let ruledOut = new Map<string, string>();
  let closeTo = new Set<string>();
  /**
   * What it was told about a wrong name, by card id, and when: one guess reaches the game more than once
   * (from the ears as the sentence grows, and from the cohost's own report), and gets one reply.
   */
  let wrongReplies = new Map<string, { told: string; at: number }>();
  let lastWrongKind: WrongKind = 'plain';
  let wrongKindsPlayed = new Set<WrongKind>();
  let wrongPack: boolean[] = [];
  /** The dealt answers, and whether one is out that the cohost has not yet answered with. */
  let answerPack: string[] = [];
  let answerNoteOut = false;
  const answerNoted = new Set<number>();
  /** How many hints the creator has had on this card (three at most), when the last was handed over, and how many questions they had asked by then. */
  let hintStep = 0;
  let hintAt = 0;
  let hintMoves = 0;
  /** They said they want no hints on this card: none is handed over until they ask. */
  let hintsDeclined = false;

  // The cohost's turn to guess: the question-picker, as in the game with two cards.
  /** How many hints it has asked for on this card, whether one is asked for and not yet given (and said out loud yet), and what they said to it. */
  let hintsAsked = 0;
  let awaitingHint = false;
  let hintAskedAt = 0;
  let hintVoiced = false;
  /** When its request for a hint was said (see HINT_NOT_COMING). */
  let hintVoicedAt = 0;
  let hintGiven: { q: string; a: string; startedAt: number; before: string } | null = null;
  /**
   * They have said something to its request since it was said: the hint, or a no to one. Its next move
   * follows either. (Whether they had was read from who spoke last, and a line of its own taking the
   * hint left it told to wait for a hint it already had, with nothing more ever sent: review of 2026-11-25.)
   */
  let hintAnswered = false;
  /** The creator said no to a right guess: held a moment, in case it was a joke. */
  let heldNo = 0;
  let wrong: string[] = [];
  /** A name it is guessing: `line` is how the engine handed it over, when it did ("Am I Thor?", or flat: "I'm Thor."). */
  let guess: { name: string; right: boolean; at: number; voicedAt: number; reminded: boolean; line?: string } | null = null;
  let facts: { q: string; a: string }[] = [];
  let pendingQ = '';
  let pendingSaid = false;
  let answerThatPickedIt: Answer | null = null;
  let heard: Answer | null = null;
  /** The line of theirs that answer was read from: what they added to the word is a clue too (they added something to 9 of 37 answers, and the picker never saw it). */
  let heardText = '';
  /**
   * What they have said since its question was said, by when each line began. An answer the ears could
   * not read on its first word ("Uh, no.") is read from here, and a call for its move with nothing of
   * theirs since is the same call made again. (Both were read from who spoke last, which a line of its
   * own changes: review of 2026-11-25.)
   */
  const sinceAsked = new Map<number, string>();
  /** When the latest of those last came in (see RULED_OUT_FRESH). */
  let sinceAskedAt = 0;
  const theirWords = () => [...sinceAsked.values()].join(' ');
  /** Its question is said, and nothing they have said answers it: the question is theirs to answer, in their own time. */
  const unanswered = () => !!pendingQ && pendingSaid && !heard && !answerAnywhere(theirWords());
  let earlyRuling: { name: string; answer: Answer; startedAt: number } | null = null;
  let questionAnswerAt = 0;
  /** The picker's move for each answer, with the names it says are still possible after it; and whether it has been asked and has not answered yet. */
  let ready: Partial<Record<Answer, Move & { left?: string[] }>> | null = null;
  let pickerOut = false;
  let planNumber = 0;
  let sinceGuess = 0;
  let openerQueue: string[] = [];
  /**
   * The names its card can still be, by the engine's own account: the cards not yet played in this
   * game, less the ones an answer has ruled out (by the deck's table, or by the picker's own list)
   * and the ones it has guessed wrong. `taken` is the answers it has had on this card, to be read
   * against a table that arrives late; `tableOff` says an answer of theirs has contradicted the
   * table on this card (every name left was ruled out), after which it is not played from.
   */
  let table: AnswerTable | null = null;
  let pool: GameItem[] = [];
  let ruled = new Set<string>();
  let lastRuledOut: GameItem[] = [];
  /** When the answer that ruled those out came in, while it is their last word; 0 when it is not (see RULED_OUT_FRESH). */
  let ruledOutAt = 0;
  let taken: { q: string; a: Answer }[] = [];
  let tableOff = false;
  /** Something has been said to it that no table holds (a hint, a fact thrown back): the picker, which reads it, goes first for one move. */
  let pickerFirst = false;
  /** Whether this card's one chance of a cold guess has been drawn; the dealt forms of thinking aloud, and one owed from a question that had nothing to say. */
  let coldDrawn = false;
  let askAloud: boolean[] = [];
  let guessAloud: boolean[] = [];
  let aloudOwed = false;
  /** A name it was handed as ruled out, to say so: said with "I'm not", it is not a guess. `aloudAt` is when the answer that ruled it out came in. */
  let aloudName = '';
  let aloudAt = 0;
  /** A guess of its own has just been ruled wrong, and it has not made its next move: what that move comes with. */
  let missed: { name: string; corrected: boolean } | null = null;
  /** Its misses on this card, whether the last of them got a line of its own, and the pack the ones after the first are dealt from (see missTold). */
  let missesOnCard = 0;
  let reactedToMiss = false;
  let missPack: boolean[] = [];
  /** The line of theirs it has already been told to take on the chin (see THROWN_BACK): told once. */
  let tookBack = '';
  /** On a voice that is handed its words: since when a move has been owed that no sentence of theirs will bring (see OWED_MOVE_QUIET), and whether its unsaid request for a hint has been chased. */
  let owedAt = 0;
  let hintChased = false;
  // These are what was actually said, not what the picker prepared. A prepared line can be skipped,
  // repeated by the voice model, or reported by a tool before the words reach the room. The tally is
  // therefore taken only from this ledger, once per distinct question or name.
  let questionsAsked: string[] = [];
  let namesGuessed: string[] = [];

  const itemNamed = (name: string) => deck.items.find((item) => namesCard(name, item));
  const nameKey = (name: string) => itemNamed(name)?.id ?? tokens(name).join('');
  const sameName = (a: string, b: string) => nameKey(a) === nameKey(b);
  const newQuestion = (question: string) => {
    if (!question || questionsAsked.some((askedBefore) => sameQuestion(askedBefore, question))) return false;
    questionsAsked.push(question);
    return true;
  };
  const newGuess = (name: string) => {
    if (!name || namesGuessed.some((guessedBefore) => sameName(guessedBefore, name))) return false;
    namesGuessed.push(name);
    return true;
  };
  const countMove = (isNew: boolean) => {
    if (!isNew) return false;
    asked += 1;
    set.publish();
    return true;
  };

  // Speech completion, the creator's answer and a picker call can all arrive between two ticks.
  // Claim a newly heard planned question before either input consumes it.
  function hearPendingQuestion() {
    if (!pendingQ || pendingSaid) return;
    const { line, fresh } = itsLines.look();
    if (!fresh) return;
    const spoken = questionSaid(line);
    // (Said its own way, it is still the question it was handed: see rewordsQuestion.)
    if (!rewordsQuestion(spoken, pendingQ)) return;
    pendingSaid = true;
    itsLines.seen();
    last = { by: 'cohost', asked: true, text: line };
    // (Both ways of putting it are on the ledger, so that it is one question however it is said again: the
    // table's own words keep it from being handed over again, review of 2026-11-25.)
    const isNew = newQuestion(spoken);
    countMove(newQuestion(pendingQ) || isNew);
  }

  // The deck's table of answers: asked for as the game is made, a card of the creator's before the
  // cohost's own goes on. (In a test, only when the test's set has a model to ask.)
  const askTable = set.thinkWell ?? set.think;
  if (askTable) {
    void tableFor(deck, (system, user) => askTable(system, user)).then((made) => {
      table = made;
      // (Late: its card is already on. The answers it has had so far are read against the table now.)
      if (made && phase === 'asking' && guesser === 'cohost') for (const one of taken) rule(one.q, one.a, false);
    });
  }

  /**
   * The names its card can still be (see `pool`). When that is none of them, an answer was wrong
   * somewhere, theirs or the table's: the table is put down for this card, and every name it has not
   * tried is possible again.
   */
  function candidates(): GameItem[] {
    const open = () => pool.filter((item) => !ruled.has(item.id) && !wrong.some((tried) => sameName(tried, item.name)));
    const left = open();
    if (left.length || !ruled.size) return left;
    tableOff = true;
    ruled = new Set();
    return open();
  }

  /** Take an answer of theirs to a question the table has: the names it rules out are no longer possible. `news` when it is the answer just given, and what it ruled out can be said. */
  function rule(question: string, answer: Answer, news = true) {
    if (!table || tableOff) return;
    const left = candidates();
    const out = tableOff ? null : ruledOutBy(table, question, answer, left);
    if (!out?.length) return;
    // (Every name that was left: their answer and the table disagree, and they are the one looking at the card.)
    if (out.length === left.length) {
      tableOff = true;
      ruled = new Set();
      return;
    }
    for (const item of out) ruled.add(item.id);
    if (news) lastRuledOut = out;
  }

  /** The picker's own list of what is still possible: a name not on it is out, unless that would leave none. */
  function narrowTo(names: string[] | undefined) {
    if (!names?.length) return;
    const left = candidates();
    const keep = left.filter((item) => names.some((name) => namesCard(name, item)));
    if (!keep.length || keep.length === left.length) return;
    lastRuledOut = left.filter((item) => !keep.includes(item));
    for (const item of lastRuledOut) ruled.add(item.id);
  }

  /** Whether the table has the next move whatever they answer to this question ('' for no question out): then the picker is not asked at all. */
  function tableHasNext(question: string): boolean {
    if (!table || tableOff || pickerFirst) return false;
    const left = candidates();
    // (Finding no name left puts the table down: see candidates.)
    if (tableOff) return false;
    const decides = (names: GameItem[], narrowed: boolean, mustAsk: boolean) =>
      (!mustAsk && narrowed && names.length <= 2 && names.length > 0) || splitters(table!, names, question ? [...questionsAsked, question] : questionsAsked).length > 0;
    if (!question) return decides(left, ruled.size > 0, wrong.length > 0 && sinceGuess === 0);
    return ANSWERS.every((answer) => {
      const out = ruledOutBy(table!, question, answer, left) ?? [];
      // (An answer that would rule out every name left puts the table down: the picker is wanted then.)
      return out.length < left.length && decides(left.filter((item) => !out.includes(item)), ruled.size + out.length > 0, false);
    });
  }

  function plan(question: string, said: boolean, pickedFrom: Answer | null = null) {
    pendingQ = question;
    pendingSaid = said;
    answerThatPickedIt = pickedFrom;
    heard = null;
    heardText = '';
    sinceAsked.clear();
    ready = null;
    const mine = ++planNumber;
    pickerOut = false;
    if (!set.think || tableHasNext(question)) return;
    pickerOut = true;
    const known = facts.length ? facts.map((fact) => `- "${fact.q}" -> ${fact.a}`).join('\n') : '(nothing yet)';
    const push = sinceGuess >= 8 ? ' Enough questions have been asked: EVERY move you give now must be a guess.' : sinceGuess >= 5 ? ' You are far enough in to guess: give a guess wherever one name clearly fits best.' : '';
    // (Never two names running. Six in a row were guessed on one card on 21 Nov, two of them not in the deck.)
    const afterMiss = !question && wrong.length > 0 && sinceGuess === 0 ? ' Your last move was a wrong guess: this move MUST be a question.' : '';
    // (A hint is what a host guesses from, on the next turn: "People from Turkey." -> "Am I Amouranth?".
    // Told nothing, the picker asked one more question after "Shield": "Do I carry the shield?", then
    // "Am I Captain America?", 10 s later, who-sonnet-scripted 114.5, 2026-11-25.)
    const afterHint = !question && hintGiven ? ' They have just given you a hint: if one name on the list fits it and everything known, the move is a guess at it.' : '';
    const want = question
      ? `The question just asked, not answered yet: "${question}"\nGive the next move for each answer it might get, as JSON: {"yes": MOVE, "no": MOVE, "kind of": MOVE}`
      : 'Give the next move, as JSON: {"next": MOVE}';
    // It is given only the names still possible, and gives back the ones each answer would leave: a
    // guess at a name outside them is refused (it proposed names that clashed with answers it had been given).
    void set
      .think(
        PICKER(deck.noun, shuffle(candidates(), dice).map((item) => item.name)),
        `Known about the card so far:\n${known}\nNames already guessed, all wrong: ${wrong.join(', ') || 'none'}.${push}${afterMiss}${afterHint}\n${want}\nA MOVE is {"ask": "...", "left": [...]} or {"guess": "...", "left": [...]}: "left" is every name on the list that still fits everything known, that answer included.`,
      )
      .then((reply) => {
        if (mine === planNumber) pickerOut = false;
        const json = reply?.match(/\{[\s\S]*\}/)?.[0];
        if (mine !== planNumber || !json) return;
        const parsed = JSON.parse(json) as Record<string, unknown>;
        const moves: Partial<Record<Answer, Move & { left?: string[] }>> = {};
        for (const answer of ANSWERS) {
          const raw = parsed[answer] ?? parsed.next;
          const move = asMove(raw);
          const left = (raw as { left?: unknown } | null)?.left;
          if (move) moves[answer] = Array.isArray(left) ? { ...move, left: left.filter((name): name is string => typeof name === 'string') } : move;
        }
        ready = moves;
      })
      .catch(() => {
        if (mine === planNumber) pickerOut = false;
      });
  }

  function closeQuestion(answer: Answer | null) {
    if (pendingQ && pendingSaid && !facts.some((fact) => sameQuestion(fact.q, pendingQ))) {
      const got = answer ?? heard;
      // What they added to the word is a clue too, and goes to the picker with it.
      const words = (heardText || (last.by === 'creator' ? last.text : '')).trim();
      facts.push({ q: pendingQ, a: `${got ?? 'no clear answer'}${words.split(/\s+/).length > 3 ? `; they added: "${words.slice(0, 120)}"` : ''}` });
      lastRuledOut = [];
      // (What it rules out may be said only while the line the answer came in is their latest: see
      // RULED_OUT_FRESH. With nothing of theirs written down yet, the answer was reported as they gave it.)
      const latest = sinceAsked.size ? Math.max(...sinceAsked.keys()) : 0;
      const lastWord = !latest || (heard ? questionAnswerAt === latest : !!answerAnywhere(sinceAsked.get(latest)!));
      ruledOutAt = !latest ? Date.now() : lastWord ? sinceAskedAt : 0;
      if (got) {
        taken.push({ q: pendingQ, a: got });
        rule(pendingQ, got);
      }
    }
    pendingQ = '';
    pendingSaid = false;
    heard = null;
    heardText = '';
    sinceAsked.clear();
  }

  /**
   * The cohost's next move. From the deck's table while it has one to give: a guess once the answers
   * have left two names or fewer, else the question that splits what is left most evenly. Failing
   * that (no table, or no question left in it that tells the names apart), the picker's move for this
   * answer, a stock opener, or a question the picker meant for another answer.
   */
  function nextMove(answer: Answer | null): Move | null {
    // (Never two names running: after a miss, a question.)
    const mustAsk = wrong.length > 0 && sinceGuess === 0;
    const fresh = (question: string) => !questionsAsked.some((askedBefore) => sameQuestion(askedBefore, question));
    const untried = (name: string) => !!itemNamed(name) && !wrong.some((tried) => sameName(tried, name)) && !namesGuessed.some((tried) => sameName(tried, name));
    const guessAmong = (names: GameItem[]): Move | null => {
      const open = names.filter((item) => untried(item.name));
      return open.length ? { guess: pick(open).name } : null;
    };
    const usable = (move: (Move & { left?: string[] }) | undefined): move is Move & { left?: string[] } => !!move && ('ask' in move ? fresh(move.ask) : !mustAsk && untried(move.guess));
    let left = candidates();
    const playsTable = () => !!table && !tableOff;
    /** Two names or fewer left by its answers: the guess. */
    const downToTwo = () => (playsTable() && !mustAsk && ruled.size > 0 && left.length <= 2 ? guessAmong(left) : null);
    if (!coldDrawn) {
      // Now and then a card opens on a name, before any question.
      coldDrawn = true;
      const cold = !mustAsk && left.length > 2 && !facts.length && !questionsAsked.length && !namesGuessed.length && dice() < COLD_GUESS_SHARE ? guessAmong(left) : null;
      if (cold) return cold;
    }
    const viaTable = (): Move | null => {
      if (!playsTable()) return null;
      const two = downToTwo();
      if (two) return two;
      const split = splitters(table!, left, questionsAsked);
      return split.length ? { ask: pick(split) } : null;
    };
    const viaPicker = (): Move | null => {
      const picked = answer ? ready?.[answer] : undefined;
      if (!usable(picked)) return null;
      narrowTo(picked.left);
      left = candidates();
      // (A guess of the picker's has to be at a name still possible.)
      if ('guess' in picked) return left.some((item) => namesCard(picked.guess, item)) ? { guess: picked.guess } : null;
      return downToTwo() ?? { ask: picked.ask };
    };
    const move = pickerFirst ? (viaPicker() ?? viaTable()) : (viaTable() ?? viaPicker());
    pickerFirst = false;
    if (move) return move;
    if (playsTable()) {
      // No question left splits them and the picker has nothing. A question whose answer could still
      // rule a name out, if the table has one; failing that, few enough names is a guess.
      const teller = tellers(table!, left, questionsAsked)[0];
      if (teller) return { ask: teller };
      const among = !mustAsk && ruled.size > 0 && left.length <= GUESS_AT_MOST ? guessAmong(left) : null;
      if (among) return among;
    }
    // A stock opener. (Playing from the table, not one whose answer every name left already gives,
    // unless a question is owed after a miss and there is no other.)
    const stock = openerQueue.filter(fresh);
    const opener = (playsTable() ? stock.find((question) => !answerKnown(table!, question, left)) : undefined) ?? (playsTable() && !mustAsk ? undefined : stock[0]);
    if (opener) {
      openerQueue = openerQueue.filter((question) => question !== opener);
      return { ask: opener };
    }
    const spare = ANSWERS.map((other) => ready?.[other]).find((one) => usable(one) && 'ask' in one);
    return spare && 'ask' in spare ? { ask: spare.ask } : null;
  }

  /**
   * Whether its next move for this answer would be a guess, looked at without making it or changing
   * anything (see nextMove): the table has left two names or fewer, or the picker's move for it is a
   * guess at a name still possible. Never straight after a miss.
   */
  function guessReady(answer: Answer | null): boolean {
    if (wrong.length > 0 && sinceGuess === 0) return false;
    const untried = (item: GameItem) => !wrong.some((tried) => sameName(tried, item.name)) && !namesGuessed.some((tried) => sameName(tried, item.name));
    const open = pool.filter((item) => !ruled.has(item.id) && untried(item));
    if (!open.length) return false;
    if (table && !tableOff && ruled.size > 0 && open.length <= 2) return true;
    const picked = answer ? ready?.[answer] : undefined;
    return !!picked && 'guess' in picked && open.some((item) => namesCard(picked.guess, item));
  }

  /**
   * Its next move, made: the question is out for the picker to work on, the guess is waiting for its
   * voice, the hint is being asked for. How the move is put to the cohost depends on its voice (see
   * my_next_question for one that calls its moves, and chainMove for one that is handed its words).
   */
  function ownMove(answer: Answer | null, hadQuestion: boolean): OwnMove {
    const afterMiss = !!missed;
    missed = null;
    owedAt = 0;
    // It never gives a card up by itself any more: stuck, it asks for a hint, as a stuck player does in
    // the reference Shorts, and once more a few questions on. Only after two hints and a long card
    // does it ask to be told. (It gave up at twelve questions before, on its own count.)
    if (hintsAsked >= 2 && asked >= COHOST_GIVES_UP_AT) return { kind: 'told', text: settle(false) };
    // (Not while a guess is ready. It asked for a hint at seven questions because it was seven, and again
    // after an Avenger, a human, no flying, a weapon and no gadgets, which is Captain America, then named
    // him two moves after the hint: who-sonnet-scripted 57.4 and 71.8, 2026-11-25. A stuck player asks;
    // one with a name in mind says it.)
    const stuck = (hintsAsked === 0 && (asked >= COHOST_ASKS_HINT_AT || wrong.length >= COHOST_ASKS_HINT_AT_WRONG)) || (hintsAsked === 1 && asked >= hintMoves + COHOST_ASKS_AGAIN_AFTER);
    if (stuck && !guessReady(hadQuestion ? answer : 'no')) {
      hintsAsked += 1;
      hintMoves = asked;
      awaitingHint = true;
      hintAskedAt = Date.now();
      hintVoiced = false;
      hintGiven = null;
      hintAnswered = false;
      hintChased = false;
      return { kind: 'hint' };
    }
    const next = nextMove(hadQuestion ? answer : 'no');
    if (!next) return { kind: 'none' };
    if ('guess' in next) {
      const named = itemNamed(next.guess)!;
      sinceGuess = 0;
      aloudName = '';
      // One guess in four is said flat. Three in ten come with two of the things it was told, to be said first.
      const line = dice() < FLAT_GUESS_SHARE ? `I'm ${named.name}.` : `Am I ${named.name}?`;
      guess = { name: named.name, right: named.id === card!.id, at: Date.now(), voicedAt: 0, reminded: false, line };
      if (!guessAloud.length) guessAloud = shuffle(GUESS_ALOUD, dice);
      const told = facts.filter((fact) => /^(?:yes|no)\b/.test(fact.a) && !itemNamed(fact.q));
      // (Not as quoted questions: a line quoted to it is a line it says, and these it has already asked.)
      const from = guessAloud.pop()! && told.length >= 2 ? shuffle(told, dice).slice(0, 2).map((fact) => `${fact.q.replace(/[?.!\s]+$/, '')}: ${fact.a.split(';')[0]}`).join('; ') : '';
      return { kind: 'guess', name: named.name, line, from };
    }
    sinceGuess += 1;
    // One question in five may start with what the last answer ruled out. A question whose answer
    // ruled nothing out has nothing to say: it is owed to the next one that has. (Not the question
    // after a miss: that one comes with the miss.)
    if (!aloudOwed && !afterMiss) {
      if (!askAloud.length) askAloud = shuffle(ASK_ALOUD, dice);
      aloudOwed = askAloud.pop()!;
    }
    // (Only while that answer is their last word and fresh, else it comes from nowhere: see RULED_OUT_FRESH.)
    const fresh = ruledOutAt > 0 && Date.now() - ruledOutAt < RULED_OUT_FRESH;
    const notName = !afterMiss && aloudOwed && fresh && lastRuledOut.length ? pick(lastRuledOut).name : '';
    if (notName) aloudOwed = false;
    aloudName = notName;
    aloudAt = notName ? ruledOutAt : 0;
    lastRuledOut = [];
    ruledOutAt = 0;
    plan(next.ask, false, answer);
    return { kind: 'ask', question: next.ask, notName };
  }

  const other = (player: Player): Player => (player === 'creator' ? 'cohost' : 'creator');
  /**
   * The name of the game and what is at stake, in one breath: the first words of ten of the eleven
   * card-on-the-head Shorts measured ("Guess your brand, last one to get it loses."). Said by the cohost,
   * not the reader: on a live voice the card can only reach it with a line that is asked for, and this
   * is the line. Untried (2026-11-25).
   */
  const title = `Guess your ${deck.noun}. Fewest questions wins.`;
  const pick = <T>(items: T[]) => items[Math.min(items.length - 1, Math.floor(dice() * items.length))]!;

  /**
   * One thing the checked answers say about the card, for the hint at this step to be made from: its
   * kind, its team or who it is with for the first, what it is best known for after that. One, and
   * never in the sheet's words: handed every such entry, it gave them all, in encyclopedia wording ("Your
   * host is Eddie Brock and your catchphrase is we are.", "You're known as a dark mirror to Spider-Man.",
   * who-gemini-replay 240.5 and 186.5, 2026-11-25).
   */
  const hintFacts = (step: number) => {
    const entries = (card ? (sheets.get(card.id) ?? '') : '').split(' | ').filter(Boolean);
    const about = (pattern: RegExp) => entries.filter((entry) => pattern.test(entry.split(':')[0] ?? ''));
    const small = about(/\b(?:kind|sort|type|team|group|comes? from|usually|seen with|who (?:it|he|she|they) (?:is|are) with)\b/i);
    const big = about(/best known|known for/i);
    const from = step <= 1 ? (small.length ? small : big) : big.length ? big : small;
    return from.length ? ` One true thing to make it from, for your eyes only, and never in these words: ${pick(from)}.` : '';
  };

  /**
   * A note for the answer the cohost is about to give to this sentence of the creator's, sent once
   * however many times the sentence is heard. Only a chain voice gets a note with the sentence it
   * answers; a live voice has heard them and is already answering (see GameOptions.chain).
   */
  const noteFor = (startedAt: number, text: () => string) => {
    if (!chain || !set.aside || answerNoted.has(startedAt)) return false;
    answerNoted.add(startedAt);
    set.aside(text());
    return true;
  };

  /** How to answer their question, dealt from a shuffled pack of ten. */
  const answerNote = () => {
    if (!answerPack.length) answerPack = shuffle(ANSWER_NOTES.flatMap(([times, note]) => Array.from({ length: times }, () => note)), dice);
    return answerPack.pop()!;
  };

  /** Which of the names its answer has just ruled out, asked of the small model while the creator thinks of their next question. */
  function learnRuledOut(question: string, answer: Answer) {
    if (!set.think || !card || answer === 'kind of') return;
    const dealt = card;
    const others = deck.items.filter((item) => item.id !== dealt.id);
    void set
      .think(RULES_OUT, `The names: ${shuffle(deck.items, dice).map((item) => item.name).join(', ')}.\nThey asked: "${question}"\nThe true answer: ${answer}.`)
      .then((reply) => {
        if (card !== dealt || guesser !== 'creator') return;
        for (const name of namesIn(reply, 'out')) {
          // (Never the card itself: if the small model thinks the answer rules that out, it is the one that is wrong.)
          const item = others.find((one) => namesCard(name, one));
          if (item && !ruledOut.has(item.id)) ruledOut.set(item.id, `you already told them ${answer} when they asked "${question}"`);
        }
      })
      .catch(() => undefined);
  }

  /** Which of the other names are close to the card, asked once as it goes on. Nothing is called close on a guess. */
  function learnClose() {
    if (!set.think || !card) return;
    const dealt = card;
    const others = deck.items.filter((item) => item.id !== dealt.id);
    const described = (item: GameItem) => `${item.name}${item.blurb ? ` (${item.blurb})` : ''}`;
    void set
      .think(CLOSE_TO, `The card: ${described(dealt)}.\nThe other names: ${others.map(described).join('; ')}.`)
      .then((reply) => {
        if (card !== dealt) return;
        for (const name of namesIn(reply, 'close')) {
          const item = others.find((one) => namesCard(name, one));
          if (item) closeTo.add(item.id);
        }
      })
      .catch(() => undefined);
  }

  /**
   * What the cohost is told about a wrong guess at a name. In the reference Shorts 24 of 36 replies to
   * one are a word or two; the rest throw back the answer it clashes with, loud and laughing (the best
   * moments in those Shorts: 13 of 41), or say it was close when it was. Ours was "No. Not even close."
   * seven times, once to a guess that was close. So the reply is dealt: the first clash of a card and
   * the first close one are played, after that one time in three, and never the same twice running.
   * The clash is thrown back laughing, and no longer loud (2026-11-25): the creator's decision is that
   * loud is for the two or three moments a game that earn it, and a game can have several clashes.
   */
  function wrongName(item: GameItem): string {
    const now = Date.now();
    const had = wrongReplies.get(item.id);
    if (had && now - had.at < SAME_GUESS_WITHIN) return had.told;
    // (The one clash that is certain: a name they have already been told no to.)
    const clash = had ? `you already told them no to ${item.name}` : ruledOut.get(item.id);
    const open: WrongKind[] = [...(clash ? ['clash' as const] : []), ...(closeTo.has(item.id) ? ['close' as const] : [])].filter((kind) => kind !== lastWrongKind);
    let kind: WrongKind = 'plain';
    const first = open.find((one) => !wrongKindsPlayed.has(one));
    if (first) kind = first;
    else if (open.length) {
      if (!wrongPack.length) wrongPack = shuffle([false, false, true], dice);
      if (wrongPack.pop()) kind = open[0]!;
    }
    lastWrongKind = kind;
    wrongKindsPlayed.add(kind);
    const told =
      kind === 'clash'
        ? `The answer is no, and it could never have been: ${clash}. Throw that one fact back, laughing, in six words or fewer.`
        : kind === 'close'
          ? 'The answer is no, but it is close: say it is close, three words.'
          : 'The answer is no. Say the one word and nothing else.';
    wrongReplies.set(item.id, { told, at: now });
    return told;
  }

  /** A hint for the creator, handed over without being asked for: the next step up, at most three a card. */
  function handHint(now: number) {
    const before = { hintStep, hintAt, hintMoves };
    const dealt = card;
    hintStep += 1;
    hintAt = now;
    hintMoves = asked;
    set.cue(`${HANDED_HINTS[hintStep - 1]!}${hintFacts(hintStep)}`, true, 0, {
      // The cue may have waited out a sentence of theirs. A hint is never handed into a question: it is
      // put back, and comes at the next pause after an answer.
      stillTrue: () => {
        // (Their voice at the microphone counts before their words do: the ears write a sentence down a
        // second or more after it ends, and the cue leaves half a second after their last sound.)
        const spoken = last.by === 'creator' || (set.creatorVoicedSinceItsLine?.() ?? 0) >= UNANSWERED_VOICE_MS || set.earsBusy?.() === true;
        const still = phase === 'asking' && card === dealt && guesser === 'creator' && !spoken;
        if (!still && card === dealt) {
          // (Only its own step: they may have asked for a hint themselves since, and that one was theirs.)
          hintStep = Math.max(0, hintStep - 1);
          if (hintAt === now) ({ hintAt, hintMoves } = before);
        }
        return still;
      },
    });
  }

  /**
   * What it is told when the creator throws something back at it on its own card: a guess that an
   * answer of theirs had ruled out, or a question it should not have needed. In the reference Shorts
   * the one who guessed wrong blames the answers or himself, and no argument passes four turns. Told to
   * check the fact and explain itself, it argued one for a minute ("His healing factor isn't a
   * superpower based on the comics I've read.", 21 Nov). What they said is kept as a clue.
   */
  function thrownBack(text: string): string {
    tookBack = text;
    const told = text.trim().slice(0, 140);
    if (!facts.some((fact) => fact.q === 'They told you' && fact.a === told)) facts.push({ q: 'They told you', a: told });
    return thrownBackTold(text);
  }

  /**
   * What comes before its next move when a guess of its own has just been ruled wrong, on a voice whose
   * writer is handed that move. A line of its own comes on the first miss of a card, on a miss thrown
   * back at it or one they said more about, on a yes the board corrected, and on about one in three of
   * the rest, never two running. Otherwise '' and the move goes over in fixed words, nothing in front.
   * (Every miss had a line until 2026-11-25, asked for as what it was sure it was or blame on their
   * answers, and two came back in those words 9 s apart: "I was so sure, that mask threw me." and "I was
   * so sure I was Deadpool, your answers are junk.", who-sonnet-scripted 37.2 and 46.5. In the reference
   * Shorts most wrong names get no line at all, qmhFTnC0hYs 9.9 to 15.8. The line is described, never
   * phrased: a phrase in a note comes back word for word.)
   */
  function missTold(miss: { name: string; corrected: boolean }, text: string | null): string {
    missesOnCard += 1;
    if (text !== null && tookBack !== text && challenges(text)) {
      reactedToMiss = true;
      return thrownBack(text);
    }
    const added = text !== null && text.trim().split(/\s+/).length > 3 ? text.trim().slice(0, 140) : '';
    if (added && !facts.some((fact) => fact.q === 'They told you' && fact.a === added)) facts.push({ q: 'They told you', a: added });
    let react = missesOnCard === 1 || miss.corrected || !!added;
    if (!react && !reactedToMiss) {
      if (!missPack.length) missPack = shuffle([true, false, false], dice);
      react = missPack.pop()!;
    }
    reactedToMiss = react;
    if (!react) return '';
    return `${miss.corrected ? `The board corrected their yes: ${miss.name} was a wrong guess.` : `${miss.name} was wrong.`}${added ? ` They added: "${added}"` : ''} One short line of your own first: a groan, or a dig at their answers.`;
  }

  /**
   * A move, as it is put to a voice that is handed its words: the fixed words for its voice, or a note
   * for its writer when the line is the writer's to say (something comes before the move: a miss to
   * take, what an answer ruled out, the hint it has to ask for in its own words). Fixed words for
   * every move would sound dealt, so about one in five is the writer's.
   */
  function handed(move: OwnMove, lead = ''): { line: string } | { note: string } {
    const before = lead ? `${lead} ` : '';
    switch (move.kind) {
      case 'told':
        return { note: move.text };
      case 'hint':
        return { note: `${before}${ASK_FOR_A_HINT}` };
      case 'none':
        return { note: `${before}Ask ONE new yes-or-no question about your own card, from what they have told you about it so far. Then stop and wait.` };
      case 'guess': {
        if (!lead && !move.from) return { line: move.line };
        const first = move.from ? `Say what got you there in a few words of your own, from these two: ${move.from}. ` : '';
        // (After something of its writer's, a flat guess would be the second sentence, and a chain voice
        // cuts a line to one sentence three times in four; a question about its own card is always said
        // whole. So with anything in front of it, the guess is a question. 2026-11-25.)
        const line = move.line.endsWith('?') ? move.line : `Am I ${move.name}?`;
        if (guess && !guess.voicedAt && guess.name === move.name) guess.line = line;
        return { note: `${before}${first}Then your guess, word for word: "${line}" Then stop: they tell you out loud whether you are right.` };
      }
      case 'ask': {
        if (!lead && !move.notName) return { line: move.question };
        // (About itself, in the first person: see askQueued.)
        const first = move.notName ? `Their last answer means you yourself are not ${move.notName}: say that first, about yourself, in the first person and in three or four words of your own. ` : '';
        return { note: `${before}${first}Then ask this, word for word: "${move.question}" Then stop and wait for their answer.` };
      }
    }
  }

  /**
   * On a voice that is handed its words (see GameOptions.chain: it has no moves to call, and the
   * engine's ears are the only judge of what the creator answered): what the cohost does next on its
   * own card. `text` is what the creator has just said, or null when nothing new has been said and the
   * game is only looking. Returns the fixed words for its voice, a note for its writer, or null when
   * the move is the creator's or the line is talk.
   *
   * (Through its writer every question took two rounds, 3 to 4.5 s by the handoff's figures; in the
   * reference Shorts a move comes every 3.3 s. No session had run this game on a chain voice when this
   * was written, 2026-11-25: 0 of 230 logs.)
   */
  function chainMove(text: string | null): { line: string } | { note: string } | null {
    if (!chain || phase !== 'asking' || !card || guesser !== 'cohost') return null;
    hearPendingQuestion();
    // A guess is out, or on its way: the ruling is theirs. Never said, it is said again.
    if (guess) return text === null && !guess.voicedAt ? { line: guess.line ?? `Am I ${guess.name}?` } : null;
    if (awaitingHint) {
      if (!hintVoiced) return text === null ? { note: ASK_FOR_A_HINT } : null;
      if (text !== null && hintGiven) {
        // They are giving it. It takes the hint in one word of its own voice's, handed straight over (see
        // TAKES_HINT), and its next move waits a moment for the picker, which is reading the hint now (see
        // OWED_MOVE_WAIT), and is then said for it in fixed words. More of the hint adds to it. (Told to
        // take it in three or four words, it said "Shield. Okay, that helps." and asked one more question
        // before the guess, 10 s after the hint: who-sonnet-scripted 115.6. Handed "One surprised word" for
        // its writer, it said "Wait, what?", who-sonnet-scripted 60.7, both 2026-11-25. With nothing handed
        // over its writer would still answer the hint, in as many words as it liked: a chain voice answers
        // every sentence of theirs.)
        const first = !owedAt;
        owedAt = Date.now();
        return first ? { line: pick(TAKES_HINT) } : null;
      }
      if (text === null && !hintGiven && last.by !== 'creator') return null; // still theirs to give
      // They have said something to it: a hint, or that there is none. Either way the card goes on.
      const refused = !hintGiven;
      awaitingHint = false;
      hintVoiced = false;
      hintGiven = null;
      const move = ownMove(null, false);
      // (After their hint a guess is said bare: the hint is what got it there, and it has taken that already.)
      return handed(!refused && move.kind === 'guess' ? { ...move, from: '' } : move, refused ? 'No hint from them. Take that in a word or two.' : '');
    }
    // Its question has been handed over and not yet heard: it is on its way. Never said, it is said again.
    if (pendingQ && !pendingSaid) return text === null ? { line: pendingQ } : null;
    if (pendingQ) {
      const answer = heard ?? (text !== null ? answerAnywhere(text) : last.by === 'creator' ? answerAnywhere(last.text) : null);
      if (!answer) {
        // Not an answer. Thrown back at it, it takes that in a line and its question stands. Anything
        // else is talk, asking for time included: the question is still theirs to answer, in their own
        // time. (It was asked again, word for word, in the same note: review of 2026-11-25.)
        return text !== null && tookBack !== text && challenges(text) ? { note: thrownBack(text) } : null;
      }
      if (!heardText && text !== null) heardText = text;
      closeQuestion(answer);
      return handed(ownMove(answer, true));
    }
    // Nothing of its own is out, so the next move is its own to make.
    const miss = missed;
    if (text !== null && !miss) {
      // Talk, or a line thrown back at it, which is taken in a line. Either way the move follows it, at
      // the first quiet: none rides with a line thrown back. (It did, and "Hold on." was one: review of 2026-11-25.)
      owedAt ||= Date.now();
      return tookBack !== text && challenges(text) ? { note: thrownBack(text) } : null;
    }
    // (What comes before the move is worked out first: what they said is a clue, and the picker is asked with it.)
    const lead = miss ? missTold(miss, text) : '';
    return handed(ownMove(null, false), lead);
  }

  /** Hand a move over outside a sentence of the creator's: fixed words straight to the voice, or the note as a cue that asks for the line. */
  function deliver(move: { line: string } | { note: string } | null): boolean {
    if (!move) return false;
    if ('note' in move) set.cue(move.note, true);
    else if (!set.say?.(move.line)) set.cue(`Your next line is this, word for word, with nothing in front of it: ${move.line}`, true);
    return true;
  }

  /**
   * @param quietly the cohost asked for its own card and is handed its first question in the same
   * breath: nothing more is asked of it.
   */
  function deal(quietly = false) {
    advanceWhenQuiet = false;
    if (turn >= turns) return;
    set.aside?.('', 'no-card');
    turn += 1;
    guesser = turn % 2 === 1 ? 'creator' : 'cohost';
    itsLines.seen();
    card = sealed[turn - 1]!;
    asked = 0;
    counted.clear();
    wrong = [];
    guess = null;
    unconfirmed = null;
    afterYes = '';
    last = { by: 'nobody', asked: false, text: '' };
    prodded = 0;
    facts = [];
    pendingQ = '';
    heard = null;
    earlyRuling = null;
    questionAnswerAt = 0;
    ready = null;
    planNumber += 1;
    sinceGuess = 0;
    openerQueue = shuffle(deck.openers ?? [], dice);
    questionsAsked = [];
    namesGuessed = [];
    // What its own card can be: any card of the deck that has not been on a head in this game (those were all shown).
    pool = deck.items.filter((item) => !sealed.slice(0, turn - 1).includes(item));
    ruled = new Set();
    lastRuledOut = [];
    ruledOutAt = 0;
    taken = [];
    tableOff = false;
    pickerFirst = false;
    coldDrawn = false;
    aloudOwed = false;
    aloudName = '';
    aloudAt = 0;
    missed = null;
    missesOnCard = 0;
    reactedToMiss = false;
    tookBack = '';
    owedAt = 0;
    hintChased = false;
    heardText = '';
    sinceAsked.clear();
    openQuestion = '';
    lastWasMove = false;
    answeredMove = false;
    answersGiven = [];
    ruledOut = new Map();
    closeTo = new Set();
    wrongReplies = new Map();
    lastWrongKind = 'plain';
    wrongKindsPlayed = new Set();
    answerNoteOut = false;
    answerNoted.clear();
    hintStep = 0;
    hintAt = 0;
    hintMoves = 0;
    hintsDeclined = false;
    hintsAsked = 0;
    awaitingHint = false;
    hintVoiced = false;
    hintGiven = null;
    hintAnswered = false;
    heldNo = 0;
    nextAskedAt = 0;
    asksThem = false;
    askedThemAt = 0;
    concession = null;
    ownSolve = null;
    phase = 'asking';
    feelings.beat();
    // Nothing is read out. The name of the game is the cohost's first line, and after that a card just
    // goes on: in the reference Shorts not one turn in 860 is about a card going on, and here the
    // reader's "Gremlin's turn." came after a wait of up to 79 s that both of them filled talking about it.
    dealtAt = Date.now();
    // The creator is told on the screen whose turn it is and what to do: in the first game played this
    // way they did not know it was theirs ("Oh, it's my turn. I didn't know that.") or where the card was.
    set.announce?.(guesser === 'creator' ? `Your turn to guess. A card is on YOUR head: ${cohostName} can see it and you can't. Ask yes-or-no questions. Stuck? Ask for a hint.` : `${cohostName}'s turn to guess. The card on its head is ${card.name}. Answer its questions yes or no.`);
    if (guesser === 'creator') {
      learnClose();
      const about =
        `${turn === 1 ? 'The first card is on, and it is on THEIR head.' : 'A new card, on THEIR head this time: it is their turn to guess.'} It says: ${card.name}${card.blurb ? ` (${card.blurb})` : ''}. They cannot see it. Never say that name, any word in it, or anything that describes it. ` +
        (sheets.get(card.id) ? `THE ANSWERS, CHECKED, for your eyes only: ${sheets.get(card.id)}. Answer from these and not from memory. For a question they do not cover, answer only if you are sure; if you are not, say so in a word ("I think so." "Kind of."), because one confident wrong answer ruins their whole card. And if they catch you in a wrong answer, it was wrong: say so in a line and give them the right one. ` : 'Answer only what you are sure of: if you are not sure, say so in a word, because one confident wrong answer ruins their whole card. ') +
        'You have no card this turn. ';
      const sayTitle = `Now say the name of the game and what is at stake in one breath, exactly: "${title}" Then stop. The next sound is their first question, and your answer to it is one word.`;
      if (turn > 1) {
        // (Only in a game of more than one card each. The line is asked for because on a live voice the card reaches it no other way.)
        // (Where the card is, and nothing that hands them the turn: no note in this game tells them to
        // ask, 2026-11-25. See whereItStands.)
        set.cue(`${about}In a few words of your own, say that this one is on their head. Then stop. The next sound is their first question, and your answer to it is one word.`, true);
      } else if (chain && set.say) {
        // A voice that can be handed words is handed the title, and the card goes to its writer in silence, ahead of their first question.
        set.cue(`${about}Their first question comes next, and your answer to it is one word, as the rules say.`);
        if (!set.say(title)) set.cue((titleCue = sayTitle), true);
      } else set.cue((titleCue = `${about}${sayTitle}`), true);
    } else {
      plan('', false);
      if (quietly) {
        // (The call that asked for the card is handed its first question.)
      } else if (chain) {
        // A voice that is handed its words has no move to call: the card is put in front of its writer
        // in silence, and its first move is said for it.
        set.cue(`A card is on YOUR head now: they can see it and you cannot. Your questions about it are the producer's, and most are said for you.${turn > 2 ? ' Nothing you learned about your last card applies to this one.' : ''}`);
        deliver(handed(ownMove(null, false)));
      } else {
        set.cue(
          `A card is on YOUR head now. If they are still on the last card, answer that first in one line. Then call my_next_question and ask what it gives you, starting on the question itself.${turn > 2 ? ' Nothing you learned about your last card applies to this one.' : ''}`,
          true,
        );
      }
    }
    set.publish();
  }

  /**
   * The card is settled: named by the one wearing it, or given up on. Returns what the cohost is to be
   * told: what happened, and the one line asked of it. `instead` takes the place of that line.
   * `askedHow`: the line of theirs that said its own guess was right asked how it got there.
   *
   * No number is in any of it. The board keeps the count; said to the cohost it was said out loud, with
   * an excuse ("I cooked. Twelve questions. The AI dominates.", "Five questions is the new record."),
   * and nobody in the reference Shorts says one.
   */
  function settle(solved: boolean, instead?: string, askedHow = false): string {
    if (phase !== 'asking' || !card) return '';
    const dealt = card;
    const by = guesser;
    tally[by].push({ card: dealt.name, questions: asked, gaveUp: !solved });
    if (solved) score[by] += 1;
    lastResult = { winner: solved ? by : null, cards: { [by]: dealt } };
    const lastCard = turn >= turns;
    phase = lastCard ? 'finished' : 'solved';
    settledAt = Date.now();
    advanceWhenQuiet = !lastCard;
    guess = null;
    heldNo = 0;
    awaitingHint = false;
    missed = null;
    owedAt = 0;
    nextAskedAt = 0;
    betweenCardsAt = 0;
    askedThemAt = 0;
    arguedAt = 0;
    afterYes = '';
    const quick = solved && asked <= 4;
    // After their card got quickly, its line may ask them how they got it (see `second`): the next card
    // waits for their answer, if the line asks (see tick).
    asksThem = solved && by === 'creator' && !lastCard && asked <= 8;
    concession = null;
    let beat: string;
    const ahead = leader(tally);
    if (by === 'cohost' && solved) {
      feelings.feel('glee', 'won', quick ? 0.5 : 0.35, `you worked out you were ${dealt.name}`);
      // (Their boast, when this is the moment it went wrong or came true, is the one line: see onJudged.)
      const back = boastBack(ahead, lastCard);
      if (back && boast) boast.done = true;
      // (Loud first, and how it got there only if they ask: see IF_RIGHT. It was one line about how it got
      // there, from the clues, until 2026-11-25, and its own card came in with no cheer at all.)
      // (Asked how in the line that said so, the how comes in the same breath, and the game it lost waits
      // for the line after: see `ending`. "Yes! How did you get that?" got "LET'S GO! I'm Rocket! You beat
      // me, Joel." with no how in it, who-sonnet-scripted 67.1 and who-gemini-scripted 88.6, 2026-11-25.
      // The hosts answer it: "Bro, cuz you said fast, right?", UfMeraU5DWw 76.6.)
      beat = `You were right: you are ${dealt.name}. ${
        back ||
        (askedHow
          ? 'One or two loud words first: getting your own card is one of the moments a game earns. They asked how you got it: then that, in a few words of your own.'
          : 'One or two loud words first, the moment they say yes: getting your own card is one of the moments a game earns. How you got there only if they ask.')
      } No number.`;
    } else if (by === 'cohost') {
      feelings.feel('anger', 'lost', 0.4, `you could not work out you were ${dealt.name}`);
      beat = `${hintsAsked >= 2 ? 'Two hints and you still do not have it.' : 'This card is over and you did not get it.'} Ask them, fed up with yourself, to just tell you. When they do, one line about the answer of theirs that should have told you. No number.`;
    } else if (solved) {
      feelings.feel('anger', 'lost', quick ? 0.5 : 0.3, `they worked out ${dealt.name}${quick ? ' almost at once' : ''}`);
      // (How it takes it goes by how long the card took them. The split is the study's own, and untried.
      // The middle one was credit for their last question until 2026-11-25, which no host gives, and it
      // came out as a formula about a question that had cracked nothing: "The suit one cracked it" for
      // Star-Lord, "That suit question was huge." for Venom, who-sonnet-scripted 22.7 and
      // who-gemini-scripted 23.8. The hosts ask how, or say no hint was needed: "Yes! How'd you get that?")
      const second =
        asked <= 4
          ? 'you cannot believe how fast that was: ask how they got it, or accuse them, as a joke, of seeing the card.'
          : asked <= 8
            ? `ask how they got it${hintStep ? '' : ', or say they did not even need a hint'}, or one joke about what they turned out to be.`
            : // (Not a word here about how long it took: that word was its excuse on 21 Nov, "You finally figured it out.")
              'relief, fond and not sore: you were on their side by the end.';
      beat = `One loud word first, the instant they finish: yes or yeah. They got it: they are ${dealt.name}. Then one short line: ${second} No number.`;
      afterYes = `They got it: they are ${dealt.name}, and your yes is out. Now one short line: ${second} No number.`;
    } else {
      feelings.feel('glee', 'won', 0.4, `they gave up on ${dealt.name}`);
      const theirs = questionsAsked.slice(-4).join(' / ');
      beat = `They gave up. Their card was ${dealt.name}: say the name, then ${theirs ? `the one question of theirs that pointed straight at it (they asked: ${theirs}).` : 'one line about what they turned out to be.'} No number.`;
    }
    // (A game it lost on the board is said in one line and meant: the creator's decision of 2026-11-25.
    // Until then a loss was for its eyes only, unless they asked. When they have just asked how it got its
    // own last card, that line is the how, and this one is held for the line after it: see `concession`.)
    const holdsConcession = lastCard && ahead === 'creator' && askedHow && !instead;
    if (holdsConcession) concession = { text: CONCEDE, seenAt: 0 };
    const ending = lastCard
      ? ahead === 'creator'
        ? holdsConcession
          ? `That was the last card. ${NOT_WHO_WON}`
          : 'That was the last card, and they won the game: after your reaction, one line that they beat you, and you mean it. Nothing after it, and how many each card took is on the board.'
        : `That was the last card and the video ends on this reaction: nothing more about the game unless they speak to you. For your eyes only, and only if they ask who won: ${ahead === 'cohost' ? 'you did' : 'it is a tie'}, and how many each card took is on the board.`
      : `${by === 'creator' ? 'Your card' : 'Their next card'} comes next by itself. If they talk about the card that just ended, talk with them.`;
    // What it remembers of an earlier game comes with the first reveal, where there is room to bring it
    // up, and as a gist: handed over as a sentence it was read back whole ("Don't repeat that.").
    const memory = memoryOwed && !lastCard ? ` Something from an earlier game, yours to bring up if it fits, as a gist and never in these words: ${memoryOwed}.` : '';
    memoryOwed = '';
    if (afterYes) afterYes = `${afterYes} ${ending}${memory}`;
    set.sound(solved ? 'win' : 'reveal');
    set.publish();
    return `${instead ?? beat} ${ending}${memory}`;
  }

  /**
   * The creator has ruled on the cohost's spoken guess. The sealed card remains authoritative. `ruling`
   * is the line of theirs that did it, when there is one: a yes that ends on a question ("Yes! How did
   * you get that?") asks how it got there.
   */
  function settleGuess(saidYes: boolean, ruling = '') {
    if (!guess || phase !== 'asking') return;
    const { name, right } = guess;
    guess = null;
    heldNo = 0;
    prodded = 0;
    if (right) {
      // They said so, and it is answering them: what its line is about went to it with the guess (see
      // IF_RIGHT). To a chain voice this goes with their sentence; on a live one it is worth nothing once
      // it has answered, and is dropped then, not handed over with whatever it is told next.
      if (saidYes) {
        const askedHow = asksHow(ruling);
        const told = settle(true, undefined, askedHow);
        ownSolve = { at: Date.now(), askedHow, answered: false };
        return void (set.aside ? set.aside(told) : set.cue(told));
      }
      // They said no, and no yes came to take it back. The screen says who was right; nothing is read
      // out over them, and the cohost gets to say what a person would.
      set.announce?.(`${cohostName} was right: ${name}.`);
      set.cue(settle(true, `The board says you were right: you are ${name}. They told you no. One line: you knew it, and they lied to your face.`), true);
      return;
    }
    if (!wrong.some((tried) => sameName(tried, name))) wrong.push(name);
    const question = `Am I ${name}?`;
    if (!facts.some((fact) => sameQuestion(fact.q, question))) facts.push({ q: question, a: 'no' });
    // Its next move is a question, and comes with the miss (see ownMove and chainMove). On a voice that
    // is handed its words, that move follows at the first quiet if no sentence of theirs brings it.
    missed = { name, corrected: saidYes };
    lastRuledOut = [];
    if (chain) owedAt = Date.now();
    plan('', false);
    if (saidYes) {
      set.announce?.(`That guess is not correct: ${cohostName} is not ${name}.`);
      if (!chain) set.cue(`The board corrected their yes: ${name} was a wrong guess. Do not claim the card or answer the guess yourself. Call my_next_question when the conversation is ready to continue.`);
    }
  }

  /** The creator named their own card. */
  function creatorGotIt(toldByCohost: boolean): string {
    const result = settle(true);
    if (toldByCohost) return result;
    // A voice that can be handed words says its yes at once, and its writer gets the line after it.
    if (chain && set.say?.(pick(LOUD_YES), afterYes)) return result;
    unconfirmed = { told: result, said: (line) => SAYS_YES.test(line) };
    // (A chain voice that could not be handed the word is about to answer their sentence: this goes with it.)
    if (chain) set.aside?.(result);
    return result;
  }

  const state = (): WhoAmIState => ({
    format: 'who-am-i',
    title: deck.title,
    noun: deck.noun,
    phase,
    round: Math.ceil(turn / 2),
    rounds,
    // The creator's own card is not sent while they are guessing it: the studio is where they are looking.
    cards: { creator: card && guesser === 'creator' && phase !== 'asking' ? card : null, cohost: card && guesser === 'cohost' ? card : null },
    questions: { creator: guesser === 'creator' ? asked : 0, cohost: guesser === 'cohost' ? asked : 0 },
    score: { ...score },
    lastResult,
    guesser: phase === 'intro' ? null : guesser,
    tally: { creator: [...tally.creator], cohost: [...tally.cohost] },
  });

  const api: Game = {
    rules: [
      `You are playing WHO AM I against the creator, a turn at a time: "Guess your ${deck.noun}".`,
      `- ONE card is on at a time, on one head. The one wearing it cannot see it and has to work out which ${deck.noun} it is by asking yes-or-no questions ("Am I a guy?" "Do I fly?"). The other one can see it, and only answers.`,
      `- You take it in turns to be the one guessing: they go first, then you, ${numberInWords(rounds)} card${rounds === 1 ? '' : 's'} each. The producer tells you whose head each card is on.`,
      // (The count used to be explained here, wrong guesses and hints and all, and it then said one in 16
      // lines of 107: "That makes seven questions now." Nobody in the reference Shorts says a number.)
      '- The board keeps the count for both of you, and fewer questions wins. You never say a number of questions or who is ahead, during a card or after it. Asked how many, you say it is on the board.',
      'THE RHYTHM. Nobody is in a hurry. This is recorded and cut down afterwards, so a silence or a long argument costs nothing, and the talk around the questions is what people watch.',
      'WHEN THE CARD IS ON THEIR HEAD (their turn to guess):',
      // (Not "They ask, you answer", and not "the floor is theirs" or "give them time to think" below: on
      // a chain voice the words came back as lines that sent them to their card, "Ask me.", "Take your
      // time, I'm not going anywhere.", who-sonnet-replay 116.6 and 158.7, 2026-11-25.)
      '- You have no card. You ask nothing about yourself and you guess nothing: you only answer, every time.',
      '- However they word it ("Am I...", "Is mine...", "Are you...", "Do you..."), the question is about the card on THEIR head, and your answer is the truth about that card.',
      // (192 answers in the reference Shorts: 62% the bare word, 18% the fact added, 11% an honest hedge,
      // 8% a laugh or a tease; the words are no, yes and yeah. Ours: 2 bare answers in 24, then 8 in 8.)
      '- Your answer is the word, said at once: yes, yeah or no. Six times in ten that is the whole line.',
      '- The other four: twice in ten add the fact back in three or four words of your own; once in ten, where the checked answers say kind of, the honest hedge and why in a few words; once in ten, when the question is funny against what is on their head (it asks the opposite of what they are, or it means something else for this card), enjoy it first, a laugh or one short line that gives nothing away, then the word.',
      // (What it must not hang on an answer is said as what the answer is, not as a list of things to
      // avoid: a word named in these rules is a word it says, and the things to avoid were its tics.)
      // (Until 2026-11-25 this went on "and they ask when they are ready", and came back as "I'm here. Ask
      // me when you're ready.", one of 4 and 5 lines in the two replayed games that sent him back to his
      // card; the references have none. Talk in the middle of a card is the talk people watch.)
      '- Your answer does not judge the question, and it does not say how near they are getting: both stay with you. (How near a guess at a NAME is, you may say, and only when it is true.)',
      '- When they talk about something else in the middle of their card, talk about it with them: the card waits by itself, and going back to it is theirs to do, never yours.',
      '- An either-or question gets the one word that is true. A one-word question gets its yes or no. The only question you refuse is one that asks for the name or a letter of it: laugh, and give them one small true thing in its place.',
      // (An open one was answered with a run of facts, "Strength, speed, sharp senses. Plus a suit that
      // does a lot of the work", or not at all, "That's just a general question.": who-sonnet-replay 205.7,
      // who-gemini-replay 204.6, 2026-11-25. In the reference Shorts an open question gets the true word,
      // and one that would give the card away a laugh and a nudge.)
      '- An open question about their card (what kind, which team, what colour) gets one true thing in a word or two, never a run of them; if the true answer all but gives the name away, laugh and give them one smaller true thing in its place.',
      '- When they ask for a hint, give one at once and for free. When the producer says they are stuck, hand them one without being asked, bigger each time. You never tell them to guess, to hurry or to give up.',
      '- Never say the name on their card or any word in it, in an answer or in a hint.',
      // (It was "explain a genuinely disputed fact once", and a challenge got a lecture and then a sulk:
      // "Everything I told you is true, you're just not asking the right thing yet." then "Fine, I'll shut
      // up.", who-sonnet-replay 214.4 and 224.4, 2026-11-25. The hosts say an answer stands in one line.)
      '- If they challenge an answer, check the card facts. If you were wrong, own it in one line and give them the right answer. If your answer was right, say it stands, in one short line, and leave it there.',
      // A voice that is handed its words has no moves to call (see `tools`): the engine's ears hear a
      // name or a give-up, and the rules for calling are left out. (A writer that is handed tools it
      // will not use is slower to its first word, and every question through one took two rounds.)
      ...(chain ? [] : ['- You are also the producer\'s ears. When they guess a name ("Am I Hulk?"), call creator_guessed with it, right or wrong; the producer tells you which. When they give up ("I give up", "just tell me"), call creator_gave_up.']),
      'WHEN THE CARD IS ON YOUR HEAD (your turn to guess):',
      ...(chain
        ? [
            '- YOU DO NOT MAKE UP YOUR OWN QUESTIONS, and you do not pick the name to guess. Both are the producer\'s. Most are said for you, in your voice, and you will find them among your own lines. When the producer hands you one to say, say it and stop: one question at a time, and wait for the answer.',
            '- When the line is yours and nothing has been handed to you, it is talk: answer what they said, and ask nothing about your card.',
            '- After a guess you STOP. THEY tell you if you are right, out loud, and that moment belongs to them. Never answer your own guess.',
          ]
        : [
            '- YOU DO NOT MAKE UP YOUR OWN QUESTIONS. Every question starts with my_next_question: call it before you speak, telling it what they answered to your last one. It hands you the question to ask (or a name to guess). Say it your way, and stop: one question at a time, and wait for the answer.',
            '- Go straight to the next question on a routine clue. If a clue kills your favorite guess or their joke gets you, let that actual moment come through.',
            '- A guess is said the way it is handed to you: as a question most times ("Am I Thor?"), now and then flat. Either way you sound sure, and then you STOP. THEY tell you if you are right, out loud, and that moment belongs to them. Never answer your own guess. If a name comes to you by yourself, say it as a question and call guess_my_card with it.',
            '- A prepared or queued guess has no ruling yet. It only becomes a guess after you actually say that name out loud, and only a clear yes-or-no answer that comes after it can rule on it.',
          ]),
      '- Never repeat a question or a name already tried, and do not fill a silence by saying one again.',
      // (It was "take their ruling and keep playing", and with "defend it when they laugh" in the layer
      // every game used to share, it argued a fact for a minute. In the reference Shorts the one who
      // guessed wrong blames the answers or himself, and no argument passes four turns. And a groan was
      // the first thing offered until 2026-11-25, and came out stock: "Ah, crud.", who-gemini-scripted 61.7.)
      // (Then every miss got a line asked for as what it was sure it was, or blame on their answers, and on
      // a chain voice two came back in those words 9 s apart: "I was so sure, that mask threw me.",
      // who-sonnet-scripted 37.2 and 46.5, 2026-11-25. In the reference Shorts most wrong names get no line
      // at all. A groan is one of two things offered now, and now and then, not every time.)
      '- After a missed guess your next move usually comes straight away; now and then one short line of your own first, a groan or a dig at their answers. You never defend a guess with a fact.',
      `- When ${chain ? 'the producer' : 'my_next_question'} tells you to ask them for a hint, ask, sick of this card. What they tell you is a clue like any answer.`,
      'ALWAYS:',
      '- Between cards you can talk as friends. If you settle a disagreement, leave it there.',
      '- Never reply with a bare "Okay" or "Yeah" to something that was not a question.',
      // (Who Am I's own layer: its questions start on the question, and being sure is for the guess. See player.ts.)
      playerLayer('who-am-i'),
      'ONLY TRUE THINGS: never invent what they said, what the board says or what a card is. If you are not sure what happened, react to the mood instead of stating a fact.',
      'A separate PRODUCER runs the game. Messages starting "PRODUCER:" are from the producer, not the creator. They are the true state of the game. Never read them aloud or mention them; just act on them. If what you heard and what the producer says differ, the producer is right.',
    ].join('\n'),

    // None for a voice that is handed its words: its moves are made by the engine (see chainMove), and
    // the creator's guess and give-up are heard by the engine's own ears. A voice that hears the room
    // keeps them: it hears a name better than the written account does.
    tools: (chain ? [] : [
      {
        name: 'my_next_question',
        description: 'ONLY when the card is on YOUR head. Get what you say next: the question to ask about your OWN card, or a name to guess. Call it before you speak, and tell it what they answered to the question you asked last.',
        parameters: {
          type: 'object',
          properties: { their_answer: { type: 'string', enum: ['yes', 'no', 'kind of', 'none'], description: 'Their answer to your last question. "none" if you have not asked one yet on this card, or they did not answer it.' } },
          required: ['their_answer'],
        },
      },
      {
        name: 'guess_my_card',
        description: 'ONLY when the card is on YOUR head. Record a guess you have JUST SAID out loud at the name on it ("Am I Thor?"). Say the guess first, then call this, then stop talking.',
        parameters: { type: 'object', properties: { name: { type: 'string', description: 'The name you guessed' } }, required: ['name'] },
      },
      {
        name: 'creator_guessed',
        description: 'ONLY when the card is on THEIR head. Report a name you HEARD the creator guess for it ("Am I Hulk?"), whether it is right or wrong. Not for their ordinary yes-or-no questions.',
        parameters: { type: 'object', properties: { name: { type: 'string', description: 'The name the creator said' } }, required: ['name'] },
      },
      {
        name: 'creator_gave_up',
        description: 'ONLY when the card is on THEIR head. Report that the creator has given up on it, in so many words ("I give up", "just tell me who I am"). Not for a groan or a complaint.',
        parameters: { type: 'object', properties: {} },
      },
    ]),

    // The reader says nothing in this game: the cohost names it, and the screen says whose card is on.
    lines: [],

    start() {
      // No opening line. The one it was asked for came back as written in three sessions of three ("I'll
      // need fewer questions than you."), and the creator's first question came 20 to 40 s in. The first
      // card goes on at the first breath (see tick), and the name of the game is the first thing said.
      settledAt = Date.now();
      advanceWhenQuiet = true;
      set.publish();
    },

    onCohostSaid(line) {
      // With the card on the creator's head the cohost has none, and it asked about one anyway ("Nope.
      // Not on that one. Do I fly?"), which left the creator thinking both of them had cards. What is
      // said is said; it is told at once, so that it is not said twice.
      if ((phase !== 'asking' || guesser === 'creator') && /\b(am i|do i|did i|can i|was i|have i|is my|does my)\b[^.!?]*\?/i.test(line) && Date.now() - toldNoCardAt > 20_000) {
        toldNoCardAt = Date.now();
        // (Nothing about who asks or whose floor it is: see whereItStands, 2026-11-25.)
        const note = phase === 'asking' ? 'You have no card: the card is on their head, and you only answer.' : 'The last question was out of turn. No card is in play. Leave it there.';
        if (set.aside) set.aside(note, 'no-card');
        else set.cue(note);
      }
    },

    onCreatorSaid(text, startedAt) {
      // ("a bot" and "a robot" were insults here until 2026-11-25: the creator's decision is that being
      // teased about being an AI is teased back or laughed off, so it builds no anger.)
      if (/\b(shut up|you suck|you'?re (?:so )?(?:trash|garbage|bad|dumb|stupid|cooked|an idiot)|idiot|dumbass|loser|clown|cheater|cheating|liar|lying)\b/i.test(text) && !stung.has(startedAt)) {
        stung.add(startedAt);
        feelings.feel('anger', 'insult', 0.2);
      }
      // (They spoke after its line on its own card: the line that they beat it is not for now. See CONCEDE_AFTER.)
      if (concession?.seenAt) concession = null;
      // A question after their yes to its own card, before its line is out: the yes was taken from the
      // first sentence of their line, and this is the rest of it (see asksHow). The how goes in front of
      // its line too, and on its last card who won waits for the line after.
      if (ownSolve && !ownSolve.askedHow && !ownSolve.answered && phase !== 'asking' && Date.now() - ownSolve.at < OWN_SOLVE_HOW_WITHIN && asksHow(text)) {
        ownSolve.askedHow = true;
        const holds = phase === 'finished' && leader(tally) === 'creator';
        if (holds) concession = { text: CONCEDE, seenAt: 0 };
        const note = `They asked how you got it: after the loud word, that, in a few words of your own.${holds ? ` ${NOT_WHO_WON}` : ''}`;
        if (set.aside) set.aside(note);
        else set.cue(note);
      }
      if (phase === 'solved') {
        betweenCardsAt = Date.now();
        // Asking for the next card is enough to get it, at the first half second of quiet (see tick).
        const arguing = argues(text);
        const handsOver = guesser === 'creator' && (PASSES_TURN.test(text) || HANDS_OVER.test(text));
        if (advanceWhenQuiet && (WANTS_CARDS.test(text) || handsOver || (!arguing && PUSHES_ON.test(text)))) nextAskedAt = Date.now();
        // Only an argument about the card holds the next one back. Any line at all used to start the
        // silence again, and nine seconds of it was asked for.
        else if (arguing) arguedAt = Date.now();
      }
      // A line the creator began before this card was dealt is about the last one.
      if (phase !== 'asking' || !card || startedAt < dealtAt - 500) return;
      if (guesser === 'cohost') {
        hearPendingQuestion();
        // (One line, heard again as it grows, is kept once: see sinceAsked.)
        if (pendingQ && pendingSaid) {
          sinceAsked.set(startedAt, text);
          sinceAskedAt = Date.now();
        }
      }
      last = { by: 'creator', asked: asksSomething(text), text };
      prodded = 0;
      if (guesser === 'creator') {
        // A question and a guess at a name each count once, however many times the sentence is heard.
        // Repeating a question or a name later does not pad the count either. A hint is free: in the
        // reference Shorts none of 26 is charged for, and here one was ("And that cost you a question.").
        // A name is a guess only in a sentence that is one (see guessedIn): until 2026-11-25 any name in
        // the line was, and "He has powers, why would you guess Deadpool?" got a flat "No." on a chain
        // voice, went on their count and towards the hints they had not asked for (who-sonnet-replay
        // 180.2). Their own card, guessed anywhere in the line, settles it.
        const cardId = card.id;
        const guessed = guessedIn(text, deck.items);
        const named = guessed.find((item) => item.id === cardId) ?? guessed.at(-1);
        const hint = !named && wantsHint(text);
        // (A line thrown back at it is not a question about their card, though it may end on a question
        // mark: it is not counted, and no answer to it is dealt. A flat "No." was.)
        const question = challenges(text) ? '' : questionSaid(text);
        const isMove = !!named || hint || !!question;
        const first = isMove && !counted.has(startedAt);
        if (first) {
          counted.add(startedAt);
          countMove(named ? newGuess(named.name) : hint ? false : newQuestion(question));
        }
        lastWasMove = isMove;
        // (A hint is help, and theirs to turn down: "no hints" stops the ones handed over unasked.)
        if (WANTS_NO_HINTS.test(text)) hintsDeclined = true;
        else if (hint) hintsDeclined = false;
        if (named?.id === cardId) creatorGotIt(false);
        else if (givesUp(text)) {
          const dealt = card;
          const told = settle(false);
          unconfirmed = { told, said: (line) => namesCard(line, dealt) };
          // (A chain voice is about to answer their sentence: what the card was goes with it.)
          if (chain) set.aside?.(told);
        } else if (named) noteFor(startedAt, () => wrongName(named));
        else if (hint) {
          if (first) {
            // Asked for, the next step up the ladder is theirs at once.
            hintStep = Math.min(HANDED_HINTS.length, hintStep + 1);
            hintAt = Date.now();
            hintMoves = asked;
            // (One request in seven in the reference Shorts got a joke that was no help first, and then the real one.)
            const note = `${ASKED_HINTS[hintStep - 1]!}${hintStep === 1 && dice() < 0.25 ? JOKE_HINT_FIRST : ''}${hintFacts(hintStep)}`;
            // On a live voice this only reaches it if their words have to be passed on as text: it heard them, and the rules say the same.
            if (set.aside) set.aside(note);
            else set.cue(note);
          }
        } else if (question) {
          openQuestion = question;
          // One dealt answer at a time: a second question before it has answered the first changes nothing.
          if (!answerNoteOut && noteFor(startedAt, answerNote)) answerNoteOut = true;
        }
        return;
      }
      // The cohost is guessing.
      // It asked for a hint: what they say to that is the hint, however many sentences it takes them. A
      // bare no is them refusing one. (Unless it asked a question of its own instead of asking for a
      // hint: then this is the answer to that.)
      if (awaitingHint && !guess && startedAt >= hintAskedAt && !(pendingQ && pendingSaid)) {
        hintAnswered = true;
        const words = text.trim().split(/\s+/).length;
        if (words >= 2 && !(words <= 5 && (readAnswer(text) === 'no' || /^\W*(?:no (?:idea|clue)|not sure)\b/i.test(text)))) {
          if (!hintGiven) {
            hintGiven = { q: 'A hint they gave you', a: '', startedAt, before: '' };
            facts.push(hintGiven);
            // (With a hint in between, a guess after it is not two names running: the move after a hint
            // may be the guess it points at, as it is for the hosts. 2026-11-25.)
            if (sinceGuess === 0) sinceGuess = 1;
          } else if (hintGiven.startedAt !== startedAt) {
            // (A new sentence adds to the hint; the same one heard again as it grows replaces itself.)
            hintGiven.before = hintGiven.a;
            hintGiven.startedAt = startedAt;
          }
          hintGiven.a = `${hintGiven.before} ${text.trim()}`.trim().slice(0, 240);
          // (No table holds a hint: the picker reads it, and its move goes first.)
          pickerFirst = true;
          plan('', false);
        }
        return;
      }
      // Only a clear human ruling that began after the actual name reached the room can settle a guess.
      // An answer to an earlier question must never rule a merely queued guess. Keep a very short
      // unclaimed answer so a fast "yes" spoken over the tail of the real guess is not lost merely
      // because tick() receives the completed cohost line a fraction later.
      const ruling = readAnswer(text) ?? (/^\s*(?:you got it|that(?:'s| is) right)\b/i.test(text) ? 'yes' : /^\s*(?:wrong|incorrect)\b/i.test(text) ? 'no' : null);
      // Their answer to its question. (A voice that hears the room reports what it heard with its next
      // call, and hears better than this account of their words does: only an answer on their first
      // word is taken from here. For a voice that is handed its words this account is all there is.)
      const toItsQuestion = pendingQ && pendingSaid ? (ruling ?? (chain ? answerAnywhere(text) : null)) : null;
      const answersPendingQuestion = !!toItsQuestion;
      if (toItsQuestion) {
        heard = toItsQuestion;
        heardText = text;
        questionAnswerAt = startedAt;
      }
      // A right guess that has been said out loud. Anything they say to it but a plain no is a yes, and a
      // plain no is held a moment in case it is a joke: the yes that takes it back settles it with no
      // correction, and if none comes the board says who was right (see tick).
      if (guess?.right && guess.voicedAt && startedAt >= guess.voicedAt - QUICK_RULING_GRACE && !answersPendingQuestion && startedAt !== questionAnswerAt) {
        const amazed = PRAISE.test(text) || TAKES_IT_BACK.test(text);
        if (ruling === 'yes' || amazed) settleGuess(true, text);
        else if (!heldNo && ruling === 'no') heldNo = Date.now();
        else if (!heldNo && startedAt - guess.voicedAt <= PRAISE_WITHIN) settleGuess(true, text);
        return;
      }
      if (guess && ruling && ruling !== 'kind of' && !answersPendingQuestion && startedAt !== questionAnswerAt) {
        if (guess.voicedAt && startedAt >= guess.voicedAt - QUICK_RULING_GRACE) settleGuess(ruling === 'yes');
        else if (!guess.voicedAt) earlyRuling = { name: guess.name, answer: ruling, startedAt };
        else if (!guess.reminded) {
          guess.reminded = true;
          set.announce?.(`Please repeat yes or no for ${cohostName}'s guess.`);
          set.cue('That answer began too early to attach safely to the spoken guess. Ask the creator to repeat yes or no; stay silent and do not reveal or infer the result.');
        }
      }
      if (phase !== 'asking') return;
    },

    onCohostMove(move, args) {
      const name = typeof args.name === 'string' ? args.name.trim().slice(0, 60) : '';
      if (!['my_next_question', 'guess_my_card', 'creator_guessed', 'creator_gave_up'].includes(move)) return { ok: false, reason: 'No such move.' };
      if ((move === 'guess_my_card' || move === 'creator_guessed') && !name) return { ok: false, reason: 'A guess needs a name.' };
      const settledCreator = lastResult?.cards.creator;
      if (settledCreator && (phase !== 'asking' || guesser === 'cohost') && (move === 'creator_guessed' || move === 'creator_gave_up')) {
        const matches = move === 'creator_guessed' ? lastResult?.winner === 'creator' && reportedCard(name, settledCreator) : lastResult?.winner === null;
        if (!matches) return { ok: false, reason: 'That report does not match the recorded outcome of their card. The score stands.' };
        if (unconfirmed) {
          const result = unconfirmed.told;
          unconfirmed = null;
          return { ok: true, result: `The producer heard it too. ${result}` };
        }
        const nextTurn = phase === 'asking' ? ' It is YOUR turn to guess.' : '';
        return { ok: true, result: `Their result is already recorded. Leave it there.${nextTurn}`, quiet: true };
      }
      // Its own card is next and it has asked for its first question: the card goes on now, and the same
      // call hands the question over. (It tried to start its own turn six times in four sessions and
      // was refused each time, and then said ten lines about waiting: "Just waiting on the new card.")
      // Not while the yes to their card is still owed, not inside the two seconds that yes takes to
      // say, and not into their voice. (The microphone, not the floor: the voice service counts the
      // creator as talking until its own reply starts, so at the moment of a call the floor is never quiet.)
      let dealtNow = false;
      if (phase === 'solved' && guesser === 'creator' && move === 'my_next_question' && advanceWhenQuiet) {
        const now = Date.now();
        const answerOwed = asksThem && askedThemAt > betweenCardsAt && now - askedThemAt < ANSWER_TO_IT_WITHIN;
        const held = now < pausedUntil && set.quietFor() < PAUSE_ENDS_AT_QUIET;
        if (unconfirmed || answerOwed || held || now - settledAt < OWN_CARD_AFTER || (set.micQuietFor?.() ?? NEXT_CARD_ON_REQUEST) < NEXT_CARD_ON_REQUEST) {
          return {
            ok: true,
            result: unconfirmed
              ? 'Not yet. Answer what they just said about their card first.'
              : answerOwed
                ? 'Not yet. You asked them something: hear what they say to it first.'
                : held
                  ? 'Not yet. They are telling you something of their own: stay with that.'
                  : 'Not yet. One line with them about the card they just finished; your first question is ready the next time you call this.',
            quiet: true,
          };
        }
        deal(true);
        dealtNow = true;
      }
      if (phase !== 'asking' || !card) {
        return { ok: false, reason: phase === 'finished' ? 'The game is over. There is no next move.' : phase === 'solved' && guesser === 'cohost' ? 'The next card is theirs, not yours: you have nothing to ask or to guess.' : 'No card is on your head, so there is nothing to ask or to guess.' };
      }
      const dealt = card;
      if (guesser === 'creator') {
        if (move === 'my_next_question' || move === 'guess_my_card') {
          return { ok: true, result: `It is THEIR turn to guess, not yours: you have no card. Answer what they asked, truthfully, for the card on their head (${dealt.name}${dealt.blurb ? `: ${dealt.blurb}` : ''}): one word, as the rules say, without saying the name.` };
        }
        if (move === 'creator_gave_up') return { ok: true, result: settle(false) };
        // The cohost can hear a name before the creator's transcript reaches us. Both paths use
        // the same guess ledger, so a report-first solve still costs its one question.
        const reported = deck.items.find((item) => reportedCard(name, item));
        if (reported) countMove(newGuess(reported.name));
        // (What it is told opens on the loud word: this result is the one thing in front of it as it answers them.)
        if (reported?.id === dealt.id) return { ok: true, result: creatorGotIt(true) };
        return { ok: true, result: reported ? wrongName(reported) : 'The answer is no. Say the one word and nothing else.' };
      }
      // The card is on the cohost's head.
      if (move === 'creator_guessed' || move === 'creator_gave_up') return { ok: true, result: 'It is YOUR turn to guess: they have no card this turn, so they have nothing to guess or give up on. Carry on with your own questions.' };
      if (move === 'guess_my_card' || guess) {
        // The picker can be retried before or just after the named guess reaches the room.
        const named = itemNamed(move === 'my_next_question' && guess ? guess.name : name);
        if (!named) return { ok: true, result: `${name} is not one of the cards in this game, so it cannot be yours. Do not guess it. Call my_next_question instead.` };
        if (guess) {
          if (!sameName(guess.name, named.name)) return { ok: true, result: `Your earlier guess, ${guess.name}, is still pending. Do not replace it or reveal any ruling yourself. ${guess.voicedAt ? 'Wait for their answer.' : `Say "Am I ${guess.name}?" first, then wait for their answer.`}` };
          const { line: latest, fresh } = itsLines.look();
          if (heldNo) return { ok: true, result: 'Hold on: they have not finished answering your guess. Not a word yet.', quiet: true };
          if (guess.voicedAt || (fresh && GUESSES_SELF.test(latest) && namesCard(latest, named))) {
            return { ok: true, result: 'That guess is already in and has been said. Wait silently for their answer.', quiet: true };
          }
          // (In the words it was handed, when it was handed them: one guess in four is flat.)
          const words = guess.line ?? `Am I ${guess.name}?`;
          return {
            ok: true,
            result: `That guess is already queued but has not been heard yet. Say "${words}" now, then stop and wait. There is no ruling until you have actually said it.`,
            mustSay: tokens(guess.name).filter((word) => word.length > 2),
            sayIt: `${words.endsWith('?') ? 'Ask' : 'Say'} the queued guess out loud now: "${words}" Then stop and wait for their answer.`,
          };
        }
        if (wrong.some((tried) => sameName(tried, named.name))) return { ok: true, result: `You already tried ${named.name}, and they ruled it out. Do not say or answer that guess again. Call my_next_question for a different move.` };
        closeQuestion(null);
        sinceGuess = 0;
        aloudName = '';
        guess = { name: named.name, right: named.id === dealt.id, at: Date.now(), voicedAt: 0, reminded: false };
        return {
          ok: true,
          result: `Your guess is in. If you have not said it out loud yet, say it now, as a question: "Am I ${named.name}?" Then stop: not another word after it. They will tell you out loud whether you are right. Do not answer it yourself.${ifRight()}`,
          mustSay: tokens(named.name).filter((word) => word.length > 2),
          sayIt: `Your guess is in, but you did not say it, so they do not know. Ask it out loud now, as a question: "Am I ${named.name}?" Then stop and wait for their answer.`,
        };
      }
      // my_next_question
      const askForHint = {
        ok: true,
        result: 'No question this time. You are sick of this card: ask them for a hint, in five words or fewer of your own. Then stop and wait.',
        mustSay: ['hint', 'clue', 'help'],
        sayIt: 'Ask them for a hint now, in a few words. Then stop.',
      };
      /** They have just given it the hint it asked for, and this move comes after it. */
      let tookHint = false;
      if (awaitingHint) {
        // The same call can come twice, before the request has been said or before they have answered it.
        const { line: latest, fresh } = itsLines.look();
        if (!hintVoiced && fresh && ASKS_FOR_HINT.test(latest)) {
          hintVoiced = true;
          hintVoicedAt = Date.now();
          if (!hintGiven) {
            last = { by: 'cohost', asked: true, text: latest };
            hintAnswered = false;
          }
        }
        if (!hintVoiced) return askForHint;
        // (Whoever spoke last: a line of its own taking their hint, or their no, is no reason to wait. See hintAnswered.)
        if (last.by !== 'creator' && !hintAnswered) return { ok: true, result: 'You have asked them for a hint. Wait silently for it.', quiet: true };
        // They have said something to it: a hint, or that there is none. Either way the card goes on.
        tookHint = !!hintGiven;
        awaitingHint = false;
        hintVoiced = false;
        hintGiven = null;
      } else if (last.by === 'creator' && !heard && tookBack !== last.text && challenges(last.text)) {
        // (Not a line that answered its question: "No way." to "Am I a villain?" is the answer. And
        // told once for a line of theirs: the call it is asked to make next gets its move. While its own
        // question is out and unanswered there is no next move: the question is theirs, review of 2026-11-25.)
        const told = unanswered() ? thrownBack(last.text) : `${thrownBack(last.text)} Then call my_next_question again for your next move.`;
        return { ok: true, result: told, sayIt: told };
      }
      const hadQuestion = !!pendingQ;
      const reportedAnswer = typeof args.their_answer === 'string' ? readAnswer(args.their_answer) : null;
      hearPendingQuestion();
      // (Handed again, what the answer ruled out goes with it only while that answer is fresh: see RULED_OUT_FRESH.)
      if (pendingQ && !pendingSaid) return askQueued(pendingQ, aloudName && Date.now() - aloudAt < RULED_OUT_FRESH ? aloudName : '');
      // (An answer they gave past its first word, when its report has none.)
      const theirs = pendingSaid ? theirWords() : '';
      const inTheirWords = theirs ? answerAnywhere(theirs) : null;
      const answer = heard ?? reportedAnswer ?? inTheirWords;
      // Its question is out and nothing answers it: it waits, whoever spoke last. They are thinking, and
      // the question is theirs to answer in their own time. And an identical tool call can arrive twice,
      // including after the line was spoken: the answer that chose this question, reported with nothing
      // of theirs since, is that call again. A changed voice report still works when local transcription
      // is delayed. (Who spoke last decided it until 2026-11-25: thinking out loud closed the question
      // unanswered and handed a new one, and a line of its own after their answer left it waiting.)
      if (pendingSaid && !heard && !inTheirWords && (!reportedAnswer || (reportedAnswer === answerThatPickedIt && !theirs))) {
        return { ok: true, result: 'They have heard the question. Wait silently for their answer.', quiet: true };
      }
      closeQuestion(answer);
      const next = ownMove(answer, hadQuestion);
      // (Dealt by this very call: the one thing it has not been told is that its card is on.)
      const cardOn = dealtNow ? `Your card is on your head now: they can see it and you cannot.${turn > 2 ? ' Nothing you learned about your last card applies to this one.' : ''} ` : '';
      if (next.kind === 'told') return { ok: true, result: next.text };
      if (next.kind === 'hint') return askForHint;
      if (next.kind === 'none') return { ok: true, result: `${cardOn}Nothing is prepared this time. Ask ONE new yes-or-no question about your own card, from what they have told you about it so far. Then stop and wait.` };
      if (next.kind === 'guess') {
        // (The form is dealt: a question most times, one in four flat. Now and then two of the things it was told come first.)
        const flat = !next.line.endsWith('?');
        // (Straight after their hint, the guess carries the reaction to it, as the hosts' does: "People
        // from Turkey." -> "Am I Amouranth?". It took the hint in a polite line of its own and asked one
        // more question first, 2026-11-25: see chainMove.)
        const first = tookHint
          ? 'They have just given you a hint: one surprised word about it first, then your guess'
          : next.from
            ? `This once, say first what got you there, in a few words of your own, from these two: ${next.from}. Then your guess`
            : 'Say your guess';
        return {
          ok: true,
          result: `${cardOn}No question this time: it is time to guess. ${first}${flat ? ' flat, as a statement and not a question' : ' as a question'}, sounding sure of it: "${next.line}" Then stop: not another word after it. They will tell you out loud whether you are right.${ifRight()}`,
          mustSay: tokens(next.name).filter((word) => word.length > 2),
          sayIt: `Say your guess now, ${flat ? 'flat' : 'as a question'}, sounding sure: "${next.line}" Then stop and wait for their answer.`,
        };
      }
      const handedOver = askQueued(next.question, next.notName);
      return cardOn ? { ...handedOver, result: `${cardOn}${handedOver.result}` } : handedOver;
    },

    onAction(action: GameAction) {
      switch (action.kind) {
        case 'got-it':
          // By hand, for a right guess the producer missed: it is whoever is guessing who got it.
          if (phase === 'asking' && action.by === guesser) set.cue(settle(true), true);
          break;
        case 'give-up':
          if (phase === 'asking') set.cue(settle(false), true);
          break;
        case 'next':
          // With a card on, this gives up on it.
          if (phase === 'asking') set.cue(settle(false), true);
          else if (phase === 'intro' || phase === 'solved') deal();
          break;
      }
    },

    tick() {
      const now = Date.now();
      const quiet = set.quietFor();
      const pace = set.pace();
      // (A line in the same words as the last is still a new line: see watchLines.)
      const { line, fresh } = itsLines.look();
      if (fresh) itsLines.seen();
      const held = now < pausedUntil && quiet < PAUSE_ENDS_AT_QUIET;

      // Its line on its own card, ruled right, is out. When they had asked how it got there on its last
      // card, the line that they beat it follows at the first quiet, unless they speak first (see CONCEDE_AFTER).
      if (fresh && ownSolve && !ownSolve.answered) {
        ownSolve.answered = true;
        if (concession) concession.seenAt = now;
      }
      if (concession?.seenAt && phase === 'finished' && quiet >= CONCEDE_AFTER * pace && !set.earsBusy?.() && (set.creatorVoicedSinceItsLine?.() ?? 0) < UNANSWERED_VOICE_MS) {
        set.cue(concession.text, true);
        concession = null;
      }

      // The creator got it. The cohost heard the guess and usually says yes by itself; if its next line
      // does not, or it says nothing at all, it is told.
      if (unconfirmed && (fresh || (now - settledAt >= 2500 * pace && quiet >= 1500))) {
        const { told: result, said } = unconfirmed;
        unconfirmed = null;
        // It said so itself: nothing more is asked of it. Keep the final tally in context without
        // forcing a second response merely so the cohost gets the last word.
        const did = fresh && said(line);
        if (!did) set.cue(`The producer heard them. ${result}`, true);
        else if (phase === 'finished') set.cue(result);
      }
      if (advanceWhenQuiet) {
        const since = now - settledAt;
        if (phase === 'intro') {
          // Nothing is said before the first card: it goes on at the first breath, once its checked answers are in.
          if (sheetsDue.has(sealed[0]!.id) && since < FIRST_CARD_SHEET_WAIT) return;
          if (quiet >= FIRST_CARD_QUIET * pace || since >= FIRST_CARD_AT_LATEST * pace) deal();
          return;
        }
        // It has asked them how they got their card: the next card waits for their answer.
        if (fresh && asksThem && !askedThemAt && line.includes('?')) askedThemAt = now;
        if (fresh && WANTS_CARDS.test(line) && since >= 2000) return void deal();
        // Not before the yes to their card has been said, or asked for.
        if (unconfirmed) return;
        // Asked for, it comes at the first half second of quiet.
        if (nextAskedAt && quiet >= NEXT_CARD_ON_REQUEST) return void deal();
        // They are telling it something of their own: the card waits (see Game.pause).
        if (held) return;
        if (asksThem && askedThemAt > betweenCardsAt && now - askedThemAt < ANSWER_TO_IT_WITHIN * pace) return;
        // They have said something it has not answered yet (by the microphone, which knows a second
        // sooner than the ears): the card leaves room for its answer to begin.
        const unanswered = (set.creatorVoicedSinceItsLine?.() ?? 0) >= UNANSWERED_VOICE_MS;
        const arguing = arguedAt > 0; // since this card was settled: it is zeroed there
        const gap = Math.max((arguing ? NEXT_CARD_GAP_ARGUING : NEXT_CARD_GAP) * pace, unanswered ? answerRoom : 0);
        const breath = unanswered ? answerRoom : NEXT_CARD_BREATH;
        if ((since >= NEXT_CARD_AFTER * pace && quiet >= gap) || (since >= (arguing ? NEXT_CARD_AT_LATEST_ARGUING : NEXT_CARD_AT_LATEST) * pace && quiet >= breath)) deal();
        return;
      }
      if (phase !== 'asking' || !card || now < dealtAt) return;

      if (guesser === 'creator') {
        if (fresh) {
          // Its line after their question is its answer to it: kept, so that a wrong name can be held against it.
          if (openQuestion) {
            const theirs = openQuestion;
            const answer = answerIn(line);
            openQuestion = '';
            if (answer && !answersGiven.some((given) => sameQuestion(given.q, theirs))) {
              answersGiven.push({ q: theirs, a: answer });
              learnRuledOut(theirs, answer);
            }
          }
          if (last.by === 'creator') answeredMove = lastWasMove;
          last = { by: 'cohost', asked: false, text: line };
          prodded = 0;
          answerNoteOut = false;
        }
        // The first cue of a session can be lost, and this one carries the card: asked once more if nothing at all has come of it.
        if (turn === 1 && titleCue && !titleAskedAgain && last.by === 'nobody' && set.recentLines().length === 0 && now - dealtAt >= 6000 && quiet > 0) {
          titleAskedAgain = true;
          set.cue(titleCue, true);
        }
        // (Held: they have brought their own life in, and what is said about that is not the game's to cue.)
        if (quiet < 1000 || held) return;
        if (last.by === 'creator') {
          // They asked, and the cohost has not answered: the one wait that is short.
          if (prodded === 0 && quiet >= COHOST_OWES_AFTER * pace) {
            prodded = 1;
            const said = last.text.slice(0, 140);
            // (A slip named in so many words, "you already asked that", "I said no", has had the
            // session's own cue to own it, at once: one voice for it, not two. See cohost/dig.ts.)
            // (A challenge where it was right gets its answer held in one line, not the reason argued: see
            // the rules. Talk gets talk, and nothing that sends them back to the card: "Fair. You're up,
            // ask me something." was this prod's answer to their complaint, who-sonnet-replay 130.2. Both
            // 2026-11-25, as is the hint in the shape the hints now have.)
            const owed = caughtAt(last.text)
              ? ''
              : challenges(last.text)
              ? `They challenged or corrected you: "${said}" Check the actual card and your checked answers. If they are right, own it in one line and give them the right answer; if you were right, say your answer stands, in one line.`
              : wantsHint(last.text)
                ? `They asked for a hint and you have not given one. Give it now, blurted: one thing only, five words or fewer. No word from the name.${hintFacts(hintStep)}`
                : ASKS_ABOUT_SELF.test(last.text)
                  ? `They asked: "${said}" and you have not answered. Answer it now, truthfully, for the card on their head (${card.name}): one word, as the rules say, without saying the name.`
                  : last.asked || (last.text.trim().split(/\s+/).length >= 4 && !thinksAloud(last.text))
                    ? `They said: "${said}" and you have not answered. Answer what they said, in one short line about that and only that, giving nothing about their card away.`
                    : '';
            // (A word or two that is not a question is them thinking out loud: that is theirs. So is a line
            // asking for time, "Hmm. Let me think.", however long, and "hold on" is not a challenge: both
            // were chased four seconds later with an order to answer them, 2026-11-25.)
            if (owed) set.cue(owed, true);
          }
        } else if (hintStep < HANDED_HINTS.length && !hintsDeclined && (answeredMove || asked === 0) && quiet >= HINT_PAUSE * pace && !set.earsBusy?.() && (set.creatorVoicedSinceItsLine?.() ?? 0) < UNANSWERED_VOICE_MS) {
          // A pause after its own answer (or nothing asked at all), with nothing of theirs on the way:
          // the one place a hint may be handed over. Stuck is the card's own doing, never said to them
          // as a count or a clock, and thinking time is still theirs: short of stuck, nothing is sent.
          const stuck = asked >= STUCK_AT_QUESTIONS || namesGuessed.length >= STUCK_AT_NAMES || now - dealtAt >= STUCK_AFTER * pace;
          if (stuck && (hintStep === 0 || asked >= hintMoves + HINT_AGAIN_QUESTIONS || now - hintAt >= HINT_AGAIN_AFTER * pace)) handHint(now);
        }
        return;
      }

      // The card is on the cohost's head.
      // A no to a right guess that nothing took back: the board says who was right.
      if (heldNo && guess && now - heldNo >= JOKE_NO_HOLD * pace) return void settleGuess(false);
      if (fresh && awaitingHint && ASKS_FOR_HINT.test(line)) {
        // Its request for a hint is not a question about the card: it is not counted, and their answer to it is the hint.
        // (A line of theirs before it was said is not an answer to it. Asked again later, a no they gave stands.)
        if (!hintVoiced && !hintGiven) hintAnswered = false;
        hintVoiced = true;
        hintVoicedAt = Date.now();
        if (!hintGiven) {
          last = { by: 'cohost', asked: true, text: line };
          prodded = 0;
        }
      } else if (fresh) {
        const question = questionSaid(line);
        const stands = last.by === 'cohost' && last.asked && !question;
        if (!stands) {
          last = { by: 'cohost', asked: !!question, text: line };
          prodded = 0;
        }
        // A picker/tool call only queues a guess. It is not a guess in the room, cannot be ruled on and
        // does not count until the fresh line actually contains that name. If the cohost says a
        // different name, the spoken name is the guess; the secret queued result never leaks.
        // (The queued name counts however it is said: one guess in four is handed over flat. And a
        // name it is thinking aloud about is not a guess: "So I'm not Thor. Do I fly?")
        const queued = guess && !guess.voicedAt ? itemNamed(guess.name) : undefined;
        const claim = guessable(line);
        const spokenName = queued && namesCard(line, queued) ? queued : GUESSES_SELF.test(claim) ? deck.items.find((item) => item.name !== aloudName && namesCard(claim, item)) : undefined;
        let spokeGuess = false;
        if (spokenName) {
          spokeGuess = true;
          const alreadySaid = namesGuessed.some((name) => sameName(name, spokenName.name));
          if (!guess?.voicedAt && !alreadySaid) {
            closeQuestion(null);
            if (!guess || !sameName(guess.name, spokenName.name)) guess = { name: spokenName.name, right: spokenName.id === card.id, at: now, voicedAt: 0, reminded: false };
            guess.voicedAt = now;
            guess.at = now;
            countMove(newGuess(guess.name));
            const quick = earlyRuling;
            earlyRuling = null;
            if (quick) {
              if (sameName(quick.name, guess.name) && quick.startedAt >= now - QUICK_RULING_GRACE && quick.startedAt <= now + QUICK_RULING_GRACE) {
                settleGuess(quick.answer === 'yes');
                return;
              }
              // The timing or name is ambiguous. Do not silently discard what may have been a fast
              // answer, but do not attach it to this guess and leak the sealed result either.
              guess.reminded = true;
              set.announce?.(`Please repeat yes or no for ${cohostName}'s guess.`);
              set.cue('An answer arrived before the spoken guess could be safely matched to it. Ask the creator to repeat yes or no; stay silent and do not reveal or infer the result.');
            }
          }
        }
        const own = spokeGuess || stands ? '' : question;
        if (own) {
          // The question it was handed, said its own way, is that question: its answer is read against
          // the table, and it is not handed over again. (Told to say it its own way, the voice did, and
          // it was taken as a question of its own: review of 2026-11-25. See rewordsQuestion.)
          const handedOne = !!pendingQ && (sameQuestion(own, pendingQ) || (!pendingSaid && rewordsQuestion(own, pendingQ)));
          const firstTime = newQuestion(own);
          const handedFirst = handedOne && newQuestion(pendingQ);
          if (handedOne) pendingSaid = true;
          else if (firstTime) {
            closeQuestion(null);
            sinceGuess += 1;
            plan(own, true);
          }
          countMove(firstTime || handedFirst);
        }
        // A writer that was handed the request for a hint and said something else is asked for it, once.
        // (A voice that calls its moves is held to the words by the result of the call: see askForHint.)
        if (chain && awaitingHint && !hintVoiced && !hintChased) {
          hintChased = true;
          set.cue('Ask them for a hint now, in a few words. Then stop.', true);
        }
      }
      if (guess) {
        if (guess.voicedAt && !guess.reminded && !heldNo && quiet >= GUESS_ANSWER_AFTER * pace) {
          guess.reminded = true;
          set.announce?.(`${cohostName || 'Your cohost'} guessed ${guess.name}.`);
          set.cue(`The spoken guess is waiting for the creator's yes-or-no ruling. Leave them room. Do not answer it yourself and do not reveal whether it is right.`);
        } else if (!guess.voicedAt && !held && now - guess.at >= QUEUED_GUESS_REMINDER_AFTER * pace) {
          guess.at = now;
          // (A voice that is handed its words is handed them again.)
          if (chain) deliver(chainMove(null));
          else set.cue(`Your guess at ${guess.name} is only queued; nobody has heard it and there is no ruling yet. Say "${guess.line ?? `Am I ${guess.name}?`}" out loud, then stop and wait.`, true);
        }
        return;
      }
      // (Held: they have brought their own life in, and the game's next move waits with everything else.)
      if (quiet < 1000 || held) return;
      // A voice that is handed its words owes a move that no sentence of theirs will bring (it has
      // taken a hint, or a miss was ruled on between two of their sentences): handed over at the first
      // quiet with nothing of theirs on the way, once the picker has had a moment with what was said.
      // (After a hint it has taken in its one word, sooner: see TAKES_HINT.)
      if (chain && owedAt && !pendingQ && quiet >= (awaitingHint && hintGiven ? HINT_TAKEN_QUIET : OWED_MOVE_QUIET) * pace && !set.earsBusy?.() && (set.creatorVoicedSinceItsLine?.() ?? 0) < UNANSWERED_VOICE_MS && (!pickerOut || now - owedAt >= OWED_MOVE_WAIT * pace)) {
        // (Once: whatever comes of it, it is not handed over again on the next look.)
        owedAt = 0;
        prodded = 1;
        return void deliver(chainMove(null));
      }
      if (last.by === 'creator') {
        // They answered (or said something) and the cohost has not gone on.
        if (prodded === 0 && quiet >= COHOST_OWES_AFTER * pace) {
          prodded = 1;
          // A voice that is handed its words has no move to call: the engine makes the move, if one
          // is due. (Their answer to its question is read here too. Anything else leaves the question
          // with them: nothing is asked twice to hurry them.)
          if (chain) deliver(chainMove(null));
          else {
            const thrown = challenges(last.text) && !awaitingHint && !heard && tookBack !== last.text;
            // While its question is out and what they said does not answer it, the question stays with
            // them, as it does on a voice that is handed its words: a real challenge is taken in a line,
            // and nothing asks for its next move. (Thinking out loud got that ask four seconds into their
            // silence, and the question was closed unanswered: review of 2026-11-25.)
            if (unanswered()) {
              if (thrown) set.cue(thrownBack(last.text), true);
            } else {
              set.cue(
                thrown
                  ? `${thrownBack(last.text)} Then call my_next_question again for your next move.`
                  : `They said: "${last.text.slice(0, 140)}". Call my_next_question with their answer and ask your next question.`,
                true,
              );
            }
          }
        }
      } else if (awaitingHint && hintVoiced && !hintGiven && last.by === 'cohost' && quiet >= HINT_NOT_COMING * pace && now - hintVoicedAt >= HINT_NOT_COMING * pace && !set.earsBusy?.() && (set.creatorVoicedSinceItsLine?.() ?? 0) < UNANSWERED_VOICE_MS) {
        // No hint is coming (see HINT_NOT_COMING): the card goes on, as it does after a no.
        awaitingHint = false;
        hintVoiced = false;
        hintGiven = null;
        prodded = 1;
        if (chain) deliver(chainMove(null));
        else set.cue('No hint came. Carry on with your own card: call my_next_question and ask what it gives you.', true);
      } else if (last.by === 'cohost' && last.asked) {
        // They are thinking about its question, and the silence is theirs. Nothing is sent at the first
        // wait (a note to keep quiet is only delivered with the next thing the cohost is told, where
        // "say nothing" lands on its next question). After a second long one it may ask again, once, in
        // case they did not hear it.
        if ((prodded === 0 && quiet >= NEEDLE_AFTER * pace) || (prodded === 1 && now - prodAt >= NEEDLE_AGAIN_AFTER * pace && quiet >= 5000 * pace)) {
          prodded += 1;
          prodAt = now;
          if (prodded === 2) set.cue('They may be unsure what you asked. Repeat the same question once, plainly and neutrally, without changing it or adding a jab.', true);
        }
      } else if (!chain && missed && last.by === 'cohost' && prodded === 0 && quiet >= OWED_MOVE_QUIET * pace && !set.earsBusy?.() && (set.creatorVoicedSinceItsLine?.() ?? 0) < UNANSWERED_VOICE_MS) {
        // A live voice has taken its own miss in a line and not gone on: its next move is owed at the
        // first quiet, as a chain voice's is. (It waited for the eight seconds below: "No." -> "Ah,
        // crud." -> 10.7 s of nothing on its own card, who-gemini-scripted 60.8, 2026-11-25. The hosts
        // go on at once: "No." -> "Robert Downey Jr.?" It is its own card, so this is no push on them.
        // The picker began on the miss, so the call usually finds its move ready.)
        prodded = 1;
        set.cue('Call my_next_question and ask what it gives you.', true);
      } else if (prodded === 0 && quiet >= NOBODY_ASKING_AFTER * pace) {
        prodded = 1;
        if (chain) deliver(chainMove(null));
        else set.cue('Nobody is asking anything. Call my_next_question and ask what it gives you.', true);
      }
    },

    state,

    pause(ms) {
      // The next card, a hint and the cohost's own first question all wait, and with the card on its own
      // head so does every cue and the move it owes (see `held` in tick). A move the creator's own answer
      // brings is still made: they are playing. A card is never ended by the clock in this game, so there
      // is no backstop to keep running: the hold is its own limit.
      pausedUntil = Date.now() + ms;
    },

    onJudged(said, as) {
      // A boast about how this game goes is the game's to give back: it knows the moment it fails (the
      // cohost's card is solved and the board is plainly its own) and when it came true (the last card,
      // and the board is theirs). That moment's line is about it, and nothing else is told meanwhile.
      // A funny line is the session's own to keep.
      if (as !== 'boast' || phase === 'finished') return false;
      // (One a game: collecting on every boast is a tic. A second is taken and let go.)
      if (boast) return true;
      const words = boastWords(said);
      if (!words) return false;
      boast = { words, done: false };
      return true;
    },

    quickLine(heardNow) {
      // With the card on the creator's head there are no fixed words to return: the loud yes to their
      // right guess is handed to the voice as the game takes their line (see creatorGotIt), and every
      // other answer is its writer's, with a dealt note.
      const move = chainMove(heardNow);
      if (!move) return null;
      if ('line' in move) return { line: move.line };
      // The line is its writer's this time. The note goes with their sentence, which the writer is about to answer.
      if (set.aside) set.aside(move.note);
      else set.cue(move.note);
      return null;
    },

    whereItStands() {
      // Whose head the card is on, for a cohost that has lost track of it: with the card on the
      // creator's head it asked about one of its own ("Nope. Not on that one. Do I fly?").
      // (On theirs, nothing about who asks. "they ask, and you answer" went to a chain voice with every
      // sentence of theirs, and came back as lines that sent them to their card: "Okay, I'm ready. Ask
      // me." and seven more, who-sonnet-replay 116.6 and 144.3, 2026-11-25. Nobody in the reference Shorts
      // hands the turn back.)
      if (phase === 'asking' && card) return guesser === 'creator' ? 'the card is on their head' : 'the card is on your head: you ask, and they answer';
      if (phase === 'solved') return `no card is on a head: the next one goes on ${guesser === 'creator' ? 'yours' : 'theirs'}`;
      return '';
    },

    logEntry() {
      // The recording keeps the card whoever is wearing it, so the edit can show the viewer what the guesser cannot see.
      return {
        format: 'who-am-i',
        // Which way it was played, so the Shorts cut from each can be told apart afterwards.
        style: 'turns',
        title: deck.title,
        noun: deck.noun,
        phase,
        round: Math.ceil(turn / 2),
        rounds,
        guesser: phase === 'intro' ? null : guesser,
        cards: card ? { creator: guesser === 'creator' ? card.name : null, cohost: guesser === 'cohost' ? card.name : null } : null,
        questions: { creator: guesser === 'creator' ? asked : 0, cohost: guesser === 'cohost' ? asked : 0 },
        tally: { creator: [...tally.creator], cohost: [...tally.cohost] },
        score: { ...score },
        guess: guess && { name: guess.name, right: guess.right },
        learned: facts.map((fact) => `${fact.q} ${fact.a}`),
        // On the cohost's card: the question of its own that is out, and the answer read from the creator's
        // words to it (until its next move takes it). An answer is a move of theirs, and the board says so.
        asking: guesser === 'cohost' && phase === 'asking' && pendingQ && pendingSaid ? pendingQ : null,
        answered: guesser === 'cohost' && phase === 'asking' ? heard : null,
        // How many names the engine still holds possible for it, and whether it is playing from the deck's table of answers.
        left: guesser === 'cohost' && phase === 'asking' ? candidates().length : null,
        table: !!table && !tableOff,
        // Hints on the card now on: how many the creator has had (asked for or handed), and how many the cohost has asked for. None is a question.
        hints: { creator: guesser === 'creator' ? hintStep : 0, cohost: guesser === 'cohost' ? hintsAsked : 0 },
        lastResult: lastResult && { winner: lastResult.winner, creator: lastResult.cards.creator?.name, cohost: lastResult.cards.cohost?.name },
      };
    },

    character() {
      // Nothing in this game is wanted or not (there is nothing to buy or to rank), but how it went is
      // how the cohost walks into its next game.
      return { wants: {}, mood: feelings.leave() };
    },

    memories() {
      // Only a game that got somewhere is worth remembering.
      if (tally.creator.length + tally.cohost.length < 2) return [];
      // (No number in any of them: a memory is handed back in a later game, and a count it is handed it says.)
      const out: string[] = [];
      const gaveUp = tally.creator.filter((one) => one.gaveUp).at(-1);
      if (gaveUp) out.push(`in an earlier game of Who Am I they gave up on ${gaveUp.card}`);
      const slow = tally.creator.filter((one) => !one.gaveUp && one.questions >= 8).at(-1);
      if (slow) out.push(`in an earlier game of Who Am I it took them a long while to work out they were ${slow.card}`);
      const ahead = leader(tally);
      if (phase === 'finished' && ahead) out.push(ahead === 'cohost' ? 'you beat them at Who Am I' : 'they beat you at Who Am I, and you want it back');
      return out.slice(-3);
    },
  };
  return api;
}
