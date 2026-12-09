import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createWatchWindow, WATCH_WINDOW_TITLE, type WatchHost, type WatchTarget } from '../../studio/src/production/watch-window.js';
import { forwardedKey, fromTheOtherEnd, isWatchMessage, readFromWatch, readToWatch, readWatchItem, type FromWatch, type WatchItem, type WatchKey, type WatchReport } from '../../studio/src/watch/protocol.js';
import {
  ARM_LINE,
  BLOCKED_LINE,
  CARD_TITLE,
  CARD_WORDS,
  cardOf,
  clipKey,
  emptyWatch,
  HEARTBEAT_MS,
  linesAt,
  PAUSE_WAIT_MS,
  pauseTakenAsDone,
  playerName,
  reduceWatch,
  stateMessage,
  watchPage,
  watchTeller,
  watchView,
  type WatchAction,
  type WatchPlayer,
  type WatchState,
} from '../../studio/src/watch/state.js';

/**
 * The watch window (studio/src/watch) and the studio's side of it (studio/src/production/watch-window.ts):
 * what the two say to each other, what the window draws, when it tells the studio where it stands,
 * what the page does with each thing the browser hands it, and what the page is made of. The player's
 * address is in studio-watch-embed.test.ts.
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
  assert.deepEqual(playing, { screen: 'player', arm: true, name: '1:clip-1:dQw4w9WgXcQ:30:0', embed: { provider: 'youtube', videoId: 'dQw4w9WgXcQ', startSec: 30 } });
  assert.equal(clipKey(clip), 'clip-1:dQw4w9WgXcQ:30:0');

  const news = watchView(run([{ type: 'show', item: headline }]));
  assert.equal(news.screen, 'card');
  assert.deepEqual(news.screen === 'card' && news.card, { label: 'Headline', title: 'A streamer bought a zoo', text: null, author: null, via: null, source: 'Dexerto', picture: null, type: 76 });
  assert.equal(news.screen === 'card' && news.line, null);
  for (const kind of ['headline', 'topic', 'post', 'video'] as const) {
    const view = watchView(run([{ type: 'show', item: { ...headline, kind } }]));
    assert.equal(view.screen, 'card', `a ${kind} with no clip is a card`);
  }
  assert.equal(cardOf({ ...headline, kind: 'topic' }).label, 'Topic');

  // A post: who wrote it, where, and its own words; a title that is only its first words is not drawn twice.
  const said = cardOf(post);
  assert.deepEqual(said, { label: 'Post', title: null, text: post.text, author: '@somebody', via: 'via X', source: 'pasted', picture: null, type: 54 });
  assert.equal(cardOf({ ...post, title: 'Kai on the subathon' }).title, 'Kai on the subathon');
  assert.equal(cardOf({ ...post, source: 'x' }).source, null, 'where it is from is not said twice');
  // A screenshot fills the card.
  assert.equal(cardOf({ ...post, pictureDataUrl: PNG }).picture, PNG);

  // Taking the item down is the slate again.
  assert.equal(watchView(run([{ type: 'show', item: headline }, { type: 'show', item: null }])).screen, 'slate');
});

test('a card\'s words are drawn in type small enough for all their lines: smaller with paragraph breaks, and with a title above them', () => {
  const lorem = (length: number) => 'the quick brown fox jumps over a lazy dog while everyone in chat types the same thing again and again '.repeat(8).slice(0, length).trim();
  const by = { id: 'post-2', kind: 'post' as const, source: 'pasted', author: '@somebody', via: 'X' };
  const four = (each: number, last: number) => [lorem(each), lorem(each), lorem(each), lorem(last)].join('\n\n');

  // Lines are what take the room: a paragraph by its length against what one line holds, and every
  // blank line between paragraphs is a line too.
  assert.equal(linesAt('one line', 54, 0.5), 1);
  assert.equal(linesAt('w'.repeat(45), 54, 0.5), 1);
  assert.equal(linesAt('w'.repeat(46), 54, 0.5), 2);
  assert.equal(linesAt('w'.repeat(46), 27, 0.5), 1, 'type half the height holds twice as much on a line');
  assert.equal(linesAt('a\n\nb\n\nc', 54, 0.5), 5);
  assert.equal(linesAt('', 54, 0.5), 1);

  // The same 126 characters: three lines when run together, eleven as six short paragraphs.
  const hot = 'Hot take:\n\nStreaming is dead.\n\nShorts are dead.\n\nPodcasts are dead.\n\nThe only thing left is two guys and a robot.\n\nThat is it.';
  assert.equal(hot.length, 126);
  assert.equal(cardOf({ ...by, title: 'Hot take', text: hot.replace(/\n+/g, ' ') }).type, 54);
  assert.equal(cardOf({ ...by, title: 'Hot take', text: hot }).type, 32);
  // 300 characters in four paragraphs, and 600 with and without breaks. (Each of these was also drawn in
  // the real page at 1344x756, where all of its words fitted at this size.)
  assert.equal(cardOf({ ...by, title: lorem(20), text: lorem(300) }).type, 50);
  assert.equal(cardOf({ ...by, title: lorem(20), text: four(75, 69) }).type, 34);
  assert.equal(cardOf({ ...by, title: lorem(30), text: lorem(600) }).type, 36);
  assert.equal(cardOf({ ...by, title: lorem(30), text: four(150, 144) }).type, 32);
  // A title of its own above the words takes room from them, and a title of two lines takes more.
  const own = 'Kai on the subathon and what it cost him in the end';
  assert.equal(cardOf({ ...by, title: own, text: lorem(600) }).type, 34);
  assert.equal(cardOf({ ...by, title: own, text: four(150, 144) }).type, 28);
  assert.equal(cardOf({ ...by, title: `${own}, and what he says he would do differently now`, text: four(150, 144) }).type, 24);
  // With nobody named above them the words have that row's room as well.
  assert.equal(cardOf({ id: 'note-1', kind: 'post', title: 'A note of my own', source: 'me', text: lorem(600) }).type, 36);
  assert.equal(cardOf({ ...by, title: 'A note of my own', text: lorem(600) }).type, 34);

  // Never larger than the largest type nor smaller than the smallest. What cannot fit even then is the
  // page's to mark as cut (it measures what it drew).
  assert.equal(cardOf({ ...by, title: 'x', text: 'Yes.' }).type, CARD_WORDS.most);
  assert.equal(cardOf({ ...by, title: 'x', text: Array.from({ length: 60 }, (_, at) => `line ${at + 1}`).join('\n\n') }).type, CARD_WORDS.least);
  // A headline or a topic on its own is sized the same way, in its own larger type.
  assert.equal(cardOf({ ...headline, title: lorem(120) }).type, CARD_TITLE.most);
  assert.equal(cardOf({ ...headline, kind: 'topic', title: 'Subathons' }).type, 76);
  assert.deepEqual([CARD_WORDS.most, CARD_WORDS.least, CARD_TITLE.most, CARD_TITLE.least], [54, 24, 76, 44]);
  // The line heights the sizes are reckoned with are the ones the page draws with.
  const css = fs.readFileSync(path.join(studio, 'src', 'watch', 'watch.css'), 'utf8');
  assert.match(css, new RegExp(`^\\.w-text \\{[^}]*line-height: ${CARD_WORDS.line};`, 'm'));
  assert.match(css, new RegExp(`^\\.w-title \\{[^}]*line-height: ${CARD_TITLE.line};`, 'm'));
  assert.match(css, /^\.w-card \{[^}]*padding: 56px 64px 48px;[^}]*gap: 22px;/m, 'the room a card has is reckoned from these');
  // The tails of the last line's letters have room under them, so they are not cut flat.
  assert.match(css, /^\.w-title \{[^}]*padding-bottom: 0\.14em;/m);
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

test('a clip that is taken down and put straight back up is a new player, and so is a clip tried again', () => {
  const first = run([{ type: 'show', item: clip }, { type: 'armed' }, { type: 'player', state: 'playing', atSec: 44 }]);
  const name = playerName(first);
  assert.equal(name, '1:clip-1:dQw4w9WgXcQ:30:0');
  // Taken down (or changed for a headline) and put back: the same clip from the top, under another
  // name, so the page puts up another player and the one that was playing is not left running unheard.
  for (const between of [null, headline]) {
    const back = run([{ type: 'show', item: between }, { type: 'show', item: clip }], first);
    assert.equal(back.play, 'idle');
    assert.equal(back.atSec, 0);
    assert.equal(clipKey(back.item), clipKey(first.item), 'it is the same clip');
    assert.notEqual(playerName(back), name, 'and another player');
    const view = watchView(back);
    assert.equal(view.screen === 'player' && view.name, playerName(back));
  }
  // Sent again as it is, or with other words, it is the same player, which keeps playing.
  assert.equal(playerName(reduceWatch(first, { type: 'show', item: { ...clip } })), name);
  assert.equal(playerName(reduceWatch(first, { type: 'show', item: { ...clip, title: 'He ate ALL of it' } })), name);
  assert.equal(playerName(reduceWatch(first, { type: 'player', state: 'paused', atSec: 50 })), name);
  // Another part of the video, or the same video as another item, is another player.
  assert.notEqual(playerName(reduceWatch(first, { type: 'show', item: { ...clip, embed: { ...clip.embed!, startSec: 90 } } })), name);
  assert.notEqual(playerName(reduceWatch(first, { type: 'show', item: { ...clip, id: 'clip-2' } })), name);
  // No player should be up for the slate, a card, or a clip that would not play: there is no name.
  assert.equal(playerName(emptyWatch()), '');
  assert.equal(playerName(run([{ type: 'show', item: headline }])), '');
  const blocked = reduceWatch(first, { type: 'blocked', code: 150 });
  assert.equal(playerName(blocked), '');
  // Tried again, it is a new player, not the one that failed.
  const again = reduceWatch(blocked, { type: 'retry' });
  assert.notEqual(playerName(again), '');
  assert.notEqual(playerName(again), name);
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

/** A stand-in for a clip's player: it keeps what it was asked, and its clip moves on while it is `moving`. */
function fakePlayer(name: string) {
  const made: WatchPlayer & { name: string; calls: string[]; at: number; moving: boolean } = {
    name,
    calls: [],
    at: 0,
    moving: false,
    play: () => void made.calls.push('play'),
    pause: () => void made.calls.push('pause'),
    seek: (to) => void made.calls.push(`seek ${to}`),
    atSec: () => made.at,
  };
  return made;
}

