import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LiveEvent, OutboxItem, PublishPlatform } from '@yapped/shared';
import { clipYield, joinPublication, profileOutcomes, proposeExperiments, type JoelReview, type PublicationRow, type SessionFacts } from '../src/learning/model.js';
import { mappingStep, reviewCard, type FirstUseInputs } from '../src/learning/first-use.js';
import { devicesFrom } from '../src/learning/routes.js';
import { productionParams, publishLiveEvent, setProductionParam } from '../../studio/src/production/bus.js';
import { armed, armNextSession, PREPARED_TTL_MS, settleArm } from '../../studio/src/learning/prepared.js';
import { cellText, devicesOk, inspectionLines, personaFor, sampleNote } from '../../studio/src/learning/view.js';

/**
 * Regressions for the reviewers' findings on the learning track: the whole-game cut is not a clip, a
 * group is compared only within one platform, long videos are kept apart from Shorts, a window whose band
 * has closed is missed rather than "not yet", first-use counts only Joel's own decisions on a produced
 * challenge and confirms the devices before calling step 1 done, and the phone's hand-over holds to its deck.
 */

const NOW = Date.parse('2026-12-04T12:00:00.000Z');
const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();

function facts(id: string, o: Partial<SessionFacts> = {}): SessionFacts {
  return { sessionId: id, channel: 'main', deckIds: [], shorts: [], edits: {}, ...o };
}

function item(o: { id: string; key: string; platform?: PublishPlatform; by?: 'creator' | 'rule' | 'batch'; auto?: boolean; test?: boolean; publishedHoursAgo?: number; kind?: 'moment' | 'episode' }): OutboxItem {
  const at = iso(NOW - 200 * HOUR);
  const publishedAt = o.publishedHoursAgo !== undefined ? iso(NOW - o.publishedHoursAgo * HOUR) : undefined;
  return {
    v: 1,
    plan: {
      v: 1,
      id: o.id,
      key: o.key,
      title: o.key,
      profileId: 'main',
      platform: o.platform ?? 'tiktok',
      destinationId: 'main.tiktok',
      asset: { id: `ma-${o.id}`, sha256: `sha-${o.id}`, kind: o.kind ?? 'moment' },
      metadata: { title: o.id, caption: '', description: '' },
      metadataRevision: `md-${o.id}`,
      visibility: 'public',
      timezone: 'America/New_York',
      approval: { by: o.by ?? 'creator', at, assetSha256: `sha-${o.id}`, metadataRevision: `md-${o.id}` },
      repeat: 0,
      ...(o.auto ? { auto: true } : {}),
      ...(o.test ? { test: true } : {}),
      origin: 'new',
      createdAt: at,
    },
    binding: { profileId: 'main', platform: o.platform ?? 'tiktok', destinationId: 'main.tiktok', accountId: 'acct', handle: 'main', origin: 'request', boundAt: at },
    state: publishedAt ? 'published' : 'queued',
    rev: 1,
    attempts: [],
    ...(publishedAt ? { published: { intentId: o.id, platform: o.platform ?? 'tiktok', publishedAt, observedAt: publishedAt, evidence: 'status' as const } } : {}),
    checks: 0,
    history: [],
    createdAt: at,
    updatedAt: at,
  } as OutboxItem;
}

/** A learnable published row with one measured 72 h views reading. */
function row(key: string, platform: PublishPlatform, views: number, o: { format?: string; kind?: PublicationRow['kind']; durationSec?: number } = {}): PublicationRow {
  return {
    intentId: `${key}|${platform}`,
    key,
    sessionId: key.split('/')[0]!,
    editId: key.split('/')[1]!,
    profileId: 'main',
    platform,
    account: { binding: 'request' },
    state: 'published',
    kind: o.kind ?? 'moment',
    format: { value: o.format ?? 'blind-auction', source: 'deck' },
    premise: { deckId: 'deck', source: 'deck' },
    cohost: { value: 'gremlin', source: 'session.json' },
    production: { preset: null, source: 'none' },
    durationSec: { value: o.durationSec ?? 30, source: 'asset' },
    sourceSpan: null,
    media: { assetId: 'a', sha256: null },
    packaging: { title: key, caption: '', metadataRevision: 'r', thumbnail: null },
    visibility: 'public',
    test: false,
    auto: false,
    publishedAt: iso(NOW - 100 * HOUR),
    publishedAtSource: 'platform',
    ageHours: 100,
    trains: true,
    excluded: [],
    windows: [{ window: '72h', metric: 'views', meaning: 'views', value: views, state: 'measured', ageHours: 72 }],
    latest: {},
  };
}

