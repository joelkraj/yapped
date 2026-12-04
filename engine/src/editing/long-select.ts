import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Timeline } from '@yapped/shared';
import { getLlm, type LlmProvider } from '../llm/llm.js';
import type { SessionEvent } from '../render/autoedit.js';
import { beatsFor, memoryNotes, parse, passesEditorialGate, PICK, PICKER_MODEL, repair, REVIEW, taste, type Moment, type Unit } from '../render/moments.js';
import { ledgerLines, markedCount, type Editorial, type Span } from './evidence.js';
import { sameExchanges, type Link } from './lineage.js';
import { notesIn, type IndexSegment, type IndexWindow, type LongIndex } from './long-index.js';
import { sha256 } from './stages.js';

/**
 * Choosing the Shorts of a long recording a window at a time (see long-index.ts).
 *
 * Each window is read on its own: its sentences, numbered from 0, with the end of the window before it as
 * context that may be read and never chosen, the game's account of what happened in it, and the ledger.
 * Never the whole show. What was chosen for a window is kept in `production/long/windows/<id>.json` with
 * the window's hash; a window whose hash is the same next time is not read again. So a marker added
 * after the show, or a leave-out, makes only the windows it touches be read again.
 *
 * A window may give nothing, and a show may give nothing: that is an answer, not a failure. A window that
 * fails (the model is down) is written as failed and read again next time; the others carry on.
 */

export const WINDOW_DIR = path.join('production', 'long', 'windows');

/** At most this many Shorts are proposed from one window. */
export const PER_WINDOW = 2;

export interface WindowInput {
  index: LongIndex;
  segment: IndexSegment;
  window: IndexWindow;
  /** The sentences that may be chosen, numbered from 0. */
  units: Unit[];
  /** The sentences just before, for understanding only. */
  context: Unit[];
  /** The game's account and the cohost's reminders, timed on the session clock. */
  notes: { t: number; text: string }[];
  /** The ledger inside the window, interpretations labelled as such. */
  happened: string[];
  /** Whether each choosable sentence falls inside something the creator marked. */
  marked: boolean[];
  names: { creator: string; cohost: string };
  channel: string;
}

export interface WindowProposal {
  title: string;
  stake: string;
  why: string;
  /** The window's own sentence numbers. */
  units: number[];
  review?: Moment['review'];
  post?: boolean;
}

/** Reads one window and proposes its Shorts. Replaceable, so tests run without a model. */
export type WindowChooser = (input: WindowInput) => Promise<WindowProposal[]>;

export interface WindowChoice {
  v: 1;
  id: string;
  /** The window's hash when it was read, and what read it: a change to either reads it again. */
  hash: string;
  chooser: string;
  chosenAt: string;
  status: 'done' | 'failed';
  error?: string;
  proposals: (WindowProposal & { spans: Span[] })[];
}

const fileOf = (projectDir: string, windowId: string) => path.join(projectDir, WINDOW_DIR, `${windowId.replace(/[^a-zA-Z0-9_~.-]/g, '_')}.json`);

async function readChoice(file: string): Promise<WindowChoice | null> {
  try {
    const choice = JSON.parse(await fsp.readFile(file, 'utf8')) as WindowChoice;
    return choice?.v === 1 ? choice : null;
  } catch {
    return null;
  }
}

async function writeChoice(file: string, choice: WindowChoice) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  await fsp.writeFile(temp, JSON.stringify(choice, null, 2));
  await fsp.rename(temp, file);
}

export interface Selection {
  choices: Map<string, WindowChoice>;
  /** Windows whose earlier choice was used as it was. */
  reused: string[];
  /** Windows read this time. */
  read: string[];
  failed: { id: string; error: string }[];
}

