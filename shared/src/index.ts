/**
 * Types shared by the studio (browser) and the engine (local process).
 *
 * Everything in a session hangs off one clock, in seconds. A track's
 * `offsetSec` says where that file's t=0 sits on the session clock, so
 * `sourceTime = sessionTime - offsetSec`.
 */

import type { DirectorCue, EditorialMarker, HealthState, ItemBrief, MarkerKind, Participation, SegmentPlan, ShowState } from './production.js';

export * from './production.js';
export * from './publishing.js';
export * from './speech.js';

export type Shape = 'vertical' | 'square';

export interface TrackRef {
  id: string;
  kind: 'video' | 'audio';
  /** Path relative to the project folder. */
  file: string;
  offsetSec: number;
  durationSec: number;
  sampleRate?: number;
}

export interface Timeline {
  version: 1;
  sessionId: string;
  createdAt: string;
  durationSec: number;
  tracks: TrackRef[];
  /** Everything that happened in the session, one JSON object per line, each timed on the session clock. Path relative to the project folder. */
  events?: string;
}

export interface Cut {
  startSec: number;
  endSec: number;
}

export interface Caption {
  startSec: number;
  endSec: number;
  text: string;
  speaker?: 'creator' | 'cohost' | 'producer';
  /**
   * The words on this caption card, on the session clock. The speaker renderer uses these timings to
   * light the active word instead of flashing a whole phrase at once.
   */
  words?: { text: string; startSec: number; endSec: number }[];
}

/** Words that stay on screen for a stretch of the session: what is on each player's card, say. */
export interface Label {
  startSec: number;
  endSec: number;
  /** Shown over the creator's camera. */
  creator?: string;
  /** Shown in the cohost's panel. */
  cohost?: string;
  /** Pictures of what is on each card, as `<deck>/<item>.jpg` under games/decks/pictures. */
  creatorPicture?: string;
  cohostPicture?: string;
  /** The game's score at this point, chalked on the board in the cohost's den. */
  score?: { creator: number; cohost: number };
}

/** A player's build as it stands for a stretch of the session: the starting picture with everything won so far added to it. */
export interface BuildPicture {
  player: Player;
  /** The picture, relative to the project folder. */
  file: string;
  startSec: number;
  endSec: number;
  /** What was added to make it, when it is not the bare starting picture. */
  item?: string;
}

/** A picture that pops up big the moment a thing is named, the way the big game channels do it. */
export interface PicturePop {
  atSec: number;
  /** `<deck>/<item>.jpg` under games/decks/pictures. */
  picture: string;
  name: string;
}

/** The cohost's avatar changes pose at this moment of the session and holds it until the next change. */
export interface PoseChange {
  atSec: number;
  /** The name of a pose there is art for: smug, outraged, gleeful, wounded, suspicious, deadpan, shocked. */
  pose: string;
}

/** Who fills the frame for a stretch of the session. */
export interface Shot {
  startSec: number;
  endSec: number;
  on: 'creator' | 'cohost';
}

/** A big tick or cross that pops up when a yes-or-no question is answered. */
export interface Stamp {
  atSec: number;
  kind: 'yes' | 'no';
}

/** A sound effect laid over the voices. */
export interface SoundCue {
  atSec: number;
  name: 'ding' | 'buzzer' | 'pop' | 'win' | 'reveal' | 'bid' | 'lock' | 'sale';
}

/** One owned/committed item on the persistent game board in a Short. */
export interface GameBoardSlot {
  label: string;
  /** `<deck>/<item>.jpg` under games/decks/pictures. */
  picture?: string;
  /** A price, rank, score, or other compact receipt shown with the item. */
  meta?: string;
}

/** One player's side of a persistent game board. */
export interface GameBoardSide {
  name: string;
  /** Money, score, remaining slots, or another one-line state readout. */
  stat?: string;
  slots: GameBoardSlot[];
}

