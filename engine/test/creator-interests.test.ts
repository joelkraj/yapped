import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { interestWeight, learnInterests, matchDeck, mergeLearned, readInterests, saveInterests, seedFromProfile, type InterestFile } from '../src/creator/interests.js';
import { choosePitches, MINIMUM, pitchDay, readPitches } from '../src/production/pitches.js';

const PROFILE = `Joel profile
1. Anime, manga and manhwa
Joel enjoys anime.
Favorite anime:
* Death Note
Watched and familiar franchises:
* One Piece — live-action adaptation
Related areas to explore:
* Power scaling
Do not assume Joel has watched every popular anime.
2. Marvel, superheroes and cinematic universes
Marvel is a particularly high content priority, especially around the release of Avengers: Doomsday.
Relevant subjects include:
* Thor
* Marvel versus DC
Avoid revealing major spoilers without permission.
5. Streamers and online creators
Additional creators and communities to explore for potential interest:
* Dream
6. Basketball and sports culture
Basketball is a confirmed interest.
Explore subjects including:
* LeBron James
Persistent Learning and Memory Instructions
* Not an interest
`;
const AT = '2026-12-09T08:00:00.000Z';
const NOW = Date.parse(AT);
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-interests-'));
const deck = (title: string, items: string[] = [], extra: Record<string, string> = {}) => ({ title, items: items.map((name) => ({ id: name, name })), ...extra }) as never;

test('the profile is read as Joel wrote it: favourites sure, lists probable, explore-lists untried unless the field is his, care kept per field', () => {
  const file = seedFromProfile(PROFILE, AT);
  const row = (t: string) => file.interests.find((r) => r.topic === t)!;
  assert.equal(row('Death Note').kind, 'confirmed');
  assert.equal(row('Death Note').confidence, 0.95);
  assert.equal(row('One Piece').note, 'live-action adaptation');
  assert.equal(row('Power scaling').kind, 'unexplored');
  assert.equal(row('Dream').kind, 'unexplored');
  assert.equal(row('LeBron James').kind, 'inferred', 'basketball is a confirmed field, so its explore-list is his ground');
  assert.equal(row('Thor').boost, 0.2, 'Marvel is raised for a while');
  assert.ok(!file.interests.some((r) => r.topic === 'Not an interest'), 'nothing after the learning instructions');
  assert.deepEqual(file.rules['Marvel, superheroes and cinematic universes'], ['Avoid revealing major spoilers without permission.']);
});

test('a game is matched to an interest by its title or an item by name, never by a common word, and the raised Marvel priority runs out', () => {
  const file = seedFromProfile(PROFILE, AT);
  assert.equal(matchDeck(deck('Build your dream pizza'), file.interests, NOW).length, 0, '"dream" is not Dream the creator');
  assert.equal(matchDeck(deck('Marvel versus DC heroes'), file.interests, NOW)[0]?.row.topic, 'Marvel, superheroes and cinematic universes');
  const thor = matchDeck(deck('Strongest Avengers', ['Thor', 'Hulk']), file.interests, NOW).find((m) => m.row.topic === 'Thor')!;
  assert.equal(thor.sure, 0.7);
  const later = matchDeck(deck('Strongest Avengers', ['Thor']), file.interests, Date.parse('2027-03-01')).find((m) => m.row.topic === 'Thor')!;
  assert.equal(later.sure, 0.5);
  assert.match(interestWeight(matchDeck(deck('Death Note characters'), file.interests, NOW)).reason!, /Death Note.*confirmed/);
});

test('a session counts once per interest, a plain "I love it" confirms, a dislike wins, and one mention of something new is only observed', () => {
  const file: InterfaceFile = seedFromProfile(PROFILE, AT);
  mergeLearned(file, [{ topic: 'LeBron James', kind: 'observed', said: 'argued LeBron over Jordan' }], AT, 's1');
  mergeLearned(file, [{ topic: 'LeBron James', kind: 'observed', said: 'same session read again' }], AT, 's1');
  const lebron = file.interests.find((r) => r.topic === 'LeBron James')!;
  assert.equal(lebron.kind, 'observed');
  assert.equal(lebron.confidence, 0.6);
  mergeLearned(file, [{ topic: 'Thor', kind: 'dislike', said: 'actually I never cared for Thor' }], AT, 's2');
  assert.equal(file.interests.find((r) => r.topic === 'Thor')!.kind, 'dislike');
  assert.equal(interestWeight(matchDeck(deck('Ranking Thor movies'), file.interests, NOW)).score, -3);
  const [fresh] = mergeLearned(file, [{ topic: 'Arcane', kind: 'observed', said: 'asked lots about Arcane' }], AT, 's3');
  assert.equal(fresh!.confidence, 0.4);
  mergeLearned(file, [{ topic: 'Arcane', kind: 'confirmed', said: 'my favourite show' }], AT, 's4');
  assert.equal(fresh!.confidence, 0.9);
});
type InterfaceFile = InterestFile;

