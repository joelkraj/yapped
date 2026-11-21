import type { GameAction, GameItem, Player, WhoAmIDeck, WhoAmIState } from '@yapped/shared';
import { createFeelings } from '../cohost/feelings.js';
import type { Game, GameOptions, Set } from './game.js';
import { ANCHOR, PLAYER_LAYER } from './player.js';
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
import { ANSWERS, ASKS_ABOUT_SELF, GUESSES_SELF, PICKER, SELF_STARTS, WANTS_CARDS, argues, asMove, asksSomething, namesCard, readAnswer, sameQuestion, tokens, type Answer, type Move } from './who-am-i.js';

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

function askQueued(question: string) {
  const words = tokens(question);
  return {
    ok: true,
    result: `Your next question (keep what it asks, say it your way): "${question}" Ask it once, then wait for their answer.`,
    mustSay: [...new Set([...words.filter((word) => word.length > 3), words.at(-1) ?? '', ...SELF_STARTS])].filter(Boolean),
    sayIt: `Ask your question now: "${question}" Then stop and wait for their answer.`,
  };
}

// Pacing at normal speed, in ms. The creator's pace setting scales all of it. As in the game where both
// have a card, nothing fires on silence alone: someone working out what to ask next is the game.
const FIRST_CARD_AT_LATEST = 12_000;
/** After a card is settled, the next one waits at least this long, and then for this much unbroken silence. */
const NEXT_CARD_AFTER = 5000;
const NEXT_CARD_GAP = 5000;
const NEXT_CARD_GAP_ARGUING = 9000;
const NEXT_CARD_AT_LATEST = 120_000;
/** The creator has said something and the cohost has not answered. */
const COHOST_OWES_AFTER = 4000;
/** The one who is guessing has gone quiet. After this long they are needled, and once more this much later. */
const NEEDLE_AFTER = 16_000;
const NEEDLE_AGAIN_AFTER = 20_000;
/** Nobody is asking anything on the cohost's card. */
const NOBODY_ASKING_AFTER = 8000;
/** The cohost has guessed a name. After this long the UI reminds the creator; silence is not a ruling. */
const GUESS_ANSWER_AFTER = 6000;
/** A human answer can begin over the tail of the spoken guess before its completed line reaches tick(). */
const QUICK_RULING_GRACE = 700;
/** A prepared guess that still has not been spoken gets one reminder. It is never ruled on in silence. */
const QUEUED_GUESS_REMINDER_AFTER = 12_000;
/** A card that has run this long gets pushed towards a guess, and again this often. */
const PUSH_AFTER = 90_000;
const PUSH_AGAIN_AFTER = 45_000;
/** The cohost gives up on its card after this many questions, or this many wrong names. */
const COHOST_GIVES_UP_AT = 12;
const COHOST_WRONG_AT_MOST = 5;
/**
 * The question-picker was written for the game with a card on each head, which is a race: there a
 * wrong guess costs nothing, so it is told to guess early. Here every wrong name is a question on the
 * tally. In the first whole game played this way the cohost threw out a name after three questions
 * every time ("Am I Thor?" on four cards of six) and gave up on all three of its cards.
 */
const COUNTS_AGAINST = ' IN THIS GAME every wrong guess counts as a question against you, and fewer questions wins. So do not guess early: ask until the answers leave one name, or two at most, and only then guess. A guess is for when you would bet on it.';

