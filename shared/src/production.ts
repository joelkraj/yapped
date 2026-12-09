import type { Deck } from './index.js';

/**
 * The personal studio's production contracts: shared by the engine and the studio.
 *
 * A production has three settings that are independent of each other (who knows what, how the reveal
 * order is chosen, and how the performance is meant to go), bundled into presets so nothing has to be
 * configured during a recording. A show is a run of segments (challenges, conversation, chat, breaks);
 * each segment says how the cohost takes part in it. The creative producer can only ever propose the
 * narrow actions listed here, each stamped with where it applies and when it stops being true.
 *
 * Everything here is data: the engine owns the behaviour.
 */

// ---------- Policy ----------

/** How much a performer knows going in. The producer always sees the whole prepared deck. */
export type KnowledgeLevel =
  /** Nothing beyond the rules: the competitive blind game. */
  | 'blind'
  /** The premise and shape of the round, never upcoming items or answers. */
  | 'outline'
  /** Fuller coaching: a position to take, beats to look for, possibly items. */
  | 'coached'
  /** An agreed script. */
  | 'scripted';

/** How the order items are revealed in is chosen. */
export type RevealSelection =
  /** A random order from a recorded seed, so it can be replayed. */
  | 'seeded'
  /** An order the producer committed to before recording. */
  | 'curated'
  /** The producer may pick the next item during the round (only where the format permits it). */
  | 'discretionary';

/** How the round is meant to be performed. */
export type PerformanceMode = 'improvised' | 'directed' | 'beats' | 'scripted';

export type PresetId =
  /** Existing blind gameplay, with technical and pacing help only. */
  | 'blind-challenge'
  /** The producer plans the premise and order and cues within each performer's knowledge. The recommended start. */
  | 'produced-challenge'
  /** Performers may know more of the setup, take assigned positions, follow planned beats. */
  | 'planned-entertainment';

/** How the cohost takes part. */
export type Participation =
  /** A full partner: answers, starts things, plays. */
  | 'active'
  /** Answers when spoken to and plays its moves, starts things rarely. */
  | 'occasional'
  /** Quiet until invited by name or asked something directly. */
  | 'listening'
  /** No unsolicited speech at all, and no answers until brought back. */
  | 'offstage';

export interface ProductionPolicy {
  v: 1;
  preset: PresetId;
  knowledge: { creator: KnowledgeLevel; cohost: KnowledgeLevel };
  reveal: RevealSelection;
  performance: PerformanceMode;
  /** Private cues to the creator. At most one at a time, no more often than `minIntervalMs`, gone after `expireMs`. */
  cues: { on: boolean; minIntervalMs: number; expireMs: number };
  /** How the cohost takes part when a segment does not say. */
  participation: Participation;
}

/** The order of a deck's items and where it came from. Persisted with the recording. */
export interface OrderProvenance {
  source: 'seeded' | 'curated' | 'replay' | 'shuffle';
  /** Item ids in reveal order. */
  ids: string[];
  /** The seed a seeded order was dealt from. */
  seed?: string;
  /** When a curated order was committed (ISO), before recording began. */
  committedAt?: string;
}

// ---------- Preproduction ----------

/** Something observable during a round that makes a planned direction worth offering. */
export type OpportunityTrigger =
  /** A player spends at least this much on one item. */
  | { kind: 'spend-over'; player: 'creator' | 'cohost' | 'either'; amount: number }
  /** A later choice contradicts a claim or boast recorded earlier in the round. */
  | { kind: 'claim-contradicted' }
  /** This item comes up. */
  | { kind: 'item'; itemId: string }
  /** The two take opposite sides on something. */
  | { kind: 'disagreement' }
  /** Nothing has happened for this long. */
  | { kind: 'quiet'; ms: number }
  /** The game reaches this phase. */
  | { kind: 'phase'; phase: string };