/**
 * A stand-in for the browser round the watch page (watchPage): the studio's window that opened it, a
 * clock, and the players the page puts up. `redraw` does what the page does a moment after it is told
 * something: it takes down a player whose name is no longer the one to draw and puts up the one that is.
 */
function fakeBrowser(hidden = false) {
  let now = 50_000;
  let timers: { at: number; run: () => void }[] = [];
  const studioWindow = {
    closed: false,
    broken: false,
    got: [] as FromWatch[],
    origins: [] as string[],
    postMessage(message: unknown, targetOrigin: string) {
      if (studioWindow.broken) throw new Error('the studio window has gone');
      studioWindow.got.push(message as FromWatch);
      studioWindow.origins.push(targetOrigin);
    },
  };
  let opener: typeof studioWindow | null = studioWindow;
  const drawn: WatchState[] = [];
  const page = watchPage(
    {
      origin: ORIGIN,
      opener: () => opener,
      draw: (state) => void drawn.push(state),
      now: () => now,
      after: (ms, todo) => {
        const timer = { at: now + ms, run: todo };
        timers.push(timer);
        return () => void (timers = timers.filter((kept) => kept !== timer));
      },
    },
    hidden,
  );
  const players: ReturnType<typeof fakePlayer>[] = [];
  let up: ReturnType<typeof fakePlayer> | null = null;
  const redraw = () => {
    const view = watchView(page.state());
    const name = view.screen === 'player' ? view.name : '';
    if (up && up.name !== name) {
      page.playerDown(up.name);
      up.calls.push('taken down');
      up = null;
    }
    if (name && !up) {
      up = fakePlayer(name);
      players.push(up);
      page.playerUp(name, up);
    }
    return up;
  };
  const say = (data: unknown, from: { origin?: string; source?: unknown } = {}) => page.heard({ origin: from.origin ?? ORIGIN, source: 'source' in from ? from.source : studioWindow, data });
  return {
    page,
    studioWindow,
    players,
    drawn,
    /** Something arrives as a window message: from the studio's window at its own address unless said otherwise. */
    say,
    redraw,
    /** The studio says it and the page draws: the usual order of things. Gives the player that is up, if any. */
    tell(data: unknown) {
      say(data);
      return redraw();
    },
    /** A player reports what it is doing, as YouTube's does. */
    reports(player: ReturnType<typeof fakePlayer>, state: 'idle' | 'playing' | 'paused' | 'ended') {
      player.moving = state === 'playing';
      page.fromPlayer(player.name, state, player.at);
    },
    /** Time passes: what was put off is done when its time comes, and the page's once-a-second beat runs. */
    pass(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = timers.reduce((first, timer) => Math.min(first, timer.at), Number.POSITIVE_INFINITY);
        const next = Math.min(due, (Math.floor(now / 1000) + 1) * 1000);
        if (next > end) break;
        if (up?.moving) up.at += (next - now) / 1000;
        now = next;
        for (const timer of timers.filter((waiting) => waiting.at <= now)) {
          timers = timers.filter((kept) => kept !== timer);
          timer.run();
        }
        if (now % 1000 === 0) page.beat();
      }
      if (up?.moving) up.at += (end - now) / 1000;
      now = end;
    },
    nobodyOpened: () => void (opener = null),
    /** What the studio's window has been sent, in short: "playing@12:clip-1", "key Space", "ready". */
    told: () => studioWindow.got.map((message) => (message.type === 'state' ? `${message.state}@${message.atSec}:${message.itemId}` : message.type === 'key' ? `key ${message.key}` : 'ready')),
    /** The last state the studio's window was sent. */
    last: () => studioWindow.got.filter((message): message is WatchReport => message.type === 'state').at(-1),
  };
}

