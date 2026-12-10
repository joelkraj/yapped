import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Segment, StreamItem } from '@yapped/shared';
import { addTargets, allowed, canStep, currentItem, hasStreamPlan, heldNote, itemRows, type ShowView } from '../../studio/src/production/show-view.js';
import {
  callbackMark,
  callbackText,
  DEFAULT_NUDGE_SEC,
  findRequest,
  findToItem,
  followItem,
  forecastLines,
  nudgeLine,
  nudgeSecOf,
  playingSince,
  shouldSendWatching,
  watchingCommand,
  watchItemOf,
  watchLine,
  youtubeLinkOf,
  blankFind,
  type HeardItem,
} from '../../studio/src/production/stream-desk.js';
import { readWatchItem, type WatchReport } from '../../studio/src/watch/protocol.js';
import { publicItem, readItem } from '../src/show/items.js';

/**
 * The stream desk's plain rules (studio/src/production/stream-desk.ts and the item helpers in
 * show-view.ts): the rows of the part on now and what may be pressed, what the watch window is given,
 * what the engine is told while a clip plays, which word about the item on now is newest, the nudge to
 * pause and talk, and a find from the desk as an item the show store accepts.
 */

const origin = { from: 'youtube-rss' as const, at: '2026-12-09T15:00:00.000Z' };
const clip: StreamItem = {
  id: 'clip-1',
  kind: 'video',
  title: 'The worst burger in America',
  source: 'Some Channel',
  url: 'https://www.youtube.com/watch?v=abcdefghijk',
  embed: { provider: 'youtube', videoId: 'abcdefghijk', startSec: 30 },
  summary: 'A man eats a burger the feed says is the worst.',
  why: 'The top food clip this week.',
  angle: 'He is wrong about the bun.',
  cohost: 'Gremlin thinks the burger is fine, probably.',
  beats: [{ note: 'The first bite', atSec: 42 }, { note: 'The verdict' }],
  rights: 'embed',
  origin,
};
const post: StreamItem = { id: 'post-1', kind: 'post', title: '@someone on X', source: 'X', text: 'hot take about pizza', author: '@someone', via: 'X', why: 'Joel pasted it.', rights: 'own-words', origin: { from: 'inbox', at: origin.at }, picture: { id: 'abcdef123456' } };
const headline: StreamItem = { id: 'news-1', kind: 'headline', title: 'A store closes', source: 'BBC', why: 'Big this week.', rights: 'link-only', origin: { from: 'news-rss', at: origin.at } };
const standIn: StreamItem = { ...clip, id: 'clip-2', title: 'A spare clip', backup: true };

const segments: Segment[] = [
  { id: 'open', kind: 'conversation', title: 'Opening', participation: 'active', scene: 'conversation', plan: { type: 'open', items: [] } },
  { id: 'react', kind: 'conversation', title: 'React block', participation: 'active', scene: 'conversation', budgetSec: 900, plan: { type: 'react', items: [clip, post, headline, standIn], notes: 'Keep it fast.' } },
  { id: 'game', kind: 'challenge', title: 'The game', participation: 'active', scene: 'challenge', deckId: 'deck-1' },
  { id: 'pause', kind: 'break', title: 'Break', participation: 'offstage', scene: 'break' },
];

const view = (patch: Partial<ShowView['show']> = {}, state: Partial<ShowView['show']['state']> = {}): ShowView => ({
  ok: true,
  said: '',
  budgetSec: 900,
  connections: 0,
  show: {
    rundown: { v: 1, showId: 'show-1', title: 'Tonight', segments },
    state: { showId: 'show-1', segmentId: 'react', segmentIndex: 1, startedAt: 1_000_000, revision: 9, participation: 'active', scene: 'react', directionMuted: false, cohostMuted: false, itemId: 'clip-1', ...state },
    begunAt: 1,
    endedAt: null,
    progress: { open: { status: 'done' }, react: { status: 'current', connections: 1 }, game: { status: 'pending' }, pause: { status: 'pending' } },
    pending: null,
    controlled: false,
    autoAdvance: false,
    rehearsal: true,
    presets: {},
    items: { 'clip-1': { status: 'current', startedAt: 1 }, 'post-1': { status: 'pending', held: ['instruction', 'personal'] }, 'news-1': { status: 'skipped' }, 'clip-2': { status: 'pending' } },
    day: '2026-12-09',
    purpose: 'tonight',
    ...patch,
  },
  publicItems: { 'clip-1': publicItem(clip), 'post-1': { kind: 'post', title: 'Post from X', source: 'X', via: 'X' }, 'news-1': publicItem(headline), 'clip-2': publicItem(standIn) },
});