/**
 * A format-aware board snapshot that survives camera cuts. The live game remains the source of truth;
 * these are editorial snapshots derived from its event log for the rendered Short.
 */
export interface GameBoardFrame {
  startSec: number;
  endSec: number;
  mode: 'auction' | 'ranking' | 'duel';
  title: string;
  progress?: string;
  center?: GameBoardSlot & { owner?: Player };
  sides: Record<Player, GameBoardSide>;
  /** A final comparison or viewer prompt. */
  footer?: string;
  final?: boolean;
  /**
   * This player has locked a place for the thing in the middle and it is sealed: it was fixed before
   * the other one said theirs, and is shown when theirs is in. Drawn as a padlock on their side.
   */
  sealed?: Player;
}

/** One Short, described as data against the session clock. */
export interface EditDecision {
  id: string;
  title: string;
  cuts: Cut[];
  captions: Caption[];
  labels?: Label[];
  /** The game's persistent state, rebuilt from deterministic game events for post-production. */
  boards?: GameBoardFrame[];
  poses?: PoseChange[];
  /**
   * How the frame is laid out. 'split' is the creator above the cohost. 'speaker' gives the whole frame
   * to whoever is talking, cutting between them, with the other one in a corner.
   */
  layout?: 'split' | 'speaker';
  /** Speaker layout: who has the frame, and when. Anything not covered is the creator's. */
  shots?: Shot[];
  /** Speaker layout: stretches where the creator's shot punches in. */
  zooms?: Cut[];
  stamps?: Stamp[];
  pops?: PicturePop[];
  /** In a build-off, each player's build as a picture, from one thing won to the next (see render/builds.ts). */
  builds?: BuildPicture[];
  sounds?: SoundCue[];
  /** Big words over the first seconds of the video: the game, and what is at stake. */
  hook?: { text: string; sub?: string; sec?: number };
  /** The names shown in front of each speaker's captions. */
  names?: { creator: string; cohost: string };
}

/** What the studio tells the engine about each track when a session ends. */
export interface ClientTrackInfo {
  id: string;
  startedAtMs: number;
  stoppedAtMs: number;
  mimeType?: string;
}

/** A reading of the mic's own clock against the session clock. */
export interface ClockSample {
  wallSec: number;
  audioClockSec: number;
  samplesSent: number;
  /** Samples of silence inserted to cover audio the device skipped. */
  silenceFilled: number;
}

export interface FinishRequest {
  wallDurationMs: number;
  tracks: ClientTrackInfo[];
  micClock?: ClockSample[];
}

export interface SyncResult {
  /** Mic time minus camera time for the same sound, near the start. */
  startLagSec: number;
  /** Same measurement near the end. */
  endLagSec: number;
  driftSec: number;
  /** 0..1; how clearly the two recordings matched. */
  confidence: number;
}

export interface CaptureCheck {
  name: string;
  pass: boolean;
  detail: string;
}

export interface CaptureReport {
  sessionId: string;
  projectDir: string;
  wallDurationSec: number;
  cam: { file: string; bytes: number; durationSec: number; width: number; height: number; fps: number; codec: string };
  mic: { file: string; bytes: number; durationSec: number; sampleRate: number };
  sync: SyncResult | null;
  micClock: ClockSample[];
  checks: CaptureCheck[];
  pass: boolean;
}

// ---------------------------------------------------------------------------
// Cohost persona and the personality lab
// ---------------------------------------------------------------------------

export interface PersonaTake {
  topic: string;
  stance: string;
  /** 1-10. How hard the cohost holds this; it only concedes to a better argument. */
  conviction: number;
}

