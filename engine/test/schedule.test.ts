import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Post } from '../src/posting.js';
import { busyAt, slotResults, suggestTimes, type BestTimes } from '../src/schedule.js';

// Followers online by hour, as TikTok reported it for a real account: busiest mid-morning, quietest early evening.
const online = [353, 389, 389, 442, 433, 479, 462, 483, 527, 513, 519, 489, 496, 438, 316, 264, 210, 198, 158, 168, 243, 356, 370, 353];
const tiktok: BestTimes = { platform: 'tiktok', source: 'audience_activity', byHour: online.map((v) => Math.round((v / 527) * 100) / 100) };
const nothing: BestTimes = { platform: 'youtube', source: 'none', byHour: [] };

test('suggested times are the busiest hours, spread out, and there are none without data', () => {
  assert.deepEqual(suggestTimes([tiktok, nothing], 3), ['05:00', '08:00', '12:00']);
  assert.deepEqual(suggestTimes([tiktok], 1), ['08:00']);
  assert.deepEqual(suggestTimes([nothing], 3), []);
  // Late night and early morning are neighbours.
  const night: BestTimes = { platform: 'x', source: 'account_posts', byHour: Array.from({ length: 24 }, (_, h) => (h === 23 ? 1 : h === 0 ? 0.99 : h === 12 ? 0.5 : 0.1)) };
  assert.deepEqual(suggestTimes([night], 2), ['12:00', '23:00']);
});

test('a posting time is rated by how busy the audience is then', () => {
  assert.equal(busyAt([tiktok], '08:00'), 1);
  assert.equal(busyAt([tiktok], '17:00'), 0.38);
  assert.equal(busyAt([nothing], '17:00'), null);
});

test('views are averaged by the time of day a post went out, per platform, leaving out new posts, tests and episodes', () => {
  const now = new Date(2026, 10, 20, 12, 0).getTime();
  const at = (day: number, hour: number) => new Date(2026, 10, day, hour, 0).toISOString();
  const posts = [
    { status: 'posted', at: at(17, 17), updatedAt: at(17, 17), metrics: { tiktok: { views: 100 }, youtube: { views: 300 } } },
    { status: 'posted', at: at(18, 17), updatedAt: at(18, 17), metrics: { tiktok: { views: 200 } } },
    { status: 'posted', at: at(18, 20), updatedAt: at(18, 20), metrics: { tiktok: { views: 50 } } },
    { status: 'posted', at: at(20, 8), updatedAt: at(20, 8), metrics: { tiktok: { views: 9 } } },
    { status: 'posted', test: true, at: at(17, 9), updatedAt: at(17, 9), metrics: { tiktok: { views: 7 } } },
    { status: 'posted', episode: true, at: at(17, 9), updatedAt: at(17, 9), metrics: { youtube: { views: 5000 } } },
    { status: 'scheduled', at: at(21, 9), updatedAt: at(19, 9) },
  ] as Post[];
  // One platform at a time: a TikTok view and a YouTube view are counted by different rules, so they are never added.
  assert.deepEqual(slotResults(posts, now), [
    { time: '17:00', platform: 'tiktok', posts: 2, averageViews: 150 },
    { time: '17:00', platform: 'youtube', posts: 1, averageViews: 300 },
    { time: '20:00', platform: 'tiktok', posts: 1, averageViews: 50 },
  ]);
});
