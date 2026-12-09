import { createHash, randomBytes } from 'node:crypto';
import type {
  AuctionState,
  DuelState,
  GameItem,
  GameState,
  LiveEvent,
  Player,
  ProgramScene,
  ProgramSnapshot,
  PublicBoard,
  PublicItem,
  RankingState,
  TopTenState,
  WhoAmIState,
} from '@yapped/shared';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';

/**
 * The public program: what OBS may show of a live session.
 *
 * Everything the studio is sent is for the creator's own monitor, and a good deal of it must never reach
 * a broadcast: the producer's rulings and private cues, the card on the cohost's head (the creator can
 * see it, and the viewers' picture is also the creator's OBS preview), a top ten's whole list while the
 * cohost guesses, the facts and aliases a deck carries for the cohost to argue from, the folder a
 * recording was written to, the reader's and the cohost's audio. So nothing is passed through. Each
 * field of a snapshot is built here, by hand, from the few things that are public: what has been
 * revealed on the board and the score, the cohost's pose and whether it is talking, the line being said,
 * a chat line the creator approved, and the scene. A field that is not written here does not exist on
 * the program.
 *
 * Two things come from the show rather than from a session: the stream item being reacted to (its kind,
 * title, source and, for a post, its words, author and where it is from; never its address, its summary
 * or anyone's notes on it), and one optional line about the pair. Both are copied field by field too.
 *
 * The program shows one session at a time: the one opened last that is still open. The board of a
 * session that has ended stays up (an ending shows the final board) until the next one starts.
 */

/**
 * What the program does with each kind of event the studio is sent. Every kind has to be decided on
 * here, or the engine does not compile: a new event is private until someone writes down otherwise.
 */
export const PROGRAM_TAKES = {
  ready: 'status',
  'you-start': 'nothing',
  'you-stop': 'nothing',
  'you-text': 'caption',
  'cohost-start': 'speaking',
  'cohost-text': 'caption',
  'cohost-done': 'speaking',
  // The producer's rulings, corrections and the engine's own trouble: the creator's, never the viewers'.
  producer: 'private',
  // Its words are a caption; its sound is the studio's to play, once.
  reader: 'caption',
  murmur: 'private',
  sound: 'nothing',
  game: 'board',
  // A folder on this computer.
  saved: 'private',
  error: 'private',
  // Private cues for the creator's monitor.
  direction: 'private',
  // Only the scene: never the mutes, the participation or the revision.
  show: 'scene',
  // Only whether the cohost's voice is down: never the detail.
  health: 'status',
  marker: 'private',
} as const satisfies Record<LiveEvent['type'], 'status' | 'caption' | 'speaking' | 'board' | 'scene' | 'private' | 'nothing'>;

/** Who is in a session, as the program may name them. */
export interface ProgramCast {
  /** The persona's id, for its art. Never sent: the program's own server finds the art by it. */
  personaId: string;
  cohostName: string;
  creatorName: string;
}

/** A caption stays up this long after its line is over. */
export const CAPTION_LINGER_MS = 2500;
/** An approved chat line stays up this long unless replaced or cleared. */
export const CHAT_SHOWN_MS = 20_000;
/** The longest caption on screen: the end of a long line, from a word boundary. */
const CAPTION_CHARS = 180;
const CHAT_WHO_CHARS = 40;
const CHAT_TEXT_CHARS = 200;
/** The longest line about the pair: one glance. */
const PAIR_LINE_CHARS = 60;
const ITEM_KINDS = new Set<PublicItem['kind']>(['video', 'post', 'headline', 'topic']);
/** Picture links kept for revealed items. More than any game reveals; the oldest go first. */
const PICTURES_KEPT = 500;

export interface ProgramClock {
  now(): number;
  /** Run `fn` after `ms`; returns a way to cancel it. */
  later(ms: number, fn: () => void): () => void;
}

const realClock: ProgramClock = {
  now: () => Date.now(),
  later: (ms, fn) => {
    const timer = setTimeout(fn, ms);
    // A caption's timer must never keep the engine (or a test) running.
    (timer as { unref?: () => void }).unref?.();
    return () => clearTimeout(timer);
  },
};

interface Caption {
  who: 'creator' | 'cohost' | 'reader';
  text: string;
  /** Epoch ms it comes down, or null while it is still being said. */
  until: number | null;
}

