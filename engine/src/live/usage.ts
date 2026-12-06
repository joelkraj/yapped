import fsp from 'node:fs/promises';
import path from 'node:path';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';
import { projectsDir } from '../config.js';
import { env } from '../env.js';

/**
 * How much live voice a session used.
 *
 * The cohost's live voice is the largest cost of a session and of a stream, and the engine never
 * counted it. Two things are kept: what the engine can see for itself with any voice service (seconds
 * of the creator's audio sent, seconds of the cohost's audio received), and what the service reports
 * (tokens in and out), when it reports anything.
 */

export interface SessionUsage {
  at: string;
  model: string;
  /** How long the session was open. */
  sessionSec: number;
  /** Audio sent to the voice service: the creator's microphone, silence included. */
  heardSec: number;
  /** Audio the cohost spoke. */
  spokeSec: number;
  /**
   * What the service counted, added up over the session's turns. Text read is the instructions and the
   * conversation so far, read again on every turn; `reports` is the number of turns it reported on.
   * Missing when it reported nothing.
   */
  tokens?: { textIn: number; audioIn: number; audioOut: number; textOut: number; reports: number };
  /** What that probably cost, in dollars, and how it was worked out. */
  cost: { usd: number; from: 'tokens' | 'minutes' };
  /**
   * Calls the voice made whose cost is not known (the chain's writer on a model with no price here, or a
   * reply without its counts): not in cost.usd, which is then short by them. Never counted as $0.
   */
  unknownCalls?: number;
}

const BYTES_PER_SEC = LIVE_SAMPLE_RATE * 2;

/**
 * Prices, dollars. Per minute of audio each way, and per million tokens: audio in and out, text in and
 * out. These are what third-party write-ups reported in late 2026, not confirmed on the providers' own
 * pages: set YAPPED_LIVE_RATES to correct them, as
 * "model:inPerMin:outPerMin:audioInPerM:audioOutPerM:textInPerM:textOutPerM,...".
 */
interface Rates {
  inMin: number;
  outMin: number;
  inTok: number;
  outTok: number;
  inText: number;
  outText: number;
}
const RATES: Record<string, Rates> = {
  gemini: { inMin: 0.005, outMin: 0.018, inTok: 3, outTok: 12, inText: 0.75, outText: 4.5 },
  // Billed by the minute the session is open, however much is said.
  grok: { inMin: 0.08, outMin: 0, inTok: 0, outTok: 0, inText: 0, outText: 0 },
  openai: { inMin: 0.02, outMin: 0.08, inTok: 32, outTok: 64, inText: 4, outText: 16 },
  // The chain reports what it spent as tokens at these prices: Claude's reading with the cache counted, and the voice's characters (see chain-voice.ts).
  'chain-sonnet': { inMin: 0, outMin: 0, inTok: 0, outTok: 0, inText: 2, outText: 10 },
  'chain-haiku': { inMin: 0, outMin: 0, inTok: 0, outTok: 0, inText: 0.1, outText: 0.5 },
  'chain-sol': { inMin: 0, outMin: 0, inTok: 0, outTok: 0, inText: 2, outText: 10 },
};

function rates(model: string): Rates {
  for (const entry of (env('YAPPED_LIVE_RATES') ?? '').split(',')) {
    const [name, ...rest] = entry.trim().split(':');
    const n = rest.map(Number);
    if (name === model && n.length === 6 && n.every((v) => Number.isFinite(v))) return { inMin: n[0]!, outMin: n[1]!, inTok: n[2]!, outTok: n[3]!, inText: n[4]!, outText: n[5]! };
  }
  return RATES[model] ?? RATES.gemini!;
}

/** What a session's live voice probably cost: from the service's own token counts when it gave any, else from the minutes. */
export function costOf(usage: Pick<SessionUsage, 'model' | 'sessionSec' | 'heardSec' | 'spokeSec' | 'tokens'>): SessionUsage['cost'] {
  const r = rates(usage.model);
  const t = usage.tokens;
  if (t && t.textIn + t.audioIn + t.audioOut + t.textOut > 0 && r.inTok + r.outTok + r.inText > 0) {
    return { usd: Math.round(((t.textIn * r.inText + t.audioIn * r.inTok + t.audioOut * r.outTok + t.textOut * r.outText) / 1e6) * 10000) / 10000, from: 'tokens' };
  }
  // A service that bills for the open line is charged for the whole session, not just the talking.
  const inMin = (usage.model === 'grok' ? usage.sessionSec : usage.heardSec) / 60;
  return { usd: Math.round((inMin * r.inMin + (usage.spokeSec / 60) * r.outMin) * 10000) / 10000, from: 'minutes' };
}

const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

export class LiveUsage {
  model = 'grok';
  private heardBytes = 0;
  private spokeBytes = 0;
  private tokens = { textIn: 0, audioIn: 0, audioOut: 0, textOut: 0 };
  private reports = 0;
  private unknownCalls = 0;
  /** When the voice service was hung up on mid-session (its budget was spent, budget/retire.ts), in session ms. */
  private hungUpAt: number | null = null;

