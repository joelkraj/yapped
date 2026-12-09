import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * Joel's own finds: what he pastes is kept as he pasted it, a post's site is never read, a YouTube
 * address is looked up once, and a screenshot is checked before it is stored. The fetch is an injected
 * one that counts what it was asked; nothing reaches the network, and the projects folder is a temporary
 * one. Every person, post and video here is invented.
 */
const projects = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-stream-inbox-'));
process.env.YAPPED_PROJECTS = projects;
after(() => fs.rmSync(projects, { recursive: true, force: true }));
globalThis.fetch = (async () => {
  throw new Error('no network in a test');
}) as typeof fetch;

const { addToInbox, asCandidate, dropFromInbox, inboxFile, listInbox, markUsed, picturesDir, readPicture, savePicture, PICTURE_ID, PICTURE_MAX_BYTES } = await import('../src/stream/inbox.js');
const { candidateId } = await import('../src/stream/candidates.js');
const { UserError } = await import('../src/http-util.js');
type Fetcher = import('../src/stream/candidates.js').Fetcher;

const NOW = Date.parse('2026-12-09T18:00:00Z');
const fixture = (name: string) => fs.readFileSync(fileURLToPath(new URL(`./fixtures/stream/${name}`, import.meta.url)), 'utf8');
/** A projects folder of this test's own. */
const folder = () => fs.mkdtempSync(path.join(projects, 'p-'));

/** A fetch that answers every request the same way and keeps what it was asked. */
function web(status = 200, body = fixture('oembed.json')) {
  const asked: string[] = [];
  const fetch: Fetcher = async (address) => {
    asked.push(address);
    return new Response(body, { status });
  };
  return { fetch, asked };
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
/** A picture of a size: the kind's first bytes, then filler. */
const picture = (head: Buffer, bytes: number, fill = 7) => Buffer.concat([head, Buffer.alloc(bytes - head.length, fill)]);
const dataUrl = (mime: string, bytes: Buffer) => `data:${mime};base64,${bytes.toString('base64')}`;
const webp = (bytes: number) => Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(bytes - 12, 3)]);

/** What a refusal says, having checked it is one Joel is told (a UserError, shown as it is). */
async function refusal(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (err) {
    assert.ok(err instanceof UserError, `a refusal in plain words, not ${String(err)}`);
    assert.equal(err.status, 400);
    return err.message;
  }
  assert.fail('it was kept, and should have been turned away');
}

test('a pasted X post is stored with its text, handle and via, and nothing is fetched', async () => {
  const root = folder();
  const { fetch, asked } = web();
  const find = await addToInbox(
    { url: 'https://x.com/novaquill/status/1800000000000000001?s=20', text: '  The tour seats were always going\n to be shared out.  ', author: 'novaquill', via: 'x', note: 'open with this' },
    { fetch, now: NOW, projects: root },
  );
  assert.equal(asked.length, 0, 'the injected fetch was never called');
  assert.deepEqual(find, {
    id: candidateId('x.com/novaquill/status/1800000000000000001?s=20'),
    at: '2026-12-09T18:00:00.000Z',
    url: 'https://x.com/novaquill/status/1800000000000000001?s=20',
    text: 'The tour seats were always going to be shared out.',
    author: '@novaquill',
    via: 'X',
    note: 'open with this',
  });
  // One line in the file, and it is the find.
  assert.equal(inboxFile(root), path.join(root, '_stream', 'inbox.jsonl'));
  const lines = fs.readFileSync(inboxFile(root), 'utf8').trim().split('\n');
  assert.equal(lines.length, 1);
  assert.deepEqual(JSON.parse(lines[0]!), find);
  assert.deepEqual(await listInbox({ projects: root }), [find]);
  assert.deepEqual(fs.readdirSync(path.join(root, '_stream')), ['inbox.jsonl']); // (no half-written file left beside it)

  // On a stream it is his own words about a post: shown as text with who wrote it and where, never an embed.
  const shown = asCandidate(find, NOW);
  assert.deepEqual(shown, {
    id: find.id,
    kind: 'post',
    title: '@novaquill on X',
    source: 'X',
    url: find.url,
    embeddable: 'no',
    text: 'The tour seats were always going to be shared out.',
    author: '@novaquill',
    via: 'X',
    publishedAt: find.at,
    origin: { from: 'inbox', at: find.at, id: find.id },
    rights: 'own-words',
    vetted: true,
    heat: 1,
    note: 'open with this',
  });
  // However long ago he pasted it, his own find is never cooler than a feed's.
  assert.equal(asCandidate(find, NOW + 30 * 86_400_000).heat, 1);
  assert.equal(asked.length, 0);
});

