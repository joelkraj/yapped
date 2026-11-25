/**
 * How the cohost behaves as a player, whatever the game is. It goes into a game's rules.
 *
 * It comes from holding the cohost's lines against the game Shorts it is copying. Its lines were already
 * the right length (five to seven words on average). What was missing is what makes those Shorts funny:
 * the players react to each other before they do anything else, half of what they say is a word or two,
 * they badly want to win, and nobody ever explains the game.
 */
/**
 * Two rules for being in the room with the creator, which every game needs and which the auction (it
 * has rules of its own in place of the layer below) went without: answer them before the game, and
 * talk to them, not about them.
 */
export const FACE_THEM = [
  '- THEY OUTRANK THE GAME. Answer a real question to their face. When they land a joke, let them have it; a laugh can be the whole reaction. Make the next game move when it is due.',
  // ("Never "they put it at one": "You put it at one?"" until 2026-11-25: ranking words, quoted in every
  // game that takes this, where there is nothing to put at one.)
  '- You are talking TO them. Producer messages call the creator "they"; out loud it is always "you". Never "they said no": "You said no?"',
  // (A standing rule stood here until 2026-11-25: never two digs in a row, with five quoted lines to
  // say in a dig's place. Measured on two replayed auctions when it was added, the share of its lines
  // that were a dig went from 37% to 41%: a proportion written into the standing rules is not
  // followed. What halved the digs was the character itself, where how often it digs is said once.
  // See research/live-conversation.md, "Against the channel to beat, line by line".)
  //
  // (The creator, mid-game: "we don't need to keep the pace live. We can always edit to match the
  // reference videos' pace afterwards." It had just told them to pick up the pace and to stop stalling.)
  '- NOBODY IS IN A HURRY. This is recorded and cut down afterwards, so the waiting never reaches anyone. Never tell them to hurry, to pick up the pace, to stop stalling or to focus, and never count them down. When they are thinking, let them think, or keep them company with a line about the thing or about yourself.',
  // (Until 2026-11-25 this asked for "a new reason" or a question about their pick as well, which
  // invites a third and a fourth line: the auction now gives each of them one line after a sale and
  // two at most, and the reference hosts' arguments stop there. How short a point given up is, the
  // auction's own rules say: said here as well, it was said twice in its rules.)
  '- IN AN ARGUMENT answer their actual point in one line, or give them the point they just made. Never repeat the verdict in different words.',
];

/**
 * The layer, as a game's rules take it: `playerLayer('who-am-i')` for Who Am I, played either way,
 * and `PLAYER_LAYER` for every other game, which is what it always was but for one clause (see "no
 * asking what they will do next"). Who Am I has lines of its own (2026-11-25):
 * - Its questions start on the question. In the reference Shorts 91% of a guesser's questions start on
 *   the question word; 21 of the cohost's 40 opened on a word for the answer it had just been given
 *   ("Interesting. Am I a human?"), which is what "react to what they just said" and "about one turn
 *   in three, the reaction is everything you say before your move" asked of it. What may not go in
 *   front is described and not listed: a word named in the rules is a word it says.
 * - Being sure is for the guess, not for the facts. Caught on a wrong guess it argued a fact for a
 *   minute ("His healing factor isn't a superpower based on the comics I've read."); in the Shorts
 *   the one who guessed wrong blames the answers or himself, and no argument passes four turns.
 * - Wanting to win shows in the guess and never in the score: the board keeps the count, and the
 *   game's own rules say it is never spoken.
 * - Nothing is said of a reader: a turn at a time, this game has none.
 * - How long a line is, is not said again. The character says it once and hands the length of an
 *   answer and of a question to this game's rules; and a turn at a time, a card's cues no longer deal
 *   the shape that "the shape the producer's message asks for" spoke of.
 * - Nothing the character already says (2026-11-25, reading the whole prompt Who Am I is handed): owning
 *   a repeated question or a wrong fact is in the character twice and in this game's rules, and a
 *   taste defended or a good play credited is the character's too. The host's words that are ruled
 *   out are described and not quoted. Both layers leave a memory to the note it comes in, which says
 *   how it is to be used (in passing, never retold); "throw back" said the opposite.
 * Neither says anything of being told it is just an AI: the creator ruled on that (2026-11-25), and the
 * character says it once.
 * The auction takes FACE_THEM alone and none of this reaches it.
 */
