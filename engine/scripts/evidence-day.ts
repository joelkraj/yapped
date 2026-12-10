/**
 * The offline proof of a whole day, games and stream, without one paid call or one request to the web:
 *
 *   pnpm --filter @yapped/engine evidence-day
 *
 * In a new temporary projects folder, with P05's made-up stream day (engine/test/fixtures/stream/day.ts)
 * and three hand-made recorded games, it:
 *
 *  1. prepares the day with the free steps (prepareDay, model off): the pair record, the topics, four games
 *     and tonight's plan;
 *  2. makes the 'tonight' show from the plan through the stream routes, begins it, and walks every part and
 *     every item through the show store on a fake clock: the scene is 'react' whenever an item is on and
 *     the part's own scene otherwise; then reads the chapters;
 *  3. opens a scripted live session (no voice, no model: the scripted cohost the session tests use) on a
 *     part with items, puts one item on and plays and pauses it once: the program shows the item and the
 *     scene 'react', the edit gets exactly one leave-out start and one end, and the item's on and off are
 *     in the session's events;
 *  4. closes the session and carries on solo with no connection: item ops still work and the program follows;
 *  5. reads the pair record through its route: three games, the score as the recordings have it.
 *
 * fetch is replaced by one that throws: any request at all fails the run. It writes lab/out/evidence-day.json,
 * every step with passed true or false and what it saw, and exits 1 if any step failed.
 */
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import type http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

// ---- Before anything of the engine loads: a folder of its own, no key, and no web ----
const projects = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-evidence-day-'));
process.env.YAPPED_PROJECTS = projects;
process.env.YAPPED_CHANNELS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-evidence-day-channels-'));
const asked: string[] = [];
globalThis.fetch = (async (input: unknown) => {
  asked.push(String(input instanceof Request ? input.url : input));
  throw new Error('no network in the evidence run');
}) as typeof fetch;

const { pinObsForTests } = await import('../src/show/obs-link.js');
pinObsForTests('off');
const { repoRoot } = await import('../src/config.js');
const { prepareDay } = await import('../src/day.js');
const { topicsFile } = await import('../src/stream/candidates.js');
const { handleStream } = await import('../src/stream/routes.js');
const { handlePair } = await import('../src/cohost/pair-routes.js');
const { createShows } = await import('../src/show/shows.js');
const { engineShows } = await import('../src/show/show-link.js');
const { program } = await import('../src/show/program.js');
const { handleLiveSocket } = await import('../src/live/socket.js');
const { UserError } = await import('../src/http-util.js');
const { DAY, NOW, fixtureDay } = await import('../test/fixtures/stream/day.js');
type Guard = import('../src/guard.js').Guard;
type ProgramScene = import('@yapped/shared').ProgramScene;
type SessionParts = import('../src/live/socket.js').SessionParts;
type LiveCohost = import('../src/live/grok-voice.js').LiveCohost;
type LiveCohostHandlers = import('../src/live/grok-voice.js').LiveCohostHandlers;
type ShowRecord = import('../src/show/shows.js').ShowRecord;

