import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildSystemPrompt, getPersona, slipIn } from '../src/cohost/persona.js';

test('the voice prompt shows no bracketed moment tags, no banned list, and only a few takes', async () => {
  const persona = await getPersona('gremlin');
  for (let i = 0; i < 10; i++) {
    const prompt = buildSystemPrompt(persona, 'A blind auction of Marvel characters.', 'voice', 'blind-auction');
    assert.doesNotMatch(prompt, /^- \[[^\]]+\]/m, 'an example line still starts with a tag');
    assert.doesNotMatch(prompt, /NEVER SAY/);
    assert.doesNotMatch(prompt, /"silence"/i);
    const takes = persona.takes.filter((t) => prompt.includes(`- ${t.topic}:`));
    assert.ok(takes.length >= 1 && takes.length <= 4, `${takes.length} takes in play`);
  }
});

test('takes the show mentions are always in play', async () => {
  const persona = await getPersona('gremlin');
  for (let i = 0; i < 10; i++) {
    assert.match(buildSystemPrompt(persona, 'Rank these: Thor, Hulk, Spider-Man.', 'voice'), /- Thor:/);
  }
});

test('slips are caught: stage directions, apologies and banned phrases, but not ordinary lines', async () => {
  const persona = await getPersona('gremlin');
  assert.equal(slipIn('Silence.', persona)?.kind, 'stage');
  assert.equal(slipIn('Letting go.', persona)?.kind, 'stage');
  assert.equal(slipIn('My mistake. Do I involve cars?', persona), null);
  assert.equal(slipIn("Fine, let's go next.", persona), null);
  assert.equal(slipIn('Well played. You got me.', persona), null);
  assert.equal(slipIn('My apologies for the inconvenience.', persona)?.kind, 'apology');
  assert.equal(slipIn('Great question, honestly.', persona)?.kind, 'banned');
  assert.equal(slipIn('Nope. Am I from space?', persona), null);
  assert.equal(slipIn('Take him. He\'s mid.', persona), null);
  assert.equal(slipIn('Quietly winning over here.', persona), null);
});