test('where a post is from is read off its address when he did not say, and a handle is written one way', async () => {
  const root = folder();
  const { fetch, asked } = web();
  const add = (input: Parameters<typeof addToInbox>[0]) => addToInbox(input, { fetch, now: NOW, projects: root });
  const from = async (url: string) => (await add({ url, text: `Words pasted from ${url}` })).via;
  assert.deepEqual(
    [
      await from('https://twitter.com/someone/status/2'),
      await from('https://mobile.x.com/someone/status/3'),
      await from('https://www.tiktok.com/@someone/video/4'),
      await from('https://old.reddit.com/r/example/comments/5/a_thread/'),
      await from('https://www.instagram.com/p/Cfixture6/'),
      await from('https://bsky.app/profile/someone.example.social/post/3kfixture7'),
      await from('https://www.threads.net/@someone/post/8'),
    ],
    ['X', 'X', 'TikTok', 'Reddit', 'Instagram', 'Bluesky', 'Threads'],
  );
  // What he typed wins over the address, in the one spelling the screen uses.
  assert.equal((await add({ url: 'https://x.com/someone/status/9', text: 'a screenshot of a TikTok comment', via: 'tik tok' })).via, 'TikTok');
  // (Where it is from is a label of at most 20 characters, as a show item carries it.)
  assert.equal((await add({ text: 'Somebody said this on a podcast.', via: 'The Example Hour Podcast, episode 12' })).via, 'The Example Hour Pod');
  assert.equal((await add({ text: 'With an at sign already.', author: '@someone' })).author, '@someone');
  assert.equal((await add({ text: 'With a name, not a handle.', author: 'Nova Quill' })).author, 'Nova Quill');
  // Words alone are a find too: a note of his own.
  const note = await add({ text: 'Ask chat which boss took them longest.' });
  assert.deepEqual(note, { id: candidateId('Ask chat which boss took them longest.'), at: '2026-12-09T18:00:00.000Z', text: 'Ask chat which boss took them longest.' });
  const shown = asCandidate(note, NOW);
  assert.deepEqual([shown.kind, shown.title, shown.source, shown.rights, shown.via], ['post', 'A note', 'Own note', 'own-words', undefined]);
  assert.equal(asked.length, 0);
});

test('a link to a post with no words and no screenshot is turned away, since the studio never reads that site', async () => {
  const root = folder();
  const { fetch, asked } = web();
  for (const [url, site] of [
    ['https://x.com/novaquill/status/1800000000000000001', 'X'],
    ['https://www.tiktok.com/@someone/video/4', 'TikTok'],
    ['https://www.reddit.com/r/example/comments/5/a_thread/', 'Reddit'],
    ['https://www.instagram.com/reel/Cfixture6/', 'Instagram'],
  ] as const) {
    assert.equal(
      await refusal(() => addToInbox({ url, author: 'someone', note: 'look at this' }, { fetch, now: NOW, projects: root })),
      `The studio never reads ${site} itself, so a link alone gives it nothing to show. Paste what the post says and who wrote it, or add a screenshot of it.`,
    );
  }
  assert.equal(await refusal(() => addToInbox({}, { fetch, now: NOW, projects: root })), 'There is nothing to keep: paste a link, the words of a post, or a screenshot.');
  assert.equal(await refusal(() => addToInbox({ url: '   ', text: ' \n ', note: 'only a note' }, { fetch, now: NOW, projects: root })), 'There is nothing to keep: paste a link, the words of a post, or a screenshot.');
  for (const url of ['not a link', 'ftp://files.example.com/a', 'javascript:alert(1)', 'https://localhost/x', 'https://user:secret@example.com/']) {
    assert.equal(await refusal(() => addToInbox({ url, text: 'words' }, { fetch, now: NOW, projects: root })), 'That is not a web address. Paste the whole link, starting with https://.', url);
  }
  // Nothing was asked of anyone, and nothing was written.
  assert.equal(asked.length, 0);
  assert.deepEqual(await listInbox({ projects: root }), []);
  assert.ok(!fs.existsSync(inboxFile(root)));
});