const SHOW_CLIP = { yapped: 'watch', type: 'show', item: clip };
const PLAY = { yapped: 'watch', type: 'play' };
const PAUSE = { yapped: 'watch', type: 'pause' };
const cue = (atSec: number) => ({ yapped: 'watch', type: 'cue', atSec });

test('the page listens only to the window that opened it, at its own address, and speaks only to that window', () => {
  const browser = fakeBrowser(true);
  browser.page.start();
  // Loaded behind another window: it says it is ready, and where it stands.
  assert.deepEqual(browser.studioWindow.got, [
    { yapped: 'watch', type: 'ready' },
    { yapped: 'watch', type: 'state', state: 'idle', itemId: null, atSec: 0, armed: false, hidden: true },
  ]);
  const show = { yapped: 'watch', type: 'show', item: headline };
  // Another window (the player's own frame, a stray tab), or the studio's window under another address.
  browser.say(show, { source: { name: 'the player frame' } });
  browser.say(show, { source: null });
  browser.say(show, { origin: 'https://www.youtube-nocookie.com' });
  browser.say(show, { origin: 'http://127.0.0.1:4747' });
  assert.equal(browser.page.state().item, null);
  assert.equal(browser.studioWindow.got.length, 2, 'and none of them is answered');
  browser.say(show);
  assert.equal(browser.page.state().item?.id, 'news-1');
  assert.deepEqual(browser.drawn.at(-1), browser.page.state(), 'what it took is what it draws');
  browser.page.seen(false);
  browser.page.touched();
  assert.equal(browser.page.key({ key: 's' }), true);
  assert.deepEqual(browser.told(), ['ready', 'idle@0:null', 'idle@0:news-1', 'idle@0:news-1', 'idle@0:news-1', 'key S']);
  // Every one of them went to the studio's window at the page's own address, never to "any address".
  assert.deepEqual([...new Set(browser.studioWindow.origins)], [ORIGIN]);
  assert.equal(browser.studioWindow.origins.length, 6);

  // A studio that has gone is not an error: the picture stays up, and nothing is sent after it.
  browser.studioWindow.closed = true;
  browser.page.seen(true);
  browser.studioWindow.closed = false;
  browser.studioWindow.broken = true;
  browser.page.seen(false);
  assert.equal(browser.studioWindow.got.length, 6);
  assert.equal(browser.page.state().item?.id, 'news-1');

  // A watch page nobody opened listens to no one and says nothing.
  const alone = fakeBrowser();
  alone.nobodyOpened();
  alone.page.start();
  alone.say(show);
  alone.say(show, { source: null });
  assert.equal(alone.page.state().item, null);
  assert.deepEqual(alone.studioWindow.got, []);
});

