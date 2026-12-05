import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import type { Deck, GameItem } from '@yapped/shared';

/**
 * Licensed picture downloads (assets/licensed.ts): off unless YAPPED_PICTURE_DOWNLOAD=licensed, only CC0,
 * public domain, CC BY and CC BY-SA, provenance kept beside every picture. Every web request here goes to a
 * stand-in: no test reaches Wikimedia, Openverse or Gemini.
 */
process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-licensed-projects-'));
delete process.env.YAPPED_PICTURE_DOWNLOAD;

const licensed = await import('../src/assets/licensed.js');
const { providerSwitches, switchedOnProviders } = await import('../src/assets/providers.js');
const { addPictures } = await import('../src/game/pictures.js');

const item = (id: string, name: string, extra: Partial<GameItem> = {}): GameItem => ({ id, name, ...extra });
const deck = (items: GameItem[], id = 'bunker'): Deck => ({ id, format: 'blind-auction', title: 'Bunker', noun: 'thing', items, itemsPerGame: items.length }) as unknown as Deck;

const IMAGE = Buffer.alloc(5000, 7);

function commonsPage(index: number, file: string, meta: Record<string, string>, imageUrl = `https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/${file}/600px-${file}`) {
  return {
    title: `File:${file}`,
    index,
    imageinfo: [{ thumburl: imageUrl, url: imageUrl, descriptionurl: `https://commons.wikimedia.org/wiki/File:${file}`, mime: 'image/jpeg', extmetadata: Object.fromEntries(Object.entries(meta).map(([k, v]) => [k, { value: v }])) }],
  };
}

