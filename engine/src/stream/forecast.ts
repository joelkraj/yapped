import type { SegmentKind } from '@yapped/shared';
import { amount, spendStatus } from '../budget/budget.js';
import { env } from '../env.js';

/**
 * What a planned stream's live voice will cost, said before going live, against what is left of the voice
 * budget today and this month and against a show's own ceiling.
 *
 * Pure: everything it needs is handed to it (voiceLeftNow reads the budget for the caller). The rate is
 * the one measured on Gemini Live in November 2026, $6.20 an hour (engine/src/live/lifespan.ts), or
 * YAPPED_VOICE_USD_PER_HOUR. Every part with Gremlin on counts, whether he is talking or a clip is playing
 * (whether a playing clip is cheaper is not known); a break holds no connection and costs nothing. For a
 * voice other than Gemini Live the rate is not known: the Gemini figure is shown as a guide, never zero.
 */

/** The measured Gemini Live rate, dollars an hour (lifespan.ts, November 2026). */
export const GEMINI_RATE_PER_HOUR = 6.2;
/** A show's own spending ceiling unless YAPPED_SHOW_MAX_USD says otherwise (lifespan.ts). */
export const SHOW_CEILING_USD = 40;

export interface ForecastInput {
  segments: { kind: SegmentKind; minutes: number }[];
  /** Dollars an hour. */
  ratePerHour?: number;
  /** What is left of the voice budget. Null for a period with no limit. */
  voiceLeft: { dayUsd: number | null; monthUsd: number | null };
  showCeilingUsd?: number;
  /** The live voice the show will use: 'gemini' (Gemini Live) unless another is named. */
  voiceModel?: string;
}

export interface Forecast {
  minutesWithVoice: number;
  usd: number;
  /** Whether the rate is a measured one for this voice. False: the Gemini figure stands in as a guide. */
  rateKnown: boolean;
  lines: string[];
  /** Whether the plan fits what is left today, this month and under a show's ceiling. */
  fits: boolean;
}

const money = (usd: number) => amount('usd', usd);

/** The rate from YAPPED_VOICE_USD_PER_HOUR, or the measured Gemini figure. */
export function voiceRate(): number {
  const raw = env('YAPPED_VOICE_USD_PER_HOUR');
  const value = Number(raw);
  return raw !== undefined && Number.isFinite(value) && value > 0 ? value : GEMINI_RATE_PER_HOUR;
}

/** A show's ceiling from YAPPED_SHOW_MAX_USD, as lifespan.ts reads it. */
export function showCeiling(): number {
  const value = Number(env('YAPPED_SHOW_MAX_USD'));
  return Number.isFinite(value) && value > 0 ? value : SHOW_CEILING_USD;
}

/** What is left of the voice budget now, today and this month (null where there is no limit). Reads the ledger; costs nothing. */
export function voiceLeftNow(now = Date.now()): { dayUsd: number | null; monthUsd: number | null } {
  const status = spendStatus('voice', now);
  const left = (limit: number | null, spent: number) => (limit === null ? null : Math.max(0, Math.round((limit - spent) * 100) / 100));
  return { dayUsd: left(status.limits.day, status.spent.day), monthUsd: left(status.limits.month, status.spent.month) };
}

const isGemini = (voice: string | undefined) => !voice || /^gemini/i.test(voice);

export function forecast(input: ForecastInput): Forecast {
  const rate = input.ratePerHour && input.ratePerHour > 0 ? input.ratePerHour : GEMINI_RATE_PER_HOUR;
  const ceiling = input.showCeilingUsd && input.showCeilingUsd > 0 ? input.showCeilingUsd : SHOW_CEILING_USD;
  const minutesWithVoice = input.segments.filter((s) => s.kind !== 'break').reduce((sum, s) => sum + Math.max(0, s.minutes), 0);
  const breakMinutes = input.segments.filter((s) => s.kind === 'break').reduce((sum, s) => sum + Math.max(0, s.minutes), 0);
  const usd = Math.round(((minutesWithVoice / 60) * rate) * 100) / 100;
  const rateKnown = isGemini(input.voiceModel);
  const lines: string[] = [];
  const rateSaid = rateKnown ? `${money(rate)} an hour (Gemini Live, measured November 2026)` : `${money(rate)} an hour, the Gemini Live figure, as a guide`;
  lines.push(`${minutesWithVoice} minutes with Gremlin on${breakMinutes ? ` (the ${breakMinutes} minute break holds no connection)` : ''}: about ${money(usd)} of live voice at ${rateSaid}.`);
  if (!rateKnown) lines.push(`What ${input.voiceModel} costs an hour is not known yet (not measured), so the real cost may be higher or lower.`);
  const problems: string[] = [];
  const { dayUsd, monthUsd } = input.voiceLeft;
  lines.push(`Voice budget left: ${dayUsd === null ? 'no daily limit' : `${money(dayUsd)} today`}, ${monthUsd === null ? 'no monthly limit' : `${money(monthUsd)} this month`}.`);
  if (dayUsd !== null && usd > dayUsd) problems.push(`This plan needs about ${money(usd)} of live voice and ${money(dayUsd)} is left today, so Gremlin would sit out before the end. Raise YAPPED_BUDGET_VOICE_DAY in .env, or plan a shorter stream.`);
  if (monthUsd !== null && usd > monthUsd) problems.push(`This plan needs about ${money(usd)} of live voice and ${money(monthUsd)} is left this month. Raise YAPPED_BUDGET_VOICE_MONTH in .env, or plan a shorter stream.`);
  if (usd > ceiling) problems.push(`This plan needs about ${money(usd)} and a show stops at ${money(ceiling)} (YAPPED_SHOW_MAX_USD). Raise it in .env, or plan a shorter stream.`);
  if (!problems.length) lines.push(`It fits: about ${money(usd)} of ${dayUsd === null ? 'an unlimited day' : `${money(dayUsd)} left today`}, under a show's ceiling of ${money(ceiling)}.`);
  return { minutesWithVoice, usd, rateKnown, lines: [...lines, ...problems], fits: problems.length === 0 };
}