// (After the imports: a .env applied when they loaded must not lend this run a key.)
for (const key of ['ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY', 'FAL_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'OPENAI_API_KEY', 'ELEVENLABS_API_KEY', 'UPLOAD_POST_API_KEY', 'YOUTUBE_API_KEY', 'RESTREAM_CLIENT_ID', 'RESTREAM_CLIENT_SECRET', 'YAPPED_INITIATIVE', 'YAPPED_WATCH_LISTEN']) delete process.env[key];
process.env.YAPPED_PERSONA = 'gremlin';
process.env.YAPPED_CREATOR = 'Joel';
process.env.YAPPED_SHOWRUNNER_MODEL = 'off';

interface Step {
  name: string;
  passed: boolean;
  saw: string[];
  failed?: string;
}
const steps: Step[] = [];
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** One step: what it saw, and whether every check in it held. A failed check ends the step, not the run. */
async function step(name: string, run: (saw: (line: string) => void, check: (ok: unknown, what: string) => void) => Promise<void>) {
  const saw: string[] = [];
  const result: Step = { name, passed: false, saw };
  try {
    await run(
      (line) => void saw.push(line),
      (ok, what) => {
        if (!ok) throw new Error(what);
      },
    );
    result.passed = true;
  } catch (err) {
    result.failed = err instanceof Error ? err.message : String(err);
  }
  steps.push(result);
  console.log(`${result.passed ? 'passed' : 'FAILED'}  ${name}${result.failed ? `: ${result.failed}` : ''}`);
}

// ---- A route called as the server calls it, after its guard ----
const guard = { refuse: () => null, tooMany: () => false, token: 'evidence' } as unknown as Guard;
type Handler = (req: http.IncomingMessage, res: http.ServerResponse, url: URL) => Promise<boolean>;
async function call(handler: Handler, method: string, target: string, body?: unknown): Promise<{ status: number; body: any }> {
  const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), { method, url: target, headers: { 'content-type': 'application/json', 'x-yapped-token': 'evidence' } }) as unknown as http.IncomingMessage;
  const answer = { status: 0, text: '' };
  const res = {
    setHeader: () => undefined,
    writeHead(status: number) {
      answer.status = status;
      return res;
    },
    end(data: string | Buffer = '') {
      answer.text = data.toString();
    },
  } as unknown as http.ServerResponse;
  try {
    if (!(await handler(req, res, new URL(target, 'http://127.0.0.1')))) return { status: 404, body: { error: 'not found' } };
  } catch (err) {
    return { status: err instanceof UserError ? err.status : 500, body: { error: err instanceof Error ? err.message : String(err) } };
  }
  return { status: answer.status, body: answer.text.startsWith('{') || answer.text.startsWith('[') ? JSON.parse(answer.text) : answer.text };
}

// ---- Three hand-made recorded games: Joel wins two Who Am I, Gremlin wins a secret duel ----
function makeSession(sessionId: string, deck: { id: string; title: string; format: string }, lines: Record<string, unknown>[]) {
  const dir = path.join(projects, sessionId);
  fs.mkdirSync(path.join(dir, 'events'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'deck'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ channel: 'main', persona: 'gremlin', creator: 'Joel' }, null, 2));
  fs.writeFileSync(path.join(dir, 'deck', `${deck.id}.json`), JSON.stringify({ ...deck, items: [] }));
  const all = [{ t: 0.1, type: 'trace', what: 'the session began' }, ...lines, { t: 400, type: 'cohost-reply', text: 'Good game.' }];
  fs.writeFileSync(path.join(dir, 'events', 'session.jsonl'), all.map((line) => JSON.stringify(line)).join('\n') + '\n');
}
const whoAmI = (creator: number, cohost: number) => ({ t: 300, type: 'game', format: 'who-am-i', style: 'together', title: 'Who Am I', phase: 'finished', score: { creator, cohost } });
makeSession('2026-12-06-19-00-00-aaaaaa', { id: 'movie-villains', title: 'Movie villains', format: 'who-am-i' }, [whoAmI(3, 1)]);
makeSession('2026-12-07-19-00-00-bbbbbb', { id: 'secret-foods', title: 'Secret foods', format: 'secret-duel' }, [{ t: 200, type: 'game', format: 'secret-duel', title: 'Secret foods', phase: 'finished', score: { creator: 1, cohost: 2 } }]);
makeSession('2026-12-08-19-00-00-cccccc', { id: 'cartoon-heroes', title: 'Cartoon heroes', format: 'who-am-i' }, [whoAmI(4, 2)]);

// ---- The fixture's day of raw material, as the free feeds would have left it ----
const { file: topics } = fixtureDay(NOW);
fs.mkdirSync(path.dirname(topicsFile(DAY, projects)), { recursive: true });
fs.writeFileSync(topicsFile(DAY, projects), JSON.stringify(topics));