test('an item the window will not take leaves the last one up, and the studio is told which one that is', () => {
  const browser = fakeBrowser();
  browser.page.start();
  browser.tell({ yapped: 'watch', type: 'show', item: headline });
  const before = browser.told().length;
  // An id it cannot be, and an item with nothing in it to draw.
  browser.say({ yapped: 'watch', type: 'show', item: { ...headline, id: 'news 2', title: 'Second headline' } });
  assert.deepEqual(browser.told().slice(before), ['idle@0:news-1'], 'the answer names the item that is up, not the one sent');
  browser.say({ yapped: 'watch', type: 'show', item: { id: 'news-3', kind: 'headline', title: '   ', source: 'Dexerto' } });
  browser.say({ yapped: 'watch', type: 'show' });
  assert.deepEqual(browser.told().slice(before), ['idle@0:news-1', 'idle@0:news-1', 'idle@0:news-1']);
  assert.equal(browser.page.state().item?.title, 'A streamer bought a zoo');
  // Anything else that is not one of the studio's messages is ignored without a word.
  for (const data of [{ yapped: 'watch', type: 'cue' }, { yapped: 'watch', type: 'navigate', url: 'https://example.com' }, { type: 'show', item: headline }, 'show', null]) browser.say(data);
  assert.equal(browser.told().length, before + 3);
  // Asked where it stands, it says.
  browser.say({ yapped: 'watch', type: 'report' });
  assert.deepEqual(browser.told().slice(before + 3), ['idle@0:news-1']);
});

test('what the studio asks of a clip is done by its player, at once or as soon as that player is up', () => {
  const browser = fakeBrowser();
  browser.page.start();
  // Before the page has drawn the clip there is no player: what is asked waits for it, in order.
  browser.say(SHOW_CLIP);
  browser.say(cue(95));
  browser.say(PLAY);
  const first = browser.redraw()!;
  assert.deepEqual(first.calls, ['seek 95', 'play']);
  // Once it is up, each thing is done at once.
  browser.say(PAUSE);
  browser.say(cue(10));
  assert.deepEqual(first.calls, ['seek 95', 'play', 'pause', 'seek 10']);

  // Another clip: what is asked now is for its player, and what still waited for the one before (the
  // page had not drawn it yet) is not passed on.
  browser.say({ yapped: 'watch', type: 'show', item: { ...clip, id: 'clip-2' } });
  browser.say(cue(20));
  browser.say({ yapped: 'watch', type: 'show', item: { ...clip, id: 'clip-3' } });
  browser.say(cue(7));
  const third = browser.redraw()!;
  assert.deepEqual(third.calls, ['seek 7']);
  assert.equal(third.name, playerName(browser.page.state()));
  assert.deepEqual(first.calls, ['seek 95', 'play', 'pause', 'seek 10', 'taken down'], 'the player on the way out is asked nothing more');
  // No more than eight things wait.
  browser.say({ yapped: 'watch', type: 'show', item: { ...clip, id: 'clip-4' } });
  for (let at = 0; at < 12; at++) browser.say(cue(at));
  assert.deepEqual(browser.redraw()!.calls, ['seek 0', 'seek 1', 'seek 2', 'seek 3', 'seek 4', 'seek 5', 'seek 6', 'seek 7']);

  // A card has no player: nothing is asked of anything, and nothing waits for the next clip.
  browser.tell({ yapped: 'watch', type: 'show', item: headline });
  browser.say(PLAY);
  browser.say(cue(3));
  browser.say(PAUSE);
  const after = browser.tell(SHOW_CLIP)!;
  assert.deepEqual(after.calls, []);
  assert.equal(browser.players.length, 4);
  // A player that came up too late, for an item that has gone, is left alone.
  const late = fakePlayer(first.name);
  browser.page.playerUp(late.name, late);
  browser.say(PLAY);
  assert.deepEqual(late.calls, []);
  assert.deepEqual(after.calls, ['play']);
});

