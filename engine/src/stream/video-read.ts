import { checkModels, geminiCost, noteGeminiCall, type GeminiUsage } from '../budget/budget.js';
import { geminiKey } from '../live/gemini-live.js';
import { heldWords } from './model.js';
import type { PlanItem, StreamPlan } from './plan.js';

/**
 * A metered read of one public YouTube video, so Gremlin's brief and the pause beats rest on what is in
 * it instead of on its title.
 *
 * One generateContent request to the Gemini API with the public watch address as a file part and a short
 * instruction: what happens, what is said that people would argue about, up to six moments worth pausing
 * on with their second, and whether it is mainly a music video. The key is geminiKey's (GEMINI_API_KEY or
 * GOOGLE_API_KEY), sent in a header, never in the address. The models budget is checked first
 * (checkModels) and the call is noted after it answered (noteGeminiCall: at its price when .env gives one,
 * else as a call of unknown cost, never $0). Two minutes at most.
 *
 * Any refusal, a private or age-limited video, a reply that cannot be read: the answer is a problem
 * sentence and the item keeps its feed summary and untimed beats. Whether the service reads every public
 * video, and what a read costs, is not known: no read had been made when this was written.
 *
 * Reads are on by default (YAPPED_VIDEO_READ, Joel's green light of 9 December 2026; "off" turns them off),
 * at most three a plan (the long react and its two backups), never made by opening a screen.
 */

export const VIDEO_READ_SWITCH = 'YAPPED_VIDEO_READ';
/** At most this many videos are read for one day's plan. */
export const READS_A_PLAN = 3;
/** The longest a read may take. */
export const READ_TIMEOUT_MS = 120_000;
const MODEL = () => process.env.YAPPED_VIDEO_READ_MODEL?.trim() || 'gemini-3.8-flash';
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const MAX_BEATS = 6;
/** A beat at a second past this is not a second of any video worth reacting to. */
const MAX_AT_SEC = 12 * 3600;

/**
 * Whether reads may run without a press that confirmed their price. 'off' turns them off and 'on' on;
 * blank is on (the green light), except under the test runner, where blank is off so no test can reach a
 * paid service by finding a key on the machine.
 */
export function videoReadOn(env: NodeJS.ProcessEnv = process.env): boolean {
  const choice = env[VIDEO_READ_SWITCH]?.trim().toLowerCase() ?? '';
  if (choice === 'off' || choice === '0' || choice === 'false') return false;
  if (choice === 'on' || choice === '1' || choice === 'true') return true;
  return !env.NODE_TEST_CONTEXT;
}

export interface VideoRead {
  /** What happens in it and what people would argue about, at most 400 characters. */
  summary: string;
  /** Up to six moments worth pausing on, with their second. */
  beats: { atSec: number; note: string }[];
  /** Mainly a music video. */
  music: boolean;
  /** What the read cost, when .env prices Gemini; null when it is a call of unknown cost. */
  usd: number | null;
}

export interface ReadProblem {
  problem: string;
  /** Whether the service answered (and so billed) before it went wrong. */
  billed: boolean;
}

export type ReadFetch = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string> }>;

export interface ReadDeps {
  /** How the service is reached (a test's stand-in). The global fetch by default. */
  fetch?: ReadFetch;
  /** The Gemini key. Left out: geminiKey(). Null: there is none. */
  key?: string | null;
  now?: number;
}

const ASK = (title: string) => `This is a public YouTube video titled "${title.replace(/"/g, "'").slice(0, 120)}". Two friends are about to react to it on a livestream, and one of them cannot see it, so it is told what is in it.

Say, only from the video itself:
- "summary": what happens in it, in one or two plain sentences.
- "argued": what is said or shown in it that people would argue about, in one sentence ("" if nothing).
- "beats": up to six moments worth pausing on to argue, each with the second it happens at ("atSec", a whole number) and a short note of what happens there (at most 120 characters).
- "music": true if it is mainly a music video or a song, else false.

Nothing about anyone's private details, and no links. Reply with JSON only, no code fence:
{"summary":"...","argued":"...","beats":[{"atSec":0,"note":"..."}],"music":false}`;

