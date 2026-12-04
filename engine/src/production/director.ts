import type { Deck, DirectorCue, EditorialMarker, GameState, KnowledgeLevel, Opportunity, ProductionBrief, ProductionPolicy, Proposal } from '@yapped/shared';
import type { LedgerEntry } from './ledger.js';
import { cueScope } from './policy.js';

/**
 * The creative producer during a round (brief 4.3, 4.4). It watches the board and the editorial ledger
 * and offers the brief's planned opportunities when, and only when, their triggers are actually
 * observed. It decides by plain rules, the same way every time: no model is asked whether a trigger
 * happened. It only ever proposes (a private cue for the creator, context for the cohost, a marker for
 * the edit), each stamped with where and when it holds; the session (production/direction.ts) checks
 * every proposal on receipt and again just before it acts, and may drop it.
 */

export interface DirectorContext {
  brief: ProductionBrief;
  policy: ProductionPolicy;
  deck: Deck;
  showId: string;
  segmentId: string;
  /** The session's revision now (the board's and the show's own overrides together). */
  revision(): number;
  state(): GameState | null;
  /** How long nobody has been talking, in ms (Set.quietFor). */
  quietFor(): number;
  now(): number;
  /** The log reference of an entry: `<connectionId>#<seq>`. */
  ref(entry: Record<string, unknown>): string | null;
}

export interface Director {
  /** A log entry went in, with what the ledger made of it. */
  observe(entry: Record<string, unknown>, added: LedgerEntry[]): Proposal[];
  /** Looked at about once a second, for what is about time (a long quiet). */
  tick(): Proposal[];
  /** The creator asked for a suggestion now. */
  request(ledger: LedgerEntry[]): Proposal[];
}

/** How long context for the cohost, and a marker, stay worth acting on. */
const CONTEXT_LIVES_MS = 20_000;
const MARK_LIVES_MS = 60_000;
/** Two claims on the same thing this close together, on opposite sides, are a disagreement. */
const DISAGREE_WITHIN_MS = 120_000;
/** Ranks this far apart on the same thing are a disagreement. */
const RANKS_APART = 2;

/** The phase on the board, for stamping. */
const phaseOf = (state: GameState | null) => (state as { phase?: string } | null)?.phase;
const currentId = (state: GameState | null) => (state as { current?: { id?: string } | null } | null)?.current?.id ?? null;

