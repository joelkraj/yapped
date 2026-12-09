import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createWatchWindow, WATCH_WINDOW_TITLE, type WatchHost, type WatchTarget } from '../../studio/src/production/watch-window.js';
import { forwardedKey, fromTheOtherEnd, isWatchMessage, readFromWatch, readToWatch, readWatchItem, type WatchItem, type WatchKey, type WatchReport } from '../../studio/src/watch/protocol.js';
import { ARM_LINE, BLOCKED_LINE, cardOf, clipKey, emptyWatch, HEARTBEAT_MS, reduceWatch, stateMessage, watchTeller, watchView, type WatchAction, type WatchState } from '../../studio/src/watch/state.js';

/**
 * The watch window (studio/src/watch) and the studio's side of it (studio/src/production/watch-window.ts):
 * what the two say to each other, what the window draws, when it tells the studio where it stands, and
 * what the page is made of. The player's address is in studio-watch-embed.test.ts.
 */

const studio = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'studio');
const ORIGIN = 'http://localhost:4747';
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const clip: WatchItem = { id: 'clip-1', kind: 'video', title: 'He ate the whole thing', source: 'Some Channel', embed: { provider: 'youtube', videoId: 'dQw4w9WgXcQ', startSec: 30 } };
const headline: WatchItem = { id: 'news-1', kind: 'headline', title: 'A streamer bought a zoo', source: 'Dexerto' };
const post: WatchItem = { id: 'post-1', kind: 'post', title: 'I am never doing a sub...', source: 'pasted', text: 'I am never doing a subathon again.\nThirty days. THIRTY.', author: '@somebody', via: 'X' };
const run = (actions: WatchAction[], from: WatchState = emptyWatch()) => actions.reduce(reduceWatch, from);

test('only messages marked as the watch window\'s, and exactly of a known kind, are taken', () => {
  assert.equal(isWatchMessage({ yapped: 'watch', type: 'play' }), true);
  for (const data of [null, undefined, 'play', 7, [], { type: 'play' }, { yapped: 'other', type: 'play' }, { yapped: 'watch' }, { yapped: 'watch', type: 3 }]) {
    assert.equal(isWatchMessage(data), false);
    assert.equal(readToWatch(data), null);
    assert.equal(readFromWatch(data), null);
  }
  // To the window.
  assert.deepEqual(readToWatch({ yapped: 'watch', type: 'show', item: null }), { yapped: 'watch', type: 'show', item: null });
  assert.deepEqual(readToWatch({ yapped: 'watch', type: 'show', item: headline }), { yapped: 'watch', type: 'show', item: headline });
  assert.deepEqual(readToWatch({ yapped: 'watch', type: 'cue', atSec: 42.5 }), { yapped: 'watch', type: 'cue', atSec: 42.5 });
  assert.deepEqual(readToWatch({ yapped: 'watch', type: 'play', extra: 'x' }), { yapped: 'watch', type: 'play' });
  assert.deepEqual(readToWatch({ yapped: 'watch', type: 'pause' }), { yapped: 'watch', type: 'pause' });
  assert.deepEqual(readToWatch({ yapped: 'watch', type: 'report' }), { yapped: 'watch', type: 'report' });
  for (const bad of [
    { yapped: 'watch', type: 'show' },
    { yapped: 'watch', type: 'show', item: 'a string' },
    { yapped: 'watch', type: 'show', item: { ...headline, kind: 'advert' } },
    { yapped: 'watch', type: 'show', item: { ...headline, id: '../../x' } },
    { yapped: 'watch', type: 'cue' },
    { yapped: 'watch', type: 'cue', atSec: -1 },
    { yapped: 'watch', type: 'cue', atSec: '12' },
    { yapped: 'watch', type: 'cue', atSec: Number.POSITIVE_INFINITY },
    { yapped: 'watch', type: 'navigate', url: 'https://example.com' },
    // The window's own messages are not orders to it.
    { yapped: 'watch', type: 'ready' },
    { yapped: 'watch', type: 'state', state: 'playing', itemId: 'clip-1', atSec: 1, armed: true, hidden: false },
  ]) {
    assert.equal(readToWatch(bad), null, JSON.stringify(bad));
  }
  // From the window.
  assert.deepEqual(readFromWatch({ yapped: 'watch', type: 'ready' }), { yapped: 'watch', type: 'ready' });
  assert.deepEqual(readFromWatch({ yapped: 'watch', type: 'key', key: 'Space' }), { yapped: 'watch', type: 'key', key: 'Space' });
  const report: WatchReport = { yapped: 'watch', type: 'state', state: 'blocked', itemId: 'clip-1', atSec: 0, code: 150, armed: true, hidden: false };
  assert.deepEqual(readFromWatch({ ...report, extra: 'x' }), report);
  assert.deepEqual(readFromWatch({ ...report, state: 'idle', itemId: null, code: undefined }), { yapped: 'watch', type: 'state', state: 'idle', itemId: null, atSec: 0, armed: true, hidden: false });
  for (const bad of [
    { yapped: 'watch', type: 'key', key: 'Enter' },
    { yapped: 'watch', type: 'key' },
    { ...report, state: 'rewinding' },
    { ...report, itemId: 7 },
    { ...report, atSec: -3 },
    { ...report, armed: 'yes' },
    { ...report, hidden: undefined },
    { yapped: 'watch', type: 'show', item: null },
  ]) {
    assert.equal(readFromWatch(bad), null, JSON.stringify(bad));
  }
});