/** A cohost character. Lives in personas/<id>.json; nothing about it is hard-coded. */
export interface Persona {
  id: string;
  name: string;
  tagline: string;
  /** Default language model, as a provider/model id. */
  model: string;
  voice: {
    provider: 'fal-elevenlabs';
    model: string;
    voice: string;
    stability?: number;
    speed?: number;
  };
  /** Voice used in live conversation (a Grok Voice name such as "rex"). */
  liveVoice?: string;
  /** A handful of lines in this persona's spoken register. They set the sound; they are not a script. */
  spokenExamples?: string[];
  /** The same, for games other than the auction, by game format ("who-am-i"). */
  gameExamples?: Record<string, string[]>;
  drive: string;
  speakingStyle: string[];
  comedyMoves: string[];
  bannedPhrases: string[];
  limits: string[];
  takes: PersonaTake[];
  /**
   * What it always falls for and what it cannot stand, whatever the game: kinds of thing, not things.
   * A friend knows these about it, and can bait it with them.
   */
  always?: { loves: string[]; hates: string[] };
  /**
   * It swears. `true` is the real words, the way two friends on an adults' stream do; `'soft'` is the
   * words a streamer who has to stay clean uses instead ("effing", "dang", "freaking"). Either way it is
   * said at the top of what it is told and again at the end: as one rule among a hundred it was never
   * once followed.
   */
  swears?: boolean | 'soft';
  /**
   * The slang it has picked up from being online all day, each with what it means so it is used right:
   * "cooked: finished, done for". A word at a time and not in every line.
   */
  lingo?: string[];
  /**
   * The character in ten lines, for the condensed instructions (YAPPED_PROMPT=short): what the long
   * list in `speakingStyle` comes to. Without it the condensed instructions use the long list.
   */
  brief?: string[];
  emotions: string[];
}

/** A scripted test: the creator's lines are fixed, the cohost's replies are what we judge. */
export interface Scenario {
  id: string;
  title: string;
  whatItTests: string;
  /** What the cohost is told about the show and game state. */
  setup: string;
  creatorLines: string[];
}

export interface LabVariant {
  personaId: string;
  model: string;
}

export interface LabTurn {
  creator: string;
  emotion: string;
  text: string;
  /** Time until the first word arrived. This is the delay a viewer would feel. */
  firstTokenMs: number;
  totalMs: number;
}

export interface LabEntryStats {
  avgFirstTokenMs: number;
  avgTotalMs: number;
  avgWords: number;
  bannedHits: string[];
  /** What the priced replies cost; null when none was priced. Not the whole cost when unpricedTurns > 0. */
  costUsd: number | null;
  /** Replies whose cost the service did not report: not in costUsd. Missing in runs kept before 2026-12. */
  unpricedTurns?: number;
  error?: string;
}

/** One variant's performance, shown under a letter so scoring is blind. */
export interface LabEntry {
  label: string;
  turns: LabTurn[];
  stats: LabEntryStats;
}

export interface LabRun {
  runId: string;
  scenarioId: string;
  createdAt: string;
  entries: LabEntry[];
}

export interface LabScore {
  /** 0 = not funny, 3 = would clip it. */
  funny: number;
  pushedBack: boolean;
  inCharacter: boolean;
}

export interface LabScoreRequest {
  scores: Record<string, LabScore>;
  favourite: string | null;
}

export interface LabReveal {
  runId: string;
  mapping: Record<string, LabVariant>;
}

export interface LeaderboardRow {
  personaId: string;
  model: string;
  runs: number;
  wins: number;
  avgFunny: number;
  pushbackRate: number;
  inCharacterRate: number;
  avgFirstTokenMs: number;
  avgCostUsd: number | null;
}

export interface LabConfig {
  personas: Persona[];
  scenarios: Scenario[];
  models: string[];
  /** Which service answers model calls, or null if no key is configured. */
  llmProvider: string | null;
  voiceReady: boolean;
}