test('a YouTube address is looked up once, through oEmbed, for its title and channel', async () => {
  const root = folder();
  const { fetch, asked } = web();
  const find = await addToInbox({ url: 'https://youtu.be/vid00000001?si=tracking', note: 'the boss ranking' }, { fetch, now: NOW, projects: root });
  assert.equal(asked.length, 1);
  const lookedUp = new URL(asked[0]!);
  assert.equal(lookedUp.origin + lookedUp.pathname, 'https://www.youtube.com/oembed');
  assert.equal(lookedUp.searchParams.get('url'), 'https://www.youtube.com/watch?v=vid00000001');
  assert.deepEqual(find, {
    id: candidateId('youtube.com/watch?v=vid00000001'),
    at: '2026-12-09T18:00:00.000Z',
    url: 'https://youtu.be/vid00000001?si=tracking',
    note: 'the boss ranking',
    videoId: 'vid00000001',
    // A good answer names the video; it does not prove it will play on another site.
    embeddable: 'unknown',
    title: 'I ranked every Starfall Odyssey boss',
    source: 'Pixel Parlor',
  });
  const shown = asCandidate(find, NOW);
  assert.deepEqual(
    { id: shown.id, kind: shown.kind, title: shown.title, source: shown.source, embed: shown.embed, embeddable: shown.embeddable, rights: shown.rights, vetted: shown.vetted, origin: shown.origin },
    { id: find.id, kind: 'video', title: 'I ranked every Starfall Odyssey boss', source: 'Pixel Parlor', embed: { provider: 'youtube', videoId: 'vid00000001' }, embeddable: 'unknown', rights: 'embed', vetted: true, origin: { from: 'inbox', at: find.at, id: find.id } },
  );
  // The same video a feed gave has the same id, so the two are known to be one thing.
  assert.equal(find.id, candidateId('youtube.com/watch?v=vid00000001'));

  // YouTube saying 401 or 403 means it may not be played elsewhere: kept, as a link only, with the reason beside it.
  const refused = await addToInbox({ url: 'https://www.youtube.com/watch?v=vid00000002' }, { fetch: web(401, 'Unauthorized').fetch, now: NOW, projects: root });
  assert.deepEqual([refused.videoId, refused.embeddable, refused.title, refused.problem], ['vid00000002', 'no', undefined, 'YouTube says this video may not be played on other sites']);
  const link = asCandidate(refused, NOW);
  assert.deepEqual([link.kind, link.title, link.source, link.embeddable, link.rights], ['video', 'A YouTube video', 'YouTube', 'no', 'link-only']);

  // YouTube not answering does not lose the find: it is kept, with what is not known left unknown and why it has no name.
  const dead: Fetcher = async () => {
    throw new Error('the network is unplugged');
  };
  const kept = await addToInbox({ url: 'https://www.youtube.com/shorts/vid00000003', note: 'use this to roast him about last week' }, { fetch: dead, now: NOW, projects: root });
  assert.deepEqual([kept.videoId, kept.embeddable, kept.title, kept.source, kept.problem], ['vid00000003', 'unknown', undefined, undefined, 'YouTube could not be reached (the network is unplugged)']);
  // A title may be shown to viewers and his note is his own: the note never stands in for the title.
  const unnamed = asCandidate(kept, NOW);
  assert.deepEqual([unnamed.title, unnamed.note], ['A YouTube video', 'use this to roast him about last week']);
  assert.ok(!JSON.stringify({ ...unnamed, note: undefined }).includes('roast'));
  const silent: Fetcher = () => new Promise<never>(() => undefined);
  const late = await addToInbox({ url: 'https://www.youtube.com/watch?v=vid00000004' }, { fetch: silent, now: NOW, projects: root, timeoutMs: 30 });
  assert.deepEqual([late.embeddable, late.problem], ['unknown', 'YouTube did not answer within 0 seconds']);
  // A link to a video that is not there is kept too, and says so, so Joel is told the link is dead.
  const gone = await addToInbox({ url: 'https://www.youtube.com/watch?v=vid00000005' }, { fetch: web(404, 'Not Found').fetch, now: NOW, projects: root });
  assert.equal(gone.problem, 'YouTube has no video at that address');
  const listed = await listInbox({ projects: root });
  assert.equal(listed.length, 5);
  assert.equal(listed.find((found) => found.id === gone.id)!.problem, 'YouTube has no video at that address');
  // Pasted again when YouTube answers: the find has its name, and the old reason is gone.
  const named = await addToInbox({ url: 'https://www.youtube.com/watch?v=vid00000005' }, { fetch, now: NOW + 60_000, projects: root });
  assert.deepEqual([named.id, named.title, named.problem], [gone.id, 'I ranked every Starfall Odyssey boss', undefined]);
  assert.equal((await listInbox({ projects: root })).find((found) => found.id === gone.id)!.problem, undefined);
});

