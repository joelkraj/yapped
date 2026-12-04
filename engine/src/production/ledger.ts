import { bearsMark, thingMarks } from '../cohost/memory.js';

/**
 * The editorial ledger (brief 7.2): a compact account of what was actually observed in a round, kept
 * apart from the plan. Claims, choices, reversals, reactions and the setups they resolve, each with the
 * exact events it rests on (`<connectionId>#<seq>`, as socket.ts stamps them), so an edit or a title can
 * only build on what happened.
 *
 * What a line or a move was is written as `observed`, in plain words. Anything read into it ("a
 * callback the edit can use") is written as `interpretation`, and is only ever that: a real boast
 * followed by a contradictory purchase is evidence for a callback; "Joel was humiliated" would be an
 * interpretation, and nothing here writes one.
 *
 * It reads the session's own log entries: the board (`game`), the creator's lines (`you-text`), the
 * cohost's lines as heard (`cohost-said`) and its laughs (`laugh`). Everything is decided by plain rules
 * from the words and the board, the same way every time, so a replay of a log gives the same ledger.
 */

export type LedgerKind = 'claim' | 'choice' | 'reversal' | 'reaction' | 'resolved';
type Who = 'creator' | 'cohost';

export interface LedgerEntry {
  id: string;
  kind: LedgerKind;
  by: Who | null;
  /** Epoch ms. */
  at: number;
  /** What happened, in plain words, from the events alone. */
  observed: string;
  /** What it might mean for the edit. Labelled as interpretation, never as fact. */
  interpretation?: string;
  /** The item it is about, by its name on the board. */
  item?: string;
  /** What was paid, or the rank given. */
  amount?: number;
  /** For a claim: for or against the item (or the game, for a boast). */
  stance?: 'for' | 'against';
  /** The events it rests on. */
  refs: string[];
  /** The ledger entry (a claim) this one resolves or reverses. */
  resolves?: string;
}