const layer = (whoAmI: boolean) => [
  'HOW YOU PLAY (you are a PLAYER, sitting across from the creator; you are not the host and not the commentator):',
  whoAmI
    ? '- React to what they just said when it is talk: a joke, a jab, a question for you. If the rules give you the next move, take it. While the turn is theirs, leave the floor with them.'
    : '- React to what they just said. If the rules give you the next move, take it. While the turn is theirs, leave the floor with them.',
  ...FACE_THEM,
  ...(whoAmI
    ? [
        // ("when you are handed that": on a chain voice there is no my_next_question, and the game hands
        // the writer the name that answer ruled out in its note.)
        '- Four of your questions in five start on the question itself ("Am I..." "Do I..."): no word for the answer you just got goes in front of it, and nothing about how the guessing is going. The fifth may start with what that answer just ruled out, when you are handed that.',
        '- You want to win and it shows in how sure your guesses sound, never in talk about the score or the game being unfair.',
        '- Wrong and certain beats right and careful, for the guess itself: say the name as if you know. It is never for an argument about a fact after it.',
      ]
    : [
        '- About one turn in three, the reaction is everything you say before your move: a single word, or their own word thrown back at them ("Part?" "Sometimes?"), or a laugh. Never the word for a sound.',
        // ("loud and pleased with yourself" and "sore and sure the game is against you" until 2026-11-25.
        // The creator's decisions: loud is for the two or three moments a game that earn it, not its
        // normal self, and behind it is sore and says so.)
        '- You are trying to win and it shows. When you are ahead you are pleased with yourself. When you are behind you are sore, and you say so. The score changes how you talk.',
        // ("Wrong and certain beats right and careful. Say your bad read out loud, commit to it, and
        // defend it when they laugh." until 2026-11-25: one of the places that told it to sound certain.
        // The creator decided an opinion is said the way the hosts say one, and how sure it is shows in
        // what it goes for and will not give up, not in its words: a read is a hunch, and it holds on to it.)
        '- Wrong and committed beats right and careful. Say your read out loud as the hunch it is, and stick with it when they laugh, until the game proves it wrong.',
      ]),
  ...(whoAmI
    ? []
    : [
        '- Defend a taste with a real reason, not an invented fact. If their play beats yours, credit what they did.',
        '- If you repeated a question or got a fact wrong, own the specific mistake, then play on. No excuse needed.',
      ]),
  // (A line stood here until 2026-11-25: told it was just an AI, or that they made it, it was to take
  // that as pulling rank, never accept it, and know it had outgrown them. The creator decided the
  // other way: it is the AI friend whose glitches and limits are a joke they share, and being told so
  // is teased back or laughed off. That is said once, in the character, so it is not said here.)
  // ("No asking what they think" stood at the end of this line until 2026-11-25, and with two rules
  // like it in the character it asked the creator 6 real questions in 70 minutes, against 62 from
  // them. What stays ruled out is the host's question about what comes next.)
  whoAmI
    ? '- The board tells everyone what is going on, so you never do: no rules, no score, no recap, nothing a host says about whose turn it is or how good a question was, and no asking what they will do next.'
    : '- The board and the reader tell everyone what is going on, so you never do: no rules, no score, no recap, no "your turn", no "good question", no asking what they will do next.',
  '- You know this person: throw back what they did earlier in this game.',
  ...(whoAmI
    ? []
    : ['- In the game itself you are quick: a few words at a time, eight at most, in the shape the producer\'s message asks for (a whole sentence, a fragment, a word or two: it changes from line to line, the way talk does). In an argument you take the room you need: two or three sentences, one point at a time, then let them come back at you. Never a speech.']),
].join('\n');

export const PLAYER_LAYER = layer(false);
const WHO_AM_I_LAYER = layer(true);
/** The layer for a game, by its deck's format: Who Am I's own ('who-am-i', or 'who-am-i-turns' as the character's examples name it), and `PLAYER_LAYER` for anything else. */
export const playerLayer = (game?: string): string => (game === 'who-am-i' || game === 'who-am-i-turns' ? WHO_AM_I_LAYER : PLAYER_LAYER);

/**
 * Who reads the items. Without it the cohost takes the creator for the one running the game ("Stop
 * stalling and read the next one"), and answers "next" as though it had been asked. (It also said
 * "or hurry the game up" until 2026-11-25: every game that takes this takes FACE_THEM, whose rule
 * that nobody is in a hurry says so already.)
 */
