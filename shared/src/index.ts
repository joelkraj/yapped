/**
 * Types shared by the studio (browser) and the engine (local process).
 *
 * Everything in a session hangs off one clock, in seconds. A track's
 * `offsetSec` says where that file's t=0 sits on the session clock, so
 * `sourceTime = sessionTime - offsetSec`.
 */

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
  speaker?: 'creator' | 'cohost';
}

/** One Short, described as data against the session clock. */
export interface EditDecision {
  id: string;
  title: string;
  cuts: Cut[];
  captions: Caption[];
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
  drive: string;
  speakingStyle: string[];
  comedyMoves: string[];
  bannedPhrases: string[];
  limits: string[];
  takes: PersonaTake[];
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
  costUsd: number | null;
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
  | { type: 'cohost-start'; reply: number; latencyMs: number | null }
  | { type: 'cohost-text'; delta: string }
  | { type: 'cohost-done' }
  /** A line from the producer, shown on screen. */
  | { type: 'producer'; text: string }
  /** The game board changed. */
  | { type: 'game'; state: GameState }
  /** The session's recording was written into its project folder. */
  | { type: 'saved'; projectDir: string; cohostVoiceSec: number; eventCount: number; onTimeline: boolean; preview: string | null }
  | { type: 'error'; message: string };

/** Live session: what the studio tells the engine. Mic audio travels separately as binary PCM in the same format. */
export type LiveCommand =
  | { type: 'text'; text: string }
  /** The creator cut the cohost off after hearing this much of its reply. */
  | { type: 'interrupted'; playedMs: number; reply?: number }
  /** This session is being recorded into a project whose camera started at this instant (epoch ms). */
  | { type: 'recording'; sessionId: string; startedAtEpochMs: number }
  /** The studio began playing this reply at this instant (epoch ms). */
  | { type: 'played'; reply: number; atEpochMs: number }
  /** End the session and write its recording. */
  | { type: 'finalize' }
  /** How fast the producer moves the game along: 1 slowest, 100 fastest. */
  | { type: 'pace'; value: number }
  /** The creator acting on the game by hand instead of by voice. */
  | { type: 'game'; action: GameAction };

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
}

/** A prepared game: the format, its settings and the sealed list of items. */
export interface Deck {
  id: string;
  title: string;
  format: 'blind-auction';
  /** What the lineup is for, in a phrase: "the strongest Marvel team". */
  goal: string;
  budget: number;
  slots: number;
  items: GameItem[];
}

/** What the studio may know about a deck before it is played: never the items. */
export type DeckSummary = Omit<Deck, 'items'> & { itemCount: number };

export interface AuctionPlayer {
  budget: number;
  lineup: { item: GameItem; price: number }[];
}

export interface AuctionState {
  format: 'blind-auction';
  title: string;
  goal: string;
  phase: 'intro' | 'bidding' | 'sold' | 'finished';
  /** 1-based number of the item on the block; 0 before the first reveal. */
  itemNumber: number;
  itemCount: number;
  slots: number;
  /** The item on the block. Items not yet revealed are never sent. */
  current: GameItem | null;
  /** `forced` marks an opening bid the producer placed because nobody bid. */
  highBid: { by: Player; amount: number; forced?: boolean } | null;
  players: Record<Player, AuctionPlayer>;
  /** What happened to the last item: who got it and for how much. */
  lastResult: { item: GameItem; winner: Player; price: number } | null;
}

export type GameState = AuctionState;

/** The creator taking the controls: every game move can also be made by hand. */
export type GameAction =
  | { kind: 'bid'; amount: number }
  /** Stop bidding and let the cohost have the item at its bid. */
  | { kind: 'let-go' }
  /** Withdraw the last bid on the current item (for a misheard bid). */
  | { kind: 'undo' }
  /** Close the bidding now: the high bidder gets the item. */
  | { kind: 'sold' }
  /** Move on now. Mid-item this closes the bidding; nothing is ever skipped. */
  | { kind: 'next' };