test('the rows of the part on now, in order, with where each stands and what is held', () => {
  const v = view();
  assert.equal(hasStreamPlan(v), true);
  assert.equal(hasStreamPlan({ ...v, show: { ...v.show, rundown: { ...v.show.rundown, segments: [segments[2]!] } } }), false, 'a show of games alone gets no stream desk');
  assert.equal(currentItem(v)?.id, 'clip-1');
  const rows = itemRows(v);
  assert.deepEqual(
    rows.map((r) => [r.item.id, r.status, r.current]),
    [
      ['clip-1', 'current', true],
      ['post-1', 'pending', false],
      ['news-1', 'skipped', false],
      ['clip-2', 'pending', false],
    ],
  );
  assert.equal(rows[1]!.held, 'held: reads like an instruction / personal details');
  assert.equal(rows[0]!.held, null);
  assert.equal(heldNote(['abuse']), 'held: abuse');
  assert.equal(heldNote([]), null);
  // An item the record has no progress for yet (added a moment ago) is still to come.
  assert.equal(itemRows(view({ items: {} }))[1]!.status, 'pending');
  // Before the show begins, and after it ends, no part is on and there are no rows.
  assert.deepEqual(itemRows(view({}, { segmentId: null, segmentIndex: -1, itemId: null })), []);
  assert.deepEqual(itemRows(view({ endedAt: 5 })), []);
});

test('which buttons are allowed when', () => {
  const v = view();
  const [on, waiting, skipped] = itemRows(v);
  assert.deepEqual(allowed(v, on!), { putOn: false, skip: true, cannotShow: true, backOnList: false, cue: true });
  assert.deepEqual(allowed(v, waiting!), { putOn: true, skip: true, cannotShow: true, backOnList: false, cue: false });
  assert.deepEqual(allowed(v, skipped!), { putOn: true, skip: false, cannotShow: false, backOnList: true, cue: false });
  assert.equal(canStep(v), true);
  // A clip with no timed beat has nothing to cue; a post never does.
  const untimed = view({ rundown: { v: 1, showId: 'show-1', title: 'Tonight', segments: segments.map((s) => (s.id === 'react' ? { ...s, plan: { type: 'react' as const, items: [{ ...clip, beats: [{ note: 'no time' }] }] } } : s)) } });
  assert.equal(allowed(untimed, itemRows(untimed)[0]!).cue, false);
  // Over: nothing may be pressed.
  const over = view({ endedAt: 5 });
  assert.deepEqual(allowed(over, on!), { putOn: false, skip: false, cannotShow: false, backOnList: false, cue: false });
  assert.equal(canStep(over), false);
  // A part with no items has nothing to step through.
  const opening = view({}, { segmentId: 'open', segmentIndex: 0, itemId: null });
  assert.equal(canStep(opening), false);
  // A find goes to a talk part that is not over, the one on now first; never to the game or the break.
  assert.deepEqual(addTargets(v).map((s) => s.id), ['react']);
  assert.deepEqual(addTargets(view({ progress: { open: { status: 'pending' }, react: { status: 'current' }, game: { status: 'pending' }, pause: { status: 'pending' } } })).map((s) => s.id), ['react', 'open']);
  assert.deepEqual(addTargets(view({ endedAt: 5 })), []);
});

test('watchItemOf never hands the watch window why, summary, angle, cohost, beats or the address', () => {
  const given = watchItemOf(clip, { publicItem: publicItem(clip) });
  for (const key of ['why', 'summary', 'angle', 'cohost', 'beats', 'url', 'rights', 'origin', 'picture', 'durationSec', 'backup']) assert.equal(key in given, false, key);
  assert.deepEqual(given, { id: 'clip-1', kind: 'video', title: 'The worst burger in America', source: 'Some Channel', embed: { provider: 'youtube', videoId: 'abcdefghijk', startSec: 30 } });
  // What it builds is what the watch window takes, unchanged.
  assert.deepEqual(readWatchItem(given), given);
  // With no public naming from the engine the item's own public fields are used, and still nothing private.
  const plain = watchItemOf(clip);
  assert.deepEqual(Object.keys(plain).sort(), ['embed', 'id', 'kind', 'source', 'title']);
});