test('each window listens only to the other one, and only from the studio\'s own address', () => {
  const opener = { name: 'studio' };
  const mine = { origin: ORIGIN, other: opener };
  assert.equal(fromTheOtherEnd({ origin: ORIGIN, source: opener }, mine), true);
  assert.equal(fromTheOtherEnd({ origin: 'https://www.youtube-nocookie.com', source: opener }, mine), false, 'another site');
  assert.equal(fromTheOtherEnd({ origin: 'http://127.0.0.1:4747', source: opener }, mine), false, 'the same computer under another name is another address');
  assert.equal(fromTheOtherEnd({ origin: ORIGIN, source: { name: 'the player frame' } }, mine), false, 'another window');
  assert.equal(fromTheOtherEnd({ origin: ORIGIN, source: null }, { origin: ORIGIN, other: null }), false, 'a watch page nobody opened listens to no one');
});

test('an item carries only words to draw, a YouTube id, or a picture handed over as a data address', () => {
  const messy = readWatchItem({
    id: 'post-9',
    kind: 'post',
    title: `  A   title\u0000with\tnoise ${'x'.repeat(200)}`,
    source: 's'.repeat(100),
    text: `first line\r\nsecond line\n\n\n\n\nthird\u0007 line ${'y'.repeat(700)}`,
    author: ` @${'a'.repeat(80)} `,
    via: 'X'.repeat(30),
    embed: { provider: 'youtube', videoId: 'dQw4w9WgXcQ', endSec: 50, autoplay: 1 },
    pictureDataUrl: PNG,
    // Private things the desk never sends, and that would not be taken if it did.
    why: 'private',
    angle: 'private',
    cohost: 'private',
    summary: 'private',
    beats: [{ note: 'private' }],
    url: 'https://example.com/private',
  });
  assert.ok(messy);
  assert.deepEqual(Object.keys(messy).sort(), ['author', 'embed', 'id', 'kind', 'pictureDataUrl', 'source', 'text', 'title', 'via']);
  assert.equal(messy.title.length, 120);
  assert.ok(messy.title.startsWith('A title with noise x'));
  assert.equal(messy.source.length, 60);
  assert.equal(messy.text!.length, 600);
  assert.ok(messy.text!.startsWith('first line\nsecond line\n\nthird line y'));
  assert.equal(messy.author!.length, 60);
  assert.equal(messy.via!.length, 20);
  assert.deepEqual(messy.embed, { provider: 'youtube', videoId: 'dQw4w9WgXcQ', endSec: 50 });
  assert.equal(messy.pictureDataUrl, PNG);
  assert.ok(!JSON.stringify(messy).includes('private'));

  // A picture that is not a data address of an image is dropped; the item is still drawn, as a plain card.
  for (const pictureDataUrl of [
    'https://example.com/shot.png',
    'http://localhost:4747/api/stream/inbox/picture/abc',
    '/media/shot.png',
    'javascript:alert(1)',
    'data:text/html;base64,PGgxPmhpPC9oMT4=',
    'data:image/svg+xml;base64,PHN2Zy8+',
    'data:image/png;base64,not base64 at all',
    `data:image/png;base64,${'A'.repeat(16_000_001)}`,
    42,
  ]) {
    const item = readWatchItem({ ...post, pictureDataUrl });
    assert.ok(item, 'the item itself is kept');
    assert.equal('pictureDataUrl' in item, false, String(pictureDataUrl).slice(0, 60));
  }
  // A clip that is not a YouTube id is dropped the same way: the item becomes a card.
  assert.equal('embed' in readWatchItem({ ...clip, embed: { provider: 'vimeo', videoId: '123' } })!, false);
  assert.equal('embed' in readWatchItem({ ...clip, embed: { provider: 'youtube', videoId: 'https://evil.example' } })!, false);
  // Not an item at all.
  for (const raw of [null, 'x', {}, { id: 'a', kind: 'headline' }, { id: 'a', kind: 'headline', title: '   ', source: 'x' }, { ...headline, id: '' }, { ...headline, id: 'a b' }, { ...headline, kind: 'game' }]) {
    assert.equal(readWatchItem(raw), null, JSON.stringify(raw));
  }
});