test('the game kept whole counts as a usable clip, the episode does not, and nothing below the bar does', () => {
  // (2026-12-07: the game is the session's first Short. The real session 2026-11-27-19-46-20-6b90ef had one
  // Short and a rendered whole-game edit: two clips now.)
  const s = facts('2026-11-27-19-46-20-6b90ef', {
    recordedSec: 356.2,
    shorts: [
      { id: 'is-a-samurai-sword', rendered: true, belowBar: false, whole: false },
      { id: 'whole-game', rendered: true, belowBar: false, whole: true },
      { id: 'episode', rendered: true, belowBar: false, whole: false },
      // Held below the bar: never rendered, counted as below the bar only.
      { id: 'a-weak-pick', rendered: false, belowBar: true, whole: false },
    ],
  });
  const accepted = [item({ id: 'w', key: `${s.sessionId}/whole-game` }), item({ id: 'x', key: `${s.sessionId}/is-a-samurai-sword` })];
  const [main] = clipYield({ [s.sessionId]: s }, accepted);
  assert.equal(main!.usable, 2);
  assert.equal(main!.belowBar, 1);
  assert.equal(main!.accepted, 2);
  assert.equal(main!.usablePerHour, Math.round((2 / (356.2 / 3600)) * 100) / 100);
});

test('three Shorts each on a different platform are shown, not compared', () => {
  const spread = [row('s1/a', 'tiktok', 10), row('s1/b', 'youtube', 20), row('s1/c', 'instagram', 30)];
  const [main] = profileOutcomes(spread, [{ id: 'main', name: 'Main', channels: ['main'] }]);
  const group = main!.byFormat[0]!;
  assert.equal(group.posts, 3);
  assert.deepEqual(group.perPlatform, { tiktok: 1, youtube: 1, instagram: 1 });
  assert.equal(group.enough, false);
  assert.ok(group.cells.every((c) => !c.enough));
  assert.match(main!.note, /Only 1 learnable Short on any one platform/);
  assert.match(sampleNote(group), /no more than 1 on any one platform/);
  assert.match(cellText(group.cells[0]!), /\(too few to compare\)$/);

  const same = [row('s1/a', 'tiktok', 10), row('s1/b', 'tiktok', 20), row('s1/c', 'tiktok', 30), row('s1/a', 'youtube', 5)];
  const g2 = profileOutcomes(same, [])[0]!.byFormat[0]!;
  assert.equal(g2.enough, true);
  assert.equal(g2.cells.find((c) => c.platform === 'tiktok')!.enough, true);
  assert.equal(g2.cells.find((c) => c.platform === 'youtube')!.enough, false, 'a one-post cell is still not compared');
});

test('an episode is kept out of the Shorts groups and the length experiment', () => {
  const shorts = [row('s1/a', 'youtube', 100, { durationSec: 20 }), row('s1/b', 'youtube', 120, { durationSec: 25 }), row('s2/a', 'youtube', 300, { durationSec: 50 }), row('s2/b', 'youtube', 320, { durationSec: 55 })];
  const episode = row('s1/episode', 'youtube', 5000, { kind: 'episode', durationSec: 1200 });
  const [main] = profileOutcomes([...shorts, episode], []);
  assert.equal(main!.longVideos, 1);
  assert.equal(main!.byFormat[0]!.posts, 4);
  assert.deepEqual(main!.byFormat[0]!.cells[0]!.values.sort((a, b) => a - b), [100, 120, 300, 320]);
  const empty: JoelReview = { source: '', posted: 0, rejected: 0, duplicates: 0, skipsWithoutVerdict: 0, flagged: { clarity: [], ending: [], pace: [], other: [], 'no-reason': [] }, rejectedCuts: [] };
  const length = proposeExperiments([...shorts, episode], empty).proposals.find((p) => p.change === 'length')!;
  // The median of the Shorts alone (37.5 s), not one pulled up by the episode.
  assert.match(length.try, /longer than 38 s/);
  assert.equal(length.evidence.posts, 4);
});

