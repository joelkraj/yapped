import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { batchFrom, keptTypedWords, readTypedWords, stillTyped, typedOn, wordsFor, type Captions } from '../../studio/src/publish-view.js';

/**
 * After a send the review card's caption and title went blank (walkthrough of 2026-12-05, step 13:
 * retrying one destination meant typing them again). The tab is re-mounted when it is left for the
 * Outbox and back, or reloaded, and its typed words lived only in the tab. Words typed and not yet sent
 * now outlive a reload and a tab change; once sent, the card shows the words it went with (the engine's),
 * and words typed before a send made from another tab give way to the newer ones.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const typed: Captions = { caption: 'Gremlin buys a flamethrower', youtubeTitle: 'Build your doomsday bunker', youtubeDescription: '' };
const other: Captions = { caption: 'Joel bids it all', youtubeTitle: 'The last bid', youtubeDescription: '' };
const blank: Captions = { caption: '', youtubeTitle: '', youtubeDescription: '' };

test('the words typed on a card are what it shows, over what the engine last had', () => {
  assert.deepEqual(wordsFor({ key: 's/a', captions: blank }, { 's/a': typedOn(typed, blank) }), typed);
  assert.deepEqual(wordsFor({ key: 's/b', captions: typed }, {}), typed);
});

test('typed words survive a reload (a re-mount of the tab): written and read back, anything broken or old left out', () => {
  const kept = { 's/a': typedOn(typed, blank) };
  const back = readTypedWords(JSON.stringify({ ...kept, 's/bad': { words: { caption: 3 } }, 's/v1': typed }));
  assert.deepEqual(back, kept);
  // Re-mounted on the same card, with nothing sent, the fields show what was typed: not blank.
  assert.deepEqual(wordsFor({ key: 's/a', captions: blank }, back), typed);
  assert.deepEqual(readTypedWords('not json'), {});
  assert.deepEqual(readTypedWords(null), {});
});

test('after a send the card shows the words it went with, so a retry of one destination needs no typing', () => {
  const card = {
    key: 's/a',
    sessionId: 's',
    editId: 'a',
    editorial: { state: 'approved' },
    // What the engine gives the card after the send: the words the last item went with.
    captions: typed,
    targets: [{ destinationId: 'clips.youtube', approvable: true }],
  } as unknown as Parameters<typeof batchFrom>[0][number];
  // Typed on the blank card, sent: the engine's words are the same ones, so the entry is no longer needed.
  const kept = keptTypedWords({ 's/a': typedOn(typed, blank) }, [card]);
  assert.deepEqual(kept, {});
  assert.deepEqual(wordsFor(card, kept), typed);
  assert.deepEqual(batchFrom([card], { 's/a': ['clips.youtube'] }, { 's/a': wordsFor(card, kept) }), [{ sessionId: 's', editId: 'a', captions: typed, destinationIds: ['clips.youtube'] }]);
});

test('words typed here and then sent differently from another tab give way to the newer words', () => {
  // Typed on Publishing, not sent; then the clip is sent from the Review tab with other words.
  const here = { 's/a': typedOn(typed, blank) };
  const card = { key: 's/a', captions: other };
  assert.equal(stillTyped(here['s/a'], other), undefined);
  assert.deepEqual(wordsFor(card, here), other);
  assert.deepEqual(keptTypedWords(here, [card]), {});
  // Typed after that send, they are the newest again.
  assert.deepEqual(wordsFor(card, { 's/a': typedOn(typed, other) }), typed);
});

test('a card gone from the list drops its words; entries naming no card are kept only when asked', () => {
  const all = { 's/a': typedOn(typed, blank), 's/gone': typedOn(typed, blank), 's#clip-1': typedOn(typed, null), 't#clip-1': typedOn(typed, null) };
  assert.deepEqual(Object.keys(keptTypedWords(all, [{ key: 's/a', captions: blank }])), ['s/a']);
  assert.deepEqual(Object.keys(keptTypedWords(all, [{ key: 's/a', captions: blank }], (key) => key.startsWith('s#'))), ['s/a', 's#clip-1']);
});

test('both tabs keep their words through a send and key the Review tab by what is sent, not the clip id', () => {
  const tab = fs.readFileSync(path.join(here, '..', '..', 'studio', 'src', 'Publish.tsx'), 'utf8');
  const send = tab.slice(tab.indexOf('const approve = () =>'), tab.indexOf('const setPaused'));
  assert.doesNotMatch(send, /setWords/);
  assert.match(tab, /sessionStorage\.setItem\(TYPED_WORDS_KEY/);
  assert.match(tab, /keptTypedWords\(typed, r\)/);
  const review = fs.readFileSync(path.join(here, '..', '..', 'studio', 'src', 'review', 'Review.tsx'), 'utf8');
  assert.match(review, /keptTypedWords\(typed, review,/, 'the Review tab prunes its kept words on each load');
  assert.doesNotMatch(review, /\[clip\.entry\.id\]: typedOn|words\[clip\.entry\.id\]|words\[c\.entry\.id\]/, 'segment clip ids repeat across shows');
});
