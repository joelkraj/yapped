import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { EditDecision, GameBoardFrame } from '@yapped/shared';

/**
 * Licensed deck pictures under CC BY / BY-SA are credited wherever a Short shows them: the description the
 * Publish tab suggests (and the one draftCaptions writes) ends with their credit lines from the deck's
 * provenance.json, and a description without them is pointed out. Fixtures only; nothing reaches a service.
 */
const projects = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-credits-'));
process.env.YAPPED_PROJECTS = projects;
process.env.YAPPED_CLAUDE = '0';
for (const key of ['YAPPED_MOCK_LLM', 'OPENROUTER_API_KEY', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY']) delete process.env[key];
globalThis.fetch = (() => Promise.reject(new Error('a test reached for the network'))) as typeof fetch;

const { picturesShown, creditsFor, shortCredits, sessionCredits, withCredits, missingCredits, CREDITS_NOTE } = await import('../src/publish/credits.js');
const { reviewCard } = await import('../src/publish/views.js');
const { draftCaptions } = await import('../src/posting.js');

const pictures = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-credits-pictures-'));
const record = (file: string, licenceId: string, attribution: string) => ({
  file, itemId: file.split('/')[1]!.replace('.jpg', ''), source: 'wikimedia-commons', sourceUrl: 'https://commons.example/x', imageUrl: 'https://upload.example/x.jpg',
  title: 'x', author: 'Someone', licence: licenceId, licenceId, licenceUrl: 'https://creativecommons.org/', retrievedAt: '2026-12-01T00:00:00.000Z', attribution, changes: 'cropped',
});
const BY = '"Bunker door" by Ann Example, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/), via Wikimedia Commons; cropped and scaled to a 512-pixel square card on white.';
const BYSA = '"Tin of beans" by Bo Example, CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/), via Wikimedia Commons; cropped and scaled to a 512-pixel square card on white.';
fs.mkdirSync(path.join(pictures, 'bunker'), { recursive: true });
fs.writeFileSync(path.join(pictures, 'bunker', 'provenance.json'), JSON.stringify({ about: 'test', pictures: {
  'door.jpg': record('bunker/door.jpg', 'cc-by', BY),
  'beans.jpg': record('bunker/beans.jpg', 'cc-by-sa', BYSA),
  'radio.jpg': record('bunker/radio.jpg', 'cc0', '"Radio", CC0 1.0, via Wikimedia Commons.'),
  'cut.jpg': record('bunker/cut.jpg', 'cc-by', '"Left out" by Cy Example, CC BY 4.0.'),
} }));

const frame = (startSec: number, endSec: number, center?: string, slot?: string): GameBoardFrame => ({
  startSec, endSec, mode: 'auction', title: 'Bunker',
  ...(center ? { center: { label: center, picture: `bunker/${center}.jpg` } } : {}),
  sides: { creator: { name: 'Joel', slots: slot ? [{ label: slot, picture: `bunker/${slot}.jpg` }] : [] }, cohost: { name: 'Gremlin', slots: [] } },
});
const edit: EditDecision = {
  id: 'short-1', title: 'Is a radio worth it???', captions: [], cuts: [{ startSec: 10, endSec: 20 }, { startSec: 40, endSec: 50 }],
  boards: [frame(10, 15, 'door'), frame(15, 30, 'radio', 'beans'), frame(25, 39, 'cut'), frame(41, 50, undefined, '_fallback/name')],
  pops: [{ atSec: 45, picture: 'bunker/beans.jpg', name: 'beans' }, { atSec: 30, picture: 'bunker/cut.jpg', name: 'cut' }],
};

test('a card held up (a label) counts as shown, inside the cuts only', async () => {
  const cards = { cuts: [{ startSec: 0, endSec: 10 }], labels: [{ startSec: 2, endSec: 8, creatorPicture: 'bunker/door.jpg' }, { startSec: 12, endSec: 18, cohostPicture: 'bunker/beans.jpg' }] };
  assert.deepEqual(picturesShown(cards), ['bunker/door.jpg']);
  assert.deepEqual(await creditsFor(picturesShown(cards), pictures), [BY]);
});

test('only the pictures on screen inside the kept cuts count, and only CC BY / BY-SA ones owe a credit', async () => {
  // cut.jpg is on a board and a pop that both fall in the left-out stretch (20-40 s).
  // (The name card is shown too: it owes nothing.)
  assert.deepEqual(picturesShown(edit), ['bunker/door.jpg', 'bunker/radio.jpg', 'bunker/beans.jpg', 'bunker/_fallback/name.jpg']);
  assert.deepEqual(await creditsFor(picturesShown(edit), pictures), [BY, BYSA]);
  // A deck with no provenance.json, and a name card, owe nothing.
  assert.deepEqual(await creditsFor(['other/thing.jpg', 'bunker/_fallback/door.jpg'], pictures), []);
});

test('the credits go at the end of a description, once, under one heading', () => {
  assert.equal(withCredits('Is a radio worth it? #ai #shorts', [BY]), `Is a radio worth it? #ai #shorts\n\nPictures:\n${BY}`);
  assert.equal(withCredits('', [BY, BYSA]), `Pictures:\n${BY}\n${BYSA}`);
  const once = withCredits('x', [BY]);
  assert.equal(withCredits(once, [BY]), once);
  assert.equal(withCredits(once, [BY, BYSA]), `${once}\n${BYSA}`);
  assert.deepEqual(missingCredits(once, [BY, BYSA]), [BYSA]);
});

test("the Publish tab's card suggests a description with the credits, and says so when the words it was approved with lack them", async () => {
  const session = path.join(projects, '2026-12-01T10-00-00-000Z');
  fs.mkdirSync(path.join(session, 'edits'), { recursive: true });
  fs.writeFileSync(path.join(session, 'edits', 'short-1.json'), JSON.stringify(edit));
  const credits = await shortCredits(session, 'short-1', pictures);
  assert.deepEqual(credits, [BY, BYSA]);
  const base = {
    short: { sessionId: '2026-12-01T10-00-00-000Z', id: 'short-1', title: edit.title, layout: 'speaker', bytes: 1, madeAt: '2026-12-01T11:00:00.000Z' },
    route: { held: 'No profile.' }, items: [], apiKey: false, now: Date.parse('2026-12-02T00:00:00Z'),
  };
  const fresh = reviewCard({ ...base, credits });
  assert.equal(fresh.captions.youtubeDescription, `Pictures:\n${BY}\n${BYSA}`);
  assert.deepEqual(fresh.credits, [BY, BYSA]);
  assert.ok(!fresh.issues.some((i) => i.text.startsWith(CREDITS_NOTE)));
  const lacking = reviewCard({ ...base, credits, captions: { caption: 'c', youtubeTitle: 't', youtubeDescription: `t #shorts\n\nPictures:\n${BY}` } });
  const note = lacking.issues.find((i) => i.text.startsWith(CREDITS_NOTE));
  assert.ok(note && !note.blocking && note.text.endsWith(BYSA), JSON.stringify(lacking.issues));
  // A Short that shows no such picture is as it was.
  const none = reviewCard(base);
  assert.equal(none.captions.youtubeDescription, '');
  assert.equal(none.credits, undefined);

  // The words draftCaptions writes (here its plain fallback: no model is set up) end with the credits too.
  const drafted = await draftCaptions('2026-12-01T10-00-00-000Z', 'short-1', pictures);
  assert.ok(drafted.youtubeDescription.endsWith(`Pictures:\n${BY}\n${BYSA}`), drafted.youtubeDescription);
});

test("a full episode or segment owes the credits of its session's decks, suggested and pointed out as a Short's are", async () => {
  const session = path.join(projects, '2026-12-01T12-00-00-000Z');
  fs.mkdirSync(path.join(session, 'deck'), { recursive: true });
  // The deck as the session kept it: items by id (the picture is <deck>/<item>.jpg), or with their own picture.
  fs.writeFileSync(path.join(session, 'deck', 'bunker.json'), JSON.stringify({ id: 'bunker', title: 'Bunker', format: 'blind-auction', items: [{ id: 'door', name: 'Door' }, { id: 'radio', name: 'Radio' }, { id: 'tin', name: 'Beans', picture: 'bunker/beans.jpg' }] }));
  const credits = await sessionCredits(session, pictures);
  assert.deepEqual(credits, [BY, BYSA]);
  // A session with no decks kept owes nothing it can name.
  assert.deepEqual(await sessionCredits(path.join(projects, 'no-such-session'), pictures), []);
  const episode = reviewCard({
    short: { sessionId: '2026-12-01T12-00-00-000Z', id: 'episode', title: 'The bunker', layout: 'episode', bytes: 1, madeAt: '2026-12-01T13:00:00.000Z', kind: 'episode' },
    route: { held: 'No profile.' }, items: [], apiKey: false, now: Date.parse('2026-12-02T00:00:00Z'), credits,
    captions: { caption: 'The bunker', youtubeTitle: 'The bunker', youtubeDescription: '0:00 The setup' },
  });
  assert.equal(episode.kind, 'episode');
  assert.deepEqual(episode.credits, [BY, BYSA]);
  assert.ok(episode.issues.some((i) => i.text.startsWith(CREDITS_NOTE) && !i.blocking), JSON.stringify(episode.issues));
});