test('the page loses no player when the clip that is playing is taken down and put straight back before it redraws', () => {
  for (const between of [null, headline]) {
    const browser = fakeBrowser();
    browser.page.start();
    browser.page.touched();
    const first = browser.tell(SHOW_CLIP)!;
    browser.say(PLAY);
    browser.reports(first, 'playing');
    browser.pass(1500);
    const before = browser.told().length;
    // Both in one go: the page has not drawn in between.
    browser.say({ yapped: 'watch', type: 'show', item: between });
    browser.say(SHOW_CLIP);
    assert.deepEqual(browser.told().slice(before), [`idle@0:${between ? between.id : null}`, 'idle@0:clip-1']);
    // What is asked now is for the clip's new player, not for the one still on the page, which is about
    // to go; and that one is not listened to any more.
    browser.say(cue(12));
    browser.say(PLAY);
    assert.deepEqual(first.calls, ['play']);
    browser.reports(first, 'paused');
    assert.equal(browser.told().length, before + 2);
    assert.equal(browser.page.state().play, 'idle');
    // The page draws: the first player is taken down and a second put up, which gets what was asked.
    const second = browser.redraw()!;
    assert.notEqual(second.name, first.name);
    assert.equal(browser.players.length, 2);
    assert.deepEqual(first.calls, ['play', 'taken down']);
    assert.deepEqual(second.calls, ['seek 12', 'play']);
    // From here on the second is the one heard and asked.
    second.at = 12;
    browser.reports(second, 'playing');
    assert.equal(browser.told().at(-1), 'playing@12:clip-1');
    browser.say(PAUSE);
    assert.deepEqual(second.calls, ['seek 12', 'play', 'pause']);
    browser.reports(second, 'paused');
    assert.equal(browser.told().at(-1), 'paused@12:clip-1');
  }
});

test('a pause the player does not confirm is taken as done only when the clip has not moved and no player has spoken since', () => {
  const asked = { name: '1:clip', atSec: 40, reports: 3 };
  assert.equal(pauseTakenAsDone(asked, { ...asked, play: 'playing' }), true, 'frozen, silent, and still counted as playing');
  assert.equal(pauseTakenAsDone(asked, { ...asked, atSec: 40.2, play: 'playing' }), true, 'a hair of drift is not moving');
  assert.equal(pauseTakenAsDone(asked, { ...asked, atSec: 41.5, play: 'playing' }), false, 'it is still moving: the pause did not take');
  assert.equal(pauseTakenAsDone(asked, { ...asked, play: 'paused' }), false, 'the player said so itself');
  assert.equal(pauseTakenAsDone(asked, { ...asked, play: 'ended' }), false);
  assert.equal(pauseTakenAsDone(asked, { ...asked, reports: 5, play: 'playing' }), false, 'it has reported since (paused, then playing again): it is believed as it is');
  assert.equal(pauseTakenAsDone(asked, { ...asked, name: '2:clip', play: 'playing' }), false, 'another player');
  assert.equal(PAUSE_WAIT_MS, 1500);

  /** A clip playing at 40 seconds, on a page that has been clicked. */
  const playingAt40 = () => {
    const browser = fakeBrowser();
    browser.page.start();
    browser.page.touched();
    const player = browser.tell(SHOW_CLIP)!;
    browser.say(PLAY);
    player.at = 40;
    browser.reports(player, 'playing');
    return { browser, player };
  };

  // A clip that had stopped to load: the pause is asked, the player says nothing, the clip does not move.
  const stuck = playingAt40();
  stuck.player.moving = false;
  stuck.browser.say(PAUSE);
  stuck.browser.pass(PAUSE_WAIT_MS - 1);
  assert.equal(stuck.browser.told().at(-1), 'playing@40:clip-1');
  stuck.browser.pass(1);
  assert.equal(stuck.browser.told().at(-1), 'paused@40:clip-1', 'the studio is not left believing a frozen clip is playing');
  const said = stuck.browser.told().length;
  stuck.browser.pass(4 * HEARTBEAT_MS);
  assert.equal(stuck.browser.told().length, said, 'and a paused clip has no heartbeat');

  // A clip that plays on after the pause was asked is still playing, and is said to be.
  const deaf = playingAt40();
  deaf.browser.say(PAUSE);
  deaf.browser.pass(PAUSE_WAIT_MS + 100);
  assert.equal(deaf.browser.page.state().play, 'playing');
  assert.equal(deaf.browser.told().at(-1), 'playing@40:clip-1');
  deaf.browser.pass(HEARTBEAT_MS);
  assert.equal(deaf.browser.told().at(-1), 'playing@45:clip-1');

  // The player that says it paused is believed at once: nothing more is said when the wait is over.
  const good = playingAt40();
  good.browser.say(PAUSE);
  good.browser.pass(30);
  good.browser.reports(good.player, 'paused');
  const heard = good.browser.told().length;
  assert.equal(good.browser.told().at(-1), 'paused@40:clip-1');
  good.browser.pass(PAUSE_WAIT_MS);
  assert.equal(good.browser.told().length, heard);
});

