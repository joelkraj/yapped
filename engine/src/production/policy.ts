import type { KnowledgeLevel, Participation, PerformanceMode, PresetId, ProductionPolicy, RevealSelection } from '@yapped/shared';
import { UserError } from '../http-util.js';

/**
 * The three ways a recording can be produced, so nothing has to be set during one.
 *
 * A preset is a label the packaging will rely on: a recording made under "blind challenge" may be
 * titled as two people going in blind, so the label has to be true of the settings under it. That is
 * why an edited policy is checked against its preset, not only field by field.
 */

export const KNOWLEDGE_LEVELS: readonly KnowledgeLevel[] = ['blind', 'outline', 'coached', 'scripted'];
export const REVEALS: readonly RevealSelection[] = ['seeded', 'curated', 'discretionary'];
export const PERFORMANCES: readonly PerformanceMode[] = ['improvised', 'directed', 'beats', 'scripted'];
export const PARTICIPATIONS: readonly Participation[] = ['active', 'occasional', 'listening', 'offstage'];
export const PRESET_IDS: readonly PresetId[] = ['blind-challenge', 'produced-challenge', 'planned-entertainment'];

/** How far a level goes, to compare two of them. */
export const depth = (level: KnowledgeLevel) => KNOWLEDGE_LEVELS.indexOf(level);

/** Bounds on the private cues. A cue is one short line on the monitor: it must be gone before the next can come. */
export const CUE_LIMITS = { minIntervalMs: { least: 10_000, most: 600_000 }, expireMs: { least: 3_000, most: 60_000 } } as const;

export const PRESETS: Readonly<Record<PresetId, ProductionPolicy>> = {
  // The game as it is played today. Cues are for the technical side and the pace only (a slow stretch,
  // a reveal left hanging), never for what to say about an item: both of them go in knowing nothing.
  'blind-challenge': {
    v: 1,
    preset: 'blind-challenge',
    knowledge: { creator: 'blind', cohost: 'blind' },
    reveal: 'seeded',
    performance: 'improvised',
    cues: { on: true, minIntervalMs: 90_000, expireMs: 8_000 },
    participation: 'active',
  },
  // The recommended start. The order is chosen and committed before recording; the creator knows the
  // premise and the shape of the round, never an item; the cohost knows only the rules, as today. A cue
  // at most every 45 seconds, gone after 12, so it never piles up behind an exchange that is working.
  'produced-challenge': {
    v: 1,
    preset: 'produced-challenge',
    knowledge: { creator: 'outline', cohost: 'blind' },
    reveal: 'curated',
    performance: 'directed',
    cues: { on: true, minIntervalMs: 45_000, expireMs: 12_000 },
    participation: 'active',
  },
  // Semi-scripted: both may know the setup and take a position, and there are beats to hit. Not a
  // competition, and the record says so, so it is never packaged as one.
  'planned-entertainment': {
    v: 1,
    preset: 'planned-entertainment',
    knowledge: { creator: 'coached', cohost: 'coached' },
    reveal: 'curated',
    performance: 'beats',
    cues: { on: true, minIntervalMs: 30_000, expireMs: 15_000 },
    participation: 'active',
  },
};

export const PRESET_LABELS: Readonly<Record<PresetId, { name: string; about: string }>> = {
  'blind-challenge': { name: 'Blind challenge', about: 'The game as it is played now: both of you go in blind, the order is dealt from a recorded seed, and cues only help with the technical side and the pace.' },
  'produced-challenge': { name: 'Produced challenge', about: 'The producer plans the premise and commits the order before you start. You get an outline, never an item; the cohost plays blind. Occasional private cues.' },
  'planned-entertainment': { name: 'Planned entertainment', about: 'You and the cohost may know the setup, take a position and play to planned beats. Recorded as planned, so it is never packaged as a blind game.' },
};

/** A copy of a preset's policy, to be changed without touching the preset. */
export function presetPolicy(id: string): ProductionPolicy {
  const preset = PRESETS[id as PresetId];
  if (!preset) throw new UserError(`There is no production preset called "${id}".`);
  return { ...preset, knowledge: { ...preset.knowledge }, cues: { ...preset.cues } };
}

const oneOf = <T>(list: readonly T[], value: unknown): value is T => list.includes(value as T);
const whole = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n);

/**
 * Everything wrong with a policy, in plain words; empty when nothing is. A policy is checked whole:
 * each setting on its own, the settings against each other, and the preset's name against them.
 */
