import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { GameItem } from '@yapped/shared';
import { findPops } from '../src/render/autoedit.js';
import { picturePath } from '../src/game/pictures.js';
import type { Word } from '../src/render/words.js';

const items: GameItem[] = [
  { id: 'captain-america', name: 'Captain America', aliases: ['Cap', 'Steve Rogers'], picture: 'who-marvel/captain-america.jpg' },
  { id: 'captain-marvel', name: 'Captain Marvel', picture: 'who-marvel/captain-marvel.jpg' },
  { id: 'spider-man', name: 'Spider-Man', aliases: ['Spidey'], picture: 'who-marvel/spider-man.jpg' },
  { id: 'thanos', name: 'Thanos', picture: 'who-marvel/thanos.jpg' },
];
let t = 0;
const say = (text: string, speaker: Word['speaker'] = 'creator'): Word[] =>
  text.split(' ').map((word) => {
    t += 0.3;
    return { text: word, startSec: t, endSec: t + 0.25, speaker };
  });

test('a name pops its picture when it starts, however it is spelled or split', () => {
  t = 0;
  const words = [...say('Am I Captain America?'), ...say('nope', 'cohost'), ...say('wait'), ...say('so'), ...say('so'), ...say('am I spider man then')];
  const pops = findPops(words, items);
  assert.deepEqual(pops.map((pop) => pop.name), ['Captain America', 'Spider-Man']);
  assert.equal(pops[0]!.atSec, words[2]!.startSec);
});

test('the longest name wins, and "Captain" alone is nothing', () => {
  t = 0;
  assert.deepEqual(findPops(say('Captain Marvel for sure'), items).map((pop) => pop.name), ['Captain Marvel']);
  t = 0;
  assert.deepEqual(findPops(say('yes captain'), items), []);
});

test('the same thing named again soon does not pop again', () => {
  t = 0;
  assert.equal(findPops([...say('Thanos Thanos'), ...say('is it Thanos')], items).length, 1);
});

test('a picture path cannot leave the pictures folder', () => {
  assert.ok(picturePath('who-marvel/thor.jpg'));
  for (const bad of ['../x.jpg', 'who-marvel/../../x.jpg', 'who-marvel/thor.png', 'a/b/c.jpg', '']) assert.equal(picturePath(bad), null, bad);
});
