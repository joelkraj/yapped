import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { Deck, PreflightItem, ProductionBrief } from '@yapped/shared';

/**
 * The check before recording (brief section 5.3): every item says what it actually saw and, when it is
 * not fine, what to do about it; nothing that was not looked at is called fine. All of it on stand-ins:
 * the devices are what the studio posts, and the disk, the sessions and the profiles are given.
 */
process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-preflight-'));
const { BYTES_PER_MINUTE, DISK_FLOOR_BYTES, preflight } = await import('../src/production/preflight.js');
const { plainBrief } = await import('../src/production/brief.js');
const { decksDir } = await import('../src/game/decks.js');
type PreflightDeps = import('../src/production/preflight.js').PreflightDeps;

const NOW = Date.parse('2026-12-04T12:00:00Z');
const realDeck = (id: string): Deck => JSON.parse(fs.readFileSync(path.join(decksDir, `${id}.json`), 'utf8')) as Deck;
const GB = 1024 ** 3;

function deps(over: Partial<PreflightDeps> = {}, briefs: Record<string, ProductionBrief> = {}): PreflightDeps {
  return {
    freeBytes: async () => 500 * GB,
    liveOpen: () => 0,
    maxLive: 2,
    channels: async () => [
      { id: 'main', name: 'Main', persona: 'gremlin', posting: {} },
      { id: 'second', name: 'Second show', persona: 'other', posting: {} },
    ],
    channelProblems: async () => [],
    models: () => [
      { id: 'gemini', label: 'Gemini Live', ready: true },
      { id: 'grok', label: 'Grok', ready: false, needs: 'XAI_API_KEY' },
    ],
    readerReady: () => true,
    loadBrief: async (id) => {
      const brief = briefs[id];
      if (!brief) throw new Error('Unknown brief.');
      return brief;
    },
    getDeck: async (id) => realDeck(id),
    deckWrittenAt: async () => NOW,
    whyNotStudio: () => null,
    pictureExists: () => true,
    now: () => NOW,
    ...over,
  };
}
const devices = {
  camera: { label: 'Logitech BRIO (046d:085e)', groupId: 'cam', width: 1920, height: 1080, frameRate: 30 },
  mic: { label: 'Shure MV7 (14ed:1012)', groupId: 'mic', sampleRate: 48_000 },
  output: { label: 'Headphones (Realtek)', latencyMs: 42, tested: true },
};
const item = (items: PreflightItem[], id: string) => items.find((i) => i.id === id)!;

test('with everything working, each item is fine and says what it saw, by the devices\' own names', async () => {
  const report = await preflight({ devices, model: 'gemini', persona: 'gremlin', profileId: 'main', deckId: 'draft-bunker' }, deps());
  assert.equal(report.at, new Date(NOW).toISOString());
  for (const id of ['camera', 'mic', 'voice', 'disk', 'studio', 'production', 'deck', 'layout', 'profile']) assert.ok(report.items.some((i) => i.id === id), id);
  assert.ok(report.items.every((i) => i.state === 'ok' || i.state === 'warn'), JSON.stringify(report.items.filter((i) => i.state !== 'ok')));
  assert.equal(item(report.items, 'camera').detail, 'Logitech BRIO (046d:085e) at 1920x1080, 30 fps.');
  assert.match(item(report.items, 'mic').detail, /^Shure MV7 \(14ed:1012\), 48 kHz\.$/);
  assert.match(item(report.items, 'voice').detail, /Gemini Live\. Headphones \(Realtek\), 42 ms behind/);
  assert.equal(item(report.items, 'voice').state, 'ok');
  assert.equal(item(report.items, 'production').detail, 'An ordinary session: no preset, no brief, played as always.');
  assert.equal(item(report.items, 'profile').state, 'ok');
});