test('a window whose band has closed with no reading is missed, not "not yet"', () => {
  // 100 h old and nothing read between 60 h and 96 h: the 72 h band is shut.
  const it = item({ id: 'p', key: 's/a', publishedHoursAgo: 100 });
  const joined = joinPublication(it, { now: NOW, snapshots: {}, assets: {}, sessions: {}, profiles: [] });
  assert.equal(joined.windows.find((w) => w.window === '72h' && w.metric === 'views')!.state, 'missed');
  assert.equal(joined.windows.find((w) => w.window === '7d' && w.metric === 'views')!.state, 'not-yet');
  // 80 h old: the band is still open, so a reading can still come.
  const open = joinPublication(item({ id: 'q', key: 's/b', publishedHoursAgo: 80 }), { now: NOW, snapshots: {}, assets: {}, sessions: {}, profiles: [] });
  assert.equal(open.windows.find((w) => w.window === '72h' && w.metric === 'views')!.state, 'not-yet');
});

const DIRECTED = '2026-12-03-20-00-00-bbbbbb';
const directed = (preset: string, o: Partial<SessionFacts> = {}) =>
  facts(DIRECTED, { production: { preset }, recordedSec: 400, shorts: [{ id: 'refuses', title: 'Gremlin refuses to explain', rendered: true, belowBar: false, whole: false }], ...o });

test('only a produced challenge counts as the directed challenge', () => {
  const base = { items: [], skips: [], verdicts: [] };
  assert.equal(reviewCard({ ...base, sessions: { [DIRECTED]: directed('blind-challenge') } }), null);
  assert.equal(reviewCard({ ...base, sessions: { [DIRECTED]: directed('planned-entertainment') } }), null);
  assert.equal(reviewCard({ ...base, sessions: { [DIRECTED]: directed('produced-challenge') } })?.sessionId, DIRECTED);
});

test("step 3's decisions are Joel's own, on this session's show", () => {
  const sessions: FirstUseInputs['sessions'] = {
    [DIRECTED]: directed('produced-challenge'),
    // An older Short with the same title on another show, and one on this show.
    old: facts('2026-11-01-10-00-00-aaaaaa', { channel: 'cooking', shorts: [{ id: 'x', title: 'Gremlin refuses to explain', rendered: true, belowBar: false, whole: false }] }),
  };
  const verdicts = [{ channel: 'cooking', good: false, why: 'limp', title: 'Gremlin refuses to explain', line: 1 }];
  const autopilot = item({ id: 'auto', key: `${DIRECTED}/refuses`, by: 'rule', auto: true });
  const testPost = item({ id: 'test', key: `${DIRECTED}/refuses`, test: true });
  assert.equal(reviewCard({ sessions, items: [autopilot, testPost], skips: [], verdicts })?.decisions, 0, 'autopilot, a test post and a verdict on another show are not his review');

  const mine = [{ channel: 'main', good: true, why: '', title: 'gremlin refuses to explain ', line: 2 }];
  assert.equal(reviewCard({ sessions, items: [], skips: [], verdicts: mine })?.decisions, 1);
  assert.equal(reviewCard({ sessions, items: [item({ id: 'me', key: `${DIRECTED}/refuses` })], skips: [], verdicts: [] })?.decisions, 1);
  // The same title on another session of this show: the verdict cannot be told apart, so it is not counted.
  const twin = { ...sessions, twin: facts('2026-11-02-10-00-00-cccccc', { shorts: [{ id: 'y', title: 'Gremlin refuses to explain', rendered: true, belowBar: false, whole: false }] }) };
  assert.equal(reviewCard({ sessions: twin, items: [], skips: [], verdicts: mine })?.decisions, 0);
});

