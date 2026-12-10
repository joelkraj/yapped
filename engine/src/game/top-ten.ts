import type { GameAction, GameItem, Player, TopTenDeck, TopTenState, TopTenTally } from '@yapped/shared';
import { createFeelings } from '../cohost/feelings.js';
import type { Game, GameOptions, Set } from './game.js';
import { ANCHOR, PLAYER_LAYER, givingGround } from './player.js';
import { numberInWords } from './spoken.js';
import { givesUp } from './who-am-i-turns.js';
import { WANTS_CARDS, namesCard, tokens } from './who-am-i.js';

// Pacing at normal speed, in ms. The creator's pace setting scales all of it.
const FIRST_LIST_AT_LATEST = 12_000;
/** After a list is over, the next one waits at least this long, and then for this much unbroken silence. */
const NEXT_LIST_AFTER = 5000;
const NEXT_LIST_GAP = 5000;
const NEXT_LIST_GAP_ARGUING = 9000;
const NEXT_LIST_AT_LATEST = 120_000;
/** The creator has named something and the cohost has not told them whether it is on the list. */
const COHOST_OWES_AFTER = 4000;
/** The one guessing has gone quiet: the creator is left a good while, the cohost hardly at all. */
const CREATOR_STUCK_AFTER = 14_000;
const CREATOR_STUCK_AGAIN_AFTER = 20_000;
const COHOST_NEXT_GUESS_AFTER = 2500;
/** A line of the creator's is looked at for guesses once it has stopped changing for this long. */
const JUDGE_AFTER = 900;
/** How many names that are not on the list end a turn. */
export const MISSES_ALLOWED = 5;