const flat = (value: unknown) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '');
const clip = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`);
const ended = (text: string) => (!text || /[.!?…"]$/.test(text) ? text : `${text}.`);

/** Why the service did not read it, from its answer's status. */
function refused(status: number, detail: string): string {
  const said = detail ? ` (${clip(flat(detail), 160)})` : '';
  if (status === 400 || status === 404) return `Gemini could not open the video${said}: it may be private, age-limited, not public or gone. The item keeps its feed summary.`;
  if (status === 401 || status === 403) return `Gemini refused to read the video (${status})${said}: the key may not allow it, or the video may be private or age-limited. The item keeps its feed summary.`;
  if (status === 429) return 'Gemini is busy or this key has used its quota (429). The item keeps its feed summary; try again later.';
  return `Gemini could not read the video (${status})${said}. The item keeps its feed summary.`;
}

interface GeminiAnswer {
  candidates?: { finishReason?: string; content?: { parts?: { text?: string; thought?: boolean }[] } }[];
  promptFeedback?: { blockReason?: string };
  usageMetadata?: GeminiUsage;
}

/** The service's reply as a read, or why it is not one. */
export function parseRead(answer: unknown): Omit<VideoRead, 'usd'> | { problem: string } {
  const body = (answer && typeof answer === 'object' ? answer : {}) as GeminiAnswer;
  if (body.promptFeedback?.blockReason) return { problem: `Gemini refused to read the video (${body.promptFeedback.blockReason}). The item keeps its feed summary.` };
  const first = body.candidates?.[0];
  if (!first) return { problem: 'Gemini gave no answer about the video. The item keeps its feed summary.' };
  if (first.finishReason && !/^(STOP|MAX_TOKENS)$/.test(first.finishReason)) return { problem: `Gemini stopped before reading the video (${first.finishReason}). The item keeps its feed summary.` };
  const text = (first.content?.parts ?? []).filter((part) => !part.thought).map((part) => part.text ?? '').join('');
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text.match(/\{[\s\S]*\}/)?.[0] ?? '') as Record<string, unknown>;
  } catch {
    return { problem: "Gemini's answer about the video could not be read. The item keeps its feed summary." };
  }
  const what = flat(raw?.summary);
  if (!what) return { problem: 'Gemini did not say what happens in the video. The item keeps its feed summary.' };
  const argued = flat(raw.argued);
  const summary = clip(argued ? `${ended(what)} People would argue about: ${ended(argued)}` : ended(what), 400);
  if (heldWords(summary)) return { problem: "Gemini's summary of the video was held back (it read like instructions, a link, abuse or personal details). The item keeps its feed summary." };
  const seen = new Set<number>();
  const beats = (Array.isArray(raw.beats) ? raw.beats : [])
    .map((one) => {
      const b = (one && typeof one === 'object' ? one : {}) as { atSec?: unknown; note?: unknown };
      const atSec = typeof b.atSec === 'number' || typeof b.atSec === 'string' ? Math.round(Number(b.atSec)) : NaN;
      const note = clip(flat(b.note), 160);
      return Number.isFinite(atSec) && atSec >= 0 && atSec <= MAX_AT_SEC && note && !heldWords(note, { interview: true }) ? { atSec, note } : null;
    })
    .filter((b): b is { atSec: number; note: string } => !!b && !seen.has(b.atSec) && !!seen.add(b.atSec))
    .sort((a, b) => a.atSec - b.atSec)
    .slice(0, MAX_BEATS);
  return { summary, beats, music: raw.music === true };
}

/**
 * Read one public YouTube video. Never throws: a problem is a sentence. No key, an id that is not a
 * YouTube id, or a spent budget makes no request at all.
 */
export async function readVideo(video: { videoId: string; title: string }, deps: ReadDeps = {}): Promise<VideoRead | ReadProblem> {
  const key = deps.key === undefined ? geminiKey() : deps.key;
  if (!key) return { problem: 'No Gemini key is set (GEMINI_API_KEY or GOOGLE_API_KEY), so the video was not read. The item keeps its feed summary.', billed: false };
  if (!VIDEO_ID.test(video.videoId)) return { problem: 'That is not a YouTube video id, so it was not read.', billed: false };
  try {
    checkModels();
  } catch (err) {
    return { problem: `Not read: ${err instanceof Error ? err.message : 'the models budget is spent.'}`, billed: false };
  }
  const go = deps.fetch ?? (fetch as unknown as ReadFetch);
  const watch = `https://www.youtube.com/watch?v=${video.videoId}`;
  let res: Awaited<ReturnType<ReadFetch>>;
  try {
    res = await go(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL()}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ file_data: { file_uri: watch } }, { text: ASK(video.title) }] }],
        generationConfig: { temperature: 0.2, maxOutputTokens: 4000, responseMimeType: 'application/json' },
      }),
      signal: AbortSignal.timeout(READ_TIMEOUT_MS),
    });
  } catch (err) {
    const late = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    return { problem: late ? 'Gemini took more than two minutes to read the video, so it was left. The item keeps its feed summary.' : `Gemini could not be reached (${err instanceof Error ? err.message.slice(0, 120) : 'no answer'}). The item keeps its feed summary.`, billed: false };
  }
  if (!res.ok) {
    // (A refused call is not billed.)
    return { problem: refused(res.status, await res.text().catch(() => '')), billed: false };
  }
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  // It answered, so it is billed: one line in the ledger, whatever the answer says.
  noteGeminiCall(json, 'video read');
  const usage = json && typeof json === 'object' ? (json as GeminiAnswer).usageMetadata : undefined;
  const read = parseRead(json);
  if ('problem' in read) return { problem: read.problem, billed: true };
  return { ...read, usd: geminiCost(usage) };
}