test('before any click the window says it is not armed; a click arms it, and hiding and showing are told', () => {
  const fresh = emptyWatch();
  assert.deepEqual(stateMessage(fresh), { yapped: 'watch', type: 'state', state: 'idle', itemId: null, atSec: 0, armed: false, hidden: false });
  assert.equal(watchView(fresh).arm, true, `"${ARM_LINE}" is up`);
  // A clip put up and even playing before the click is still reported as not armed.
  const unclicked = run([{ type: 'show', item: clip }, { type: 'player', state: 'playing', atSec: 31.26 }]);
  assert.deepEqual(stateMessage(unclicked), { yapped: 'watch', type: 'state', state: 'playing', itemId: 'clip-1', atSec: 31.3, armed: false, hidden: false });
  assert.equal(watchView(unclicked).arm, true);
  const clicked = reduceWatch(unclicked, { type: 'armed' });
  assert.equal(stateMessage(clicked).armed, true);
  assert.equal(watchView(clicked).arm, false);
  assert.equal(reduceWatch(clicked, { type: 'armed' }), clicked, 'a second click changes nothing');
  // Showing another item does not undo the click.
  assert.equal(reduceWatch(clicked, { type: 'show', item: headline }).armed, true);
  const hidden = reduceWatch(clicked, { type: 'hidden', hidden: true });
  assert.equal(stateMessage(hidden).hidden, true);
  assert.equal(stateMessage(hidden).state, 'playing', 'a hidden window is still playing');
  assert.equal(stateMessage(reduceWatch(hidden, { type: 'hidden', hidden: false })).hidden, false);
  assert.equal(stateMessage(emptyWatch(true)).hidden, true, 'a window opened behind another says so from the start');
});

test('a clip is the player; a headline, a topic and a post are cards, never the slate; nothing is the slate', () => {
  assert.deepEqual(watchView(emptyWatch()), { screen: 'slate', arm: true });
  const playing = watchView(run([{ type: 'show', item: clip }]));
  assert.deepEqual(playing, { screen: 'player', arm: true, clip: clipKey(clip), embed: { provider: 'youtube', videoId: 'dQw4w9WgXcQ', startSec: 30 } });
  assert.equal(clipKey(clip), 'clip-1:dQw4w9WgXcQ:30:0');

  const news = watchView(run([{ type: 'show', item: headline }]));
  assert.equal(news.screen, 'card');
  assert.deepEqual(news.screen === 'card' && news.card, { label: 'Headline', title: 'A streamer bought a zoo', text: null, author: null, via: null, source: 'Dexerto', picture: null, size: 'short' });
  assert.equal(news.screen === 'card' && news.line, null);
  for (const kind of ['headline', 'topic', 'post', 'video'] as const) {
    const view = watchView(run([{ type: 'show', item: { ...headline, kind } }]));
    assert.equal(view.screen, 'card', `a ${kind} with no clip is a card`);
  }
  assert.equal(cardOf({ ...headline, kind: 'topic' }).label, 'Topic');

  // A post: who wrote it, where, and its own words; a title that is only its first words is not drawn twice.
  const said = cardOf(post);
  assert.deepEqual(said, { label: 'Post', title: null, text: post.text, author: '@somebody', via: 'via X', source: 'pasted', picture: null, size: 'short' });
  assert.equal(cardOf({ ...post, title: 'Kai on the subathon' }).title, 'Kai on the subathon');
  assert.equal(cardOf({ ...post, source: 'x' }).source, null, 'where it is from is not said twice');
  assert.equal(cardOf({ ...post, text: 'w'.repeat(200) }).size, 'medium');
  assert.equal(cardOf({ ...post, text: 'w'.repeat(600) }).size, 'long');
  // A screenshot fills the card.
  assert.equal(cardOf({ ...post, pictureDataUrl: PNG }).picture, PNG);

  // Taking the item down is the slate again.
  assert.equal(watchView(run([{ type: 'show', item: headline }, { type: 'show', item: null }])).screen, 'slate');
});

