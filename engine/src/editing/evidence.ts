import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Caption, Cut, KnowledgeLevel, Opportunity, PerformanceMode } from '@yapped/shared';
import { createLedger, type LedgerEntry } from '../production/ledger.js';
import { UserError } from '../http-util.js';

/**
 * What the edit may build on (brief 7.2): the creator's own marks, the stretches they left out, the
 * editorial ledger of what was actually observed, and the production the session was made under.
 *
 * The plan is not evidence. A brief's opportunities are things that might have happened; only the
 * ledger says what did. So a title, a stake line or a description can assert a reversal, a win or a price
 * only where the ledger (or the board) shows it inside the cut, and can describe the experience as blind
 * or unscripted only where the production allows it. Anything read into what happened stays labelled as
 * interpretation, apart from what was observed.
 *
 * Where it comes from:
 * - `editorial.json`, written by the direction session when a recording ends: the markers on the session
 *   clock, the leave-out intervals and the ledger.
 * - The session log, for a recording whose editorial.json was never written (the engine stopped before
 *   the session ended): its `marker` lines, and the ledger replayed from its lines, which gives the same
 *   ledger every time (see production/ledger.ts).
 * - `production.json`, for the policy and the planned opportunities. A session with none is an ordinary
 *   one: blind and improvised, as the game has always been played.
 */

export interface Span {
  startSec: number;
  endSec: number;
}

/** How far before a "bad take" press the take it flags reaches: the exchange the creator just heard go wrong. */
export const BAD_TAKE_REACH_SEC = 10;
/** A mark covers the moment it was pressed after, and the setup just before it. */
export const MARK_BEFORE_SEC = 20;
export const MARK_AFTER_SEC = 5;

export interface ObservedEntry {
  id: string;
  kind: LedgerEntry['kind'];
  by: LedgerEntry['by'];
  /** On the session clock. */
  atSec: number;
  observed: string;
  /** Never a fact: what it might mean for the edit. */
  interpretation?: string;
  item?: string;
  amount?: number;
  stance?: 'for' | 'against';
  resolves?: string;
  /**
   * The exact events it rests on, as `<connectionId>#<seq>` (see live/socket.ts), so the edit can say
   * which events in the log it was built on. Empty where the source cannot name them: a log written
   * before events carried `seq`, or one whose connection cannot be told.
   */
  refs: string[];
}

export interface ProductionMode {
  preset: string;
  performance: PerformanceMode;
  knowledge: { creator: KnowledgeLevel; cohost: KnowledgeLevel };
  cues: boolean;
  /** What the brief planned. None of it is evidence that it happened. */
  planned: Opportunity[];
}

export interface Editorial {
  /** Intervals the creator left out (exclude-start to exclude-end; one never ended runs to the end). */
  exclusions: (Span & { ids: string[] })[];
  /** What each "bad take" press flags. */
  badTakes: (Span & { id: string })[];
  /** What each "mark" press covers: kept in mind first when choosing. */
  marks: (Span & { id: string; note?: string })[];
  ledger: ObservedEntry[];
  /** Null for an ordinary session. */
  production: ProductionMode | null;
  /**
   * When direction was off and when the cohost was silenced. Not left out: a muted stretch is still
   * part of the game and may be cut in. It only says what could not have happened there, so nothing
   * claims the producer set up a moment, or the cohost said a line, inside one. Empty for a session
   * recorded before mutes were kept.
   */
  muted: Muted;
  /** Where the markers and the ledger were read from. */
  source: 'editorial.json' | 'log' | 'none';
}

/** A stretch when something was muted, on the session clock. `lane` is the connection whose mute it was, where the log says. */
export interface MutedSpan extends Span {
  lane?: string;
}

/** The stretches when direction was muted (the producer cued nothing) and when the cohost was muted (it said nothing). */
export interface Muted {
  direction: MutedSpan[];
  cohost: MutedSpan[];
}

interface MuteAt {
  what: 'direction' | 'cohost';
  muted: boolean;
  atSec: number;
  lane?: string;
}

const MUTABLE = new Set(['direction', 'cohost']);

/** The log's `mute` lines (see production/direction.ts), on the session clock. */
function mutesFromEvents(events: LogEvent[]): MuteAt[] {
  return events
    .filter((event) => event.type === 'mute' && MUTABLE.has(event.what as string) && typeof event.muted === 'boolean')
    .map((event) => ({
      what: event.what as MuteAt['what'],
      muted: event.muted as boolean,
      atSec: typeof event.atSessionSec === 'number' ? event.atSessionSec : event.t,
      ...(typeof event.lane === 'string' ? { lane: event.lane } : {}),
    }));
}

/**
 * Pair each mute with the unmute after it, for each connection apart. A mute never lifted runs to the
 * end. A second press of the same state is no change (direction.ts never writes one, but an old or
 * merged record might hold one), and a stretch of no length could hold nothing, so it is not kept.
 */
export function mutedStretches(mutes: MuteAt[], durationSec: number): Muted {
  const out: Muted = { direction: [], cohost: [] };
  const open = new Map<string, MuteAt>();
  for (const one of [...mutes].sort((a, b) => a.atSec - b.atSec)) {
    const key = `${one.what}\u0000${one.lane ?? ''}`;
    const was = open.get(key);
    if (one.muted && !was) open.set(key, one);
    else if (!one.muted && was) {
      open.delete(key);
      if (one.atSec > was.atSec) out[one.what].push({ startSec: was.atSec, endSec: one.atSec, ...(was.lane ? { lane: was.lane } : {}) });
    }
  }
  for (const was of open.values()) if (durationSec > was.atSec) out[was.what].push({ startSec: was.atSec, endSec: durationSec, ...(was.lane ? { lane: was.lane } : {}) });
  for (const what of ['direction', 'cohost'] as const) out[what].sort((a, b) => a.startSec - b.startSec);
  return out;
}

