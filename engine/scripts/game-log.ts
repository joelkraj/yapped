/**
 * A live session's log, read back as what was said and what the board did: for the scripts that
 * compare a game with the Shorts it is measured against (ref-scorecard.ts, as-transcript.ts).
 *
 * The creator's lines come from the producer's ears in a real session and from typed text in a
 * scripted one. A cohost line is timed from when its voice started, not from when it was written down.
 *
 * Two clocks are kept for a line. `t` is where the log puts it in the order of things (a creator line
 * when the ears had finished writing it down, which is half a second or more after he stopped). `from`
 * and `to` are its first and last sound, for the measures that are about who was heard first and how
 * long he waited: the studio's own clock for the cohost's voice, the ears' timing for his.
 */
import fs from 'node:fs';
import path from 'node:path';

export type Who = 'creator' | 'cohost' | 'reader';
export interface Line {
  t: number;
  who: Who;
  text: string;
  /** Its first sound, in seconds into the session. The same as `t` where the log cannot say. */
  from: number;
  /** Its last sound: a creator line by the ears' timing, a reader line by its length. Missing where the log cannot say. */
  to?: number;
  /** A cohost line: which reply of the session it was. */
  reply?: number;
}
/** Something sent to the cohost's voice as text: a cue that asks for a line, the result of a move, a note. */
export interface Cue {
  t: number;
  kind: string;
  text: string;
}
export interface Board {
  t: number;
  format: string;
  phase: string;
  itemNumber?: number;
  item?: string;
  highBid?: { by: 'creator' | 'cohost'; amount: number } | null;
  /** (The item is its name in the log; an older shape held it as an object.) */
  lastResult?: { item?: string | { name?: string }; winner: 'creator' | 'cohost' | null; price: number } | null;
  [key: string]: unknown;
}
export interface GameLog {
  file: string;
  model: string;
  format: string;
  seconds: number;
  real: boolean;
  lines: Line[];
  boards: Board[];
  /** What the session wrote down about itself, with the judgement a trace was given where it has one ('caught', 'life', 'boast', a funny line's). */
  traces: { t: number; what: string; verdict?: string }[];
  /** Everything the log's 'sent' events hold, in order. */
  cues: Cue[];
  /** What the producer put on screen as text: a correction, a ruling, or a reader line shown because its recording was not ready (and so not heard). */
  shown: { t: number; text: string }[];
  /** The persona and deck the session played, from its 'session' event (logs from 2026-11-25 on). */
  session?: { persona?: string; deck?: string; title?: string };
  /** Each time the cohost started a thread of its own with no game to fill the quiet: what kind, and after how long a quiet. */
  initiatives: { t: number; kind: string; quietMs: number }[];
  /**
   * The memory entries, by their type: what was handed to the cohost to use in passing ('memory',
   * 'memory-opening', 'memory-summary'), his own words of this session handed back to throw at him
   * ('memory-callback', 'memory-earlier'), and what was kept about him ('memory-life', 'memory-answer').
   */
  memories: { t: number; type: string; text: string }[];
  /**
   * Whether the creator's lines carry the ears' timing, so `from` and `to` on them are real. (The log's
   * 'you-start' is no substitute: on a chain voice it is the microphone, but on Gemini Live it is his
   * words arriving from the service, a second or two after he began.)
   */
  timed: boolean;
  /** The creator's name and the cohost's, where the log says them (its 'names' event, from 2026-11-25). */
  creatorName?: string;
  cohostName?: string;
  usage?: { sessionSec: number; spokeSec: number; cost: { usd: number }; unknownCalls?: number };
}

/**
 * The moment a log began, from its file name (the engine names a log after it: 2026-11-25T03-20-26-349Z).
 * The studio stamps the first sound of each reply by the wall clock, and this turns that into seconds
 * into the session. Null for a log that has been renamed.
 */
