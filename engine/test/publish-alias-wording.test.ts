import assert from 'node:assert/strict';
import { test } from 'node:test';
import { targetNote } from '../../studio/src/publish-view.js';

/**
 * The Alias row read "already remotely-scheduled · through Alias", as if Alias had scheduled a copy of its
 * own (walkthrough of 2026-12-05). Its account is Main's YouTube, and the state is Main's post.
 */

const known = [
  { id: 'main', name: 'Main' },
  { id: 'alias', name: 'Alias' },
];

test("a destination behind another's account says whose it is and that it will not get a second copy", () => {
  const alias = { profileId: 'alias', profileName: 'Alias', other: true, sameAccountAs: 'main.youtube', existing: 'remotely-scheduled' as const };
  const note = targetNote(alias, known);
  assert.equal(note, 'through "Alias" · the same account as "Main" on YouTube, which is already getting it (remotely-scheduled): this one will not get a second copy');
  assert.doesNotMatch(note, /^already/);
  assert.match(targetNote({ ...alias, existing: 'published' as const }, known), /"Main" on YouTube, which already has it: this one will not get a second copy/);
  // Two boxes on the card behind one account, nothing sent yet.
  assert.equal(targetNote({ ...alias, existing: undefined }, known), 'through "Alias" · the same account as "Main" on YouTube: this one will not get a second copy');
});

test("a destination's own post is still said as its own", () => {
  assert.equal(targetNote({ profileId: 'main', profileName: 'Main', existing: 'remotely-scheduled' as const }, known), 'already remotely-scheduled');
  assert.equal(targetNote({ profileId: 'clips', profileName: 'Clips', other: true, existing: 'remotely-scheduled' as const }, known), 'already remotely-scheduled · through "Clips"');
  assert.equal(targetNote({ profileId: 'main' }, known), '');
});
