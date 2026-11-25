import type { GameAction, GameItem, Player, WhoAmIDeck, WhoAmIState } from '@yapped/shared';
import { createFeelings } from '../cohost/feelings.js';
import type { Game, GameOptions, Set } from './game.js';
import { ANCHOR, PLAYER_LAYER } from './player.js';
import { numberInWords } from './spoken.js';

// Pacing at normal speed, in ms. The creator's pace setting scales all of it.
//
// The producer waits, and in this game it waits a long time. Someone looking at a card and working
// out what to ask next takes two to eight seconds, and now and then ten; that silence is the game,
// not a stall. So nothing here fires on silence alone. Each wait depends on whose move it is.
/** The first cards wait for the cohost's opening line to be said, or this long if it never comes. */
const FIRST_CARDS_AT_LATEST = 12_000;
/** After a round is won, the next cards wait at least this long... */
const NEXT_ROUND_AFTER = 5000;
/** ...and then for this much unbroken silence, so they can go at each other about it first. */
const NEXT_ROUND_GAP = 5000;
/** If they have been arguing about the round, the silence has to be longer before it counts as over. */
const NEXT_ROUND_GAP_ARGUING = 9000;
/** A backstop only. */
const NEXT_ROUND_AT_LATEST = 120_000;
/** The creator has said something and the cohost has not answered. It normally answers within a second. */
const COHOST_OWES_AFTER = 4000;
/** ...and when what they said was a slip or a dig at the cohost, it should not even take that long. */
const MOMENT_OWED_AFTER = 1500;
/** The cohost asked and the creator is thinking. After this long it needles them, once... */
const NEEDLE_AFTER = 16_000;
/** ...and once more this much later, and then leaves them alone. */
const NEEDLE_AGAIN_AFTER = 20_000;
/** Nobody is asking anything (the round has just begun, or the last thing said was not a question). */
const NOBODY_ASKING_AFTER = 8000;
/** The cohost has guessed a name. The creator gets this long to tell it yes or no before the producer does. */
const GUESS_ANSWER_AFTER = 6000;
/** A guess is settled after this long whatever is being said. Only a backstop. */
const GUESS_AT_LATEST = 12_000;
/** A round that has run this long gets pushed towards a guess... */
const PUSH_AFTER = 90_000;
/** ...and again this often for as long as it goes on. */
const PUSH_AGAIN_AFTER = 45_000;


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

function shuffle<T>(items: T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}


/**
 * Whether a line names this card. Spacing and punctuation do not count ("Spider-Man", "spiderman",
 * "spider man"), and neither does a leading "the". A name only matches whole words, so "Thor" is not
 * found inside "author".
 */
export function namesCard(text: string, item: GameItem): boolean {
  const said = tokens(text);
  for (const name of [item.name, ...(item.aliases ?? [])]) {
    const want = tokens(name).filter((word, i) => !(i === 0 && word === 'the')).join('');
    if (!want) continue;
    for (let from = 0; from < said.length; from++) {
      let joined = '';
      for (let to = from; to < said.length && joined.length < want.length; to++) {
        joined += said[to];
        if (joined === want) return true;
      }
    }
  }
  return false;
}

/** What the reader says to open a round. */
const readerLine = (noun: string, round: number) => (round === 1 ? `Guess your ${noun}.` : `Round ${numberInWords(round)}.`);

/**
 * Who Am I, played the way it is played on camera ("Guess your person").
 *
 * Each player has a card on their head that only the other one can see. They take turns asking one
 * yes-or-no question about their own card; the other answers and then asks theirs. The first to name
 * their own card wins the round.
 *
 * The producer deals the cards and keeps the secret that matters: the cohost's model is told the
 * creator's card and never its own, and the studio is shown the cohost's card and never the creator's.
 * The recording keeps both, so the edit can show the viewer what neither player knows.
 *
 * One thing shapes how the producer talks to the cohost here. On the voice service this is tuned on, a
 * note that does not ask for a reply is not delivered until the next one that does. So anything the
 * cohost must know before it next speaks is either a cue that asks it to speak, or the result of a move.
 */
