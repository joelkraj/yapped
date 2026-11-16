import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-shorts-'));
const projects = process.env.YAPPED_PROJECTS;
const { checkMediaLink, listShorts, mediaLink } = await import('../src/shorts.js');

const KEY = 'engine-token';
const session = '2026-11-15-18-08-40-f77276';
const editsDir = path.join(projects, session, 'edits');
fs.mkdirSync(path.join(editsDir, 'thanos'), { recursive: true });
fs.writeFileSync(path.join(editsDir, 'thanos.json'), JSON.stringify({ id: 'thanos', title: 'Gremlin says Thanos can fly', layout: 'speaker' }));
fs.writeFileSync(path.join(editsDir, 'thanos', 'speaker.mp4'), 'video');
// An edit that was never rendered is left out.
fs.writeFileSync(path.join(editsDir, 'unrendered.json'), JSON.stringify({ title: 'Not yet' }));
fs.writeFileSync(path.join(projects, session, 'preview.mp4'), 'preview');

const at = (link: string) => new URL(link, 'http://localhost');

test('the list has each rendered Short and the session preview, each with a working link', async () => {
  const shorts = await listShorts(KEY);
  assert.deepEqual(shorts.map((s) => s.kind).sort(), ['preview', 'short']);
  const short = shorts.find((s) => s.kind === 'short')!;
  assert.equal(short.title, 'Gremlin says Thanos can fly');
  assert.equal(checkMediaLink(KEY, at(short.url)), path.join(projects, session, 'edits', 'thanos', 'speaker.mp4'));
});

test('a link only works with the right key, unchanged, and before it runs out', () => {
  const link = mediaLink(KEY, session, 'preview.mp4');
  assert.ok(checkMediaLink(KEY, at(link)));
  assert.equal(checkMediaLink('a-restarted-engine', at(link)), null);
  assert.equal(checkMediaLink(KEY, at(link.replace('preview.mp4', 'tracks/creator-cam.mp4'))), null);
  assert.equal(checkMediaLink(KEY, at(link), Date.now() + 7 * 3600_000), null);
});

test('a signed link cannot reach outside the session folder or a non-video file', () => {
  for (const rel of ['../_devices.json', 'edits/../../x.mp4', 'timeline.json']) {
    assert.equal(checkMediaLink(KEY, at(mediaLink(KEY, session, rel))), null, rel);
  }
});