test('a clip that will not play becomes its own card with one line, and is reported blocked with the number', () => {
  const blocked = run([{ type: 'show', item: clip }, { type: 'armed' }, { type: 'blocked', code: 150 }]);
  assert.deepEqual(stateMessage(blocked), { yapped: 'watch', type: 'state', state: 'blocked', itemId: 'clip-1', atSec: 0, code: 150, armed: true, hidden: false });
  const view = watchView(blocked);
  assert.equal(view.screen, 'card', 'viewers still see what it is');
  assert.equal(view.screen === 'card' && view.card.title, 'He ate the whole thing');
  assert.equal(view.screen === 'card' && view.card.source, 'Some Channel');
  assert.equal(view.screen === 'card' && view.line, BLOCKED_LINE);
  assert.equal(BLOCKED_LINE, 'This one cannot be played here');
  // The player that never loaded gives no number.
  assert.equal('code' in stateMessage(run([{ type: 'show', item: clip }, { type: 'blocked' }])), false);
  // Anything late from the player that was taken down is dropped.
  assert.equal(reduceWatch(blocked, { type: 'player', state: 'playing', atSec: 3 }), blocked);
  // The same item sent again stays blocked; another item starts clean.
  assert.equal(reduceWatch(blocked, { type: 'show', item: { ...clip } }), blocked);
  const next = reduceWatch(blocked, { type: 'show', item: { ...clip, id: 'clip-2' } });
  assert.equal(next.play, 'idle');
  assert.equal(next.code, null);
  // Asked to play it all the same, the window tries once more with a new player (and may be blocked again).
  const again = reduceWatch(blocked, { type: 'retry' });
  assert.equal(watchView(again).screen, 'player');
  assert.deepEqual(stateMessage(again), { yapped: 'watch', type: 'state', state: 'idle', itemId: 'clip-1', atSec: 0, armed: true, hidden: false });
  assert.equal(reduceWatch(reduceWatch(again, { type: 'player', state: 'playing', atSec: 30 }), { type: 'retry' }).play, 'playing', 'a clip that is playing is not started over');
  // A card has no player: nothing can block it, play it or try it again.
  const card = run([{ type: 'show', item: headline }]);
  assert.equal(reduceWatch(card, { type: 'blocked', code: 5 }), card);
  assert.equal(reduceWatch(card, { type: 'player', state: 'playing', atSec: 1 }), card);
  assert.equal(reduceWatch(card, { type: 'retry' }), card);
});