const COMMONS = {
  query: {
    pages: {
      '1': commonsPage(1, 'Ladder_nc.jpg', { LicenseShortName: 'CC BY-NC-SA 2.0', LicenseUrl: 'https://creativecommons.org/licenses/by-nc-sa/2.0', Artist: 'Someone' }),
      '2': commonsPage(2, 'Ladder_sa.jpg', { LicenseShortName: 'CC BY-SA 4.0', LicenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0', Artist: '<a href="//commons.wikimedia.org/wiki/User:Jane">Jane &amp; Doe</a>', ObjectName: 'A wooden ladder' }),
      '3': commonsPage(3, 'Ladder_nonfree.jpg', { LicenseShortName: 'Fair use', NonFree: 'true', Artist: 'Studio' }),
      '4': commonsPage(4, 'Ladder_noauthor.jpg', { LicenseShortName: 'CC BY 3.0', LicenseUrl: 'https://creativecommons.org/licenses/by/3.0' }),
      '5': commonsPage(5, 'Ladder_elsewhere.jpg', { LicenseShortName: 'CC0', Artist: 'X' }, 'https://example.com/ladder.jpg'),
      '6': commonsPage(6, 'Ladder_pd.jpg', { LicenseShortName: 'Public domain' }),
    },
  },
};

const OPENVERSE = {
  results: [
    { title: 'Ladder ND', foreign_landing_url: 'https://www.flickr.com/photos/a/1', url: 'https://live.staticflickr.com/1/nd.jpg', creator: 'Ann', license: 'by-nd', license_version: '2.0', license_url: 'https://creativecommons.org/licenses/by-nd/2.0/', source: 'flickr' },
    { title: 'Red ladder', foreign_landing_url: 'https://www.flickr.com/photos/b/2', url: 'https://live.staticflickr.com/2/by.jpg', creator: 'Bob', license: 'by', license_version: '2.0', license_url: 'https://creativecommons.org/licenses/by/2.0/', source: 'flickr' },
    { title: 'Mature', foreign_landing_url: 'https://www.flickr.com/photos/c/3', url: 'https://live.staticflickr.com/3/m.jpg', creator: 'C', license: 'cc0', mature: true },
  ],
};

/** A stand-in for the web: the two APIs and the image files they name. Anything else is refused and recorded. */
function standInWeb() {
  const asked: string[] = [];
  const get: import('../src/assets/licensed.js').Fetcher = async (url) => {
    asked.push(url);
    if (url.startsWith('https://commons.wikimedia.org/w/api.php?')) return Response.json(COMMONS);
    if (url.startsWith('https://api.openverse.org/v1/images/?')) return Response.json(OPENVERSE);
    if (/^https:\/\/(upload\.wikimedia\.org|live\.staticflickr\.com)\//.test(url)) return new Response(IMAGE, { headers: { 'content-type': 'image/jpeg' } });
    return new Response('no', { status: 404 });
  };
  return { asked, get };
}

function tempRoot(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-licensed-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('downloads are off unless YAPPED_PICTURE_DOWNLOAD says exactly "licensed"', () => {
  assert.equal(licensed.pictureDownloadMode({}), 'off');
  assert.equal(licensed.pictureDownloadMode({ YAPPED_PICTURE_DOWNLOAD: 'on' }), 'off');
  assert.equal(licensed.pictureDownloadMode({ YAPPED_PICTURE_DOWNLOAD: 'yes' }), 'off');
  assert.equal(licensed.pictureDownloadMode({ YAPPED_PICTURE_DOWNLOAD: ' Licensed ' }), 'licensed');
  // The old web switch, which allowed unlicensed Fandom and Wikipedia pictures, no longer turns anything on.
  assert.deepEqual(providerSwitches({ YAPPED_PICTURES_WEB: 'on' }), { generate: false, web: false });
  assert.deepEqual(providerSwitches({ YAPPED_PICTURE_DOWNLOAD: 'licensed' }), { generate: false, web: true });
  assert.deepEqual(switchedOnProviders({ YAPPED_PICTURE_DOWNLOAD: 'licensed' }).map((p) => p.switchName), ['YAPPED_PICTURE_DOWNLOAD']);
  // Generation keeps its own separate switch.
  assert.deepEqual(providerSwitches({ YAPPED_PICTURE_DOWNLOAD: 'licensed', YAPPED_PICTURES_GENERATE: 'on' }), { generate: true, web: true });
});

test('only CC0, public domain, CC BY and CC BY-SA are allowed', () => {
  const id = (name: string, url?: string, v?: string) => licensed.classifyLicence(name, url, v)?.id ?? null;
  assert.equal(id('CC0'), 'cc0');
  assert.equal(id('CC0 1.0'), 'cc0');
  assert.equal(id('cc0'), 'cc0');
  assert.equal(id('Public domain'), 'pd');
  assert.equal(id('PD-US'), 'pd');
  assert.equal(id('pdm'), 'pd');
  assert.equal(id('CC BY 4.0'), 'cc-by');
  assert.equal(id('by', undefined, '2.0'), 'cc-by');
  assert.equal(id('CC BY-SA 3.0'), 'cc-by-sa');
  assert.equal(id('by-sa'), 'cc-by-sa');
  for (const no of ['CC BY-NC 4.0', 'CC BY-NC-SA 2.0', 'CC BY-ND 4.0', 'by-nc', 'by-nd', 'by-nc-nd', 'Fair use', 'Non-free', 'All rights reserved', 'GFDL', 'Copyrighted free use', '', 'unknown']) {
    assert.equal(id(no), null, no);
  }
  const sa = licensed.classifyLicence('by-sa', undefined, '2.0')!;
  assert.equal(sa.label, 'CC BY-SA 2.0');
  assert.equal(sa.url, 'https://creativecommons.org/licenses/by-sa/2.0/');
});

test('Commons and Openverse candidates keep only allowed licences, with someone to credit where credit is due', async () => {
  const { get } = standInWeb();
  const commons = await licensed.commonsCandidates(get, 'ladder');
  assert.deepEqual(
    commons.map((c) => [c.title, c.licence.id, c.author]),
    [
      ['A wooden ladder', 'cc-by-sa', 'Jane & Doe'],
      ['Ladder_pd', 'pd', ''],
    ],
  );
  const openverse = await licensed.openverseCandidates(get, 'ladder');
  assert.deepEqual(
    openverse.map((c) => [c.title, c.licence.id, c.author, c.provider]),
    [['Red ladder', 'cc-by', 'Bob', 'flickr']],
  );
});

test('a found picture is saved with its provenance beside it, and nothing but the APIs and their files is fetched', async (t) => {
  const root = tempRoot(t);
  const { asked, get } = standInWeb();
  const cardsSeen: number[] = [];
  const found = await licensed.findLicensedPicture(item('ladder', 'A ladder'), deck([]), {
    get,
    toCard: async (data) => Buffer.concat([Buffer.from('card:'), data.subarray(0, 10)]),
    pick: async (cards) => (cardsSeen.push(cards.length), 0),
    root,
    now: () => new Date('2026-12-05T10:00:00Z'),
  });
  assert.ok(found);
  assert.equal(found.rel, 'bunker/ladder.jpg');
  assert.deepEqual(cardsSeen, [3], 'three allowed candidates were downloaded and offered');
  assert.ok(fs.readFileSync(path.join(root, 'bunker', 'ladder.jpg')).toString().startsWith('card:'));
  const index = JSON.parse(fs.readFileSync(path.join(root, 'bunker', 'provenance.json'), 'utf8')) as { pictures: Record<string, import('../src/assets/licensed.js').Provenance> };
  const kept = index.pictures['ladder.jpg']!;
  assert.equal(kept.source, 'wikimedia-commons');
  assert.equal(kept.sourceUrl, 'https://commons.wikimedia.org/wiki/File:Ladder_sa.jpg');
  assert.match(kept.imageUrl, /^https:\/\/upload\.wikimedia\.org\//);
  assert.equal(kept.author, 'Jane & Doe');
  assert.equal(kept.licence, 'CC BY-SA 4.0');
  assert.equal(kept.licenceUrl, 'https://creativecommons.org/licenses/by-sa/4.0');
  assert.equal(kept.retrievedAt, '2026-12-05T10:00:00.000Z');
  assert.equal(kept.attribution, '"A wooden ladder" by Jane & Doe, CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0), via Wikimedia Commons; cropped and scaled to a 512-pixel square card on white.');
  assert.deepEqual(await licensed.readProvenance('bunker', root), index.pictures);
  // Only the two APIs and the files they named: no page was read, and nothing refused was downloaded.
  for (const url of asked) assert.match(url, /^https:\/\/(commons\.wikimedia\.org\/w\/api\.php|api\.openverse\.org\/v1\/images\/|upload\.wikimedia\.org\/|live\.staticflickr\.com\/2\/)/, url);
  assert.ok(!asked.some((u) => /nd\.jpg|m\.jpg|example\.com|nc/.test(u)), 'disallowed candidates are never downloaded');

  // A second find never writes over the first, and its provenance is added beside it.
  const again = await licensed.findLicensedPicture(item('ladder', 'A ladder'), deck([]), { get, toCard: async (d) => d, pick: async () => 2, root });
  assert.equal(again?.rel, 'bunker/ladder-2.jpg');
  const both = await licensed.readProvenance('bunker', root);
  assert.deepEqual(Object.keys(both).sort(), ['ladder-2.jpg', 'ladder.jpg']);
  assert.equal(both['ladder-2.jpg']!.source, 'openverse');
  assert.match(both['ladder-2.jpg']!.attribution, /"Red ladder" by Bob, CC BY 2\.0 \(https:\/\/creativecommons\.org\/licenses\/by\/2\.0\/\), via Openverse \(flickr\)/);
});

test('when the check turns every candidate down, nothing is saved and the name card stays', async (t) => {
  const root = tempRoot(t);
  const { get } = standInWeb();
  const found = await licensed.findLicensedPicture(item('ladder', 'A ladder'), deck([]), { get, toCard: async (d) => d, pick: async () => -1, root });
  assert.equal(found, null);
  assert.ok(!fs.existsSync(path.join(root, 'bunker')));
});

test('provenance records written side by side all survive', async (t) => {
  const root = tempRoot(t);
  const base = { itemId: 'x', source: 'openverse' as const, sourceUrl: 'https://a', imageUrl: 'https://b', title: 't', author: 'a', licence: 'CC0', licenceId: 'cc0' as const, licenceUrl: 'https://c', retrievedAt: 'now', attribution: 'x', changes: 'y' };
  await Promise.all(Array.from({ length: 6 }, (_, n) => licensed.recordProvenance({ ...base, file: `bunker/i${n}.jpg` }, root)));
  assert.equal(Object.keys(await licensed.readProvenance('bunker', root)).length, 6);
});

test('with downloads off, a deck\'s picture search fetches nothing even with a Gemini key set, and makes name cards', async (t) => {
  const real = globalThis.fetch;
  const asked: string[] = [];
  globalThis.fetch = (async (url: string | URL | Request) => {
    asked.push(String(url));
    throw new Error('no network in tests');
  }) as typeof fetch;
  const had = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'stand-in-not-a-key';
  t.after(() => {
    globalThis.fetch = real;
    if (had === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = had;
  });
  const made: string[] = [];
  const logged: string[] = [];
  const d = deck([item('x', 'Ladder')], 'not-a-deck-here-licensed');
  const found = await addPictures(d, { cards: async (dk) => void made.push(dk.id), log: (l) => logged.push(l) });
  assert.equal(found, 0);
  assert.deepEqual(made, ['not-a-deck-here-licensed']);
  assert.deepEqual(asked, []);
  assert.match(logged.join('\n'), /YAPPED_PICTURE_DOWNLOAD=licensed/);
  assert.ok(!('picture' in d.items[0]!), 'the item is not marked as searched');
});

test('a budget that runs out partway, or a check that gets no answer, leaves those items unsearched for next time', async (t) => {
  const { PictureUnchecked } = await import('../src/game/pictures.js');
  const budget = await import('../src/budget/budget.js');
  budget.setBudgetRoot(fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-licensed-budget-')));
  const decks = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-licensed-decks-'));
  const real = globalThis.fetch;
  globalThis.fetch = (async () => {
    throw new Error('no network in tests');
  }) as typeof fetch;
  const had = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'stand-in-not-a-key';
  process.env.YAPPED_PICTURE_DOWNLOAD = 'licensed';
  process.env.YAPPED_BUDGET_MODELS_DAY = '1';
  t.after(() => {
    globalThis.fetch = real;
    budget.setBudgetRoot(null);
    if (had === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = had;
    delete process.env.YAPPED_PICTURE_DOWNLOAD;
    delete process.env.YAPPED_BUDGET_MODELS_DAY;
  });
  const d = deck(['a', 'b', 'c', 'd', 'e', 'f'].map((id) => item(id, id.toUpperCase())), 'partway-deck');
  const asked: string[] = [];
  const logged: string[] = [];
  await addPictures(d, {
    decks,
    cards: async () => undefined,
    log: (l) => logged.push(l),
    // The first check to finish uses up the day's model budget; the second gets no answer from the vision model.
    find: async (it) => {
      asked.push(it.id);
      await new Promise((resolve) => setTimeout(resolve, 5));
      budget.noteSpend('models', 1, 'picture check');
      if (it.id === 'b') throw new PictureUnchecked('the vision check got no answer');
      return null;
    },
  });
  assert.deepEqual(asked, ['a', 'b', 'c'], 'three run side by side; none starts once the budget is spent');
  const saved = JSON.parse(fs.readFileSync(path.join(decks, 'partway-deck.json'), 'utf8')) as Deck;
  assert.deepEqual(
    saved.items.map((i) => [i.id, 'picture' in i ? i.picture : 'unsearched']),
    [
      ['a', ''],
      ['b', 'unsearched'],
      ['c', ''],
      ['d', 'unsearched'],
      ['e', 'unsearched'],
      ['f', 'unsearched'],
    ],
  );
  assert.match(logged.join('\n'), /stopped before the end/);
  assert.match(logged.join('\n'), /1 item could not be checked and will be tried again/);
});