export function createDirector(ctx: DirectorContext): Director {
  let made = 0;
  const fired = new Set<string>();
  /** A quiet stretch may be offered again, once the board has moved on since. */
  const quietAt = new Map<string, number>();
  const creative = cueScope(ctx.policy) === 'creative';

  const stamp = (recipient: Proposal['recipient'], knowledge: KnowledgeLevel, because: string[], priority: Proposal['priority'], lives: number, action: (id: string, at: number, until: number) => Proposal['action']): Proposal => {
    const at = ctx.now();
    const id = `p${++made}`;
    const phase = phaseOf(ctx.state());
    return {
      id,
      showId: ctx.showId,
      segmentId: ctx.segmentId,
      revision: ctx.revision(),
      because,
      recipient,
      priority,
      createdAt: at,
      expiresAt: at + lives,
      ...(phase ? { phase } : {}),
      knowledge,
      action: action(id, at, at + lives),
    };
  };

  const cue = (text: string, because: string[], opts: { context?: string; requested?: boolean } = {}): Proposal =>
    stamp('creator', ctx.policy.knowledge.creator, because, opts.requested ? 'high' : 'normal', ctx.policy.cues.expireMs, (id, at, until) => {
      const made: DirectorCue = { id, showId: ctx.showId, segmentId: ctx.segmentId, revision: ctx.revision(), text, createdAt: at, expiresAt: until, because, ...(opts.context ? { context: opts.context } : {}), ...(opts.requested ? { requested: true } : {}) };
      return { kind: 'cue', cue: made };
    });

  /** Everything an opportunity offers, now that its trigger has been seen. */
  const offer = (opportunity: Opportunity, because: string[], observed: string): Proposal[] => {
    const out: Proposal[] = [];
    if (opportunity.cue && ctx.policy.cues.on) out.push(cue(opportunity.cue, because, { context: opportunity.why }));
    if (opportunity.cohost) out.push(stamp('cohost', ctx.policy.knowledge.cohost, because, 'normal', CONTEXT_LIVES_MS, () => ({ kind: 'cohost-context', text: opportunity.cohost! })));
    // The edit hears about every observed opportunity, whether or not anyone was cued.
    out.push(
      stamp('editor', 'scripted', because, 'low', MARK_LIVES_MS, (id, at) => {
        const marker: EditorialMarker = { id: `m-${id}`, kind: 'producer', at, by: 'producer', note: `${opportunity.id}: ${observed}. ${opportunity.why}` };
        return { kind: 'mark', marker };
      }),
    );
    return out;
  };

  const fire = (opportunity: Opportunity, because: string[], observed: string): Proposal[] => {
    if (fired.has(opportunity.id)) return [];
    fired.add(opportunity.id);
    return offer(opportunity, because, observed);
  };

  /** Whether this claim and an earlier one by the other player take opposite sides of the same thing. */
  const opposes = (claim: LedgerEntry, ledger: LedgerEntry[]) =>
    ledger.find((other) => other.kind === 'claim' && other.item && other.item === claim.item && other.by && other.by !== claim.by && other.stance && other.stance !== claim.stance && claim.at - other.at <= DISAGREE_WITHIN_MS);

  const seen: LedgerEntry[] = [];

  return {
    observe(entry, added) {
      const out: Proposal[] = [];
      const state = ctx.state();
      const here = ctx.ref(entry);
      for (const opportunity of ctx.brief.opportunities) {
        const when = opportunity.when;
        if (fired.has(opportunity.id) && when.kind !== 'quiet') continue;
        switch (when.kind) {
          case 'spend-over':
            for (const got of added) {
              if (got.kind === 'choice' && got.amount !== undefined && got.amount >= when.amount && (when.player === 'either' || when.player === got.by) && (state?.format ?? ctx.deck.format) === 'blind-auction') {
                out.push(...fire(opportunity, got.refs, `${got.by} paid $${got.amount}`));
              }
            }
            break;
          case 'claim-contradicted':
            for (const turned of added) if (turned.kind === 'reversal') out.push(...fire(opportunity, turned.refs, 'a claim was contradicted'));
            break;
          case 'disagreement':
            for (const claim of added) {
              if (claim.kind === 'claim' && claim.item) {
                const other = opposes(claim, seen);
                if (other) out.push(...fire(opportunity, [...other.refs, ...claim.refs], 'they took opposite sides'));
              }
              if (claim.kind === 'choice' && ctx.deck.format === 'blind-ranking' && claim.item && claim.amount !== undefined) {
                const other = seen.find((one) => one.kind === 'choice' && one.item === claim.item && one.by !== claim.by && one.amount !== undefined);
                if (other && Math.abs(other.amount! - claim.amount) >= RANKS_APART) out.push(...fire(opportunity, [...other.refs, ...claim.refs], `ranks ${other.amount} and ${claim.amount}`));
              }
            }
            break;
          case 'item':
            if (entry.type === 'game' && currentId(state) === when.itemId && here) out.push(...fire(opportunity, [here], 'the item came up'));
            break;
          case 'phase':
            if (entry.type === 'game' && phaseOf(state) === when.phase && here) out.push(...fire(opportunity, [here], `the game reached ${when.phase}`));
            break;
          case 'quiet':
            break;
        }
      }
      seen.push(...added);
      return out;
    },
    tick() {
      const out: Proposal[] = [];
      const phase = phaseOf(ctx.state());
      // Only while a round is being played: not before it starts, and not once it is over.
      if (!phase || phase === 'intro' || phase === 'finished') return out;
      for (const opportunity of ctx.brief.opportunities) {
        if (opportunity.when.kind !== 'quiet') continue;
        const quiet = ctx.quietFor();
        if (quiet < opportunity.when.ms) continue;
        const revision = ctx.revision();
        if (quietAt.get(opportunity.id) === revision) continue;
        quietAt.set(opportunity.id, revision);
        fired.add(opportunity.id);
        out.push(...offer(opportunity, [], `${Math.round(quiet / 1000)} s of quiet`));
      }
      return out;
    },
    request(ledger) {
      // What the creator asked for: the cue that fits what has just happened, within their knowledge.
      // It names nothing: the planned cues were checked when the brief was made, and these are generic.
      const now = ctx.now();
      const phase = phaseOf(ctx.state());
      const latest = [...ledger].reverse().find((entry) => now - entry.at <= 120_000 && (entry.kind === 'reversal' || entry.kind === 'choice'));
      const finish = ctx.brief.opportunities.find((o) => o.when.kind === 'phase' && o.when.phase === 'finished' && o.cue);
      let text: string;
      if (!creative) text = phase === 'finished' ? 'Land the ending cleanly' : 'Let the reaction breathe';
      else if (phase === 'finished' && finish?.cue) text = finish.cue;
      else if (latest?.kind === 'reversal') text = 'Compare his earlier claim';
      else if (latest?.kind === 'choice' && latest.by === 'cohost') text = ctx.deck.format === 'blind-ranking' ? 'Make him defend that rank' : 'Make him defend that purchase';
      else if (latest?.kind === 'choice' && latest.by === 'creator') text = 'Explain your choice';
      else text = 'Ask what he is thinking';
      return [cue(text, latest ? latest.refs : [], { requested: true })];
    },
  };
}