test('the same item sent again changes nothing that is playing; another item starts from the top', () => {
  const playing = run([{ type: 'show', item: clip }, { type: 'armed' }, { type: 'player', state: 'playing', atSec: 44 }]);
  assert.equal(reduceWatch(playing, { type: 'show', item: { ...clip, embed: { ...clip.embed! } } }), playing);
  // Its words changed (or its picture arrived) but it is the same clip: it keeps playing.
  const retitled = reduceWatch(playing, { type: 'show', item: { ...clip, title: 'He ate ALL of it' } });
  assert.equal(retitled.play, 'playing');
  assert.equal(retitled.atSec, 44);
  assert.equal(retitled.item?.title, 'He ate ALL of it');
  assert.equal(clipKey(retitled.item), clipKey(playing.item));
  // Another part of the same video is another clip.
  const other = reduceWatch(playing, { type: 'show', item: { ...clip, embed: { ...clip.embed!, startSec: 90 } } });
  assert.equal(other.play, 'idle');
  assert.equal(other.atSec, 0);
  assert.notEqual(clipKey(other.item), clipKey(playing.item));
  assert.equal(clipKey(headline), '');
  assert.equal(clipKey(null), '');
  // The position only moves while it plays.
  assert.equal(reduceWatch(playing, { type: 'at', atSec: 49.04 }).atSec, 49);
  const paused = reduceWatch(playing, { type: 'player', state: 'paused', atSec: 50 });
  assert.equal(reduceWatch(paused, { type: 'at', atSec: 99 }), paused);
  assert.equal(reduceWatch(paused, { type: 'player', state: 'ended', atSec: 212 }).play, 'ended');
});

test('the studio is told on every change, and every five seconds while a clip plays', () => {
  let now = 1_000_000;
  const sent: WatchReport[] = [];
  const teller = watchTeller((message) => sent.push(message), () => now);
  let state = emptyWatch();
  const step = (action: WatchAction) => (state = reduceWatch(state, action));

  // Loaded: it says where it stands once.
  teller.told(state);
  assert.equal(sent.length, 1);
  assert.equal(teller.changed(state), false, 'nothing changed, nothing said');
  assert.equal(teller.due(state), false, 'no heartbeat while nothing plays');
  now += 60_000;
  assert.equal(teller.due(state), false);

  assert.equal(teller.changed(step({ type: 'armed' })), true);
  assert.equal(teller.changed(step({ type: 'show', item: clip })), true);
  assert.equal(teller.changed(step({ type: 'player', state: 'playing', atSec: 30 })), true);
  assert.deepEqual(sent.map((message) => `${message.state}:${message.itemId}:${message.armed}`), ['idle:null:false', 'idle:null:true', 'idle:clip-1:true', 'playing:clip-1:true']);

  // Playing: nothing for five seconds, then a heartbeat with where it has got to.
  now += HEARTBEAT_MS - 1;
  assert.equal(teller.due(state), false);
  assert.equal(teller.changed(step({ type: 'at', atSec: 34.9 })), false, 'the position alone is not a change');
  now += 1;
  assert.equal(teller.due(state), true);
  teller.told(step({ type: 'at', atSec: 35 }));
  assert.equal(sent.at(-1)!.atSec, 35);
  assert.equal(teller.due(state), false, 'the next one is five seconds after the last thing said');
  now += HEARTBEAT_MS;
  assert.equal(teller.due(state), true);
  // Anything said in between (it was hidden) puts the heartbeat off: the studio has just heard from it.
  assert.equal(teller.changed(step({ type: 'hidden', hidden: true })), true);
  assert.equal(teller.due(state), false);

  // Paused: said at once, and no heartbeat after.
  now += 2000;
  assert.equal(teller.changed(step({ type: 'player', state: 'paused', atSec: 41.2 })), true);
  assert.deepEqual(sent.at(-1), { yapped: 'watch', type: 'state', state: 'paused', itemId: 'clip-1', atSec: 41.2, armed: true, hidden: true });
  now += 10 * HEARTBEAT_MS;
  assert.equal(teller.due(state), false);
  assert.equal(HEARTBEAT_MS, 5000);
});

test('the watch window passes back the desk\'s six keys, pressed on their own, once', () => {
  const keys: [Parameters<typeof forwardedKey>[0], WatchKey | null][] = [
    [{ key: ' ', code: 'Space' }, 'Space'],
    [{ key: 'ArrowRight' }, 'ArrowRight'],
    [{ key: 'ArrowLeft' }, 'ArrowLeft'],
    [{ key: 'l' }, 'L'],
    [{ key: 's' }, 'S'],
    [{ key: 'c' }, 'C'],
    // Caps Lock on.
    [{ key: 'L' }, 'L'],
    // Not the desk's keys.
    [{ key: 'ArrowUp' }, null],
    [{ key: 'Enter' }, null],
    [{ key: 'Escape' }, null],
    [{ key: 'k' }, null],
    [{ key: 'F5' }, null],
    [{ key: 'Shift' }, null],
    // With something held they belong to the browser (copy, save, reload).
    [{ key: 'c', ctrlKey: true }, null],
    [{ key: 's', metaKey: true }, null],
    [{ key: 'ArrowLeft', altKey: true }, null],
    [{ key: 'L', shiftKey: true }, null],
    // A key held down counts once.
    [{ key: ' ', code: 'Space', repeat: true }, null],
  ];
  for (const [event, expected] of keys) assert.equal(forwardedKey(event), expected, JSON.stringify(event));
});