export function createWhoAmI(deck: WhoAmIDeck, set: Set, remembered: string[] = [], options: GameOptions = {}): Game {
  const rounds = Math.max(1, Math.min(deck.rounds ?? 3, Math.floor(deck.items.length / 2)));
  const sealed = shuffle(deck.items).slice(0, rounds * 2);
  let phase: WhoAmIState['phase'] = 'intro';
  let round = 0;
  let cards: Record<Player, GameItem> | null = null;
  const questions: Record<Player, number> = { creator: 0, cohost: 0 };
  const score: Record<Player, number> = { creator: 0, cohost: 0 };
  let lastResult: WhoAmIState['lastResult'] = null;

  let settledAt = Date.now(); // when the last round ended (or the game began): the clock the next deal runs on
  let advanceWhenQuiet = false;
  let dealtAt = 0; // when this round's reader line finishes
  let openingCue = '';
  let openingAskedAgain = false;
  let pushAt = 0; // when the cohost is next told to stop asking and guess
  let lastLineSeen = ''; // the cohost's last line the producer has looked at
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
   * says yes or no, the way it goes on camera; the producer only steps in if they say nothing.
   */
  let guess: { name: string; right: boolean; at: number; voicedAt: number } | null = null;
  let creatorSpokeAt = 0; // when the creator last began a line
  /** The creator named their card and the cohost has yet to tell them so. Holds what it is told if it does not. */
  let unconfirmed: string | null = null;
  let arguedAt = 0; // when the creator last said something between rounds
  /** Creator lines already reacted to as a moment, so one line does not hold up the game twice. */
  const reacted = new Set<string>();
  const VERDICT = 'Let the actual result shape your reaction. One short line can finish the game.';

  // The question-picker.
  //
  // The cohost's model is looking at the creator's card, and whatever it is looking at leaks into the
  // questions it makes up about its own: with Wii Sports in front of it, it asked whether it used motion
  // controls. Telling it not to only goes so far. So its questions are not its own. A second, small model
  // that has never seen either card plays the guesser: it is given what the cohost has found out so far,
  // and while the creator is thinking about the question just asked, it works out the next move for each
  // answer they might give. The cohost collects that move on its turn and says it in its own voice.
  /** What the cohost has found out about its own card this round: its questions and the answers it got. */
  let facts: { q: string; a: string }[] = [];
  let pendingQ = ''; // the cohost's question the creator has yet to answer
  let pendingSaid = false; // whether it has actually been asked out loud
  let heard: Answer | null = null; // the creator's answer to it, as far as the producer could tell from their words
  let ready: Partial<Record<Answer, Move>> | null = null; // the next move for each answer, once worked out
  let planNumber = 0;
  let sinceGuess = 0; // questions asked since the round began or the last guess
  let openerQueue: string[] = [];

  function plan(question: string, said: boolean) {
    pendingQ = question;
    pendingSaid = said;
    heard = null;
    ready = null;
    const mine = ++planNumber;
    if (!set.think) return;
    const known = facts.length ? facts.map((fact) => `- "${fact.q}" -> ${fact.a}`).join('\n') : '(nothing yet)';
    const push = sinceGuess >= 5 ? ' Enough questions have been asked: EVERY move you give now must be a guess.' : sinceGuess >= 3 ? ' You are far enough in to guess: give a guess wherever one name is the most likely.' : '';
    const want = question
      ? `The question just asked, not answered yet: "${question}"\nGive the next move for each answer it might get, as JSON: {"yes": MOVE, "no": MOVE, "kind of": MOVE}`
      : 'Give the next move, as JSON: {"next": MOVE}';
    void set
      .think(PICKER(deck.noun, shuffle(deck.items).map((item) => item.name)), `Known about the card so far:\n${known}\nNames already guessed, all wrong: ${wrong.join(', ') || 'none'}.${push}\n${want}\nA MOVE is {"ask": "..."} or {"guess": "..."}.`)
      .then((reply) => {
        const json = reply?.match(/\{[\s\S]*\}/)?.[0];
        if (mine !== planNumber || !json) return;
        const parsed = JSON.parse(json) as Record<string, unknown>;
        const moves: Partial<Record<Answer, Move>> = {};
        for (const answer of ANSWERS) {
          const move = asMove(parsed[answer] ?? parsed.next);
          if (move) moves[answer] = move;
        }
        ready = moves;
      })
      .catch(() => undefined);
  }

  /** The question the creator was asked has its answer, or never got one. */
  function closeQuestion(answer: Answer | null) {
    if (pendingQ && pendingSaid) facts.push({ q: pendingQ, a: answer ?? heard ?? 'no clear answer' });
    pendingQ = '';
  }

  /** The cohost's next move: the one worked out for this answer if there is one, else a stock opener, else nothing. */
  function nextMove(answer: Answer | null): Move | null {
    const usable = (move: Move | undefined): move is Move =>
      !!move && ('ask' in move ? !facts.some((fact) => sameQuestion(fact.q, move.ask)) : deck.items.some((item) => namesCard(move.guess, item)) && !namesCard(move.guess, cards!.creator) && !wrong.some((tried) => tokens(tried).join('') === tokens(move.guess).join('')));
    const picked = answer ? ready?.[answer] : undefined;
    if (usable(picked)) return picked;
    while (openerQueue.length) {
      const opener = openerQueue.shift()!;
      if (!facts.some((fact) => sameQuestion(fact.q, opener))) return { ask: opener };
    }
    // The answer was not caught, or its move was no good: a question meant for another answer is still a fresh question.
    return ANSWERS.map((other) => ready?.[other]).find((move): move is Move => usable(move) && 'ask' in move) ?? null;
  }

  const scoreline = () => `You have won ${score.cohost}, they have won ${score.creator}.`;
  const ahead = () => score.cohost >= score.creator;

  function deal() {
    advanceWhenQuiet = false;
    if (round >= rounds) return;
    round += 1;
    cards = { creator: sealed[(round - 1) * 2]!, cohost: sealed[(round - 1) * 2 + 1]! };
    questions.creator = 0;
    questions.cohost = 0;
    counted.clear();
    wrong = [];
    guess = null;
    unconfirmed = null;
    last = { by: 'nobody', asked: false, text: '' };
    prodded = 0;
    phase = 'asking';
    feelings.beat();
    const readMs = set.read(readerLine(deck.noun, round));
    dealtAt = Date.now() + readMs;
    pushAt = dealtAt + PUSH_AFTER * set.pace();
    // They take it in turns to go first, starting with the creator.
    const cohostFirst = round % 2 === 0;
    facts = [];
    pendingQ = '';
    heard = null;
    ready = null;
    planNumber += 1;
    sinceGuess = 0;
    openerQueue = shuffle(deck.openers ?? []);
    // This cue always asks for a line, even when the creator goes first: it is the only way to be sure
    // the cohost has been told their card before they ask about it.
    set.cue(
      `${round === 1 ? 'The cards are on.' : 'New round, new cards. Forget the last round: nothing you learned about your old card applies to this one.'} The card on THEIR head says: ${cards.creator.name}. They cannot see it. Never say that name or any word in it, and never describe it. You use it for ONE thing: answering their questions truthfully. ` +
        `The card on your own head is a different ${deck.noun}, dealt at random, and nobody will tell you what it is. It has nothing in common with theirs. You do not make up your own questions about it: every question you ask this round comes from my_next_question. ` +
        (cohostFirst
          ? 'You go first this round: call my_next_question now, before you say anything, and ask the question it gives you, and nothing else.'
          : 'They go first this round. Tell them so in two or three words ("You first." "Go on, ask.") and stop. Do not ask your own question until you have answered one of theirs.') +
        ` ${ANCHOR}`,
      true,
      readMs + Math.random() * 300,
    );
    set.publish();
  }

  /** The round is over. `by` named their card first, or nobody did and it was skipped. Returns what the cohost is to be told. */
  function settle(by: Player | null): string {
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

    const quick = by ? questions[by] <= 3 : false;
    let beat: string;
    if (by === 'cohost') {
      feelings.feel('glee', 'won', quick ? 0.5 : 0.35);
      beat = `You got ${dealt.cohost.name} first. You win the round. Enjoy it in your own way. Their card was ${dealt.creator.name} if they ask.`;
    } else if (by === 'creator') {
      feelings.feel('anger', 'lost', quick ? 0.5 : 0.35);
      // (The yes first, and loud: 24 of 29 confirmations in the reference Shorts open on yes, yeah or yep. Ours came with an excuse.)
      beat = `One loud word first, the instant they finish: yes or yeah. They got it: they are ${dealt.creator.name}, and the round is theirs. Your card was ${dealt.cohost.name}.`;
    } else {
      beat = `The round was skipped. They were ${dealt.creator.name} and you were ${dealt.cohost.name}. Neither of you scored.`;
    }
    const feeling = feelings.direction(ahead());
    const ending = lastRound
      ? `That was the last round. ${scoreline()} ${VERDICT}`
      : `${scoreline()} They can see the score, so do not say it. New cards are coming, but not while you two are still talking: if they want to argue about that round, argue it properly, from what is actually true of those characters or games, with your real reasons. Both cards are out now, so you can say the names. Do not ask a question until the new cards are on. Nobody presses anything and nobody deals by hand: the cards come when either of you says \"deal the cards\" or \"next round\", or when you both go quiet. So when the argument is done, or they ask for the cards, say \"Next round.\" Never tell THEM to deal or to press a button.`;
    set.sound(by ? 'win' : 'reveal');
    set.publish();
    return `${beat} ${ending} ${feeling.text ? `${feeling.text} ` : ''}${ANCHOR}`;
  }

  /** The cohost's guess has been answered, by the creator or by nobody. */
  function settleGuess(answered: boolean) {
    if (!guess || phase !== 'asking') return;
    const { name, right } = guess;
    guess = null;
    prodded = 0;
    if (right) {
      const told = settle('cohost');
      // If the creator said yes, the cohost heard them and can react on its own.
      if (!answered) set.cue(`They are not saying it, but your guess was right. ${told}`, true);
      else if (round >= rounds) set.cue(`You were right, and that was the last round. ${scoreline()}`, false);
      return;
    }
    wrong.push(name);
    facts.push({ q: `Am I ${name}?`, a: 'no' });
    plan('', false);
    if (!answered) set.cue(`They are not answering, so the producer will: you are not ${name}. React in a few words, and leave it there: the next question is theirs. ${ANCHOR}`, true);
  }

  /** The creator named their own card. */
  function creatorGotIt(toldByCohost: boolean): string {
    const told = settle('creator');
    // The cohost heard the guess itself and knows their card, so it is usually already saying yes. If its
      // next line does not, it is told then.
    if (!toldByCohost) unconfirmed = told;
    return told;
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
      'THE RHYTHM. Nobody is in a hurry. This is recorded and cut down afterwards, so a silence or a long argument costs nothing, and the talk between the questions is what people watch. A turn is a reaction, an answer and then a question:',
      '- They ask. The instant they stop, and before you say a word, you call my_next_question. Then you say your whole turn in one breath: a reaction to what they just said if it earned one, your answer to their question in a word or two, then the question you were handed. "No. Am I from space?" "Bro, you asked that already. No. Do I fly?" Then you STOP and wait for their answer, for as long as they take. They are thinking. Do not fill the silence, do not ask again, do not add a second question.',
      '- ONE question a turn. Never two, and never a question before you have answered theirs. If they have not answered your last question, do not ask a new one: ask for the answer.',
      '- However they word it ("Am I...", "Is mine...", "Are you...", "Do you...", "Can you..."), a question from them is about the card on THEIR head, and your answer is the truth about that card. They often say "you" and mean the character on their own head. It is NEVER about your card: you do not know your card.',
      '- When they are not asking but ARGUING (with your answer, about the last round, about anything), that is not a turn. Stay in the argument for as long as they do: talk back, give your reasons, ask them what they mean. No game question until it is settled. The cards and the game wait.',
      'YOUR ANSWERS:',
      // (The same answers as in the game played a turn at a time: the word at once, no marking of the
      // question, nothing refused for its form. See the rules in who-am-i-turns.ts for the evidence, 2026-11-25.)
      '- An either-or question gets the one word that is true. A one-word question gets its yes or no. The only question you refuse is one that asks for the name or a letter of it: laugh, and give them one small true thing in its place.',
      '- Never reply with a bare "Okay" or "Yeah" to something that was not a question. If they are muttering or thinking aloud, that time is theirs.',
      '- Always true. Yes, no, or the honest in-between when that is the truth: "Kind of." "Part." "Sometimes." If you really do not know, say so in three words.',
      '- Your answer is the word, said at once: yes, yeah or no, and most times that is all of it before your own question. Now and then add the fact back in three or four words, or enjoy a question their card makes funny before you give the word. What you make of the question, and how near they are getting, stay with you.',
      '- Never say the name on their card, any word in it, or anything that describes it.',
      '- If they say your answer was wrong, stand by it and argue for it properly: your actual reason, in a sentence or two, without naming their card. Argue from what is actually true of the thing you are arguing about: a real scene, a real power, a real fact about the game or the film, named specifically. Never make something up to win, and do not fall back on attitude when you have run out of facts. "Deal with it" is not an argument. If they turn out to be right, change your answer, and hate doing it.',
      'YOUR QUESTIONS:',
      '- YOU DO NOT MAKE UP YOUR OWN QUESTIONS. Their card is the one thing in front of you, so any question you invent drifts towards it and tells them what they are. Every turn starts with my_next_question: call it before you speak, telling it what they answered to your last question. It hands you the question to ask. Keep what it asks and say it in your own plain words, the way you would say it on a couch. Never say a question of your own while you wait for it.',
      '- When it hands you a guess instead of a question, say the guess as a question, sounding completely sure, and stop.',
      '- The question is handed to you; how you say it is yours. When their last answer surprised you or hurt, react to it first: "No? What do you mean, no. Fine. Do I fly?"',
      '- When they answer YOUR question, that answer is news about your own card: react to what it means for you (pleased, thrown, suspicious) before anything else. Never just acknowledge it and wave them on like a helper.',
      '- Now and then accuse them of lying to you, when their answers do not add up.',
      'GUESSING:',
      '- The name on their card is the one name you can never be. Never guess it.',
      '- A guess is said as a question ("Am I Thor?"), and then you STOP. Say nothing after it. THEY tell you if you are right, out loud, and that moment belongs to them. Never answer your own guess.',
      '- Guesses normally come from my_next_question. If a name comes to you by yourself, say it as a question and call guess_my_card with it.',
      '- You are also the producer\'s ears. When they guess a name for THEIR card, call creator_guessed with the name they said, right or wrong. The producer tells you which.',
      '- SPEAK FIRST, THEN MOVE: the words come out before the call, so there is no dead air.',
      PLAYER_LAYER,
      'ONLY TRUE THINGS: never invent what they said, what the score is or what a card is. If you are not sure what happened, react to the mood instead of stating a fact.',
      'A separate PRODUCER runs the game. Messages starting "PRODUCER:" are from the producer, not the creator. They are the true state of the game. Never read them aloud or mention them; just act on them. If what you heard and what the producer says differ, the producer is right.',
    ].join('\n'),

    tools: [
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

    lines: Array.from({ length: rounds }, (_, i) => readerLine(deck.noun, i + 1)),

    start() {
      settledAt = Date.now();
      openingCue =
        (remembered.length
          ? `You have played this creator before. One thing you remember from an EARLIER game, not this one: ${remembered[0]}. Open by needling them about it as something from last time ("last time you..."), in your own words, in one short line. `
          : 'Open with one short line of trash talk aimed at the creator, eight words or fewer: you are going to work yours out before they work out theirs. This is your first game against them, so do not mention past games. ') +
        'Do not explain the game. The cards are not on yet, so do not ask a question.';
      set.cue(openingCue, true);
      advanceWhenQuiet = true;
      set.publish();
    },

    onCreatorSaid(text, startedAt) {
      // Being insulted stings whenever it happens.
      if (/\b(shut up|you suck|you'?re (?:so )?(?:trash|garbage|bad|dumb|stupid|cooked|an idiot|a bot|a robot)|idiot|dumbass|loser|clown|cheater|cheating|liar|lying)\b/i.test(text) && !stung.has(startedAt)) {
        stung.add(startedAt);
        feelings.feel('anger', 'insult', 0.2);
      }
      // A line the creator began before these cards were dealt is about the last round.
      if (phase === 'solved') {
        arguedAt = Date.now();
        // Asking for the cards is enough to get them.
        if (advanceWhenQuiet && WANTS_CARDS.test(text)) {
          deal();
          return;
        }
      }
      if (phase !== 'asking' || !cards || startedAt < dealtAt - 500) return;
      creatorSpokeAt = startedAt;
      last = { by: 'creator', asked: asksSomething(text), text };
      prodded = 0;
      if (namesCard(text, cards.creator)) {
        creatorGotIt(false);
        return;
      }
      // Whatever they say once the cohost's guess is out is their answer to it.
      if (guess?.voicedAt && startedAt >= guess.voicedAt - 700) settleGuess(true);
      if (phase !== 'asking') return;
      // Their first words are usually the answer to the cohost's question.
      if (pendingQ) heard = readAnswer(text) ?? heard;
      // The same sentence arrives several times as it is transcribed; a line counts as one question.
      if (asksSomething(text) && !counted.has(startedAt)) {
        counted.add(startedAt);
        questions.creator += 1;
        set.publish();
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
        const handOver = (said: unknown) => {
          if (!guess && last.by === 'creator' && OPEN_QUESTION.test(last.text) && ASKS_FOR_THE_NAME.test(last.text) && !ASKS_ABOUT_SELF.test(last.text.replace(OPEN_QUESTION, ''))) {
            const told = `They asked: "${last.text.slice(-120)}" That asks for the name or a letter of it, the one thing you refuse: laugh, and give them one small true thing in its place. Do not ask your own question yet.`;
            return { ok: true, result: told, sayIt: told };
          }
          if (!guess && last.by === 'creator' && argues(last.text)) {
            const told = `They are not taking a turn, they are arguing with you: "${last.text.slice(-140)}" This is the good part, and the game waits for it. Argue back: your real reason, in a sentence or two, and stand your ground unless they are actually right. If it is about their card (${dealt.creator.name}), make your case without saying the name. Do not ask your question yet.`;
            return { ok: true, result: told, sayIt: told };
          }
          if (!guess && last.by === 'creator' && !last.asked && momentIn(last.text) && !reacted.has(last.text)) {
            reacted.add(last.text);
            const told = `They just said: "${last.text.slice(-140)}" That is the best part of the game: jump on it, in character, and push it further, in a line or two. If they slipped up, enjoy it. If they are pulling rank on you, push back harder. No question from you yet: the game waits for this.`;
            return { ok: true, result: told, sayIt: told };
          }
          if (guess) return { ok: true, result: 'Your guess is still waiting for their answer. Say nothing more until they give it.' };
          // What the cohost says it heard wins; failing that, the creator's own first words.
          const hadQuestion = !!pendingQ;
          const answer = (typeof said === 'string' ? readAnswer(said) : null) ?? heard;
          closeQuestion(answer);
          // With no question waiting (the round has just begun, or a guess has just missed) there is one move for any answer.
          const next = nextMove(hadQuestion ? answer : 'no');
          if (!next) {
            // Nothing is ready (the picker was slow, or there is no model). The cohost asks its own, and the producer hears it.
            return { ok: true, result: 'Nothing is prepared this turn. Ask ONE new yes-or-no question about your own card, from what they have told you about it so far. It must not be something that is true of THEIR card. Then stop and wait.' };
          }
          if ('guess' in next) {
            sinceGuess = 0;
            guess = { name: next.guess, right: namesCard(next.guess, dealt.cohost), at: Date.now(), voicedAt: 0 };
            return {
              ok: true,
              result: `No question this turn: it is time to guess. If you have not answered theirs yet, do that first in a word or two. Then say your guess as a question, sounding sure of it: "Am I ${next.guess}?" Then stop: not another word after it. They will tell you out loud whether you are right. Do not answer it yourself.`,
              mustSay: tokens(next.guess).filter((word) => word.length > 2),
              sayIt: last.by === 'creator' && last.asked ? `They asked: "${last.text.slice(-90)}" That is about THEIR card, ${dealt.creator.name}. Say your turn now: the true answer for ${dealt.creator.name} in a word or two, then your guess, sounding sure: "Am I ${next.guess}?" Only those words, and never their card's name. They will tell you if you are right.` : `Say your guess now, sounding sure: "Am I ${next.guess}?" Only those words. They will tell you if you are right.`,
            };
          }
          sinceGuess += 1;
          plan(next.ask, false);
          const words = tokens(next.ask);
          const theirs = last.by === 'creator' && last.asked;
          return {
            ok: true,
            result: `Your question this turn (keep what it asks, say it your way): "${next.ask}"${theirs ? ` First answer theirs, truthfully, for THEIR card (${dealt.creator.name}${dealt.creator.blurb ? `: ${dealt.creator.blurb}` : ''}), in a word or two, without saying the name.` : ''}`,
            // If it has already asked something of its own in this breath, that stands: two questions in a turn is worse than one of its own.
            mustSay: [...new Set([...words.filter((word) => word.length > 3), words.at(-1) ?? '', ...SELF_STARTS])].filter(Boolean),
            // Kept as plain as a line in a script: a longer instruction here got read out loud, working and all.
            sayIt: theirs ? `They asked: "${last.text.slice(-90)}" That is about THEIR card, ${dealt.creator.name}. Say your turn now: the true answer for ${dealt.creator.name} in a word or two, then ask "${next.ask}" React to what they said first if you feel it. Never say the name. Say it once, then stop and wait for them.` : `Ask it now, your way: "${next.ask}" Once, then stop and wait for them.`,
          };
        };
        if (move === 'my_next_question') return handOver(args.their_answer);
        if (move === 'guess_my_card') {
          // A name the creator has just said is THEIR guess at their own card, not the cohost's at its own.
          if (last.by === 'creator' && tokens(last.text).join('').includes(tokens(name).join('')) && !namesCard(name, dealt.cohost)) {
            if (namesCard(name, dealt.creator)) return { ok: true, result: `That was THEIR guess, for their own card, and they are right. ${creatorGotIt(true)}` };
            return { ok: true, result: `That was THEIR guess, for the card on their own head, not a guess of yours. It is wrong: tell them no in a word or two and enjoy it. Do not repeat the name as if you were guessing it.` };
          }
          if (!deck.items.some((item) => namesCard(name, item))) return { ok: true, result: `${name} is not one of the cards in this game, so it cannot be yours. Do not guess it. Ask your next question instead.` };
          // The same guess reported twice (handed over, said, then reported) is one guess.
          if (guess && tokens(guess.name).join('') === tokens(name).join('')) return { ok: true, result: 'That guess is already in. Not another word until they answer it.' };
          if (namesCard(name, cards.creator)) return { ok: false, reason: 'STOP. That is the name on THEIR card. You can see it, so it cannot be yours, and saying it gives it away. Do not say it. Ask a yes-or-no question about your own card instead.' };
          if (wrong.some((tried) => tokens(tried).join('') === tokens(name).join(''))) return { ok: true, result: `You already tried ${name} this round and it was wrong. Say so in a word and ask a real question instead.` };
          // Right or wrong, it is told the same thing: the answer is the creator's to give.
          closeQuestion(null);
          sinceGuess = 0;
          guess = { name, right: namesCard(name, cards.cohost), at: Date.now(), voicedAt: 0 };
          return {
            ok: true,
            result: `Your guess is in. If you have not said it out loud yet, say it now, as a question: "Am I ${name}?" Then stop: not another word after it. They will tell you out loud whether you are right. Do not answer it yourself. Once they have answered, the game goes on as before: answer their question, then ask yours.`,
            mustSay: tokens(name).filter((word) => word.length > 2),
            sayIt: `Your guess is in, but you did not say it, so they do not know. Ask it out loud now, as a question: "Am I ${name}?" Then stop and wait for their answer.`,
          };
        }
        if (namesCard(name, cards.creator)) return { ok: true, result: `They are right. ${creatorGotIt(true)}` };
        // Their guess was their turn. The cohost's question comes with the verdict, so it does not make one up.
        const turn = handOver(null);
        return { ...turn, result: `That is not their card: the answer is no. Tell them so in a word or two and enjoy it. Then: ${turn.result}` };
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
      const line = set.recentLines().at(-1) ?? '';
      const fresh = line !== lastLineSeen;
      if (fresh) lastLineSeen = line;

      // The creator got it. The cohost heard the guess and usually says yes by itself; if its next line
      // does not, or it says nothing at all, it is told.
      if (unconfirmed && (fresh || (now - settledAt >= 2500 * pace && quiet >= 1500))) {
        const told = unconfirmed;
        unconfirmed = null;
        if (!fresh || !SAYS_YES.test(line)) set.cue(`Correction: they WERE right. ${told}`, true);
        else if (phase === 'finished') set.cue(`That was the last round. ${scoreline()}`, false);
      }
      if (advanceWhenQuiet) {
        const since = now - settledAt;
        // The cohost calling for the cards gets them too, once it has finished saying so.
        if (phase === 'solved' && fresh && WANTS_CARDS.test(line) && since >= 2000) {
          deal();
          return;
        }
        const due = phase === 'intro' ? (set.recentLines().length > 0 && quiet >= 1500 * pace) || since >= FIRST_CARDS_AT_LATEST * pace : (since >= NEXT_ROUND_AFTER * pace && quiet >= (arguedAt > settledAt ? NEXT_ROUND_GAP_ARGUING : NEXT_ROUND_GAP) * pace) || since >= NEXT_ROUND_AT_LATEST * pace;
        if (due) deal();
        else if (phase === 'intro' && !openingAskedAgain && since >= 5000 && quiet > 0 && set.recentLines().length === 0) {
          // The opening line can get lost in the first second of a session.
          openingAskedAgain = true;
          set.cue(openingCue, true);
        }
        return;
      }
      if (phase !== 'asking' || !cards || now < dealtAt) return;

      if (fresh) {
        // A needle, or a reaction, said while its question is still waiting for an answer does not replace the question.
        const stands = last.by === 'cohost' && last.asked && !asksSomething(line);
        if (!stands) {
          last = { by: 'cohost', asked: asksSomething(line), text: line };
          prodded = 0;
        }
        if (guess && !guess.voicedAt) {
          // Its guess is out. If the creator talked over the end of it, that was their answer.
          guess.voicedAt = now;
          if (creatorSpokeAt >= now - 700) settleGuess(true);
        } else if (!guess && GUESSES_SELF.test(line)) {
          // A guess it said without making the move still counts.
          const named = [cards.cohost, ...deck.items.filter((item) => item !== cards!.creator)].find((item) => namesCard(line, item));
          if (named) guess = { name: named.name, right: named === cards.cohost, at: now - 1000, voicedAt: now };
        }
        const own = guess ? '' : questionIn(line);
        if (own && sameQuestion(own, pendingQ)) pendingSaid = true;
        else if (own) {
          // It asked a question of its own. That is the one the creator will answer.
          closeQuestion(null);
          sinceGuess += 1;
          plan(own, true);
        }
        if (!guess && !stands && asksSomething(line)) {
          questions.cohost += 1;
          set.publish();
        }
      }

      // A guess waits for the creator's answer. If none comes, the producer gives it.
      if (guess) {
        if ((guess.voicedAt && quiet >= GUESS_ANSWER_AFTER * pace) || now - guess.at >= GUESS_AT_LATEST * pace) settleGuess(false);
        return;
      }

      // Whose move is it, and have they had long enough?
      if (quiet < 1000) {
        // Someone is talking, or only just stopped.
      } else if (last.by === 'creator') {
        // They said something and the cohost has not answered. This is the one wait that is short.
        // A slip or a dig from them gets a reaction fast: in the recorded games the moment passed in silence.
        const moment = !last.asked && momentIn(last.text) && !reacted.has(last.text);
        if (prodded === 0 && quiet >= (moment ? MOMENT_OWED_AFTER : COHOST_OWES_AFTER) * pace) {
          prodded = 1;
          if (moment) reacted.add(last.text);
          set.cue(
            moment
              ? `They said: "${last.text.slice(0, 140)}" and you let it go by. That is the best part of the game: jump on it now, in character, and push it further, in a line. No question from you yet. ${ANCHOR}`
              : argues(last.text)
              ? `They said: "${last.text.slice(0, 140)}" and you have not answered. They are arguing with you. Argue back, with your real reason, in a sentence or two. Do not ask your question yet. ${ANCHOR}`
              : `They said: "${last.text.slice(0, 140)}" and you have not answered. Answer it now${last.asked ? ' in a word or two' : ''}, then ask your next question about your own card. ${ANCHOR}`,
            true,
          );
        }
      } else if (last.by === 'cohost' && last.asked) {
        // It asked, and they are thinking. Leave them to it for a good while, then keep them company, and
        // later ask again in case they did not hear: twice at most. (These were a needle, with "Any day
        // now." to say, and then an order to tell them to just guess. The creator's rule is that it never
        // hurries them, and since 19 Nov the same wait in the other games is company, not a hurry-up.)
        if ((prodded === 0 && quiet >= NEEDLE_AFTER * pace) || (prodded === 1 && now - prodAt >= NEEDLE_AGAIN_AFTER * pace && quiet >= 5000 * pace)) {
          prodded += 1;
          prodAt = now;
          set.cue(
            prodded === 1
              ? `They are thinking about your question, and the time is theirs. Keep them company in three to five words, about your own card or how this is going for you. No new question, and do not repeat the old one. ${ANCHOR}`
              : `Still thinking. Ask your last question again once, plainly, in case they did not hear it. ${ANCHOR}`,
            true,
          );
        }
      } else if (prodded === 0 && quiet >= NOBODY_ASKING_AFTER * pace) {
        // Nobody is asking: the round has only just begun, or the last thing said was not a question.
        prodded = 1;
        set.cue(`Nobody is asking anything. Ask your next question about your own card now: one question. ${ANCHOR}`, true);
      }

      if (now >= pushAt) {
        pushAt = now + PUSH_AGAIN_AFTER * pace;
        // Not urgent enough to make it speak: it reaches the cohost with whatever it is next told.
        // (It is about the cohost's own guess. It used to open "This round is dragging", which is a word
        // about the pace for it to say to them: gone, as it went from the other games on 19 Nov.)
        set.cue(`You have asked enough: do not ask anything you have asked before. On your next turn, answer them, then guess a name for your own card from what you have been told, and sound sure of it.${wrong.length ? ` You have already tried: ${wrong.join(', ')}.` : ''}`);
      }
    },

    state,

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
      if (history.length < 2) return [];
      const out: string[] = [];
      const missed = history.filter((h) => h.winner === 'cohost').at(-1);
      if (missed) out.push(`in an earlier game of Who Am I they could not work out that they were ${missed.cards.creator.name}`);
      const slow = history.filter((h) => h.winner === 'creator' && h.questions.creator >= 6).at(-1);
      if (slow) out.push(`in an earlier game of Who Am I it took them ${numberInWords(slow.questions.creator)} questions to work out they were ${slow.cards.creator.name}`);
      if (phase === 'finished' && score.cohost !== score.creator) {
        out.push(score.cohost > score.creator ? `you beat them ${numberInWords(score.cohost)} to ${numberInWords(score.creator)} at Who Am I` : `they beat you ${numberInWords(score.creator)} to ${numberInWords(score.cohost)} at Who Am I, and you want it back`);
      }
      return out.slice(-3);
    },
  };
  return api;
}
