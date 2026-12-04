import type { GameAction, GameItem, Player, WhoAmIDeck, WhoAmIState } from '@yapped/shared';
import { caughtAt } from '../cohost/dig.js';
import { createFeelings } from '../cohost/feelings.js';
import type { Game, GameOptions, Set } from './game.js';
import { playerLayer } from './player.js';
import { numberInWords } from './spoken.js';
// (who-table.ts reads helpers of this file, and this file plays from its table: the two load each other.
// That is safe only while neither uses the other's exports at the top level, outside a function.)
import { answerKnown, ruledOutBy, splitters, tableFor, tellers, type AnswerTable } from './who-table.js';

// Pacing of the game with a card on each head, at normal speed, in ms. The creator's pace setting
// scales all of it.
//
// The producer waits, and in this game it waits a long time. Someone looking at a card and working
// out what to ask next takes two to eight seconds, and now and then ten; that silence is the game,
// not a stall. So nothing here fires on silence alone. Each wait depends on whose move it is.
/**
 * The first cards go on at the first breath: there is no opening line to wait for. (In ten of the
 * eleven card-on-the-head Shorts measured on 2026-11-25 the first words are the name of the game and
 * the stake, and the first question comes two seconds in. This game opened on a line of trash talk,
 * and the one played a turn at a time did too, with the first question 20 to 40 s in.)
 */
const FIRST_CARDS_QUIET = 800;
const FIRST_CARDS_AT_LATEST = 12_000;
/**
 * After a round is won, the next cards wait at least this long, then for this much unbroken silence
 * (longer after an argument about the round), and past the latest they take the first breath. The
 * figures of the game played a turn at a time since 2026-11-25: there the next card took 26 to 79 s
 * at 5 s and 5 s with a two-minute backstop, and the creator said so ("Like I shouldn't be waiting
 * around for a whole minute of silence.").
 */
const NEXT_ROUND_AFTER = 3000;
const NEXT_ROUND_GAP = 2500;
const NEXT_ROUND_GAP_ARGUING = 4000;
const NEXT_ROUND_AT_LATEST = 12_000;
const NEXT_ROUND_AT_LATEST_ARGUING = 25_000;
const NEXT_ROUND_BREATH = 600;
/** The creator has said something the cohost has not answered: the next cards leave room for its answer to start (see who-am-i-turns.ts, ANSWER_ROOM_LIVE). */
const ANSWER_ROOM_LIVE = 2200;
const ANSWER_ROOM_CHAIN = 3000;
const UNANSWERED_VOICE_MS = 600;
/** The creator has said something and the cohost has not answered. It normally answers within a second. */
const COHOST_OWES_AFTER = 4000;
/** ...and when what they said was a slip or a dig at the cohost, it should not even take that long. */
const MOMENT_OWED_AFTER = 1500;
/**
 * The cohost asked and the creator is thinking: the silence is theirs. Nothing is sent at the first
 * long wait; after a second it may ask its question again, once and plainly, in case it was not heard.
 * (These were a needle, "Any day now.", and then an order to tell them to just guess.)
 */
const NEEDLE_AFTER = 16_000;
const NEEDLE_AGAIN_AFTER = 20_000;
/** Nobody is asking anything (the round has just begun, or the last thing said was not a question). */
const NOBODY_ASKING_AFTER = 8000;
/**
 * The cohost has guessed a name: after this long the screen says what it guessed. Silence is not a
 * ruling. (The producer ruled after 6 s of quiet until 2026-11-25, and their joke no to a right guess
 * was overruled in 0.0 s. And until the same day the screen asked them, after 6 s, to answer it: they
 * may be holding back for the reveal, and nothing tells them to decide.)
 */
const GUESS_ANSWER_AFTER = 15_000;
/** A guess handed to it and not yet said gets one reminder. */
const QUEUED_GUESS_REMINDER_AFTER = 12_000;
/** A ruling can begin over the tail of the spoken guess. */
const QUICK_RULING_GRACE = 700;
/** The game is held still (Game.pause) until then, or until this much quiet. */
const PAUSE_ENDS_AT_QUIET = 4000;
/** On a voice that is handed its words, a move handed to its writer and never said is handed once more after this long. */
const HANDED_AGAIN_AFTER = 8000;
/** The same wrong name heard again within this long is the same guess, not a second one. */
const SAME_GUESS_WITHIN = 8000;


/** A yes-or-no question a player asks about the card on their own head. */
export const ASKS_ABOUT_SELF = /\b(am i|do i|did i|have i|can i|could i|would i|was i|is my|are my|does my|do my|is mine|does mine)\b/i;
/**
 * The cohost guessing at its own card without making the move. A guess is not always a question: one
 * in four is handed to it as a flat statement ("I'm Thor."), and it reaches for "I must be" by itself.
 * And the transcriber writes "Am I" as "and my" (see heardAmI), in its lines as in the creator's.
 */
export const GUESSES_SELF = /\b(am i|i['’]m|i am|is it|it['’]s|i['’]m guessing|my guess|i must be|i(?:['’]ve| have)? got(?:ta| to) be|i have to be)\b|(?:^|[.?!]\s+)(?:and|am) my\b/i;
/**
 * What the creator said, with the transcriber's "and my" at the start of a sentence put back to "Am I".
 * Whisper wrote their "Am I" as "and my" or "My" six times in five sessions ("and my door." for a guess
 * at Thor, study of 2026-11-25), and each was a question or a guess the game never got. Only at the
 * start of a sentence: "me and my brother" is talk. For the session to run over their words before the
 * game or a writer reads them.
 */
export const heardAmI = (text: string) => text.replace(/(^|[.?!]\s+)(?:and|am) my\b/gi, (_, lead: string) => `${lead}Am I`);
/** The cohost telling the creator they got it. */
const SAYS_YES = /\b(yes|yeah|yep|yup|correct|right|got it|you got|lucky|finally)\b/i;