/** A stand-in for the studio's window and the windows it opens. */
function fakeStudio() {
  const windows: (WatchTarget & { got: unknown[]; origins: string[]; focused: number; went: string[]; closed: boolean; pathname: string })[] = [];
  let heard: Parameters<WatchHost['listen']>[0] = () => undefined;
  let existing: (typeof windows)[number] | null = null;
  let blocked = false;
  const opened: [string, string, string][] = [];
  const makeWindow = (pathname: string) => {
    const made = {
      got: [] as unknown[],
      origins: [] as string[],
      focused: 0,
      went: [] as string[],
      closed: false,
      pathname,
      location: {
        get pathname() {
          return made.pathname;
        },
        replace(url: string) {
          made.went.push(url);
          made.pathname = new URL(url).pathname;
        },
      },
      postMessage(message: unknown, targetOrigin: string) {
        made.got.push(message);
        made.origins.push(targetOrigin);
      },
      focus() {
        made.focused += 1;
      },
    };
    windows.push(made);
    return made;
  };
  const host: WatchHost = {
    origin: ORIGIN,
    open: (url, name, features) => {
      opened.push([url, name, features]);
      if (blocked) return null;
      return existing ?? makeWindow('blank');
    },
    listen: (listener) => void (heard = listener),
  };
  return {
    host,
    windows,
    opened,
    makeWindow,
    /** A watch window left open by a studio that was reloaded. */
    leaveOpen: () => (existing = makeWindow('/watch.html')),
    block: () => void (blocked = true),
    say: (source: unknown, data: unknown, origin = ORIGIN) => heard({ origin, source, data }),
  };
}

test('the studio opens the watch page in a window of its own and gives it the item that is up once it is ready', () => {
  const studio = fakeStudio();
  const watch = createWatchWindow(studio.host);
  assert.equal(watch.isOpen(), false);
  assert.equal(watch.lastState(), null);
  // The desk put an item up before the window was open: nothing to send it to, but it is remembered.
  assert.equal(watch.show(headline), false);
  assert.equal(watch.play(), false);

  assert.equal(watch.open(), true);
  assert.deepEqual(studio.opened, [['', 'yapped-watch', 'popup,width=1344,height=756']]);
  const win = studio.windows[0]!;
  assert.deepEqual(win.went, [`${ORIGIN}/watch.html`], 'a new window is sent to the watch page');
  assert.equal(win.focused, 1);
  assert.equal(watch.isOpen(), true);
  assert.deepEqual(win.got, [], 'nothing is sent to a page that has not loaded');

  studio.say(win, { yapped: 'watch', type: 'ready' });
  assert.deepEqual(win.got, [{ yapped: 'watch', type: 'show', item: headline }]);
  assert.deepEqual(win.origins, [ORIGIN], "messages go to the studio's own address only");

  // Open again: the same window comes to the front; nothing is opened or loaded again.
  assert.equal(watch.open(), true);
  assert.equal(studio.opened.length, 1);
  assert.equal(win.focused, 2);
  assert.equal(win.went.length, 1);

  assert.equal(watch.show(clip), true);
  assert.equal(watch.cue(95), true);
  assert.equal(watch.play(), true);
  assert.equal(watch.pause(), true);
  assert.equal(watch.show(null), true);
  assert.deepEqual(win.got.slice(1), [
    { yapped: 'watch', type: 'show', item: clip },
    { yapped: 'watch', type: 'cue', atSec: 95 },
    { yapped: 'watch', type: 'play' },
    { yapped: 'watch', type: 'pause' },
    { yapped: 'watch', type: 'show', item: null },
  ]);
  // Every one of them is something the page takes.
  for (const message of win.got) assert.ok(readToWatch(message), JSON.stringify(message));

  // The page was loaded again (F5 in the watch window): it is given what is up now, which is nothing.
  studio.say(win, { yapped: 'watch', type: 'ready' });
  assert.deepEqual(win.got.at(-1), { yapped: 'watch', type: 'show', item: null });

  // Closed by hand: the desk can tell, and nothing is sent into it.
  win.closed = true;
  assert.equal(watch.isOpen(), false);
  assert.equal(watch.show(headline), false);
  assert.equal(watch.open(), true);
  assert.equal(studio.windows.length, 2, 'a closed window is opened anew');
});