  heard(bytes: number) {
    if (this.hungUpAt === null) this.heardBytes += bytes;
  }
  spoke(bytes: number) {
    if (this.hungUpAt === null) this.spokeBytes += bytes;
  }
  /** Whether any of the cohost's voice has gone out in this connection. */
  hasSpoken() {
    return this.spokeBytes > 0;
  }
  /**
   * The cohost's voice was closed while the session (the recording, the game) carries on. Nothing after
   * this is billed, so the microphone audio and the open line after it are not counted either: a service
   * billed by the open minute would otherwise go on costing, on paper, after it was hung up on.
   */
  hangUp(sessionMs: number) {
    this.hungUpAt ??= sessionMs;
  }
  /**
   * One report from the voice service. Gemini sends one per turn with that turn's counts
   * (promptTokenCount is everything it read for the turn, responseTokenCount what it produced), so
   * they are added up: reading the conversation again each turn is exactly what is billed.
   */
  counted(usage: Record<string, unknown>) {
    this.reports += 1;
    // A call of unknown cost (see chain-voice.ts): counted apart, its zero tokens are not a price.
    const chain = usage.chain as { unknown?: unknown; usd?: unknown } | undefined;
    if (chain && (chain.unknown === true || chain.usd === null)) this.unknownCalls += 1;
    const by = (details: unknown, modality: string) =>
      Array.isArray(details) ? details.filter((d) => (d as { modality?: string }).modality === modality).reduce((sum, d) => sum + num((d as { tokenCount?: unknown }).tokenCount), 0) : 0;
    const audioIn = by(usage.promptTokensDetails, 'AUDIO');
    const audioOut = by(usage.responseTokensDetails, 'AUDIO');
    this.tokens.audioIn += audioIn;
    this.tokens.audioOut += audioOut;
    // Whatever it read that was not audio is text: the instructions, the conversation so far, tool results.
    this.tokens.textIn += Math.max(0, (num(usage.promptTokenCount) || num(usage.input_tokens)) - audioIn);
    // Its own thinking is billed as text it wrote, with any words it produced that were not speech.
    this.tokens.textOut += num(usage.thoughtsTokenCount) + Math.max(0, (num(usage.responseTokenCount) || num(usage.candidatesTokenCount) || num(usage.output_tokens)) - audioOut);
  }

  total(sessionMs: number): SessionUsage {
    sessionMs = Math.min(sessionMs, this.hungUpAt ?? Infinity);
    const base = {
      model: this.model,
      sessionSec: Math.round(sessionMs / 100) / 10,
      heardSec: Math.round((this.heardBytes / BYTES_PER_SEC) * 10) / 10,
      spokeSec: Math.round((this.spokeBytes / BYTES_PER_SEC) * 10) / 10,
      ...(this.reports ? { tokens: { ...this.tokens, reports: this.reports } } : {}),
    };
    return { at: new Date().toISOString(), ...base, cost: costOf(base), ...(this.unknownCalls ? { unknownCalls: this.unknownCalls } : {}) };
  }
}

const logFile = path.join(projectsDir, '_live-logs', 'usage.jsonl');

/** Keep a session's usage: one line in the running log, and a file in the session's own folder when it was recorded. */
export async function saveUsage(usage: SessionUsage, projectDir: string | null) {
  if (usage.sessionSec < 2) return;
  await fsp.mkdir(path.dirname(logFile), { recursive: true });
  await fsp.appendFile(logFile, `${JSON.stringify(usage)}\n`);
  if (projectDir) await fsp.writeFile(path.join(projectDir, 'live-usage.json'), JSON.stringify(usage, null, 2));
}

/** Every live session's usage on record, oldest first. */
export async function allUsage(): Promise<SessionUsage[]> {
  try {
    return (await fsp.readFile(logFile, 'utf8'))
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line) as SessionUsage);
  } catch {
    return [];
  }
}

/** Live voice over the last `days` days: hours on the line and what it probably cost. */
export function recentUsage(all: SessionUsage[], days = 7, now = Date.now()) {
  const recent = all.filter((u) => now - new Date(u.at).getTime() < days * 86_400_000);
  const hours = recent.reduce((sum, u) => sum + u.sessionSec, 0) / 3600;
  const usd = recent.reduce((sum, u) => sum + u.cost.usd, 0);
  // Only sessions the service itself counted give a real figure; the rest are worked out from minutes.
  const counted = recent.filter((u) => u.cost.from === 'tokens').length;
  // Calls whose cost is not known are not in usd: shown beside it, never as $0.
  const unknownCalls = recent.reduce((sum, u) => sum + (typeof u.unknownCalls === 'number' && u.unknownCalls > 0 ? u.unknownCalls : 0), 0);
  return { sessions: recent.length, counted, unknownCalls, hours: Math.round(hours * 100) / 100, usd: Math.round(usd * 100) / 100, perHour: hours > 0.01 ? Math.round((usd / hours) * 100) / 100 : null };
}