/** The muted stretches a set of cuts reaches into, for the edit's own record. */
export const mutedIn = (muted: Muted, cuts: Span[]): Muted => ({
  direction: muted.direction.filter((span) => cuts.some((cut) => overlaps(cut, span))),
  cohost: muted.cohost.filter((span) => cuts.some((cut) => overlaps(cut, span))),
});

interface LogEvent {
  t: number;
  type: string;
  seq?: number;
  marker?: { id?: string; kind?: string; note?: string };
  atSessionSec?: number | null;
  /** Whose connection the line came from, when a recording was composed from more than one (see live/compose.ts). */
  lane?: string;
  [key: string]: unknown;
}

const readJson = async <T>(file: string): Promise<T | null> => {
  try {
    return JSON.parse(await fsp.readFile(file, 'utf8')) as T;
  } catch {
    return null;
  }
};

interface MarkerAt {
  id: string;
  kind: string;
  atSec: number;
  note?: string;
}

/** Pair leave-out starts with their ends, in time order; a start never ended is left out to the end. */
function pairExclusions(markers: MarkerAt[], durationSec: number): Editorial['exclusions'] {
  const out: Editorial['exclusions'] = [];
  let open: MarkerAt | null = null;
  for (const marker of [...markers].sort((a, b) => a.atSec - b.atSec)) {
    if (marker.kind === 'exclude-start' && !open) open = marker;
    else if (marker.kind === 'exclude-end' && open) {
      out.push({ startSec: open.atSec, endSec: marker.atSec, ids: [open.id, marker.id] });
      open = null;
    }
  }
  if (open) out.push({ startSec: open.atSec, endSec: durationSec, ids: [open.id] });
  return out;
}

const REPLAY = 'replay';

/**
 * The ledger replayed from the session log, on the session clock.
 *
 * Each entry names the events it rests on as the live ledger would have, `<connectionId>#<seq>`. A
 * composed log can hold several connections whose `seq` each start again from 1, so the replay is fed
 * each line's place in the log in place of its `seq`, and every ref is turned back into the line's own
 * connection and `seq` afterwards. A line with no `seq`, or whose connection `connectionOf` cannot tell,
 * is named by nothing rather than by a guess.
 */
export function ledgerFromEvents(events: LogEvent[], connectionOf: (event: LogEvent) => string | null = (event) => (typeof event.lane === 'string' ? event.lane : null)): ObservedEntry[] {
  const ledger = createLedger(REPLAY, () => 0);
  events.forEach((event, i) => ledger.observe({ ...event, seq: i }, Math.round(event.t * 1000)));
  const realRef = (ref: string): string | null => {
    const event = ref.startsWith(`${REPLAY}#`) ? events[Number(ref.slice(REPLAY.length + 1))] : undefined;
    if (!event || typeof event.seq !== 'number') return null;
    const connection = connectionOf(event);
    return connection ? `${connection}#${event.seq}` : null;
  };
  return ledger.entries().map((entry) => observedOf({ ...entry, refs: entry.refs.map(realRef).filter((ref): ref is string => !!ref) }, entry.at / 1000));
}

/** The refs as written, keeping only names: an editorial.json from before entries carried refs has none. */
const refsOf = (refs: unknown): string[] => (Array.isArray(refs) ? [...new Set(refs.filter((ref): ref is string => typeof ref === 'string' && ref.includes('#')))] : []);

function observedOf(entry: LedgerEntry, atSec: number): ObservedEntry {
  return {
    id: entry.id,
    kind: entry.kind,
    by: entry.by,
    atSec,
    observed: entry.observed,
    ...(entry.interpretation ? { interpretation: entry.interpretation } : {}),
    ...(entry.item ? { item: entry.item } : {}),
    ...(entry.amount !== undefined ? { amount: entry.amount } : {}),
    ...(entry.stance ? { stance: entry.stance } : {}),
    ...(entry.resolves ? { resolves: entry.resolves } : {}),
    refs: refsOf(entry.refs),
  };
}

/**
 * Whose connection a log line came from, for naming its events: the line's own lane in a composed log
 * of several, else the one connection the recording had. That is told by editorial.json, the project's
 * only lane (a lane is named after its connection), or the refs the live ledger wrote into the log.
 * Null when none of them says, and then nothing is named.
 */
async function connectionOfLog(projectDir: string, events: LogEvent[], filed: string | undefined): Promise<(event: LogEvent) => string | null> {
  let only: string | null = typeof filed === 'string' && filed ? filed : null;
  if (!only) {
    const lanesDir = path.join(projectDir, 'lanes');
    const lanes: string[] = [];
    for (const entry of await fsp.readdir(lanesDir, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isDirectory()) continue;
      const manifest = await readJson<{ lane?: string }>(path.join(lanesDir, entry.name, 'manifest.json'));
      if (typeof manifest?.lane === 'string') lanes.push(manifest.lane);
    }
    if (lanes.length === 1) only = lanes[0]!;
  }
  if (!only) {
    const written = new Set<string>();
    for (const event of events) {
      if (event.type !== 'ledger' || typeof event.lane === 'string') continue;
      for (const ref of refsOf((event.entry as { refs?: unknown } | undefined)?.refs)) written.add(ref.slice(0, ref.lastIndexOf('#')));
    }
    if (written.size === 1) only = [...written][0]!;
  }
  return (event) => (typeof event.lane === 'string' ? event.lane : only);
}