test('the studio hears the window\'s state and keys, from that window and that address only', () => {
  const studio = fakeStudio();
  const watch = createWatchWindow(studio.host);
  const states: WatchReport[] = [];
  const keys: WatchKey[] = [];
  const stopStates = watch.onState((state) => states.push(state));
  watch.onState(() => {
    throw new Error('one listener failing does not stop the others');
  });
  const stopKeys = watch.onKey((key) => keys.push(key));
  const errors: unknown[] = [];
  const logged = console.error;
  console.error = (...args: unknown[]) => void errors.push(args);
  try {
    watch.open();
    const win = studio.windows[0]!;
    const playing: WatchReport = { yapped: 'watch', type: 'state', state: 'playing', itemId: 'clip-1', atSec: 12, armed: true, hidden: false };
    studio.say(win, playing);
    studio.say(win, { yapped: 'watch', type: 'key', key: 'ArrowRight' });
    assert.deepEqual(states, [playing]);
    assert.deepEqual(keys, ['ArrowRight']);
    assert.deepEqual(watch.lastState(), playing);
    assert.equal(errors.length, 1);

    // Another window, another address, or something that is not a message of the window's: not heard.
    const stranger = studio.makeWindow('/watch.html');
    studio.say(stranger, { ...playing, state: 'paused' });
    studio.say(win, { ...playing, state: 'paused' }, 'https://www.youtube-nocookie.com');
    studio.say(win, { ...playing, state: 'paused' }, 'http://127.0.0.1:4747');
    studio.say(win, { yapped: 'watch', type: 'key', key: 'Enter' });
    studio.say(win, { event: 'onStateChange', info: 1 });
    studio.say(win, 'play');
    assert.equal(states.length, 1);
    assert.equal(keys.length, 1);

    stopStates();
    stopKeys();
    studio.say(win, { ...playing, state: 'ended' });
    studio.say(win, { yapped: 'watch', type: 'key', key: 'Space' });
    assert.equal(states.length, 1);
    assert.equal(keys.length, 1);
    assert.equal(watch.lastState()?.state, 'ended', 'what it last said is still kept');
    win.closed = true;
    assert.equal(watch.lastState(), null);
  } finally {
    console.error = logged;
  }
});

test('a studio that was reloaded finds its watch window again without loading it again', () => {
  // By the button: the window is found by its name and left as it is.
  const first = fakeStudio();
  const left = first.leaveOpen();
  const watch = createWatchWindow(first.host);
  assert.equal(watch.open(), true);
  assert.deepEqual(left.went, [], 'the page is not loaded again: the picture stays up and the click still counts');
  assert.deepEqual(left.got, [{ yapped: 'watch', type: 'report' }], 'it is asked where it stands');
  const paused: WatchReport = { yapped: 'watch', type: 'state', state: 'paused', itemId: 'clip-1', atSec: 80, armed: true, hidden: false };
  first.say(left, paused);
  assert.deepEqual(watch.lastState(), paused);

  // When the desk has already said what is up, the window is given that instead (it answers with its state).
  const second = fakeStudio();
  const again = second.leaveOpen();
  const desk = createWatchWindow(second.host);
  desk.show(clip);
  desk.open();
  assert.deepEqual(again.got, [{ yapped: 'watch', type: 'show', item: clip }]);

  // By itself: a window nobody is holding speaks (its heartbeat while a clip plays) and is taken back.
  const third = fakeStudio();
  const orphan = third.makeWindow('/watch.html');
  const heardBy = createWatchWindow(third.host);
  const states: WatchReport[] = [];
  heardBy.onState((state) => states.push(state));
  assert.equal(heardBy.isOpen(), false);
  third.say(orphan, { ...paused, state: 'playing' }, 'https://example.com');
  assert.equal(heardBy.isOpen(), false, 'not from another address');
  third.say(orphan, { ...paused, state: 'playing' });
  assert.equal(heardBy.isOpen(), true);
  assert.equal(states.length, 1);
  assert.equal(heardBy.pause(), true);
  assert.deepEqual(orphan.got, [{ yapped: 'watch', type: 'pause' }]);
  assert.equal(third.opened.length, 0);
});