const beganAt = (file: string): number | null => {
  const m = /(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z/.exec(path.basename(file));
  return m ? Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`) : null;
};

/**
 * His first and last sound for one written-down line, from where the ears say the time went (see
 * `timing` in scripts/whisper-live.py). The line reaches the log `behind` ms of sound after the reading
 * began, and the reading began once his voice had been quiet for `quiet` ms (half a second, for a final
 * one); the sound it read is `audio` ms long and starts a tenth of a second before his voice.
 * (The same sums the timing study of 2026-11-25 made, so its medians can be set beside these.)
 */
const heardSpan = (t: number, timing: { ms?: number; audio?: number; quiet?: number; behind?: number } | undefined): { from: number; to: number } | null => {
  if (!timing) return null;
  const behind = (timing.behind ?? timing.ms ?? 400) / 1000;
  const to = t - behind - (timing.quiet ?? 500) / 1000;
  return { from: Math.min(to, t - behind - (timing.audio ?? 1500) / 1000 + 0.1), to };
};

export function readGame(file: string): GameLog {
  const events: Record<string, any>[] = fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return []; // a line cut off by a crash
      }
    });
  const lines: Line[] = [];
  let startedAt: number | null = null;
  let reply: number | undefined;
  const heard = events.some((event) => event.type === 'ears-heard');
  // The first sound of each reply by the studio's clock: when it began to play, not when it was sent.
  const began = beganAt(file);
  const played = new Map<number, number>();
  for (const event of events) {
    if (event.type !== 'played' || event.again === true || !Number.isInteger(event.reply) || played.has(event.reply)) continue;
    played.set(event.reply, began !== null && Number.isFinite(event.atEpochMs) ? (event.atEpochMs - began) / 1000 : event.t);
  }
  // A sentence the ears wrote down and the producer then took for the room or for the cohost's own
  // voice in the microphone was not his: the trace that says so follows it at once.
  const notHis = new Set<number>();
  events.forEach((event, i) => {
    if (event.type !== 'ears-heard') return;
    const start = String(event.text ?? '').trim().slice(0, 20);
    if (events.slice(i + 1, i + 6).some((next) => next.type === 'trace' && next.t - event.t <= 0.25 && String(next.what ?? '').startsWith(`ears: took "${start}`))) notHis.add(i);
  });
  let timed = false;
  events.forEach((event, i) => {
    if (event.type === 'cohost-start') {
      startedAt = event.t;
      reply = Number.isInteger(event.reply) ? event.reply : undefined;
    } else if (event.type === 'cohost-said' && String(event.text ?? '').trim()) {
      const t = startedAt ?? event.t;
      lines.push({ t, who: 'cohost', text: String(event.text).trim(), from: (reply !== undefined ? played.get(reply) : undefined) ?? t, ...(reply !== undefined ? { reply } : {}) });
      startedAt = null;
      reply = undefined;
    } else if (event.type === 'ears-heard' && String(event.text ?? '').trim() && !notHis.has(i)) {
      const span = heardSpan(event.t, event.timing);
      if (span) timed = true;
      lines.push({ t: event.t, who: 'creator', text: String(event.text).trim(), from: span?.from ?? event.t, ...(span ? { to: span.to } : {}) });
    } else if (!heard && event.type === 'text' && event.from === 'creator' && String(event.text ?? '').trim()) lines.push({ t: event.t, who: 'creator', text: String(event.text).trim(), from: event.t });
    else if (event.type === 'reader' && String(event.text ?? '').trim()) lines.push({ t: event.t, who: 'reader', text: String(event.text).trim(), from: event.t, ...(Number.isFinite(event.ms) ? { to: event.t + event.ms / 1000 } : {}) });
  });
  lines.sort((a, b) => a.t - b.t);
  const boards = events.filter((event) => event.type === 'game') as Board[];
  const names = events.find((event) => event.type === 'names');
  const session = events.find((event) => event.type === 'session');
  const text = (value: unknown) => (typeof value === 'string' ? value : '');
  return {
    file,
    model: events.find((event) => event.type === 'model')?.model ?? '?',
    format: boards[0]?.format ?? '?',
    seconds: events.at(-1)?.t ?? 0,
    real: events.filter((event) => event.type === 'ears-heard').length > 5,
    lines,
    boards,
    traces: events.filter((event) => event.type === 'trace').map((event) => ({ t: event.t, what: String(event.what ?? ''), ...(typeof event.verdict === 'string' ? { verdict: event.verdict } : {}) })),
    cues: events.filter((event) => event.type === 'sent' && typeof event.text === 'string').map((event) => ({ t: event.t, kind: String(event.kind ?? ''), text: event.text as string })),
    shown: events.filter((event) => event.type === 'producer' && text(event.text).trim()).map((event) => ({ t: event.t, text: text(event.text).trim() })),
    ...(session ? { session: { persona: text(session.persona) || undefined, deck: text(session.deck) || undefined, title: text(session.title) || undefined } } : {}),
    initiatives: events.filter((event) => event.type === 'initiative').map((event) => ({ t: event.t, kind: String(event.kind ?? ''), quietMs: Number(event.quietMs) || 0 })),
    // (An opening hands over several at once, as texts.)
    memories: events
      .filter((event) => typeof event.type === 'string' && event.type.startsWith('memory'))
      .flatMap((event) => (Array.isArray(event.texts) ? event.texts.map(text) : [text(event.text) || text(event.line)]).filter(Boolean).map((one) => ({ t: event.t, type: event.type as string, text: one }))),
    timed,
    ...(typeof names?.creator === 'string' && names.creator.trim() ? { creatorName: names.creator.trim() } : {}),
    ...(typeof names?.cohost === 'string' && names.cohost.trim() ? { cohostName: names.cohost.trim() } : {}),
    usage: events.filter((event) => event.type === 'usage').pop() as GameLog['usage'],
  };
}

export const wordsIn = (text: string) => text.split(/\s+/).filter(Boolean).length;
export const median = (list: number[]) => [...list].sort((a, b) => a - b)[list.length >> 1] ?? 0;
export const share = (part: number, whole: number) => (whole ? Math.round((part / whole) * 100) : 0);