/** A conditional direction planned before recording. It is only offered if its trigger is actually observed. */
export interface Opportunity {
  id: string;
  when: OpportunityTrigger;
  /** The private cue for the creator, three to seven words. */
  cue?: string;
  /** A compatible motivation or focus for the cohost (never words to recite). */
  cohost?: string;
  /** Why this could matter to the edit. */
  why: string;
}

/** A problem found in a deck before recording. 'block' stops the recording until fixed. */
export interface DeckCheck {
  severity: 'block' | 'warn' | 'info';
  code: string;
  message: string;
  itemIds?: string[];
}

/** The small structured plan made before recording, persisted with the recording it produced. */
export interface ProductionBrief {
  v: 1;
  id: string;
  createdAt: string;
  deckId: string;
  format: string;
  title: string;
  theme: string;
  /** Cohost persona id. */
  cohost: string;
  /** The publishing profile the recording is meant for, if chosen. */
  profileId?: string;
  audience: string;
  /** One sentence: what the viewer is promised. */
  promise: string;
  /** The one rule a viewer needs to follow it. */
  rule: string;
  /** The first choice, stake or disagreement that can become clear quickly. */
  opening: string;
  policy: ProductionPolicy;
  order: OrderProvenance;
  /** Recognizable names, spoken aliases, pictures and how the reader says them. */
  items: { id: string; name: string; aliases: string[]; picture?: string; say?: string }[];
  opportunities: Opportunity[];
  /** How it ends, and what to do if the hoped-for tension never happens. */
  ending: string;
  fallback: string;
  prep: { picturesMissing: string[]; readerLinesCached: boolean | null; voiceWarm: boolean | null; layout: string };
  deliverables: ('complete-challenge' | 'moments' | 'segment')[];
  checks: DeckCheck[];
  /** What each performer is told before recording, within their knowledge level. */
  briefing: { creator: string; cohost: string };
  /** How the brief was written: by a model (which) or by the plain fallback. */
  madeBy: string;
}

// ---------- Direction during a round ----------

/** A private cue on the creator's monitor. Never spoken, never on the program. */
export interface DirectorCue {
  id: string;
  showId: string;
  segmentId: string;
  /** The game's revision when the cue was made: a cue from an older revision is dropped, not shown late. */
  revision: number;
  /** Three to seven words. */
  text: string;
  /** More, shown only when asked for. */
  context?: string;
  /** Epoch ms. */
  createdAt: number;
  expiresAt: number;
  /** The observed events that justify it (log refs or ledger ids). */
  because: string[];
  /** The creator asked for a suggestion. */
  requested?: boolean;
}

/** Where a marker or a proposal applies. */
export type MarkerKind = 'mark' | 'bad-take' | 'exclude-start' | 'exclude-end' | 'producer' | 'segment-start' | 'segment-end';

/** An editorial marker made during recording. Times are epoch ms; the recording places them on the session clock. */
export interface EditorialMarker {
  id: string;
  kind: MarkerKind;
  at: number;
  by: 'creator' | 'producer';
  note?: string;
}

/** The only things the creative producer may propose. Anything else is refused. */
export type ProducerAction =
  | { kind: 'cue'; cue: DirectorCue }
  | { kind: 'cohost-context'; text: string }
  | { kind: 'suggest-segment'; segmentId: string; why: string }
  | { kind: 'advance'; boundary: string }
  | { kind: 'scene'; scene: ProgramScene }
  | { kind: 'mark'; marker: EditorialMarker };

/** A proposal, stamped so it can be validated on receipt and again just before it is carried out. */
export interface Proposal {
  id: string;
  showId: string;
  segmentId: string;
  revision: number;
  because: string[];
  recipient: 'creator' | 'cohost' | 'program' | 'editor';
  priority: 'low' | 'normal' | 'high';
  createdAt: number;
  expiresAt: number;
  /** The game phase it was made for: an old proposal is not valid in a later round with the same phase name, because the revision differs. */
  phase?: string;
  /** The knowledge level of the recipient it was checked against. */
  knowledge: KnowledgeLevel;
  action: ProducerAction;
}

// ---------- Shows ----------