test("a held item is drawn by the engine's public naming, never by its own words", () => {
  const v = view();
  const held = watchItemOf(post, { publicItem: v.publicItems!['post-1'], held: ['instruction'] }, 'data:image/png;base64,AAAA');
  assert.deepEqual(held, { id: 'post-1', kind: 'post', title: 'Post from X', source: 'X', via: 'X', pictureDataUrl: 'data:image/png;base64,AAAA' });
  assert.equal(JSON.stringify(held).includes('hot take'), false);
  // With no naming at all, a held item is only its kind.
  const bare = watchItemOf(post, { held: ['personal'] });
  assert.equal(bare.title, 'Post');
  assert.equal(JSON.stringify(bare).includes('@someone'), false);
  // A picture that is not a data address of an image is never passed on.
  assert.equal('pictureDataUrl' in watchItemOf(post, {}, 'https://example.com/a.png'), false);
  // A clip that may only be linked to is drawn as a card, and offered on YouTube.
  const linkOnly = { ...clip, rights: 'link-only' as const };
  assert.equal('embed' in watchItemOf(linkOnly), false);
  assert.equal(youtubeLinkOf(linkOnly), 'https://www.youtube.com/watch?v=abcdefghijk&t=30s');
  assert.equal(youtubeLinkOf(headline), null);
});

const report = (patch: Partial<WatchReport>): WatchReport => ({ yapped: 'watch', type: 'state', state: 'idle', itemId: 'clip-1', atSec: 0, armed: true, hidden: false, ...patch });

test('the watching command made from each watch state', () => {
  assert.deepEqual(watchingCommand(report({ state: 'playing', atSec: 12.34 }), 5000), { type: 'watching', on: true, itemId: 'clip-1', atSec: 12.3, atEpochMs: 5000 });
  assert.deepEqual(watchingCommand(report({ state: 'paused', atSec: 61 }), 6000), { type: 'watching', on: false, itemId: 'clip-1', atSec: 61, atEpochMs: 6000 });
  for (const state of ['ended', 'blocked', 'idle'] as const) assert.equal(watchingCommand(report({ state }), 1).on, false, state);
  assert.equal('itemId' in watchingCommand(report({ itemId: null }), 1), false, 'nothing up names no item');
  // Every 'on' goes (it is the heartbeat that keeps Gremlin quiet); an 'off' only after an 'on'.
  assert.equal(shouldSendWatching(null, { on: true }), true);
  assert.equal(shouldSendWatching({ on: true }, { on: true }), true);
  assert.equal(shouldSendWatching({ on: true }, { on: false }), true);
  assert.equal(shouldSendWatching({ on: false }, { on: false }), false);
  assert.equal(shouldSendWatching(null, { on: false }), false);
});

test('the newest revision wins: a record at revision 9 wins over a live event at revision 8', () => {
  const live8: HeardItem = { showId: 'show-1', revision: 8, itemId: 'clip-1', from: 'live' };
  const record9: HeardItem = { showId: 'show-1', revision: 9, itemId: 'post-1', from: 'record' };
  assert.deepEqual(followItem(live8, record9), record9);
  assert.deepEqual(followItem(record9, live8), record9, 'a late live event does not take the item back');
  // A newer live event wins over an older look at the record (a look already on its way).
  const live10: HeardItem = { ...live8, revision: 10, itemId: null };
  assert.deepEqual(followItem(record9, live10), live10);
  assert.deepEqual(followItem(live10, { ...record9 }), live10);
  // At the same revision the record wins over the live event; nothing else changes a word already heard.
  assert.deepEqual(followItem({ ...record9, from: 'live' }, record9), record9);
  assert.deepEqual(followItem(record9, { ...record9, from: 'live', itemId: 'x' }), record9);
  // Another show starts again.
  const other: HeardItem = { showId: 'show-2', revision: 1, itemId: null, from: 'live' };
  assert.deepEqual(followItem(record9, other), other);
  assert.deepEqual(followItem(null, live8), live8);
});

test('the nudge to pause and talk comes at the threshold', () => {
  assert.equal(DEFAULT_NUDGE_SEC, 90);
  const start = 100_000;
  let since = playingSince(null, report({ state: 'playing' }), start);
  assert.equal(since, start);
  since = playingSince(since, report({ state: 'playing' }), start + 5000);
  assert.equal(since, start, 'playing on keeps its start');
  assert.deepEqual(nudgeLine(since, start + 130_000), { text: 'Pause and talk: playing 2:10 without a pause', nudge: true });
  assert.deepEqual(nudgeLine(since, start + 89_000), { text: 'playing 1:29 without a pause', nudge: false });
  assert.equal(nudgeLine(since, start + 90_000)!.nudge, true);
  assert.equal(nudgeLine(since, start + 60_000, 45)!.nudge, true, 'a shorter threshold set by Joel');
  assert.equal(playingSince(since, report({ state: 'paused' }), start + 1), null, 'a pause starts the count again');
  assert.equal(playingSince(since, null, start + 1), null);
  assert.equal(nudgeLine(null, start), null);
  assert.equal(nudgeSecOf({ watchNudgeSec: 120 }), 120);
  assert.equal(nudgeSecOf({ day: '2026-12-09', forecast: {} }), 90, 'the forecast answer does not carry it yet');
  assert.equal(nudgeSecOf({ watchNudgeSec: -1 }), 90);
});

