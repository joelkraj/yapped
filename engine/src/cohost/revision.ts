import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Persona } from '@yapped/shared';
import { getChannel } from '../channels.js';
import { repoRoot } from '../config.js';
import { env } from '../env.js';
import { getPersona } from './persona.js';

/**
 * Revisions of a persona, kept beside it and never written into it.
 *
 * personas/<id>.json is the persona as it was (v1), byte for byte, and stays what the studio edits.
 * A revision (personas/revisions/<id>-<version>.json) says only what it changes: lines it swaps,
 * lines it adds, and what the session does differently (features). One setting chooses which a live
 * session uses, so the two can be compared on real recordings and v1 is one word away
 * (YAPPED_PERSONA_VERSION=v1). The version a session used is written in its log and session.json.
 */

const revisionsDir = path.join(repoRoot, 'personas', 'revisions');

/** What a revision changes in how a session runs, beside what the persona says. */
export interface RevisionFeatures {
  /** Rest a three-word run said in two or more of its recent sessions on any deck, not only this one (cohost/worn.ts). */
  wornAcrossDecks?: boolean;
  /** Honour the reply's timing hint: a hesitation or a reluctant concession waits a moment (cohost/timing.ts). */
  expressiveTiming?: boolean;
}

export interface Revision {
  persona: string;
  version: string;
  about?: string;
  features?: RevisionFeatures;
  /** A line of a list field swapped for another, found by how it starts. */
  replace?: { field: 'speakingStyle' | 'brief' | 'comedyMoves' | 'limits'; startsWith: string; with: string }[];
  /** Lines added to the end of list fields, or of each game's example set. */
  add?: Partial<Record<'speakingStyle' | 'brief' | 'comedyMoves' | 'limits' | 'bannedPhrases' | 'spokenExamples', string[]>> & { gameExamples?: Record<string, string[]> };
}

/** How the show may talk: `clean` for a family profile, `soft` for stand-in swears at most. Unset: the persona's own. */
export type Language = 'clean' | 'soft';

/** A persona as a live session uses it: the version applied, the show's language, and what the session does differently. */
export interface SessionPersona {
  persona: Persona;
  /** "v1" is the persona file as it is. */
  version: string;
  features: RevisionFeatures;
  language: Language | null;
  /**
   * Why the chosen revision was not used and the session runs v1 instead: the persona file was edited
   * (in the studio's persona editor) so that a line the revision swaps is no longer there.
   */
  fellBack?: string;
}

const VERSION = /^v\d{1,3}$/;

/** The revision of this persona at this version, or null (v1, or none written). */
export async function readRevision(personaId: string, version: string): Promise<Revision | null> {
  if (version === 'v1' || !VERSION.test(version) || !/^[a-z0-9-]{1,40}$/.test(personaId)) return null;
  try {
    return JSON.parse(await fsp.readFile(path.join(revisionsDir, `${personaId}-${version}.json`), 'utf8')) as Revision;
  } catch {
    return null;
  }
}

/** The newest revision written for this persona ("v2"), or "v1" when there is none. */
export async function latestVersion(personaId: string): Promise<string> {
  const files = await fsp.readdir(revisionsDir).catch(() => [] as string[]);
  const versions = files
    .map((file) => file.match(new RegExp(`^${personaId.replace(/[^a-z0-9-]/g, '')}-(v\\d{1,3})\\.json$`))?.[1])
    .filter((v): v is string => !!v)
    .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  return versions.at(-1) ?? 'v1';
}

/**
 * A revision applied to a copy of the persona. The persona passed in is not changed. A line to replace
 * that is not there is an error: the revision was written against a persona that has since changed.
 */
export function applyRevision(persona: Persona, revision: Revision): Persona {
  const out = structuredClone(persona) as Persona & Record<string, unknown>;
  for (const { field, startsWith, with: line } of revision.replace ?? []) {
    const list = (out[field] as string[] | undefined) ?? [];
    const at = list.findIndex((had) => had.startsWith(startsWith));
    if (at < 0) throw new Error(`Revision ${revision.version} of ${persona.id}: no ${field} line starts "${startsWith}".`);
    list[at] = line;
  }
  const { gameExamples, ...lists } = revision.add ?? {};
  for (const [field, lines] of Object.entries(lists)) out[field] = [...((out[field] as string[] | undefined) ?? []), ...(lines ?? [])];
  if (gameExamples) {
    out.gameExamples = { ...(out.gameExamples ?? {}) };
    for (const [game, lines] of Object.entries(gameExamples)) out.gameExamples[game] = [...(out.gameExamples[game] ?? []), ...lines];
  }
  return out;
}