/** Read every window that needs reading, and take the rest as they were. */
export async function selectWindows(opts: {
  projectDir: string;
  index: LongIndex;
  units: Unit[];
  events: SessionEvent[];
  editorial: Editorial;
  names: { creator: string; cohost: string };
  channel: string;
  choose: WindowChooser;
  /** What reads the windows (the model), part of what a kept choice must match. */
  chooser: string;
  fresh?: boolean;
  log?: (line: string) => void;
}): Promise<Selection> {
  const out: Selection = { choices: new Map(), reused: [], read: [], failed: [] };
  const log = opts.log ?? (() => undefined);
  const reminders = memoryNotes(opts.events, opts.names.cohost);
  for (const segment of opts.index.segments) {
    for (const window of segment.windows) {
      const file = fileOf(opts.projectDir, window.id);
      const was = opts.fresh ? null : await readChoice(file);
      if (was && was.status === 'done' && was.hash === window.hash && was.chooser === opts.chooser) {
        out.choices.set(window.id, was);
        out.reused.push(window.id);
        continue;
      }
      if (!window.units.length) {
        // Nobody spoke in it (a break, or a stretch left out): nothing to read, and nothing to pay for.
        const empty: WindowChoice = { v: 1, id: window.id, hash: window.hash, chooser: opts.chooser, chosenAt: new Date().toISOString(), status: 'done', proposals: [] };
        await writeChoice(file, empty);
        out.choices.set(window.id, empty);
        continue;
      }
      const units = window.units.map((n) => opts.units[n]!);
      const input: WindowInput = {
        index: opts.index,
        segment,
        window,
        units,
        context: window.context.map((n) => opts.units[n]!),
        notes: [
          ...notesIn(opts.events as never, window.contextStartSec, window.endSec).map((line) => {
            const at = line.indexOf(' ');
            return { t: Number(line.slice(0, at)), text: line.slice(at + 1) };
          }),
          ...reminders.filter((note) => note.t >= window.contextStartSec && note.t < window.endSec).map(({ t, text }) => ({ t, text })),
        ],
        happened: ledgerLines(opts.editorial.ledger.filter((entry) => entry.atSec >= window.startSec && entry.atSec < window.endSec), (sec) => {
          const i = units.findIndex((unit) => unit.endSec >= sec - 0.5);
          return `(at [${i < 0 ? units.length - 1 : i}])`;
        }),
        marked: units.map((unit) => markedCount([unit], opts.editorial.marks) > 0),
        names: opts.names,
        channel: opts.channel,
      };
      out.read.push(window.id);
      log(`Reading ${segment.title}, window ${window.n} of ${segment.windows.length}`);
      try {
        const proposals = (await opts.choose(input)).slice(0, PER_WINDOW).map((proposal) => {
          const kept = [...new Set(proposal.units.filter((i) => Number.isInteger(i) && i >= 0 && i < units.length))].sort((a, b) => a - b);
          return { ...proposal, units: kept, spans: kept.map((i) => ({ startSec: units[i]!.startSec, endSec: units[i]!.endSec })) };
        });
        const choice: WindowChoice = { v: 1, id: window.id, hash: window.hash, chooser: opts.chooser, chosenAt: new Date().toISOString(), status: 'done', proposals: proposals.filter((p) => p.units.length >= 2) };
        await writeChoice(file, choice);
        out.choices.set(window.id, choice);
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        await writeChoice(file, { v: 1, id: window.id, hash: window.hash, chooser: opts.chooser, chosenAt: new Date().toISOString(), status: 'failed', error: error.slice(0, 500), proposals: [] });
        out.failed.push({ id: window.id, error });
        log(`${window.id} could not be read: ${error}`);
      }
    }
  }
  return out;
}

/** A candidate Short of a long recording, with where it came from and what else is mostly the same exchange. */
export interface LongCandidate {
  moment: Moment;
  /** Passed the reviewer's bar (both its marks and its own verdict). */
  passes: boolean;
  /** Other candidates that are mostly the same exchange. */
  sameExchangeAs: Link[];
  /** It is one of those, and a better one of its exchange is the one built; it stays in the queue to choose instead. */
  alternativeTo?: string;
}

const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 32).replace(/-$/, '');

/**
 * Every window's proposals as candidates for the whole recording: mapped back to the session's
 * sentences, the same sentences proposed by two windows made one (both windows kept as its source),
 * mostly-the-same exchanges linked, best first. A candidate's id comes from its title and what it
 * contains, so it stays the same while what it contains is unchanged, and its finished stages are reused.
 */