/** Live session: what the engine tells the studio. Cohost audio travels separately as binary PCM (16-bit, mono, LIVE_SAMPLE_RATE). */
export type LiveEvent =
  | { type: 'ready'; voice: string }
  | { type: 'you-start' }
  | { type: 'you-stop' }
  | { type: 'you-text'; text: string }
  /** `reply` numbers the cohost's replies within the session, so the studio can report when each one was heard. */
  | { type: 'cohost-start'; reply: number; latencyMs: number | null; /** The cohost is deliberately talking over the creator, so their voice must not cut this reply off. */ overTalk?: boolean; /** How long the reply's first words may be held, in ms: a hesitation or a reluctant concession (engine cohost/timing.ts). Only a voice that knows its words before its sound sets it. */ pauseMs?: number }
  | { type: 'cohost-text'; delta: string; /** Where in the reply's sound these words begin, in ms, when the voice hands its words over with their sound (the chain voice). The studio shows them once that much has played. */ atMs?: number }
  | { type: 'cohost-done' }
  /** A line from the producer, shown on screen. */
  | { type: 'producer'; text: string }
  /** The reader says a line. `audio` is the recording as base64 16-bit PCM at LIVE_SAMPLE_RATE. */
  | { type: 'reader'; text: string; audio: string; /** Numbers the reader's lines, so the studio can say when each began to play. */ line?: number }
  /** A small sound from the cohost while the creator is talking ("mm", a short laugh). `audio` as for `reader`; played quietly, under them. */
  | { type: 'murmur'; name: string; audio: string }
  /** A semantic result sound: auction sale, ranking lock, round win, or no-winner reveal. */
  | { type: 'sound'; name: 'sale' | 'lock' | 'win' | 'reveal' }
  /** The game board changed. */
  | { type: 'game'; state: GameState }
  /** The session's recording was written into its project folder. */
  | { type: 'saved'; projectDir: string; cohostVoiceSec: number; eventCount: number; onTimeline: boolean; preview: string | null }
  | { type: 'error'; message: string }
  /** A private cue for the creator's monitor, or null to clear it. Never spoken, never on the program. */
  | { type: 'direction'; cue: DirectorCue | null }
  /** Where the show stands: segment, participation, mutes, revision. */
  | { type: 'show'; state: ShowState }
  /** One component's health changed. */
  | { type: 'health'; health: HealthState }
  /** A marker was recorded (the creator's own, or the producer's). */
  | { type: 'marker'; marker: EditorialMarker };