test('step 1 is done only once the camera and mic were opened by a preflight', () => {
  const inputs = { channels: [{ id: 'main', name: 'Main', persona: 'gremlin', problems: [] }], profiles: [], destinations: [], models: [{ id: 'gemini', label: 'Gemini', ready: true }], readerReady: true };
  const views = [
    { id: 'main', name: 'Main', channels: ['main'], destinations: [{ platform: 'youtube', trusted: true, handle: 'joel', health: { state: 'connected' }, healthLabel: 'Connected.' }] },
  ] as unknown as Parameters<typeof mappingStep>[1];
  assert.equal(mappingStep(inputs, views).state, 'todo', 'never checked is not confirmed');
  assert.equal(mappingStep({ ...inputs, devices: { ok: false, at: iso(NOW) } }, views).state, 'todo');
  const done = mappingStep({ ...inputs, devices: { ok: true, at: iso(NOW) } }, views);
  assert.equal(done.state, 'done');
  assert.equal(done.items.find((i) => i.label === 'Camera and microphone')?.state, 'ok');

  assert.deepEqual(devicesFrom(new URL('http://x/api/learning/first-use?devices=ok&devicesAt=2026-12-04T10:00:00.000Z')), { ok: true, at: '2026-12-04T10:00:00.000Z' });
  assert.equal(devicesFrom(new URL('http://x/api/learning/first-use?devices=yes&devicesAt=2026-12-04T10:00:00.000Z')), undefined);
  assert.equal(devicesFrom(new URL('http://x/api/learning/first-use?devices=ok')), undefined);
  assert.equal(devicesOk([{ id: 'camera', state: 'ok' }, { id: 'mic', state: 'ok' }]), true);
  assert.equal(devicesOk([{ id: 'camera', state: 'ok' }, { id: 'mic', state: 'fail' }]), false);
});

test("the Today preflight sends the show's own cohost", () => {
  const channels = [{ id: 'main', name: 'Main', persona: 'gremlin' }, { id: 'cooking', name: 'Cooking', persona: 'chef' }];
  assert.equal(personaFor(channels, 'cooking'), 'chef');
  assert.equal(personaFor(channels, 'gone'), undefined);
  assert.equal(personaFor([channels[0]!], 'gone'), 'gremlin', 'the only show there is');
});

test("the phone's hand-over holds only for its deck, and not after it goes stale", () => {
  setProductionParam('preset', 'blind-challenge');
  setProductionParam('brief', null);
  // A segment had set a preset: arming replaces it for the take, and taking the arm off puts it back.
  armNextSession({ deckId: 'deck-a', preset: 'produced-challenge' }, 1000);
  assert.deepEqual(productionParams(), { preset: 'produced-challenge' });
  settleArm('deck-b', 2000);
  assert.ok(!armed(), 'another deck opens an ordinary session');
  assert.deepEqual(productionParams(), { preset: 'blind-challenge' });

  setProductionParam('preset', null);
  armNextSession({ deckId: 'deck-a', preset: 'produced-challenge' }, 1000);
  settleArm('', 2000);
  assert.ok(!armed(), 'no game, just talk: never produced');
  assert.deepEqual(productionParams(), {});

  armNextSession({ deckId: 'deck-a', preset: 'produced-challenge' }, 1000);
  settleArm('deck-a', 1000 + PREPARED_TTL_MS + 1);
  assert.ok(!armed(), 'stale');

  armNextSession({ deckId: 'deck-a', preset: 'produced-challenge' }, 1000);
  settleArm('deck-a', 2000);
  assert.ok(armed());
  assert.deepEqual(productionParams(), { preset: 'produced-challenge' });
  publishLiveEvent({ type: 'status', text: 'Listening' } as unknown as LiveEvent);
  assert.ok(!armed());
  assert.deepEqual(productionParams(), {});
});

test("a carried-over test post's receipt, account, platform id and analytics are shown", () => {
  const lines = inspectionLines({
    receipt: { jobId: '511ab318', requestId: 'e65519bf', carriedOver: true },
    visibility: 'public',
    test: true,
    account: { binding: 'legacy-unknown' },
    platformPostId: 'U0ZHUxJdesw',
    url: 'https://www.youtube.com/shorts/U0ZHUxJdesw',
    analytics: { views: { value: 0, state: 'stale', source: 'legacy:posts.json', observedAt: '2026-11-15T18:10:00.000Z' } },
  });
  const text = lines.join('\n');
  assert.match(text, /job 511ab318, request e65519bf \(carried over/);
  assert.match(text, /a test post/);
  assert.match(text, /not recorded when it was posted/);
  assert.match(text, /U0ZHUxJdesw, https:\/\/www\.youtube\.com/);
  assert.match(text, /views 0 \(stale, from legacy:posts\.json, 2026-11-15/);
});