export function policyProblems(policy: unknown): string[] {
  const p = policy as Partial<ProductionPolicy> | null;
  if (!p || typeof p !== 'object') return ['A production policy is missing.'];
  const problems: string[] = [];
  if (p.v !== 1) problems.push('The policy is from an unknown version.');
  if (!oneOf(PRESET_IDS, p.preset)) problems.push(`"${String(p.preset)}" is not a preset.`);
  const knowledge = p.knowledge as Partial<ProductionPolicy['knowledge']> | undefined;
  if (!knowledge || !oneOf(KNOWLEDGE_LEVELS, knowledge.creator) || !oneOf(KNOWLEDGE_LEVELS, knowledge.cohost)) problems.push('Each performer needs a knowledge level: blind, outline, coached or scripted.');
  if (!oneOf(REVEALS, p.reveal)) problems.push('The reveal order is seeded, curated or discretionary.');
  if (!oneOf(PERFORMANCES, p.performance)) problems.push('The performance is improvised, directed, beats or scripted.');
  if (!oneOf(PARTICIPATIONS, p.participation)) problems.push('The cohost takes part as active, occasional, listening or offstage.');
  const cues = p.cues as Partial<ProductionPolicy['cues']> | undefined;
  if (!cues || typeof cues.on !== 'boolean') problems.push('Cues are on or off.');
  else {
    const { minIntervalMs: gap, expireMs: life } = cues;
    if (!whole(gap) || gap < CUE_LIMITS.minIntervalMs.least || gap > CUE_LIMITS.minIntervalMs.most) problems.push(`The time between cues is ${CUE_LIMITS.minIntervalMs.least / 1000} seconds to ${CUE_LIMITS.minIntervalMs.most / 60_000} minutes.`);
    if (!whole(life) || life < CUE_LIMITS.expireMs.least || life > CUE_LIMITS.expireMs.most) problems.push(`A cue lasts ${CUE_LIMITS.expireMs.least / 1000} to ${CUE_LIMITS.expireMs.most / 1000} seconds.`);
    // One cue at a time: a cue still on the monitor when the next is allowed would stack them.
    if (whole(gap) && whole(life) && life >= gap) problems.push('A cue has to be gone before the next one may come: make it last less than the time between cues.');
  }
  if (problems.length) return problems;

  const { creator, cohost } = p.knowledge!;
  const most = Math.max(depth(creator), depth(cohost));
  // The settings against each other.
  if (p.performance === 'scripted' && (creator !== 'scripted' || cohost !== 'scripted')) problems.push('A scripted scene needs both performers to have the script.');
  if (p.performance === 'beats' && most < depth('coached')) problems.push('Planned beats need at least one performer coached on them.');
  if (p.performance === 'improvised' && most >= depth('coached')) problems.push('An improvised competition where a performer has been coached on the items is not a competition: use planned entertainment.');
  // The preset's name against the settings: it is what the packaging will say.
  if (p.preset === 'blind-challenge') {
    if (creator !== 'blind' || cohost !== 'blind') problems.push('A blind challenge keeps both performers blind.');
    if (p.performance !== 'improvised') problems.push('A blind challenge is improvised.');
    if (p.reveal !== 'seeded') problems.push('A blind challenge deals its order from a recorded seed.');
  }
  if (p.preset === 'produced-challenge') {
    if (most > depth('outline')) problems.push('In a produced challenge nobody is told the items: an outline at most. Use planned entertainment for more.');
    if (p.performance !== 'improvised' && p.performance !== 'directed') problems.push('A produced challenge is improvised or directed.');
    if (p.reveal === 'discretionary') problems.push('A produced challenge commits its order before recording.');
  }
  return problems;
}

/** The policy, if it holds together; a UserError naming what does not, if it does not. */
export function checkPolicy(policy: unknown): ProductionPolicy {
  const problems = policyProblems(policy);
  if (problems.length) throw new UserError(`This production policy does not hold together. ${problems.join(' ')}`);
  return policy as ProductionPolicy;
}

/** What a performer may be told: their own level from the policy. */
export const knowledgeOf = (policy: ProductionPolicy, who: 'creator' | 'cohost'): KnowledgeLevel => policy.knowledge[who];

/**
 * What the private cues may be about. In a competition where both are blind they help with the
 * technical side and the pace only ("Let the reaction breathe", "Next item when ready"); anything about
 * the content of the round is for the produced presets.
 */
export const cueScope = (policy: ProductionPolicy): 'pacing' | 'creative' =>
  policy.performance === 'improvised' && policy.knowledge.creator === 'blind' && policy.knowledge.cohost === 'blind' ? 'pacing' : 'creative';

/** Whether the round is played as a real contest, so packaging may say the players went in blind. */
export const isCompetitive = (policy: ProductionPolicy): boolean =>
  (policy.performance === 'improvised' || policy.performance === 'directed') && Math.max(depth(policy.knowledge.creator), depth(policy.knowledge.cohost)) <= depth('outline');

/**
 * Formats that let the producer choose the next item during a round. None of today's games do: each
 * deals its whole order when it starts. A discretionary policy is refused for them rather than quietly
 * played as something else.
 */
export const allowsDiscretionary = (_format: string): boolean => false;