interface Feed {
  id: string;
  cast: () => ProgramCast;
  ready: boolean;
  /** The cohost's voice is down: a technical hold. */
  voiceDown: boolean;
  speaking: boolean;
  /** The cohost's line now being said, as far as it has been written. */
  line: string;
  caption: Caption | null;
  /** Takes the caption down when its time is up; null when no such timer is waiting. */
  cancelCaption: (() => void) | null;
  state: GameState | null;
  /**
   * The show's segment this session was opened for, or null for an ordinary session. Undefined when the
   * opener did not say: then the first show state the session is sent names it.
   */
  segment: string | null | undefined;
  /** The show this session belongs to, once its own show state has said so. */
  showId: string | null;
}

/** Plain words only: no control or direction characters, no runs of space, cut to length. */
function clean(text: string, max: number): string {
  return String(text ?? '')
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .trim();
}

/** The end of a long line, from a word boundary: a caption shows what is being said now. */
function tail(text: string): string {
  const flat = clean(text.slice(-CAPTION_CHARS * 2), CAPTION_CHARS * 2);
  if (flat.length <= CAPTION_CHARS) return flat;
  const cut = flat.slice(-CAPTION_CHARS);
  const space = cut.indexOf(' ');
  return space > 0 && space < 40 ? cut.slice(space + 1) : cut;
}

/**
 * The cohost's mood, from what the game says just happened: the same rule as the studio's den window
 * (studio/src/Den.tsx), so the program and the creator's phone show the same face.
 */
export function poseOf(game: GameState | null): string {
  if (!game) return 'smug';
  const result = 'lastResult' in game ? game.lastResult : null;
  const just = game.phase === 'solved' || game.phase === 'sold' || game.phase === 'finished';
  const winner = result && 'winner' in result ? result.winner : null;
  if (just && winner === 'cohost') return 'gleeful';
  if (just && winner === 'creator') return 'outraged';
  if (game.format === 'who-am-i' && game.phase === 'asking' && game.questions.cohost >= 6) return 'suspicious';
  return 'smug';
}

type PictureLink = (picture: string | undefined) => string | undefined;
type Names = Record<Player, string>;
type Slot = PublicBoard['sides'][number]['items'][number];

const SEATS: Player[] = ['creator', 'cohost'];

/** A revealed item as the public may see it: its name and a link to its picture. Never its facts, aliases, value or blurb. */
const shown = (item: GameItem, link: PictureLink, meta?: string): Slot => {
  const picture = link(item.picture);
  return { name: clean(item.name, 80), ...(picture ? { picture } : {}), ...(meta ? { meta } : {}) };
};
const money = (amount: number) => `$${amount}`;

function auctionBoard(s: AuctionState, names: Names, link: PictureLink): PublicBoard {
  const live = s.phase === 'bidding' || s.phase === 'choosing' || s.phase === 'sold';
  // The goal is only ever as the game sends it: blank while a mystery draft keeps it from both players.
  const notes = [
    s.goal ? `For: ${clean(s.goal, 80)}` : '',
    s.phase === 'bidding' && s.highBid ? `High bid: ${names[s.highBid.by]} ${money(s.highBid.amount)}` : '',
    s.phase === 'sold' && s.lastResult ? `Sold to ${names[s.lastResult.winner]} for ${money(s.lastResult.price)}` : '',
  ].filter(Boolean);
  return {
    format: s.format,
    title: clean(s.title, 80),
    ...(s.itemNumber > 0 && s.phase !== 'finished' ? { progress: `Item ${s.itemNumber} of ${s.itemCount}` } : {}),
    current: live && s.current ? shown(s.current, link) : null,
    sides: SEATS.map((seat) => ({
      name: names[seat],
      stat: `${money(s.players[seat].budget)} left`,
      items: s.players[seat].lineup.map((slot) => shown(slot.item, link, slot.price ? money(slot.price) : 'free')),
    })),
    ...(notes.length ? { note: notes.join(' · ') } : {}),
  };
}

function rankingBoard(s: RankingState, names: Names, link: PictureLink): PublicBoard {
  const live = s.phase === 'placing' || s.phase === 'placed';
  return {
    format: s.format,
    title: clean(s.title, 80),
    ...(s.itemNumber > 0 && s.phase !== 'finished' ? { progress: `Item ${s.itemNumber} of ${s.itemCount}` } : {}),
    current: live && s.current ? shown(s.current, link) : null,
    sides: SEATS.map((seat) => {
      const placed = s.placed[seat];
      // A rank the cohost has sealed is only ever "locked in": the game does not send the rank itself.
      const stat = !live ? undefined : placed ? `Put it at #${placed}` : seat === 'cohost' && s.sealed ? 'Locked in' : 'Deciding';
      return {
        name: names[seat],
        ...(stat ? { stat } : {}),
        items: s.boards[seat].map((item, rank) => (item ? shown(item, link, `#${rank + 1}`) : { name: '', meta: `#${rank + 1}` })),
      };
    }),
    note: clean(s.topic, 120),
  };
}