test('a missing camera or microphone fails with a fix; the webcam\'s own microphone and a soft camera warn', async () => {
  const none = await preflight({ model: 'gemini', profileId: 'main' }, deps());
  assert.equal(item(none.items, 'camera').state, 'fail');
  assert.match(item(none.items, 'camera').fix!, /Choose a camera/);
  assert.equal(item(none.items, 'mic').state, 'fail');
  // Nobody played the test sound: the output is not called fine, because nobody heard it.
  assert.equal(item(none.items, 'voice').state, 'warn');
  const webcam = await preflight({ devices: { camera: { ...devices.camera, height: 480, width: 640 }, mic: { label: 'Microphone (BRIO)', groupId: 'cam' }, output: devices.output }, model: 'gemini', profileId: 'main' }, deps());
  assert.equal(item(webcam.items, 'camera').state, 'warn');
  assert.match(item(webcam.items, 'camera').fix!, /below 720p/);
  assert.equal(item(webcam.items, 'mic').state, 'warn');
  assert.match(item(webcam.items, 'mic').fix!, /camera's own microphone/);
  // A cohost voice with no key fails, and says which key.
  const grok = await preflight({ devices, model: 'grok', profileId: 'main' }, deps());
  assert.equal(item(grok.items, 'voice').state, 'fail');
  assert.match(item(grok.items, 'voice').fix!, /XAI_API_KEY/);
});

test('the disk reserve is the recording\'s size and a floor: too little fails, little warns, unreadable is unknown', async () => {
  const need = 30 * BYTES_PER_MINUTE + DISK_FLOOR_BYTES;
  const short = await preflight({ devices, model: 'gemini', profileId: 'main' }, deps({ freeBytes: async () => need - 1 }));
  assert.equal(item(short.items, 'disk').state, 'fail');
  assert.match(item(short.items, 'disk').fix!, /never delete the originals/);
  const tight = await preflight({ devices, model: 'gemini', profileId: 'main' }, deps({ freeBytes: async () => need + 1 }));
  assert.equal(item(tight.items, 'disk').state, 'warn');
  const unread = await preflight({ devices, model: 'gemini', profileId: 'main' }, deps({ freeBytes: async () => Promise.reject(new Error('EIO')) }));
  assert.equal(item(unread.items, 'disk').state, 'unknown');
  // Two hours: about 9.4 GB of recording and the 5 GB floor do not fit in 12 GB.
  const long = await preflight({ devices, model: 'gemini', profileId: 'main', plannedMinutes: 120 }, deps({ freeBytes: async () => 12 * GB }));
  assert.equal(item(long.items, 'disk').state, 'fail');
  assert.match(item(long.items, 'disk').detail, /^12\.0 GB free; 120 minutes needs about 9\.4 GB, with 5\.0 GB kept spare\.$/);
});

test('another live session open warns, and the limit fails', async () => {
  assert.equal(item((await preflight({ devices, model: 'gemini', profileId: 'main' }, deps({ liveOpen: () => 1 }))).items, 'studio').state, 'warn');
  assert.equal(item((await preflight({ devices, model: 'gemini', profileId: 'main' }, deps({ liveOpen: () => 2 }))).items, 'studio').state, 'fail');
});

test('a profile that does not exist fails and is never taken to be main; none chosen warns; a cohost mismatch warns', async () => {
  const unknown = await preflight({ devices, model: 'gemini', profileId: 'ghost' }, deps());
  assert.equal(item(unknown.items, 'profile').state, 'fail');
  assert.match(item(unknown.items, 'profile').fix!, /nothing is sent to main in its place/);
  assert.equal(item((await preflight({ devices, model: 'gemini' }, deps())).items, 'profile').state, 'warn');
  const mismatch = await preflight({ devices, model: 'gemini', persona: 'gremlin', profileId: 'second' }, deps());
  assert.equal(item(mismatch.items, 'profile').state, 'warn');
  assert.match(item(mismatch.items, 'profile').detail, /Its cohost is other, not gremlin/);
  const broken = await preflight({ devices, model: 'gemini', profileId: 'main' }, deps({ channelProblems: async () => ['Upload-Post is not set up for it.'] }));
  assert.equal(item(broken.items, 'profile').state, 'warn');
});

test('the production mode and the game checks: a blocking deck fails a produced recording without naming the item, and only warns an ordinary one', async () => {
  const deck = realDeck('dream-pizza');
  const noPictures = deps({ pictureExists: () => false });
  const produced = await preflight({ devices, model: 'gemini', profileId: 'main', preset: 'blind-challenge', deckId: 'dream-pizza' }, noPictures);
  assert.equal(item(produced.items, 'production').state, 'ok');
  assert.match(item(produced.items, 'production').detail, /^Blind challenge \(a plain brief is made at Start\)\. You: blind; the cohost: blind\. order dealt from a fresh, recorded seed at Start/);
  const checks = item(produced.items, 'deck');
  assert.equal(checks.state, 'fail');
  for (const it of deck.items) assert.ok(!checks.detail.toLowerCase().includes(it.name.toLowerCase()), it.name);
  const ordinary = await preflight({ devices, model: 'gemini', profileId: 'main', deckId: 'dream-pizza' }, noPictures);
  assert.equal(item(ordinary.items, 'deck').state, 'warn');
  // A brief for another game than the one chosen, an unknown preset, and a brief that does not exist.
  const brief = plainBrief({ deck: realDeck('draft-bunker'), preset: 'produced-challenge', cohost: 'gremlin', now: NOW, pictureExists: () => true, id: 'pf-brief' });
  const wrong = await preflight({ devices, model: 'gemini', profileId: 'main', briefId: 'pf-brief', deckId: 'marvel-team' }, deps({}, { 'pf-brief': brief }));
  assert.equal(item(wrong.items, 'production').state, 'fail');
  assert.match(item(wrong.items, 'production').detail, /made for another game/);
  const right = await preflight({ devices, model: 'gemini', profileId: 'main', briefId: 'pf-brief' }, deps({}, { 'pf-brief': brief }));
  assert.equal(item(right.items, 'production').state, 'ok');
  assert.match(item(right.items, 'production').detail, /order planned; it is committed when you press Start/);
  assert.equal(item((await preflight({ devices, model: 'gemini', profileId: 'main', preset: 'reality-show', deckId: 'draft-bunker' }, deps())).items, 'production').state, 'fail');
  assert.equal(item((await preflight({ devices, model: 'gemini', profileId: 'main', briefId: 'missing' }, deps())).items, 'production').state, 'fail');
});

test('the layout says why the Shorts will not use the studio look', async () => {
  const report = await preflight({ devices, model: 'gemini', persona: 'gremlin', profileId: 'main', deckId: 'draft-bunker' }, deps({ whyNotStudio: () => 'gremlin has no puppet yet' }));
  assert.equal(item(report.items, 'layout').state, 'warn');
  assert.match(item(report.items, 'layout').detail, /speaker layout: gremlin has no puppet yet/);
  assert.equal(item((await preflight({ devices, model: 'gemini', profileId: 'main' }, deps())).items, 'layout').state, 'unknown');
});