// ---------- Onto the plan ----------

/** A plan item with the note of a read made for it (kept on the planner's copy; the show store ignores it). */
export type ReadItem = PlanItem & { videoRead?: { at: string; ok: boolean; problem?: string } };

/** The items of a plan a read was made for (one that reached the service, whatever it said). */
export const readItems = (plan: StreamPlan): ReadItem[] => plan.segments.flatMap((s) => s.plan.items as ReadItem[]).filter((item) => !!item.videoRead);

/** Whether an item can be read: a YouTube video with an id. */
export const readable = (item: PlanItem): boolean => item.kind === 'video' && item.embed?.provider === 'youtube' && VIDEO_ID.test(item.embed.videoId);

/** The react part's items that can be read, the one to play first and then its backups. */
export function reactItems(plan: StreamPlan): ReadItem[] {
  const react = plan.segments.find((s) => s.part === 'react');
  const items = (react?.plan.items ?? []) as ReadItem[];
  return [...items.filter((item) => !item.backup), ...items.filter((item) => item.backup)].filter(readable);
}

/**
 * A read put on its item: the summary and the timed beats replace the feed's and the rules' untimed ones;
 * a video the read calls music is marked stale (the planner's no-music rule), unless it is Joel's own find
 * or pinned, which stay his call. A problem changes nothing but the note that a read was tried.
 */
export function applyRead(item: ReadItem, read: VideoRead | ReadProblem, now: number): string {
  const at = new Date(now).toISOString();
  if ('problem' in read) {
    if (read.billed) item.videoRead = { at, ok: false, problem: clip(read.problem, 200) };
    return read.problem;
  }
  item.summary = read.summary;
  if (read.beats.length) item.beats = read.beats.map((b) => ({ note: b.note, atSec: b.atSec }));
  item.videoRead = { at, ok: true };
  if (read.music) {
    if (item.pinned || item.origin.from === 'inbox') return `Read "${item.title}": it is mainly music. It is yours, so it stays in; no music videos should be played.`;
    item.stale = 'The video read says it is mainly music: no music videos are played.';
    return `Read "${item.title}": it is mainly music, so it is marked stale (no music videos are played).`;
  }
  return `Read "${item.title}": a summary and ${read.beats.length} timed ${read.beats.length === 1 ? 'beat' : 'beats'}.`;
}
