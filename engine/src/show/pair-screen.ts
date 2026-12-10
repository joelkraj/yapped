import { pairBlock, type PairFacts } from '../cohost/pair.js';
import { defaultPersona, pairFacts, subscribePair, type PairRecord } from '../cohost/pair-store.js';
import { env } from '../env.js';
import { program as engineProgram, type Program } from './program.js';

/**
 * The pair on screen: one small true line about Joel and the cohost ("Gremlin leads 4-2", "Tied 3-3",
 * "Joel is on a 3 game run") on the live program page, in every scene.
 *
 * The line is only ever made from the pair record (cohost/pair-store.ts), which is built from the
 * recordings and the rulings Joel made, by pairBlock's screen form: nothing is written by a model and
 * nothing is guessed. When the record has no game with a winner, or Joel's name is not known, there is no
 * line and the page draws nothing.
 *
 * On by default (Joel's go-ahead of 9 December 2026). YAPPED_PAIR_ON_SCREEN=off takes the line off the
 * page, and so does YAPPED_PAIR=off, which keeps the record out of everything.
 */

/** How often the record is looked at again while the engine runs, so a game recorded since shows up. */
export const PAIR_LOOK_MS = 5 * 60_000;

const OFF = /^(?:off|0|false|no)$/i;

/** Whether the pair's line may go on the program page. */
export function pairOnScreen(read: (name: string) => string | undefined = env): boolean {
  return !OFF.test(read('YAPPED_PAIR') ?? '') && !OFF.test(read('YAPPED_PAIR_ON_SCREEN') ?? '');
}

/** The line for the page from a record, or null when it has none to say. */
export function screenLineOf(facts: PairFacts | null | undefined): string | null {
  if (!facts) return null;
  return pairBlock(facts, { for: 'screen' }).trim() || null;
}

export interface PairScreenOptions {
  program?: Pick<Program, 'setPairLine'>;
  /** Whether the line may go up. YAPPED_PAIR and YAPPED_PAIR_ON_SCREEN by default. */
  on?: boolean;
  /** The cohost whose record is meant. The main show's by default. */
  persona?: () => Promise<string>;
  /** The record as it stands. The store's by default. */
  facts?: (persona: string) => Promise<PairRecord>;
  /** Be told when the record changes. The store's by default. */
  subscribe?: (listener: (record: PairRecord) => void) => () => void;
  /** How often to look again; 0 for never. */
  everyMs?: number;
  /** Where a failed look is written down. */
  warn?: (line: string) => void;
}

export interface PairScreen {
  /** The first look, done. */
  ready: Promise<void>;
  /** Stop looking. The line on the page stays as it is. */
  stop(): void;
}

/**
 * Keeps the pair's line on the program: one look now, again whenever the record is written and every
 * PAIR_LOOK_MS, so it never says less than the record does for long. Switched off, the line is taken
 * down and nothing is read. A look that fails leaves the line as the last good look made it (that was
 * true of the record) and is written down once, until a look works again.
 */
export function showPairOnScreen(options: PairScreenOptions = {}): PairScreen {
  const program = options.program ?? engineProgram;
  if (!(options.on ?? pairOnScreen())) {
    program.setPairLine(null);
    return { ready: Promise.resolve(), stop: () => undefined };
  }
  const facts = options.facts ?? ((persona: string) => pairFacts(persona));
  const subscribe = options.subscribe ?? subscribePair;
  const warn = options.warn ?? ((line: string) => console.error(line));
  const everyMs = options.everyMs ?? PAIR_LOOK_MS;
  let stopped = false;
  let persona: string | null = null;
  let failing = false;

  // (Counts what was put up, so a slow look never puts back a line older than one the store sent since.)
  let puts = 0;
  const put = (record: PairRecord) => {
    if (stopped) return;
    puts += 1;
    program.setPairLine(screenLineOf(record));
  };
  const look = async () => {
    const before = puts;
    try {
      persona ??= await (options.persona ?? defaultPersona)();
      const record = await facts(persona);
      if (puts === before) put(record);
      failing = false;
    } catch (err) {
      if (!failing) warn(`[program] the pair's line could not be read from the record; the page keeps what it had: ${err instanceof Error ? err.message : String(err)}`);
      failing = true;
    }
  };

  const unsubscribe = subscribe((record) => {
    // (Another cohost's record says nothing about this one.)
    if (persona !== null && record.persona === persona) put(record);
  });
  const timer = everyMs > 0 ? setInterval(() => void look(), everyMs) : null;
  timer?.unref?.();
  const ready = look();
  return {
    ready,
    stop() {
      stopped = true;
      unsubscribe();
      if (timer) clearInterval(timer);
    },
  };
}
