import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isVideoId, readEmbed, videoIdFrom, youtubeEmbedUrl, youtubeWatchUrl, YOUTUBE_PLAYER_HOST } from '../../studio/src/watch/embed.js';
import { BLOCK_CODES, blockCodeOf, playStateOf } from '../../studio/src/watch/player.js';
import { blockedWhy } from '../../studio/src/watch/protocol.js';

/**
 * The one thing the watch window frames (studio/src/watch/embed.ts): YouTube's own player, at an
 * address built from a video id. A link is only read for its id; every other site is refused.
 */

const ID = 'dQw4w9WgXcQ';

test('the video id is read from each way YouTube writes a video address', () => {
  for (const address of [
    `https://www.youtube.com/watch?v=${ID}`,
    `https://youtube.com/watch?v=${ID}&t=42s`,
    `https://m.youtube.com/watch?feature=share&v=${ID}`,
    `http://www.youtube.com/watch?v=${ID}`,
    `https://www.youtube.com/shorts/${ID}`,
    `https://www.youtube.com/shorts/${ID}?feature=share`,
    `https://youtu.be/${ID}`,
    `https://youtu.be/${ID}?si=abc&t=10`,
    `https://www.youtube.com/embed/${ID}`,
    `https://www.youtube-nocookie.com/embed/${ID}?start=5`,
    `https://www.youtube.com/live/${ID}`,
    // Copied without its "https://", or with spaces round it.
    `youtu.be/${ID}`,
    `  www.youtube.com/watch?v=${ID}  `,
  ]) {
    assert.equal(videoIdFrom(address), ID, address);
  }
  assert.equal(isVideoId(ID), true);
  assert.equal(isVideoId('short'), false);
  assert.equal(isVideoId(`${ID}x`), false);
});

test('every other site, and anything that is not a plain web address, is refused', () => {
  for (const address of [
    'https://vimeo.com/123456789',
    'https://player.vimeo.com/video/123456789',
    `javascript:alert("${ID}")`,
    `javascript://www.youtube.com/watch?v=${ID}`,
    `data:text/html,https://www.youtube.com/watch?v=${ID}`,
    `file:///C:/www.youtube.com/watch?v=${ID}`,
    // Addresses made to look like YouTube's.
    `https://www.youtube.com.example.com/watch?v=${ID}`,
    `https://notyoutube.com/watch?v=${ID}`,
    `https://example.com/?u=https://www.youtube.com/watch?v=${ID}`,
    `https://example.com/watch?v=${ID}#https://youtu.be/${ID}`,
    `https://www.youtube.com@example.com/watch?v=${ID}`,
    `https://user:word@www.youtube.com/watch?v=${ID}`,
    `https://www.youtube.com:8443/watch?v=${ID}`,
    `https://music.youtube.com/watch?v=${ID}`,
    // YouTube, but not a video.
    'https://www.youtube.com/',
    'https://www.youtube.com/@somechannel',
    'https://www.youtube.com/playlist?list=PL1234567890',
    `https://www.youtube.com/channel/${ID}`,
    'https://www.youtube.com/watch?v=tooshort',
    `https://www.youtube.com/watch?v=${ID}extra`,
    `https://youtu.be/${ID}/more`,
    '',
    '   ',
    'not an address at all',
    `https://youtu.be/${'a'.repeat(3000)}`,
  ]) {
    assert.equal(videoIdFrom(address), null, address);
  }
  for (const other of [null, undefined, 7, {}, [`https://youtu.be/${ID}`]]) assert.equal(videoIdFrom(other), null);
});