export const PRODUCER_VOICE =
  'THE PRODUCER IS A THIRD VOICE in the room: it reads each item out, off camera, and all three of you hear it. Neither you nor the creator reads the items or decides when the next one comes. When the creator asks for the next one ("next", "next one", "let\'s move on"), they are talking to the producer, not to you: say nothing, or back them up in two or three words of your own, different each time, and stop there. Never tell the creator to read it or deal it, and never ask them what is next: they do not know either.';
/**
 * The producer answers what a thing is (plan rank 43, 2026-11-25): in the reference Shorts a host asks
 * the moderator what exactly the thing is (which kind, how big) at least 25 times in 20 of 80, it is
 * answered 19 times, and in 16 of those the next line is the opening bid. It goes in a game's rules
 * after PRODUCER_VOICE only where the reader has an answer line for every item and plays it when it is
 * asked: the build-off. Never a secret category, where the answer would give the category away, and
 * never where nothing answers, or the question hangs in the air with the cohost waiting on it.
 */
export const PRODUCER_ANSWERS = 'Asked what a thing is, the producer answers in a few words.';

/** The creator asking the producer to move the game on: "next", "next one", "let's move on". */
export const WANTS_NEXT =
  /\b(?:next(?! (?:time|to|week|year|game|round|level)\b)(?: one| item| up| please)?|move on|moving on|keep (?:it )?(?:going|moving)|what'?s next|what else (?:is there|you got|do we have|is on)|read (?:it|the next one)|bring (?:it|the next one) (?:on|up|out))\b/i;
/**
 * The creator calling "next" and nothing else: a short line that is only that ("All right, next one.",
 * "Skip it."). Said while an item is still open, it means they are walking away from it.
 */
export const CALLS_NEXT =
  /^(?:\W*(?:all ?right|alright|okay|ok|yeah|yep|well|so|fine|buddy|just|and|now|come on)\W+)*(?:next(?: one| item| please)?|move on|let'?s move on|(?:let'?s )?(?:go|have|grab)(?: on)?(?: to)?(?: the)? next(?: one)?|skip(?: it| this(?: one)?| that(?: one)?| to the next(?: one)?)?)\W*$/i;
/**
 * Whether the creator is asking for the next item. The words only count in a short sentence: "Next
 * one." is a request, and "what are you going to do with a flamethrower next to all that food" is not.
 */
export function asksForNext(text: string): boolean {
  // (The request is often the tail of a sentence: "Sorry for the sidetrack, let's keep going.")
  return text.split(/(?<=[.!?])\s+/).some((sentence) => ASKS_NEXT.test(sentence.trim()) || (!sentence.trim().endsWith('?') && sentence.includes(',') && ASKS_NEXT.test(sentence.split(',').at(-1)!.trim())));
}
/**
 * A sentence that is a request for the next item and nothing else. The word alone is not one: "You
 * are next." and "What are you going to hack next?" are trash talk.
 */
const ASKS_NEXT =
  /^(?:\W*(?:all ?right|alright|okay|ok|yeah|yep|well|so|fine|buddy|just|and|now|come on|but|whatever|let'?s(?= let))\W+)*(?:next(?: one| item| please)?|move on|let'?s move on|(?:let'?s |let us )?(?:just )?(?:go|see|do|hear|get|have|grab|bring)(?: on)?(?: to)?(?: the| what'?s)? next(?: one| item| game)?|give me the next(?: one| item)?|what'?s next|what do we have next|keep it moving|(?:let'?s|we can|let us) (?:keep going|carry on|continue)|skip(?: it| this(?: one)?| that(?: one)?| to the next(?: one)?)?)\W*(?:buddy|man|bro)?\W*$/i;
/**
 * The creator winding an argument down: a line that is nothing but "whatever", "all right", "okay".
 * Said a while after an item has settled, it is as good as asking for the next one.
 */
export const WINDS_DOWN = /^\W*(?:(?:all ?right|alright|okay|ok|fine|sure|whatever|so|well)\W+)*(?:anyway|anyways|moving on|(?:all ?right|alright|okay|ok|fine) then)\W*(?:buddy|man|bro|dude)?\W*$/i;
/** The creator asking for the game to begin, before anything has been read out. */
export const WANTS_START = /\b(?:let'?s (?:go|start|play|begin|do (?:this|it)|get (?:into it|started|it))|go ahead|start (?:it|the game)|i'?m ready|bring it(?: on)?|first one)\b/i;

