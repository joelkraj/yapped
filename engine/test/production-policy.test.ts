import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ProductionPolicy } from '@yapped/shared';
import { checkPolicy, cueScope, isCompetitive, policyProblems, PRESET_IDS, presetPolicy, PRESETS } from '../src/production/policy.js';

const edited = (id: string, change: (policy: ProductionPolicy) => void) => {
  const policy = presetPolicy(id);
  change(policy);
  return policy;
};

test('each preset is a policy that holds together, and says what the brief asked of it', () => {
  for (const id of PRESET_IDS) assert.deepEqual(policyProblems(PRESETS[id]), [], id);
  const blind = PRESETS['blind-challenge'];
  assert.deepEqual(blind.knowledge, { creator: 'blind', cohost: 'blind' });
  assert.equal(blind.reveal, 'seeded');
  assert.equal(blind.performance, 'improvised');
  // Cues help with the technical side and the pace only, in a game both go into blind.
  assert.equal(cueScope(blind), 'pacing');

  const produced = PRESETS['produced-challenge'];
  assert.deepEqual(produced.knowledge, { creator: 'outline', cohost: 'blind' });
  assert.equal(produced.reveal, 'curated');
  assert.equal(produced.cues.on, true);
  assert.ok(produced.cues.minIntervalMs >= 30_000, 'a sane gap between cues');
  assert.ok(produced.cues.expireMs < produced.cues.minIntervalMs, 'a cue is gone before the next may come');
  assert.equal(cueScope(produced), 'creative');
  assert.equal(isCompetitive(produced), true);

  const planned = PRESETS['planned-entertainment'];
  assert.equal(planned.performance, 'beats');
  assert.ok(['coached', 'scripted'].includes(planned.knowledge.creator));
  // It is never packaged as a contest.
  assert.equal(isCompetitive(planned), false);
});

test('a preset handed out is a copy: changing it leaves the preset as it was', () => {
  const policy = presetPolicy('produced-challenge');
  policy.cues.minIntervalMs = 11_000;
  policy.knowledge.creator = 'blind';
  assert.equal(PRESETS['produced-challenge'].cues.minIntervalMs, 45_000);
  assert.equal(PRESETS['produced-challenge'].knowledge.creator, 'outline');
  assert.throws(() => presetPolicy('reality-show'), /no production preset called "reality-show"/);
});

test('settings that contradict each other, or the preset\'s name, are refused in plain words', () => {
  // A "blind challenge" where the creator was told the items is not one: the packaging would lie.
  assert.match(policyProblems(edited('blind-challenge', (p) => (p.knowledge.creator = 'outline'))).join(' '), /keeps both performers blind/);
  assert.match(policyProblems(edited('blind-challenge', (p) => (p.reveal = 'curated'))).join(' '), /recorded seed/);
  assert.match(policyProblems(edited('produced-challenge', (p) => (p.knowledge.creator = 'coached'))).join(' '), /nobody is told the items|not a competition/);
  assert.match(policyProblems(edited('produced-challenge', (p) => (p.reveal = 'discretionary'))).join(' '), /commits its order before recording/);
  assert.match(policyProblems(edited('planned-entertainment', (p) => (p.performance = 'scripted'))).join(' '), /both performers to have the script/);
  assert.match(policyProblems(edited('planned-entertainment', (p) => ((p.knowledge.creator = 'outline'), (p.knowledge.cohost = 'blind')))).join(' '), /at least one performer coached/);
  // Cues that would stack, or come too often to be anything but noise.
  assert.match(policyProblems(edited('produced-challenge', (p) => (p.cues.expireMs = 50_000))).join(' '), /gone before the next one/);
  assert.match(policyProblems(edited('produced-challenge', (p) => (p.cues.minIntervalMs = 2_000))).join(' '), /time between cues/);
  assert.match(policyProblems(edited('produced-challenge', (p) => (p.cues.expireMs = 500))).join(' '), /A cue lasts/);
  // Unknown values, and nothing at all.
  assert.match(policyProblems({ ...PRESETS['blind-challenge'], reveal: 'random' }).join(' '), /seeded, curated or discretionary/);
  assert.match(policyProblems({ ...PRESETS['blind-challenge'], preset: 'late-night' }).join(' '), /not a preset/);
  assert.deepEqual(policyProblems(null), ['A production policy is missing.']);
  assert.throws(() => checkPolicy(edited('blind-challenge', (p) => (p.performance = 'beats'))), /does not hold together/);
  // A change that keeps the label true is fine.
  assert.deepEqual(policyProblems(edited('produced-challenge', (p) => ((p.cues.on = false), (p.performance = 'improvised')))), []);
});
