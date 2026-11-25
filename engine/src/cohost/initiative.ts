import type { GameState } from '@yapped/shared';

/**
 * The cohost starts things.
 *
 * Everything that made it speak unasked was a chase for a move. Over fifteen real sessions it ended 4
 * of 214 silences of four seconds or more by itself (the creator ended 185), and the one session with
 * no game on has 50 lines of its own in 22 minutes with no question and no topic started. In the clips
 * this is measured against, the AI opens 4.2 turns a minute that do not answer the line before, and
 * the two hosts of the long-form reference split the words 49 to 51 (study of 2026-11-25). With no
 * game on, its whole instruction was to react to whatever the creator brought up, and the one thing it
 * could start was a question to someone in the chat, after twenty seconds of quiet and at most every
 * eight minutes.
 *
 * So there is a clock. With no game on (and after a game has finished, for the rest of the session),
 * when nobody has sounded for eight to ten seconds the cohost is asked for a line of its own: a new
 * thread, of a kind dealt here, at most once a minute; and in between, a line that stays on what the
 * two of them were just on. Never two in a row without the creator's answer: someone who has walked
 * away from the microphone gets one line and then quiet.
 *
 * What it brings up is dealt by the engine and not left to it: left to itself after a ten-second
 * silence it restarted a topic nobody had raised (research/chemistry.md).
 *
 * Every line dealt here is company: itself, a thing, a question about them. Never what they should
 * do next. The creator's rule is that it never hurries them, and pace is the edit's job.
 *
 * None of these numbers has been heard in a real session: none without a game exists yet.
 */

/** The least quiet on the creator's microphone before any line the cohost starts by itself. */
export const SELF_START_QUIET_MS = 4000;

/**
 * The timing rules every line the cohost starts by itself obeys, whoever deals it (this clock, or a
 * game filling a gap of its own): their microphone has been quiet four seconds or more, the
 * producer's ears are not in the middle of a line of theirs, and nothing else is sounding. And a
 * voice that hears the room is deaf for the length of its own line, so on one (`chain` false) such a
 * line is never started while the game is waiting on a move of theirs: their bid said under it would
 * be lost. (A voice that is handed its words needs no such rule: their words reach the game through
 * the producer's ears whatever it is saying, and its first sound waits for their voice to stop anyway.)
 */
export function mayStartItself(room: { micQuietMs: number; earsBusy: boolean; sounding: boolean; chain: boolean; waitsOnThem: boolean }, quietMs = SELF_START_QUIET_MS): boolean {
  if (room.sounding || room.earsBusy || room.micQuietMs < quietMs) return false;
  return room.chain || !room.waitsOnThem;
}

/**
 * Whether the game is waiting on a move of the creator's: a live bid, a thing that is theirs to keep
 * or give, a card on a head, a rank or a guess they have not made. That is their thinking time, and
 * it is never filled.
 */
export function waitsOnThem(board: GameState | undefined): boolean {
  if (!board) return false;
  const state = board as { phase: string; chooser?: string | null; guesser?: string | null; placed?: { creator: number | null } };
  if (state.phase === 'choosing') return state.chooser === 'creator';
  if (state.phase === 'placing') return state.placed?.creator == null;
  if (board.format === 'top-ten' && state.phase === 'guessing') return state.guesser !== 'cohost';
  return state.phase === 'bidding' || state.phase === 'asking' || state.phase === 'guessing';
}

/** How long nobody has to have sounded before it brings something up: drawn afresh each time, between these two. */
export const QUIET_BEFORE_IT_SPEAKS_MS = [8000, 10_000] as const;
/** A new thread of its own at most this often. */
export const NEW_THREAD_EVERY_MS = 60_000;
/** After a game has finished, how long before the clock runs: the game's own last lines come first. */
export const AFTER_A_GAME_MS = 15_000;

/** What a new thread can be made of. */
export type Thread = 'theirs' | 'own' | 'topic' | 'chat' | 'bit';
/**
 * How often each is dealt when it is there to be dealt. A question about them comes up most: the
 * cohost asked the creator 6 real questions in 70 minutes, and the creator asked it 62 (study of
 * 2026-11-25). First settings, not measurements.
 */
const WEIGHT: Record<Thread, number> = { theirs: 3, own: 2, topic: 2, chat: 2, bit: 1 };

/** Ways into its own small life, so that every such line does not open the same way. */
const OWN_LIFE = ['something from your own small life last night', 'something small from your own week', 'something you watched lately, and what you made of it'];
/** What a plain question about them is about, when there is nothing of theirs it remembers to ask after. */
const THEIR_DAY = ['how their day has gone', 'what they ate today', 'what they have been watching', 'what they are in the middle of this week'];

