import { numberInWords } from '../game/spoken.js';

/**
 * The stages of a live session's latency, measured from its live log (projects/_live-logs/*.jsonl).
 * Used by scripts/latency-report.ts. Only reads.
 *
 * A log's lines carry `t`, seconds since the log was opened, to a tenth of a second; the file is named
 * after that moment (2026-11-27T22-05-56-011Z.jsonl), so `t` can be set beside the epoch times some
 * entries carry (`played`, `talk-over`, `reader-played`), which are to the millisecond. Each stage says
 * how it was measured and how fine its numbers are; a stage the logs do not hold is reported as such,
 * never guessed.
 */

export interface LogEntry {
  t: number;
  type: string;
  from?: string;
  [key: string]: unknown;
}

export type StageId = 'speech-to-reading' | 'speech-to-intent' | 'intent-to-game' | 'cue-to-audible' | 'line-to-audible' | 'interrupt-to-silence' | 'reader-delay';

export interface Sample {
  stage: StageId;
  /** The recording mode: the voice route the session ran on (the log's `model` entry), e.g. chain-sonnet or gemini. */
  route: string;
  ms: number;
  log: string;
  /** Where in the log (seconds), to find it again. */
  t: number;
}

export const STAGES: { id: StageId; name: string; how: string; resolution: string; old: string }[] = [
  {
    id: 'speech-to-reading',
    name: 'speech end to final reading',
    how: "the ears' own account on each final reading (ears-heard timing): `quiet` + `behind` is how long after their last sound the reading was said (scripts/whisper-live.py)",
    resolution: '100 ms (quiet is counted in tenths of a second)',
    old: 'needs ears timing, logged since 2026-11-25',
  },
  {
    id: 'speech-to-intent',
    name: 'speech end to recognised intent',
    how: 'from the speech end of a final reading that names an amount (as above) to the first board in the log where the creator holds a new high bid of that amount, within 8 s after the reading and not before the reading before it. A bid taken at their first pause comes before the final reading and can come before the speech end of the whole sentence: those count, below zero',
    resolution: '100 ms (the log time of the board)',
    old: 'bids only: a pass, a rank or a guess changes the board in ways the log does not tie to one line of theirs',
  },
  {
    id: 'intent-to-game',
    name: 'intent to game change',
    how: 'from the referee giving its ruling on a line of theirs (referee entry) to the next board where the creator holds that bid. A move the game reads from their words itself is taken in the same instant it is recognised, and has no separate intent time to measure',
    resolution: '100 ms',
    old: 'only the referee path has an intent time of its own',
  },
  {
    id: 'cue-to-audible',
    name: 'cue to audible response',
    how: "from a producer cue asking the cohost to speak (sent, kind asked, PRODUCER: ...) to the studio's word that the reply began to play (played atEpochMs, output latency included). A reply answers the last thing asked of it before it began, within 15 s; a cue overtaken by another ask before any reply is not counted. A cue the session held for their voice counts its hold",
    resolution: '100 ms at the cue end, 1 ms at the audible end',
    old: "needs the studio's played messages, which some logs have none of (see the samples by log)",
  },
  {
    id: 'line-to-audible',
    name: 'their line to audible reply (on a chain)',
    how: 'as above, from their sentence being handed to the voice to answer (sent, kind asked, not a producer cue) to the reply it gave being heard',
    resolution: '100 ms at the line end, 1 ms at the audible end',
    old: "needs the studio's played messages, which some logs have none of (see the samples by log); a voice that hears the room for itself (gemini) is not handed their lines",
  },
  {
    id: 'interrupt-to-silence',
    name: 'interruption to silence',
    how: "the studio's own talk-over decision (talk-over hold or cut, since 2026-12-04) carries `spokeMs`, how long they had been talking over the reply when it was held or cut, which is when it went quiet. Older logs only have the studio's you-start and its interrupted or held message, both at the log's tenth of a second: from the you-start inside the reply to the message",
    resolution: '1 ms with talk-over entries; 100 ms from you-start to interrupted/held',
    old: 'older logs give an upper bound from you-start, which was itself the old loudness rule',
  },
  {
    id: 'reader-delay',
    name: 'reader delay',
    how: "from a reader line being sent to the studio's word that it began to play (reader-played, since 2026-12-04, logged with delayMs)",
    resolution: '1 ms',
    old: 'not in any log before 2026-12-04: the recording placed reader lines 80 ms after sending, a guess',
  },
];