function shuffle<T>(items: T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** Who is ahead: more of their list found, and between equals, fewer names got wrong. Null for a tie. */
export function topTenLeader(tally: Record<Player, TopTenTally[]>): Player | null {
  const found = (player: Player) => tally[player].reduce((sum, one) => sum + one.found, 0);
  const missed = (player: Player) => tally[player].reduce((sum, one) => sum + one.misses, 0);
  if (found('creator') !== found('cohost')) return found('creator') > found('cohost') ? 'creator' : 'cohost';
  if (missed('creator') !== missed('cohost')) return missed('creator') < missed('cohost') ? 'creator' : 'cohost';
  return null;
}

/** What a small model is asked about a line of the creator's while they are guessing a list. */
const JUDGE = (title: string) =>
  `Two friends are playing a guessing game on camera. One of them is trying to name the entries of a top ten list: ${title}. You are given one thing that player just said. If they put forward one or more specific names as GUESSES for the list, reply with just those names, one on each line, spelled the usual way. If they named nothing as a guess (they are thinking out loud, asking a question, arguing, reacting, or saying they will come back to something), reply with the single word NONE. A name they are only reaching past on the way to the one they mean is not a guess ("What's that thing called, was it New Orleans? No, Portland. What is the state called?" names nothing: they are hunting for a state and have not found it). Neither is a name that is not the kind of thing the list is of (a city, when the list is of states), nor one they take back in the same breath. When in doubt, NONE: a wrong name costs them one of their few misses. Nothing else.`;

/**
 * Guess the Top 10, the way it is played in the clips ("Guess the top 10 most recognizable
 * superheroes in the world").
 *
 * A list of ten is kept from the one guessing. They name things they think are on it. Each one that
 * is goes up on the board at its place ("Batman's on the list. He's number three."); each one that is
 * not is a miss. The turn is over when all ten are up, when the misses run out, or when they give up.
 * Then the other one gets a different list. Whoever finds more of theirs wins; between equals, fewer
 * misses.
 *
 * On the creator's turn the cohost is told the whole list, and is the one who tells them whether a
 * name is on it and where. The producer keeps the board by itself: it hears the names in what they
 * say, and a small model reads each line for guesses that are not on the list, so a miss is counted
 * whether or not the cohost reports it. On the cohost's turn it is told nothing but what the list is
 * of; the creator is shown all of it, and the producer answers each of its guesses.
 */
export function createTopTen(deck: TopTenDeck, set: Set, cohostName: string, remembered: string[] = [], options: GameOptions = {}): Game {
  const size = deck.size ?? 10;
  const every = deck.lists.map((title, i) => ({ title, items: deck.items.slice(i * size, (i + 1) * size) })).filter((list) => list.items.length === size);
  // One list each. (A replay, or a test, can ask for particular lists by the id of their first entry.)
  const wanted = (options.order ?? []).map((id) => every.find((list) => list.items[0]!.id === id)).filter((list): list is (typeof every)[number] => !!list);
  const lists = (wanted.length >= 2 ? wanted : shuffle(every)).slice(0, 2);
  const turns = lists.length;
  let phase: TopTenState['phase'] = 'intro';
  let turn = 0;
  let guesser: Player = 'creator';
  let list = lists[0]!;
  let found = new Set<number>();
  let misses: string[] = [];
  const tally: Record<Player, TopTenTally[]> = { creator: [], cohost: [] };
  /** Each player's own list as the board has it, for the recording: an entry is a name once found. */
  const boards: Record<Player, (string | null)[]> = { creator: [], cohost: [] };
  const titles: Record<Player, string> = { creator: '', cohost: '' };

  let settledAt = Date.now();
  let advanceWhenQuiet = false;
  let dealtAt = 0;
  let openingCue = '';
  let openingAskedAgain = false;
  let lastLineSeen = '';
  let last: { by: Player | 'nobody'; text: string; at: number } = { by: 'nobody', text: '', at: 0 };
  let prodded = 0;
  let prodAt = 0;
  let arguedAt = 0;
  let hinted = false;
  /** The producer's private clues to the creator on this list, and how far each card's clue has gone. */
  let clues: string[] = [];
  let clueLevel = new Map<number, number>();
  const stung = new Set<number>();
  const feelings = createFeelings();
  // It walks in the way its last game left it (see cohost/character.ts).
  if (options.character?.mood) feelings.seed(options.character.mood);
  // Now and then it loses the argument about a list outright, or will not be told (see givingGround).
  const ground = givingGround();
  /** The creator's lines waiting to be looked at for guesses, by when they began. */
  const pending = new Map<number, { text: string; timer: ReturnType<typeof setTimeout> }>();

  const other = (player: Player): Player => (player === 'creator' ? 'cohost' : 'creator');
  const plain = (name: string) => tokens(name).join('');
  const left = () => size - found.size;
  const numbered = () => list.items.map((item, i) => `${i + 1}. ${item.name}`).join(', ');
  const stillOut = () => list.items.map((item, i) => (found.has(i) ? '' : `${i + 1}. ${item.name}`)).filter(Boolean).join(', ');
  const told = (rows: TopTenTally[]) => rows.map((one) => `${one.found} of ${size} of the ${one.list}, with ${one.misses} wrong${one.gaveUp ? ', and gave up' : ''}`).join('; ') || 'nothing yet';
  const tallyText = () => `The tally. You: ${told(tally.cohost)}. They: ${told(tally.creator)}.`;
  const readerLine = (title: string) => `Guess the top ${numberInWords(size)} ${title}.`;

  /**
   * The cohost's guesses for the list it is on, in the order they will come to it.
   *
   * Left to itself the voice model knows these lists: asked for the ten biggest states it recited all
   * ten in order without a miss, which is no contest and not much to watch. So it plays a hand, as a
   * person would have one: most of the list but seldom all of it, the better-known entries likelier
   * than the obscure ones, and among them a few names that sound right and are not on it.
   */
  let hand: string[] = [];
  function dealHand() {
    const mine = turn;
    // How many of the ten it has in it: five to nine, and now and then the lot.
    const knows = Math.random() < 0.1 ? size : Math.min(size, Math.ceil(size / 2) + Math.floor(Math.random() * Math.ceil(size / 2)));
    // The higher a thing is on the list, the likelier it comes to mind, and the sooner.
    const order = list.items.map((item, i) => ({ item, key: Math.random() * (1 + i * 0.35) })).sort((a, b) => a.key - b.key).map((one) => one.item.name);
    hand = order.slice(0, knows);
    if (!set.think) return;
    void set
      .think(
        'Two friends are playing a guessing game: one has to name the ten entries of a top ten list. You are given what the list is of, and the ten entries. Give SIX names that a person would very plausibly guess for that list but that are NOT among the ten: the near misses, the ones everyone assumes are on it. One name on each line, spelled the usual way, nothing else.',
        `The list: top ${numberInWords(size)} ${list.title}.\nThe ten: ${list.items.map((item) => item.name).join(', ')}.`,
      )
      .then((reply) => {
        if (!reply || mine !== turn || phase !== 'guessing') return;
        const wrong = [...new Set(reply.split(/\r?\n/).map((line) => line.replace(/^[\s\-*\d.)]+/, '').trim()).filter((line) => line && line.split(/\s+/).length <= 5 && !cards().some((item) => namesCard(line, item))))];
        // A couple go in among the ones it knows, from its third guess on; the rest come when it has run dry.
        const among = wrong.splice(0, 1 + Math.floor(Math.random() * 2));
        among.forEach((miss, i) => hand.splice(Math.min(hand.length, 2 + i * 2 + Math.floor(Math.random() * 2)), 0, miss));
        if (knows < size) hand.push(...wrong.slice(0, 2 + Math.floor(Math.random() * 2)));
      })
      .catch(() => undefined);
  }

  /**
   * The list's cards with only the names that are each one's own (ownNames): "Star Wars" said alone is no
   * card when three of them start with it. Worked out once per list.
   */
  let own: GameItem[] = [];
  let ownOf: unknown = null;
  const cards = () => {
    if (ownOf !== list) {
      own = ownNames(list.items);
      ownOf = list;
    }
    return own;
  };
  /** Whether a name is only the start several answers share ("Star Wars"): they are still naming one. */
  const vague = (said: string) => {
    const key = plain(said);
    return !!key && list.items.filter((item) => plain(item.name).includes(key)).length >= 2;
  };

  /** A name is put to the list. Returns what became of it: found at a place, a miss, or nothing new. */
  function name(said: string): { rank: number; item: GameItem } | { miss: number } | null {
    const at = cards().findIndex((item) => namesCard(said, item));
    if (at !== -1) {
      if (found.has(at)) return null;
      found.add(at);
      boards[guesser][at] = list.items[at]!.name;
      set.sound('lock');
      set.publish();
      return { rank: at + 1, item: list.items[at]! };
    }
    const key = plain(said);
    if (!key || vague(said) || misses.some((miss) => plain(miss) === key)) return null;
    misses.push(said.trim().slice(0, 40));
    set.publish();
    return { miss: misses.length };
  }
  /** Whether the turn has to end now, and if so the cue that ends it. */
  const over = () => (left() === 0 || misses.length >= MISSES_ALLOWED ? settle(false) : '');

  function deal() {
    advanceWhenQuiet = false;
    if (turn >= turns) return;
    turn += 1;
    guesser = turn % 2 === 1 ? 'creator' : 'cohost';
    list = lists[turn - 1]!;
    found = new Set();
    misses = [];
    hinted = false;
    clues = [];
    clueLevel = new Map();
    boards[guesser] = list.items.map(() => null);
    titles[guesser] = list.title;
    last = { by: 'nobody', text: '', at: 0 };
    prodded = 0;
    for (const { timer } of pending.values()) clearTimeout(timer);
    pending.clear();
    hand = [];
    phase = 'guessing';
    feelings.beat();
    const readMs = set.read(readerLine(list.title));
    dealtAt = Date.now() + readMs;
    if (guesser === 'creator') {
      set.cue(
        `${turn === 1 ? 'The first list is THEIRS to guess.' : 'A new list, and this one is THEIRS to guess.'} It is the top ${numberInWords(size)} ${list.title}, and they cannot see it. You can. Here it is, first place first: ${numbered()}. ` +
          `They name things. The moment they name one, you tell them: on the list and at what number ("That's on there. Number three."), or not on it ("Not on the list."), and a few words on what you think of that. Never name one they have not found, and never say how close a wrong one was. Whenever they ask for a hint or for help, give ONE hint that does not say the name (what it is about, when it came out, who is in it); unasked, one hint when two are left. Never make up a rule about when hints are allowed. ${sharedStart(list.items) ? `Several names on it begin "${sharedStart(list.items)}": when they have said only that much, they are still in the middle of a name. Wait for the rest; never judge "${sharedStart(list.items)}" on its own. ` : ''}` +
          `The producer keeps the board and counts the misses: ${numberInWords(MISSES_ALLOWED)} wrong names and their turn is over. Tell them to start, in two or three words, and stop. ${ANCHOR}`,
        true,
        readMs + Math.random() * 300,
      );
    } else {
      dealHand();
      // (The hit was quoted as "Number two, obviously." until 2026-11-25. The creator's decision is that a
      // fact is said straight and how sure it is never shows in big words, and a quoted line comes back.)
      set.cue(
        `${turn === 2 ? 'Now a list for YOU to guess.' : 'A new list, and it is YOURS to guess.'} It is the top ${numberInWords(size)} ${list.title}. They can see all of it and you cannot: nobody will tell you what is on it. ` +
          `You do not choose your guesses by thinking it over: they come to you one at a time. For each: call my_next_guess first, without a word. It hands you the name that has just come to you, and whether it is on the list and at what number. Then say that name as your own guess and take the verdict in the same breath (the name, then "Number two." or "Not on there? This list is broken."), and stop: let them have their say before your next one. Never say a name it has not handed you. ` +
          `${numberInWords(MISSES_ALLOWED)} wrong names and your turn is over. When nothing more comes to you, it will tell you that you are out of ideas. Start now. ${ANCHOR}`,
        true,
        readMs + Math.random() * 300,
      );
    }
    set.publish();
  }

  /** The list is over: all found, out of misses, or given up on. Returns what the cohost is to be told. */
  function settle(gaveUp: boolean): string {
    if (phase !== 'guessing') return '';
    const by = guesser;
    const got = found.size;
    const swept = got === size;
    tally[by].push({ list: list.title, found: got, misses: misses.length, gaveUp });
    const lastList = turn >= turns;
    phase = lastList ? 'finished' : 'solved';
    settledAt = Date.now();
    advanceWhenQuiet = !lastList;
    for (const { timer } of pending.values()) clearTimeout(timer);
    pending.clear();
    const rest = stillOut();
    // It has plainly lost the game: the last list is over and the tally is theirs (the tally already
    // holds this list). Then nothing in the cue may pull against the one-line concession below.
    const conceding = lastList && topTenLeader(tally) === 'creator';
    let beat: string;
    if (by === 'cohost') {
      feelings.feel(swept ? 'glee' : 'anger', swept ? 'won' : 'lost', swept ? 0.5 : 0.3, swept ? `you named all ${numberInWords(size)} of the ${list.title}` : `you only found ${got} of the top ${numberInWords(size)} ${list.title}`);
      beat = swept
        ? `That is all ${numberInWords(size)}: you swept the list${misses.length ? `, with ${numberInWords(misses.length)} wrong on the way` : ' without one wrong name'}.${conceding ? '' : ' Rub it in, in one line.'}`
        : `Your turn is over: ${gaveUp ? 'nothing more is coming to you, so you give up, out loud' : `that was wrong name number ${numberInWords(MISSES_ALLOWED)}, which is all you get`}, with ${got} of ${size} found. What you never got: ${rest}. Pick the one that annoys you most and say why it has no business being on the list, or why you should have had it, in one line.`;
    } else {
      feelings.feel(swept ? 'anger' : 'glee', swept ? 'lost' : 'won', swept ? 0.4 : 0.3, swept ? `they named all ${numberInWords(size)} of the ${list.title}` : `they only found ${got} of the top ${numberInWords(size)} ${list.title}`);
      beat = swept
        ? `They got all ${numberInWords(size)}${misses.length ? `, with ${numberInWords(misses.length)} wrong on the way` : ' without one wrong name'}. Tell them so in a few sore words: the list was easy.`
        : `Their turn is over: ${gaveUp ? 'they gave up' : `that was wrong name number ${numberInWords(MISSES_ALLOWED)}, which is all they get`}, with ${got} of ${size} found. What they never got: ${rest}. Tell them the one they will kick themselves for, by name and number, and rub it in, in one line.`;
    }
    const ahead = topTenLeader(tally);
    const feeling = feelings.direction(ahead !== 'creator');
    // (When they won, it said "they won, and you do not accept it" and asked for a biased verdict, until
    // 2026-11-25. The creator's decision: when it is over and it plainly lost, it says so in one line and
    // means it. A win or a tie still ends on the biased verdict.)
    const ending = lastList
      ? ahead === 'creator'
        ? `That was the last list. ${tallyText()} On the tally they won. It is over and you plainly lost: after your reaction, say so in one line, eight words or fewer, and mean it. No excuse, no summary, no thanks, no sign-off.`
        : `That was the last list. ${tallyText()} On the tally ${ahead === 'cohost' ? 'you won' : 'it is a tie, and you do not accept that'}. After your reaction, end the game with ONE biased verdict on the whole thing, eight words or fewer. No summary, no thanks, no sign-off.`
      : `${tallyText()} They can see the tally and the whole list now, so do not read either out. The next list is ${by === 'creator' ? 'YOURS to guess' : 'THEIRS to guess'}, but not while you two are still talking: if they want to argue about what was on that list or where, argue it properly.${ground.next()} Do not guess anything until the new list is read out.`;
    set.sound(swept ? 'win' : 'reveal');
    set.publish();
    // (The blow-up is still used up when it concedes, so it does not come out on a later line; only its
    // words are left out. Review of 2026-11-25: "you are furious and you are losing" after "say so in one
    // line, and mean it" asked for both.)
    return `${beat} ${ending} ${feeling.text && !conceding ? `${feeling.text} ` : ''}${ANCHOR}`;
  }

  /** A line of the creator's has stopped changing: a small model reads it for names put forward as guesses. */
  function judge(startedAt: number, text: string) {
    pending.delete(startedAt);
    if (!set.think || phase !== 'guessing' || guesser !== 'creator') return;
    const mine = turn;
    void set
      .think(JUDGE(list.title), `They said: "${text.slice(0, 300)}"`)
      .then((reply) => {
        if (!reply || mine !== turn || phase !== 'guessing' || /^\s*none\b/i.test(reply)) return;
        const fresh: string[] = [];
        for (const said of reply.split(/\r?\n/).map((line) => line.replace(/^[\s\-*\d.)]+/, '').trim()).filter((line) => line && line.split(/\s+/).length <= 6).slice(0, 4)) {
          const result = name(said);
          if (result && 'miss' in result) fresh.push(said);
        }
        if (!fresh.length) return;
        // The cohost knows the list and has usually said so already; this keeps it honest about the count.
        const ended = over();
        if (ended) set.cue(ended, true);
        else set.cue(`The producer counted that: ${fresh.join(' and ')} ${fresh.length === 1 ? 'is' : 'are'} not on the list. That is ${numberInWords(misses.length)} wrong of the ${numberInWords(MISSES_ALLOWED)} they get.`);
      })
      .catch(() => undefined);
  }

  const state = (): TopTenState => ({
    format: 'top-ten',
    title: deck.title,
    phase,
    guesser: phase === 'intro' ? null : guesser,
    list: phase === 'intro' ? '' : list.title,
    turn,
    turns,
    found: phase === 'intro' ? [] : list.items.map((item, i) => (found.has(i) || phase !== 'guessing' ? item : null)),
    // The creator is the one who knows while the cohost is guessing; nobody is kept in the dark once a list is over.
    answers: phase !== 'intro' && (guesser === 'cohost' || phase !== 'guessing') ? [...list.items] : null,
    misses: [...misses],
    missesAllowed: MISSES_ALLOWED,
    tally: { creator: [...tally.creator], cohost: [...tally.cohost] },
    hints: phase === 'guessing' && guesser === 'creator' ? [...clues] : [],
  });

  const api: Game = {
    rules: [
      `You are playing GUESS THE TOP ${size} against the creator: "${deck.title}".`,
      `- A list of ${numberInWords(size)} is kept from the one guessing: the top ${numberInWords(size)} of something, in order. They name things they think are on it. Each one that is goes up on the board at its number; each one that is not is a miss.`,
      `- A turn ends when all ${numberInWords(size)} are found, on miss number ${numberInWords(MISSES_ALLOWED)}, or when the one guessing gives up. Then the other one gets a different list. They go first.`,
      '- Whoever finds more of their list wins; between equals, fewer misses.',
      'THE RHYTHM. Nobody is in a hurry. This is recorded and cut down afterwards: the guessing is quick, and the talk around it (the outrage at what is on the list, and at what is not) is what people watch.',
      'WHEN THE LIST IS THEIRS TO GUESS:',
      '- You are told the whole list, and you are the one who tells them. The instant they name something: is it on the list, and at what number. "Batman\'s on there. Number three." "Not on the list." Then a few words of your own: surprise at where it sits, joy that they missed.',
      '- Only what is true of the list. Never say a name they have not found, never say how close a miss was, never agree that something "should" be on it more than once a game.',
      '- A name they only mention ("I\'ll come back to Black Panther") is not a guess: wait for them to say it as one.',
      '- Keep the count out loud now and then: how many they have, how many are left, how many wrong. When they have none wrong, say the sweep is still on.',
      '- A hint only if they ask, or when two are left: ONE hint that narrows it without saying the name ("These two were in a film together.").',
      '- You are also the producer\'s ears. When they name something as a guess, call creator_named with it, on the list or not; the producer tells you where it stands. When they give up ("I give up"), call creator_gave_up.',
      'WHEN THE LIST IS YOURS TO GUESS:',
      '- You are told only what it is a list of, and your guesses come to you one at a time: call my_next_guess first, without a word. It hands you the name that has come to you and the verdict on it. Then say that name as your own guess and take the verdict in the same breath; then stop and let them talk. Never say a name it has not handed you, and never recite the list: you do not know it.',
      '- A hit is yours to gloat about. A miss hurts: blame the list, blame whoever made it, never just say "Wrong" or "Okay".',
      '- When it tells you nothing more is coming to you, you give up, out loud and sore about it.',
      'ALWAYS:',
      '- When they argue (about the list, your verdict, the last one), stay in the argument for as long as they do, with your real reasons. The game waits.',
      PLAYER_LAYER,
      'ONLY TRUE THINGS: never invent what is on a list, what they said or what the tally is. If you are not sure what happened, react to the mood instead of stating a fact.',
      'A separate PRODUCER runs the game. Messages starting "PRODUCER:" are from the producer, not the creator. They are the true state of the game. Never read them aloud or mention them; just act on them. If what you heard and what the producer says differ, the producer is right.',
    ].join('\n'),

    tools: [
      { name: 'my_next_guess', description: 'ONLY when the list is YOURS to guess. Get your next guess: call it BEFORE you say anything. It hands you the name that comes to you next and tells you whether it is on the list and at what number.', parameters: { type: 'object', properties: {} } },
      { name: 'creator_named', description: 'ONLY when the list is THEIRS to guess. Report a name you HEARD the creator put forward as a guess, whether it is on the list or not.', parameters: { type: 'object', properties: { name: { type: 'string', description: 'The name the creator said' } }, required: ['name'] } },
      { name: 'creator_gave_up', description: 'ONLY when the list is THEIRS to guess. Report that the creator has given up on what is left of it, in so many words.', parameters: { type: 'object', properties: {} } },
    ],

    lines: every.map((one) => readerLine(one.title)),

    start() {
      settledAt = Date.now();
      openingCue =
        (remembered.length
          ? `You have played this creator before. One thing you remember from an EARLIER game, not this one: ${remembered[0]}. Open by needling them about it as something from last time, in your own words, in one short line. `
          : 'Open with one short line of trash talk aimed at the creator, eight words or fewer: they will not get five of theirs. This is your first game against them, so do not mention past games. ') +
        'Do not explain the game. No list has been read out yet, so guess nothing.';
      set.cue(openingCue, true);
      advanceWhenQuiet = true;
      set.publish();
    },

    onCreatorSaid(text, startedAt) {
      // ("a bot" and "a robot" were insults here until 2026-11-25: the creator's decision is that being
      // teased about being an AI is teased back or laughed off, so it builds no anger.)
      if (/\b(shut up|you suck|you'?re (?:so )?(?:trash|garbage|bad|dumb|stupid|cooked|an idiot)|idiot|dumbass|loser|clown|cheater|cheating|liar|lying)\b/i.test(text) && !stung.has(startedAt)) {
        stung.add(startedAt);
        feelings.feel('anger', 'insult', 0.2);
      }
      if (phase === 'solved') {
        arguedAt = Date.now();
        // Asking for the next one is enough to get it.
        if (advanceWhenQuiet && WANTS_CARDS.test(text.replace(/\blist\b/gi, 'round'))) deal();
        return;
      }
      // A line begun before this list was read out is about the last one.
      if (phase !== 'guessing' || startedAt < dealtAt - 500) return;
      last = { by: 'creator', text, at: Date.now() };
      prodded = 0;
      if (guesser !== 'creator') return;
      // Names on the list are heard as they are said, however many in a line.
      for (const item of cards()) if (namesCard(text, item)) name(item.name);
      const ended = over();
      if (ended) return void set.cue(ended, true);
      if (givesUp(text)) return void set.cue(settle(true), true);
      // What else they named, a small model works out once the line has settled.
      const waiting = pending.get(startedAt);
      if (waiting) clearTimeout(waiting.timer);
      const timer = setTimeout(() => judge(startedAt, text), JUDGE_AFTER);
      timer.unref?.();
      pending.set(startedAt, { text, timer });
    },

    onCohostMove(move, args) {
      const said = typeof args.name === 'string' ? args.name.trim().slice(0, 60) : '';
      if (!['my_next_guess', 'creator_named', 'creator_gave_up'].includes(move)) return { ok: false, reason: 'No such move.' };
      if (move === 'creator_named' && !said) return { ok: false, reason: 'That needs a name.' };
      if (phase !== 'guessing') return { ok: true, result: phase === 'intro' ? 'No list has been read out yet. Wait for it.' : 'That list is over. Wait for the next one to be read out; guess nothing yet.' };
      if (guesser === 'creator') {
        if (move === 'my_next_guess') return { ok: true, result: `This list is THEIRS to guess, not yours: you know what is on it. Tell them whether what they named is on it and at what number. The list, first place first: ${numbered()}.` };
        if (move === 'creator_gave_up') return { ok: true, result: settle(true) };
        const result = name(said);
        const ended = over();
        if (ended) return { ok: true, result: ended };
        if (vague(said)) return { ok: true, result: `"${said}" is only how several of them start: they are still naming one. Wait for the rest of the name and say nothing about it yet.` };
        const at = cards().findIndex((item) => namesCard(said, item));
        if (at !== -1) return { ok: true, result: `${list.items[at]!.name} is on the list, at number ${at + 1}${result ? '' : ', and it is already up'}. ${found.size} of ${size} found, ${misses.length} wrong.${left() <= 2 && !hinted ? ` ${numberInWords(left())} left: you may give ONE hint that does not say a name.` : ''}` };
        return { ok: true, result: `${said} is not on the list${result ? '' : ', and they have said it before'}. That is ${numberInWords(misses.length)} wrong of the ${numberInWords(MISSES_ALLOWED)} they get. Tell them, and enjoy it.` };
      }
      // The list is the cohost's to guess.
      if (move === 'creator_named' || move === 'creator_gave_up') return { ok: true, result: 'This list is YOURS to guess: they can see it, so they have nothing to guess. Carry on: my_next_guess.' };
      // Its next guess is the next one in its hand (see dealHand): it is handed the name, and the verdict with it.
      const next = hand.shift();
      if (!next) return { ok: true, result: settle(true) };
      const guessed = next;
      last = { by: 'cohost', text: guessed, at: Date.now() };
      prodded = 0;
      const result = name(guessed);
      const must = tokens(guessed).filter((word) => word.length > 2);
      if (!result) {
        const at = cards().findIndex((item) => namesCard(guessed, item));
        return { ok: true, result: at !== -1 ? `You already have ${list.items[at]!.name}, at number ${at + 1}. Call my_next_guess again.` : `You already tried ${guessed} and it is not on the list. Call my_next_guess again.` };
      }
      const ended = over();
      if ('rank' in result) {
        return {
          ok: true,
          result: `Your guess is ${result.item.name}, and it is ON THE LIST, at number ${result.rank}. That is ${found.size} of ${size}, with ${misses.length} wrong. ${ended || `Say the name and what you make of number ${result.rank}, in one breath, and stop: let them talk before your next one.`}`,
          mustSay: must,
          sayIt: `${result.item.name} is on the list at number ${result.rank}, and you have not guessed so. Say the name and the number now, with what you make of it.`,
        };
      }
      return {
        ok: true,
        result: `Your guess is ${guessed}, and it is NOT on the list. That is ${numberInWords(result.miss)} wrong of the ${numberInWords(MISSES_ALLOWED)} you get. ${ended || 'Say the name and take the hit, in one breath: blame the list. Then stop and let them talk before your next one.'}`,
        mustSay: must,
        sayIt: `${guessed} is not on the list, and you have not guessed it out loud. Say the name and take the hit now.`,
      };
    },

    onAction(action: GameAction) {
      switch (action.kind) {
        case 'give-up':
          if (phase === 'guessing') set.cue(settle(true), true);
          break;
        case 'hint': {
          // A clue on the creator's screen only: the highest one not found that has had the least help.
          if (phase !== 'guessing' || guesser !== 'creator') break;
          const open = list.items.map((_, i) => i).filter((i) => !found.has(i));
          if (!open.length) break;
          const at = open.reduce((best, i) => ((clueLevel.get(i) ?? 0) < (clueLevel.get(best) ?? 0) ? i : best), open[0]!);
          const level = (clueLevel.get(at) ?? 0) + 1;
          clueLevel.set(at, level);
          clues.push(clueFor(list.items[at]!, at + 1, level, sharedStart(list.items)));
          set.publish();
          set.cue(`The producer just slipped them a private clue on screen for number ${at + 1}. If they get it now, tease them for needing help, in a few words; never say the name yourself.`);
          break;
        }
        case 'next':
          // With a list on, this gives up on it.
          if (phase === 'guessing') set.cue(settle(true), true);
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
      if (advanceWhenQuiet) {
        const since = now - settledAt;
        if (phase === 'solved' && fresh && WANTS_CARDS.test(line.replace(/\blist\b/gi, 'round')) && since >= 2000) return void deal();
        const due =
          phase === 'intro'
            ? (set.recentLines().length > 0 && quiet >= 1500 * pace) || since >= FIRST_LIST_AT_LATEST * pace
            : (since >= NEXT_LIST_AFTER * pace && quiet >= (arguedAt > settledAt ? NEXT_LIST_GAP_ARGUING : NEXT_LIST_GAP) * pace) || since >= NEXT_LIST_AT_LATEST * pace;
        if (due) deal();
        else if (phase === 'intro' && !openingAskedAgain && since >= 5000 && quiet > 0 && set.recentLines().length === 0) {
          openingAskedAgain = true;
          set.cue(openingCue, true);
        }
        return;
      }
      if (phase !== 'guessing' || now < dealtAt) return;
      if (fresh) {
        last = { by: 'cohost', text: line, at: now };
        prodded = 0;
      }
      if (quiet < 1000) return;
      if (guesser === 'creator') {
        if (last.by === 'creator') {
          // They said something and the cohost has not told them where it stands.
          if (prodded === 0 && quiet >= COHOST_OWES_AFTER * pace) {
            prodded = 1;
            set.cue(`They said: "${last.text.slice(0, 140)}" and you have not answered. If they named something, tell them whether it is on the list and at what number; if not, answer what they said. The list, first place first: ${numbered()}. Found so far: ${found.size}. ${ANCHOR}`, true);
          }
        } else if ((prodded === 0 && quiet >= CREATOR_STUCK_AFTER * pace) || (prodded === 1 && now - prodAt >= CREATOR_STUCK_AGAIN_AFTER * pace && quiet >= 5000 * pace)) {
          // They are stuck. Leave them to it for a good while, then heckle; with two left, a hint.
          prodded += 1;
          prodAt = now;
          const hint = left() <= 2 && !hinted;
          if (hint) hinted = true;
          set.cue(
            hint
              ? `They are stuck with ${numberInWords(left())} left (${stillOut()}). Give them ONE hint that narrows it without saying a name, and tell them how many wrong they have. ${ANCHOR}`
              : `They have gone quiet: ${found.size} of ${size} found, ${misses.length} wrong. Heckle them about it in three to six words, or dare them to give up. No names, no hint. ${ANCHOR}`,
            true,
          );
        }
        return;
      }
      // The list is the cohost's: it guesses, they react, it guesses again.
      if (prodded < 3 && quiet >= COHOST_NEXT_GUESS_AFTER * pace * (prodded * 2 + 1)) {
        prodded += 1;
        set.cue(`${last.by === 'creator' ? `They said: "${last.text.slice(0, 120)}". Answer that in a few words, then your` : 'Your'} next guess: call my_next_guess first, then say the name it hands you. You have ${found.size} of ${size}, with ${misses.length} wrong. ${ANCHOR}`, true);
      }
    },

    state,

    logEntry() {
      // The recording keeps the whole list from the start, so the edit can show the viewer what the one guessing cannot see.
      return {
        format: 'top-ten',
        title: deck.title,
        phase,
        guesser: phase === 'intro' ? null : guesser,
        list: phase === 'intro' ? '' : list.title,
        turn,
        turns,
        size,
        answers: phase === 'intro' ? null : list.items.map((item) => item.name),
        boards: { creator: [...boards.creator], cohost: [...boards.cohost] },
        lists: { ...titles },
        misses: [...misses],
        missesAllowed: MISSES_ALLOWED,
        tally: { creator: [...tally.creator], cohost: [...tally.cohost] },
      };
    },

    character() {
      // Nothing in this game is wanted or not (there is nothing to buy or to rank), but how it went is
      // how the cohost walks into its next game.
      return { wants: {}, mood: feelings.leave() };
    },

    memories() {
      if (!tally.creator.length) return [];
      const out: string[] = [];
      const theirs = tally.creator.at(-1)!;
      out.push(theirs.found === size ? `in an earlier game they named all ${numberInWords(size)} of the top ${numberInWords(size)} ${theirs.list}` : `in an earlier game they could only name ${numberInWords(theirs.found)} of the top ${numberInWords(size)} ${theirs.list}`);
      const ahead = topTenLeader(tally);
      if (phase === 'finished' && ahead) out.push(ahead === 'cohost' ? `you beat them at Guess the Top ${size}` : `they beat you at Guess the Top ${size}, and you want it back`);
      return out;
    },
  };
  void other;
  return api;
}

/**
 * Each card with only the names that are its own: an alias found inside another answer's name or alias
 * ("Star Wars" in "Star Wars: The Last Jedi", "Jedi" in it too) says nothing on its own and is left out,
 * so it never finds the wrong card. A card's own full name is always kept.
 */
export function ownNames(items: GameItem[]): GameItem[] {
  const key = (name: string) => tokens(name).filter((word, i) => !(i === 0 && word === 'the')).join('');
  const all = items.map((item) => [item.name, ...(item.aliases ?? [])].map(key).filter(Boolean));
  return items.map((item, i) => {
    const others = all.filter((_, j) => j !== i).flat();
    const aliases = (item.aliases ?? []).filter((alias) => {
      const k = key(alias);
      return !!k && !others.some((other) => other.includes(k));
    });
    return { ...item, aliases };
  });
}

/** The words three or more names on a list begin with ("Star Wars"), or '' when there are none. */
export function sharedStart(items: GameItem[]): string {
  const counts = new Map<string, number>();
  for (const item of items) {
    const words = item.name.replace(/[:\-–—].*$/, '').trim().split(/\s+/);
    for (let n = Math.min(3, words.length); n >= 1; n--) {
      const start = words.slice(0, n).join(' ');
      if (start.length < 4 || /^(the|a|an)$/i.test(start)) continue;
      counts.set(start, (counts.get(start) ?? 0) + 1);
    }
  }
  return [...counts].filter(([, n]) => n >= 3).sort((a, b) => b[0].length - a[0].length)[0]?.[0] ?? '';
}

/**
 * A clue to one answer that never says it: how many words, then the first letters, then the first word in
 * full, as the creator asks again. The start the list shares ("Star Wars") is left off, as it gives nothing.
 */
export function clueFor(item: GameItem, rank: number, level: number, shared = ''): string {
  let name = item.name;
  if (shared && name.toLowerCase().startsWith(shared.toLowerCase())) name = name.slice(shared.length).replace(/^[\s:\-–—]+/, '') || item.name;
  const words = name.split(/\s+/).filter(Boolean);
  const count = `${words.length} word${words.length === 1 ? '' : 's'}`;
  if (level <= 1) return `#${rank}: ${count}, starts with "${name[0]!.toUpperCase()}"${shared && name !== item.name ? ` (after "${shared}")` : ''}`;
  const masked = (word: string) => word[0]!.toUpperCase() + word.slice(1).replace(/[\p{L}\p{N}]/gu, '_');
  if (level === 2 || words.length === 1) return `#${rank}: ${words.map(masked).join(' ')}`;
  const key = Math.max(0, words.findIndex((word) => !/^(the|a|an|of|and)$/i.test(word)));
  return `#${rank}: ${words.map((word, i) => (i === key ? word : masked(word))).join(' ')}`;
}
