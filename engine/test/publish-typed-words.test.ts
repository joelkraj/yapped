import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { batchFrom, keptTypedWords, readTypedWords, wordsFor, type Captions } from '../../studio/src/publish-view.js';

/**
 * After a send the review card's caption and title went blank (walkthrough of 2026-12-05, step 13:
 * retrying one destination meant typing them again). Typed words are now kept through a send, a reload
 * and a tab change, and only a card no longer waiting drops them.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const typed: Captions = { caption: 'Gremlin buys a flamethrower', youtubeTitle: 'Build your doomsday bunker', youtubeDescription: '' };
const blank: Captions = { caption: '', youtubeTitle: '', youtubeDescription: '' };

test('the words typed on a card are what it shows, over what the engine last had', () => {
  assert.deepEqual(wordsFor({ key: 's/a', captions: blank }, { 's/a': typed }), typed);
  assert.deepEqual(wordsFor({ key: 's/b', captions: typed }, {}), typed);
});

test('typed words survive a reload: written and read back, anything broken left out', () => {
  const raw = JSON.stringify({ 's/a': typed, 's/bad': { caption: 3 } });
  assert.deepEqual(readTypedWords(raw), { 's/a': typed });
  assert.deepEqual(readTypedWords('not json'), {});
  assert.deepEqual(readTypedWords(null), {});
});

test('after a send the card is still waiting, so its words stay; a card gone from the list drops them', () => {
  const all = { 's/a': typed, 's/gone': typed };
  assert.deepEqual(keptTypedWords(all, [{ key: 's/a' }]), { 's/a': typed });
});

test('a retry of one destination goes with the kept words, without typing them again', () => {
  const card = {
    key: 's/a',
    sessionId: 's',
    editId: 'a',
    editorial: { state: 'approved' },
    captions: blank,
    targets: [{ destinationId: 'clips.youtube', approvable: true }],
  } as unknown as Parameters<typeof batchFrom>[0][number];
  const kept = keptTypedWords({ 's/a': typed }, [card]);
  assert.deepEqual(batchFrom([card], { 's/a': ['clips.youtube'] }, kept), [{ sessionId: 's', editId: 'a', captions: typed, destinationIds: ['clips.youtube'] }]);
});

test('the Publishing tab clears only the ticks after a send, never the words', () => {
  const tab = fs.readFileSync(path.join(here, '..', '..', 'studio', 'src', 'Publish.tsx'), 'utf8');
  const send = tab.slice(tab.indexOf("const approve = () =>"), tab.indexOf('const setPaused'));
  assert.match(send, /setChosen\(\{\}\)/);
  assert.doesNotMatch(send, /setWords/);
  assert.match(tab, /sessionStorage\.setItem\(TYPED_WORDS_KEY/);
});