test('any other link is kept as a link, named from its own address, and never opened', async () => {
  const root = folder();
  const { fetch, asked } = web();
  const find = await addToInbox({ url: 'news.example.com/culture/nova-quill-tour-dates-announced.html?utm_source=share' }, { fetch, now: NOW, projects: root });
  assert.equal(asked.length, 0);
  assert.equal(find.url, 'https://news.example.com/culture/nova-quill-tour-dates-announced.html?utm_source=share');
  assert.equal(find.id, candidateId('news.example.com/culture/nova-quill-tour-dates-announced.html'));
  const shown = asCandidate(find, NOW);
  assert.deepEqual([shown.kind, shown.title, shown.source, shown.rights, shown.embeddable], ['headline', 'nova quill tour dates announced', 'news.example.com', 'link-only', 'no']);
  const bare = asCandidate(await addToInbox({ url: 'https://www.example.org/?p=77' }, { fetch, now: NOW, projects: root }), NOW);
  assert.equal(bare.title, 'A link to example.org');
  // A stray percent sign in the address is read as it is written: the find is kept and can still be shown.
  const percent = await addToInbox({ url: 'https://shop.example.com/deals/50%-off-everything-today' }, { fetch, now: NOW, projects: root });
  assert.equal(asCandidate(percent, NOW).title, '50% off everything today');
  assert.equal(asCandidate(await addToInbox({ url: 'https://shop.example.com/deals/caf%C3%A9-opens-in-harbor-city' }, { fetch, now: NOW, projects: root }), NOW).title, 'café opens in harbor city');
  for (const find of await listInbox({ projects: root })) assert.doesNotThrow(() => asCandidate(find, NOW));
  assert.equal(asked.length, 0);
});