let clock = NOW;
const TZ = 'UTC';
const store = createShows(path.join(projects, '_shows-walk'), { now: () => clock });
const streamOpts = { projects, repo: repoRoot, clock: () => clock, shows: () => store };
const stream: Handler = (req, res, url) => handleStream(req, res, url, guard, streamOpts);
let tonightId = '';

await step('1. The day is prepared with the free steps: pair record, topics, four games, tonight\'s plan', async (saw, check) => {
  const result = await prepareDay(
    { day: DAY, by: 'command', model: false, now: NOW },
    {
      projects,
      repo: repoRoot,
      timeZone: TZ,
      gatherTopics: async () => topics,
      fetch: (async (url: string) => {
        asked.push(String(url));
        throw new Error('no network in the evidence run');
      }) as never,
    },
  );
  for (const s of result.steps) saw(`${s.name}: ${s.state}. ${s.detail}`);
  for (const name of ['pair', 'topics', 'games', 'stream']) check(result.steps.find((s) => s.name === name)?.state === 'done', `the ${name} step was not done`);
  check(['paid topics', 'sharpen', 'video reads'].every((name) => result.steps.find((s) => s.name === name)?.state !== 'done'), 'a paid step ran');
  check(result.pair?.games === 3, `the pair record has ${result.pair?.games} games, not 3`);
  check(result.games && result.games.challenges === 4, `${result.games?.challenges} games prepared, not 4`);
  check(result.stream && result.stream.items > 0, 'the plan has no items');
  check(result.spent.usd === 0 && result.spent.unknownCalls === 0, `spent ${result.spent.line}`);
  saw(`Games: ${result.games!.line}`);
  saw(`Stream: ${result.stream!.line}`);
});

await step("2. Tonight's show is made from the plan and every part and item is walked on a fake clock", async (saw, check) => {
  const made = await call(stream, 'POST', '/api/stream/plan/show', { day: DAY, purpose: 'tonight' });
  check(made.status === 200, `make tonight's show: ${made.status} ${JSON.stringify(made.body).slice(0, 200)}`);
  tonightId = made.body.show.rundown.showId;
  check(made.body.show.rehearsal === false && made.body.show.purpose === 'tonight', 'not a show for tonight');
  saw(`Show ${tonightId}: ${made.body.show.rundown.segments.length} parts.`);
  clock += 60_000;
  store.begin(tonightId);
  let walkedItems = 0;
  let parts = 0;
  const sceneOf = (record: ShowRecord) => record.rundown.segments.find((s) => s.id === record.state.segmentId)?.scene;
  for (let guardN = 0; guardN < 40 && store.get(tonightId).endedAt === null; guardN++) {
    let record = store.get(tonightId);
    parts += 1;
    const segment = record.rundown.segments.find((s) => s.id === record.state.segmentId)!;
    const items = segment.plan?.items ?? [];
    for (let i = 0; i < items.length + 1 && items.length; i++) {
      clock += 45_000;
      record = store.item(tonightId, { step: 1 }).show;
      if (!record.state.itemId) break;
      walkedItems += 1;
      check(record.state.scene === 'react', `item ${record.state.itemId} is on in the scene ${record.state.scene}, not react`);
    }
    if (record.state.itemId) {
      clock += 30_000;
      record = store.itemStatus(tonightId, record.state.itemId, 'done').show;
    }
    check(record.state.itemId == null ? record.state.scene === sceneOf(record) : true, `with no item on the scene is ${record.state.scene}, not the part's ${sceneOf(record)}`);
    saw(`${segment.title}: ${items.length} items, scene with none on: ${record.state.scene}.`);
    clock += 60_000;
    store.advance(tonightId);
  }
  check(store.get(tonightId).endedAt !== null, 'the show did not reach its end');
  check(walkedItems > 0, 'no item was walked');
  saw(`Walked ${parts} parts and ${walkedItems} items; the show ended at the fake clock's ${new Date(store.get(tonightId).endedAt!).toISOString()}.`);
  const chapters = await call(stream, 'GET', `/api/stream/chapters?show=${tonightId}`);
  check(chapters.status === 200, `chapters: ${chapters.status} ${JSON.stringify(chapters.body).slice(0, 200)}`);
  check(Array.isArray(chapters.body.lines) && chapters.body.lines.length >= parts, `${chapters.body.lines?.length} chapter lines for ${parts} parts`);
  check(chapters.body.lines[0].startsWith('0:00'), `the first chapter is not at 0:00: ${chapters.body.lines[0]}`);
  for (const line of chapters.body.lines.slice(0, 6)) saw(`chapter ${line}`);
});