/** The creator giving up on their card, in so many words. */
export const GIVES_UP = /\b(i give up|i'?m giving up|i quit|i surrender|i'?m out|just tell me|tell me (?:who|what) (?:i am|it is)|i (?:have|got) no (?:idea|clue)\b.*\b(?:tell|what is it|who is it)|what(?:'s| is) the answer)\b/i;
/** Whether a line of the creator's gives their card up. "Do I give up easily?" is a question about the card. */
export const givesUp = (text: string) => GIVES_UP.test(text) && !/\b(?:do|did|would|could|should|can|will) i (?:ever )?(?:give up|quit|surrender)\b/i.test(text);
/** The creator asking for a clue. It is given, and it costs them a question. */
const WANTS_HINT = /\b(hint|clue)\b/i;
/** A handoff spoken to the cohost after the creator's card, even when nobody says "next card". */
const PASSES_TURN = /(?:^|[.!?,:]\s*|\b(?:okay|alright|now)\s+)(?:your (?:turn|go)(?: to (?:guess|play))?(?: now)?|you['’]re up|let['’]?s see (?:if you (?:can )?do (?:any )?better|how you do))(?=$|[.!?,]|\s+and\b)/i;
/** The cohost telling the creator they got it. */
const SAYS_YES = /\b(yes|yeah|yep|yup|correct|right|got it|you got|lucky|finally)\b/i;

function shuffle<T>(items: T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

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
 * More cards worked out wins; between equals, fewer questions.
 *
 * The secret is kept the same way as before. On the creator's turn the cohost's model is told their
 * card and the studio is not shown it. On the cohost's turn the studio is shown its card and its model
 * is never told: its questions come from a second small model that has seen no card at all (see the
 * question-picker in who-am-i.ts), so they cannot leak what it is looking at.
 */
export function createWhoAmITurns(deck: WhoAmIDeck, set: Set, cohostName: string, remembered: string[] = [], options: GameOptions = {}): Game {
  // (One card each unless the deck asks for more: the creator guesses until they have it or give up, then
  // the cohost does, and each of those is a Short of its own.)
  // (Every deck written so far says three, from when a game was three cards each. YAPPED_WHO_CARDS asks for more.)
  const rounds = Math.max(1, Math.min(Number(process.env.YAPPED_WHO_CARDS) || (process.env.NODE_TEST_CONTEXT ? (deck.rounds ?? 1) : 1), Math.floor(deck.items.length / 2)));
  const turns = rounds * 2;
  const sealed = shuffle(deck.items).slice(0, turns);
  let phase: WhoAmIState['phase'] = 'intro';
  let turn = 0;
  let guesser: Player = 'creator';
  let toldNoCardAt = 0;
  // The checked answers for every card that could be dealt, written while the game opens (three at a time).
  const sheets = new Map<string, string>();
  if (!process.env.NODE_TEST_CONTEXT) {
    const queue = [...deck.items];
    const worker = async () => {
      for (let item = queue.shift(); item; item = queue.shift()) {
        const sheet = await thinkWell(SHEET_WRITER, `The cards are ${deck.noun}s.\nCard: ${item.name}${item.blurb ? `\nAbout it: ${item.blurb}` : ''}${item.facts?.length ? `\nLooked up, and true: ${item.facts.join('; ')}` : ''}`, 20_000).catch(() => null);
        if (sheet?.trim()) sheets.set(item.id, sheet.trim().split(/\r?\n/).filter(Boolean).slice(0, 16).join(' | '));
      }
    };
    void Promise.all([worker(), worker(), worker()]).catch(() => undefined);
  }
  let card: GameItem | null = null;
  let asked = 0; // questions asked about the card now on, guesses and hints included
  const tally: Record<Player, Tally[]> = { creator: [], cohost: [] };
  const score: Record<Player, number> = { creator: 0, cohost: 0 };
  let lastResult: WhoAmIState['lastResult'] = null;

  let settledAt = Date.now();
  let advanceWhenQuiet = false;
  let dealtAt = 0;
  let openingCue = '';
  let openingAskedAgain = false;
  let pushAt = 0;
  let lastLineSeen = '';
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

  // The cohost's turn to guess: the question-picker, as in the game with two cards.
  let wrong: string[] = [];
  let guess: { name: string; right: boolean; at: number; voicedAt: number; reminded: boolean } | null = null;
  let facts: { q: string; a: string }[] = [];
  let pendingQ = '';
  let pendingSaid = false;
  let answerThatPickedIt: Answer | null = null;
  let heard: Answer | null = null;
  let earlyRuling: { name: string; answer: Answer; startedAt: number } | null = null;
  let questionAnswerAt = 0;
  let ready: Partial<Record<Answer, Move>> | null = null;
  let planNumber = 0;
  let sinceGuess = 0;
  let openerQueue: string[] = [];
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
    const line = set.recentLines().at(-1) ?? '';
    if (line === lastLineSeen) return;
    const spoken = questionSaid(line);
    if (!sameQuestion(spoken, pendingQ)) return;
    pendingSaid = true;
    lastLineSeen = line;
    last = { by: 'cohost', asked: true, text: line };
    countMove(newQuestion(spoken));
  }

  function plan(question: string, said: boolean, pickedFrom: Answer | null = null) {
    pendingQ = question;
    pendingSaid = said;
    answerThatPickedIt = pickedFrom;
    heard = null;
    ready = null;
    const mine = ++planNumber;
    if (!set.think) return;
    const known = facts.length ? facts.map((fact) => `- "${fact.q}" -> ${fact.a}`).join('\n') : '(nothing yet)';
    const push = sinceGuess >= 8 ? ' Enough questions have been asked: EVERY move you give now must be a guess.' : sinceGuess >= 5 ? ' You are far enough in to guess: give a guess wherever one name clearly fits best.' : '';
    const want = question
      ? `The question just asked, not answered yet: "${question}"\nGive the next move for each answer it might get, as JSON: {"yes": MOVE, "no": MOVE, "kind of": MOVE}`
      : 'Give the next move, as JSON: {"next": MOVE}';
    void set
      .think(PICKER(deck.noun, shuffle(deck.items).map((item) => item.name)) + COUNTS_AGAINST, `Known about the card so far:\n${known}\nNames already guessed, all wrong: ${wrong.join(', ') || 'none'}.${push}\n${want}\nA MOVE is {"ask": "..."} or {"guess": "..."}.`)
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

  function closeQuestion(answer: Answer | null) {
    if (pendingQ && pendingSaid && !facts.some((fact) => sameQuestion(fact.q, pendingQ))) facts.push({ q: pendingQ, a: answer ?? heard ?? 'no clear answer' });
    pendingQ = '';
    pendingSaid = false;
    heard = null;
  }

  function nextMove(answer: Answer | null): Move | null {
    const usable = (move: Move | undefined): move is Move =>
      !!move && ('ask' in move ? !questionsAsked.some((askedBefore) => sameQuestion(askedBefore, move.ask)) : !!itemNamed(move.guess) && !wrong.some((tried) => sameName(tried, move.guess)) && !namesGuessed.some((tried) => sameName(tried, move.guess)));
    const picked = answer ? ready?.[answer] : undefined;
    if (usable(picked)) return picked;
    while (openerQueue.length) {
      const opener = openerQueue.shift()!;
      if (!questionsAsked.some((askedBefore) => sameQuestion(askedBefore, opener))) return { ask: opener };
    }
    return ANSWERS.map((other) => ready?.[other]).find((move): move is Move => usable(move) && 'ask' in move) ?? null;
  }

  const other = (player: Player): Player => (player === 'creator' ? 'cohost' : 'creator');
  const many = (n: number) => `${numberInWords(n)} question${n === 1 ? '' : 's'}`;
  const told = (list: Tally[]) => list.map((one) => (one.gaveUp ? `gave up on ${one.card} after ${many(one.questions)}` : `${one.card} in ${many(one.questions)}`)).join(', ') || 'nothing yet';
  const tallyText = () => `The tally. You: ${told(tally.cohost)}. They: ${told(tally.creator)}.`;
  const readerLine = (n: number) => (n === 1 ? `Guess your ${deck.noun}.` : n % 2 === 0 ? `${cohostName}'s turn.` : 'Your turn.');

  function deal() {
    advanceWhenQuiet = false;
    if (turn >= turns) return;
    set.aside?.('', 'no-card');
    turn += 1;
    guesser = turn % 2 === 1 ? 'creator' : 'cohost';
    lastLineSeen = set.recentLines().at(-1) ?? '';
    card = sealed[turn - 1]!;
    asked = 0;
    counted.clear();
    wrong = [];
    guess = null;
    unconfirmed = null;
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
    openerQueue = shuffle(deck.openers ?? []);
    questionsAsked = [];
    namesGuessed = [];
    phase = 'asking';
    feelings.beat();
    const readMs = set.read(readerLine(turn));
    dealtAt = Date.now() + readMs;
    pushAt = dealtAt + PUSH_AFTER * set.pace();
    // The creator is told on the screen whose turn it is and what to do: in the first game played this
    // way they did not know it was theirs ("Oh, it's my turn. I didn't know that.") or where the card was.
    set.announce?.(guesser === 'creator' ? `Your turn to guess. A card is on YOUR head: ${cohostName} can see it and you can't. Ask yes-or-no questions, or say "I give up".` : `${cohostName}'s turn to guess. The card on its head is ${card.name}. Answer its questions yes or no.`);
    if (guesser === 'creator') {
      set.cue(
        `${turn === 1 ? 'The first card is on, and it is on THEIR head.' : 'A new card, on THEIR head this time: it is their turn to guess.'} It says: ${card.name}${card.blurb ? ` (${card.blurb})` : ''}. They cannot see it. Never say that name, any word in it, or anything that describes it. ` +
          (sheets.get(card.id) ? `THE ANSWERS, CHECKED, for your eyes only: ${sheets.get(card.id)}. Answer from these and not from memory. For a question they do not cover, answer only if you are sure; if you are not, say so in a word ("I think so." "Kind of."), because one confident wrong answer ruins their whole card. And if they catch you in a wrong answer, it was wrong: say so in a line and give them the right one. ` : 'Answer only what you are sure of: if you are not sure, say so in a word, because one confident wrong answer ruins their whole card. ') +
          'You have no card this turn. Answer their questions truthfully in a word or two. They own the thinking time after each answer. The producer counts their questions. Invite their first question once.',
        true,
        readMs + Math.random() * 300,
      );
    } else {
      plan('', false);
      set.cue(
        `${turn === 2 ? 'Now a card is on YOUR head, and it is your turn to guess.' : 'A new card, on YOUR head: your turn to guess again. Nothing you learned about your last card applies to this one.'} They can see it and you cannot, and nobody will tell you what it is. They have no card this turn: they only answer. ` +
          'For your first clue, call my_next_question now, before you say anything, and ask the question it gives you. After each answer, pass it to my_next_question and ask the next one. The producer counts your questions: fewer is better.',
        true,
        readMs + Math.random() * 300,
      );
    }
    set.publish();
  }

  /** The card is settled: named by the one wearing it, or given up on. Returns what the cohost is to be told. */
  function settle(solved: boolean): string {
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
    const quick = solved && asked <= 4;
    let beat: string;
    if (by === 'cohost' && solved) {
      feelings.feel('glee', 'won', quick ? 0.5 : 0.35, `you worked out you were ${dealt.name} in ${many(asked)}`);
      beat = lastCard
        ? `You got this card: you are ${dealt.name}, and it took you ${many(asked)}. That is credit for this card, not by itself the result of the whole game.`
        : `You were right: you are ${dealt.name}, and it took you ${many(asked)}. Enjoy the solve in your own words if the moment calls for it.`;
    } else if (by === 'cohost') {
      feelings.feel('anger', 'lost', 0.4, `you could not work out you were ${dealt.name}`);
      beat = `You are out: ${many(asked)} and you could not get it. Give up out loud in your own words. Your card was ${dealt.name}. Own the miss; the reveal belongs to them.`;
    } else if (solved) {
      feelings.feel('anger', 'lost', quick ? 0.5 : 0.3, `they worked out ${dealt.name} in ${many(asked)}`);
      beat = `They got it: they are ${dealt.name}, in ${many(asked)}. Confirm it. If a question or deduction impressed you, give them the credit straight and leave them the moment.`;
    } else {
      feelings.feel('glee', 'won', 0.4, `they gave up on ${dealt.name}`);
      beat = `They gave up, after ${many(asked)}. Their card was ${dealt.name}: reveal it and leave room for their reaction.`;
    }
    const ahead = leader(tally);
    const ending = lastCard
      ? `That was the last card. ${tallyText()} The overall result comes only from that tally: ${ahead === 'cohost' ? 'you won overall' : ahead === 'creator' ? 'they won overall' : 'the game is an overall tie'}. This tally covers today's game only. If you owe a direct answer, give it. Otherwise the conversation can end here.`
      : `${tallyText()} The card is over. You are between cards until the reader announces the next turn. Talk about what just happened if they bring it up. The next question waits for the deal.`;
    set.sound(solved ? 'win' : 'reveal');
    set.publish();
    return `${beat} ${ending}`;
  }

  /** The creator has ruled on the cohost's spoken guess. The sealed card remains authoritative. */
  function settleGuess(saidYes: boolean) {
    if (!guess || phase !== 'asking') return;
    const { name, right } = guess;
    guess = null;
    prodded = 0;
    if (right) {
      const result = settle(true);
      // A mistaken rejection is corrected by the neutral referee, not by giving the cohost a
      // character line that talks over the human or sounds as though it knew the sealed answer.
      if (!saidYes) set.read(`Referee correction. ${cohostName}'s guess is correct: ${name}.`);
      set.cue(result);
      return;
    }
    if (!wrong.some((tried) => sameName(tried, name))) wrong.push(name);
    const question = `Am I ${name}?`;
    if (!facts.some((fact) => sameQuestion(fact.q, question))) facts.push({ q: question, a: 'no' });
    plan('', false);
    if (saidYes) {
      set.read(`Referee correction. That guess is not correct: ${cohostName} is not ${name}.`);
      set.cue(`The referee corrected their yes: ${name} was a wrong guess. Do not claim the card or answer the guess yourself. Call my_next_question when the conversation is ready to continue. ${ANCHOR}`);
    }
  }

  /** The creator named their own card. */
  function creatorGotIt(toldByCohost: boolean): string {
    const result = settle(true);
    if (!toldByCohost) unconfirmed = { told: result, said: (line) => SAYS_YES.test(line) };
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
      '- What counts is the tally: how many questions each card took (a wrong guess and a hint each count as one), or that it was given up on. More cards worked out wins; between equals, fewer questions.',
      'THE RHYTHM. Nobody is in a hurry. This is recorded and cut down afterwards, so a silence or a long argument costs nothing, and the talk around the questions is what people watch.',
      'WHEN THE CARD IS ON THEIR HEAD (their turn to guess):',
      '- You have no card. You ask nothing about yourself and you guess nothing. They ask, you answer: every time.',
      '- However they word it ("Am I...", "Is mine...", "Are you...", "Do you..."), the question is about the card on THEIR head, and your answer is the truth about that card.',
      '- Give the truthful yes, no, or honest in-between. Most clues need only the answer. Save a reaction for a particular deduction that deserves one.',
      '- Only yes-or-no questions get an answer. If they ask anything else ("What colour am I?" "What letter do I start with?"), tell them, with relish, that it has to be yes or no.',
      '- If they ask for a hint, make them beg a little, then give ONE small one that narrows it without giving it away, and tell them it cost them a question. Never more than one hint in a row.',
      '- Keep their name and any identifying clues secret. Give them time to think after each answer.',
      '- If they challenge an answer, check the card facts. Own a miss, or explain a genuinely disputed fact once.',
      '- You are also the producer\'s ears. When they guess a name ("Am I Hulk?"), call creator_guessed with it, right or wrong; the producer tells you which. When they give up ("I give up", "just tell me"), call creator_gave_up.',
      'WHEN THE CARD IS ON YOUR HEAD (your turn to guess):',
      '- YOU DO NOT MAKE UP YOUR OWN QUESTIONS. Every question starts with my_next_question: call it before you speak, telling it what they answered to your last one. It hands you the question to ask (or a name to guess). Say it your way, and stop: one question at a time, and wait for the answer.',
      '- Go straight to the next question on a routine clue. If a clue kills your favorite guess or their joke gets you, let that actual moment come through.',
      '- A guess is said as a question ("Am I Thor?"), sounding sure, and then you STOP. THEY tell you if you are right, out loud, and that moment belongs to them. Never answer your own guess. If a name comes to you by yourself, say it as a question and call guess_my_card with it.',
      '- A prepared or queued guess has no ruling yet. It only becomes a guess after you actually say that name out loud, and only a clear yes-or-no answer that comes after it can rule on it.',
      '- Never repeat a question or a name already tried. A duplicate is not another tally mark; do not fill silence by saying it again.',
      '- Take their ruling on a missed guess and keep playing. A laugh or a brief admission can be the whole reaction.',
      '- When the producer tells you that you are out of questions, give up out loud and own the miss.',
      'ALWAYS:',
      '- Between cards you can talk as friends. Wait for the reader to deal before asking a game question. If you settle a disagreement, leave it there.',
      '- Never reply with a bare "Okay" or "Yeah" to something that was not a question.',
      PLAYER_LAYER,
      'ONLY TRUE THINGS: never invent what they said, what the tally is or what a card is. If you are not sure what happened, react to the mood instead of stating a fact.',
      'A separate PRODUCER runs the game. Messages starting "PRODUCER:" are from the producer, not the creator. They are the true state of the game. Never read them aloud or mention them; just act on them. If what you heard and what the producer says differ, the producer is right.',
    ].join('\n'),

    tools: [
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
    ],

    lines: [readerLine(1), readerLine(2), readerLine(3)],

    start() {
      settledAt = Date.now();
      openingCue =
        (remembered.length
          ? `You have played this creator before. One thing you remember from an EARLIER game, not this one: ${remembered[0]}. Open by needling them about it as something from last time ("last time you..."), in your own words, in one short line. `
          : 'Open with one short line of trash talk aimed at the creator, eight words or fewer: you will need fewer questions than they do. This is your first game against them, so do not mention past games. ') +
        'Do not explain the game. No card is on yet, so do not ask a question.';
      set.cue(openingCue, true);
      advanceWhenQuiet = true;
      set.publish();
    },

    onCohostSaid(line) {
      // With the card on the creator's head the cohost has none, and it asked about one anyway ("Nope.
      // Not on that one. Do I fly?"), which left the creator thinking both of them had cards. What is
      // said is said; it is told at once, so that it is not said twice.
      if ((phase !== 'asking' || guesser === 'creator') && /\b(am i|do i|did i|can i|was i|have i|is my|does my)\b[^.!?]*\?/i.test(line) && Date.now() - toldNoCardAt > 20_000) {
        toldNoCardAt = Date.now();
        const note = phase === 'asking' ? 'You have no card. Answer their questions about theirs and leave them the floor.' : 'The last question was out of turn. No card is in play. Leave it there.';
        if (set.aside) set.aside(note, 'no-card');
        else set.cue(note);
      }
    },

    onCreatorSaid(text, startedAt) {
      if (/\b(shut up|you suck|you'?re (?:so )?(?:trash|garbage|bad|dumb|stupid|cooked|an idiot|a bot|a robot)|idiot|dumbass|loser|clown|cheater|cheating|liar|lying)\b/i.test(text) && !stung.has(startedAt)) {
        stung.add(startedAt);
        feelings.feel('anger', 'insult', 0.2);
      }
      if (phase === 'solved') {
        arguedAt = Date.now();
        // Asking for the next card is enough to get it.
        if (advanceWhenQuiet && (WANTS_CARDS.test(text) || (guesser === 'creator' && PASSES_TURN.test(text)))) {
          deal();
          return;
        }
      }
      // A line the creator began before this card was dealt is about the last one.
      if (phase !== 'asking' || !card || startedAt < dealtAt - 500) return;
      if (guesser === 'cohost') hearPendingQuestion();
      last = { by: 'creator', asked: asksSomething(text), text };
      prodded = 0;
      if (guesser === 'creator') {
        // A question, a guess at a name and a hint asked for each count once, however many times the
        // sentence is heard. Repeating a question or a name later does not pad the tally either.
        const named = itemNamed(text);
        const hint = WANTS_HINT.test(text);
        const question = questionSaid(text);
        const isMove = !!named || hint || !!question;
        if (isMove && !counted.has(startedAt)) {
          counted.add(startedAt);
          countMove(named ? newGuess(named.name) : hint ? true : newQuestion(question));
        }
        if (namesCard(text, card)) creatorGotIt(false);
        else if (givesUp(text)) {
          const dealt = card;
          unconfirmed = { told: settle(false), said: (line) => namesCard(line, dealt) };
        }
        return;
      }
      // The cohost is guessing. Only a clear human ruling that began after the actual name reached the
      // room can settle it. An answer to an earlier question must never rule a merely queued guess.
      // Keep a very short unclaimed answer so a fast "yes" spoken over the tail of the real guess is
      // not lost merely because tick() receives the completed cohost line a fraction later.
      const ruling = readAnswer(text) ?? (/^\s*(?:you got it|that(?:'s| is) right)\b/i.test(text) ? 'yes' : /^\s*(?:wrong|incorrect)\b/i.test(text) ? 'no' : null);
      const answersPendingQuestion = !!(ruling && pendingQ && pendingSaid);
      if (answersPendingQuestion) {
        heard = ruling;
        questionAnswerAt = startedAt;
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
      if (phase !== 'asking' || !card) {
        return { ok: false, reason: phase === 'finished' ? 'The game is over. There is no next move.' : 'No card is in play. The reader will announce the deal. Leave the game question unspoken.' };
      }
      const dealt = card;
      if (guesser === 'creator') {
        if (move === 'my_next_question' || move === 'guess_my_card') {
          return { ok: true, result: `It is THEIR turn to guess, not yours: you have no card. Answer what they asked, truthfully, for the card on their head (${dealt.name}${dealt.blurb ? `: ${dealt.blurb}` : ''}), in a word or two, without saying the name.` };
        }
        if (move === 'creator_gave_up') return { ok: true, result: settle(false) };
        // The cohost can hear a name before the creator's transcript reaches us. Both paths use
        // the same guess ledger, so a report-first solve still costs its one question.
        const reported = deck.items.find((item) => reportedCard(name, item));
        if (reported) countMove(newGuess(reported.name));
        if (reported?.id === dealt.id) return { ok: true, result: `They are right. ${creatorGotIt(true)}` };
        return { ok: true, result: 'The answer is no. A plain answer is enough. They keep the floor.' };
      }
      // The card is on the cohost's head.
      if (move === 'creator_guessed' || move === 'creator_gave_up') return { ok: true, result: 'It is YOUR turn to guess: they have no card this turn, so they have nothing to guess or give up on. Carry on with your own questions.' };
      if (move === 'guess_my_card' || guess) {
        // The picker can be retried before or just after the named guess reaches the room.
        const named = itemNamed(move === 'my_next_question' && guess ? guess.name : name);
        if (!named) return { ok: true, result: `${name} is not one of the cards in this game, so it cannot be yours. Do not guess it. Call my_next_question instead.` };
        if (guess) {
          if (!sameName(guess.name, named.name)) return { ok: true, result: `Your earlier guess, ${guess.name}, is still pending. Do not replace it or reveal any ruling yourself. ${guess.voicedAt ? 'Wait for their answer.' : `Say "Am I ${guess.name}?" first, then wait for their answer.`}` };
          const latest = set.recentLines().at(-1) ?? '';
          if (guess.voicedAt || (latest !== lastLineSeen && GUESSES_SELF.test(latest) && namesCard(latest, named))) {
            return { ok: true, result: 'That guess is already in and has been said. Wait silently for their answer.', quiet: true };
          }
          return {
            ok: true,
            result: `That guess is already queued but has not been heard yet. Say "Am I ${guess.name}?" now, then stop and wait. There is no ruling until you have actually said it.`,
            mustSay: tokens(guess.name).filter((word) => word.length > 2),
            sayIt: `Ask the queued guess out loud now: "Am I ${guess.name}?" Then stop and wait for their answer.`,
          };
        }
        if (wrong.some((tried) => sameName(tried, named.name))) return { ok: true, result: `You already tried ${named.name}, and they ruled it out. Do not say or answer that guess again. Call my_next_question for a different move.` };
        closeQuestion(null);
        sinceGuess = 0;
        guess = { name: named.name, right: named.id === dealt.id, at: Date.now(), voicedAt: 0, reminded: false };
        return {
          ok: true,
          result: `Your guess is in. If you have not said it out loud yet, say it now, as a question: "Am I ${named.name}?" Then stop: not another word after it. They will tell you out loud whether you are right. Do not answer it yourself.`,
          mustSay: tokens(named.name).filter((word) => word.length > 2),
          sayIt: `Your guess is in, but you did not say it, so they do not know. Ask it out loud now, as a question: "Am I ${named.name}?" Then stop and wait for their answer.`,
        };
      }
      // my_next_question
      if (last.by === 'creator' && argues(last.text)) {
        const told = `They are challenging or correcting what you said: "${last.text.slice(-140)}" Pause the game move. If their correction is real, acknowledge it plainly; if you genuinely disagree, explain the factual reason once. Do not argue by default, and ask no new question until this is settled.`;
        return { ok: true, result: told, sayIt: told };
      }
      const hadQuestion = !!pendingQ;
      const reportedAnswer = typeof args.their_answer === 'string' ? readAnswer(args.their_answer) : null;
      const answer = heard ?? reportedAnswer;
      hearPendingQuestion();
      if (pendingQ && !pendingSaid) return askQueued(pendingQ);
      // An identical tool call can arrive twice, including after the line was spoken. Wait for a
      // new human turn. A changed voice report still works when local transcription is delayed.
      if (pendingSaid && !heard && last.by !== 'creator' && (!reportedAnswer || reportedAnswer === answerThatPickedIt)) {
        return { ok: true, result: 'They have heard the question. Wait silently for their answer.', quiet: true };
      }
      closeQuestion(answer);
      if (asked >= COHOST_GIVES_UP_AT || wrong.length >= COHOST_WRONG_AT_MOST) return { ok: true, result: settle(false) };
      const next = nextMove(hadQuestion ? answer : 'no');
      if (!next) return { ok: true, result: 'Nothing is prepared this time. Ask ONE new yes-or-no question about your own card, from what they have told you about it so far. Then stop and wait.' };
      if ('guess' in next) {
        const named = itemNamed(next.guess)!;
        sinceGuess = 0;
        guess = { name: named.name, right: named.id === dealt.id, at: Date.now(), voicedAt: 0, reminded: false };
        return {
          ok: true,
          result: `No question this time: it is time to guess. Say your guess as a question, sounding sure of it: "Am I ${named.name}?" Then stop: not another word after it. They will tell you out loud whether you are right.`,
          mustSay: tokens(named.name).filter((word) => word.length > 2),
          sayIt: `Say your guess now, as a question, sounding sure: "Am I ${named.name}?" Then stop and wait for their answer.`,
        };
      }
      sinceGuess += 1;
      plan(next.ask, false, answer);
      return askQueued(next.ask);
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
      const line = set.recentLines().at(-1) ?? '';
      const fresh = line !== lastLineSeen;
      if (fresh) lastLineSeen = line;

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
        if (phase === 'solved' && fresh && WANTS_CARDS.test(line) && since >= 2000) return void deal();
        const due =
          phase === 'intro'
            ? (set.recentLines().length > 0 && quiet >= 1500 * pace) || since >= FIRST_CARD_AT_LATEST * pace
            : (since >= NEXT_CARD_AFTER * pace && quiet >= (arguedAt > settledAt ? NEXT_CARD_GAP_ARGUING : NEXT_CARD_GAP) * pace) || since >= NEXT_CARD_AT_LATEST * pace;
        if (due) deal();
        else if (phase === 'intro' && !openingAskedAgain && since >= 5000 && quiet > 0 && set.recentLines().length === 0) {
          openingAskedAgain = true;
          set.cue(openingCue, true);
        }
        return;
      }
      if (phase !== 'asking' || !card || now < dealtAt) return;

      if (guesser === 'creator') {
        if (fresh) {
          last = { by: 'cohost', asked: false, text: line };
          prodded = 0;
        }
        if (quiet < 1000) return;
        if (last.by === 'creator') {
          // They asked, and the cohost has not answered: the one wait that is short.
          if (prodded === 0 && quiet >= COHOST_OWES_AFTER * pace) {
            prodded = 1;
            set.cue(
              argues(last.text)
                ? `They challenged or corrected you: "${last.text.slice(0, 140)}" Check the actual card and your checked answers. If they are right, acknowledge the correction plainly; only if they are wrong, explain the factual reason once. ${ANCHOR}`
                : `They said: "${last.text.slice(0, 140)}" and you have not answered. Answer it now, truthfully, for the card on their head (${card.name}), in a word or two, without saying the name.`,
              true,
            );
          }
        } else if ((prodded === 0 && quiet >= NEEDLE_AFTER * pace) || (prodded === 1 && now - prodAt >= NEEDLE_AGAIN_AFTER * pace && quiet >= 5000 * pace)) {
          // Thinking time belongs to the guesser. The first note keeps the cohost quiet; only after a
          // second long wait may it give one neutral turn reminder.
          prodded += 1;
          prodAt = now;
          if (prodded === 1) set.cue(`They are thinking about their card${asked ? `, ${many(asked)} in` : ''}. Leave the silence open: do not heckle, prompt, or give a clue.`);
          else set.cue(`They seem genuinely stuck. Neutrally remind them once that it is still their turn and they can ask a yes-or-no question, request a hint, guess, or give up. No jab and no clue. ${ANCHOR}`, true);
        }
        if (now >= pushAt) {
          pushAt = now + PUSH_AGAIN_AFTER * pace;
          // Not urgent enough to make it speak: it reaches the cohost with whatever it is next told.
          set.cue(`This card is dragging: ${many(asked)} so far. Next time you answer, tell them how many that is and dare them to guess or give up.`);
        }
        return;
      }

      // The card is on the cohost's head.
      if (fresh) {
        const question = questionSaid(line);
        const stands = last.by === 'cohost' && last.asked && !question;
        if (!stands) {
          last = { by: 'cohost', asked: !!question, text: line };
          prodded = 0;
        }
        // A picker/tool call only queues a guess. It is not a guess in the room, cannot be ruled on and
        // does not count until the fresh line actually contains that name. If the cohost says a
        // different name, the spoken name is the guess; the secret queued result never leaks.
        const spokenName = GUESSES_SELF.test(line) ? itemNamed(line) : undefined;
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
          const firstTime = newQuestion(own);
          if (pendingQ && sameQuestion(own, pendingQ)) pendingSaid = true;
          else if (firstTime) {
            closeQuestion(null);
            sinceGuess += 1;
            plan(own, true);
          }
          countMove(firstTime);
        }
      }
      if (guess) {
        if (guess.voicedAt && !guess.reminded && quiet >= GUESS_ANSWER_AFTER * pace) {
          guess.reminded = true;
          set.announce?.(`Please answer ${cohostName}'s guess yes or no.`);
          set.cue(`The spoken guess is waiting for the creator's yes-or-no ruling. Leave them room. Do not answer it yourself and do not reveal whether it is right.`);
        } else if (!guess.voicedAt && now - guess.at >= QUEUED_GUESS_REMINDER_AFTER * pace) {
          guess.at = now;
          set.cue(`Your guess at ${guess.name} is only queued; nobody has heard it and there is no ruling yet. Say "Am I ${guess.name}?" out loud, then stop and wait.`, true);
        }
        return;
      }
      if (quiet < 1000) return;
      if (last.by === 'creator') {
        // They answered (or said something) and the cohost has not gone on.
        if (prodded === 0 && quiet >= COHOST_OWES_AFTER * pace) {
          prodded = 1;
          set.cue(
            argues(last.text)
              ? `They challenged or corrected you: "${last.text.slice(0, 140)}" Pause the next move. Accept a real correction plainly; only if you genuinely disagree, explain the factual reason once. ${ANCHOR}`
              : `They said: "${last.text.slice(0, 140)}". Call my_next_question with their answer and ask your next question.`,
            true,
          );
        }
      } else if (last.by === 'cohost' && last.asked) {
        if ((prodded === 0 && quiet >= NEEDLE_AFTER * pace) || (prodded === 1 && now - prodAt >= NEEDLE_AGAIN_AFTER * pace && quiet >= 5000 * pace)) {
          prodded += 1;
          prodAt = now;
          if (prodded === 1) set.cue('They are thinking about your question. Leave the silence open: do not needle them, repeat it, or ask another one.');
          else set.cue(`They may be unsure what you asked. Repeat the same question once, plainly and neutrally, without changing it or adding a jab. ${ANCHOR}`, true);
        }
      } else if (prodded === 0 && quiet >= NOBODY_ASKING_AFTER * pace) {
        prodded = 1;
        set.cue('Nobody is asking anything. Call my_next_question and ask your next question about your own card: one question.', true);
      }
    },

    state,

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
      const out: string[] = [];
      const gaveUp = tally.creator.filter((one) => one.gaveUp).at(-1);
      if (gaveUp) out.push(`in an earlier game of Who Am I they gave up on ${gaveUp.card} after ${many(gaveUp.questions)}`);
      const slow = tally.creator.filter((one) => !one.gaveUp && one.questions >= 8).at(-1);
      if (slow) out.push(`in an earlier game of Who Am I it took them ${many(slow.questions)} to work out they were ${slow.card}`);
      const ahead = leader(tally);
      if (phase === 'finished' && ahead) out.push(ahead === 'cohost' ? 'you beat them at Who Am I, on fewer questions' : 'they beat you at Who Am I, and you want it back');
      return out.slice(-3);
    },
  };
  return api;
}