export type SegmentKind = 'challenge' | 'conversation' | 'chat' | 'break';

/**
 * Scenes of the public program. 'react' is the scene whenever a stream item is on: the thing being
 * reacted to is large, the camera and the cohost sit beside it. No segment needs to ask for it.
 */
export type ProgramScene = 'challenge' | 'conversation' | 'chat' | 'break' | 'ending' | 'react';

// ---------- What a stream segment reacts to ----------

/** What kind of thing an item is: a clip, someone's post, a news headline, or a topic with nothing to show but its name. */
export type StreamItemKind = 'video' | 'post' | 'headline' | 'topic';

/**
 * One thing to react to in a stream segment. "Public" fields may be shown to viewers; "private" ones
 * are for Joel's desk or for the cohost and never reach the program or the watch window.
 */
export interface StreamItem {
  /** Lower-case letters, digits and dashes, unique in the show. */
  id: string;
  kind: StreamItemKind;
  /** Public, 120 characters at most. */
  title: string;
  /** Public, 60 at most: the outlet, the channel, or where Joel found it. */
  source: string;
  /** Where it is, always https. */
  url?: string;
  /** A clip the official player may show. */
  embed?: { provider: 'youtube'; videoId: string; startSec?: number; endSec?: number };
  /** Public, 600 at most: a post's own words, or Joel's own note. */
  text?: string;
  /** Public, 60 at most: who wrote the post. */
  author?: string;
  /** Public, 20 at most: where the post is from ("X", "TikTok", "Reddit", "Instagram", "Bluesky"). */
  via?: string;
  /** A picture Joel put in the inbox, by its id there. Never an address. */
  picture?: { id: string };
  /** Private, 400 at most: the feed's own description, or what a video read found. */
  summary?: string;
  durationSec?: number;
  /** Private, 200 at most: why it is in today's show. */
  why: string;
  /** Private, 300 at most: Joel's own angle on it. */
  angle?: string;
  /** Private, 700 at most: the cohost's position on it. */
  cohost?: string;
  /** Up to six moments worth stopping at; a time only when a video was really read. */
  beats?: { note: string; atSec?: number }[];
  /** A stand-in, put on only when the item before it cannot be shown. */
  backup?: boolean;
  /** What may be done with it on stream: shown in the player, linked to only, or read as Joel's own words. */
  rights: 'embed' | 'link-only' | 'own-words';
  /** Where it came from, when (ISO time), and its id there. */
  origin: { from: 'inbox' | 'trends' | 'youtube-rss' | 'youtube-api' | 'news-rss' | 'hackernews' | 'bluesky' | 'game'; at: string; id?: string };
}

/** What a segment carries of the day: which part of the stream it is, and what is reacted to in it, in order. */
export interface SegmentPlan {
  type: 'open' | 'hits' | 'story' | 'react' | 'posts' | 'bit' | 'reset' | 'close';
  items: StreamItem[];
  /** Private, 600 at most: Joel's notes for the part. */
  notes?: string;
}

/** Where an item stands in its show. 'unshowable': it could not be shown (a clip that refuses to play). */
export type ItemStatus = 'pending' | 'current' | 'done' | 'skipped' | 'unshowable';

/** An item as the cohost's live session is told it: what it is and the cohost's own brief, never Joel's why or angle. */
export interface ItemBrief {
  id: string;
  kind: StreamItemKind;
  title: string;
  source: string;
  text?: string;
  author?: string;
  via?: string;
  summary?: string;
  cohost?: string;
  beats?: { note: string; atSec?: number }[];
}

/** An item as the public program may show it. Nothing else of an item ever reaches the program. */
export interface PublicItem {
  kind: StreamItemKind;
  title: string;
  source: string;
  text?: string;
  author?: string;
  via?: string;
}

export interface Segment {
  id: string;
  kind: SegmentKind;
  title: string;
  deckId?: string;
  briefId?: string;
  /** A time budget, in seconds, or none. */
  budgetSec?: number;
  participation: Participation;
  scene: ProgramScene;
  /** What the segment reacts to, when it is a stream part with items. A game or a break carries none. */
  plan?: SegmentPlan;
}