/** Everything the edit may build on for one recorded session. */
export async function readEditorial(projectDir: string, events: LogEvent[], durationSec: number): Promise<Editorial> {
  const file = await readJson<{
    markers?: { id: string; kind: string; atSec: number | null; note?: string }[];
    exclusions?: { fromSec: number | null; toSec: number | null; startId: string; endId: string | null }[];
    ledger?: (LedgerEntry & { atSec: number | null })[];
    connectionId?: string;
    mutes?: { what?: string; muted?: boolean; atSec?: number | null }[];
  }>(path.join(projectDir, 'editorial.json'));

  // The log's marker lines, always: a recording cut short has them and no editorial.json.
  const logged: MarkerAt[] = events
    .filter((event) => event.type === 'marker' && event.marker?.kind)
    .map((event, i) => ({ id: event.marker!.id ?? `log${i}`, kind: event.marker!.kind!, atSec: typeof event.atSessionSec === 'number' ? event.atSessionSec : event.t, ...(event.marker!.note ? { note: event.marker!.note } : {}) }));
  const filed: MarkerAt[] = (file?.markers ?? []).filter((m) => typeof m.atSec === 'number').map((m) => ({ id: m.id, kind: m.kind, atSec: m.atSec!, ...(m.note ? { note: m.note } : {}) }));
  // One marker can be in both: the file's copy wins, by id.
  const markers = [...filed, ...logged.filter((m) => !filed.some((f) => f.id === m.id))];

  const exclusions = pairExclusions(markers, durationSec);
  // The file's own pairing too, in case it saw an end the log lost (both are left out: leaving out more is the safe side).
  for (const one of file?.exclusions ?? []) {
    if (typeof one.fromSec !== 'number') continue;
    const endSec = typeof one.toSec === 'number' ? one.toSec : durationSec;
    if (!exclusions.some((e) => Math.abs(e.startSec - one.fromSec!) < 0.01 && Math.abs(e.endSec - endSec) < 0.01)) exclusions.push({ startSec: one.fromSec, endSec, ids: [one.startId, ...(one.endId ? [one.endId] : [])] });
  }
  const badTakes = markers.filter((m) => m.kind === 'bad-take').map((m) => ({ id: m.id, startSec: Math.max(0, m.atSec - BAD_TAKE_REACH_SEC), endSec: m.atSec + 0.3 }));
  const marks = markers.filter((m) => m.kind === 'mark').map((m) => ({ id: m.id, startSec: Math.max(0, m.atSec - MARK_BEFORE_SEC), endSec: Math.min(durationSec, m.atSec + MARK_AFTER_SEC), ...(m.note ? { note: m.note } : {}) }));

  const ledger = file?.ledger?.length
    ? file.ledger.filter((entry) => typeof entry.atSec === 'number').map((entry) => observedOf(entry, entry.atSec!))
    : ledgerFromEvents(events, await connectionOfLog(projectDir, events, file?.connectionId));

  // The mutes, from the log and the file alike, as with the markers: a recording cut short has only the
  // log's. One in both (same what, same state, same moment) is counted once.
  const loggedMutes = mutesFromEvents(events);
  const filedMutes: MuteAt[] = (file?.mutes ?? [])
    .filter((one) => MUTABLE.has(one.what as string) && typeof one.muted === 'boolean' && typeof one.atSec === 'number')
    .map((one) => ({ what: one.what as MuteAt['what'], muted: one.muted!, atSec: one.atSec! }));
  const mutes = [...loggedMutes, ...filedMutes.filter((f) => !loggedMutes.some((l) => l.what === f.what && l.muted === f.muted && Math.abs(l.atSec - f.atSec) < 0.01))];

  return {
    exclusions: exclusions.sort((a, b) => a.startSec - b.startSec),
    badTakes,
    marks,
    ledger,
    production: await productionMode(projectDir),
    muted: mutedStretches(mutes, durationSec),
    source: file ? 'editorial.json' : markers.length || mutes.length ? 'log' : 'none',
  };
}

async function productionMode(projectDir: string): Promise<ProductionMode | null> {
  const record = await readJson<{ preset?: string; policy?: { preset: string; performance: PerformanceMode; knowledge: { creator: KnowledgeLevel; cohost: KnowledgeLevel }; cues?: { on?: boolean } }; brief?: { opportunities?: Opportunity[] } }>(path.join(projectDir, 'production.json'));
  if (!record?.policy) return null;
  return {
    preset: record.policy.preset ?? record.preset ?? 'unknown',
    performance: record.policy.performance,
    knowledge: record.policy.knowledge,
    cues: !!record.policy.cues?.on,
    planned: record.brief?.opportunities ?? [],
  };
}

/**
 * An output cannot be made because of what the creator left out: everything in it is left out, or a
 * leave-out sits in the middle of something that has to be in one piece. Told apart from other failures
 * because the output made before the leave-out was known now shows what the creator asked to keep out.
 */
export class LeftOutError extends UserError {}

/** Every stretch no cut may contain: the leave-out intervals and the bad takes. */
export const leftOut = (editorial: Pick<Editorial, 'exclusions' | 'badTakes'>): Span[] => [...editorial.exclusions, ...editorial.badTakes].map(({ startSec, endSec }) => ({ startSec, endSec }));

const overlaps = (a: Span, b: Span) => a.startSec < b.endSec && b.startSec < a.endSec;

/**
 * The cuts with every left-out stretch taken out of them. A cut that straddles one is split around it;
 * a sliver shorter than a tenth of a second is not worth a cut.
 */