/** What the cohost is asked when it is to open a thread. `clause` says what of, and ends its own sentence. */
export const openerCue = (clause: string) => `It has gone quiet. Bring something up yourself, one line: ${clause}`;
/** And when it is to stay on the thread they were on. */
export const STAY_ON_IT = 'It has gone quiet. Stay on what the two of you were just talking about, one line: a short real question about what they last said, or what you make of it yourself.';

const tidied = (text: string) => text.trim().replace(/\s+/g, ' ');
/** As the end of a sentence: with a full stop unless it already ends one (or closes a quote). */
const closed = (text: string) => (/[.!?]["')\]]?$/.test(text) ? text : `${text}.`);

/**
 * The clause for each kind of thread, from what the session has to hand. A row of memory is handed
 * over as a gist ("never in these words"): one handed over as a sentence is said as that sentence.
 * Their own words come back quoted only for a bit of theirs, sixty characters of it at most.
 */
export const threadClause = {
  /** Something of theirs it remembers: left open on another day, or a thing it knows about them. */
  theirs: (row: { text: string; ago: string; open: boolean }) =>
    closed(`a question to them about ${row.open ? `something of theirs from ${row.ago} that was left there` : 'something you know about them'}, in a few words of your own and never in these words: ${tidied(row.text)}`),
  /** Nothing of theirs to ask after: a plain question about them. */
  theirDay: (about: string) => `a small real question about them: ${about}.`,
  own: (way: string) => `${way}.`,
  /** This week's topic (see trends.ts), which is newer than the voice knows. */
  topic: (trend: { topic: string; what: string }) => `what everybody is on about this week, put to them as a question: ${closed(tidied(trend.topic))} ${closed(tidied(trend.what))} That is newer than you know, and true.`,
  chat: (line: { who: string; text: string }) => `what ${tidied(line.who)} said in the chat a moment ago, answered for everyone to hear: "${tidied(line.text).replace(/"/g, "'").slice(0, 200)}".`,
  /** A line of theirs from earlier in this session that was funny. */
  bit: (theirWords: string) => `a running bit from earlier, brought back changed and in a few words: they said "${tidied(theirWords).replace(/"/g, "'").slice(0, 60)}".`,
  /** A joke the two of them have from another day. */
  oldBit: (row: { text: string; ago: string }) => closed(`a running joke the two of you have from ${row.ago}, in passing and never in these words: ${tidied(row.text)}`),
};

/**
 * Whether a funny line of theirs can be a running bit yet: from at least three of the cohost's lines
 * back, and never their latest line. Brought back at once, a bit is only their sentence said back
 * ("you just stacked movies on a dead generator, Gremlin." then "Your dead generator, huh.",
 * auction-sonnet-scripted 144.4 and 162.6; rank 26 of the second judging, 2026-11-25).
 */
export const BIT_LINES_BACK = 3;
export function bitReady(bit: { text: string; lines: number }, linesNow: number, theirLatest: string): boolean {
  return linesNow - bit.lines >= BIT_LINES_BACK && tidied(bit.text).toLowerCase() !== tidied(theirLatest).toLowerCase();
}

/**
 * What the first line it starts by itself after a game is told of how that game was called, so that it
 * does not take it back: "Honestly? I think you're winning." at the end, and then "I still can't believe
 * you got the water purifier. Who buys that?" as its first line of its own (auction-haiku-scripted 155.0
 * and 172.8; rank 26 of the second judging, 2026-11-25). '' for a game left open, or none called.
 */
export function calledGame(verdict: unknown): string {
  if (verdict === 'conceded') return 'You conceded this game: they won. Do not run down what they won with.';
  if (verdict === 'claimed') return 'You claimed this game.';
  return '';
}

/**
 * What a session has to hand for a new thread. Each is asked for only once its kind has been dealt,
 * and taking it uses it up (a row of memory is marked as brought up, a topic is not brought up twice).
 * `topic` and `chat` are left out when there is none to be had, so that they are not dealt at all.
 */
export interface ThreadMaterial {
  /** Something of theirs it remembers (MemoryDesk.toAskAfter). With none, it asks a plain question about them. */
  theirs(): { text: string; ago: string; open: boolean } | null;
  /** One of this week's topics. */
  topic?(): { topic: string; what: string } | null;
  /** A line in the stream's chat that it was not shown. */
  chat?(): { who: string; text: string } | null;
  /** A line of theirs from earlier in this session that was funny, in their words. */
  bit(): string | null;
  /** A joke the two of them have from another day (MemoryDesk.bitFromBefore): for when there is no bit of this session. */
  oldBit(): { text: string; ago: string } | null;
}

/**
 * The clock itself, for one session. It is told nothing about the room except how long it has been
 * quiet and who spoke last, so it can be tested without one.
 */
export function createInitiative(dice: () => number = Math.random) {
  const [least, most] = QUIET_BEFORE_IT_SPEAKS_MS;
  const draw = () => least + dice() * (most - least);
  let needed = draw();
  let startedAt = -Infinity; // when it last started anything by itself
  let threadAt = -Infinity; // when it last opened a new thread
  let last: Thread | null = null;
  /** One of a few ways of putting a thing, never the one before. */
  const rotating = (ways: string[]) => {
    let before = -1;
    return () => {
      let pick = Math.min(ways.length - 1, Math.floor(dice() * ways.length));
      if (pick === before) pick = (pick + 1) % ways.length;
      before = pick;
      return ways[pick]!;
    };
  };
  const ownLife = rotating(OWN_LIFE);
  const theirDay = rotating(THEIR_DAY);
  /** Deal the kind of a new thread from the ones there is something for: never the same twice running. */
  const deal = (available: Thread[]): Thread | null => {
    const pool = available.filter((kind, i) => available.indexOf(kind) === i && (kind !== last || available.every((other) => other === last)));
    if (!pool.length) return null;
    let left = dice() * pool.reduce((sum, kind) => sum + WEIGHT[kind], 0);
    for (const kind of pool) {
      left -= WEIGHT[kind];
      if (left < 0) return kind;
    }
    return pool.at(-1)!;
  };
  return {
    /**
     * A new thread: its kind, dealt from what the session has to hand, and the cue that asks for it. A
     * kind that turns out to have nothing behind it (no bit yet, the topics all used) is dealt past.
     * There is always something: a question about them and its own small life need nothing.
     */
    thread(material: ThreadMaterial): { kind: Thread; cue: string } {
      const clauseFor = (kind: Thread): string | null => {
        if (kind === 'own') return threadClause.own(ownLife());
        if (kind === 'theirs') {
          const row = material.theirs();
          return row ? threadClause.theirs(row) : threadClause.theirDay(theirDay());
        }
        if (kind === 'topic') {
          const trend = material.topic?.() ?? null;
          return trend ? threadClause.topic(trend) : null;
        }
        if (kind === 'chat') {
          const line = material.chat?.() ?? null;
          return line ? threadClause.chat(line) : null;
        }
        const theirWords = material.bit();
        if (theirWords) return threadClause.bit(theirWords);
        const old = material.oldBit();
        return old ? threadClause.oldBit(old) : null;
      };
      let pool: Thread[] = ['theirs', 'own', ...(material.topic ? (['topic'] as const) : []), ...(material.chat ? (['chat'] as const) : []), 'bit'];
      while (pool.length) {
        const kind = deal(pool) ?? 'own';
        const clause = clauseFor(kind);
        if (clause) return { kind, cue: openerCue(clause) };
        pool = pool.filter((other) => other !== kind);
      }
      return { kind: 'own', cue: openerCue(threadClause.own(ownLife())) };
    },
    /**
     * What is due now, if anything: a new thread ('thread'), a line that stays on the one they were on
     * ('more'), or nothing. `quietMs` is how long nobody has sounded (the caller has already held it to
     * mayStartItself). `theySpokeAt` is when the creator last said something, `itSpokeAt` when the
     * cohost last began a line, `talked` whether anything has been said in the session at all.
     */
    due(now: number, room: { quietMs: number; theySpokeAt: number; itSpokeAt: number; talked: boolean }): 'thread' | 'more' | null {
      if (room.quietMs < needed) return null;
      // Never two in a row without their answer: they may be reading, or away from the microphone.
      if (room.theySpokeAt <= startedAt) return null;
      if (!room.talked) return 'thread';
      // Something of theirs it has not answered is what it stays on, and so is the thread of the last minute.
      return room.theySpokeAt > room.itSpokeAt || now - threadAt < NEW_THREAD_EVERY_MS ? 'more' : 'thread';
    },
    deal,
    /** It has been asked for a line of its own, now. With `thread`, a new thread of that kind. */
    started(now: number, thread?: Thread) {
      startedAt = now;
      if (thread) {
        threadAt = now;
        last = thread;
      }
      needed = draw();
    },
    lastThread: () => last,
    ownLife,
    theirDay,
  };
}