/** A show's plan: its segments in order. */
export interface Rundown {
  v: 1;
  showId: string;
  title: string;
  segments: Segment[];
}

/** Where a show stands, as the creator's monitor sees it. */
export interface ShowState {
  showId: string;
  segmentId: string | null;
  segmentIndex: number;
  /** Epoch ms. */
  startedAt: number;
  /** Bumped by every manual override, segment change, mute and voice reconnect: queued automation from an older revision is discarded. */
  revision: number;
  participation: Participation;
  scene: ProgramScene;
  directionMuted: boolean;
  cohostMuted: boolean;
  /** The creator asked to hold at the next safe boundary (and has not said carry on). */
  held?: boolean;
  /** The game has reached that boundary and is holding there now. */
  holding?: boolean;
  /** The item that is on now (StreamItem.id), or null when none is. While one is on the scene is 'react'. */
  itemId?: string | null;
}

// ---------- Public program ----------

/** A board as the public may see it: names and pictures of what has been revealed, never what has not. */
export interface PublicBoard {
  format: string;
  title: string;
  progress?: string;
  current?: { name: string; picture?: string } | null;
  sides: { name: string; stat?: string; items: { name: string; picture?: string; meta?: string }[] }[];
  note?: string;
}

/** What the public program may show. Built from an allowlist at the server boundary. */
export interface ProgramSnapshot {
  v: 1;
  at: number;
  scene: ProgramScene;
  title: string;
  board: PublicBoard | null;
  cohost: { name: string; pose: string; speaking: boolean } | null;
  caption: { who: 'creator' | 'cohost' | 'reader'; text: string } | null;
  chat: { who: string; text: string } | null;
  status: 'live' | 'reconnecting' | 'hold' | 'idle';
  /** The item being reacted to, as viewers may see it named, or null when none is on. */
  item?: PublicItem | null;
  /** One true line about the pair ("Gremlin leads 4-2"), only when Joel turned it on. */
  pairLine?: string | null;
}

/** The program socket only ever carries snapshots. It accepts nothing. */
export type ProgramEvent = { type: 'snapshot'; snapshot: ProgramSnapshot };

// ---------- Health and preflight ----------

export type HealthComponent = 'voice' | 'listening' | 'chat' | 'recording' | 'disk' | 'obs-output' | 'obs-control' | 'restream' | 'destination' | 'program' | 'producer' | 'spending';

/** One component's health. 'unknown' means no data, 'stale' means old data: neither is shown as fine. */
export interface HealthState {
  component: HealthComponent;
  state: 'ok' | 'degraded' | 'down' | 'unknown' | 'stale';
  detail: string;
  /** Epoch ms of the observation. */
  at: number;
  /** Which one, when there are several (a destination id, say). */
  id?: string;
}

export interface PreflightItem {
  id: string;
  label: string;
  state: 'ok' | 'warn' | 'fail' | 'unknown';
  detail: string;
  /** What to do about it, in plain words. */
  fix?: string;
}

export interface PreflightReport {
  at: string;
  items: PreflightItem[];
}

// ---------- Prepared content (the producer's batches, shown on Today) ----------

/** How a prepared challenge is meant to be performed: real play, play the producer steers, or planned beats. */
export type PreparedStyle = 'authentic' | 'directed' | 'semi-scripted';

/** Whether something a challenge needs is ready, can be made ready on this computer, or needs Joel. */
export type AssetState = 'ready' | 'fixable' | 'fallback' | 'missing';

/**
 * One challenge the producer has researched and prepared, ready to record with one press. It is the
 * producer's view: `plan` may name every item and the planned order, so it is never shown to a
 * performer who should not know them. What each performer is told is in `briefing`, already filtered
 * to their knowledge level.
 */