export const tokens = (text: string) => text.toLowerCase().replace(/['’]/g, '').match(/[a-z0-9]+/g) ?? [];

export type Answer = 'yes' | 'no' | 'kind of';
export const ANSWERS: Answer[] = ['yes', 'no', 'kind of'];
/** What the cohost does next about its own card: ask this, or guess this name. */
export type Move = { ask: string } | { guess: string };

/** A spoken answer as yes, no or in between, from its first words. Null when it is not an answer. */
export function readAnswer(text: string): Answer | null {
  const said = text.trim().toLowerCase().replace(/^[^a-z]+/, '');
  // (Not knowing is not a no. "No idea." and "Not sure." read as one, and since 2026-11-25 a no rules names out of the cohost's own card: see who-table.ts.)
  if (/^(no (idea|clue)|not sure|not a clue)\b/.test(said)) return null;
  if (/^(kind of|kinda|sort of|sorta|part\b|partly|sometimes|maybe|technically|depends|half)/.test(said)) return 'kind of';
  if (/^(yes|yeah|yep|yup|ya\b|yea\b|mhm|mm-hmm|uh-huh|correct|right\b|absolutely|definitely|of course|sure\b|obviously)/.test(said)) return 'yes';
  if (/^(no\b|nope|nah|not\b|never|negative)/.test(said)) return 'no';
  return null;
}

export function asMove(raw: unknown): Move | null {
  if (!raw || typeof raw !== 'object') return null;
  const { ask, guess } = raw as { ask?: unknown; guess?: unknown };
  if (typeof guess === 'string' && guess.trim()) return { guess: guess.trim().slice(0, 60) };
  if (typeof ask === 'string' && ask.trim().length > 5) return { ask: ask.trim().slice(0, 90) };
  return null;
}

/** How a question about your own card starts. */
export const SELF_STARTS = ['am i ', 'do i ', 'did i ', 'can i ', 'was i ', 'have i ', 'is my ', 'does my '];

/** The yes-or-no question about its own card in a line of the cohost's, if there is one. */
export function questionIn(line: string): string {
  const asked = line.split(/(?<=[.!?])\s+/).map((sentence) => sentence.trim()).filter((sentence) => sentence.endsWith('?') && sentence.split(/\s+/).length >= 3);
  return asked.filter((sentence) => ASKS_ABOUT_SELF.test(sentence) || /^(is it|does it|is this|does this|is there|are there|can you|do you)\b/i.test(sentence)).at(-1) ?? '';
}

/**
 * Either player asking for the next round. ("Next card" was not among them, and it is what the creator
 * said: "Next next card. Why is it taking so long?", 21 Nov. The turn game has more of its own, for
 * handing the game over to the cohost: see who-am-i-turns.ts.)
 */
export const WANTS_CARDS = /\b(deal|next round|next one|next card|next game|go next|new cards|round (?:two|three|four|five|2|3|4|5)|go again|let'?s go again|run it back)\b/i;

/** A question that cannot be answered yes or no: it asks for a clue. */
export const OPEN_QUESTION = /\b(what|which|who|where|how many|how much)\b[^.?!]*\b(am i|do i|is my|is mine|are my|does my|did i|was i|letter|colou?r)\b/i;
/**
 * And the only kind of those that is refused: one that asks for the name itself, or a letter of it. In
 * the reference Shorts no question is thrown out for its form (0 in 184): an either-or or an open one
 * gets the one true word, and the single refusal was a laugh with a small nudge in its place. Ours
 * refused four questions in 24 that could all be answered ("Can I fly?" got "It's a clue. Yes or no.").
 */
export const ASKS_FOR_THE_NAME = /\b(?:letters?|spell|(?:start|begin|end)s? with|rhymes? with|my name|who am i|what am i)\b/i;

/** The creator is pushing back or picking a fight, not taking a turn. */
const ARGUES = /\b(why|how (?:is|are|was|do|does|did|can|could|come|so)|explain|what do you mean|what are you talking|you said|you just said|that'?s (?:wrong|not true|not right|a lie|insane|crazy|ridiculous)|this is (?:insane|crazy|ridiculous)|no way|no he|no she|no they|are you sure|are you kidding|doesn'?t count|does that count|does it count|prove it|tell me|hold on|hang on|you'?re (?:wrong|lying)|liar|lying|cheat)/i;
export const argues = (line: string) => ARGUES.test(line) && !ASKS_ABOUT_SELF.test(line);
/**
 * The creator asking for time: "Hold on.", "Hang on, let me think.", a "Why..." that trails off. That
 * time is theirs. (2026-11-25: in both ways of playing "Hmm. Let me think." was chased four seconds
 * later with an order to answer them, here with the next question after it, and "hold on" was taken
 * for an argument. The game played a turn at a time shares these.)
 */
export const TAKING_TIME = /\b(?:hold on|hang on|wait(?: a (?:sec|second|minute))?|let me think|give me a (?:sec|second|minute))\b|\bwhy(?:\.{2,}|…)/gi;
const ASKS_FOR_TIME = new RegExp(TAKING_TIME.source, 'i');
// (Not "okay", "so" or "well" alone: those hand the turn over as often as they think. With a mutter or
// a request for time they are only filling, as are the words around "let me think about this one".)
const MUTTERS = /\b(?:h+m+|m{2,}|u+h+|u+m+|ugh)\b/gi;
const FILLS = /\b(?:okay|ok|so|well|about|this|that|one|it|for|a|second|bit|me)\b/gi;
/**
 * A line of theirs that asks for time or mutters ("Hmm.", "Okay, let me think about this one.") and
 * says nothing else: no question, no answer, no argument ("Wait, you said I was a guy." is one) and no
 * talk ("Wait, I love that guy." is talk).
 */
export const thinksAloud = (line: string) => {
  if (asksSomething(line) || answerAnywhere(line)) return false;
  const rest = line.replace(TAKING_TIME, ' ');
  if (argues(rest)) return false;
  const hummed = rest.replace(MUTTERS, ' ');
  return (ASKS_FOR_TIME.test(line) || hummed !== rest) && !/[a-z0-9]/i.test(hummed.replace(FILLS, ' '));
};
/**
 * The creator doing something human: a slip, a swear, changing their mind, or the humans-versus-AI bit.
 * In the recorded games these got "Okay." and the next question, and they are the best moments there are.
 */
const HUMAN_MOMENT =
  /\b(shit|damn|fuck|oh my god|omg|oops|whoops|my bad|messed up|screwed up|i mean|wait,? no|never ?mind|scratch that|humans? \d|humans? (?:one|two|three|win|are better)|ais? (?:zero|0|nothing)|i (?:made|built|coded|created|programmed) you|you'?re (?:just )?(?:an? )?(?:ai|bot|robot|program|computer)|spazzing|glitch(?:ing)?|broken|admit it|say it)\b/i;
/** A creator line worth stopping the game for: something human, and not a question that needs its answer. */
const momentIn = (line: string) => HUMAN_MOMENT.test(line) && !ASKS_ABOUT_SELF.test(line);

/** Ignore conversational filler while keeping clue qualifiers, polarity and word order. */
export function sameQuestion(a: string, b: string): boolean {
  const clue = (line: string) => {
    const start = line.search(ASKS_ABOUT_SELF);
    return tokens(start < 0 ? line : line.slice(start))
      .filter((word) => !['a', 'an', 'the', 'any', 'actually'].includes(word))
      .join(' ').replace(/\bsuper ?powers?\b/g, (word) => word.endsWith('s') ? 'powers' : 'power');
  };
  const first = clue(a);
  return !!first && first === clue(b);
}

/** Words a voice puts in or swaps when it says a question its own way, and that change nothing it asks. */
const SAID_ITS_WAY = new Set(['am', 'i', 'a', 'an', 'the', 'do', 'does', 'did', 'is', 'are', 'was', 'were', 'my', 'any', 'actually', 'like', 'really', 'um', 'uh', 'so', 'okay', 'ok', 'just', 'can', 'could']);
/**
 * Whether a question said out loud is the one it was handed, put its own way ("Am I, like, green?" for
 * "Am I green?", "Can I fly?" for "Do I fly?"): the same words that carry the clue, none added and none
 * dropped, so a "not" or a "bad" in front of it makes another question. Told to say a handed question
 * its own way, the voice did, and the deck's table never heard the answer to it (review of 2026-11-25).
 */
export function rewordsQuestion(said: string, handed: string): boolean {
  const clue = (line: string) => {
    const start = line.search(ASKS_ABOUT_SELF);
    return [...new Set(tokens(start < 0 ? line : line.slice(start)).filter((word) => !SAID_ITS_WAY.has(word)))].sort().join(' ');
  };
  const wanted = clue(handed);
  return sameQuestion(said, handed) || (!!wanted && clue(said) === wanted);
}

/** What the question-picker is told. It plays the guesser and knows nothing about either card. */
export const PICKER = (noun: string, names: string[]) =>
  [
    `You are the guesser in a game of Who Am I (twenty questions). The hidden card is a ${noun}, one of these: ${names.join(', ')}. You are given the questions asked so far with the answers they got, and any names already guessed wrong. You decide the next move.`,
    'A move is one of two things.',
    '- A yes-or-no question about the card, in the first person, seven words or fewer, the way a person says it out loud: "Am I a villain?" "Do I use a bow?" "Was I made before 2010?" Never one that was already asked, and never one whose answer already follows from what is known. Each question should split what is still possible roughly in half. Plain everyday words, as a friend would say them: never "primarily", "mainly", "generally" or "typically", and no "or" questions. Use words a twelve-year-old would: strong, not superhuman strength; a robot arm, not a mechanical body part.',
    '- A guess at the name: the single most likely card on that list given everything known, spelled as it is on the list. Never a name that is not on the list, and never one already guessed.',
    // (One order. It said "Guess early" here, and the game played a turn at a time added "do not guess
    // early" behind it: under the two together it threw out six names in a row on one card, and on
    // 18 Nov, under the first alone, a name after three questions on four cards of six. Two names left
    // is where a first guess is wrong about half the time, which is the game's best moment and enough.)
    'Guess when the answers leave two names or fewer. With three or more left, ask the question that splits them. A guess must fit every answer so far.',
    'Reply with the JSON you are asked for and nothing else.',
  ].join('\n');

/** Whether a line has a real question in it: a sentence of three words or more that ends in a question mark, or one about the speaker's own card. An echo ("No?") is not one. */
export const asksSomething = (line: string) => ASKS_ABOUT_SELF.test(line) || line.split(/(?<=[.!?])\s+/).some((sentence) => sentence.trim().endsWith('?') && sentence.trim().split(/\s+/).length >= 3);

// ---- What both ways of playing share: the game a turn at a time (who-am-i-turns.ts) and the one below,
// with a card on each head at once. (In who-am-i-turns.ts until 2026-11-25, when the game below was
// brought into line with it.)

/** A shuffle whose draws come from `dice`, so that a test can deal. */
export function shuffle<T>(items: T[], dice: () => number = Math.random): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.min(i, Math.floor(dice() * (i + 1)));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/**
 * A dealt pile with the cards asked for on top, in that order (GameOptions.order: a production's committed
 * order, or a replay's), and the rest as they were dealt. The shuffle is still made first, so the dice
 * fall the same with an order as without one.
 */
export function firstAsked<T extends { id: string }>(dealt: T[], order?: string[]): T[] {
  const first = (order ?? []).filter((id, at, all) => all.indexOf(id) === at).map((id) => dealt.find((item) => item.id === id)).filter((item): item is T => !!item);
  return [...first, ...dealt.filter((item) => !first.includes(item))];
}

/**
 * Whether the cohost has said a line since the game last looked: its list of lines has changed. By the
 * words alone (until 2026-11-25) a second "No." straight after a first was not a new line, so their
 * question stood unanswered, and four seconds later a chain voice was asked for the answer again: "No."
 * twice, 5 s apart, to one question (who-sonnet-replay 42.3). (Not by when it last finished a reply, as
 * the judges had it: a reply with no words in it, a laugh alone, moves that time and adds no line, and
 * the line before it would have been taken again as the answer to their next question.)
 */
export function watchLines(lines: () => string[]) {
  let seen: string[] = [];
  return {
    /** Its last line, and whether that is a line said since `seen()`. */
    look(): { line: string; fresh: boolean } {
      const now = lines();
      return { line: now.at(-1) ?? '', fresh: now.length !== seen.length || now.some((one, i) => one !== seen[i]) };
    },
    /** Every line so far has been looked at. */
    seen() {
      seen = [...lines()];
    },
  };
}

/**
 * The creator's answer to its question, for a voice with no way to report what it heard (a chain voice
 * has no moves to call: the engine's ears are the only judge). Read from the first words, as always;
 * failing that, past a word of thinking ("Uh, yeah."), from the first clause that is an answer ("Let
 * me think. No."), or from the question's own verb said back and nothing else ("You do." "He isn't.").
 * Null for talk.
 */
const FILLER = /^(?:(?:uh+|um+|hm+|mm+|oh|ah|well|so|okay|ok|i mean|i think|i guess|i'?d say|honestly|actually|let me think)[,.!…\s]+)+/i;
const SOFT_NO = /^(?:i (?:do not|don'?t) think so|don'?t think so|i doubt it)\b/i;
const SOFT_YES = /^(?:i think so|i guess so|i believe so|for sure)\b/i;
const ECHO_NO = /^(?:you|he|she|it|they) (?:(?:do|does|did|are|is|was|were|can|could|have|has|would) not|cannot|don'?t|doesn'?t|didn'?t|aren'?t|isn'?t|wasn'?t|weren'?t|can'?t|couldn'?t|haven'?t|hasn'?t|wouldn'?t)[.!]*$/i;
const ECHO_YES = /^(?:you|he|she|it|they) (?:do|does|did|are|is|was|were|can|could|have|has|would)[.!]*$/i;
const answerSaid = (said: string): Answer | null => readAnswer(said) ?? (SOFT_NO.test(said) || ECHO_NO.test(said) ? 'no' : SOFT_YES.test(said) || ECHO_YES.test(said) ? 'yes' : null);
export function answerAnywhere(text: string): Answer | null {
  const whole = readAnswer(text);
  if (whole) return whole;
  for (const part of text.split(/(?<=[.!?,…])\s+/)) {
    const said = part.trim();
    const answer = answerSaid(said) ?? answerSaid(said.replace(FILLER, ''));
    if (answer) return answer;
  }
  return null;
}

/** The word the cohost answered with, wherever in its line it comes: a laugh or a line of its own may come before it. */
export function answerIn(line: string): Answer | null {
  const whole = readAnswer(line);
  if (whole) return whole;
  for (const part of line.split(/(?<=[.!?,])\s+/).reverse()) {
    const answer = readAnswer(part);
    if (answer) return answer;
  }
  return null;
}

/** The names in a small model's JSON reply, under one key. Nothing when it did not answer in JSON. */
export function namesIn(reply: string | null, key: string): string[] {
  const json = reply?.match(/\{[\s\S]*\}/)?.[0];
  if (!json) return [];
  try {
    const list = (JSON.parse(json) as Record<string, unknown>)[key];
    return Array.isArray(list) ? list.filter((name): name is string => typeof name === 'string') : [];
  } catch {
    return [];
  }
}

/** The creator asking for a clue. It is given at once, and it is free. "I have no clue" is not asking for one. */
const WANTS_HINT = /\b(?:hint|clue)s?\b/i;
const HAS_NO_CLUE = /\b(?:no|not a|not a single|(?:don'?t|do not|didn'?t|haven'?t|have not)(?: even)? (?:have|got) (?:a|any)) (?:hint|clue)s?\b/gi;
/** The creator saying they want none: no hint is handed to them after that, until they ask for one. */
export const WANTS_NO_HINTS = /\b(?:no (?:more )?hints?|(?:don'?t|do not) (?:give|tell) me(?: a| any| another| anything)?(?: hints?| clues?)?|don'?t help)\b/i;
// ("I have no clue. Give me a hint." is asking: only what is left of the line once "no clue" is out of it counts.)
export const wantsHint = (text: string) => !WANTS_NO_HINTS.test(text) && WANTS_HINT.test(text.replace(HAS_NO_CLUE, ' '));

/** The creator confirming a right guess without the word: amazement, credit, a cry of cheating. "No way" is one of these, not a no. */
export const PRAISE = /\b(?:no way|no shot|shut up|stop|what|how|oh my god|my god|damn|good job|impressive|let['’]?s go|you got|cheat)/i;
/** Taking a joke back. */
export const TAKES_IT_BACK = /\b(?:kidding|joking|messing with you|i lied|psych|sike)\b/i;
/**
 * A right guess of the cohost's is the creator's to confirm, and they do not always say yes: 5 of 29
 * confirmations in the reference Shorts are a laugh, a cheer or a line of credit. "My god ... good job.
 * I'm not even mad. That was so impressive" settled nothing here, and the card waited 13.8 s for a
 * "yeah" (21 Nov). Anything but a plain no within this long of a right guess is a yes.
 */
export const PRAISE_WITHIN = 8000;
/** A no to a right guess may be a joke: a yes this soon after takes it back, and nothing corrects them. (Their joke no was overruled in 0.0 s on 21 Nov.) */
export const JOKE_NO_HOLD = 3000;
/**
 * The yes to a right guess, for a voice that can be handed words: one of these, at once, with no writer
 * in between. (24 of 29 confirmations in the reference Shorts open on yes, yeah or yep, about a quarter
 * of a second after the guess, 13 of them shouted. Ours came 3.4 to 4.7 s after, with an excuse.)
 */
export const LOUD_YES = ['Yes!', 'Yeah!', 'YES.', 'Yep!', "That's it!"];
/**
 * How it answers a question, dealt for a voice whose writer can be handed a note with the question (a
 * chain voice). In the reference Shorts, of 192 answers, 62% are the bare word, 18% add the fact, 11%
 * are an honest hedge and 8% a laugh or a tease at a question the card makes funny. Left to the rules,
 * the build of 21 Nov answered bare 8 times in 8; before it, 2 times in 24.
 *
 * (The funny one says "two short sentences": on a chain voice a line is cut to one sentence three times
 * in four unless its cue asks for two, and the word after the laugh is the answer. 2026-11-25.)
 */
export const ANSWER_NOTES: [number, string][] = [
  [6, 'Answer with the one word and nothing else.'],
  [2, 'The word, then the fact said back in three or four words.'],
  [1, 'Hedge honestly if the checked answers say kind of; otherwise the one word.'],
  [1, 'If this question is funny against their card, enjoy it first and then give the word, in two short sentences; otherwise the one word.'],
];
/** Asked of the small model as each answer is given: which names that answer rules out, so a guess at one of them can be thrown back. */
export const RULES_OUT = `You are helping run a game of Who Am I. A player is working out which name is on a card they cannot see, by asking yes-or-no questions. You are given the names it could be, one question they asked and the true answer they got.

Reply with the names that answer rules out: the ones their card plainly cannot be, for anyone who knows them, given that answer alone. Be strict. Leave a name out when it is arguable, when the answer was a hedge, or when you are not sure of the fact. Reply as JSON and nothing else: {"out": ["Name", "Name"]}`;
/** Asked once a card: which other names are near enough to it that a guess at one is close. */
export const CLOSE_TO = `You are helping run a game of Who Am I. You are given the name on a hidden card and the other names in the game.

Reply with the other names a friend who could see the card would call close: the same team, family, series or kind of thing, or the one it is always mixed up with. Be strict: most names are not close. Reply as JSON and nothing else: {"close": ["Name", "Name"]}`;
/** How a wrong guess at a name is answered: the bare word, the answer it clashes with thrown back, or that it is close. */
export type WrongKind = 'plain' | 'clash' | 'close';

/**
 * Hints, in place of the push to guess or give up. In 14 reference Shorts (47 cards, 860 turns) nobody
 * gives up, nobody is told to and nobody says how many questions it has been: a stuck player asks for a
 * hint or is handed one, free and bigger each time (26 hints, 1.4 a minute; 10 of 34 right guesses come
 * within three turns of one). Ours, in five sessions on 21 Nov: 3 of 9 cards ended in a give-up that
 * followed the cohost's dare ("That makes seven questions now. Seriously, just guess or give up
 * already."), a hint was charged for, and the cohost gave up itself at twelve questions.
 *
 * A hint is help and never a hurry-up: it is handed over only at a pause after the cohost's own answer,
 * and nothing in it says how long or how many. The thresholds are the study's own and untried
 * (2026-11-25).
 */
export const HINT_PAUSE = 2500;
/** Stuck: this many questions asked, this many wrong names, or this long on the card. */
export const STUCK_AT_QUESTIONS = 8;
export const STUCK_AT_NAMES = 3;
export const STUCK_AFTER = 75_000;
/** The next hint, a bigger one, comes after this many more questions or this long. Three at most. */
export const HINT_AGAIN_QUESTIONS = 3;
export const HINT_AGAIN_AFTER = 30_000;
/** On its own card the cohost asks for a hint at this many questions or wrong names, and once more this many questions later. */
export const COHOST_ASKS_HINT_AT = 7;
export const COHOST_ASKS_HINT_AT_WRONG = 3;
export const COHOST_ASKS_AGAIN_AFTER = 3;
/**
 * What the cohost is handed when it is the one to offer a hint, a bigger one each time. (Until
 * 2026-11-25 the first said to sound "fed up" and the third "as if you cannot believe you have to":
 * impatience at how long they are taking, which comes out as "Come on, it's...", the hurry the creator
 * ruled out. That it never tells them to hurry is in the rules, once: a word named in a cue is a word
 * it says.)
 *
 * Each is one thing, blurted in a few words, and the third the one that all but gives it away, loud:
 * one of the moments a game earns. In the reference Shorts a hint is three to six words ("Think of
 * royalty.", "You can be owned as a pet."), shouted at the end. Until 2026-11-25 these asked for "what
 * kind of thing it is, or who it is usually seen with" and then "everything but the name", and 6 hints
 * of 6 in the two replayed games came back in those words or as a list ("You're usually seen with a guy named Eddie.", "Okay,
 * everything. You're a king, you protect a hidden country full of vibranium, your sister's Shuri, and
 * yes, you're an Avenger."). The handed one says it is a hint: one came with nothing to tell him so.
 */
export const HANDED_HINTS = [
  'They are stuck on this card and have not asked for help. Hand them one hint now, blurted: one thing only, five words or fewer, in plain words of your own, started so that they can tell it is a hint. No word from the name. You sound fond, a friend helping them over the line.',
  'Still stuck. A bigger hint, blurted: one thing only, five words or fewer. No word from the name.',
  'Still stuck. The biggest hint, said loud for fun, in a few words: the one thing everybody knows it for. No word from the name.',
];
/** And when they ask for one themselves: the same three. */
export const ASKED_HINTS = [
  'They asked for a hint. Give it at once, blurted: one thing only, five words or fewer, in plain words of your own; it costs them nothing. No word from the name.',
  'They asked for another hint. A bigger one, at once, blurted: one thing only, five words or fewer. No word from the name.',
  'They asked for another hint. The biggest one, said loud for fun, in a few words: the one thing everybody knows it for. No word from the name.',
];
/**
 * Now and then the hint they asked for is a joke first (one request in seven in the reference Shorts).
 * "Two short sentences": on a chain voice the real hint is the second, and a line is cut to one
 * sentence three times in four unless its cue asks for two (2026-11-25).
 */
export const JOKE_HINT_FIRST = ' First a joke hint that is no help at all, then the real one: two short sentences.';
/** The cohost asking for a hint about its own card. */
export const ASKS_FOR_HINT = /\b(?:hint|clue|help)\b/i;
/** What it is told when, on its own card, it is the one to ask for a hint. */
export const ASK_FOR_A_HINT = 'No question this time. You are sick of this card: ask them for a hint, in five words or fewer of your own. Then stop and wait.';

// How the cohost plays its own card. In the reference Shorts a card is solved in 5.5 moves with 0.9
// wrong names, 91% of a guesser's questions start on the question word, and there are 29 lines of
// thinking aloud in 11 Shorts; the cohost took 12, 12, 9 and 5 moves with 2.75 wrong names a card,
// never said what an answer had ruled out, and opened 21 of 40 questions on a word for the answer
// (study of 2026-11-25). So the form of a move is dealt, and every share here is the study's own and
// untried.
/** About one card in eight opens on a guess before any question. */
export const COLD_GUESS_SHARE = 1 / 8;
/** One guess in four is said flat, as a statement, and the rest as a question. */
export const FLAT_GUESS_SHARE = 1 / 4;
/** One question in five may start with what the last answer ruled out; three guesses in ten with two of the things it was told. */
export const ASK_ALOUD = [true, false, false, false, false];
export const GUESS_ALOUD = [true, true, true, false, false, false, false, false, false, false];
/**
 * With no question left that tells them apart, this many names is few enough to guess among. (A first
 * guess at two or three names left is wrong about half the time, and that is enough: a guess that
 * contradicts what the player was told is 13 of the 41 best moments in the reference Shorts.)
 */
export const GUESS_AT_MOST = 3;
/**
 * A sentence of the cohost's that says what its card is not: thinking aloud, and never a guess ("So I'm
 * not Thor."). Put as a question it is still a guess ("I'm not Thor, am I?").
 */
const RULES_ITSELF_OUT = /\b(?:not|isn['’]?t|can(?:['’]?t|not) be|couldn['’]?t be|never|rules? (?:that |it |him |her |them )?out|ruled out|is out|are out|['’]s out)\b/i;
export const guessable = (line: string) => line.split(/(?<=[.!?])\s+/).filter((sentence) => sentence.trim().endsWith('?') || !RULES_ITSELF_OUT.test(sentence)).join(' ');
/**
 * Put with the guess itself, for the moment after it: once the creator has said yes the cohost answers
 * them by itself, and on a live voice nothing can be put in front of it between their word and its own.
 * ("I cooked. Twelve questions. The AI dominates." was its line after a right guess on 21 Nov.)
 *
 * Getting its own card is one of the moments a game earns a loud word, and how it got there is for when
 * they ask. Until 2026-11-25 it was one line about how it got there: "Yes! How did you get that?" got
 * "The shield hint, that's all it was." with no cheer first, after two hints and twelve moves
 * (who-sonnet-scripted 128.2), where the hosts whoop ("Ah! Let's go!").
 */
export const IF_RIGHT = ' If they say you are right: one or two loud words, and stop; how you got there only if they ask. No number.';
/**
 * What it is told when the creator throws something back at it on its own card: a guess that an answer
 * of theirs had ruled out, or a question it should not have needed. In the reference Shorts the one who
 * guessed wrong blames the answers or himself, and no argument passes four turns. Told to check the fact
 * and explain itself, it argued one for a minute ("His healing factor isn't a superpower based on the
 * comics I've read.", 21 Nov).
 */
export const thrownBackTold = (text: string) =>
  `They threw something back at you: "${text.trim().slice(-140)}" Take it in one short line, laughing at yourself or blaming their answers. Never argue the fact and never explain.`;


/**
 * Whether a line names this card. Spacing and punctuation do not count ("Spider-Man", "spiderman",
 * "spider man"), and neither does a leading "the". A name only matches whole words, so "Thor" is not
 * found inside "author".
 */
export function namesCard(text: string, item: GameItem): boolean {
  return !!nameAt(tokens(text), item);
}

/** Where a name of this card stands in a line's words (as tokens() gives them), from word `start` on: its first and last word, or null. */
function nameAt(said: string[], item: GameItem, start = 0): [number, number] | null {
  for (const name of [item.name, ...(item.aliases ?? [])]) {
    const want = tokens(name).filter((word, i) => !(i === 0 && word === 'the')).join('');
    if (!want) continue;
    for (let from = start; from < said.length; from++) {
      let joined = '';
      for (let to = from; to < said.length && joined.length < want.length; to++) {
        joined += said[to];
        if (joined === want) return [from, to];
      }
    }
  }
  return null;
}

/**
 * What leads straight into a name that is a guess at the speaker's own card, in the words tokens()
 * gives ("im" for "I'm"): GUESSES_SELF, and after it nothing but a word that changes nothing ("Am I,
 * uh, the Hulk?", "I'm gonna say Thor."). "Am I stronger than Thor?" and "Am I in a movie with Thor?"
 * lead into the name with something else, and are questions. ("Gonna guess", "let me guess", "could I
 * be" and the like since 2026-11-25: the review of that day's change found "I'm gonna guess Spider-Man."
 * and "Could I be Spider-Man?" taken as no guess at all, so a right one never settled his card on a
 * chain voice. A bare "I guess" is left out: "I guess Thor is stronger" is talk.)
 */
const LEADS_TO_A_GUESS =
  /(?:^|\s)(?:am i|im|i am|is it|its|im guessing|my guess(?: is)?|i must be|i(?:ve| have)? got(?:ta| to) be|i have to be|gotta be|(?:gonna|going to) guess|let me guess|could i be|would i be|could it be)(?: (?:uh+|um+|er|h+m+|the|a|an|maybe|just|actually|really|probably|definitely|totally|so|then|thinking|gonna say|going to say|gonna go with|going to go with|going with))*$|^(?:and|am) my(?: (?:uh+|um+|the|a|an))*$/;
/** Words that can stand round a name said on its own as a guess ("Uh, Thor?", "Star-Lord, right?", and since 2026-11-25 "Thor, final answer."). */
const AROUND_A_NAME = /^(?:uh+|um+|er|h+m+|m+|oh+|ah+|okay|ok|so|wait|then|maybe|the|a|an|right|or|what|final|answer)$/;

/**
 * The cards a line of the creator's guesses at for their own head, a sentence at a time: a sentence
 * that names a card after "Am I", "I'm", "is it" and the like, or that is the name and nothing else
 * ("Spider-Man?"). A name anywhere else is talk or a question about something else. Any name in the
 * line was taken as a wrong guess until 2026-11-25: on a chain voice he got a flat "No." to "He has
 * powers, why would you guess Deadpool?" and to two more lines of an argument (who-sonnet-replay
 * 180.2, 235.6, 281.9), the names went on his count and set off hints he had not asked for, and "Do I
 * fight Spider-Man?" on a Venom card would have been forced to no. In the reference Shorts a line that
 * names someone is answered as the question or the talk it is ("Have I been in a movie with Ana?" ->
 * "Yes.").
 */
export function guessedIn(text: string, items: GameItem[]): GameItem[] {
  const out: GameItem[] = [];
  for (const sentence of text.split(/(?<=[.!?…])\s+/)) {
    // ("Am I, like, Thor?" is a guess; "Am I like Thor?" asks whether it is like him.)
    const said = tokens(sentence.replace(/,?\s*\blike\s*,/gi, ','));
    for (const item of items) {
      // (Every time it is named: "Thor has a hammer, am I Thor?" guesses at the second.)
      for (let at = nameAt(said, item); at && !out.includes(item); at = nameAt(said, item, at[0] + 1)) {
        const before = said.slice(0, at[0]);
        const alone = [...before, ...said.slice(at[1] + 1)].every((word) => AROUND_A_NAME.test(word));
        if (alone || LEADS_TO_A_GUESS.test(before.join(' '))) out.push(item);
      }
    }
  }
  return out;
}

/** How the game with both cards on at once is played, and for its tests the dice. */
export type WhoTogetherOptions = GameOptions & {
  /** Every draw in it (the cards, the dealt answers, the dealt forms of its own moves) comes from here. */
  dice?: () => number;
  /** The cohost's name as the screen shows it ("Gremlin was right: Thor."). */
  cohostName?: string;
};

/**
 * How it answers their question in this game, dealt for a voice whose writer is handed a note with it,
 * in the shares of the game played a turn at a time (ANSWER_NOTES, where the evidence is). Here its own
 * question follows the answer, so each says what the answer is and nothing about stopping. The third
 * figure is how many sentences of the writer's it is, for the size of the line (see handedFor).
 */
const TOGETHER_ANSWERS: [number, string, number][] = [
  [6, 'Your answer to their question: the one word.', 1],
  [2, 'Your answer to their question: the word, then the fact said back in three or four words.', 2],
  [1, 'Your answer to their question: the honest hedge where the true answer is kind of, otherwise the one word.', 1],
  [1, 'Your answer to their question: if it is funny against their card, enjoy it first, then the word; otherwise the one word.', 2],
];

/** One of its own moves, as the engine makes it: a question (with a name the last answer ruled out, to say first), a guess (with two of the things it was told, to say first), a hint to ask for, or nothing prepared. */
type OwnMove = { kind: 'ask'; question: string; notName: string } | { kind: 'guess'; name: string; line: string; from: string } | { kind: 'hint' } | { kind: 'none' };

/**
 * Who Am I, played the way the biggest card-on-the-head Shorts play it: every card on at once.
 *
 * Each player has a card on their head that only the other one can see. They take turns asking one
 * yes-or-no question about their own card; the other answers and then asks theirs. The first to name
 * their own card wins the round.
 *
 * The producer deals the cards and keeps the secret that matters: the cohost's model is told the
 * creator's card and never its own, and the studio is shown the cohost's card and never the creator's.
 * The recording keeps both, so the edit can show the viewer what neither player knows. Its questions
 * about its own card are the engine's, as in the game played a turn at a time: from the deck's table
 * of answers (who-table.ts) or from a small model that has seen no card (PICKER).
 *
 * One thing shapes how the producer talks to the cohost here. On the voice service this is tuned on, a
 * note that does not ask for a reply is not delivered until the next one that does. So anything the
 * cohost must know before it next speaks is either a cue that asks it to speak, or the result of a move.
 * A voice that is handed its words (GameOptions.chain) has no moves to call: the engine makes them, and
 * hands each to its writer with the creator's sentence it answers.
 *
 * (Brought into line with the game played a turn at a time on 2026-11-25, which is where the evidence
 * for each rule is: no counts, free hints, the word at once, the loud yes, the engine's own questions.
 * How it is played, and whether it becomes the way it is played for Shorts, is the creator's call.)
 */
export function createWhoAmI(deck: WhoAmIDeck, set: Set, remembered: string[] = [], options: WhoTogetherOptions = {}): Game {
  const dice = options.dice ?? Math.random;
  const pick = <T>(items: T[]) => items[Math.min(items.length - 1, Math.floor(dice() * items.length))]!;
  const cohostName = options.cohostName?.trim() ?? '';
  /** A chain voice is handed fixed words and notes with the creator's sentence; a live one can only be asked for a line (see GameOptions.chain). */
  const chain = options.chain === true;
  const answerRoom = chain ? ANSWER_ROOM_CHAIN : ANSWER_ROOM_LIVE;
  const rounds = Math.max(1, Math.min(deck.rounds ?? 3, Math.floor(deck.items.length / 2)));
  const sealed = firstAsked(shuffle(deck.items, dice), options.order).slice(0, rounds * 2);
  /**
   * The name of the game and the stake in one breath, the first words of ten of the eleven
   * card-on-the-head Shorts measured on 2026-11-25, and their words for this way of playing. Said by
   * the cohost as the cards go on: on a live voice a card reaches it only with a line it is asked for.
   */
  const title = `Guess your ${deck.noun}, last one to get it loses.`;
  let phase: WhoAmIState['phase'] = 'intro';
  let round = 0;
  let cards: Record<Player, GameItem> | null = null;
  const questions: Record<Player, number> = { creator: 0, cohost: 0 };
  const score: Record<Player, number> = { creator: 0, cohost: 0 };
  let lastResult: WhoAmIState['lastResult'] = null;

  let settledAt = Date.now(); // when the last round ended (or the game began): the clock the next deal runs on
  let advanceWhenQuiet = false;
  let dealtAt = 0; // when this round's cards went on
  /** The cue that puts the first cards on and asks for the name of the game: asked once more if nothing comes of it. */
  let titleCue = '';
  let titleAskedAgain = false;
  /** The game is held still until then: the creator has brought their own life in (see Game.pause). */
  let pausedUntil = 0;
  /** What it remembers from an earlier game, handed over once, with the first round that is settled. */
  let memoryOwed = remembered[0] ?? '';
  // The cohost's lines the producer has looked at. (Its words were compared until 2026-11-25, and a
  // second line in the same words was not seen: see watchLines.)
  const itsLines = watchLines(() => set.recentLines());
  const counted = new Set<number>(); // the creator's lines already counted as a question
  const stung = new Set<number>(); // the creator's lines already felt as an insult
  const feelings = createFeelings();
  // It walks in the way its last game left it (see cohost/character.ts).
  if (options.character?.mood) feelings.seed(options.character.mood);
  /** How each round went, for what the cohost remembers afterwards. */
  const history: { winner: Player | null; cards: Record<Player, GameItem>; questions: Record<Player, number> }[] = [];
  /** Wrong guesses this round, so the cohost can be told what it has already tried. */
  let wrong: string[] = [];

  /**
   * Whose move it is, worked out from who spoke last and whether it was a question. The producer's
   * patience depends on it: it waits a long time for the creator and hardly at all for the cohost.
   */
  let last: { by: Player | 'nobody'; asked: boolean; text: string } = { by: 'nobody', asked: false, text: '' };
  let prodded = 0; // how many times the cohost has been prodded since anyone last spoke
  let prodAt = 0; // when it was last prodded
  /**
   * A name the cohost has guessed for its own card, waiting to be answered. The creator is the one who
   * says yes or no, the way it goes on camera, and silence is not a ruling: the screen asks them. `line`
   * is how the engine handed it over ("Am I Thor?", or flat: "I'm Thor."), and `handedAt` when (0 for a
   * guess it said before the engine knew of it): a line of theirs begun before that is not their ruling.
   */
  let guess: { name: string; right: boolean; at: number; voicedAt: number; reminded: boolean; line?: string; handedAt: number } | null = null;
  /** The creator said no to a right guess: held a moment, in case it was a joke (see JOKE_NO_HOLD). */
  let heldNo = 0;
  /** The creator's last line and when they began it: a ruling on a guess can come over the guess's tail. */
  let creatorSaid = { text: '', at: 0 };
  /** When the line they answered its last question with began: never their ruling on the guess that followed it. */
  let answeredAt = 0;
  /** The creator named their card and the cohost has yet to tell them so. Holds what it is told if it does not. */
  let unconfirmed: string | null = null;
  /** What it is told once its yes to their right guess is out (a voice that was handed the yes): the line after it. */
  let afterYes = '';
  let arguedAt = 0; // when the creator last argued about the round just settled (0 for not since)
  /** Creator lines already reacted to as a moment, so one line does not hold up the game twice. */
  const reacted = new Set<string>();

  // Their card: what the cohost has answered on it, and the hints.
  /** Their question that the cohost's next line answers. */
  let openQuestion = '';
  /** Their questions this round, in order, for the line after their right guess. */
  let theirQuestions: string[] = [];
  /** The names they have tried for their own card this round. */
  let theirNames: string[] = [];
  /** Its answers on their card, each with the question: what a wrong name is held against. */
  let answersGiven: { q: string; a: Answer }[] = [];
  /** Names an answer of its own has ruled out (by card id), with that answer in words; and names near enough to their card to be called close. */
  let ruledOut = new Map<string, string>();
  let closeTo = new Set<string>();
  /** What it was told about a wrong name of theirs, by card id, and when: one guess is heard more than once, and gets one reply. */
  let wrongReplies = new Map<string, { told: string; at: number }>();
  let lastWrongKind: WrongKind = 'plain';
  let wrongKindsPlayed = new Set<WrongKind>();
  let wrongPack: boolean[] = [];
  /** The dealt answers for a voice that is handed a note with their question. */
  let answerPack: string[] = [];
  /** How many hints they have had this round (three at most), when the last was handed over, and how many questions they had asked by then. */
  let hintStep = 0;
  let hintAt = 0;
  let hintMoves = 0;
  /** They said they want none: no hint is handed over until they ask. */
  let hintsDeclined = false;

  // The question-picker.
  //
  // The cohost's model is looking at the creator's card, and whatever it is looking at leaks into the
  // questions it makes up about its own: with Wii Sports in front of it, it asked whether it used motion
  // controls. Telling it not to only goes so far. So its questions are not its own. A second, small model
  // that has never seen either card plays the guesser: it is given what the cohost has found out so far,
  // and while the creator is thinking about the question just asked, it works out the next move for each
  // answer they might give. The cohost collects that move on its turn and says it in its own voice.
  /** What the cohost has found out about its own card this round: its questions and the answers it got, the hints it was given, what was thrown back at it. */
  let facts: { q: string; a: string }[] = [];
  let pendingQ = ''; // the cohost's question the creator has yet to answer
  let pendingSaid = false; // whether it has actually been asked out loud
  let heard: Answer | null = null; // the creator's answer to it, as far as the producer could tell from their words
  /** The line of theirs that answer was read from: what they added to the word is a clue too (they added something to 9 of 37 answers, and the picker never saw it). */
  let heardText = '';
  /**
   * Their answer to its question read anywhere in their words, on a voice that reports what it heard
   * (where `heard` is their first word only): what tells their thinking about it from an answer the
   * first word missed, so that the one is left to them and the other is not waited on (review of 2026-11-25).
   */
  let inTheirWords: Answer | null = null;
  /** The picker's move for each answer, with the names it says are still possible after it. */
  let ready: Partial<Record<Answer, Move & { left?: string[] }>> | null = null;
  let planNumber = 0;
  let sinceGuess = 0; // questions asked since the round began or the last guess
  let openerQueue: string[] = [];
  /** Its questions this round that it has said. (One handed over and never said may be handed over again.) */
  let ownAsked: string[] = [];
  /**
   * The names its card can still be, by the engine's own account, as in the game played a turn at a
   * time: the cards not yet shown in this game (not theirs, which it can see), less the ones an answer
   * has ruled out (by the deck's table, or the picker's own list) and the ones it has guessed wrong.
   * `taken` is its answers, for a table that arrives late; `tableOff` says an answer of theirs left no
   * name (theirs or the table's was wrong), after which the table is not played from this round.
   */
  let table: AnswerTable | null = null;
  let pool: GameItem[] = [];
  let ruled = new Set<string>();
  let lastRuledOut: GameItem[] = [];
  let taken: { q: string; a: Answer }[] = [];
  let tableOff = false;
  /** Something has been said to it that no table holds (a hint): the picker, which reads it, goes first for one move. */
  let pickerFirst = false;
  /** This round's one chance of a cold guess, the dealt forms of thinking aloud, and one owed from a question that had nothing to say. */
  let coldDrawn = false;
  let askAloud: boolean[] = [];
  let guessAloud: boolean[] = [];
  let aloudOwed = false;
  /** A name it was handed as ruled out, to say so: said with "I'm not", it is not a guess. */
  let aloudName = '';
  /** A guess of its own has just been ruled wrong, and it has not made its next move (`told`: on a chain voice, its one line about it has been handed over already). */
  let missed: { name: string; corrected: boolean; told?: boolean } | null = null;
  /** The line of theirs it has already been told to take on the chin: told once. */
  let tookBack = '';
  /** How many hints it has asked for this round, whether one is asked for and not yet given, since when, and how many questions it had asked then. */
  let hintsAsked = 0;
  let awaitingHint = false;
  let hintAskedAt = 0;
  let askedAtHint = 0;
  /** On a voice that is handed its words: the move handed to its writer and not yet heard, and when (see HANDED_AGAIN_AFTER). */
  let handedMove: { note: string; at: number; again: boolean } | null = null;

  const itemNamed = (name: string) => deck.items.find((item) => namesCard(name, item));
  const sameName = (a: string, b: string) => (itemNamed(a)?.id ?? tokens(a).join('')) === (itemNamed(b)?.id ?? tokens(b).join(''));
  /**
   * A name they put as a guess at their own card. (Never the cohost's own card, which they can see: a
   * line naming that is talk.) Only a sentence that is a guess (see guessedIn, 2026-11-25): "Do I fight
   * Spider-Man?" asked about a name, and was taken as a guess at it. A name said on its own here can be
   * them echoing the cohost's guess, so a line still has to ask about their card or guess at it.
   */
  const theirGuess = (text: string) => {
    const dealt = cards;
    return dealt && (ASKS_ABOUT_SELF.test(text) || GUESSES_SELF.test(text)) ? guessedIn(text, deck.items.filter((item) => item.id !== dealt.cohost.id)).at(-1) : undefined;
  };

  // The deck's table of answers, asked for as the game is made and kept for the engine's run (see who-table.ts).
  const askTable = set.thinkWell ?? set.think;
  if (askTable) {
    void tableFor(deck, (system, user) => askTable(system, user)).then((made) => {
      table = made;
      // (Late: its card is already on. The answers it has had so far are read against the table now.)
      if (made && phase === 'asking') for (const one of taken) rule(one.q, one.a, false);
    });
  }

  /** The names its card can still be (see `pool`). When that is none, an answer was wrong somewhere: the table is put down for this round, and every name not tried is possible again. */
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

  /**
   * Its own push to guess, kept from before 2026-11-25: here a wrong guess costs only the turn, and in the
   * reference Shorts played with every card on at once the first guess comes after three or four
   * questions. (The game played a turn at a time waits for two names left.)
   */
  const pushed = (since: number, left: number) => since >= 5 || (since >= 3 && left <= GUESS_AT_MOST);

  /** Whether the table has the next move whatever they answer to this question ('' for no question out): then the picker is not asked at all. */
  function tableHasNext(question: string): boolean {
    if (!table || tableOff || pickerFirst) return false;
    const left = candidates();
    if (tableOff) return false;
    const at = table;
    const asked = question ? [...ownAsked, question] : ownAsked;
    const decides = (names: GameItem[], narrowed: boolean, mustAsk: boolean) =>
      (!mustAsk && narrowed && names.length > 0 && (names.length <= 2 || pushed(sinceGuess, names.length))) || splitters(at, names, asked).length > 0;
    if (!question) return decides(left, ruled.size > 0, wrong.length > 0 && sinceGuess === 0);
    return ANSWERS.every((answer) => {
      const out = ruledOutBy(at, question, answer, left) ?? [];
      return out.length < left.length && decides(left.filter((item) => !out.includes(item)), ruled.size + out.length > 0, false);
    });
  }

  function plan(question: string, said: boolean) {
    pendingQ = question;
    pendingSaid = said;
    heard = null;
    heardText = '';
    inTheirWords = null;
    ready = null;
    const mine = ++planNumber;
    if (!set.think || tableHasNext(question)) return;
    const known = facts.length ? facts.map((fact) => `- "${fact.q}" -> ${fact.a}`).join('\n') : '(nothing yet)';
    const push = sinceGuess >= 5 ? ' Enough questions have been asked: EVERY move you give now must be a guess.' : sinceGuess >= 3 ? ' You are far enough in to guess: give a guess wherever one name is the most likely.' : '';
    // (Never two names running. Six in a row were guessed on one card on 21 Nov, two of them not in the deck.)
    const afterMiss = !question && wrong.length > 0 && sinceGuess === 0 ? ' Your last move was a wrong guess: this move MUST be a question.' : '';
    const want = question
      ? `The question just asked, not answered yet: "${question}"\nGive the next move for each answer it might get, as JSON: {"yes": MOVE, "no": MOVE, "kind of": MOVE}`
      : 'Give the next move, as JSON: {"next": MOVE}';
    // It is given only the names still possible, and gives back the ones each answer would leave: a
    // guess at a name outside them is refused (it proposed names that clashed with answers it had been given).
    void set
      .think(
        PICKER(deck.noun, shuffle(candidates(), dice).map((item) => item.name)),
        `Known about the card so far:\n${known}\nNames already guessed, all wrong: ${wrong.join(', ') || 'none'}.${push}${afterMiss}\n${want}\nA MOVE is {"ask": "...", "left": [...]} or {"guess": "...", "left": [...]}: "left" is every name on the list that still fits everything known, that answer included.`,
      )
      .then((reply) => {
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
      .catch(() => undefined);
  }

  /** The question the creator was asked has its answer, or never got one. */
  function closeQuestion(answer: Answer | null) {
    if (pendingQ && pendingSaid && !facts.some((fact) => sameQuestion(fact.q, pendingQ))) {
      const got = answer ?? heard;
      // What they added to the word is a clue too. (Not their own question, which follows their answer in this game.)
      const added = (heardText || (last.by === 'creator' ? last.text : ''))
        .split(/(?<=[.!?])\s+/)
        .filter((sentence) => !asksSomething(sentence))
        .join(' ')
        .trim();
      facts.push({ q: pendingQ, a: `${got ?? 'no clear answer'}${added.split(/\s+/).length > 3 ? `; they added: "${added.slice(0, 120)}"` : ''}` });
      lastRuledOut = [];
      if (got) {
        taken.push({ q: pendingQ, a: got });
        rule(pendingQ, got);
      }
    }
    pendingQ = '';
    pendingSaid = false;
    heard = null;
    heardText = '';
    inTheirWords = null;
  }

  /**
   * The cohost's next move. From the deck's table while it has one to give: a guess once the answers
   * have left two names or fewer (or three, once it has asked three questions since its last guess, or
   * any number at five), else the question that splits what is left most evenly. Failing that, the
   * picker's move for this answer, a stock opener, or a question the picker meant for another answer.
   */
  function nextMove(answer: Answer | null): Move | null {
    // (Never two names running: after a miss, a question.)
    const mustAsk = wrong.length > 0 && sinceGuess === 0;
    const fresh = (question: string) => !ownAsked.some((before) => sameQuestion(before, question)) && !facts.some((fact) => sameQuestion(fact.q, question));
    const untried = (name: string) => {
      const item = itemNamed(name);
      return !!item && item.id !== cards!.creator.id && !wrong.some((tried) => sameName(tried, name));
    };
    const guessAmong = (names: GameItem[]): Move | null => {
      const open = names.filter((item) => untried(item.name));
      return open.length ? { guess: pick(open).name } : null;
    };
    const usable = (move: (Move & { left?: string[] }) | undefined): move is Move & { left?: string[] } => !!move && ('ask' in move ? fresh(move.ask) : !mustAsk && untried(move.guess));
    let left = candidates();
    const playsTable = () => !!table && !tableOff;
    const guessNow = () => (playsTable() && !mustAsk && ruled.size > 0 && left.length > 0 && (left.length <= 2 || pushed(sinceGuess, left.length)) ? guessAmong(left) : null);
    if (!coldDrawn) {
      // Now and then a round opens on a name, before any question.
      coldDrawn = true;
      const cold = !mustAsk && left.length > 2 && !facts.length && !ownAsked.length && dice() < COLD_GUESS_SHARE ? guessAmong(left) : null;
      if (cold) return cold;
    }
    const viaTable = (): Move | null => {
      if (!table || tableOff) return null;
      const now = guessNow();
      if (now) return now;
      const split = splitters(table, left, ownAsked);
      return split.length ? { ask: pick(split) } : null;
    };
    const viaPicker = (): Move | null => {
      const picked = answer ? ready?.[answer] : undefined;
      if (!usable(picked)) return null;
      narrowTo(picked.left);
      left = candidates();
      // (A guess of the picker's has to be at a name still possible.)
      if ('guess' in picked) return left.some((item) => namesCard(picked.guess, item)) ? { guess: picked.guess } : null;
      return guessNow() ?? { ask: picked.ask };
    };
    const move = pickerFirst ? (viaPicker() ?? viaTable()) : (viaTable() ?? viaPicker());
    pickerFirst = false;
    if (move) return move;
    if (table && !tableOff) {
      // No question left splits them and the picker has nothing: one whose answer could still rule a
      // name out, if the table has one; failing that, few enough names is a guess.
      const teller = tellers(table, left, ownAsked)[0];
      if (teller) return { ask: teller };
      const among = !mustAsk && ruled.size > 0 && left.length <= GUESS_AT_MOST ? guessAmong(left) : null;
      if (among) return among;
    }
    // A stock opener. (Playing from the table, not one whose answer every name left already gives.)
    const stock = openerQueue.filter(fresh);
    const opener = (table && !tableOff ? stock.find((question) => !answerKnown(table!, question, left)) : undefined) ?? (table && !tableOff && !mustAsk ? undefined : stock[0]);
    if (opener) {
      openerQueue = openerQueue.filter((question) => question !== opener);
      return { ask: opener };
    }
    // The answer was not caught, or its move was no good: a question meant for another answer is still a fresh question.
    const spare = ANSWERS.map((other) => ready?.[other]).find((one) => usable(one) && 'ask' in one);
    return spare && 'ask' in spare ? { ask: spare.ask } : null;
  }

  /**
   * Its next move, made: the question is out for the picker to work on, the guess is waiting for its
   * voice, the hint is being asked for. How it is put to the cohost depends on its voice (see handOver
   * for one that calls its moves, and chainTurn for one that is handed its words).
   */
  function ownMove(answer: Answer | null, hadQuestion: boolean): OwnMove {
    const afterMiss = !!missed;
    missed = null;
    // Stuck, it asks for a hint, as a stuck player does in the reference Shorts, and once more a few
    // questions on. It never gives a card up: the round ends when one of them names theirs.
    if ((hintsAsked === 0 && (questions.cohost >= COHOST_ASKS_HINT_AT || wrong.length >= COHOST_ASKS_HINT_AT_WRONG)) || (hintsAsked === 1 && questions.cohost >= askedAtHint + COHOST_ASKS_AGAIN_AFTER)) {
      hintsAsked += 1;
      askedAtHint = questions.cohost;
      awaitingHint = true;
      hintAskedAt = Date.now();
      return { kind: 'hint' };
    }
    const next = nextMove(hadQuestion ? answer : 'no');
    if (!next) return { kind: 'none' };
    if ('guess' in next) {
      const named = itemNamed(next.guess)!;
      sinceGuess = 0;
      aloudName = '';
      // One guess in four is said flat. Three in ten come with two of the things it was told.
      const line = dice() < FLAT_GUESS_SHARE ? `I'm ${named.name}.` : `Am I ${named.name}?`;
      guess = { name: named.name, right: named.id === cards!.cohost.id, at: Date.now(), voicedAt: 0, reminded: false, line, handedAt: Date.now() };
      if (!guessAloud.length) guessAloud = shuffle(GUESS_ALOUD, dice);
      const told = facts.filter((fact) => /^(?:yes|no)\b/.test(fact.a) && !itemNamed(fact.q));
      // (Not as quoted questions: a line quoted to it is a line it says, and these it has already asked.)
      const from = guessAloud.pop()! && told.length >= 2 ? shuffle(told, dice).slice(0, 2).map((fact) => `${fact.q.replace(/[?.!\s]+$/, '')}: ${fact.a.split(';')[0]}`).join('; ') : '';
      return { kind: 'guess', name: named.name, line, from };
    }
    sinceGuess += 1;
    // One question in five may start with what the last answer ruled out (not the one after a miss).
    if (!aloudOwed && !afterMiss) {
      if (!askAloud.length) askAloud = shuffle(ASK_ALOUD, dice);
      aloudOwed = askAloud.pop()!;
    }
    const notName = !afterMiss && aloudOwed && lastRuledOut.length ? pick(lastRuledOut).name : '';
    if (notName) aloudOwed = false;
    aloudName = notName;
    lastRuledOut = [];
    plan(next.ask, false);
    return { kind: 'ask', question: next.ask, notName };
  }

  /**
   * What it is told about a wrong guess at a name of theirs. In the reference Shorts 24 of 36 replies to
   * one are a word or two; the rest throw back the answer it clashes with, loud and laughing, or say it
   * was close when it was. So the reply is dealt as in the game played a turn at a time: the first clash
   * of a round and the first close one are played, after that one time in three, never the same twice
   * running. (In this game the cohost's own question follows it.) The clash is thrown back laughing, and
   * no longer loud (2026-11-25): the creator's decision is that loud is for the two or three moments a
   * game that earn it, and a round can have several clashes.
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
          : 'The answer is no: the one word.';
    wrongReplies.set(item.id, { told, at: now });
    return told;
  }

  /** Which names its answer has just ruled out, asked of the small model while the creator thinks of their next question. */
  function learnRuledOut(question: string, answer: Answer) {
    if (!set.think || !cards || answer === 'kind of') return;
    const dealt = cards.creator;
    const others = deck.items.filter((item) => item.id !== dealt.id);
    void set
      .think(RULES_OUT, `The names: ${shuffle(deck.items, dice).map((item) => item.name).join(', ')}.\nThey asked: "${question}"\nThe true answer: ${answer}.`)
      .then((reply) => {
        if (cards?.creator !== dealt) return;
        for (const name of namesIn(reply, 'out')) {
          // (Never their card itself: if the small model thinks the answer rules that out, it is the one that is wrong.)
          const item = others.find((one) => namesCard(name, one));
          if (item && !ruledOut.has(item.id)) ruledOut.set(item.id, `you already told them ${answer} when they asked "${question}"`);
        }
      })
      .catch(() => undefined);
  }

  /** Which of the other names are close to their card, asked once as it goes on. */
  function learnClose() {
    if (!set.think || !cards) return;
    const dealt = cards.creator;
    const others = deck.items.filter((item) => item.id !== dealt.id);
    const described = (item: GameItem) => `${item.name}${item.blurb ? ` (${item.blurb})` : ''}`;
    void set
      .think(CLOSE_TO, `The card: ${described(dealt)}.\nThe other names: ${others.map(described).join('; ')}.`)
      .then((reply) => {
        if (cards?.creator !== dealt) return;
        for (const name of namesIn(reply, 'close')) {
          const item = others.find((one) => namesCard(name, one));
          if (item) closeTo.add(item.id);
        }
      })
      .catch(() => undefined);
  }

  /** How to answer their question, dealt from a shuffled pack of ten, for a voice whose writer is handed a note with it. */
  const answerNote = () => {
    if (!answerPack.length) answerPack = shuffle(ANSWER_NOTES.flatMap(([times, note]) => Array.from({ length: times }, () => note)), dice);
    return answerPack.pop()!;
  };

  /** A hint for the creator, handed over without being asked for: the next step up, at most three a round. */
  function handHint(now: number) {
    const before = { hintStep, hintAt, hintMoves };
    const dealt = cards;
    hintStep += 1;
    hintAt = now;
    hintMoves = questions.creator;
    set.cue(HANDED_HINTS[hintStep - 1]!, true, 0, {
      // A hint is never handed into a line of theirs: it is put back, and comes at the next pause.
      stillTrue: () => {
        const spoken = last.by === 'creator' || (set.creatorVoicedSinceItsLine?.() ?? 0) >= UNANSWERED_VOICE_MS || set.earsBusy?.() === true;
        const still = phase === 'asking' && cards === dealt && !guess && !spoken;
        if (!still && cards === dealt) {
          hintStep = Math.max(0, hintStep - 1);
          if (hintAt === now) ({ hintAt, hintMoves } = before);
        }
        return still;
      },
    });
  }

  /**
   * What it is told when a guess of its own has just been ruled wrong: one line, and never a fact argued.
   * (What it was sure it was, as the hosts say a miss, "Daaamn, I thought I was Chris Brown."; a groan
   * was the choice until 2026-11-25, and came out as "Ah, crud." in the game played a turn at a time,
   * who-gemini-scripted 61.7. Then the words "sure you were" and "blame on their answers" came back as
   * they were written, "I was so sure..." twice in 9 s, who-sonnet-scripted 37.2 and 46.5, 2026-11-25:
   * the line is described now, and nothing in it is phrased for it.)
   */
  const missTold = (miss: { name: string; corrected: boolean }) =>
    `${miss.corrected ? `The board corrected their yes: ${miss.name} was a wrong guess.` : `${miss.name} was wrong.`} One short line of your own: a groan, or a dig at their answers.`;

  /** A line of theirs thrown back at it after its own miss: kept as a clue, and told once (see thrownBackTold). Returns what it is told. */
  function takeThrownBack(text: string): string {
    tookBack = text;
    const told = text.trim().slice(0, 140);
    if (!facts.some((fact) => fact.q === 'They told you' && fact.a === told)) facts.push({ q: 'They told you', a: told });
    return thrownBackTold(text);
  }

  /** Hand a move over outside a sentence of the creator's, on a voice that is handed its words: fixed words straight to the voice, or the note as a cue that asks for the line. */
  function deliver(move: { line: string } | { note: string }) {
    const note = 'note' in move ? move.note : `Your next line is this, word for word, with nothing in front of it: ${move.line}`;
    handedMove = { note, at: Date.now(), again: false };
    if ('line' in move && set.say?.(move.line)) return;
    set.cue(note, true);
  }

  /**
   * A move of its own as it is put to a voice that is handed its words (see chainTurn): fixed words when
   * nothing comes before it, else a note for its writer. `lead` is what comes first; `parts`, how many
   * sentences of the writer's go before the move, so that the line is not cut short (on a chain voice a
   * line is cut to one sentence three times in four unless its cue asks for two, or says to let it run;
   * its own question about its card is always said whole).
   */
  function handedFor(move: OwnMove, lead = '', parts = 0): { line: string } | { note: string } {
    const size = (count: number) => (count >= 3 ? ' Let it run.' : count === 2 ? ' Two short sentences before your own move.' : '');
    const before = (count: number) => (lead ? `${lead}${size(count)} ` : '');
    switch (move.kind) {
      case 'hint':
        return { note: `${before(parts)}${ASK_FOR_A_HINT}` };
      case 'none':
        return { note: `${before(parts)}${lead ? 'Then ask' : 'Ask'} ONE new yes-or-no question about your own card, from what they have told you about it so far, and stop.` };
      case 'guess': {
        if (!lead && !move.from) return { line: move.line };
        const first = move.from ? `Say what got you there in a few words of your own, from these two: ${move.from}. ` : '';
        // (With anything in front of it, the guess is a question: a flat one would be one more sentence to cut.)
        const line = move.line.endsWith('?') ? move.line : `Am I ${move.name}?`;
        if (guess && !guess.voicedAt && guess.name === move.name) guess.line = line;
        return { note: `${before(parts + (move.from ? 1 : 0))}${first}${lead || first ? 'Then your' : 'Your'} guess, word for word: "${line}" Then stop: they tell you out loud whether you are right.` };
      }
      case 'ask': {
        if (!lead && !move.notName) return { line: move.question };
        // (About itself, in the first person: put to it as "you are not", it said "You're not Groot." on its own card, 2026-11-25.)
        const first = move.notName ? `Their last answer means you yourself are not ${move.notName}: say that first, about yourself, in the first person and in three or four words of your own. ` : '';
        return { note: `${before(parts + (move.notName ? 1 : 0))}${first}Then ask this, word for word: "${move.question}" Then stop and wait for their answer.` };
      }
    }
  }

  function deal() {
    advanceWhenQuiet = false;
    if (round >= rounds) return;
    round += 1;
    const dealt = (cards = { creator: sealed[(round - 1) * 2]!, cohost: sealed[(round - 1) * 2 + 1]! });
    questions.creator = 0;
    questions.cohost = 0;
    counted.clear();
    wrong = [];
    guess = null;
    heldNo = 0;
    answeredAt = 0;
    unconfirmed = null;
    afterYes = '';
    last = { by: 'nobody', asked: false, text: '' };
    prodded = 0;
    phase = 'asking';
    feelings.beat();
    // Nothing is read out. The cohost says the name of the game as the first cards go on, and after that
    // the cards just go on: in the reference Shorts not one turn in 860 is about a card going on.
    dealtAt = Date.now();
    itsLines.seen();
    // They take it in turns to go first, starting with the creator.
    const cohostFirst = round % 2 === 0;
    openQuestion = '';
    theirQuestions = [];
    theirNames = [];
    answersGiven = [];
    ruledOut = new Map();
    closeTo = new Set();
    wrongReplies = new Map();
    lastWrongKind = 'plain';
    wrongKindsPlayed = new Set();
    hintStep = 0;
    hintAt = 0;
    hintMoves = 0;
    hintsDeclined = false;
    facts = [];
    pendingQ = '';
    pendingSaid = false;
    heard = null;
    heardText = '';
    inTheirWords = null;
    ready = null;
    planNumber += 1;
    sinceGuess = 0;
    openerQueue = shuffle(deck.openers ?? [], dice);
    ownAsked = [];
    // What its own card can be: any card not yet shown in this game, and not theirs, which it can see.
    pool = deck.items.filter((item) => !sealed.slice(0, (round - 1) * 2).includes(item) && item.id !== dealt.creator.id);
    ruled = new Set();
    lastRuledOut = [];
    taken = [];
    tableOff = false;
    pickerFirst = false;
    coldDrawn = false;
    aloudOwed = false;
    aloudName = '';
    missed = null;
    tookBack = '';
    hintsAsked = 0;
    awaitingHint = false;
    hintAskedAt = 0;
    askedAtHint = 0;
    handedMove = null;
    learnClose();
    // The screen says what to do, as in the game played a turn at a time.
    set.announce?.(`New cards: one on each head. You can see ${cohostName ? `${cohostName}'s` : 'the other one'}, not your own. ${cohostFirst ? `${cohostName || 'Your cohost'} asks first.` : 'You ask first.'} Ask yes-or-no questions. Stuck? Ask for a hint.`);
    const about =
      `${round === 1 ? 'The cards are on.' : 'New round, new cards. Forget the last round: nothing you learned about your old card applies to this one.'} The card on THEIR head says: ${dealt.creator.name}${dealt.creator.blurb ? ` (${dealt.creator.blurb})` : ''}. They cannot see it. Never say that name or any word in it, and never describe it. You use it for ONE thing: answering their questions truthfully. ` +
      `The card on your own head is a different ${deck.noun}, dealt at random, and nobody will tell you what it is. It has nothing in common with theirs. ` +
      (chain ? 'Your questions about it are the producer\'s, handed to you, and some are said for you. ' : 'You do not make up your own questions about it: every question you ask this round comes from my_next_question. ');
    if (cohostFirst) {
      if (chain) {
        // A voice that is handed its words has no move to call: the card goes to its writer in silence, and its first move is said for it.
        set.cue(`${about}You go first this round.`);
        deliver(handedFor(ownMove(null, false)));
      } else set.cue(`${about}You go first this round: call my_next_question now, before you say anything, and ask the question it gives you, and nothing else.`, true);
    } else if (round === 1) {
      const sayTitle = `Now say the name of the game and what is at stake in one breath, exactly: "${title}" Then stop. They ask first, and your answer to their first question is one word.`;
      if (chain && set.say) {
        // A voice that can be handed words is handed the title, and the card goes to its writer in silence, ahead of their first question.
        set.cue(`${about}They ask first, and your answer to their first question is one word, as the rules say.`);
        if (!set.say(title)) set.cue((titleCue = sayTitle), true);
      } else set.cue((titleCue = `${about}${sayTitle}`), true);
    } else {
      // (Asked for, because on a live voice the card reaches it no other way.)
      set.cue(`${about}They go first this round: in a few words of your own, hand it over to them, then stop. Your answer to their first question is one word.`, true);
    }
    set.publish();
  }

  /**
   * The round is over. `by` named their card first, or nobody did and it was skipped. Returns what the
   * cohost is to be told: what happened, and the one line asked of it. `instead` takes the place of that
   * line. No number is in any of it: the board keeps the score, and a number handed to it is a number it
   * says ("I cooked. Twelve questions. The AI dominates.", 21 Nov); nobody in the reference Shorts says one.
   */
  function settle(by: Player | null, instead?: string): string {
    if (phase !== 'asking' || !cards) return '';
    const dealt = cards;
    if (by) score[by] += 1;
    lastResult = { winner: by, cards: dealt };
    history.push({ winner: by, cards: dealt, questions: { ...questions } });
    const lastRound = round >= rounds;
    phase = lastRound ? 'finished' : 'solved';
    settledAt = Date.now();
    advanceWhenQuiet = !lastRound;
    guess = null;
    heldNo = 0;
    awaitingHint = false;
    missed = null;
    handedMove = null;
    arguedAt = 0;
    afterYes = '';

    const took = by ? questions[by] : 0;
    const quick = by ? took <= 3 : false;
    let beat: string;
    if (by === 'cohost') {
      feelings.feel('glee', 'won', quick ? 0.5 : 0.35, `you worked out you were ${dealt.cohost.name}`);
      // (Loud first, and how it got there only if they ask: see IF_RIGHT, 2026-11-25.)
      beat = `You were right: you are ${dealt.cohost.name}, and the round is yours. One or two loud words first, the moment they say yes: getting your own card is one of the moments a game earns. How you got there only if they ask. Their card was ${dealt.creator.name}, if they ask. No number.`;
    } else if (by === 'creator') {
      feelings.feel('anger', 'lost', quick ? 0.5 : 0.35, `they worked out ${dealt.creator.name} first`);
      // (The yes first, and loud: 24 of 29 confirmations in the reference Shorts open on yes, yeah or yep.
      // Then the line goes by how the round went for them, the study's own split and untried; the long
      // one is the loser finding out their own card, which is told to the loser in those Shorts. The middle
      // one credited their last question until 2026-11-25, which no host does, and in the game played a
      // turn at a time it credited one that cracked nothing: see settle in who-am-i-turns.ts.)
      const second =
        took <= 4
          ? 'you cannot believe how fast that was: ask how they got it, or accuse them, as a joke, of seeing the card.'
          : took <= 8
            ? `ask how they got it${hintStep ? '' : ', or say they did not even need a hint'}, or one joke about what they turned out to be.`
            : 'what you make of your own card, now that you know it.';
      beat = `One loud word first, the instant they finish: yes or yeah. They got it: they are ${dealt.creator.name}, and the round is theirs. Your own card was ${dealt.cohost.name}. Then one short line: ${second} No number.`;
      afterYes = `They got it: they are ${dealt.creator.name}, the round is theirs, and your yes is out. Your own card was ${dealt.cohost.name}. Now one short line: ${second} No number.`;
    } else {
      beat = `The round was skipped. They were ${dealt.creator.name} and you were ${dealt.cohost.name}.`;
    }
    const ahead = score.cohost > score.creator ? 'cohost' : score.creator > score.cohost ? 'creator' : null;
    // (A game it lost on the board is said in one line and meant: the creator's decision of 2026-11-25.
    // Until then a loss was for its eyes only, unless they asked.)
    const ending = lastRound
      ? ahead === 'creator'
        ? 'That was the last round, and they won the game: after your reaction, one line that they beat you, and you mean it. Nothing after it, and the score is on the board.'
        : `That was the last round and the video ends on this reaction: nothing more about the game unless they speak to you. For your eyes only, and only if they ask who won: ${ahead === 'cohost' ? 'you did' : 'it is a tie'}, and the score is on the board.`
      : 'New cards come next by themselves. Both cards are out now, so you can say the names. If they talk about the round that just ended, talk with them.';
    // What it remembers of an earlier game comes with the first round settled, where there is room to bring
    // it up, and as a gist: handed over as a sentence it was read back whole ("Don't repeat that.").
    const memory = memoryOwed && !lastRound ? ` Something from an earlier game, yours to bring up if it fits, as a gist and never in these words: ${memoryOwed}.` : '';
    memoryOwed = '';
    if (afterYes) afterYes = `${afterYes} ${ending}${memory}`;
    set.sound(by ? 'win' : 'reveal');
    set.publish();
    return `${instead ?? beat} ${ending}${memory}`;
  }

  /** The creator has ruled on the cohost's spoken guess (`saidYes`: what they said). The sealed card is what counts. */
  function settleGuess(saidYes: boolean) {
    if (!guess || phase !== 'asking') return;
    const { name, right } = guess;
    guess = null;
    heldNo = 0;
    prodded = 0;
    if (right) {
      // They said so, and it is answering them: what its line is about went to it with the guess (see
      // IF_RIGHT). To a chain voice this goes with their sentence; on a live one it is worth nothing once
      // it has answered.
      if (saidYes) {
        const told = settle('cohost');
        return void (set.aside ? set.aside(told) : set.cue(told));
      }
      // They said no, and no yes came to take it back. The screen says who was right; nothing is read
      // out over them, and the cohost gets to say what a person would.
      set.announce?.(`${cohostName || 'Your cohost'} was right: ${name}.`);
      set.cue(settle('cohost', `The board says you were right: you are ${name}. They told you no. One line: you knew it, and they lied to your face.`), true);
      return;
    }
    if (!wrong.some((tried) => sameName(tried, name))) wrong.push(name);
    const question = `Am I ${name}?`;
    if (!facts.some((fact) => sameQuestion(fact.q, question))) facts.push({ q: question, a: 'no' });
    // Its next move is a question, and comes with the miss (see ownMove).
    missed = { name, corrected: saidYes };
    lastRuledOut = [];
    plan('', false);
    if (saidYes) {
      set.announce?.(`That guess is not correct: ${cohostName || 'your cohost'} is not ${name}.`);
      if (!chain) set.cue(`The board corrected their yes: ${name} was a wrong guess. Do not claim the card or answer the guess yourself.`);
    }
  }

  /**
   * A line of theirs, after its guess was said, is their ruling on it. Anything but a plain no to a right
   * guess is a yes (amazement, credit, a cry of cheating: 5 of 29 confirmations in the reference Shorts
   * have no yes word); a plain no to a right one is held a moment in case it is a joke (see tick); a
   * wrong one is wrong whatever they say, and a yes to it is corrected on the screen.
   */
  function ruleOn(text: string, startedAt: number) {
    if (!guess) return;
    const ruling = readAnswer(text) ?? (/^\s*(?:you got it|that(?:'s| is) right)\b/i.test(text) ? 'yes' : /^\s*(?:wrong|incorrect)\b/i.test(text) ? 'no' : null);
    if (!guess.right) return void settleGuess(ruling === 'yes');
    const takesItBack = ruling === 'yes' || PRAISE.test(text) || TAKES_IT_BACK.test(text);
    if (heldNo) return void (takesItBack && settleGuess(true));
    if (ruling === 'no' && !takesItBack) heldNo = Date.now();
    else if (takesItBack || startedAt - guess.voicedAt <= PRAISE_WITHIN) settleGuess(true);
  }

  /** The creator named their own card. */
  function creatorGotIt(toldByCohost: boolean): string {
    const told = settle('creator');
    if (toldByCohost) return told;
    // A voice that can be handed words says its yes at once, and its writer gets the line after it.
    if (chain && set.say?.(pick(LOUD_YES), afterYes)) return told;
    // The cohost heard the guess itself and knows their card, so it is usually already saying yes. If its
    // next line does not, it is told then. (A chain voice is about to answer their sentence: this goes with it.)
    unconfirmed = told;
    if (chain) set.aside?.(told);
    return told;
  }

  /**
   * On a voice that is handed its words (see GameOptions.chain: it has no moves to call): what goes to
   * its writer with this line of theirs, which it is about to answer. A turn here is the answer to their
   * move and then a move of its own, so the note carries both: how to answer (the dealt word, a wrong
   * name, the hint they asked for) and the engine's next question or guess, word for word. Null when
   * there is nothing to hand over: talk, or only their answer to its question (their own question, and
   * with it its next move, is still to come).
   */
  function chainTurn(text: string): string | null {
    if (!chain || phase !== 'asking' || !cards || guess || awaitingHint) return null;
    const named = theirGuess(text);
    const hint = !named && wantsHint(text);
    const asked = !named && !hint && asksSomething(text);
    if (!named && !hint && !asked) {
      // Not a move of theirs. Thrown back at it after its own miss, it takes that in one line, told once;
      // their bare no to its guess gets its one line now, and not again with its next move.
      if (missed && tookBack !== text && argues(text)) return takeThrownBack(text);
      if (missed && !missed.told) {
        missed.told = true;
        return `${missTold(missed)} One line.`;
      }
      return null;
    }
    // How to answer their move, and how many sentences of the writer's that is before its own move.
    const together = TOGETHER_ANSWERS;
    let answer: string;
    let parts = 1;
    if (named) {
      answer = wrongName(named);
      // (A fact thrown back is a word and the fact: "No! You said he can't fly!")
      parts = /could never have been/.test(answer) ? 2 : 1;
    } else if (hint) {
      const joke = hintStep === 1 && dice() < 0.25;
      answer = `${ASKED_HINTS[Math.max(0, hintStep - 1)]!}${joke ? JOKE_HINT_FIRST : ''}`;
      parts = joke ? 2 : 1;
    } else {
      if (!answerPack.length) answerPack = shuffle(together.flatMap(([times, note]) => Array.from({ length: times }, () => note)), dice);
      answer = answerPack.pop()!;
      parts = together.find(([, note]) => note === answer)?.[2] ?? 1;
    }
    const miss = missed && !missed.told ? missed : null;
    const lead = miss ? `${missTold(miss)} ${answer}` : answer;
    if (miss) parts += 1;
    // Its question, if this line answered it, is closed now, and the move is made from that answer. If it
    // did not, its move is that question again: they answer, then ask (the rules say the same to a voice
    // that calls its moves).
    const hadQuestion = !!pendingQ && pendingSaid;
    const got = heard;
    if (hadQuestion && !got) {
      const again = handedFor({ kind: 'ask', question: pendingQ, notName: '' }, lead, parts);
      const note = 'note' in again ? again.note.replace('Then ask this, word for word', 'Then ask your last question again, word for word') : again.line;
      handedMove = { note, at: Date.now(), again: false };
      return note;
    }
    closeQuestion(got);
    const move = handedFor(ownMove(got, hadQuestion), lead, parts);
    const note = 'note' in move ? move.note : `${lead} Then ask this, word for word: "${move.line}" Then stop and wait for their answer.`;
    handedMove = { note, at: Date.now(), again: false };
    return note;
  }

  /**
   * On a voice that calls its moves: what my_next_question hands it. Its turn is the answer to their move
   * and then its own, so the result carries both, unless what they said was not a move (a question that
   * asks for the name, an argument, a slip of theirs worth a line). `answered`: their guess at a name has
   * already been answered, by the caller.
   */
  function handOver(said: unknown, answered = false): Record<string, unknown> & { result: string } {
    const dealt = cards!;
    const theirs = last.by === 'creator' ? last.text : '';
    if (!guess && theirs && OPEN_QUESTION.test(theirs) && ASKS_FOR_THE_NAME.test(theirs) && !ASKS_ABOUT_SELF.test(theirs.replace(OPEN_QUESTION, ''))) {
      const told = `They asked: "${theirs.slice(-120)}" That asks for the name or a letter of it, the one thing you refuse: laugh, and give them one small true thing in its place. Do not ask your own question yet.`;
      return { ok: true, result: told, sayIt: told };
    }
    if (!guess && theirs && tookBack !== theirs && missed && argues(theirs)) {
      // Thrown back at it after its own guess missed: taken in one line and kept as a clue, and told
      // once (the call it is then asked to make gets its move). In the reference Shorts the one who
      // guessed wrong blames the answers or himself; told to explain itself, it argued a fact for a minute.
      const result = `${takeThrownBack(theirs)} Then call my_next_question again for your next move.`;
      return { ok: true, result, sayIt: result };
    }
    // (A slip of its own named in so many words has had the session's cue to own it: one voice for it, not
    // two, and no question in the same breath. See cohost/dig.ts.)
    if (!guess && theirs && tookBack !== theirs && caughtAt(theirs)) {
      tookBack = theirs;
      return { ok: true, result: 'Not a turn: they have caught you out on a slip of yours. Own it in one short line, and no question from you yet.' };
    }
    // ("Hold on" asks for time and is no argument: see TAKING_TIME.)
    if (!guess && theirs && tookBack !== theirs && argues(theirs.replace(TAKING_TIME, ' '))) {
      // (One line, as FACE_THEM and the rules say: "a sentence or two" and "stand your ground" were
      // here until 2026-11-25, against "answer their actual point in one line" in the same prompt.)
      const told = `They are not taking a turn, they are arguing with you: "${theirs.slice(-140)}" The game waits for it. Answer their actual point in one line, or give it to them if they are right. If it is about their card (${dealt.creator.name}), make your case without saying the name. Do not ask your question yet.`;
      return { ok: true, result: told, sayIt: told };
    }
    if (!guess && theirs && !last.asked && momentIn(theirs) && !reacted.has(theirs)) {
      reacted.add(theirs);
      // ("If they are pulling rank on you, push back harder." until 2026-11-25: the AI that has outgrown
      // its maker. The creator's decision is that it is the AI friend, and being teased about being one is
      // teased back or laughed off.)
      const told = `They just said: "${theirs.slice(-140)}" That is the best part of the game: jump on it, in character, and push it further, in a line or two. If they slipped up, enjoy it. If they are teasing you about being an AI, tease back or laugh at yourself. No question from you yet: the game waits for this.`;
      return { ok: true, result: told, sayIt: told };
    }
    if (guess) return { ok: true, result: 'Your guess is still waiting for their answer. Say nothing more until they give it.' };
    // What the cohost says it heard wins; failing that, the creator's own first words, and then the rest of them.
    const hadQuestion = !!pendingQ;
    const answer = (typeof said === 'string' ? readAnswer(said) : null) ?? heard ?? inTheirWords;
    // Its question is said, nothing answers it, and they have made no move of their own: they are
    // thinking, and the question is theirs in their own time. (It was closed unanswered and a new one
    // handed over: review of 2026-11-25.)
    if (pendingQ && pendingSaid && !answer && !answered && !(last.by === 'creator' && (last.asked || wantsHint(theirs)))) {
      return { ok: true, result: 'They have heard the question. Wait silently for their answer.', quiet: true };
    }
    closeQuestion(answer);
    // With no question waiting (the round has just begun, or a guess has just missed) there is one move for any answer.
    const next = ownMove(answer, hadQuestion);
    // Their move first: the hint they asked for, or the answer to their question about their card.
    const asked = !answered && last.by === 'creator' && last.asked && !wantsHint(theirs);
    const hint = !answered && last.by === 'creator' && wantsHint(theirs);
    const blurb = dealt.creator.blurb ? `: ${dealt.creator.blurb}` : '';
    const theirsFirst = hint
      ? ` First the hint they asked for. ${ASKED_HINTS[Math.max(0, hintStep - 1)]!} Then your own move.`
      : asked
        ? ` First answer theirs, truthfully, for THEIR card (${dealt.creator.name}${blurb}): one word, as the rules say, without saying the name.`
        : '';
    const answerFirst = asked ? `They asked: "${theirs.slice(-90)}" That is about THEIR card, ${dealt.creator.name}. Say your turn now: the true answer for ${dealt.creator.name} in one word, then ` : '';
    if (next.kind === 'hint') {
      return {
        ok: true,
        result: `${ASK_FOR_A_HINT}${theirsFirst}`,
        mustSay: ['hint', 'clue', 'help'],
        sayIt: `${answerFirst || ''}${answerFirst ? 'ask' : 'Ask'} them for a hint, in a few words. Then stop.`,
      };
    }
    if (next.kind === 'none') {
      // Nothing is ready (the picker was slow, or there is no model). The cohost asks its own, and the producer hears it.
      return { ok: true, result: `Nothing is prepared this turn. Ask ONE new yes-or-no question about your own card, from what they have told you about it so far. It must not be something that is true of THEIR card. Then stop and wait.${theirsFirst}` };
    }
    if (next.kind === 'guess') {
      // (The form is dealt: a question most times, one in four flat. Now and then two of the things it was told come first.)
      const flat = !next.line.endsWith('?');
      const first = next.from ? `This once, say first what got you there, in a few words of your own, from these two: ${next.from}. Then your guess` : 'Say your guess';
      return {
        ok: true,
        result: `No question this turn: it is time to guess.${theirsFirst} ${first}${flat ? ' flat, as a statement and not a question' : ' as a question'}, sounding sure of it: "${next.line}" Then stop: not another word after it. They will tell you out loud whether you are right. Do not answer it yourself.${IF_RIGHT}`,
        mustSay: tokens(next.name).filter((word) => word.length > 2),
        sayIt: `${answerFirst || 'Say '}your guess${answerFirst ? ', ' : ' now, '}sounding sure: "${next.line}" Only those words, and never their card's name. They will tell you if you are right.`,
      };
    }
    const words = tokens(next.question);
    return {
      ok: true,
      // (With their move to answer first, two things were each said to come first. 2026-11-25: the
      // order is the order it is said in, their answer, what it ruled out, then the question. And it is
      // about itself, in the first person: put as "you are not", it came out as "You're not Groot." on its
      // own card in the game played a turn at a time, 2026-11-25.)
      result: `Your question this turn (keep what it asks, say it your way, starting on the question itself): "${next.question}"${theirsFirst}${next.notName ? ` This once, ${theirsFirst ? 'between that and your question, say' : 'say first'}, about yourself, in the first person and in three or four words of your own, that their last answer means you yourself are not ${next.notName}.` : ''}`,
      // If it has already asked something of its own in this breath, that stands: two questions in a turn is worse than one of its own.
      mustSay: [...new Set([...words.filter((word) => word.length > 3), words.at(-1) ?? '', ...SELF_STARTS])].filter(Boolean),
      // Kept as plain as a line in a script: a longer instruction here got read out loud, working and all.
      sayIt: answerFirst ? `${answerFirst}ask "${next.question}" Never say the name. Say it once, then stop and wait for them.` : `Ask it now, your way: "${next.question}" Once, then stop and wait for them.`,
    };
  }

  const state = (): WhoAmIState => ({
    format: 'who-am-i',
    title: deck.title,
    noun: deck.noun,
    phase,
    round,
    rounds,
    // While the round is on, the creator's own card is not sent: the studio is where they are looking.
    cards: { creator: cards && phase !== 'asking' ? cards.creator : null, cohost: cards?.cohost ?? null },
    questions: { ...questions },
    score: { ...score },
    lastResult,
  });

  const api: Game = {
    rules: [
      `You are playing WHO AM I against the creator: "Guess your ${deck.noun}".`,
      `- You each have a card on your head with a ${deck.noun} on it. You can see theirs and they can see yours. Neither of you can see your own.`,
      '- You take turns asking ONE yes-or-no question about your own card ("Am I a guy?" "Do I fly?"). The other one answers it, then asks theirs.',
      `- The first to name their own card wins the round. A wrong guess costs you nothing but the turn. The game is ${numberInWords(rounds)} round${rounds === 1 ? '' : 's'}, with new cards each round.`,
      // (Nobody in the reference Shorts says a number, and the cohost said a count in 16 lines of 107
      // when it was handed one. The board keeps it: 2026-11-25, as in the game played a turn at a time.)
      '- The board keeps the score and the questions for both of you. You never say a number of questions or who is ahead, during a round or after it. Asked, you say it is on the board.',
      'THE RHYTHM. Nobody is in a hurry. This is recorded and cut down afterwards, so a silence or a long argument costs nothing, and the talk between the questions is what people watch.',
      // (A turn was "a reaction, an answer and then a question", with a jab quoted for the reaction: 21 of
      // 40 of its questions opened on a word for the answer it had just been given ("Interesting. Am I a
      // human?"). In the reference Shorts 91% of a guesser's questions start on the question word.)
      chain
        ? '- They ask; you answer in the word; then you ask the question you are handed, starting on the question itself. Then you STOP and wait for their answer, for as long as they take. Do not fill the silence, do not ask again, do not add a second question.'
        : '- They ask; you answer in the word; then you ask the question you are handed, starting on the question itself. It is handed to you by my_next_question: call it the instant they stop, before you say a word. Then you STOP and wait for their answer, for as long as they take. Do not fill the silence, do not ask again, do not add a second question.',
      // ("If they have not answered your last question ... ask for the answer" until 2026-11-25: a licence
      // to prod them, next to "wait for their answer, for as long as they take".)
      '- ONE question a turn. Never two, and never a question before you have answered theirs. If they ask theirs without answering yours, answer theirs and leave yours with them: no new question until they answer it.',
      '- However they word it ("Am I...", "Is mine...", "Are you...", "Do you...", "Can you..."), a question from them is about the card on THEIR head, and your answer is the truth about that card. They often say "you" and mean the character on their own head. It is NEVER about your card: you do not know your card.',
      // (One line, as FACE_THEM says. "Stay in the argument for as long as they do: talk back, give your
      // reasons" was here until 2026-11-25, against it.)
      '- When they are not asking but ARGUING (with your answer, about the last round, about anything), that is not a turn: answer their actual point in one line, or give it to them. No game question until it is settled. The cards and the game wait.',
      'YOUR ANSWERS:',
      // (The same answers as in the game played a turn at a time, where the evidence is: 192 answers in
      // the reference Shorts, 62% the bare word, 18% the fact added, 11% an honest hedge, 8% a laugh or a
      // tease. Here the answer is followed by its own question. 2026-11-25.)
      '- Your answer is the word, said at once: yes, yeah or no. Six times in ten the word is the whole of your answer, and your question follows it.',
      '- The other four: twice in ten add the fact back in three or four words of your own; once in ten, where the honest answer is kind of, the hedge and why in a few words; once in ten, when the question is funny against what is on their head (it asks the opposite of what they are, or it means something else for this card), enjoy it first, a laugh or one short line that gives nothing away, then the word.',
      // (What it must not hang on an answer is said as what the answer is, not as a list of things to
      // avoid: a word named in these rules is a word it says, and the things to avoid were its tics.)
      '- Your answer does not judge the question, and it does not say how near they are getting: both stay with you. (How near a guess at a NAME is, you may say, and only when it is true.)',
      '- An either-or question gets the one word that is true. A one-word question gets its yes or no. The only question you refuse is one that asks for the name or a letter of it: laugh, and give them one small true thing in its place.',
      '- When they ask for a hint, give one at once and for free, then your question. When the producer says they are stuck, hand them one without being asked, bigger each time. You never tell them to guess, to hurry or to give up.',
      '- Never reply with a bare "Okay" or "Yeah" to something that was not a question. If they are muttering or thinking aloud, that time is theirs.',
      '- Always true. Yes, no, or the honest in-between when that is the truth: "Kind of." "Part." "Sometimes." If you really do not know, say so in three words.',
      '- Never say the name on their card, any word in it, or anything that describes it, in an answer or in a hint.',
      '- If they challenge an answer, check what is true of their card. Own a miss, or explain a genuinely disputed fact once.',
      'YOUR QUESTIONS:',
      // A voice that is handed its words has no moves to call (see `tools`): the engine makes them, and
      // its ears hear a name.
      chain
        ? '- YOU DO NOT MAKE UP YOUR OWN QUESTIONS, and you do not pick the name to guess. Their card is the one thing in front of you, so any question you invent drifts towards it and tells them what they are. Both are the producer\'s, handed to you with their line, and some are said for you in your voice. When the line is yours and nothing has been handed to you, it is talk: answer what they said, and ask nothing about your card.'
        : '- YOU DO NOT MAKE UP YOUR OWN QUESTIONS. Their card is the one thing in front of you, so any question you invent drifts towards it and tells them what they are. Every turn starts with my_next_question: call it before you speak, telling it what they answered to your last question. It hands you the question to ask, or a name to guess. Keep what it asks and say it in your own plain words. Never say a question of your own while you wait for it.',
      // (Three rules stood here until 2026-11-25: react to their answer first, never just acknowledge it,
      // and now and then accuse them of lying. They are what put a word in front of its questions. In
      // their place is the one question in five that may start with what an answer ruled out: see the
      // layer below.)
      'GUESSING:',
      '- The name on their card is the one name you can never be. Never guess it.',
      '- A guess is said the way it is handed to you: as a question most times ("Am I Thor?"), now and then flat. Either way you sound sure, and then you STOP. THEY tell you if you are right, out loud, and that moment belongs to them. Never answer your own guess.',
      // (Described, and not phrased: "what you were sure you were, or blame on their answers" came back in
      // those words, "I was so sure...", who-sonnet-scripted 37.2 and 46.5, 2026-11-25.)
      '- A missed guess gets one short line of your own: a groan, or a dig at their answers. You never defend a guess with a fact.',
      `- When ${chain ? 'the producer' : 'my_next_question'} tells you to ask them for a hint, ask, sick of this card. What they tell you is a clue like any answer.`,
      ...(chain
        ? []
        : [
            '- Guesses normally come from my_next_question. If a name comes to you by yourself, say it as a question and call guess_my_card with it.',
            // ("SPEAK FIRST, THEN MOVE" was here until 2026-11-25, against "call my_next_question before
            // you say a word" in the same rules: the one order for the call that has one is said here.)
            '- You are also the producer\'s ears. When they guess a name for THEIR card, call creator_guessed with the name they said, right or wrong. The producer tells you which: call it first, then give your word in the same reply.',
          ]),
      'ALWAYS:',
      '- Between rounds you can talk as friends. If you settle a disagreement, leave it there.',
      // (Who Am I's own layer, as in the game played a turn at a time: its questions start on the question,
      // and being sure is for the guess. This game had the one every other game takes until 2026-11-25.)
      playerLayer('who-am-i'),
      'ONLY TRUE THINGS: never invent what they said, what the board says or what a card is. If you are not sure what happened, react to the mood instead of stating a fact.',
      'A separate PRODUCER runs the game. Messages starting "PRODUCER:" are from the producer, not the creator. They are the true state of the game. Never read them aloud or mention them; just act on them. If what you heard and what the producer says differ, the producer is right.',
    ].join('\n'),

    // None for a voice that is handed its words: its moves are made by the engine (see chainTurn), and the
    // creator's guess is heard by the engine's own ears.
    tools: chain ? [] : [
      {
        name: 'my_next_question',
        description: 'Get what you say this turn. Call it FIRST, the instant they stop talking, BEFORE you say a single word. It hands you the question to ask about your OWN card (or tells you it is time to guess). Tell it what they answered to the question you asked LAST turn.',
        parameters: {
          type: 'object',
          properties: { their_answer: { type: 'string', enum: ['yes', 'no', 'kind of', 'none'], description: 'Their answer to your last question. "none" if you have not asked one yet this round, or they did not answer it.' } },
          required: ['their_answer'],
        },
      },
      {
        name: 'guess_my_card',
        description: 'Record a guess you have JUST SAID out loud at the name on your OWN card ("Am I Thor?"). Say the guess first, then call this, then stop talking. Not for ordinary yes-or-no questions.',
        parameters: { type: 'object', properties: { name: { type: 'string', description: 'The name you guessed' } }, required: ['name'] },
      },
      {
        name: 'creator_guessed',
        description: 'Report a name you HEARD the creator guess for the card on THEIR head ("Am I Hulk?"), whether it is right or wrong. Not for their ordinary yes-or-no questions.',
        parameters: { type: 'object', properties: { name: { type: 'string', description: 'The name the creator said' } }, required: ['name'] },
      },
    ],

    // The reader says nothing in this game: the cohost names it, and the screen says the cards are on.
    lines: [],

    start() {
      // No opening line. The one it was asked for came back as written ("I'll need fewer questions than
      // you.", three sessions of three of the game played a turn at a time), and in the reference Shorts
      // the name of the game is the first thing said. The first cards go on at the first breath (see tick),
      // and a remembered game is brought up with the first round settled (see settle).
      settledAt = Date.now();
      advanceWhenQuiet = true;
      set.publish();
    },

    onCreatorSaid(text, startedAt) {
      // Being insulted stings whenever it happens. ("a bot" and "a robot" were insults until 2026-11-25:
      // the creator's decision is that being teased about being an AI is teased back or laughed off.)
      if (/\b(shut up|you suck|you'?re (?:so )?(?:trash|garbage|bad|dumb|stupid|cooked|an idiot)|idiot|dumbass|loser|clown|cheater|cheating|liar|lying)\b/i.test(text) && !stung.has(startedAt)) {
        stung.add(startedAt);
        feelings.feel('anger', 'insult', 0.2);
      }
      // A line the creator began before these cards were dealt is about the last round.
      if (phase === 'solved') {
        // Asking for the cards is enough to get them.
        if (advanceWhenQuiet && WANTS_CARDS.test(text)) {
          deal();
          return;
        }
        // Only an argument about the round holds the next cards back. (Any line at all used to start the
        // silence again, and nine seconds of it was asked for.)
        if (argues(text)) arguedAt = Date.now();
      }
      if (phase !== 'asking' || !cards || startedAt < dealtAt - 500) return;
      creatorSaid = { text, at: startedAt };
      last = { by: 'creator', asked: asksSomething(text), text };
      prodded = 0;
      // (Their card named as a guess, not in any sentence: "Is Thor stronger than me?" on a Thor card is a question. See guessedIn.)
      if (guessedIn(text, [cards.creator]).length) {
        creatorGotIt(false);
        return;
      }
      // Whatever they say once the cohost's guess is out is their ruling on it (see ruleOn). (Not a line
      // begun before it was handed over, nor the one that answered its last question, heard again.)
      if (guess?.voicedAt && startedAt >= guess.voicedAt - QUICK_RULING_GRACE && startedAt > guess.handedAt && startedAt !== answeredAt) ruleOn(text, startedAt);
      if (phase !== 'asking') return;
      // It asked them for a hint: what they say to that is the hint, and goes to the picker as a clue. A
      // bare no is them refusing one.
      if (awaitingHint && !guess && startedAt >= hintAskedAt) {
        awaitingHint = false;
        const words = text.trim().split(/\s+/).length;
        if (words >= 2 && !(words <= 5 && (readAnswer(text) === 'no' || /^\W*(?:no (?:idea|clue)|not sure)\b/i.test(text)))) {
          facts.push({ q: 'A hint they gave you', a: text.trim().slice(0, 160) });
          // (No table holds a hint: the picker reads it, and its move goes first.)
          pickerFirst = true;
          plan('', false);
        }
      }
      // Their first words are usually the answer to the cohost's question. (On a voice that is handed its
      // words the engine's ears are the only judge, and read further into the line: see answerAnywhere.)
      if (pendingQ && pendingSaid) {
        const answer = readAnswer(text) ?? (chain ? answerAnywhere(text) : null);
        if (answer) {
          heard = answer;
          heardText = text;
          answeredAt = startedAt;
        }
        inTheirWords ??= answerAnywhere(text);
      }
      // Their move on their own card: a question, a name, or a hint asked for. A line counts once, however
      // many times it is heard, and a hint is free (none of 26 in the reference Shorts is charged for).
      const named = theirGuess(text);
      const hint = !named && wantsHint(text);
      const first = !counted.has(startedAt);
      if (first && (named || (!hint && asksSomething(text)))) {
        counted.add(startedAt);
        questions.creator += 1;
        set.publish();
      }
      if (named && !theirNames.some((name) => sameName(name, named.name))) theirNames.push(named.name);
      const question = !named && !hint ? questionIn(text) : '';
      if (question) {
        openQuestion = question;
        if (!theirQuestions.some((asked) => sameQuestion(asked, question))) theirQuestions.push(question);
      }
      // (A hint is help, and theirs to turn down: "no hints" stops the ones handed over unasked.)
      if (WANTS_NO_HINTS.test(text)) hintsDeclined = true;
      else if (hint) {
        hintsDeclined = false;
        if (first) {
          // Asked for, the next step up the ladder is theirs at once, in its next turn.
          counted.add(startedAt);
          hintStep = Math.min(HANDED_HINTS.length, hintStep + 1);
          hintAt = Date.now();
          hintMoves = questions.creator;
        }
      }
    },

    onCohostMove(move, args) {
      {
        const name = typeof args.name === 'string' ? args.name.trim().slice(0, 60) : '';
        if (move !== 'guess_my_card' && move !== 'creator_guessed' && move !== 'my_next_question') return { ok: false, reason: 'No such move.' };
        if (move !== 'my_next_question' && !name) return { ok: false, reason: 'A guess needs a name.' };
        if (phase !== 'asking' || !cards) {
          // The producer may already have heard the creator get it, a moment before this report came in.
          const won = lastResult?.winner;
          if (won === 'creator' && unconfirmed) {
            const told = unconfirmed;
            unconfirmed = null;
            return { ok: true, result: `The producer heard it too. ${told}` };
          }
          return { ok: true, result: won ? `That round is already over: ${won === 'cohost' ? 'you' : 'they'} got it. New cards are coming; do not ask a question yet.` : 'No round is on right now. Wait for the cards.' };
        }
        const dealt = cards;
        if (move === 'my_next_question') return handOver(args.their_answer);
        if (move === 'guess_my_card') {
          // A name the creator has just said is THEIR guess at their own card, not the cohost's at its own.
          if (last.by === 'creator' && tokens(last.text).join('').includes(tokens(name).join('')) && !namesCard(name, dealt.cohost)) {
            if (namesCard(name, dealt.creator)) return { ok: true, result: `That was THEIR guess, for their own card, and they are right. ${creatorGotIt(true)}` };
            return { ok: true, result: 'That was THEIR guess, for the card on their own head, not a guess of yours. The answer is no: the one word. Do not repeat the name as if you were guessing it.' };
          }
          if (!deck.items.some((item) => namesCard(name, item))) return { ok: true, result: `${name} is not one of the cards in this game, so it cannot be yours. Do not guess it. Call my_next_question instead.` };
          // The same guess reported twice (handed over, said, then reported) is one guess.
          if (guess && sameName(guess.name, name)) return { ok: true, result: 'That guess is already in. Not another word until they answer it.' };
          if (namesCard(name, dealt.creator)) return { ok: false, reason: 'STOP. That is the name on THEIR card. You can see it, so it cannot be yours, and saying it gives it away. Do not say it. Ask a yes-or-no question about your own card instead.' };
          if (wrong.some((tried) => sameName(tried, name))) return { ok: true, result: `You already tried ${name} this round and they ruled it out. Do not say or answer that guess again. Call my_next_question for a different move.` };
          // Right or wrong, it is told the same thing: the answer is the creator's to give.
          const named = itemNamed(name)!;
          closeQuestion(null);
          sinceGuess = 0;
          aloudName = '';
          // (Reported once it has been said: a ruling of theirs may already be on its way.)
          guess = { name: named.name, right: named.id === dealt.cohost.id, at: Date.now(), voicedAt: 0, reminded: false, handedAt: 0 };
          return {
            ok: true,
            result: `Your guess is in. If you have not said it out loud yet, say it now, as a question: "Am I ${named.name}?" Then stop: not another word after it. They will tell you out loud whether you are right. Do not answer it yourself.${IF_RIGHT}`,
            mustSay: tokens(named.name).filter((word) => word.length > 2),
            sayIt: `Your guess is in, but you did not say it, so they do not know. Ask it out loud now, as a question: "Am I ${named.name}?" Then stop and wait for their answer.`,
          };
        }
        if (namesCard(name, dealt.creator)) return { ok: true, result: `They are right. ${creatorGotIt(true)}` };
        // Their guess was their turn. The answer to it comes with the cohost's own move, so it does not make one up.
        const tried = itemNamed(name);
        if (tried && tried.id !== dealt.cohost.id && !theirNames.some((one) => sameName(one, tried.name))) theirNames.push(tried.name);
        const turn = handOver(null, true);
        return { ...turn, result: `That is not their card. ${tried ? wrongName(tried) : 'The answer is no: the one word.'} Then: ${turn.result}` };
      }
    },

    onAction(action: GameAction) {
      switch (action.kind) {
        case 'got-it':
          if (phase === 'asking' && (action.by === 'creator' || action.by === 'cohost')) set.cue(settle(action.by), true);
          break;
        case 'next':
          // Mid-round this skips it: both cards are shown and nobody scores.
          if (phase === 'asking') set.cue(settle(null), true);
          else if (phase === 'intro' || phase === 'solved') deal();
          break;
      }
    },

    tick() {
      const now = Date.now();
      const quiet = set.quietFor();
      const pace = set.pace();

      // The cohost's lines are the only record of what it asked, and of a guess it said without making the move.
      const { line, fresh } = itsLines.look();
      if (fresh) itsLines.seen();
      const held = now < pausedUntil && quiet < PAUSE_ENDS_AT_QUIET;

      // The creator got it. The cohost heard the guess and usually says yes by itself; if its next line
      // does not, or it says nothing at all, it is told.
      if (unconfirmed && (fresh || (now - settledAt >= 2500 * pace && quiet >= 1500))) {
        const told = unconfirmed;
        unconfirmed = null;
        if (!fresh || !SAYS_YES.test(line)) set.cue(`The producer heard them. ${told}`, true);
        else if (phase === 'finished') set.cue(told);
      }
      if (advanceWhenQuiet) {
        const since = now - settledAt;
        if (phase === 'intro') {
          // Nothing is said before the first cards: they go on at the first breath.
          if (quiet >= FIRST_CARDS_QUIET * pace || since >= FIRST_CARDS_AT_LATEST * pace) deal();
          return;
        }
        // The cohost calling for the cards gets them too, once it has finished saying so.
        if (fresh && WANTS_CARDS.test(line) && since >= 2000) return void deal();
        // Not before the yes to their right guess has been said, or asked for.
        if (unconfirmed) return;
        // They are telling it something of their own: the cards wait (see Game.pause).
        if (held) return;
        // They have said something it has not answered yet (by the microphone, which knows a second
        // sooner than the ears): the cards leave room for its answer to begin.
        const unanswered = (set.creatorVoicedSinceItsLine?.() ?? 0) >= UNANSWERED_VOICE_MS;
        const arguing = arguedAt > 0; // since this round was settled: it is zeroed there
        const gap = Math.max((arguing ? NEXT_ROUND_GAP_ARGUING : NEXT_ROUND_GAP) * pace, unanswered ? answerRoom : 0);
        const breath = unanswered ? answerRoom : NEXT_ROUND_BREATH;
        if ((since >= NEXT_ROUND_AFTER * pace && quiet >= gap) || (since >= (arguing ? NEXT_ROUND_AT_LATEST_ARGUING : NEXT_ROUND_AT_LATEST) * pace && quiet >= breath)) deal();
        return;
      }
      if (phase !== 'asking' || !cards || now < dealtAt) return;

      if (fresh) {
        // Its line after their question is its answer to it: kept, so that a wrong name can be held against it.
        if (openQuestion) {
          const theirs = openQuestion;
          openQuestion = '';
          const answer = answerIn(line);
          if (answer && !answersGiven.some((given) => sameQuestion(given.q, theirs))) {
            answersGiven.push({ q: theirs, a: answer });
            learnRuledOut(theirs, answer);
          }
        }
        // A reaction said while its question is still waiting for an answer does not replace the question.
        const stands = last.by === 'cohost' && last.asked && !asksSomething(line);
        if (!stands) {
          last = { by: 'cohost', asked: asksSomething(line), text: line };
          prodded = 0;
        }
        // Its guess. The one it was handed counts however it is said (one in four is handed over flat); a
        // name it says as a guess by itself counts too. A name it says it is not is thinking aloud, and
        // never a guess ("So I'm not Thor. Do I fly?").
        const claim = guessable(line);
        const queued = guess && !guess.voicedAt ? itemNamed(guess.name) : undefined;
        const spoken =
          queued && namesCard(claim, queued)
            ? queued
            : !guess && GUESSES_SELF.test(claim)
              ? [cards.cohost, ...deck.items.filter((item) => item.id !== cards!.cohost.id && item.id !== cards!.creator.id)].find((item) => item.name !== aloudName && namesCard(claim, item))
              : undefined;
        if (spoken && (!guess || !guess.voicedAt)) {
          if (!guess || !sameName(guess.name, spoken.name)) guess = { name: spoken.name, right: spoken.id === cards.cohost.id, at: now, voicedAt: 0, reminded: false, handedAt: 0 };
          if (pendingQ && !pendingSaid) closeQuestion(null);
          guess.voicedAt = now;
          guess.at = now;
          sinceGuess = 0;
          handedMove = null;
          // If the creator talked over the end of it, that was their ruling. (Not the line that brought
          // the move on, which began before it was handed over, nor their answer to its last question.)
          if (creatorSaid.at >= now - QUICK_RULING_GRACE && creatorSaid.at > guess.handedAt && creatorSaid.at !== answeredAt) ruleOn(creatorSaid.text, creatorSaid.at);
        }
        // Its request for a hint is not a question about its card: not counted, and their answer to it is the hint.
        const askedForHint = awaitingHint && ASKS_FOR_HINT.test(line);
        const own = guess || askedForHint ? '' : questionIn(line);
        // (A question asked again, because they had not answered it, is still one question on the board.)
        const again = !!own && ownAsked.some((asked) => sameQuestion(asked, own));
        if (own && pendingQ && sameQuestion(own, pendingQ)) {
          pendingSaid = true;
          handedMove = null;
          if (!ownAsked.some((asked) => sameQuestion(asked, pendingQ))) ownAsked.push(pendingQ);
        } else if (own) {
          // It asked a question of its own. That is the one the creator will answer.
          closeQuestion(null);
          sinceGuess += 1;
          if (!ownAsked.some((asked) => sameQuestion(asked, own))) ownAsked.push(own);
          handedMove = null;
          plan(own, true);
        }
        if (!guess && !stands && !askedForHint && !again && asksSomething(line)) {
          questions.cohost += 1;
          set.publish();
        }
      }
      if (phase !== 'asking') return;

      // A no to a right guess that nothing took back: the board says who was right.
      if (heldNo && guess && now - heldNo >= JOKE_NO_HOLD * pace) return void settleGuess(false);
      // A guess waits for the creator's answer. Silence is not a ruling: after a while the screen asks them.
      if (guess) {
        if (guess.voicedAt && !guess.reminded && !heldNo && quiet >= GUESS_ANSWER_AFTER * pace) {
          guess.reminded = true;
          set.announce?.(`${cohostName || 'Your cohost'} guessed ${guess.name}.`);
          set.cue('The spoken guess is waiting for their yes-or-no. Leave them room. Do not answer it yourself and do not say whether it is right.');
        } else if (!guess.voicedAt && !held && now - guess.at >= QUEUED_GUESS_REMINDER_AFTER * pace) {
          guess.at = now;
          const words = guess.line ?? `Am I ${guess.name}?`;
          if (chain) deliver({ line: words });
          else set.cue(`Your guess at ${guess.name} is only queued; nobody has heard it and there is no ruling yet. Say "${words}" out loud, then stop and wait.`, true);
        }
        return;
      }

      // Whose move is it, and have they had long enough? (Held: they have brought their own life in, and
      // the game's next move waits with everything else.)
      if (quiet < 1000 || held) return;
      // On a voice that is handed its words, a question handed to its writer and never said is handed once more, as a line it is asked for.
      if (chain && handedMove && !handedMove.again && pendingQ && !pendingSaid && now - handedMove.at >= HANDED_AGAIN_AFTER * pace && !set.earsBusy?.()) {
        handedMove.again = true;
        return void set.cue(handedMove.note, true);
      }
      const stuck = questions.creator >= STUCK_AT_QUESTIONS || theirNames.length >= STUCK_AT_NAMES || now - dealtAt >= STUCK_AFTER * pace;
      if (last.by === 'creator') {
        // They said something and the cohost has not answered. This is the one wait that is short.
        // A slip or a dig from them gets a reaction fast: in the recorded games the moment passed in silence.
        const moment = !last.asked && momentIn(last.text) && !reacted.has(last.text);
        if (prodded === 0 && quiet >= (moment ? MOMENT_OWED_AFTER : COHOST_OWES_AFTER) * pace) {
          prodded = 1;
          if (moment) reacted.add(last.text);
          const said = last.text.slice(0, 140);
          // (A slip of its own named in so many words has had the session's own cue to own it: one voice
          // for it, not two. See cohost/dig.ts.)
          // (2026-11-25: them thinking out loud, "Hmm." or "Hold on, let me think.", is theirs, and nothing
          // is sent; "hold on" is not an argument. An argument gets one line, as FACE_THEM says, and a hint
          // asked for is a hint, not "one word as the rules say".)
          const owed = caughtAt(last.text)
            ? ''
            : moment
              ? `They said: "${said}" and you let it go by. That is the best part of the game: jump on it now, in character, and push it further, in a line. No question from you yet.`
              : thinksAloud(last.text)
              ? ''
              : argues(last.text.replace(TAKING_TIME, ' '))
                ? tookBack === last.text
                  ? ''
                  : missed
                    ? `${takeThrownBack(last.text)}${chain ? '' : ' Then call my_next_question again for your next move.'}`
                    : `They said: "${said}" and you have not answered. They are arguing with you. Answer their actual point in one line, or give it to them if they are right. Do not ask your question yet.`
                : chain
                  ? // (The move that rode with their sentence was lost with the line: it is handed over again, once.)
                    handedMove && !handedMove.again && pendingQ && !pendingSaid
                    ? ((handedMove.again = true), handedMove.note)
                    : `They said: "${said}" and you have not answered. Answer them now, in one short line that gives nothing about their card away.`
                  : wantsHint(last.text)
                    ? 'They asked for a hint and you have not given one. Call my_next_question now: what it gives you starts with their hint.'
                    : `They said: "${said}" and you have not answered. Answer it now${last.asked ? ', one word as the rules say' : ''}, then call my_next_question and ask what it gives you.`;
          if (owed) set.cue(owed, true);
        }
      } else if (last.by === 'cohost' && hintStep < HANDED_HINTS.length && !hintsDeclined && stuck && quiet >= HINT_PAUSE * pace && !set.earsBusy?.() && (set.creatorVoicedSinceItsLine?.() ?? 0) < UNANSWERED_VOICE_MS && (hintStep === 0 || questions.creator >= hintMoves + HINT_AGAIN_QUESTIONS || now - hintAt >= HINT_AGAIN_AFTER * pace)) {
        // A pause after its own turn, with nothing of theirs on the way, and they are stuck on their card:
        // the one place a hint may be handed over. Stuck is never said to them as a count or a clock, and
        // short of stuck, nothing is sent: thinking time is theirs.
        handHint(now);
      } else if (last.by === 'cohost' && last.asked) {
        // It asked, and they are thinking: the silence is theirs. Nothing is sent at the first long wait
        // (a note to keep quiet is only delivered with the next thing it is told). After a second one it
        // may ask again, once and plainly, in case they did not hear it.
        if ((prodded === 0 && quiet >= NEEDLE_AFTER * pace) || (prodded === 1 && now - prodAt >= NEEDLE_AGAIN_AFTER * pace && quiet >= 5000 * pace)) {
          prodded += 1;
          prodAt = now;
          if (prodded === 2) set.cue('They may be unsure what you asked. Repeat the same question once, plainly and neutrally, without changing it or adding a jab.', true);
        }
      } else if (prodded === 0 && quiet >= NOBODY_ASKING_AFTER * pace) {
        // Nobody is asking: the round has only just begun, or the last thing said was not a question.
        prodded = 1;
        // (Unless its own question is said and nothing of theirs has answered it: then they are thinking,
        // and it is theirs in their own time. It was closed unanswered here and a new one asked, after a
        // line of its own to their thinking out loud: review of 2026-11-25.)
        if (pendingQ && pendingSaid && !heard && !inTheirWords) return;
        if (!chain) set.cue('Nobody is asking anything. Call my_next_question and ask what it gives you.', true);
        else if (pendingQ && !pendingSaid) deliver({ line: pendingQ });
        else {
          // A voice that is handed its words has no move to call: the engine makes it.
          const hadQuestion = !!pendingQ && pendingSaid;
          const got = heard;
          closeQuestion(got);
          deliver(handedFor(ownMove(got, hadQuestion)));
        }
      }
    },

    state,

    pause(ms) {
      // The next cards, a hint and the cohost's own unasked moves all wait (see `held` in tick). A move
      // their own line brings is still made: they are playing. The hold ends at four seconds of quiet.
      pausedUntil = Date.now() + ms;
    },

    quickLine(heardNow) {
      // A voice that is handed its words: the note for its writer rides with their sentence, which it is
      // about to answer. No fixed words here: its answer to their move is its writer's, who can see their
      // card, and the loud yes to their right guess went to the voice as the game took their line.
      const note = chainTurn(heardNow);
      if (!note) return null;
      if (set.aside) set.aside(note);
      else set.cue(note);
      return null;
    },

    whereItStands() {
      // For a cohost that has lost track of the game (see Game.whereItStands).
      if (phase === 'asking') return 'a card is on each head: you answer their question about theirs, then ask one about yours';
      if (phase === 'solved') return 'no cards are on: new ones go on next';
      return '';
    },

    logEntry() {
      // The recording keeps both cards, so the edit can put on screen what the players cannot see.
      return {
        format: 'who-am-i',
        // Which way it was played, so the Shorts cut from each can be told apart afterwards.
        style: 'together',
        title: deck.title,
        noun: deck.noun,
        phase,
        round,
        rounds,
        cards: cards && { creator: cards.creator.name, cohost: cards.cohost.name },
        questions: { ...questions },
        score: { ...score },
        guess: guess && { name: guess.name, right: guess.right },
        // What the cohost has found out about its own card, for the edit.
        learned: facts.map((fact) => `${fact.q} ${fact.a}`),
        // Its question that is out, how many names the engine still holds possible for its card, and whether it is playing from the deck's table.
        asking: phase === 'asking' && pendingQ && pendingSaid ? pendingQ : null,
        left: phase === 'asking' ? candidates().length : null,
        table: !!table && !tableOff,
        // Hints this round: how many they have had (asked for or handed), and how many it has asked for. None is a question.
        hints: { creator: hintStep, cohost: hintsAsked },
        lastResult: lastResult && { winner: lastResult.winner, creator: lastResult.cards.creator?.name, cohost: lastResult.cards.cohost?.name },
      };
    },

    character() {
      // Nothing in this game is wanted or not (there is nothing to buy or to rank), but how it went is
      // how the cohost walks into its next game.
      return { wants: {}, mood: feelings.leave() };
    },

    memories() {
      // Only a game that got somewhere is worth remembering. (No number in any of them: a memory is handed
      // back in a later game, and a count it is handed it says. As in the game played a turn at a time.)
      if (history.length < 2) return [];
      const out: string[] = [];
      const lost = history.filter((h) => h.winner === 'cohost').at(-1);
      if (lost) out.push(`in an earlier game of Who Am I they could not work out that they were ${lost.cards.creator.name}`);
      const slow = history.filter((h) => h.winner === 'creator' && h.questions.creator >= 6).at(-1);
      if (slow) out.push(`in an earlier game of Who Am I it took them a long while to work out they were ${slow.cards.creator.name}`);
      if (phase === 'finished' && score.cohost !== score.creator) out.push(score.cohost > score.creator ? 'you beat them at Who Am I' : 'they beat you at Who Am I, and you want it back');
      return out.slice(-3);
    },
  };
  return api;
}