test("the player's address is YouTube's own, with the page's address, the start and the end in it", () => {
  const address = youtubeEmbedUrl({ videoId: ID, startSec: 30, endSec: 95 }, 'http://localhost:4747');
  assert.ok(address);
  const url = new URL(address);
  assert.equal(url.origin, 'https://www.youtube-nocookie.com');
  assert.equal(url.origin, YOUTUBE_PLAYER_HOST);
  assert.equal(url.pathname, `/embed/${ID}`);
  assert.deepEqual(Object.fromEntries(url.searchParams), { enablejsapi: '1', origin: 'http://localhost:4747', start: '30', end: '95', rel: '0', playsinline: '1' });

  // Without a part chosen there is no start and no end; fractions are whole seconds.
  const whole = new URL(youtubeEmbedUrl({ videoId: ID }, 'https://studio.example')!);
  assert.deepEqual(Object.fromEntries(whole.searchParams), { enablejsapi: '1', origin: 'https://studio.example', rel: '0', playsinline: '1' });
  assert.equal(new URL(youtubeEmbedUrl({ videoId: ID, startSec: 12.9 }, 'http://localhost:4747')!).searchParams.get('start'), '12');
  // An end at or before the start would play nothing: it is left out.
  assert.equal(new URL(youtubeEmbedUrl({ videoId: ID, startSec: 60, endSec: 60 }, 'http://localhost:4747')!).searchParams.has('end'), false);
  assert.equal(new URL(youtubeEmbedUrl({ videoId: ID, startSec: -5, endSec: Number.NaN }, 'http://localhost:4747')!).search.includes('start'), false);
  // Something that is not the page's own address is never passed on as one.
  for (const origin of ['null', '', 'file://', 'http://localhost:4747/watch.html', 'http://localhost:4747?x=1']) {
    assert.equal(new URL(youtubeEmbedUrl({ videoId: ID }, origin)!).searchParams.has('origin'), false, origin);
  }
});

test('nothing is framed for an id that is not a video id', () => {
  for (const videoId of ['', 'short', `${ID}/../../evil`, `${ID}?autoplay=1`, 'https://evil.example/x', `${ID} `]) {
    assert.equal(youtubeEmbedUrl({ videoId }, 'http://localhost:4747'), null, videoId);
    assert.equal(youtubeWatchUrl(videoId), null, videoId);
  }
  assert.equal(youtubeWatchUrl(ID), `https://www.youtube.com/watch?v=${ID}`);
  assert.equal(youtubeWatchUrl(ID, 75.4), `https://www.youtube.com/watch?v=${ID}&t=75s`);
});

test('a clip is a YouTube id and whole seconds, or it is not a clip', () => {
  assert.deepEqual(readEmbed({ provider: 'youtube', videoId: ID, startSec: 10.7, endSec: 40, extra: 'x' }), { provider: 'youtube', videoId: ID, startSec: 10, endSec: 40 });
  assert.deepEqual(readEmbed({ provider: 'youtube', videoId: ID, startSec: '10', endSec: -1 }), { provider: 'youtube', videoId: ID });
  assert.deepEqual(readEmbed({ provider: 'youtube', videoId: ID, startSec: 50, endSec: 20 }), { provider: 'youtube', videoId: ID, startSec: 50 });
  for (const raw of [null, undefined, 'x', { provider: 'vimeo', videoId: ID }, { provider: 'youtube', videoId: 'nope' }, { provider: 'youtube' }, { videoId: ID }]) {
    assert.equal(readEmbed(raw), null);
  }
});

test("the player's numbers become playing, paused, ended, or blocked with its error number", () => {
  assert.equal(playStateOf(1), 'playing');
  assert.equal(playStateOf(2), 'paused');
  assert.equal(playStateOf(0), 'ended');
  assert.equal(playStateOf(-1), 'idle');
  assert.equal(playStateOf(5), 'idle');
  // Stopping to load is not a change: the clip that was playing is still the clip that is on.
  assert.equal(playStateOf(3), null);
  assert.equal(playStateOf('1'), null);
  assert.equal(playStateOf(undefined), null);
  assert.deepEqual([...BLOCK_CODES], [2, 5, 100, 101, 150, 153]);
  for (const code of BLOCK_CODES) {
    assert.equal(blockCodeOf(code), code);
    assert.match(blockedWhy(code), /^[A-Z].*\.$/, `error ${code} has a plain sentence`);
  }
  assert.equal(blockCodeOf('150'), undefined);
  assert.equal(blockCodeOf(1.5), undefined);
  // The owner turned off playing on other sites: the desk is told to open it on YouTube.
  assert.match(blockedWhy(150), /on YouTube/);
  assert.equal(blockedWhy(101), blockedWhy(150));
  // No number at all: the player never loaded.
  assert.match(blockedWhy(undefined), /did not load/);
  // A number that is not on the list: the player did load and YouTube refused the video, so the
  // sentence says that, with the number, and does not send anyone to check the connection.
  for (const code of [1, 3, 99, 151, 1000]) {
    assert.equal(blockedWhy(code), `YouTube would not play this video here (its error ${code}). Open it on YouTube instead.`);
    assert.doesNotMatch(blockedWhy(code), /did not load|connection/);
  }
  for (const code of BLOCK_CODES) assert.doesNotMatch(blockedWhy(code), /did not load/, `error ${code} is not a player that did not load`);
});