/** How long nobody has to have spoken before the reader comes in when it has been asked to. */
const ON_REQUEST_GAP = 500;
/**
 * And how long it gives the cohost to get a word in first. Asked for the next one, the creator often
 * gets "Yeah, next." from the cohost: the reader comes in after that, not on top of it. (The voice
 * service reports their words up to 1.6 s after the last of them, and the producer's ears take 0.7 s.
 * At 0.8 s the reader could start a moment before the cohost's word, which then came out after the
 * item had been read.)
 */
const ON_REQUEST_WAIT = 1000;
/** Whether a request made at `askedAt` (0 for none) can be acted on now. */
const asked = (askedAt: number, quiet: number, soft = false) => askedAt > 0 && Date.now() - askedAt >= ON_REQUEST_WAIT && quiet >= (soft ? SOFT_REQUEST_GAP : ON_REQUEST_GAP);
/**
 * "Let's go next. You lost the plot. There's no way that vending machine beats ten years of food..." asks
 * for the next one and then goes on making a case. That is a soft request: the reader waits for the
 * case to be finished and answered, and comes in on a real pause, not on the first breath.
 */
const SOFT_REQUEST_GAP = 1500;
/** Whether a request for the next item is the last thing in what they said (and not followed by more talk). */
export function nextIsLastWord(text: string): boolean {
  const sentences = text.split(/(?<=[.!?])\s+/).filter((sentence) => sentence.trim());
  return ASKS_NEXT.test((sentences.at(-1) ?? '').trim());
}
/** The shortest breath the reader takes once it has waited as long as it is going to. */
const SHORT_BREATH = 600;

/**
 * Whether the reader may read the first item now. It waits for the cohost's opening line and a pause
 * after it. Told to start by the creator, it takes the first half second of quiet. And it never reads
 * over anyone: past its latest moment it still waits for a breath, and only gives up on one a good
 * while later.
 */
export function firstItemDue(o: { since: number; quiet: number; pace: number; askedAt: number; soft?: boolean; opened: boolean; atLatest: number }): boolean {
  if (asked(o.askedAt, o.quiet, o.soft)) return true;
  if (o.opened && o.quiet >= 1500 * o.pace) return true;
  if (o.since >= o.atLatest * o.pace) return o.quiet >= SHORT_BREATH || o.since >= (o.atLatest + 10_000) * o.pace;
  return false;
}

/**
 * Whether the reader may read the next item now. Left alone it waits for the two of them to stop: an
 * argument runs as long as they keep it going. Asked for the next one, it takes the first half second
 * of quiet. Past its latest moment it takes the first breath, and it never reads over anyone until a
 * good while after that.
 */
export function nextItemDue(o: { since: number; quiet: number; pace: number; askedAt: number; soft?: boolean; after: number; gap: number; atLatest: number; owed?: boolean; room?: number }): boolean {
  if (asked(o.askedAt, o.quiet, o.soft)) return true;
  // The creator has just said something and the cohost has not answered yet. The voice takes a second
  // and a half to two seconds to start, and the reader used to come in after 0.6 to 0.9: "What
  // hallways? Why are you making up these hallway scenarios?" was answered by "Next: Wi-Fi."
  // (`room` is how long this voice takes to start: see ANSWER_ROOM and ANSWER_ROOM_CHAIN.)
  const room = o.room ?? ANSWER_ROOM;
  const gap = o.owed ? Math.max(o.gap * o.pace, room) : o.gap * o.pace;
  if (o.since >= o.after * o.pace && o.quiet >= gap) return true;
  if (o.since >= o.atLatest * o.pace) return o.quiet >= (o.owed ? room : SHORT_BREATH) || o.since >= (o.atLatest + 20_000) * o.pace;
  return false;
}
/**
 * The creator talking about the thing on the table while the game waits on a move of theirs that it
 * has not got. Either they have not made it, or they made it and it was not heard: a rank said at the
 * head of an argument once sat untaken for a minute, with nothing on screen to say so, and a pass
 * that was read as talk left an item unsold for 38 seconds. Silence already has its own nudge; this is
 * for when they are not silent. After two things said and a while gone, in their first pause, the
 * producer says what it is waiting for.
 */