/** When the log was opened, from its file name (2026-11-27T22-05-56-011Z.jsonl); NaN when the name is not one. */
export function logStart(file: string): number {
  const m = /(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)(?:-(\d{3}))?Z/.exec(file);
  return m ? Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5] ?? '000'}Z`) : NaN;
}

export function readLog(text: string): LogEntry[] {
  const out: LogEntry[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line) as LogEntry;
      if (entry && typeof entry.t === 'number' && typeof entry.type === 'string') out.push(entry);
    } catch {
      // A line cut off when the engine stopped is not one.
    }
  }
  return out;
}

type Bid = { by: string; amount: number } | null | undefined;
const sameBid = (a: Bid, b: Bid) => (a?.by ?? null) === (b?.by ?? null) && (a?.amount ?? null) === (b?.amount ?? null);
/** Whether a line of theirs names this amount, as "7", "$7" or "seven". */
const names = (text: string, amount: number) => {
  const words: string[] = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  return words.includes(String(amount)) || text.toLowerCase().includes(numberInWords(amount).toLowerCase());
};
const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);

/** Every sample one log holds. `name` is its file name, for the epoch it began at and to say where a sample came from. */
export function measureLog(name: string, entries: LogEntry[]): Sample[] {
  const start = logStart(name);
  const samples: Sample[] = [];
  let route = 'unknown';
  const routeAt: { t: number; route: string }[] = [];
  for (const entry of entries) if (entry.type === 'model' && typeof entry.model === 'string') routeAt.push({ t: entry.t, route: entry.model });
  // A sample's route is the one the session had on at the time (a log can start one model and go to another).
  const routeOf = (t: number) => {
    route = routeAt[0]?.route ?? 'unknown';
    for (const one of routeAt) if (one.t <= t) route = one.route;
    return route;
  };
  const add = (stage: StageId, ms: number, t: number) => samples.push({ stage, route: routeOf(t), ms: Math.round(ms), log: name, t });

  // The boards in order, and where the creator took a new high bid.
  const creatorBids: { t: number; amount: number; i: number }[] = [];
  let lastBid: Bid;
  entries.forEach((entry, i) => {
    if (entry.type !== 'game') return;
    const bid = entry.highBid as Bid;
    if (bid?.by === 'creator' && typeof bid.amount === 'number' && !sameBid(bid, lastBid)) creatorBids.push({ t: entry.t, amount: bid.amount, i });
    lastBid = bid;
  });

  // Speech end to the final reading, and to the bid it was.
  const finals = entries.map((entry, i) => ({ entry, i })).filter(({ entry }) => entry.type === 'ears-heard' && typeof entry.text === 'string' && entry.text.trim() && entry.timing);
  const takenBids = new Set<number>();
  finals.forEach(({ entry }, k) => {
    const timing = entry.timing as { quiet?: number; behind?: number };
    const quiet = num(timing.quiet);
    const behind = num(timing.behind);
    if (quiet === undefined || behind === undefined) return;
    add('speech-to-reading', quiet + behind, entry.t);
    const speechEnd = entry.t * 1000 - quiet - behind;
    const before = k > 0 ? finals[k - 1]!.entry.t : -Infinity;
    const bid = creatorBids.find((one) => !takenBids.has(one.i) && one.t > before && one.t <= entry.t + 8 && names(entry.text as string, one.amount));
    if (bid) {
      takenBids.add(bid.i);
      add('speech-to-intent', bid.t * 1000 - speechEnd, entry.t);
    }
  });

  // The referee's ruling to the board that shows it.
  entries.forEach((entry, i) => {
    if (entry.type !== 'referee' || typeof entry.amount !== 'number') return;
    const bid = creatorBids.find((one) => one.i > i && one.amount === entry.amount && one.t <= entry.t + 10);
    if (bid) add('intent-to-game', (bid.t - entry.t) * 1000, entry.t);
  });

  // A cue to the reply it brought being heard.
  if (Number.isFinite(start)) {
    const playedAt = new Map<number, number>();
    for (const entry of entries) {
      if (entry.type === 'played' && entry.from === 'creator' && typeof entry.reply === 'number' && num(entry.atEpochMs) !== undefined && !entry.again && !playedAt.has(entry.reply)) playedAt.set(entry.reply, entry.atEpochMs as number);
    }
    let asked: LogEntry | null = null; // the last thing asked of the voice, not yet answered
    for (const entry of entries) {
      if (entry.type === 'sent' && entry.kind === 'asked' && typeof entry.text === 'string') asked = entry;
      else if (entry.type === 'cohost-start' && typeof entry.reply === 'number') {
        const heard = playedAt.get(entry.reply);
        if (asked && entry.t - asked.t <= 15 && heard !== undefined) add(/^PRODUCER:/.test(asked.text as string) ? 'cue-to-audible' : 'line-to-audible', heard - (start + asked.t * 1000), asked.t);
        asked = null;
      }
    }
  }

  // Talking over a reply to its going quiet.
  const decisions = entries.filter((entry) => entry.type === 'talk-over' && (entry.decision === 'hold' || entry.decision === 'cut') && num(entry.spokeMs) !== undefined);
  if (decisions.length) {
    for (const entry of decisions) add('interrupt-to-silence', entry.spokeMs as number, entry.t);
  } else {
    let sounding: number | null = null; // the reply now sounding
    let overAt: number | null = null; // when they started talking inside it
    const stopped = new Set<number>();
    for (const entry of entries) {
      if (entry.type === 'cohost-start' && typeof entry.reply === 'number') {
        sounding = entry.reply;
        overAt = null;
      } else if (entry.type === 'cohost-done') sounding = null;
      else if (entry.type === 'you-start' && sounding !== null && overAt === null) overAt = entry.t;
      else if (entry.type === 'you-stop' && entry.from !== 'creator') overAt = null;
      else if (entry.from === 'creator' && (entry.type === 'interrupted' || entry.type === 'held') && typeof entry.reply === 'number' && entry.reply === sounding && overAt !== null && !stopped.has(entry.reply)) {
        stopped.add(entry.reply);
        add('interrupt-to-silence', (entry.t - overAt) * 1000, entry.t);
      }
    }
  }

  for (const entry of entries) {
    if (entry.type === 'reader-played' && num(entry.delayMs) !== undefined) add('reader-delay', entry.delayMs as number, entry.t);
  }
  return samples;
}

/** The value at a share of the way up a sorted list (nearest rank). */
export function percentile(sorted: number[], share: number): number {
  if (!sorted.length) return NaN;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(share * sorted.length) - 1))]!;
}

export interface StageSummary {
  stage: StageId;
  route: string;
  count: number;
  p50: number;
  p95: number;
}

export function summarise(samples: Sample[]): StageSummary[] {
  const groups = new Map<string, number[]>();
  for (const one of samples) {
    const key = `${one.stage}\u0000${one.route}`;
    const list = groups.get(key) ?? [];
    list.push(one.ms);
    groups.set(key, list);
  }
  const order = STAGES.map((stage) => stage.id);
  return [...groups.entries()]
    .map(([key, list]) => {
      const [stage, route] = key.split('\u0000') as [StageId, string];
      const sorted = [...list].sort((a, b) => a - b);
      return { stage, route, count: sorted.length, p50: percentile(sorted, 0.5), p95: percentile(sorted, 0.95) };
    })
    .sort((a, b) => order.indexOf(a.stage) - order.indexOf(b.stage) || a.route.localeCompare(b.route));
}