/** Live session: what the studio tells the engine. Mic audio travels separately as binary PCM in the same format. */
export type LiveCommand =
  | { type: 'playback-gaps'; reply: number; count: number; totalGapMs: number; maxGapMs: number }
  | { type: 'text'; text: string }
  /** The creator cut the cohost off after hearing this much of its reply. */
  | { type: 'interrupted'; playedMs: number; reply?: number; muted?: boolean }
  /** This session is being recorded into a project whose camera started at this instant (epoch ms). */
  | { type: 'recording'; sessionId: string; startedAtEpochMs: number }
  /** The studio began playing this reply at this instant (epoch ms). */
  | { type: 'played'; reply: number; atEpochMs: number; /** It had been stopped under the creator's voice (see `held`) and is starting again from its first sound. */ again?: boolean }
  /** The creator talked over this reply as it began: the studio has stopped it and is waiting for them to finish, to start it again. */
  | { type: 'held'; reply: number }
  /** End the session and write its recording. */
  | { type: 'finalize' }
  /** How fast the producer moves the game along: 1 slowest, 100 fastest. */
  | { type: 'pace'; value: number }
  /** The creator acting on the game by hand instead of by voice. */
  | { type: 'game'; action: GameAction }
  /** A still from the creator's camera, as a base64 JPEG, for a cohost that has been allowed to see them. */
  | { type: 'frame'; jpeg: string }
  /** Someone in the stream's chat said something; with `gift`, they sent money with it ("$5"). `picked`: a line the creator chose from the desk for the two of them to answer. */
  | { type: 'chat'; who: string; text: string; gift?: string; picked?: boolean }
  /** The show put a stream item on (or, with null, took it off) in this connection's segment: what the cohost is told about it. Sent by the engine's own show, never by the studio. */
  | { type: 'item'; item: ItemBrief | null; segment?: { title: string; type: SegmentPlan['type']; notes?: string } }
  /** The watch window began or stopped playing a clip (also sent every few seconds while one plays). `atSec` is where in the clip, `atEpochMs` when the studio saw it. */
  | { type: 'watching'; on: boolean; itemId?: string; atSec?: number; atEpochMs: number }
  /** Dismiss the cue on the monitor. */
  | { type: 'direction-dismiss'; id: string }
  /** Stop (or allow again) all private direction, at once, including any being prepared. */
  | { type: 'direction-mute'; on: boolean }
  /** Ask the producer for a suggestion now. */
  | { type: 'direction-request' }
  /** Emergency mute: the cohost goes silent at once, queued speech included, until unmuted. */
  | { type: 'cohost-mute'; on: boolean }
  /** How the cohost takes part from now on. */
  | { type: 'participation'; mode: Participation }
  /** Pause the game at its next safe boundary (nothing new is read or dealt), or carry on. */
  | { type: 'hold'; on: boolean }
  /** Mark a moment, flag a bad take, or start/end an interval the edit must leave out. `atEpochMs` is when the creator pressed it. */
  | { type: 'mark'; kind: MarkerKind; atEpochMs: number; note?: string }
  /** The studio began playing reader line `line` at this instant (epoch ms, output latency included). */
  | { type: 'reader-played'; line: number; atEpochMs: number }
  /** A talk-over decision the studio made, with the evidence it made it on, for the log. */
  | {
      type: 'talk-over';
      reply: number;
      decision: 'hold' | 'resume' | 'cut';
      atEpochMs: number;
      /** The deciding frame's level in the speech band, the room's, and the whole band's (RMS). */
      band: number;
      room: number;
      level: number;
      /** How strongly that frame repeated at a voice's pitch (0 to 1), and the echo of the studio's own sound allowed for. */
      voicing?: number;
      echo?: number;
      /** How long they had been talking over the reply (ms). */
      spokeMs?: number;
      /** A held reply thrown away because they went on talking (decision 'cut'). */
      dropped?: boolean;
    };

export const LIVE_SAMPLE_RATE = 24000;

/** The voices the live cohost can use (Grok Voice presets). */
export const LIVE_VOICES = [
  'rex', 'leo', 'sal', 'ara', 'eve', 'carina', 'zagan', 'helix', 'orion', 'luna', 'iris', 'altair', 'zenith',
  'perseus', 'helios', 'lux', 'kepler', 'rigel', 'cosmo', 'celeste', 'ursa', 'sirius', 'lumen', 'castor', 'naksh', 'atlas',
] as const;

// ---------- Games ----------

export type Player = 'creator' | 'cohost';

export interface GameItem {
  id: string;
  name: string;
  /** One line the producer reads out with the reveal. */
  blurb?: string;
  /** Other ways the name gets said or heard ("Spidey"), for games where saying the name is the move. */
  aliases?: string[];
  /** The number itself, in games where the secret is a number: 42000 for a card that reads "$42k". */
  value?: number;
  /**
   * Its picture, as `<deck id>/<item id>.jpg` under games/decks/pictures. An empty string means one was
   * looked for and nothing good enough was found.
   */
  picture?: string;
  /**
   * True things about it, looked up on the web when the deck was written: for what is newer than the
   * models know. The cohost argues from these, and is told to trust them over its own memory.
   */
  facts?: string[];
}

