import { randomBytes } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Deck, DeckCheck, OrderProvenance, ProductionBrief, ProductionPolicy } from '@yapped/shared';
import type { GameOptions } from '../game/game.js';
import { decksDir, redactChecks } from '../game/decks.js';
import { UserError } from '../http-util.js';
import { briefChecks, loadBrief, plainBrief, saveBrief } from './brief.js';
import { mayKnowItems, withinKnowledge } from './knowledge.js';
import { newSeed, orderOptions, seededOrder } from './order.js';
import { checkPolicy } from './policy.js';

/**
 * A live session made under a production: `?brief=<id>` (a brief made beforehand) or `?preset=<id>` (a
 * plain brief made on the spot from the deck), alongside `?deck=`. A session with neither is an
 * ordinary one and plays exactly as before.
 *
 * At the start this settles the order (a seeded deal drawn now, or a curated order committed now if it
 * was not already), refuses a deck with a problem that blocks recording, and works out what each
 * performer is told. When the camera starts, production.json goes into the project folder: the policy,
 * the brief as it was used, where the order came from, and what each performer was actually briefed,
 * so the packaging can describe the experience truthfully.
 */
export interface SessionProduction {
  policy: ProductionPolicy;
  brief: ProductionBrief;
  order: OrderProvenance;
  /** Spread into the game's options. */
  options: Pick<GameOptions, 'production' | 'order' | 'dice'>;
  /** Added to the cohost's setup after the game's rules: its briefing, or nothing for a blind cohost. */
  cohostSetup: string;
  /** The session log's entry for it. */
  entry: Record<string, unknown>;
  /** Write production.json into the project the session is recorded into. */
  record(projectDir: string, startedAtEpochMs: number): Promise<void>;
}

export interface ProductionDeps {
  load?: (id: string) => Promise<ProductionBrief>;
  save?: (brief: ProductionBrief) => Promise<unknown>;
  seed?: () => string;
  now?: () => number;
  pictureExists?: (rel: string) => boolean;
  /** When the deck's file was written, for stale facts. */
  writtenAt?: (deck: Deck) => Promise<number | undefined>;
}

const deckWrittenAt = async (deck: Deck) => (await fsp.stat(path.join(decksDir, `${deck.id}.json`)).catch(() => null))?.mtimeMs;

/** The production a live session was opened with, or null for an ordinary session. Throws a UserError the studio can show. */
export async function sessionProduction(url: URL, deck: Deck, who: { persona: string; channel?: string }, deps: ProductionDeps = {}): Promise<SessionProduction | null> {
  const briefId = url.searchParams.get('brief')?.trim() || null;
  const presetId = url.searchParams.get('preset')?.trim() || null;
  if (!briefId && !presetId) return null;
  const now = (deps.now ?? Date.now)();
  const writtenAt = await (deps.writtenAt ?? deckWrittenAt)(deck);

  let brief: ProductionBrief;
  if (briefId) {
    brief = await (deps.load ?? loadBrief)(briefId);
    if (brief.deckId !== deck.id) throw new UserError('That brief was made for another game. Choose its deck, or make a brief for this one.');
    if (presetId && presetId !== brief.policy.preset) throw new UserError(`That brief is a ${brief.policy.preset.replace(/-/g, ' ')}, not a ${presetId.replace(/-/g, ' ')}.`);
  } else {
    // A preset on its own: the plain producer's brief, kept like any other (below, once it is known to
    // start) so the record can point at it.
    brief = plainBrief({ deck, preset: presetId!, cohost: who.persona, ...(who.channel ? { profileId: who.channel } : {}), writtenAt, pictureExists: deps.pictureExists, now });
  }
  const policy = checkPolicy(brief.policy);

  let order: OrderProvenance;
  if (policy.reveal === 'seeded') {
    // A brief may pin its seed (a retake of the same deal); otherwise a fresh one, so nobody has seen this deal.
    order = seededOrder(deck, brief.order.seed ?? (deps.seed ?? newSeed)(), deps.pictureExists);
  } else if (policy.reveal === 'curated') {
    if (!brief.order.ids.length) throw new UserError('This brief has no order to commit. Make the brief again.');
    // Committed now if it was not before: still before recording, and the time says so.
    order = { source: 'curated', ids: brief.order.ids, committedAt: brief.order.committedAt ?? new Date(now).toISOString() };
  } else {
    throw new UserError('This game deals its whole order when it starts: the producer cannot pick items during it.');
  }

  // (Who Am I deals more cards played together than a turn at a time: the checks count what this session deals.)
  const style = url.searchParams.get('who');
  const whoStyle = style === 'together' || style === 'turns' ? style : undefined;
  const checks: DeckCheck[] = briefChecks(deck, order, { writtenAt, pictureExists: deps.pictureExists, now, ...(whoStyle ? { whoStyle } : {}) });
  const blocks = checks.filter((check) => check.severity === 'block');
  if (blocks.length) {
    // Shown to the creator: they must not learn the items from the reason it will not start.
    const shown = mayKnowItems(policy.knowledge.creator) ? blocks : redactChecks(blocks);
    throw new UserError(`This game has ${blocks.length === 1 ? 'a problem' : 'problems'} to fix before a produced recording: ${shown.map((check) => check.message).join(' ')}`);
  }

  if (!briefId) await (deps.save ?? saveBrief)(brief);

  // Checked again here, against the policy it is played under: a brief is a file, and a file can be
  // changed by hand after the producer checked it.
  const briefed = { creator: withinKnowledge(brief.briefing.creator, deck, policy.knowledge.creator), cohost: withinKnowledge(brief.briefing.cohost, deck, policy.knowledge.cohost) };
  const used: ProductionBrief = { ...brief, policy, order, checks };
  const entry = {
    type: 'production',
    preset: policy.preset,
    briefId: brief.id,
    madeBy: brief.madeBy,
    knowledge: policy.knowledge,
    reveal: policy.reveal,
    performance: policy.performance,
    cues: policy.cues,
    participation: policy.participation,
    order,
    briefed,
    checks: { warn: checks.filter((c) => c.severity === 'warn').length, info: checks.filter((c) => c.severity === 'info').length },
  };
  return {
    policy,
    brief: used,
    order,
    options: orderOptions(policy, order),
    cohostSetup: briefed.cohost ? `\n\n${briefed.cohost}` : '',
    entry,
    async record(projectDir, startedAtEpochMs) {
      const record = {
        v: 1,
        preset: policy.preset,
        policy,
        briefId: brief.id,
        deckId: deck.id,
        order,
        // A curated order has to have been fixed before the camera started, or it is not a committed order.
        committedBeforeRecording: order.committedAt ? Date.parse(order.committedAt) <= startedAtEpochMs : null,
        recordingStartedAt: new Date(startedAtEpochMs).toISOString(),
        briefed: { ...briefed, cohostAlsoHad: "the game's own rules" },
        brief: used,
      };
      const file = path.join(projectDir, 'production.json');
      const part = `${file}.${randomBytes(3).toString('hex')}.part`;
      await fsp.writeFile(part, JSON.stringify(record, null, 2));
      await fsp.rename(part, file);
    },
  };
}