test('a screenshot is stored by its id and read back whole; PNG, JPEG and WebP are the kinds kept', async () => {
  const root = folder();
  const { fetch, asked } = web();
  const png = picture(PNG, 4096);
  const find = await addToInbox({ url: 'https://www.tiktok.com/@someone/video/4', pictureDataUrl: dataUrl('image/png', png), author: 'someone' }, { fetch, now: NOW, projects: root });
  assert.equal(asked.length, 0);
  assert.match(find.pictureId!, PICTURE_ID);
  assert.deepEqual([find.via, find.author, find.text], ['TikTok', '@someone', undefined]);
  assert.equal(picturesDir(root), path.join(root, '_stream', 'inbox-pictures'));
  assert.deepEqual(fs.readdirSync(picturesDir(root)), [`${find.pictureId}.png`]);
  assert.deepEqual(await readPicture(find.pictureId!, { projects: root }), { mime: 'image/png', bytes: png });
  // The line in the file names the picture; it never holds it.
  assert.ok(fs.readFileSync(inboxFile(root), 'utf8').length < 400);
  const shown = asCandidate(find, NOW);
  assert.deepEqual([shown.kind, shown.pictureId, shown.title, shown.rights, shown.text], ['post', find.pictureId, '@someone on TikTok', 'own-words', undefined]);

  // A screenshot alone is a find; the same picture pasted again is the same file and the same find.
  const alone = await addToInbox({ pictureDataUrl: dataUrl('image/jpeg', picture(JPEG, 2048)) }, { fetch, now: NOW, projects: root });
  assert.deepEqual(Object.keys(alone), ['id', 'at', 'pictureId']);
  assert.equal((await addToInbox({ pictureDataUrl: dataUrl('image/jpeg', picture(JPEG, 2048)), note: 'second time' }, { fetch, now: NOW + 1000, projects: root })).id, alone.id);
  assert.equal((await readPicture(alone.pictureId!, { projects: root }))!.mime, 'image/jpeg');
  const third = await savePicture(dataUrl('IMAGE/WEBP', webp(1024)), { projects: root });
  assert.equal((await readPicture(third, { projects: root }))!.mime, 'image/webp');
  assert.deepEqual(fs.readdirSync(picturesDir(root)).map((name) => path.extname(name)).sort(), ['.jpg', '.png', '.webp']);
  assert.equal((await listInbox({ projects: root })).length, 2);

  // Exactly 2 MB is still a screenshot.
  const most = picture(PNG, PICTURE_MAX_BYTES);
  assert.equal(PICTURE_MAX_BYTES, 2 * 1024 * 1024);
  const biggest = await savePicture(dataUrl('image/png', most), { projects: root });
  assert.equal((await readPicture(biggest, { projects: root }))!.bytes.byteLength, PICTURE_MAX_BYTES);
  // Line breaks inside it (as some programs write base64) mean nothing: the picture is the same one, 2 MB of it included.
  const wrapped = `data:image/png;base64,${most.toString('base64').replace(/(.{76})/g, '$1\r\n')}\n`;
  assert.equal(await savePicture(wrapped, { projects: root }), biggest);

  // Only an id a picture can have is ever looked for.
  for (const id of ['', 'nope', '../../inbox', `${find.pictureId}.png`, find.pictureId!.toUpperCase(), '0123456789ab']) assert.equal(await readPicture(id, { projects: root }), null, id);
  assert.equal(await readPicture(42 as unknown as string, { projects: root }), null);
});