/** A prepared auction: its settings and the sealed list of items. */
export interface AuctionDeck {
  id: string;
  title: string;
  format: 'blind-auction';
  /** What has happened that the deck is about and the models are too old to know, looked up when it was written. */
  news?: string;
  /** What the lineup is for, in a phrase: "the strongest Marvel team". */
  goal: string;
  /** What is being built, in the words the reader uses to open the game ("doomsday bunker"). Taken from the title when left out. */
  noun?: string;
  budget: number;
  /** About how many items make a lineup. It is a guide for the players, not a limit. */
  slots: number;
  /** How many of the items are dealt into one game. All of them when left out. */
  itemsPerGame?: number;
  /**
   * Items that are always dealt, by id: the new thing a game of this week is about. Without it a
   * ranking of GTA games dealt five of nine at random, and the one that had just come out was not among them.
   */
  must?: string[];
  /**
   * 'lineup' (the default): slots are a guide, and leftovers are shared out. 'draft': slots are a hard
   * limit. A full board is done and the other player gets what is left for nothing; a player who is out
   * of money with slots still empty takes whatever the other one decides to keep or dump on them.
   */
  style?: 'lineup' | 'draft';
  /** Neither player is told the goal until the end. The viewers see it the whole time. */
  secret?: boolean;
  items: GameItem[];
}

/** A prepared game of Who Am I: a pile of cards that are all the same kind of thing. */
export interface WhoAmIDeck {
  id: string;
  title: string;
  format: 'who-am-i';
  /** What every card is, in the singular, as it is said in "Guess your ...": "Marvel character". */
  noun: string;
  /** How many rounds make a game. Three when left out. */
  rounds?: number;
  /**
   * Wide first questions that suit any card in the deck ("Am I a shooter?"). The cohost is handed a few
   * at the start of each round, so its first questions do not come from the card it is looking at.
   */
  openers?: string[];
  items: GameItem[];
}

/**
 * A prepared duel of secrets. Each player is handed a secret that the other has to name.
 * - 'scale-battle': the secret is a thing ("pho"). You name things, and the other rates each from 0 to
 *   100 for how close it is to their secret.
 * - 'guess-number': the secret is a number (an age, a salary). You ask what life is like at that number,
 *   then close in on it.
 */
export interface DuelDeck {
  id: string;
  title: string;
  format: 'scale-battle' | 'guess-number';
  /** What every secret is, in the singular: "food", "age", "salary". */
  noun: string;
  /** How many rounds make a game. Two when left out. */
  rounds?: number;
  /** Guess the Number only: questions about life at that number ("What car would you drive on this salary?"). */
  questions?: string[];
  items: GameItem[];
}

/** A prepared blind ranking: things read out one at a time, each locked into a rank before the next is known. */
export interface RankingDeck {
  id: string;
  title: string;
  format: 'blind-ranking';
  /** What has happened that the deck is about and the models are too old to know, looked up when it was written. */
  news?: string;
  /** What is being ranked and which way, as it is said: "fast food chains, best to worst". */
  topic: string;
  /** How many ranks there are, and so how many items are dealt. Five when left out. */
  slots?: number;
  /**
   * Items that are always dealt, by id: the new thing a game of this week is about. Without it a
   * ranking of GTA games dealt five of nine at random, and the one that had just come out was not among them.
   */
  must?: string[];
  items: GameItem[];
}

/**
 * A prepared Guess the Top 10: ranked lists, one for each turn. A player is told what the list is of
 * ("the most recognizable superheroes in the world") and names things they think are on it; each one
 * that is goes up at its rank, and each one that is not is a miss.
 */
export interface TopTenDeck {
  id: string;
  title: string;
  format: 'top-ten';
  /** What each list is of, as it is said after "Guess the top ten": "most recognizable superheroes in the world". */
  lists: string[];
  /** How long each list is. Ten when left out. */
  size?: number;
  /** Every list's entries, one list after another in the order of `lists`, each from first place down. */
  items: GameItem[];
}

/** A prepared game: the format, its settings and the sealed list of items. */
export type Deck = AuctionDeck | WhoAmIDeck | DuelDeck | RankingDeck | TopTenDeck;
export type GameFormat = Deck['format'];

type Summary<D> = D extends Deck ? Omit<D, 'items'> & { itemCount: number } : never;
/** What the studio may know about a deck before it is played: never the items. */
export type DeckSummary = Summary<Deck>;

