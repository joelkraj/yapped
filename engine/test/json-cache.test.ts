import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { mapLimit, readJsonCached } from '../src/json-cache.js';

/** Small records are read again only when they change, and a missing one is not a broken one. */

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-json-cache-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));

test('a record is read once while it is unchanged, and again when it changes', async () => {
  const file = path.join(root, 'produce.json');
  fs.writeFileSync(file, JSON.stringify({ status: 'working' }));
  const first = await readJsonCached(file);
  const second = await readJsonCached(file);
  assert.deepEqual(first, { state: 'ok', value: { status: 'working' } });
  assert.equal(second, first, 'the same answer, not a fresh read');
  fs.writeFileSync(file, JSON.stringify({ status: 'done', shorts: [] }));
  fs.utimesSync(file, new Date(), new Date(Date.now() + 5_000));
  assert.deepEqual(await readJsonCached(file), { state: 'ok', value: { status: 'done', shorts: [] } });
});

test('missing, broken and picked records', async () => {
  assert.deepEqual(await readJsonCached(path.join(root, 'nope.json')), { state: 'missing' });
  assert.deepEqual(await readJsonCached(path.join(root, 'nope', 'session.json')), { state: 'missing' });
  const broken = path.join(root, 'broken.json');
  fs.writeFileSync(broken, '{ not json');
  assert.deepEqual(await readJsonCached(broken), { state: 'corrupt' });
  assert.deepEqual(await readJsonCached(root), { state: 'unreadable' }, 'a folder is not a record');
  const edit = path.join(root, 'edit.json');
  fs.writeFileSync(edit, JSON.stringify({ title: 'The chef', words: ['a', 'b', 'c'] }));
  assert.deepEqual(await readJsonCached(edit, 'title', (v) => (v as { title: string }).title), { state: 'ok', value: 'The chef' });
  assert.deepEqual(await readJsonCached(edit), { state: 'ok', value: { title: 'The chef', words: ['a', 'b', 'c'] } }, 'each picking is kept apart');
});

test('mapLimit keeps the order and never runs more than its width at once', async () => {
  let running = 0;
  let most = 0;
  const out = await mapLimit([5, 1, 4, 2, 3], 2, async (n) => {
    running++;
    most = Math.max(most, running);
    await new Promise((r) => setTimeout(r, n));
    running--;
    return n * 10;
  });
  assert.deepEqual(out, [50, 10, 40, 20, 30]);
  assert.equal(most, 2);
});