test('learning reads only Joel\'s own lines, needs a model, and keeps what the model found', async () => {
  const projects = temp();
  await saveInterests(seedFromProfile(PROFILE, AT), projects);
  const lines = Array.from({ length: 14 }, (_, i) => (i % 2 ? `GREMLIN: line ${i}` : `JOEL: I have watched every Death Note episode twice ${i}`));
  let heard = '';
  const changed = await learnInterests(lines, 'Joel', 'sess-1', AT, {
    projects,
    ask: async (_system, user) => {
      heard = user;
      return '{"interests":[{"topic":"Death Note","kind":"confirmed","said":"watched it twice"}]}';
    },
  });
  assert.match(heard, /Interests on file: .*Death Note/);
  assert.equal(changed[0]?.topic, 'Death Note');
  assert.equal((await readInterests(projects))!.interests.find((r) => r.topic === 'Death Note')!.evidence.at(-1)!.said, 'watched it twice');
  assert.deepEqual(await learnInterests(lines.filter((l) => l.startsWith('GREMLIN')), 'Joel', 'sess-2', AT, { projects, ask: async () => '{}' }), [], 'too little said by Joel');
});

test('the morning pitch: liked ones are written, fewer than four liked brings more pitches without repeats, and picks go into the memory', async () => {
  const projects = temp();
  await saveInterests(seedFromProfile(PROFILE, AT), projects);
  let round = 0;
  const asked: string[] = [];
  const ask = async (_s: string, user: string) => {
    asked.push(user);
    round += 1;
    const ideas = Array.from({ length: 20 }, (_, i) => ({ format: 'blind-ranking', theme: `Theme ${round}-${i}`, why: 'people fight about it', ...(i === 0 ? { interest: 'Death Note' } : {}) }));
    return JSON.stringify({ ideas: [...ideas, { format: 'blind-ranking', theme: 'Theme 1-0', why: 'a repeat' }] });
  };
  const deps = { projects, ask, now: NOW, trends: [], decks: [] };
  const first = await pitchDay('2026-12-09', deps);
  assert.equal(first.pitches.length, 20);
  assert.match(asked[0]!, /WHAT THE CREATOR IS INTO:[\s\S]*Death Note/);
  const built: string[] = [];
  const liked = [first.pitches[0]!.id, first.pitches[1]!.id];
  const chosen = await choosePitches('2026-12-09', { liked, passed: first.pitches.slice(2).map((p) => p.id) }, { ...deps, wait: true, build: async (p) => (built.push(p.theme), { id: `deck-${p.theme}` }), afterBuild: async () => undefined });
  assert.ok(MINIMUM > 2);
  assert.equal(chosen.pitches.filter((p) => p.state === 'open').length, 10, 'two liked of four: ten more pitched');
  assert.match(asked[1]!, /Already pitched today[\s\S]*Theme 1-5/);
  assert.match(asked[1]!, /picked: Theme 1-0/);
  assert.match(asked[1]!, /passed: Theme 1-5/);
  const after = (await readPitches('2026-12-09', projects))!;
  assert.deepEqual(after.pitches.filter((p) => p.state === 'built').map((p) => p.deckId).sort(), ['deck-Theme 1-0', 'deck-Theme 1-1']);
  assert.ok(built.length >= 2 && new Set(built).size === built.length, 'each pick written once');
  const memory = (await readInterests(projects))!;
  assert.match(memory.interests.find((r) => r.topic === 'Death Note')!.evidence.at(-1)!.said, /Picked the pitch "Theme 1-0"/);
});