export function candidatesOf(index: LongIndex, units: Unit[], selection: Selection, timeline: Timeline, editorial: Editorial, score: (moment: Moment) => number): LongCandidate[] {
  const byUnits = new Map<string, Moment>();
  for (const segment of index.segments) {
    for (const window of segment.windows) {
      for (const proposal of selection.choices.get(window.id)?.proposals ?? []) {
        const kept = proposal.units.map((i) => window.units[i]).filter((n): n is number => n !== undefined);
        if (kept.length < 2) continue;
        const key = kept.join(',');
        const same = byUnits.get(key);
        if (same) {
          // The overlap between windows found it twice: one candidate, found by both.
          same.source!.windows.push(window.id);
          continue;
        }
        const review = proposal.review;
        const marked = markedCount(kept.map((n) => units[n]!), editorial.marks);
        const passes = review ? passesEditorialGate(review, proposal.post) : false;
        const title = (proposal.title || 'Untitled').slice(0, 80);
        byUnits.set(key, {
          // Named by what it contains, the sentences' times and words, not by their numbers in the
          // session: a leave-out or a bad take added earlier in the show drops sentences and renumbers
          // every one after it, and must not make every later Short a new one to build and render.
          id: `${slug(title) || 'short'}-${sha256(kept.map((n) => `${units[n]!.startSec.toFixed(2)}-${units[n]!.endSec.toFixed(2)} ${units[n]!.text}`).join('|')).slice(0, 6)}`,
          title,
          stake: (proposal.stake ?? '').slice(0, 30),
          why: proposal.why ?? '',
          ...(review ? { review } : {}),
          post: proposal.post === true,
          ...(marked ? { marked } : {}),
          ...(passes ? {} : { belowBar: true }),
          units: kept,
          beats: beatsFor(units, kept, timeline),
          source: { segmentId: segment.id, windows: [window.id] },
        });
      }
    }
  }
  const moments = [...byUnits.values()].sort((a, b) => Number(!!a.belowBar) - Number(!!b.belowBar) || score(b) - score(a) || a.beats[0]!.startSec - b.beats[0]!.startSec);
  const links = sameExchanges(moments.map((moment) => ({ id: moment.id, spans: moment.beats })));
  const out: LongCandidate[] = [];
  for (const moment of moments) {
    const sameExchangeAs = links.get(moment.id) ?? [];
    // The best of an exchange (it comes first) is the one built; the others are alternatives to it.
    const better = out.find((other) => sameExchangeAs.some((link) => link.id === other.moment.id) && !other.alternativeTo);
    out.push({ moment, passes: !moment.belowBar, sameExchangeAs, ...(better ? { alternativeTo: better.moment.id } : {}) });
  }
  return out;
}

/** The candidates worth building: past the bar, one per exchange, best first, at most `count`. None is an answer. */
export const toBuild = (candidates: LongCandidate[], count: number) => candidates.filter((c) => c.passes && !c.alternativeTo).slice(0, count);

const WINDOW_NOTE = `

THIS IS ONE WINDOW OF A LONG SHOW. You are given a few minutes of it, not the whole session. Lines under CONTEXT come just before the window: read them to understand what is going on, but never choose them (they have no number). Choose only from the numbered lines. A Short must stand on what is in the window; if it depends on something earlier than the context, do not propose it. Most windows of a long show have nothing worth posting: proposing nothing is the right answer then.`;