export interface AuctionPlayer {
  budget: number;
  /** A price of 0 means the item was handed out, not bought. */
  lineup: { item: GameItem; price: number }[];
}

export interface AuctionState {
  format: 'blind-auction';
  title: string;
  /** What the lineup is for. Empty while it is still a secret from the players. */
  goal: string;
  /** The goal is being kept from both players until the end. */
  secret: boolean;
  style: 'lineup' | 'draft';
  /** 'choosing': one player is out of money, and the other is deciding whether to keep the item or dump it on them. */
  phase: 'intro' | 'bidding' | 'choosing' | 'sold' | 'finished';
  /** Who is deciding, while the phase is 'choosing'. */
  chooser: Player | null;
  /** 1-based number of the item on the block; 0 before the first reveal. */
  itemNumber: number;
  itemCount: number;
  slots: number;
  /** The item on the block. Items not yet revealed are never sent. */
  current: GameItem | null;
  highBid: { by: Player; amount: number } | null;
  /** Items that came up and drew no bid. They are handed out at the end. */
  unsold: GameItem[];
  players: Record<Player, AuctionPlayer>;
  /** What happened to the last item: who got it and for how much. Null if nobody bid on it. */
  lastResult: { item: GameItem; winner: Player; price: number } | null;
  /**
   * The lot is about to sell to `by` unless someone bids: it sells at `until` (epoch ms). `held` says
   * what it is waiting on before the count can finish (speech still being written down, a bid being
   * checked). Missing or null when nothing is closing.
   */
  closing?: { by: Player; until: number; held?: 'speech' | 'ears' | 'referee' | null } | null;
}

/**
 * Who Am I: each player has a card on their head that only the other can see. They take turns asking
 * yes-or-no questions about their own card, and the first to name it wins the round.
 */
export interface WhoAmIState {
  format: 'who-am-i';
  title: string;
  noun: string;
  phase: 'intro' | 'asking' | 'solved' | 'finished';
  /** 1-based; 0 before the first cards are dealt. */
  round: number;
  rounds: number;
  /**
   * The card on each player's head. The creator's own is null until the round is over, because the
   * studio is where the creator is looking. The recording keeps both, for the edit.
   */
  cards: Record<Player, GameItem | null>;
  /** Questions each player has asked about their own card this round. A rough count, from what was heard. */
  questions: Record<Player, number>;
  /** Rounds won. */
  score: Record<Player, number>;
  /** How the last round ended. A null winner means it was skipped, or the one guessing gave up. */
  lastResult: { winner: Player | null; cards: Partial<Record<Player, GameItem>> } | null;
  /**
   * Played a turn at a time (one card, one guesser, the other only answers): whose turn it is to
   * guess. Missing when both have a card at once.
   */
  guesser?: Player | null;
  /** In a game played a turn at a time: each card a player has had, how many questions it took, and whether they gave up on it. */
  tally?: Record<Player, { card: string; questions: number; gaveUp: boolean }[]>;
}

/** A duel of secrets (Guessing Scale Battle, Guess the Number): each player knows their own and is after the other's. */
export interface DuelState {
  format: 'scale-battle' | 'guess-number';
  title: string;
  noun: string;
  phase: 'intro' | 'guessing' | 'solved' | 'finished';
  /** 1-based; 0 before the first secrets are dealt. */
  round: number;
  rounds: number;
  /**
   * Each player's secret. The creator sees their own, because they have to answer for it. The cohost's
   * is null until the round is over. The recording keeps both, for the edit.
   */
  secrets: Record<Player, GameItem | null>;
  /**
   * What each player has tried on the other this round, oldest first. In the scale battle it is a thing
   * they named and the 0 to 100 it was given; in Guess the Number it is a number they guessed.
   */
  tries: Record<Player, { text: string; score: number | null }[]>;
  /** Rounds won. */
  score: Record<Player, number>;
  /** How the last round ended. A null winner means it was skipped. */
  lastResult: { winner: Player | null; secrets: Record<Player, GameItem> } | null;
}