export interface PreparedChallenge {
  v: 1;
  id: string;
  createdAt: string;
  /** The deck it plays (an existing or a newly built one in games/decks). */
  deckId: string;
  format: string;
  title: string;
  /** Why now: the trend, topic or past result it rides, with where that came from. */
  why: { text: string; source: string; at?: string }[];
  /** Candidate hooks for the first seconds of the Short, best first. Judgement, not measured. */
  hooks: string[];
  style: PreparedStyle;
  preset: PresetId;
  /** The saved brief (ProductionBrief.id) a recording of it opens with. */
  briefId: string;
  /** Pictures, reader lines and the like: what is ready and what still needs doing. */
  assets: { state: AssetState; detail: string; itemIds?: string[] }[];
  /** Blocking deck checks; a challenge with any is not offered for one-press recording. */
  blocked: DeckCheck[];
  /** Rough length of the recording, in minutes. */
  minutes: number;
  /** Producer-only notes: planned conflicts, talking points, callbacks, likely clip moments. */
  plan: { conflicts: string[]; talkingPoints: string[]; callbacks: string[]; clipBets: string[] };
  briefing: { creator: string; cohost: string };
  /** How it was made: by which model, or by the plain rules on this computer. */
  madeBy: string;
}

/** A day's batch of prepared challenges, kept in projects/_production/batches/<id>.json. */
export interface PreparedBatch {
  v: 1;
  id: string;
  createdAt: string;
  /** The day it is meant for (YYYY-MM-DD, the creator's time zone). */
  day: string;
  challenges: PreparedChallenge[];
  /** What the producer looked at to choose them, and anything it could not reach. */
  sources: { name: string; state: 'used' | 'unavailable' | 'stale'; detail: string }[];
  /** New decks drafted with this batch (DeckDraft ids), waiting for Joel's accept or discard on Today. */
  drafts?: string[];
}

// ---------- New decks the producer drafted (accepted or discarded by Joel on Today) ----------

/**
 * Where a new deck stands. A draft is never one of the decks a recording can use: only Joel's accept
 * moves it into games/decks. 'needs-model' is an idea the plain rules could not write honestly: no deck,
 * only what writing it would take and cost.
 */
export type DeckDraftState = 'draft' | 'needs-model' | 'accepted' | 'discarded';

/**
 * A new deck the producer drafted for a topic no deck covers, or one imported from a folder of decks.
 * Kept in projects/_production/drafts/<id>.json. `deck` is the producer's: it names every item and the
 * hidden category, so the studio is shown `DeckDraftView` instead unless it asks for the full view.
 */
export interface DeckDraft {
  v: 1;
  id: string;
  createdAt: string;
  state: DeckDraftState;
  /** The format as Today names it: a deck format, or 'mystery-draft' for a secret auction. */
  format: string;
  /** What Joel sees as its name: never the hidden category. */
  title: string;
  /** This week's topic it rides, when it rides one (trends.ts's topic, word for word). */
  topic?: string;
  /** Why it was drafted, with where that came from. */
  why: { text: string; source: string; at?: string }[];
  /** Who wrote it: a model's name, "import", or the plain rules. */
  madeBy: string;
  /** The deck, whole (producer only). Absent while it needs the model. */
  deck?: Deck;
  /** The deck checks as they stand for the draft (a name card counts for an item with no picture). */
  checks: DeckCheck[];
  /** For 'needs-model': what writing it would cost, an estimate, never a measured figure. */
  estimate?: { usdLow: number; usdHigh: number; detail: string };
  /** For an imported deck: the file it came from and the id it had there. */
  importedFrom?: { file: string; id?: string; sha256?: string };
  /** When Joel accepted or discarded it. */
  decidedAt?: string;
  /** After accepting: the deck's id in games/decks, and the challenge prepared for it. */
  accepted?: { deckId: string; batchId?: string; challengeId?: string };
}

/** A draft as Joel may see it before playing it: no items, no hidden category, problems without names. */
export type DeckDraftView = Omit<DeckDraft, 'deck'> & { view: 'creator' | 'full'; itemCount: number; canAccept: boolean; deck?: Deck };