/** The real chooser: the same picker and second reader as a short session's (render/moments.ts), shown one window. */
export function modelChooser(llm: LlmProvider, model = PICKER_MODEL): WindowChooser {
  return async (input) => {
    const { units, names } = input;
    const who = (unit: Unit) => (unit.speaker === 'cohost' ? names.cohost : unit.speaker === 'producer' ? 'Producer' : names.creator).toUpperCase();
    const numbered = units.map((unit, i) => ({ t: unit.startSec, text: `[${i}] ${who(unit)}: ${unit.text}${i > 0 && unit.startSec < units[i - 1]!.endSec - 0.2 ? '  (talking over the line before)' : ''}${input.marked[i] ? '  <MARKED>' : ''}` }));
    const script = [...numbered, ...input.notes.filter((note) => note.t >= input.window.startSec)].sort((a, b) => a.t - b.t).map((entry) => entry.text);
    const context = [...input.context.map((unit) => ({ t: unit.startSec, text: `${who(unit)}: ${unit.text}` })), ...input.notes.filter((note) => note.t < input.window.startSec)].sort((a, b) => a.t - b.t).map((entry) => entry.text);
    const where = `${input.index.title}, segment "${input.segment.title}" (${input.segment.kind}), window ${input.window.n} of ${input.segment.windows.length}`;
    const first = await llm.complete(model, [
      { role: 'system', content: PICK + WINDOW_NOTE + taste(input.channel) },
      { role: 'user', content: `${names.creator} is the creator, ${names.cohost} is the AI cohost, and PRODUCER is the off-camera game conductor. This is ${where}. Propose up to ${PER_WINDOW} Shorts, or none.\n\nCONTEXT\n${context.join('\n') || '(the segment starts here)'}\n\nTHE WINDOW\n${script.join('\n')}\n\nWHAT HAPPENED\n${input.happened.join('\n') || '(nothing the game could observe)'}` },
    ]);
    const proposed = parse<{ shorts?: { title?: string; stake?: string; why?: string; ranges?: [number, number][] }[] }>(first.text);
    if (!proposed) throw new Error(`the picker did not answer with JSON: ${first.text.slice(0, 200)}`);
    const out: WindowProposal[] = [];
    for (const short of (proposed.shorts ?? []).slice(0, PER_WINDOW)) {
      const chosen: number[] = [];
      for (const [from, to] of short.ranges ?? []) for (let i = Math.min(from, to); i <= Math.max(from, to); i++) chosen.push(i);
      let kept = repair(units, chosen);
      if (kept.length < 2) continue;
      const reviewed = await llm.complete(model, [
        { role: 'system', content: REVIEW },
        { role: 'user', content: `THE OPENING TITLE\n${input.segment.title}\n${(short.stake ?? '').slice(0, 30) || '(no line under it)'}\n\nTHE CUT ("${short.title ?? ''}")\n${kept.map((i) => `[${i}] ${who(units[i]!)}: ${units[i]!.text}`).join('\n')}\n\nTHE WHOLE SESSION (here: one window of a long show, with what came just before it as context)\nCONTEXT\n${context.join('\n') || '(none)'}\n\n${script.join('\n')}` },
      ]);
      const verdict = parse<{ hook?: number; payoff?: number; clarity?: number; conflict?: number; premise?: number; coherent?: number; end_at?: number | null; setup?: [number, number] | null; drop?: [number, number][]; post?: boolean; note?: string }>(reviewed.text);
      if (!verdict) continue;
      const next = new Set(kept);
      if (typeof verdict.end_at === 'number' && next.has(verdict.end_at)) for (const i of kept) if (i > verdict.end_at) next.delete(i);
      for (const [from, to] of verdict.drop ?? []) for (let i = Math.min(from, to); i <= Math.max(from, to); i++) next.delete(i);
      if (verdict.setup && verdict.setup[1] < kept[0]! && verdict.setup[0] >= 0 && verdict.setup[1] - verdict.setup[0] < 8) for (let i = verdict.setup[0]; i <= verdict.setup[1]; i++) next.add(i);
      kept = repair(units, [...next]);
      if (kept.length < 2) continue;
      // Two cuts from one window never share a sentence: the first, the better one, keeps it.
      if (out.some((other) => other.units.some((i) => kept.includes(i)))) continue;
      const review = { hook: verdict.hook ?? 0, payoff: verdict.payoff ?? 0, clarity: verdict.clarity ?? 0, conflict: verdict.conflict ?? 0, ...(typeof verdict.premise === 'number' ? { premise: verdict.premise } : {}), ...(typeof verdict.coherent === 'number' ? { coherent: verdict.coherent } : {}), note: verdict.note ?? '' };
      out.push({ title: short.title ?? 'Untitled', stake: short.stake ?? '', why: short.why ?? '', units: kept, review, post: verdict.post === true });
    }
    return out;
  };
}

/** The chooser for this machine, or null with no model set up. */
export function realChooser(): { choose: WindowChooser; chooser: string } | null {
  const llm = getLlm();
  return llm ? { choose: modelChooser(llm), chooser: PICKER_MODEL } : null;
}

/** Window choices on disk (for the review queue and a script to print). */
export async function readChoices(projectDir: string): Promise<WindowChoice[]> {
  const dir = path.join(projectDir, WINDOW_DIR);
  if (!fs.existsSync(dir)) return [];
  const out: WindowChoice[] = [];
  for (const name of (await fsp.readdir(dir)).filter((n) => n.endsWith('.json'))) {
    const choice = await readChoice(path.join(dir, name));
    if (choice) out.push(choice);
  }
  return out;
}