function whoAmIBoard(s: WhoAmIState, names: Names, link: PictureLink): PublicBoard {
  // A card on somebody's head is the answer they are after. It goes up once their round is over, from
  // the result, never from the cards: the creator sees the cohost's card on their monitor all round.
  const over = s.phase === 'solved' || s.phase === 'finished';
  const result = over ? s.lastResult : null;
  return {
    format: s.format,
    title: clean(s.title, 80),
    ...(s.round > 0 ? { progress: `Round ${s.round} of ${s.rounds}` } : {}),
    current: null,
    sides: SEATS.map((seat) => {
      // Cards a player has finished with, from the tally of a game played a turn at a time.
      const done = (s.tally?.[seat] ?? []).map((one) => ({ name: clean(one.card, 80), meta: one.gaveUp ? 'gave up' : `${one.questions} questions` }));
      const card = result?.cards[seat];
      const last = card && !done.some((one) => one.name === clean(card.name, 80)) ? [shown(card, link)] : [];
      return {
        name: names[seat],
        stat: s.tally ? `${s.tally[seat].filter((one) => !one.gaveUp).length} got` : `${s.score[seat]} won`,
        items: [...done, ...last],
      };
    }),
    ...(result ? { note: result.winner ? `${names[result.winner]} got it` : 'Nobody got it' } : {}),
  };
}

function duelBoard(s: DuelState, names: Names): PublicBoard {
  // Each secret is the other player's answer: shown only once the round is over, from its result.
  const over = s.phase === 'solved' || s.phase === 'finished';
  const result = over ? s.lastResult : null;
  return {
    format: s.format,
    title: clean(s.title, 80),
    ...(s.round > 0 ? { progress: `Round ${s.round} of ${s.rounds}` } : {}),
    current: null,
    sides: SEATS.map((seat) => ({
      name: names[seat],
      stat: `${s.score[seat]} won`,
      // What each one has said out loud, and the number it was given.
      items: s.tries[seat].slice(-12).map((one) => ({ name: clean(one.text, 60), ...(one.score === null ? {} : { meta: String(one.score) }) })),
    })),
    ...(result ? { note: `${names.creator}'s was ${clean(result.secrets.creator.name, 60)}, ${names.cohost}'s was ${clean(result.secrets.cohost.name, 60)}` } : {}),
  };
}

function topTenBoard(s: TopTenState, names: Names, link: PictureLink): PublicBoard {
  // Only what has been found (or the whole list once its turn is over, which is how the game sends it).
  // Never `answers`: the full list the creator holds while the cohost guesses.
  const found = s.found.map((item, rank) => (item ? shown(item, link, `#${rank + 1}`) : { name: '', meta: `#${rank + 1}` }));
  return {
    format: s.format,
    title: clean(s.title, 80),
    ...(s.turn > 0 ? { progress: `List ${s.turn} of ${s.turns}` } : {}),
    current: null,
    sides: SEATS.map((seat) => {
      const lists = s.tally[seat];
      const guessing = s.guesser === seat && s.phase === 'guessing';
      return {
        name: names[seat],
        stat: guessing ? `${s.found.filter(Boolean).length} found · ${s.misses.length} of ${s.missesAllowed} misses` : `${lists.reduce((sum, one) => sum + one.found, 0)} found`,
        items: s.guesser === seat ? found : [],
      };
    }),
    ...(s.list ? { note: clean(s.list, 120) } : {}),
  };
}

/** A game's board as the public may see it. Built field by field: nothing of the creator's state is passed through. */
export function publicBoard(state: GameState, names: Names, link: PictureLink = () => undefined): PublicBoard {
  switch (state.format) {
    case 'blind-auction':
      return auctionBoard(state, names, link);
    case 'blind-ranking':
      return rankingBoard(state, names, link);
    case 'who-am-i':
      return whoAmIBoard(state, names, link);
    case 'scale-battle':
    case 'guess-number':
      return duelBoard(state, names);
    case 'top-ten':
      return topTenBoard(state, names, link);
  }
}