// ---- The scripted session: the studio's socket and a cohost that only notes what it is given ----
class Studio extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  send() {}
  say(command: Record<string, unknown>) {
    this.emit('message', Buffer.from(JSON.stringify(command)), false);
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit('close');
  }
}
let liveId = '';
let reactPart = '';
let liveItems: string[] = [];

await step('3. A scripted live session on a part with items: the item on the program, the react scene, one leave-out start and one end, the item lines in the events', async (saw, check) => {
  // The live session reaches the engine's own shows, so the part is made again there from tonight's record.
  const tonight = store.get(tonightId);
  const withTwo = tonight.rundown.segments.filter((s) => (s.plan?.items.length ?? 0) >= 2 && s.kind !== 'break');
  // (The clips part when it has two, as a react part is what plays and pauses; else the first part with two.)
  const part = withTwo.find((s) => s.plan?.type === 'react') ?? withTwo[0];
  check(part, 'tonight has no part with two items');
  reactPart = part!.id;
  liveItems = part!.plan!.items.map((item) => item.id);
  const shows = engineShows();
  const made = shows.create({ title: "Tonight's stream, live part", segments: [part, { id: 'after', kind: 'conversation', title: 'Just talking' }], rehearsal: true, day: DAY });
  liveId = made.rundown.showId;
  shows.begin(liveId);
  const logs: Record<string, any>[] = [];
  let handlers: LiveCohostHandlers | null = null;
  const cohost: LiveCohost = {
    appendAudio: () => undefined,
    sendText: () => undefined,
    note: () => undefined,
    remember: () => undefined,
    interject: () => undefined,
    creatorTalkingFor: () => 0,
    interrupted: () => undefined,
    floorBusy: () => false,
    quietSince: () => 0,
    close: () => undefined,
  } as unknown as LiveCohost;
  const parts: Partial<SessionParts> = {
    openCohost: (_model, _persona, _setup, h) => {
      handlers = h;
      return cohost;
    },
    createReader: () => ({ voice: 'none', prepare: async (lines: string[]) => ({ ready: lines.length, of: lines.length, failed: null }), get: () => null }),
    openEars: async () => null,
    think: async () => null,
    thinkWell: async () => null,
    judgeBid: async () => null,
    onLog: (entry) => void logs.push(entry),
  } as Partial<SessionParts>;
  const studio = new Studio();
  const url = new URL(`ws://localhost/live?${new URLSearchParams({ persona: 'gremlin', memory: 'off', name: 'Joel', model: 'gemini', setup: 'A stream part.', show: liveId, segment: reactPart })}`);
  await handleLiveSocket(studio as unknown as import('ws').WebSocket, url, parts);
  await settle();
  check(handlers, 'the session did not open its (scripted) cohost');
  (handlers as unknown as LiveCohostHandlers).onEvent({ type: 'ready', voice: 'none' } as never);
  await sleep(200);
  const second = liveItems[1]!;
  shows.item(liveId, { itemId: second });
  await sleep(200);
  const snap = program.snapshot();
  saw(`Program: scene ${snap.scene}, item ${snap.item ? `"${snap.item.title}" from ${snap.item.source}` : 'none'}.`);
  check(snap.item && snap.item.title === part!.plan!.items[1]!.title, 'the program does not name the item that is on');
  check(snap.scene === ('react' satisfies ProgramScene), `the program's scene is ${snap.scene}, not react`);
  studio.say({ type: 'watching', on: true, itemId: second, atEpochMs: Date.now() });
  await sleep(300);
  studio.say({ type: 'watching', on: false, itemId: second, atSec: 12, atEpochMs: Date.now() });
  await sleep(1200);
  studio.close();
  await sleep(300);
  // (A mark is logged once as the studio is told it and once as written, with its seq: the written ones are the edit's.)
  const marks = logs.filter((entry) => entry.type === 'marker' && 'seq' in entry && /^exclude-/.test(entry.marker?.kind ?? '')).map((entry) => entry.marker.kind as string);
  saw(`Leave-out marks: ${marks.join(', ') || 'none'}.`);
  check(marks.filter((k) => k === 'exclude-start').length === 1 && marks.filter((k) => k === 'exclude-end').length === 1, `the marks were ${marks.join(', ')}`);
  const items = logs.filter((entry) => entry.type === 'item' && entry.from !== 'creator').map((entry) => `${entry.id} ${entry.state}`);
  saw(`Item lines in the session's events: ${items.join(', ')}.`);
  check(items.includes(`${second} on`) && items.includes(`${second} off`), 'the item on and off are not both in the events');
});