test('a pause followed by a play before the wait is over is never reported as paused', () => {
  /** A clip two seconds in and playing, on a page that has been clicked. */
  const twoSecondsIn = () => {
    const browser = fakeBrowser();
    browser.page.start();
    browser.page.touched();
    const player = browser.tell(SHOW_CLIP)!;
    browser.say(PLAY);
    browser.reports(player, 'playing');
    browser.pass(2000);
    return { browser, player };
  };

  // Pause, then play 1.3 s later; the player confirms each a moment after. When the wait that followed
  // the pause would have ended, the clip is playing, has barely moved, and must not be called paused.
  const quick = twoSecondsIn();
  quick.browser.say(PAUSE);
  quick.browser.pass(30);
  quick.browser.reports(quick.player, 'paused');
  quick.browser.pass(1270);
  quick.browser.say(PLAY);
  quick.browser.pass(30);
  quick.browser.reports(quick.player, 'playing');
  const said = quick.browser.told().length;
  quick.browser.pass(400);
  assert.equal(quick.browser.told().length, said, 'nothing is said when the wait would have ended');
  assert.equal(quick.browser.last()?.state, 'playing');
  assert.deepEqual(quick.player.calls, ['play', 'pause', 'play']);
  // And the heartbeat goes on, so the studio keeps hearing that it plays.
  quick.browser.pass(HEARTBEAT_MS + 1000);
  assert.equal(quick.browser.told().length, said + 1);
  assert.equal(quick.browser.last()?.state, 'playing');
  assert.ok(quick.browser.last()!.atSec > 6);

  // The same with a player that says nothing to either (it had stopped to load): the play calls the
  // wait off, so the clip that was just asked to play is not then called paused for standing still.
  const silent = twoSecondsIn();
  silent.player.moving = false;
  silent.browser.say(PAUSE);
  silent.browser.pass(1300);
  silent.browser.say(PLAY);
  silent.browser.pass(2000);
  assert.equal(silent.browser.last()?.state, 'playing');
  assert.deepEqual(silent.player.calls, ['play', 'pause', 'play']);

  // The clip started again from inside the player (a click on it), with nothing asked by the studio:
  // the player has reported since the pause, so it is believed.
  const clicked = twoSecondsIn();
  clicked.browser.say(PAUSE);
  clicked.browser.pass(30);
  clicked.browser.reports(clicked.player, 'paused');
  clicked.browser.pass(1300);
  clicked.browser.reports(clicked.player, 'playing');
  clicked.browser.pass(1000);
  assert.equal(clicked.browser.last()?.state, 'playing');

  // Going to another place in the clip, or putting another item up, calls the wait off as well.
  const moved = twoSecondsIn();
  moved.player.moving = false;
  moved.browser.say(PAUSE);
  moved.browser.pass(500);
  moved.browser.say(cue(2));
  moved.browser.pass(2000);
  assert.equal(moved.browser.last()?.state, 'playing');
  const changed = twoSecondsIn();
  changed.player.moving = false;
  changed.browser.say(PAUSE);
  changed.browser.pass(500);
  changed.browser.tell({ yapped: 'watch', type: 'show', item: headline });
  changed.browser.pass(2000);
  assert.deepEqual(changed.browser.told().slice(-1), ['idle@0:news-1']);
  // A second pause starts the wait again from where it was asked.
  const twice = twoSecondsIn();
  twice.player.moving = false;
  twice.browser.say(PAUSE);
  twice.browser.pass(1000);
  twice.browser.say(PAUSE);
  twice.browser.pass(PAUSE_WAIT_MS - 1);
  assert.equal(twice.browser.last()?.state, 'playing');
  twice.browser.pass(1);
  assert.equal(twice.browser.last()?.state, 'paused');
});

test('a clip asked for before the window was clicked starts on the click, without being asked twice', () => {
  const browser = fakeBrowser();
  browser.page.start();
  const player = browser.tell(SHOW_CLIP)!;
  browser.say(PLAY);
  assert.deepEqual(player.calls, ['play'], 'it is asked all the same: the browser may let it start');
  assert.equal(browser.last()?.armed, false);
  browser.page.touched();
  assert.equal(browser.last()?.armed, true, 'the click is told');
  assert.deepEqual(player.calls, ['play', 'play'], 'and the clip that was asked for starts');
  browser.page.touched();
  browser.page.touched();
  assert.deepEqual(player.calls, ['play', 'play'], 'a later click starts nothing');

  // The browser let it start before any click: the click does not ask again.
  const started = fakeBrowser();
  started.page.start();
  const going = started.tell(SHOW_CLIP)!;
  started.say(PLAY);
  started.reports(going, 'playing');
  started.page.touched();
  assert.deepEqual(going.calls, ['play']);
  assert.deepEqual(started.told().slice(-2), ['playing@0:clip-1', 'playing@0:clip-1']);
  assert.equal(started.last()?.armed, true);

  // Paused, or another item put up, before the click: the click starts nothing.
  const paused = fakeBrowser();
  paused.page.start();
  const held = paused.tell(SHOW_CLIP)!;
  paused.say(PLAY);
  paused.say(PAUSE);
  paused.page.touched();
  assert.deepEqual(held.calls, ['play', 'pause']);
  const other = fakeBrowser();
  other.page.start();
  other.tell(SHOW_CLIP);
  other.say(PLAY);
  const next = other.tell({ yapped: 'watch', type: 'show', item: { ...clip, id: 'clip-2' } })!;
  other.page.touched();
  assert.deepEqual(next.calls, []);
  // A click with nothing asked only arms the window.
  const idle = fakeBrowser();
  idle.page.start();
  const waiting = idle.tell(SHOW_CLIP)!;
  idle.page.touched();
  assert.deepEqual(waiting.calls, []);
  assert.deepEqual(idle.told(), ['ready', 'idle@0:null', 'idle@0:clip-1', 'idle@0:clip-1']);
});