export function subtract(cuts: Cut[], out: Span[]): Cut[] {
  let left = cuts.map((cut) => ({ ...cut }));
  for (const span of out) {
    const next: Cut[] = [];
    for (const cut of left) {
      if (!overlaps(cut, span)) next.push(cut);
      else {
        if (span.startSec - cut.startSec >= 0.1) next.push({ ...cut, endSec: span.startSec });
        if (cut.endSec - span.endSec >= 0.1) next.push({ ...cut, startSec: span.endSec });
      }
    }
    left = next;
  }
  return left.sort((a, b) => a.startSec - b.startSec);
}

/** Whether a stretch of the session touches anything left out. */
export const touchesLeftOut = (span: Span, out: Span[]) => out.some((one) => overlaps(span, one));

/** How many of the given spans fall inside a mark. */
export const markedCount = (spans: Span[], marks: Span[]) => spans.filter((span) => marks.some((mark) => overlaps(span, mark))).length;

// ---------- Captions against the audio ----------

/** A caption word may sit this far outside the audio it was heard in (word timings are not exact). */
const HEARD_SLACK = 0.3;

/** Who can be heard when, on the session clock: the mic for the creator, the voice track for the cohost and the reader. */
export interface Heard {
  creator: Span[];
  cohost: Span[];
  producer: Span[];
}

/**
 * The caption words with no source audio under them: a line in the record that was never played, or a
 * word timed into silence. They are not shown; the edit says how many there were.
 */
export function unheardWords(captions: Caption[], heard: Heard): { speaker: string; text: string; atSec: number }[] {
  const out: { speaker: string; text: string; atSec: number }[] = [];
  for (const caption of captions) {
    const lane = heard[(caption.speaker as keyof Heard) ?? 'creator'] ?? heard.creator;
    for (const word of caption.words ?? [{ text: caption.text, startSec: caption.startSec, endSec: caption.endSec }]) {
      const under = lane.some((span) => word.startSec < span.endSec + HEARD_SLACK && span.startSec - HEARD_SLACK < word.endSec);
      if (!under) out.push({ speaker: caption.speaker ?? 'creator', text: word.text, atSec: word.startSec });
    }
  }
  return out;
}

/** The captions with the unheard words taken out, and a card with none left dropped. */
export function onlyHeard(captions: Caption[], unheard: { atSec: number; speaker: string }[]): Caption[] {
  if (!unheard.length) return captions;
  const gone = (speaker: string | undefined, at: number) => unheard.some((w) => w.speaker === (speaker ?? 'creator') && Math.abs(w.atSec - at) < 1e-6);
  const out: Caption[] = [];
  for (const caption of captions) {
    if (!caption.words?.length) {
      if (!gone(caption.speaker, caption.startSec)) out.push(caption);
      continue;
    }
    const words = caption.words.filter((word) => !gone(caption.speaker, word.startSec));
    if (!words.length) continue;
    out.push({ ...caption, words, text: words.map((word) => word.text).join(' '), startSec: words[0]!.startSec });
  }
  return out;
}

/** More than this share of a cut's caption words unheard, and its captions are not to be trusted at all. */
export const UNHEARD_LIMIT = 0.25;

/**
 * The technical faults of a built cut, in plain words: captions with no audio under them, and a
 * performer who has lines in it but cannot be heard.
 */
export function technicalFaults(captions: Caption[], unheard: { speaker: string }[], heard: Heard, cuts: Cut[], names: { creator: string; cohost: string }): string[] {
  const faults: string[] = [];
  const words = captions.reduce((sum, caption) => sum + (caption.words?.length ?? 1), 0) + unheard.length;
  if (unheard.length) {
    const share = unheard.length / Math.max(1, words);
    faults.push(
      share > UNHEARD_LIMIT
        ? `captions not accurate: ${unheard.length} of ${words} caption words have no source audio under them`
        : `${unheard.length} caption word${unheard.length === 1 ? '' : 's'} with no source audio under ${unheard.length === 1 ? 'it was' : 'them were'} taken out`,
    );
  }
  for (const who of ['creator', 'cohost'] as const) {
    const lines = captions.filter((caption) => caption.speaker === who).length + unheard.filter((w) => w.speaker === who).length;
    if (!lines) continue;
    const audible = heard[who].reduce((sum, span) => sum + cuts.reduce((inner, cut) => inner + Math.max(0, Math.min(span.endSec, cut.endSec) - Math.max(span.startSec, cut.startSec)), 0), 0);
    if (audible < 0.3) faults.push(`${names[who]} has lines in this cut but cannot be heard in it`);
  }
  return faults;
}

/** Whether a set of faults rejects the cut (some only note a repair that was made). */
export const rejectsCut = (faults: string[]) => faults.some((fault) => !/ taken out$/.test(fault));

// ---------- Claims in titles, stake lines and descriptions ----------

export interface ClaimContext {
  ledger: ObservedEntry[];
  production: ProductionMode | null;
  names: { creator: string; cohost: string };
  /** The game's states, for who won. */
  events: LogEvent[];
  /** The stretches the text describes: a Short's cuts, or the whole episode. */
  within: Span[];
  /**
   * What the creator left out. Nothing in it counts as shown, however near a cut it is: the slack that
   * allows for an event logged a moment late must not reach into a stretch cut out of the video.
   */
  out?: Span[];
  /**
   * When direction and the cohost were muted (see Editorial.muted). Read from the events' `mute` lines
   * when not given, so every caller that passes the events is held to them.
   */
  muted?: Muted;
}