test("the desk's line about the watch window", () => {
  assert.match(watchLine(false, null, 'clip-1').text, /not open/);
  assert.match(watchLine(true, report({ armed: false }), 'clip-1').text, /click it once to arm sound/);
  assert.match(watchLine(true, report({ hidden: true }), 'clip-1').text, /hidden or minimised: OBS may freeze it/);
  const blocked = watchLine(true, report({ state: 'blocked', code: 150 }), 'clip-1');
  assert.equal(blocked.blocked, true);
  assert.match(blocked.text, /^This video refuses embedding\. Its owner does not let it play on other sites/);
  assert.match(watchLine(true, report({ itemId: 'post-1' }), 'clip-1').text, /still showing what was up before/);
  assert.deepEqual(watchLine(true, report({ state: 'playing', atSec: 75 }), 'clip-1'), { text: 'Watch window: playing at 1:15.', tone: 'ok', blocked: false });
});

test('a find from the desk becomes an item the show store accepts', () => {
  const at = '2026-12-09T20:00:00.000Z';
  const video = findToItem({ id: 'a1b2c3d4e5f6', at, url: 'https://youtu.be/abcdefghijk', videoId: 'abcdefghijk', title: 'A clip', source: 'Chan', embeddable: 'yes', note: 'roast the thumbnail' });
  const read = readItem(video, new Set(), 'test');
  assert.equal(read.kind, 'video');
  assert.equal(read.id, 'find-a1b2c3d4e5f6');
  assert.equal(read.rights, 'embed');
  assert.equal(read.angle, 'roast the thumbnail', "Joel's note is his angle, never shown");
  assert.deepEqual(read.origin, { from: 'inbox', at, id: 'a1b2c3d4e5f6' });
  assert.equal(readItem(findToItem({ id: 'a1b2c3d4e5f7', at, videoId: 'abcdefghijk', embeddable: 'no' }), new Set(), 'test').rights, 'link-only');
  const pasted = readItem(findToItem({ id: 'b1b2c3d4e5f6', at, url: 'https://x.com/a/status/1', text: 'the words', author: '@a', via: 'X', pictureId: 'abcdef123456' }), new Set(), 'test');
  assert.deepEqual([pasted.kind, pasted.title, pasted.source, pasted.text, pasted.via, pasted.picture?.id, pasted.rights], ['post', '@a on X', 'X', 'the words', 'X', 'abcdef123456', 'own-words']);
  assert.equal(readItem(findToItem({ id: 'c1b2c3d4e5f6', at, text: 'my own note' }), new Set(), 'test').source, 'Own note');
  const link = readItem(findToItem({ id: 'd1b2c3d4e5f6', at, url: 'https://www.bbc.co.uk/news/1' }), new Set(), 'test');
  assert.deepEqual([link.kind, link.title, link.source, link.rights], ['headline', 'A link to bbc.co.uk', 'bbc.co.uk', 'link-only']);
  // The form says what is missing before anything is sent.
  assert.deepEqual(findRequest(blankFind()), { error: 'Paste a link, the words of a post, or add a screenshot.' });
  assert.deepEqual(findRequest({ ...blankFind(), url: ' https://a.com ', via: 'X' }), { body: { url: 'https://a.com', via: 'X' } });
});

test('a callback is a few words, kept with a mark on the ordinary mark path', () => {
  assert.equal(callbackText(null), null, 'cancelled');
  assert.deepEqual(callbackText('   '), { error: 'A callback needs a few words.' });
  assert.deepEqual(callbackText('  the  bun  '), { text: 'the bun' });
  assert.ok('error' in callbackText('x'.repeat(201))!);
  assert.deepEqual(callbackMark('the bun', 7), { type: 'mark', kind: 'mark', atEpochMs: 7, note: 'callback: the bun' });
  assert.deepEqual(forecastLines({ day: 'd', forecast: { lines: ['About $15.00 of voice.', 3], fits: false } }), { lines: ['About $15.00 of voice.'], fits: false });
  assert.deepEqual(forecastLines(null), { lines: [], fits: null });
});