test('while a clip plays the page tells the studio where it has got to every five seconds, and not once it stops', () => {
  const browser = fakeBrowser();
  browser.page.start();
  browser.page.touched();
  const player = browser.tell(SHOW_CLIP)!;
  browser.pass(30_000);
  assert.deepEqual(browser.told(), ['ready', 'idle@0:null', 'idle@0:null', 'idle@0:clip-1'], 'a clip that is not playing has no heartbeat');
  browser.say(PLAY);
  player.at = 30;
  browser.reports(player, 'playing');
  const before = browser.told().length;
  browser.pass(HEARTBEAT_MS - 1);
  assert.equal(browser.told().length, before);
  browser.pass(1);
  assert.deepEqual(browser.told().slice(before), ['playing@35:clip-1'], "with the player's own position");
  browser.pass(2 * HEARTBEAT_MS);
  assert.deepEqual(browser.told().slice(before), ['playing@35:clip-1', 'playing@40:clip-1', 'playing@45:clip-1']);
  // Anything else said in between puts the next one off: the studio has just heard from it.
  browser.pass(3000);
  browser.page.seen(true);
  assert.equal(browser.last()?.hidden, true);
  browser.pass(4000);
  assert.equal(browser.told().length, before + 4);
  browser.pass(1000);
  assert.deepEqual(browser.told().slice(before + 4), ['playing@53:clip-1']);
  // A jump inside the playing clip is told at once, changed or not; the end is told, and then nothing.
  player.at = 200;
  browser.reports(player, 'playing');
  assert.equal(browser.told().at(-1), 'playing@200:clip-1');
  player.at = 212;
  browser.reports(player, 'ended');
  const ended = browser.told().length;
  assert.equal(browser.told().at(-1), 'ended@212:clip-1');
  browser.pass(4 * HEARTBEAT_MS);
  assert.equal(browser.told().length, ended);
});

test('a clip that will not play is its card until the studio asks to play it again, with a new player', () => {
  const browser = fakeBrowser();
  browser.page.start();
  browser.page.touched();
  const first = browser.tell(SHOW_CLIP)!;
  browser.say(PLAY);
  browser.page.playerBlocked(first.name, 150);
  assert.deepEqual(browser.last(), { yapped: 'watch', type: 'state', state: 'blocked', itemId: 'clip-1', atSec: 0, code: 150, armed: true, hidden: false });
  assert.equal(watchView(browser.page.state()).screen, 'card');
  assert.equal(browser.redraw(), null, 'its player is taken down');
  // Nothing can be asked of a clip that is not playable, and nothing late from its player is heard.
  browser.say(cue(40));
  browser.say(PAUSE);
  browser.reports(first, 'playing');
  browser.page.playerBlocked(first.name, 5);
  assert.deepEqual(first.calls, ['play', 'taken down']);
  assert.equal(browser.last()?.code, 150);
  // Play means "try it again": a new player, which is asked to play.
  browser.say(PLAY);
  assert.equal(browser.told().at(-1), 'idle@0:clip-1');
  const second = browser.redraw()!;
  assert.notEqual(second.name, first.name);
  assert.deepEqual(second.calls, ['play']);
  browser.reports(second, 'playing');
  assert.equal(browser.told().at(-1), 'playing@0:clip-1');
  // Blocked and tried again before the page had even drawn the card: still a new player.
  browser.page.playerBlocked(second.name);
  assert.equal('code' in browser.last()!, false, 'a player that never loaded gives no number');
  browser.say(PLAY);
  const third = browser.redraw()!;
  assert.notEqual(third.name, second.name);
  assert.deepEqual(second.calls, ['play', 'taken down']);
  assert.deepEqual(third.calls, ['play']);
});