const AGAINST = /\b(?:(?:do ?n[o']?t|do not|never|would ?n[o']?t|won'?t|not)\s+(?:even\s+|really\s+)?(?:want|need|buy|pay for|take|bid on|bidding on|care for|care about)|not (?:a |that )?(?:fan of|worth)|hate|worst|garbage|trash|useless|overrated|pointless|waste of (?:money|a slot)|no way)\b/i;
const FOR = /\b(?:i\s+(?:really\s+)?(?:want|need|love)|(?:the\s+)?best|must[- ]have|gotta have|perfect|essential|i'?m (?:getting|taking|buying)|worth every)\b/i;
const BOAST = /\b(?:i(?:'m| am) (?:gonna|going to) win|i(?:'ll| will) win|easy win|you(?:'re| are) (?:gonna|going to) lose|i always win|i(?:'ve| have) got this)\b/i;
const POINTS_AT_IT = /\b(?:it|this|that|this one|that one)\b/i;

export interface Ledger {
  /** Read one log entry; returns what it added to the ledger. */
  observe(entry: Record<string, unknown>, now?: number): LedgerEntry[];
  entries(): LedgerEntry[];
}

/** The most ledger entries held in memory for one connection. */
export const LEDGER_KEPT = 3000;

export function createLedger(connectionId: string, now: () => number = Date.now): Ledger {
  const kept: LedgerEntry[] = [];
  let count = 0;
  /** The thing on the block, and every name the board has shown: a line can only be about those. */
  let onBlock: string | null = null;
  const shown = new Map<string, string[][]>();
  /** Who owns how many, for spotting a purchase; the ranks placed on the current item. */
  let owned: Record<Who, number> = { creator: 0, cohost: 0 };
  let ranked: { item: string | null; placed: Record<Who, number | null> } = { item: null, placed: { creator: null, cohost: null } };

  const refOf = (entry: Record<string, unknown>) => (typeof entry.seq === 'number' ? [`${connectionId}#${entry.seq}`] : []);
  const add = (entry: Omit<LedgerEntry, 'id' | 'at'>, at: number): LedgerEntry => {
    const made = { id: `L${++count}`, at, ...entry };
    kept.push(made);
    // A long show must not grow this without end: the oldest go first (each is in the log and the recording already).
    if (kept.length > LEDGER_KEPT) kept.splice(0, kept.length - LEDGER_KEPT);
    return made;
  };
  const see = (name: unknown) => {
    if (typeof name !== 'string' || !name.trim() || shown.has(name)) return;
    shown.set(name, thingMarks(name));
  };
  /** The item a line is about: one named in it, or the one on the block when it points at "it". */
  const aboutWhat = (text: string): string | null => {
    const lower = text.toLowerCase();
    for (const [name, marks] of shown) if (lower.includes(name.toLowerCase().replace(/^(?:a|an|the)\s+/, '')) || (marks.length && bearsMark(text, marks))) return name;
    return onBlock && POINTS_AT_IT.test(text) ? onBlock : null;
  };
  /** Open claims, the latest first, about this item by this player (or anyone). */
  const claimsOn = (item: string, by?: Who) => kept.filter((e) => e.kind === 'claim' && e.item === item && (!by || e.by === by) && !kept.some((r) => r.resolves === e.id)).reverse();

  const onGame = (entry: Record<string, unknown>, at: number): LedgerEntry[] => {
    const out: LedgerEntry[] = [];
    const refs = refOf(entry);
    see(entry.item);
    if (typeof entry.item === 'string') onBlock = entry.item;
    if (entry.format === 'blind-auction') {
      const lineups = (entry.lineups ?? {}) as Partial<Record<Who, { item: string; price: number }[]>>;
      for (const who of ['creator', 'cohost'] as const) {
        const list = lineups[who] ?? [];
        for (const got of list.slice(owned[who])) {
          see(got.item);
          const choice = add({ kind: 'choice', by: who, observed: `${who === 'creator' ? 'The creator' : 'The cohost'} got ${got.item} for $${got.price}.`, item: got.item, amount: got.price, refs }, at);
          out.push(choice);
          // Every open claim about this item now has its outcome. A buyer who said they did not want it
          // has reversed themselves: evidence for a callback, which is the edit's to use or not.
          for (const claim of claimsOn(got.item)) {
            const turned = claim.by === who && claim.stance === 'against';
            out.push(
              add(
                turned
                  ? { kind: 'reversal', by: who, observed: `${who === 'creator' ? 'The creator' : 'The cohost'} said they did not want ${got.item}, then got it for $${got.price}.`, interpretation: 'A callback: the earlier line against it can be set against the purchase.', item: got.item, amount: got.price, refs: [...claim.refs, ...refs], resolves: claim.id }
                  : { kind: 'resolved', by: claim.by, observed: `The claim ${claim.stance === 'against' ? 'against' : 'for'} ${got.item} met its outcome: ${who === 'creator' ? 'the creator' : 'the cohost'} got it for $${got.price}.`, item: got.item, amount: got.price, refs: [...claim.refs, ...refs], resolves: claim.id },
                at,
              ),
            );
          }
        }
        owned[who] = list.length;
      }
    } else if (entry.format === 'blind-ranking') {
      const placed = (entry.placed ?? {}) as Partial<Record<Who, number | null>>;
      const item = typeof entry.item === 'string' ? entry.item : null;
      if (item !== ranked.item) ranked = { item, placed: { creator: null, cohost: null } };
      for (const who of ['creator', 'cohost'] as const) {
        const rank = placed[who] ?? null;
        if (item && rank !== null && ranked.placed[who] === null) {
          out.push(add({ kind: 'choice', by: who, observed: `${who === 'creator' ? 'The creator' : 'The cohost'} put ${item} at ${rank}.`, item, amount: rank, refs }, at));
        }
        ranked.placed[who] = rank;
      }
    }
    if (entry.phase === 'finished' && !kept.some((e) => e.kind === 'resolved' && e.observed.startsWith('The game finished'))) {
      for (const boast of kept.filter((e) => e.kind === 'claim' && !e.item && !kept.some((r) => r.resolves === e.id))) {
        out.push(add({ kind: 'resolved', by: boast.by, observed: 'The game finished after this boast; the final board says how it went.', refs: [...boast.refs, ...refs], resolves: boast.id }, at));
      }
    }
    return out;
  };

  const onLine = (who: Who, text: string, entry: Record<string, unknown>, at: number): LedgerEntry[] => {
    const refs = refOf(entry);
    if (!text.trim()) return [];
    if (BOAST.test(text)) return [add({ kind: 'claim', by: who, observed: `${who === 'creator' ? 'The creator' : 'The cohost'} said: "${text.trim().slice(0, 140)}"`, stance: 'for', refs }, at)];
    const stance = AGAINST.test(text) ? 'against' : FOR.test(text) ? 'for' : null;
    if (!stance) return [];
    const item = aboutWhat(text);
    if (!item) return [];
    const out: LedgerEntry[] = [];
    const earlier = claimsOn(item, who)[0];
    // A sentence written down twice (a piece of it, then the whole) is one claim, not two.
    if (earlier && earlier.stance === stance && at - earlier.at < 8000) return [];
    const claim = add({ kind: 'claim', by: who, observed: `${who === 'creator' ? 'The creator' : 'The cohost'} said: "${text.trim().slice(0, 140)}"`, item, stance, refs }, at);
    out.push(claim);
    // The same player taking the other side of the same thing is a reversal in words.
    if (earlier && earlier.stance !== stance) {
      out.push(add({ kind: 'reversal', by: who, observed: `${who === 'creator' ? 'The creator' : 'The cohost'} was ${earlier.stance} ${item}, and is now ${stance} it.`, interpretation: 'A change of mind the edit can show side by side.', item, refs: [...earlier.refs, ...refs], resolves: earlier.id }, at));
    }
    return out;
  };

  return {
    observe(entry, at = now()) {
      switch (entry.type) {
        case 'game':
          return onGame(entry, at);
        case 'you-text':
          return typeof entry.text === 'string' ? onLine('creator', entry.text, entry, at) : [];
        case 'text':
          // A line they typed (logged as a command of theirs).
          return entry.from === 'creator' && typeof entry.text === 'string' ? onLine('creator', entry.text, entry, at) : [];
        case 'cohost-said':
          return typeof entry.text === 'string' ? onLine('cohost', entry.text, entry, at) : [];
        case 'laugh':
          return [add({ kind: 'reaction', by: 'cohost', observed: 'The cohost laughed (a recorded laugh was played).', refs: refOf(entry) }, at)];
        default:
          return [];
      }
    },
    entries: () => kept.slice(),
  };
}