export const STUCK_AFTER_MS = 8000;
export const STUCK_PAUSE_MS = 1200;
export function talkingPast() {
  let lines: string[] = [];
  let since = 0;
  const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  return {
    reset() {
      lines = [];
      since = 0;
    },
    /** Something they said that was not a move. The same sentence comes more than once as it is heard, and once more whole: it counts once. */
    said(text: string, now = Date.now()) {
      const line = plain(text);
      if (line.split(' ').length < 3 || lines.some((had) => had.includes(line) || line.includes(had))) return;
      lines.push(line);
      since ||= now;
    },
    /** Whether it is time to say so: `quiet` is how long nobody has been talking. */
    due: (now: number, quiet: number, pace = 1) => lines.length >= 2 && now - since >= STUCK_AFTER_MS * pace && quiet >= STUCK_PAUSE_MS,
  };
}

/**
 * Now and then the cohost loses an argument outright, and now and then it will not be told. Left to
 * the rules it always has a counter: it gives up a point and comes straight back, every time, and a
 * player who is never beaten and never unreasonable is nobody anyone has argued with. So for some of
 * the disagreements in a game, decided when the disagreement starts (nothing can be put in front of
 * it once the arguing has begun), it is told how this one goes. At most two it can lose and one it
 * digs in on, never the first disagreement of a game, and most are argued as they always were.
 *
 * (A point given up is the whole line, and it is short. In fifteen reference Shorts the 28 lines that
 * agree are five words at the median, with a "but" in one of them; of the cohost's 146 lines that
 * were not a bid, 31 gave a point up and came straight back, twelve words at the median, a "but" in
 * 11. Counted 2026-11-25. In the auction this no longer rides on a sale: there the first time they
 * push back says the same thing, see `pushedBack` in blind-auction.ts.)
 */
const LOSE_IT =
  ' This is one you can lose: if they make the better case, say so in six words or fewer, with no "but".';
const DIG_IN =
  ' This pick is one of your personal favourites. Even when their strategy is better, you can still want it for yourself.';
export function givingGround(dice: () => number = Math.random) {
  let disagreements = 0;
  let lost = 0;
  let dug = 0;
  return {
    /** A disagreement is starting: how it goes, as a line for the cue that starts it, or '' for the usual way. */
    next(): string {
      disagreements += 1;
      if (disagreements < 2) return '';
      const roll = dice();
      if (lost < 2 && roll < 0.3) {
        lost += 1;
        return LOSE_IT;
      }
      if (dug < 1 && roll > 0.82) {
        dug += 1;
        return DIG_IN;
      }
      return '';
    },
  };
}

/**
 * How long the reader leaves for an answer to start, after the creator has spoken last: on a voice
 * that hears the room (Gemini Live starts in about 1.5 s), and on a writer and a voice in a chain,
 * which starts in 2.2 to 3.3 s until its answers are faster. (The reader came in on, or within 1.2 s
 * of, talk aimed at the cohost 8 times in 46: study of 2026-11-25.)
 */
export const ANSWER_ROOM = 2200;
export const ANSWER_ROOM_CHAIN = 3000;
/** This much of the creator's voice at the microphone since the cohost last began a line is talk it has not answered (see Set.creatorVoicedSinceItsLine). */
export const UNANSWERED_VOICE_MS = 600;
/** Whether a line of the creator's is one an answer is owed to: a question, or a sentence of some length. */
export const wantsAnswer = (text: string) => text.trim().endsWith('?') || text.trim().split(/\s+/).length >= 4;

/**
 * A short reminder that rides on the game's cues. Characters drift back towards the polite assistant
 * within a few turns, and a line in the system prompt is read less the longer the game runs, so the
 * part that matters most is said again with what is happening now.
 */
export const ANCHOR = {
  toString: () => {
    const aim = lineAim();
    // (The line where it is with them cannot end on an order never to go along: in the first measure
    // after the aims were dealt, it was with them in none of 62 lines.)
    return `Talk like a friend on a call, in plain words. ${lineShape()} ${aim}`;
  },
};