await step('4. Solo, with no connection: item ops still work and the program follows', async (saw, check) => {
  const shows = engineShows();
  check(shows.connections(liveId) === 0, 'a connection is still open');
  const first = liveItems[0]!;
  const back = shows.item(liveId, { itemId: first });
  check(back.ok && back.show.state.itemId === first, 'an item could not be put on without a connection');
  await settle();
  check(program.snapshot().item?.title === back.show.rundown.segments[0]!.plan!.items[0]!.title, 'the program did not follow the item put on solo');
  check(back.show.state.scene === 'react', `solo, the show's scene is ${back.show.state.scene}`);
  const done = shows.itemStatus(liveId, first, 'done');
  check(done.ok, 'an item could not be marked done solo');
  const next = shows.advance(liveId);
  check(next.ok, `the show could not move on solo: ${next.said}`);
  saw(`Put on "${back.show.rundown.segments[0]!.plan!.items[0]!.title}", marked it done and moved on to "${next.show.rundown.segments.find((s) => s.id === next.show.state.segmentId)?.title}", all with no session open.`);
});

await step('5. The pair record reads through its route: three games, as the recordings have them', async (saw, check) => {
  const pair: Handler = (req, res, url) => handlePair(req, res, url, guard, { projects, repo: repoRoot });
  const got = await call(pair, 'GET', '/api/pair');
  check(got.status === 200, `GET /api/pair: ${got.status}`);
  saw(got.body.recordLine);
  check(got.body.score.games === 3 && got.body.score.creator === 2 && got.body.score.cohost === 1, `the score is ${JSON.stringify(got.body.score)}`);
});

await step('6. Nothing was asked of the web', async (saw, check) => {
  saw(asked.length ? `Asked and refused: ${asked.join(', ')}` : 'No request was made.');
  check(asked.length === 0, `${asked.length} requests were attempted`);
});

const out = path.join(repoRoot, 'lab', 'out', 'evidence-day.json');
fs.mkdirSync(path.dirname(out), { recursive: true });
const passed = steps.every((s) => s.passed);
fs.writeFileSync(out, JSON.stringify({ v: 1, at: new Date().toISOString(), day: DAY, projects, passed, paidCalls: 0, requests: asked, steps }, null, 2) + '\n');
console.log(`${passed ? 'Every step passed' : 'A step FAILED'}. Written to ${out}.`);
process.exit(passed ? 0 : 1);