test('closing the window says nothing is up and then nothing more; a page that is brought back speaks again', () => {
  const browser = fakeBrowser();
  browser.page.start();
  browser.page.touched();
  const player = browser.tell(SHOW_CLIP)!;
  browser.say(PLAY);
  browser.reports(player, 'playing');
  // Each of the desk's keys pressed here goes to the studio; any other key does not.
  assert.equal(browser.page.key({ key: ' ', code: 'Space' }), true);
  assert.equal(browser.page.key({ key: 'Enter' }), false);
  assert.equal(browser.page.key({ key: 'c', ctrlKey: true }), false);
  assert.deepEqual(browser.studioWindow.got.at(-1), { yapped: 'watch', type: 'key', key: 'Space' });

  // Closing stops the clip without the player saying so: the last word is that nothing is up.
  browser.page.leave();
  assert.deepEqual(browser.studioWindow.got.at(-1), { yapped: 'watch', type: 'state', state: 'idle', itemId: null, atSec: 0, armed: false, hidden: true });
  const count = browser.studioWindow.got.length;
  // (The browser still reports the closing window as hidden, with the clip "playing" in it.)
  browser.page.seen(true);
  browser.page.key({ key: 's' });
  browser.pass(2 * HEARTBEAT_MS);
  assert.equal(browser.studioWindow.got.length, count);
  // The browser kept the page and brought it back: it says it is ready and where it stands.
  browser.page.start();
  assert.deepEqual(browser.told().slice(count), ['ready', 'playing@10:clip-1']);
  assert.equal(browser.last()?.hidden, true);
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
  assert.deepEqual(orphan.got, [{ yapped: 'watch', type: 'pause' }], 'it has just said where it stands: it is not asked again');
  assert.equal(third.opened.length, 0);

  // Taken back that way, it may still be showing what was up before the reload. The desk has said what is
  // up now (to no window, so it was only remembered): the window is given it as soon as it speaks.
  const fourth = fakeStudio();
  const stale = fourth.makeWindow('/watch.html');
  const reloaded = createWatchWindow(fourth.host);
  assert.equal(reloaded.show(headline), false);
  fourth.say(stale, { ...paused, state: 'playing' });
  assert.equal(reloaded.isOpen(), true);
  assert.deepEqual(stale.got, [{ yapped: 'watch', type: 'show', item: headline }]);
  assert.deepEqual(stale.origins, [ORIGIN]);
  // Once: what it says next is only heard.
  fourth.say(stale, { ...paused, state: 'idle', itemId: 'news-1', atSec: 0 });
  assert.equal(stale.got.length, 1);
  assert.equal(reloaded.lastState()?.itemId, 'news-1');
  // The same when "nothing is up" is what the desk said, and when the window spoke by a key (a card and a
  // paused clip have no heartbeat: a key pressed in the window may be the first the studio hears of it).
  const fifth = fakeStudio();
  const quiet = fifth.makeWindow('/watch.html');
  const cleared = createWatchWindow(fifth.host);
  const keys: WatchKey[] = [];
  cleared.onKey((key) => keys.push(key));
  cleared.show(null);
  fifth.say(quiet, { yapped: 'watch', type: 'key', key: 'ArrowRight' });
  assert.deepEqual(keys, ['ArrowRight'], 'the key still reaches the desk');
  assert.deepEqual(quiet.got, [{ yapped: 'watch', type: 'show', item: null }]);
  // The desk has not said yet: a window that spoke by a key is asked where it stands.
  const sixth = fakeStudio();
  const unknown = sixth.makeWindow('/watch.html');
  const fresh = createWatchWindow(sixth.host);
  fresh.onKey(() => undefined);
  sixth.say(unknown, { yapped: 'watch', type: 'key', key: 'Space' });
  assert.deepEqual(unknown.got, [{ yapped: 'watch', type: 'report' }]);
  // A page that says it is ready is given the item once, as any page that has just loaded is.
  const seventh = fakeStudio();
  const loaded = seventh.makeWindow('/watch.html');
  const waitingDesk = createWatchWindow(seventh.host);
  waitingDesk.show(clip);
  seventh.say(loaded, { yapped: 'watch', type: 'ready' });
  assert.deepEqual(loaded.got, [{ yapped: 'watch', type: 'show', item: clip }]);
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
  // The page itself only hands the browser's events to watchPage (state.ts), which the tests above drive:
  // it gives it the page's own address and the window that opened it, and every window message goes to it.
  const watch = sources.find(([name]) => name === 'Watch.tsx')![1];
  assert.match(watch, /origin: window\.location\.origin,/);
  assert.match(watch, /opener: \(\) => window\.opener as Window \| null,/);
  assert.match(watch, /const heard = \(event: MessageEvent\) => page\.heard\(event\);/);
  assert.deepEqual(watch.match(/addEventListener\('message', [a-z]+\)/g), ["addEventListener('message', heard)"]);
  for (const call of ['page.start()', 'page.beat()', 'page.leave()', 'page.touched()', 'page.key(event)', "page.seen(document.visibilityState === 'hidden')", 'page.playerUp(name, player)', 'page.playerDown(name)']) {
    assert.ok(watch.includes(call), `Watch.tsx calls ${call}`);
  }
  assert.match(watch, /<Player key=\{view\.name\} name=\{view\.name\}/, 'a player of another name is another player');
  // One gate on what is heard, and one place that speaks: to the opener, at the page's own address.
  const pageLogic = sources.find(([name]) => name === 'state.ts')![1];
  assert.match(pageLogic, /if \(!fromTheOtherEnd\(event, \{ origin: host\.origin, other: host\.opener\(\) \}\)\) return;/);
  assert.deepEqual(sources.flatMap(([name, text]) => [...text.matchAll(/\.postMessage\(([^)]*)\)/g)].map((match) => `${name}: ${match[1]}`)), ['state.ts: message, host.origin']);
  for (const [name, text] of sources) assert.ok(!/['"`]\*['"`]/.test(text), `${name} never speaks to "any address"`);
  // Words are drawn as text: nothing from an item is ever put on the page as markup.
  for (const [name, text] of sources) assert.ok(!/dangerouslySetInnerHTML|innerHTML|document\.write|\beval\(/.test(text), `${name} draws words as text`);

  // The studio's side is the only thing outside the folder that knows the page, and it knows only the messages.
  const side = fs.readFileSync(path.join(studio, 'src', 'production', 'watch-window.ts'), 'utf8');
  assert.deepEqual([...side.matchAll(/^import[^'"]*['"]([^'"]+)['"]/gm)].map((match) => match[1]), ['../watch/protocol']);
});