/** Blind ranking: both players rank the same items on their own boards, one at a time, with no take-backs. */
export interface RankingState {
  format: 'blind-ranking';
  title: string;
  topic: string;
  phase: 'intro' | 'placing' | 'placed' | 'finished';
  /** 1-based number of the item being placed; 0 before the first. */
  itemNumber: number;
  itemCount: number;
  current: GameItem | null;
  /** Each player's board, rank 1 first. Null is an open rank. */
  boards: Record<Player, (GameItem | null)[]>;
  /** The rank each player gave the current item, 1-based. Null until they have placed it. */
  placed: Record<Player, number | null>;
  /**
   * The cohost has locked its rank for the current item and it is sealed: the creator goes first on
   * this one, and the cohost's rank was fixed when the item was read, before they said a word. It is
   * shown the moment theirs is in.
   */
  sealed?: boolean;
}

/** One player's go at a list in Guess the Top 10: how many of it they found, how many names they got wrong, and whether they gave up. */
export interface TopTenTally {
  list: string;
  found: number;
  misses: number;
  gaveUp: boolean;
}

/** Guess the Top 10 as the studio sees it. */
export interface TopTenState {
  format: 'top-ten';
  title: string;
  phase: 'intro' | 'guessing' | 'solved' | 'finished';
  /** Whose list this is to guess. Null before the first. */
  guesser: Player | null;
  /** What the list is of. */
  list: string;
  /** 1-based number of the list being played, and how many there are. */
  turn: number;
  turns: number;
  /**
   * The list by rank, first place first. An entry is null until it has been found or the list is over.
   * While the cohost is guessing, the creator is shown all of it in `answers` instead: they are the
   * one who knows.
   */
  found: (GameItem | null)[];
  /** The whole list, sent only while it is the cohost's to guess, and for any list once it is over. */
  answers: GameItem[] | null;
  /** Names said that are not on the list, oldest first. */
  misses: string[];
  /** How many misses end the turn. */
  missesAllowed: number;
  /** Each list a player has had. */
  tally: Record<Player, TopTenTally[]>;
  /** Clues the producer has given the creator on this list, on their screen only (never the program), oldest first. */
  hints?: string[];
}

export type GameState = AuctionState | WhoAmIState | DuelState | RankingState | TopTenState;

/** The creator taking the controls: every game move can also be made by hand. */
export type GameAction =
  /** Who Am I: this player named their card, and the producer missed it. */
  | { kind: 'got-it'; by: Player }
  /** Who Am I, a turn at a time: the one guessing gives up on their card. */
  | { kind: 'give-up' }
  /** Blind ranking: lock the current item into this rank (1-based). `by` is the seat placing it; the creator when left out. */
  | { kind: 'place'; rank: number; by?: Player }
  /** A draft where the cohost is out of money: keep the item, or dump it on the cohost. */
  | { kind: 'keep' }
  | { kind: 'give' }
  | { kind: 'bid'; amount: number }
  /** Stop bidding and let the cohost have the item at its bid. */
  | { kind: 'let-go' }
  /** Withdraw the last bid on the current item (for a misheard bid), or a seat's last placing. */
  | { kind: 'undo'; by?: Player }
  /** Close the bidding now: the high bidder gets the item. */
  | { kind: 'sold' }
  /** Move on now. Mid-item this closes the bidding; nothing is ever skipped. */
  | { kind: 'next' }
  /** Guess the top 10: the creator asks the producer for a private clue to one they have not found. */
  | { kind: 'hint' };

/** A realtime voice model the cohost can run on, and whether its key is set up. */
export interface LiveModelInfo {
  id: 'grok' | 'openai' | 'gemini' | 'chain-sonnet' | 'chain-haiku' | 'chain-sol';
  label: string;
  ready: boolean;
  /** The .env key it needs. */
  needs: string;
}