/**
 * The show's language applied to a persona. `clean` takes every swear out, the stand-ins too, and says
 * so among its limits (without naming one: a word named to it is a word it says). `soft` keeps a
 * character that swears for real to the stand-ins. Its online words stay either way.
 */
export function withLanguage(persona: Persona, language: Language | null): Persona {
  if (language === 'clean') {
    return {
      ...persona,
      swears: false,
      limits: [...persona.limits, 'This show is for a family audience: no swear words of any kind, not even the mild ones that stand in for them, and nothing crude. Your online words are fine.'],
    };
  }
  if (language === 'soft' && persona.swears === true) return { ...persona, swears: 'soft' };
  return persona;
}

/** A language setting as written ("clean", "Soft"), or null for the persona's own. */
export const languageOf = (value: unknown): Language | null => {
  const v = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return v === 'clean' || v === 'soft' ? v : null;
};

/**
 * The version a session asks for: the one it names (a test or a replay can name one), else
 * YAPPED_PERSONA_VERSION, else the newest written. An unknown value is the newest, said in the log.
 */
export async function chosenVersion(personaId: string, asked?: string | null): Promise<string> {
  const want = (asked ?? env('YAPPED_PERSONA_VERSION') ?? '').trim().toLowerCase();
  if (want === 'v1') return 'v1';
  if (want && (await readRevision(personaId, want))) return want;
  return latestVersion(personaId);
}

/**
 * The persona a live session runs: the chosen version, with the show's language. The language is the
 * channel's (`language` in channels/<id>.json; the main channel takes YAPPED_LANGUAGE), else the persona's own.
 */
export async function personaForSession(id: string, options: { version?: string | null; channel?: string } = {}): Promise<SessionPersona> {
  const base = await getPersona(id);
  const version = await chosenVersion(base.id, options.version);
  const revision = await readRevision(base.id, version);
  const channel = await getChannel(options.channel).catch(() => null);
  const language = languageOf((channel as { language?: unknown } | null)?.language);
  return sessionPersonaOf(base, version, revision, language);
}

/** Which version of a persona a live session would run now, for the studio to show before it starts. */
export interface PersonaVersionStatus {
  id: string;
  /** The version asked for: YAPPED_PERSONA_VERSION, else the newest written. */
  chosen: string;
  /** The version that would run ("v1" when the chosen one no longer fits the persona file). */
  runs: string;
  /** YAPPED_PERSONA_VERSION as set, or null when it is blank. */
  setting: string | null;
  /** Why the chosen revision would not be used (see sessionPersonaOf). */
  fellBack?: string;
}

/**
 * The version a session of this persona would run now, worked out the way personaForSession does it.
 * `persona` is the file as it would be read (for a test: an edit, without writing the repo's file).
 */
export async function personaVersionStatus(id: string, persona?: Persona): Promise<PersonaVersionStatus> {
  const base = persona ?? (await getPersona(id));
  const chosen = await chosenVersion(base.id);
  const ran = sessionPersonaOf(base, chosen, await readRevision(base.id, chosen), null);
  return { id: base.id, chosen, runs: ran.version, setting: env('YAPPED_PERSONA_VERSION') ?? null, ...(ran.fellBack ? { fellBack: ran.fellBack } : {}) };
}

/**
 * The persona a session runs, from the file as it is and the revision chosen. A revision that no longer
 * fits the file (a line it swaps was reworded in the studio) is not used: the session runs v1, and says
 * why, rather than not starting at all.
 */
export function sessionPersonaOf(base: Persona, version: string, revision: Revision | null, language: Language | null): SessionPersona {
  if (revision) {
    try {
      return { persona: withLanguage(applyRevision(base, revision), language), version, features: revision.features ?? {}, language };
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      return { persona: withLanguage(base, language), version: 'v1', features: {}, language, fellBack: `${why} Running v1 for this session.` };
    }
  }
  return { persona: withLanguage(base, language), version: 'v1', features: {}, language };
}