test('a browser that will not open the window says so', () => {
  const studio = fakeStudio();
  studio.block();
  const watch = createWatchWindow(studio.host);
  assert.equal(watch.open(), false);
  assert.equal(watch.isOpen(), false);
  assert.equal(watch.show(headline), false);
});

test('the watch page is made only of the watch window: its title is what OBS matches, and it has nothing of the engine', () => {
  const page = fs.readFileSync(path.join(studio, 'watch.html'), 'utf8');
  assert.equal(page.match(/<title>([^<]*)<\/title>/)?.[1], 'Yapped watch');
  assert.equal(WATCH_WINDOW_TITLE, 'Yapped watch');
  assert.match(page, /<meta name="referrer" content="strict-origin-when-cross-origin"/);
  assert.deepEqual([...page.matchAll(/src="([^"]+)"/g)].map((match) => match[1]), ['/src/watch/main.tsx']);
  assert.match(fs.readFileSync(path.join(studio, 'vite.config.ts'), 'utf8'), /watch: fileURLToPath\(new URL\('\.\/watch\.html', import\.meta\.url\)\)/);

  const dir = path.join(studio, 'src', 'watch');
  const files = fs.readdirSync(dir);
  assert.deepEqual(files.sort(), ['Watch.tsx', 'embed.ts', 'main.tsx', 'player.ts', 'protocol.ts', 'state.ts', 'watch.css']);
  for (const name of files) {
    const text = fs.readFileSync(path.join(dir, name), 'utf8');
    // It reads no key of the engine's and calls none of its routes: it only talks to the window that opened it.
    assert.ok(!text.includes('/api'), `${name} calls no engine route`);
    assert.ok(!/token/i.test(text), `${name} reads no engine key`);
    assert.ok(!/engineFetch|localStorage|sessionStorage|document\.cookie|WebSocket|\bfetch\(|XMLHttpRequest/.test(text), `${name} reaches nothing but its opener`);
    for (const [, from] of text.matchAll(/^import[^'"]*['"]([^'"]+)['"]/gm)) {
      assert.ok(['react', 'react-dom/client', './watch.css'].includes(from!) || /^\.\/[A-Za-z]+$/.test(from!), `${name} imports ${from}`);
    }
  }
  // One frame, made in one place, at one address, allowed to start playing and to play protected videos.
  const sources = files.filter((name) => /\.tsx?$/.test(name)).map((name) => [name, fs.readFileSync(path.join(dir, name), 'utf8')] as const);
  assert.deepEqual(sources.filter(([, text]) => /createElement\('iframe'\)|<iframe/.test(text)).map(([name]) => name), ['player.ts']);
  const player = sources.find(([name]) => name === 'player.ts')![1];
  assert.match(player, /frame\.src = address;/);
  assert.match(player, /const address = youtubeEmbedUrl\(embed, origin\);/);
  assert.match(player, /frame\.allow = 'autoplay; encrypted-media';/);
  assert.deepEqual([...new Set(sources.flatMap(([, text]) => [...text.matchAll(/https?:\/\/[a-z0-9.-]+/g)].map((match) => match[0])))].sort(), ['https://www.youtube-nocookie.com', 'https://www.youtube.com']);
  // Words are drawn as text: nothing from an item is ever put on the page as markup.
  for (const [name, text] of sources) assert.ok(!/dangerouslySetInnerHTML|innerHTML|document\.write|\beval\(/.test(text), `${name} draws words as text`);

  // The studio's side is the only thing outside the folder that knows the page, and it knows only the messages.
  const side = fs.readFileSync(path.join(studio, 'src', 'production', 'watch-window.ts'), 'utf8');
  assert.deepEqual([...side.matchAll(/^import[^'"]*['"]([^'"]+)['"]/gm)].map((match) => match[1]), ['../watch/protocol']);
});