const SCENES = new Set<ProgramScene>(['challenge', 'conversation', 'chat', 'break', 'ending', 'react']);
export const isScene = (value: unknown): value is ProgramScene => typeof value === 'string' && SCENES.has(value as ProgramScene);

export type Program = ReturnType<typeof createProgram>;

/** The program's state. One lives in the engine (`program`, below); a test makes its own with a clock of its own. */
export function createProgram(clock: ProgramClock = realClock) {
  const feeds: Feed[] = [];
  /** The board of the last session to end, kept up until the next one starts. */
  let leftBoard: PublicBoard | null = null;
  /**
   * The last board a show's session left, and that show: its ending scene shows it. Kept apart from
   * leftBoard because a session with no game between them (a conversation, a break) must not carry the
   * board into its own scene, yet must not wipe it before the ending either. Already public: it is a
   * board built the same way as any other on the program.
   */
  let showBoard: { showId: string; board: PublicBoard } | null = null;
  let lastCast: ProgramCast | null = null;
  /** The scene chosen for the program (by a show's segment, or by hand), or null to follow the session. */
  let scene: ProgramScene | null = null;
  let chat: { who: string; text: string } | null = null;
  let cancelChat: (() => void) | null = null;
  /** The stream item being reacted to, as the public may see it named, or null when none is on. */
  let item: PublicItem | null = null;
  /** One true line about the pair, when Joel turned it on. */
  let pairLine: string | null = null;
  const listeners = new Set<(snapshot: ProgramSnapshot) => void>();
  let last: ProgramSnapshot | null = null;
  let lastKey = '';

  // Pictures go out under names of their own, not their deck's paths: `<deck>/<item>.jpg` names the
  // deck, and a link that can be guessed is a link that can be tried for an item not yet revealed.
  const salt = randomBytes(16).toString('hex');
  const pictures = new Map<string, string>();
  const link: PictureLink = (picture) => {
    if (!picture) return undefined;
    const id = createHash('sha256').update(salt).update(picture).digest('base64url').slice(0, 22);
    if (!pictures.has(id)) {
      pictures.set(id, picture);
      if (pictures.size > PICTURES_KEPT) pictures.delete(pictures.keys().next().value!);
    }
    return `/program/pic/${id}.jpg`;
  };

  const active = (): Feed | null => feeds.at(-1) ?? null;
  const names = (feed: Feed): Names => {
    const cast = feed.cast();
    return { creator: clean(cast.creatorName, 24) || 'Creator', cohost: clean(cast.cohostName, 24) || 'Cohost' };
  };

  const build = (): ProgramSnapshot => {
    const now = clock.now();
    const feed = active();
    // A show's ending has no game of its own: it shows the board the show's last game left.
    const ending = feed && !feed.state && scene === 'ending' && showBoard && feed.showId === showBoard.showId ? showBoard.board : null;
    const board = feed ? (feed.state ? publicBoard(feed.state, names(feed), link) : ending) : leftBoard;
    const caption = feed?.caption && (feed.caption.until === null || feed.caption.until > now) ? { who: feed.caption.who, text: tail(feed.caption.text) } : null;
    const cast = feed ? feed.cast() : null;
    if (cast) lastCast = cast;
    return {
      v: 1,
      at: now,
      scene: scene ?? (!feed ? 'break' : board ? 'challenge' : 'conversation'),
      title: board?.title ?? '',
      board,
      cohost: feed && cast ? { name: clean(cast.cohostName, 24) || 'Cohost', pose: poseOf(feed.state), speaking: feed.speaking } : null,
      caption: caption?.text ? caption : null,
      chat: chat ? { ...chat } : null,
      status: !feed ? 'idle' : feed.voiceDown ? 'hold' : feed.ready ? 'live' : 'idle',
      item: item ? { ...item } : null,
      pairLine,
    };
  };

  /** Work out the program as it stands, and tell whoever watches it if anything a viewer could see changed. */
  const publish = () => {
    const snapshot = build();
    const { at: _at, ...seen } = snapshot;
    const key = JSON.stringify(seen);
    last = snapshot;
    if (key === lastKey) return;
    lastKey = key;
    for (const listener of listeners) {
      try {
        listener(snapshot);
      } catch {
        // One watcher that fails does not stop the others.
      }
    }
  };

  /**
   * A caption that will come down: the program is worked out again the moment it does. Each session has
   * its own timer, forgotten once it has gone off and stopped when the session ends: a timer is only
   * ever stopped while it is still waiting, never one that has gone off or belongs to a session gone.
   */
  const caption = (feed: Feed, next: Caption) => {
    feed.caption = next;
    feed.cancelCaption?.();
    feed.cancelCaption = null;
    if (next.until === null) return;
    feed.cancelCaption = clock.later(Math.max(0, next.until - clock.now()) + 5, () => {
      feed.cancelCaption = null;
      if (feed.caption === next) feed.caption = null;
      publish();
    });
  };

  return {
    /** A session has begun. It is what the program shows until a newer one begins or it ends. */
    open(id: string, cast: () => ProgramCast, segment?: string | null) {
      if (feeds.some((feed) => feed.id === id)) return;
      feeds.push({ id, cast, ready: false, voiceDown: false, speaking: false, line: '', caption: null, cancelCaption: null, state: null, segment, showId: null });
      // An ordinary session goes by its game. A show's segment keeps the scene the program is showing until
      // its own show state says which one is its: following the session here put up 'conversation' for a
      // moment at every segment change (and at the show's start), before the segment's scene arrived.
      // When no scene was chosen (an ordinary session was on, or nothing), the scene on screen was worked
      // out from that other session's game: it is not the show's, so the segment waits on the break.
      // An ordinary session also has nothing to react to: an item named by a show that was left open (its
      // tab closed, never ended or put away) comes down, rather than sit under somebody else's game.
      if (!segment) {
        scene = null;
        item = null;
      } else scene ??= 'break';
      publish();
    },

    /** A session has ended. Its final board stays up until the next one begins. */
    close(id: string) {
      const at = feeds.findIndex((feed) => feed.id === id);
      if (at === -1) return;
      const feed = feeds.splice(at, 1)[0]!;
      feed.cancelCaption?.();
      feed.cancelCaption = null;
      if (!feeds.length) leftBoard = feed.state ? publicBoard(feed.state, names(feed), link) : null;
      if (feed.state && feed.showId) showBoard = { showId: feed.showId, board: publicBoard(feed.state, names(feed), link) };
      publish();
    },

    /** Something the studio was sent. Only the decisions in PROGRAM_TAKES are acted on; the event itself goes nowhere. */
    event(id: string, event: LiveEvent) {
      const feed = feeds.find((one) => one.id === id);
      if (!feed) return;
      const now = clock.now();
      switch (event.type) {
        case 'ready':
          feed.ready = true;
          break;
        case 'health':
          if (event.health.component === 'voice') feed.voiceDown = event.health.state === 'down';
          break;
        case 'show':
          // A session is only told its own segment's scene. When the show moves on, the session still on
          // the program is sent the next segment's state before it closes: taking that scene would draw
          // the next segment with this one's caption and board.
          if (feed.segment === undefined) feed.segment = event.state.segmentId;
          if (event.state.segmentId !== feed.segment) return;
          feed.showId = event.state.showId;
          // (A second session open at the same time does not move the program's scene.)
          if (feed === active() && isScene(event.state.scene)) {
            scene = event.state.scene;
            // The ending names nothing: whatever was being reacted to is over.
            if (scene === 'ending') item = null;
          }
          break;
        case 'game':
          feed.state = event.state;
          break;
        case 'cohost-start':
          feed.speaking = true;
          feed.line = '';
          caption(feed, { who: 'cohost', text: '', until: null });
          break;
        case 'cohost-text':
          feed.line = (feed.line + event.delta).slice(-2000);
          if (feed.caption?.who === 'cohost' && feed.caption.until === null) feed.caption.text = feed.line;
          else caption(feed, { who: 'cohost', text: feed.line, until: null });
          break;
        case 'cohost-done':
          feed.speaking = false;
          if (feed.caption?.who === 'cohost') caption(feed, { ...feed.caption, until: now + CAPTION_LINGER_MS });
          break;
        case 'you-text':
          // While the cohost is talking its line stays on screen: nothing moves under a sentence being said
          // (the same as the creator's phone, studio/src/lines.ts).
          if (!feed.speaking) caption(feed, { who: 'creator', text: event.text, until: now + CAPTION_LINGER_MS + 500 });
          break;
        case 'reader': {
          const ms = Math.round(((event.audio.length * 0.75) / (LIVE_SAMPLE_RATE * 2)) * 1000);
          caption(feed, { who: 'reader', text: event.text, until: now + Math.min(ms, 20_000) + CAPTION_LINGER_MS });
          break;
        }
        case 'you-start':
        case 'you-stop':
        case 'producer':
        case 'murmur':
        case 'sound':
        case 'saved':
        case 'error':
        case 'direction':
        case 'marker':
          return;
        default: {
          const unknown: never = event;
          void unknown;
          return;
        }
      }
      // Only the session on the program moves it.
      if (feed === active()) publish();
    },

    /** Choose the program's scene by hand, or null to follow the session again. */
    setScene(next: ProgramScene | null) {
      scene = next;
      if (next === 'ending') item = null;
      publish();
    },

    /**
     * A show says its scene itself, because it has no session open to say it: it is on a break, or the
     * cohost's voice is down and Joel is carrying on by himself (show-link.ts). Only taken while no
     * session is on the program: with one on, the scene is that session's to say. `unplayed` says the
     * segment has had no session of its own: the board the last session left is another segment's, and
     * comes down rather than be drawn in this one's scene.
     */
    sceneOfShow(next: ProgramScene, unplayed = false) {
      if (feeds.length) return;
      scene = next;
      if (unplayed) leftBoard = null;
      if (next === 'ending') item = null;
      publish();
    },

    /**
     * The stream item being reacted to, or null when none is on. Only what a viewer may be told: each
     * field is copied by name and cleaned, so nothing else an item carries can come through here.
     */
    setItem(next: PublicItem | null) {
      const title = next ? clean(next.title, 120) : '';
      const source = next ? clean(next.source, 60) : '';
      if (!next || !title || !source || !ITEM_KINDS.has(next.kind)) item = null;
      else {
        const text = clean(next.text ?? '', 600);
        const author = clean(next.author ?? '', 60);
        const via = clean(next.via ?? '', 20);
        item = { kind: next.kind, title, source, ...(text ? { text } : {}), ...(author ? { author } : {}), ...(via ? { via } : {}) };
      }
      publish();
    },

    /** One line about the pair ("Gremlin leads 4-2"), or null for none. Plain words, 60 characters at most. */
    setPairLine(text: string | null) {
      pairLine = (text ? clean(text, PAIR_LINE_CHARS) : '') || null;
      publish();
    },

    /** Put a chat line the creator approved on the program for a while, or take it down with null. */
    setChat(line: { who: string; text: string } | null, forMs = CHAT_SHOWN_MS) {
      cancelChat?.();
      cancelChat = null;
      const who = line ? clean(line.who, CHAT_WHO_CHARS) : '';
      const text = line ? clean(line.text, CHAT_TEXT_CHARS) : '';
      chat = who && text ? { who, text } : null;
      if (chat) {
        const shownNow = chat;
        cancelChat = clock.later(Math.max(1000, Math.min(forMs, 5 * 60_000)), () => {
          cancelChat = null;
          if (chat === shownNow) chat = null;
          publish();
        });
      }
      publish();
    },

    /** The program as it stands now. */
    snapshot(): ProgramSnapshot {
      // Worked out fresh, so a caption whose time is up is never handed to a page that has just loaded.
      publish();
      return last!;
    },

    /** Be told of every change a viewer could see. Returns a way to stop. */
    subscribe(listener: (snapshot: ProgramSnapshot) => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    /** The deck picture behind a program picture link, if that link was ever put on the program. */
    picture(id: string): string | null {
      return pictures.get(id) ?? null;
    },

    /** Whose art the program shows: the session on it, or the last one that was. */
    personaId(): string | null {
      const feed = active();
      const cast = feed ? feed.cast() : lastCast;
      return cast?.personaId || null;
    },
  };
}

/** The engine's program. */
export const program = createProgram();

/**
 * The tap in a live session (socket.ts): it opens the session's feed, closes it with the studio's
 * socket, and hands each event the studio is sent to the program. Nothing on the program can ever
 * break the session: whatever goes wrong here is written down once and the session carries on.
 */
let taps = 0;
export function programTap(
  ws: { once(event: 'close', listener: () => void): unknown },
  connectionId: string,
  cast: () => ProgramCast,
  into: Program = program,
  /** The show's segment the session was opened for (`segment=`), or null for an ordinary session. */
  segment: string | null = null,
): (event: LiveEvent) => void {
  // (Two sessions opened in the same millisecond share a log name: each gets a feed of its own.)
  const id = `${connectionId}/${++taps}`;
  let failed = false;
  const safely = (run: () => void) => {
    try {
      run();
    } catch (err) {
      if (!failed) console.error('[program] the program missed an event (the session carries on):', err instanceof Error ? err.message : err);
      failed = true;
    }
  };
  safely(() => into.open(id, cast, segment));
  ws.once('close', () => safely(() => into.close(id)));
  return (event) => safely(() => into.event(id, event));
}