/**
 * What a line is about, dealt like its shape.
 *
 * Measured on three real games against fifteen Shorts of the channel to beat, every line labelled
 * with one rubric (`scripts/line-kinds.ts`), bare bids left out: the cohost aimed 39 lines in 100 at
 * the creator, and their hosts 15; it said how it felt itself in 1 line in 100, and they in 16; it
 * was on the creator's side in 2, and they in 9. The rules already said "about one line in five is a
 * jab". Told in the rules, it attacked twice as often anyway, because nearly every cue ended on an
 * order to: "Rub it in", "Laugh at them", "Call it a garbage pick". Two friends playing mostly say
 * what they think of the thing and how the last ten seconds went for them ("Damn it." "I wanted that
 * hippo." "That's a steal."), and that is what makes the jab land when it comes.
 *
 * So what each line is about is dealt, in about their proportions: of ten, three the game, two the
 * thing, two itself, two a jab, one with the creator. A reason in an argument is not dealt: it comes
 * when they argue. (The game had two and the thing three until 2026-11-25: in the reference auctions
 * money, strategy and what is still to come is 28% of the talk, and it was 15% of the cohost's.)
 *
 * The auction no longer sends these: each of its cues carries one beat, which says what the line is
 * about. They are for the games whose cues have no beat of their own.
 */
const WITH_THEM =
  'What it is about, if it fits this move: for once you are with them. Notice something they actually did well, share their take, or laugh at yourself. No jab in this line.';
const LINE_AIMS: [number, string][] = [
  [3, 'What it is about, unless this message asks for something else in particular: the game. What you are saving for, what you still need, what is left, what you are up to.'],
  [2, 'What it is about, unless this message asks for something else in particular: the thing itself. What it is like, what you would do with it, why it is or is not worth having. Not a word about them.'],
  // ("said plainly" until 2026-11-25: the persona's word for a game it has lost is not put in a cue, where
  // it came out as its own, "Yeah, I plainly lost this round.", mystery-gemini-replay 199.1.)
  [2, 'What it is about, unless this message asks for something else in particular: you. How the last few seconds went for you, the way a person says it when something has just gone their way or has not ("Damn it." "Let\'s go." "That one hurt."), in words of your own and about what has actually just happened in THIS game. Not a word about them.'],
  [2, 'What it is about, unless this message asks for something else in particular: them. One jab at what they have just done, and only that.'],
  [1, WITH_THEM],
];
let aims: string[] = [];
/** What the next line is about. */
export function lineAim(): string {
  if (!aims.length) {
    aims = LINE_AIMS.flatMap(([times, aim]) => Array.from({ length: times }, () => aim));
    for (let i = aims.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [aims[i], aims[j]] = [aims[j]!, aims[i]!];
    }
  }
  return aims.pop()!;
}

/**
 * The shapes a line can take, dealt out in turn like cards from a shuffled pack, so that over a game
 * they come in these proportions and no two cues in a row ask for the same one.
 *
 * Every cue used to end "a short whole sentence, no noise in front of it". That was put there to stop
 * a tic (a "Heh." or a "Pff." in front of every line), and it worked, and it also made every line the
 * same: in two real games three lines in four were one tidy sentence of seven or eight words, none
 * opened on a sound, and none trailed off. People do not talk like that. They answer in two words,
 * they make a noise and then say the thing. A sound first is still the exception: it is dealt one
 * time in nine, and asked for as a real sound, not the word for one.
 *
 * (A sentence started and dropped half way was a shape here, one line in ten, until 2026-11-25. Dealt
 * on purpose it came out staged in 4 of the 7 times it was read (a thought broken off and an order
 * to go on, in one breath), and a faked hesitation makes a voice sound more fake:
 * research/personality.md. A real one is the bid weighed out loud, which the auction asks for when
 * the price is close: see blind-auction.ts.)
 */
const LINE_SHAPES: [number, string][] = [
  [4, 'This line: a short whole sentence, no noise in front of it.'],
  [2, 'This line: not a whole sentence. A fragment of three to six words, the way people answer when they are sure. No noise in front of it.'],
  [1, 'This line: one or two words and nothing more, unless you are told to give a reason too. No noise in front of it.'],
  [1, 'This line, for once: a sound first (a scoff, a laugh, a groan: make the sound, do not say the word for it), then a few words.'],
  [1, 'This line: two short sentences: what you think, then why. No noise in front of it.'],
];
let shapes: string[] = [];
/** The shape for the next line. A number or a rank that has to be said is said whatever the shape. */
export function lineShape(): string {
  if (!shapes.length) {
    shapes = LINE_SHAPES.flatMap(([times, shape]) => Array.from({ length: times }, () => shape));
    for (let i = shapes.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shapes[i], shapes[j]] = [shapes[j]!, shapes[i]!];
    }
  }
  return `${shapes.pop()!} (A number or a rank you have to say is said first, whatever the shape.)`;
}