test('a picture over 2 MB is refused, and so is a data address of any other type; nothing of it is kept', async () => {
  const root = folder();
  const { fetch, asked } = web();
  const add = (pictureDataUrl: unknown, more: Record<string, unknown> = {}) => refusal(() => addToInbox({ text: 'The words that came with it.', pictureDataUrl, ...more }, { fetch, now: NOW, projects: root }));

  // One byte too many, and far too many.
  assert.equal(await add(dataUrl('image/png', picture(PNG, PICTURE_MAX_BYTES + 1))), 'That picture is about 2.1 MB. A screenshot can be at most 2 MB: crop it or save it smaller.');
  assert.equal(await add(dataUrl('image/jpeg', picture(JPEG, 5 * 1024 * 1024))), 'That picture is about 5.0 MB. A screenshot can be at most 2 MB: crop it or save it smaller.');

  // Another type of thing altogether.
  const other = 'A screenshot must be a PNG, JPEG or WebP picture. That is something else, so it was not kept.';
  const gif = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(64)]);
  assert.equal(await add(dataUrl('image/gif', gif)), other);
  assert.equal(await add(dataUrl('image/svg+xml', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'))), other);
  assert.equal(await add(dataUrl('text/html', Buffer.from('<script>alert(1)</script>'))), other);
  assert.equal(await add(dataUrl('application/pdf', Buffer.from('%PDF-1.7 and so on and so on'))), other);
  assert.equal(await add('data:image/png,not-base64-at-all'), other);
  assert.equal(await add('https://pictures.example.com/a.png'), other);
  assert.equal(await add('C:\\Users\\someone\\Desktop\\shot.png'), other);
  assert.equal(await add({ png: true }), other);
  // The right label on the wrong thing: said to be a PNG, and it is a web page (or a GIF, or nothing much).
  assert.equal(await add(dataUrl('image/png', Buffer.from('<html><script>alert(1)</script></html>'))), 'That file says it is a PNG picture and is not one, so it was not kept.');
  assert.equal(await add(dataUrl('image/jpeg', gif)), 'That file says it is a JPG picture and is not one, so it was not kept.');
  assert.equal(await add(dataUrl('image/webp', picture(PNG, 64))), 'That file says it is a WEBP picture and is not one, so it was not kept.');
  assert.equal(await add(dataUrl('image/png', PNG)), 'That file says it is a PNG picture and is not one, so it was not kept.');
  assert.equal(await add(`data:image/png;base64,${PNG.toString('base64')}<<<>>>`), 'That picture did not arrive whole. Try adding it again.');
  assert.equal(await add(`data:image/png;base64,${PNG.toString('base64')}=====`), 'That picture did not arrive whole. Try adding it again.');
  // A body made to be slow to check (a long run of spaces, then one wrong character) is turned away at once.
  const started = Date.now();
  assert.equal(await add(`data:image/png;base64,AAAA${' '.repeat(2_000_000)}<`), 'That picture did not arrive whole. Try adding it again.');
  assert.ok(Date.now() - started < 3000, `it took ${Date.now() - started} ms`);

  // The words that came with a refused picture are not kept as half a find, and no file was written.
  assert.equal(asked.length, 0);
  assert.deepEqual(await listInbox({ projects: root }), []);
  assert.ok(!fs.existsSync(picturesDir(root)));
  assert.ok(!fs.existsSync(inboxFile(root)));
  assert.equal(await refusal(() => savePicture(dataUrl('image/gif', gif), { projects: root })), other);
});

test('the same link or the same words pasted again is one find, with what is new added and when it was first pasted kept', async () => {
  const root = folder();
  const { fetch } = web();
  const first = await addToInbox({ url: 'https://x.com/novaquill/status/1800000000000000001', text: 'The first half of what the post says.' }, { fetch, now: NOW, projects: root });
  await markUsed(first.id, '2026-12-09', { projects: root });
  const again = await addToInbox(
    { url: 'https://twitter.com/novaquill/status/1800000000000000001/?utm_source=share', text: 'The whole of what the post says.', author: 'novaquill', pictureDataUrl: dataUrl('image/png', picture(PNG, 512)) },
    { fetch, now: NOW + 3_600_000, projects: root },
  );
  // (x.com and twitter.com are two addresses, so that is a second find; the same address is the same one.)
  assert.notEqual(again.id, first.id);
  const same = await addToInbox({ url: 'https://x.com/novaquill/status/1800000000000000001?utm_source=share#top', text: 'The whole of what the post says.', author: 'novaquill' }, { fetch, now: NOW + 7_200_000, projects: root });
  assert.deepEqual(same, { id: first.id, at: first.at, url: 'https://x.com/novaquill/status/1800000000000000001?utm_source=share#top', text: 'The whole of what the post says.', author: '@novaquill', via: 'X', used: '2026-12-09' });
  const all = await listInbox({ projects: root });
  assert.deepEqual(all.map((find) => find.id), [again.id, first.id]); // the newest first
  assert.equal(fs.readFileSync(inboxFile(root), 'utf8').trim().split('\n').length, 2);
});

test('a find is taken out when dropped and marked when a day used it; pastes made at once are all kept', async () => {
  const root = folder();
  const { fetch } = web();
  const pasted = await Promise.all(Array.from({ length: 8 }, (_, i) => addToInbox({ text: `Thought number ${i + 1} for the stream.` }, { fetch, now: NOW + i * 1000, projects: root })));
  assert.equal(new Set(pasted.map((find) => find.id)).size, 8);
  assert.deepEqual((await listInbox({ projects: root })).map((find) => find.text), pasted.map((find) => find.text).reverse());

  assert.equal(await markUsed(pasted[0]!.id, '2026-12-09', { projects: root }), true);
  assert.equal(await markUsed(pasted[1]!.id, 'tomorrow', { projects: root }), false);
  assert.equal(await markUsed(pasted[1]!.id, '2026-13-45', { projects: root }), false);
  assert.equal(await markUsed('000000000000', '2026-12-09', { projects: root }), false);
  assert.deepEqual((await listInbox({ projects: root })).filter((find) => find.used).map((find) => [find.id, find.used]), [[pasted[0]!.id, '2026-12-09']]);

  assert.equal(await dropFromInbox(pasted[7]!.id, { projects: root }), true);
  assert.equal(await dropFromInbox(pasted[7]!.id, { projects: root }), false);
  assert.equal(await dropFromInbox('../../etc', { projects: root }), false);
  assert.equal((await listInbox({ projects: root })).length, 7);

  // A screenshot outlives its find: a show already made may still point at it.
  const shot = await addToInbox({ pictureDataUrl: dataUrl('image/png', picture(PNG, 256, 9)) }, { fetch, now: NOW, projects: root });
  assert.equal(await dropFromInbox(shot.id, { projects: root }), true);
  assert.ok(await readPicture(shot.pictureId!, { projects: root }));
});

test('a file with a broken line in it still gives every find that can be read', async () => {
  const root = folder();
  fs.mkdirSync(path.dirname(inboxFile(root)), { recursive: true });
  const good = { id: 'aaaaaaaaaaaa', at: '2026-12-08T10:00:00.000Z', text: 'An older find.', via: 'X', author: '@someone' };
  fs.writeFileSync(
    inboxFile(root),
    [
      JSON.stringify(good),
      '{ "id": "bbbbbbbbbbbb", "at": "2026-12-08T11:00:00.000Z", "text": "cut off mid',
      JSON.stringify({ id: 'not-an-id', at: '2026-12-08T12:00:00.000Z', text: 'no id worth the name' }),
      JSON.stringify({ id: 'cccccccccccc', at: 'whenever', text: 'no time' }),
      JSON.stringify({ id: 'dddddddddddd', at: '2026-12-08T13:00:00.000Z', url: 'file:///etc/passwd', pictureId: '../../secrets', used: 'soon', embeddable: 'maybe', text: 'Odd fields are dropped, the find is kept.' }),
      JSON.stringify(good),
      '',
    ].join('\n'),
  );
  assert.deepEqual(await listInbox({ projects: root }), [{ id: 'dddddddddddd', at: '2026-12-08T13:00:00.000Z', text: 'Odd fields are dropped, the find is kept.' }, good]);
  // The next paste writes the file clean.
  await addToInbox({ text: 'A new find.' }, { fetch: web().fetch, now: NOW, projects: root });
  const lines = fs.readFileSync(inboxFile(root), 'utf8').trim().split('\n');
  assert.equal(lines.length, 3);
  assert.ok(lines.every((line) => JSON.parse(line).id));
  assert.equal(await listInbox({ projects: folder() }).then((finds) => finds.length), 0);
});