const REVERSAL =
  /\b(?:chang(?:e|es|ed|ing) (?:his|her|their|its|my) mind|flip[- ]?flop\w*|u-?turns?|(?:eats?|ate|eating) (?:his|her|their|its) words|takes? it (?:all )?back|took it (?:all )?back|(?:went|goes|going) back on|backtrack\w*|contradict\w*|after (?:saying|swearing|claiming|insisting|vowing)|(?:said|swore|swears|says|claimed) (?:he|she|they|it|w+)? ?(?:would ?n[o']?t|wouldn't|would never|won'?t|didn'?t want|did not want)|(?:buys?|bought|gets?|got|takes?|took|pays? for|paid for|grabs?|grabbed) (?:it|them|one|the \w+) anyway|caves?|caved|hypocrit\w*|backfires?|backfired|regrets? (?:it|buying|paying)|eats crow)\b/i;
const WIN = /\b(?:wins?|won|winning|beats?|beat|beating|destroys?|destroyed|crushes|crushed|defeats?|defeated|outsmarts?|outsmarted)\b/i;
const LOSE = /\b(?:loses?|lost|losing)\b/i;
/** A verb that reports what someone else did or said: "Joel says Gremlin won". */
const REPORTING = /\b(?:says?|said|thinks?|thought|claims?|claimed|insists?|insisted|swears?|swore|admits?|admitted|reckons?|reckoned|believes?|believed|argues?|argued)\b/gi;
const PAID = /\b(?:paid|pays|paying|spent|spends|spending|bids?|bidding|for)\s+\$\s?(\d+)/gi;
const UNSCRIPTED = /\b(?:unscripted|no script|not scripted|improvised|improv)\b/i;
const UNPLANNED = /\b(?:unplanned|nothing (?:was )?planned|spontaneous(?:ly)?|unrehearsed)\b/i;
const BLIND = /\b(?:blind(?:ly|folded)?|without knowing|had no idea|has no idea|no idea what|(?:does|did)(?: no|n'?)t know what|not knowing)\b/i;
/** Packaging that credits the producer (direction) with setting something up. */
const PRODUCER_SETUP =
  /\b(?:(?:producer|director)(?:'s)?\b[^.?!]{0,40}?\b(?:sets? (?:\w+ ){0,2}up|setting (?:\w+ ){0,2}up|set-?ups?|cue[sd]?|cueing|planted|plants?|staged|stages|engineered|arranged|steered|prompted|twists?)|(?:set up|cued|planted|staged|engineered|arranged|steered|prompted) by (?:the |an? |ai )*(?:producer|director))\b/i;
/** Packaging that has a player saying something. */
const SAYS = /\b(?:says?|said|saying|tells?|told|roasts?|roasted|roasting|jokes?|joked|joking|laughs?|laughed|mocks?|mocked|claims?|claimed|swears?|swore|yells?|yelled|screams?|screamed|trash[- ]talks?|trash[- ]talked|calls? (?:him|her|them|it|\w+) out|called (?:him|her|them|it|\w+) out)\b/i;
/** What the producer did that a viewer could see come of it: a cue shown, a note given to the cohost. */
const DIRECTED = new Set(['shown', 'given']);

/** The connections a ledger entry's events came from (`<connectionId>#<seq>`). */
const connectionsOf = (refs: string[]) => new Set(refs.map((ref) => ref.slice(0, ref.lastIndexOf('#'))));

/**
 * Whether a moment falls in a muted stretch that applies to it. A stretch with no lane applies to every
 * connection, and so does every stretch to a moment that cannot be tied to one: the safe side is to
 * credit less. (The mute starts at once and the unmute lets it speak again at that same moment.)
 */
const mutedAt = (at: number, spans: MutedSpan[], lanes: Set<string>) => spans.some((span) => (!span.lane || !lanes.size || lanes.has(span.lane)) && at >= span.startSec && at < span.endSec);

/** A ledger entry that rests on the cohost being heard: a line or a laugh, never a move on the board. */
const heardFromCohost = (entry: ObservedEntry) => entry.by === 'cohost' && (entry.kind === 'claim' || entry.kind === 'reaction' || (entry.kind === 'reversal' && entry.amount === undefined));

/**
 * How long after a kept cut ends a game result may be logged and still be what the cut shows. The board
 * changes, and the line about it is said, a moment before the engine writes the result down: a sale
 * logged 0.9 s after the cut ends is the sale the viewer just saw. (The same tolerance as the cut's own
 * reach for a result, in the cutter.)
 */
export const RESULT_LATE_SEC = 1.2;

const inside = (at: number, within: Span[], slack = 3, late = slack) => within.some((span) => at >= span.startSec - slack && at <= span.endSec + late);
/** Inside the cut and not in anything left out. */
const shown = (at: number, ctx: Pick<ClaimContext, 'within' | 'out'>, slack = 3, late = slack) => inside(at, ctx.within, slack, late) && !(ctx.out ?? []).some((span) => at >= span.startSec && at <= span.endSec);
/** A game result (a round, the final score, a sale): a second either side, or logged up to RESULT_LATE_SEC after the cut. */
const resultShown = (at: number, ctx: Pick<ClaimContext, 'within' | 'out'>) => shown(at, ctx, 1, Math.max(1, RESULT_LATE_SEC));

interface ScoredEvent extends LogEvent {
  score?: { creator: number; cohost: number } | null;
  format?: string;
  phase?: string;
  lastResult?: { winner?: unknown } | null;
}

/**
 * Who has won, by the final score (null for a tie, or a game that keeps none), and when the score became
 * final: the first moment it stood as it ended. A cut shows the win only if it shows that moment.
 */
function finalWinner(events: ScoredEvent[]): { who: 'creator' | 'cohost'; atSec: number } | null {
  const scored = events.filter((event) => event.type === 'game' && event.score);
  const last = scored.at(-1)?.score;
  if (!last || last.creator === last.cohost) return null;
  let at = scored.length - 1;
  while (at > 0 && scored[at - 1]!.score!.creator === last.creator && scored[at - 1]!.score!.cohost === last.cohost) at--;
  return { who: last.creator > last.cohost ? 'creator' : 'cohost', atSec: scored[at]!.t };
}

/** The rounds won inside the cut (an auction's `lastResult.winner` is who bought a thing, not who won). */
function roundsWon(events: ScoredEvent[], ctx: Pick<ClaimContext, 'within' | 'out'>): Set<'creator' | 'cohost'> {
  const out = new Set<'creator' | 'cohost'>();
  let score = { creator: 0, cohost: 0 };
  for (const event of events) {
    if (event.type !== 'game') continue;
    if (event.score) {
      for (const who of ['creator', 'cohost'] as const) if (event.score[who] > score[who] && resultShown(event.t, ctx)) out.add(who);
      score = event.score;
    }
    const winner = event.lastResult?.winner;
    if (event.format !== 'blind-auction' && (winner === 'creator' || winner === 'cohost') && resultShown(event.t, ctx)) out.add(winner);
  }
  return out;
}

const ALIASES = (names: ClaimContext['names']) => ({
  creator: [names.creator, 'the human', 'human', 'humans'],
  cohost: [names.cohost, 'the ai', 'ai', 'cohost', 'the cohost', 'robot', 'the robot', 'bot'],
});
const escape = (text: string) => text.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Each time the verb is used about a player: who it is about, and the words after it (its object, to the
 * end of the clause). The subject is a name or role up to a few words before the verb, in the same clause;
 * a possessive right before it ("Joel's win") is whose it is, whoever else the sentence names first
 * ("AI says Joel's win should not count" is about Joel's win, not the AI's).
 */
function claimsIn(text: string, verb: RegExp, names: ClaimContext['names']): { who: 'creator' | 'cohost'; object: string }[] {
  const out: { who: 'creator' | 'cohost'; object: string }[] = [];
  const alias = ALIASES(names);
  for (const match of text.matchAll(new RegExp(verb.source, 'gi'))) {
    const at = match.index ?? 0;
    const before = text.slice(0, at);
    const clause = before.slice(Math.max(before.lastIndexOf('.'), before.lastIndexOf('?'), before.lastIndexOf('!'), before.lastIndexOf(',')) + 1);
    const object = text.slice(at + match[0].length).split(/[.?!,]/)[0] ?? '';
    const owner = (['creator', 'cohost'] as const).find((who) => alias[who].some((name) => new RegExp(`\\b${escape(name)}(?:'s|')\\s+$`, 'i').test(clause)));
    if (owner) {
      out.push({ who: owner, object });
      continue;
    }
    // "Joel says Gremlin won": the one who reports it is not the one who won. After the last reporting
    // verb, a name there is the subject; with none there ("Joel says he won") the reporter is.
    const named = (part: string, who: 'creator' | 'cohost') => alias[who].some((name) => new RegExp(`\\b${escape(name)}\\b[^.?!,]{0,24}?$`, 'i').test(part));
    const reported = [...clause.matchAll(REPORTING)].at(-1);
    const after = reported ? clause.slice((reported.index ?? 0) + reported[0].length) : '';
    const subject = reported && (['creator', 'cohost'] as const).some((who) => named(after, who)) ? after : clause;
    for (const who of ['creator', 'cohost'] as const) if (named(subject, who)) out.push({ who, object });
  }
  return out;
}

/** Which player a phrase is about, by name or by role. */
function subjectsIn(text: string, verb: RegExp, names: ClaimContext['names']): ('creator' | 'cohost')[] {
  return [...new Set(claimsIn(text, verb, names).map((claim) => claim.who))];
}

/** A word that opens a question: "Can Gremlin beat Joel?", "Who wins?". */
const ASKS = /^(?:(?:and|but|so|or|then|now|well)\s+)?(?:can|could|will|would|did|does|do|is|are|was|were|has|have|had|should|shall|might|may|who|whom|whose|what|which|when|where|why|how)\b/i;
/** A reply that answers the question before it with yes: "Did Gremlin win? Yes he did". */
const AFFIRMS = /^["'“‘]?(?:yes|yep|yeah|yup|absolutely|of course|obviously|(?:he|she|it|they) (?:did|does|is|was|has|will))\b/i;

/**
 * What the text asserts rather than asks. A question ("Can Gremlin beat Joel?") says nobody won, but
 * only the asking part is dropped: "Gremlin wins, can Joel come back?" still says Gremlin won. An aside
 * in brackets ("(somehow?)") asks nothing of the rest; "Gremlin wins?!" with no question word is
 * disbelief at a win, not a question; and a question answered yes ("Did Gremlin win? Yes he did")
 * asserts what it asked.
 */
const statements = (text: string) => {
  const sentences = text.replace(/\([^()]*\?[^()]*\)/g, ' ').split(/(?<=[.?!…])\s+/);
  const kept: string[] = [];
  sentences.forEach((raw, at) => {
    const sentence = raw.trim();
    const end = /[\s"'”’)\]…!.?]*$/.exec(sentence)?.[0] ?? '';
    if (!end.includes('?')) return void kept.push(sentence);
    if (AFFIRMS.test(sentences[at + 1]?.trim() ?? '')) return void kept.push(sentence.replace(/\?/g, '.'));
    const clauses = sentence.split(/\s*(?:[,;:—–]|\s-\s)\s*/);
    const asks = clauses.findIndex((clause) => ASKS.test(clause.replace(/^["'“‘(\[]+/, '')));
    if (asks > 0) return void kept.push(`${clauses.slice(0, asks).join(', ')}.`);
    if (asks < 0 && /\?!|!\?/.test(end)) return void kept.push(sentence.replace(/[?!]+/g, '!'));
  });
  return kept.join(' ');
};

/** Words of a thing's name worth matching on: "A guy who knows karate" is "guy", "knows", "karate". */
const STOP = new Set(['the', 'and', 'for', 'who', 'with', 'that', 'this', 'from', 'your', 'their', 'some', 'one', 'its', 'his', 'her', 'into', 'over', 'what', 'then']);
const namesWords = (text: string) => new Set((text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((word) => word.length >= 3 && !STOP.has(word)));
/** Words that name the contest, not a thing in it: "wins the whole game" is the board's to say, whatever a lot is called. */
const CONTEST = new Set(['game', 'games', 'round', 'rounds', 'match', 'whole', 'entire', 'everything', 'auction', 'battle', 'challenge', 'contest', 'showdown', 'final', 'finale', 'argument', 'debate', 'fight', 'war']);

/**
 * The claims a piece of packaging makes that the evidence does not support, in plain words. Empty when
 * it says nothing it cannot back. A question asks rather than asserts, but a question about a reversal
 * still tells the viewer one happened, so it is held to the same evidence.
 */
export function unsupportedClaims(text: string, ctx: ClaimContext): string[] {
  const out: string[] = [];
  if (!text.trim()) return out;
  const said = text.replace(/[’‘]/g, "'");
  // A session recorded before mutes were kept has none, and is held to exactly what it was before.
  const muted = ctx.muted ?? mutedStretches(mutesFromEvents(ctx.events), Number.POSITIVE_INFINITY);
  /** Shown, and not a line of the cohost's from a stretch it was muted in: nobody heard that. */
  const credited = (entry: ObservedEntry, slack?: number) => shown(entry.atSec, ctx, slack) && !(heardFromCohost(entry) && mutedAt(entry.atSec, muted.cohost, connectionsOf(entry.refs)));

  if (REVERSAL.test(said)) {
    const reversals = ctx.ledger.filter((entry) => entry.kind === 'reversal');
    const supported = reversals.some((entry) => {
      if (!credited(entry)) return false;
      // Both halves of it must be in the cut: the claim and what went against it.
      const claim = entry.resolves ? ctx.ledger.find((other) => other.id === entry.resolves) : undefined;
      return !claim || credited(claim, 5);
    });
    if (!supported) {
      const planned = ctx.production?.planned.some((o) => o.when.kind === 'claim-contradicted');
      out.push(
        reversals.length
          ? 'it says someone went back on what they said, and the reversal the ledger records is not in this cut'
          : `it says someone went back on what they said, and the ledger records no reversal${planned ? ' (one was planned in the brief and never happened)' : ''}`,
      );
    }
  }

  const events = ctx.events as ScoredEvent[];
  // Who won and who lost are read from what the text asserts. A question ("Can Gremlin beat Joel?")
  // says nobody did. (A reversal and a price are held to evidence even when asked.)
  const asserted = statements(said);
  // "AI wins a karate guy for $1": in an auction, winning a thing is buying it, and the ledger's
  // purchase of that thing, by that player, inside the cut is what backs it.
  // Only an auction's choice is a purchase (a ranking's is a place on the list), and only a word that
  // names the thing, not the contest, matches: "wins the game" is not backed by a lot called "A board game".
  const auction = events.some((event) => event.type === 'game' && event.format === 'blind-auction');
  const bought = (who: 'creator' | 'cohost', object: string) => {
    if (!auction) return false;
    const words = new Set([...namesWords(object)].filter((word) => !CONTEST.has(word)));
    return ctx.ledger.some((entry) => entry.kind === 'choice' && entry.by === who && !!entry.item && [...namesWords(entry.item)].some((word) => word.length >= 4 && words.has(word)) && resultShown(entry.atSec, ctx));
  };
  const wins = claimsIn(asserted, WIN, ctx.names).filter((claim) => !bought(claim.who, claim.object));
  const winners = [...new Set(wins.map((claim) => claim.who))];
  const losers = subjectsIn(asserted, LOSE, ctx.names);
  if (winners.length || losers.length) {
    // The game's final result counts only when the cut shows the point that settled it: a Short of a
    // round the other player won does not show the winner of the game winning.
    const ended = finalWinner(events);
    const final = ended && resultShown(ended.atSec, ctx) ? ended.who : null;
    const rounds = roundsWon(events, ctx);
    for (const who of winners) if (final !== who && !rounds.has(who)) out.push(`it says ${ctx.names[who]} won, and this cut shows neither the final score nor a round that says so`);
    for (const who of losers) {
      const other = who === 'creator' ? 'cohost' : 'creator';
      if (final !== other && !rounds.has(other)) out.push(`it says ${ctx.names[who]} lost, and this cut shows neither the final score nor a round that says so`);
    }
  }

  // A price is held to the ledger even when asked: "Did Gremlin pay $16 for a hot tub?" still names one.
  for (const match of said.matchAll(PAID)) {
    const amount = Number(match[1]);
    const paid = ctx.ledger.some((entry) => entry.kind === 'choice' && entry.amount === amount && shown(entry.atSec, ctx));
    if (!paid) out.push(`it says $${amount} was paid or bid, and no choice of $${amount} is in this cut`);
  }

  // The producer set nothing up while direction was muted: everything it had waiting was dropped, and
  // it was asked for nothing more. A cut that reaches into such a stretch may credit the producer only
  // with a cue it showed, or a note it gave, in this cut while direction was on. (A cut that never
  // touches a muted stretch is not asked for this, as before mutes were kept.)
  if (PRODUCER_SETUP.test(said) && muted.direction.some((span) => ctx.within.some((cut) => overlaps(cut, span)))) {
    const acted = events.some((event) => event.type === 'proposal' && DIRECTED.has(event.outcome as string) && shown(event.t, ctx, 1) && !mutedAt(event.t, muted.direction, new Set(typeof event.lane === 'string' ? [event.lane] : [])));
    if (!acted) out.push('it says the producer set something up, and direction was muted in this cut and set nothing up in it');
  }

  // The cohost said nothing while it was muted. Packaging that has it saying something is held to a cut
  // with some stretch where it could be heard. (With more than one connection, only a mute that applies
  // to all of them silences the cohost a viewer hears.)
  if (subjectsIn(said, SAYS, ctx.names).includes('cohost') && muted.cohost.length) {
    const lanes = new Set(ctx.events.map((event) => event.lane).filter((lane): lane is string => typeof lane === 'string'));
    const silenced = muted.cohost.filter((span) => !span.lane || lanes.size <= 1);
    const audible = subtract(subtract(ctx.within, ctx.out ?? []), silenced);
    if (ctx.within.length && !audible.length) out.push(`it has ${ctx.names.cohost} saying something, and ${ctx.names.cohost} was muted for all of this cut`);
  }

  const mode = ctx.production;
  if (UNSCRIPTED.test(said) && mode && mode.performance !== 'improvised') out.push(`it calls the game unscripted, and it was played as ${mode.performance}`);
  if (UNPLANNED.test(said) && mode && (mode.preset !== 'blind-challenge' || mode.cues)) out.push(`it calls the game unplanned, and it was made under a ${mode.preset.replace(/-/g, ' ')} brief`);
  if (BLIND.test(said) && mode && (mode.knowledge.creator !== 'blind' || mode.knowledge.cohost !== 'blind')) out.push(`it says the players went in blind, and they were briefed (${mode.knowledge.creator} / ${mode.knowledge.cohost})`);

  return [...new Set(out)];
}

/** What the brief planned, and whether the ledger shows each one happening. A plan that never happened is still only a plan. */
export function plannedOutcomes(editorial: Pick<Editorial, 'production' | 'ledger'>): { id: string; occurred: boolean; why: string }[] {
  return (editorial.production?.planned ?? []).map((one) => {
    const when = one.when;
    let occurred: boolean | null = null;
    if (when.kind === 'claim-contradicted') occurred = editorial.ledger.some((e) => e.kind === 'reversal');
    else if (when.kind === 'spend-over') occurred = editorial.ledger.some((e) => e.kind === 'choice' && (e.amount ?? 0) >= when.amount && (when.player === 'either' || e.by === when.player));
    return { id: one.id, occurred: !!occurred, why: one.why };
  });
}

/** The ledger entries a cut shows, for the edit's own record: what was observed, and apart from it, any interpretation. */
export const ledgerIn = (ledger: ObservedEntry[], within: Span[]) => ledger.filter((entry) => inside(entry.atSec, within, 0.5));

/** The ledger as lines a model can be shown: observed facts, each interpretation marked as one. */
export function ledgerLines(ledger: ObservedEntry[], at: (sec: number) => string = (sec) => `${sec.toFixed(1)}s`): string[] {
  return ledger.map((entry) => `${at(entry.atSec)} ${entry.kind.toUpperCase()}: ${entry.observed}${entry.interpretation ? ` (interpretation, not a fact: ${entry.interpretation})` : ''}`);
}

/** What one built cut rests on, and what was wrong with it. Kept in the edit decision as `evidence`. */
export interface EditEvidence {
  /** How it was paced. */
  style: 'game' | 'tight' | 'moment';
  /** Left-out stretches and bad takes the chosen beats reached into, taken out of the cuts. */
  leftOut: Span[];
  /** How many of its cuts fall inside something the creator marked. */
  marked: number;
  /** Caption words with no source audio under them. They are not shown. */
  unheard: { speaker: string; text: string; atSec: number }[];
  /** Technical faults, in plain words (see technicalFaults). */
  technical: string[];
  /** Whether those faults reject the cut (rather than note a repair). */
  rejects: boolean;
  /** The ledger entries inside the cut: what was observed, each interpretation kept apart as one. */
  observed: ObservedEntry[];
  /** The production it was made under; null for an ordinary session. */
  production: Pick<ProductionMode, 'preset' | 'performance' | 'knowledge'> | null;
  /** Sounds, ticks and pictures that fell outside the cut and were left off. */
  cuesOutsideCut: number;
  /** Where the markers and the ledger came from. */
  source: Editorial['source'];
  /**
   * The muted stretches the cut reaches into (see mutedIn): when direction was off and when the cohost
   * was silenced. Kept in, not cut out; noted so the record says why nothing was cued or said there.
   * Absent from an edit made before mutes were read.
   */
  muted?: Muted;
}

/** One piece of packaging checked against the evidence: what it said, what it could not back, and what replaced it. */
export interface PackagingCheck {
  field: 'title' | 'stake' | 'description' | 'thumbnail';
  said: string;
  unsupported: string[];
  now: string;
}

/**
 * A Short's title and stake line, checked. One that asserts what the evidence does not show is replaced
 * by the plain fallback (a stake line by nothing): the cut is still made, under a name it can back.
 */
export function checkPackaging(fields: { title: string; stake?: string }, fallback: string, ctx: ClaimContext): { title: string; stake: string | undefined; checks: PackagingCheck[] } {
  const checks: PackagingCheck[] = [];
  let title = fields.title;
  let stake = fields.stake;
  const titleFaults = unsupportedClaims(title, ctx);
  if (titleFaults.length) {
    checks.push({ field: 'title', said: title, unsupported: titleFaults, now: fallback });
    title = fallback;
  }
  const stakeFaults = stake ? unsupportedClaims(stake, ctx) : [];
  if (stake && stakeFaults.length) {
    checks.push({ field: 'stake', said: stake, unsupported: stakeFaults, now: '' });
    stake = undefined;
  }
  return { title, stake, checks };
}
