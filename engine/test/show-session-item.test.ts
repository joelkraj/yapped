import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import type http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import type { LiveCommand, LiveEvent } from '@yapped/shared';

/**
 * The item a show has on, all the way to a live session, offline (no voice, no model, no network): an
 * item put on through the studio's own route reaches the segment's connection in its next 'show' event,
 * the session is handed what the cohost may know of it, and the program names it. The session is the
 * real one, with the scripted voice show-session.test.ts uses.
 */
process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-show-session-item-'));
delete process.env.YAPPED_INITIATIVE;
// A show's scene change moves OBS when OBS control is on: here it is off, whatever .env says.
(await import('../src/show/obs-link.js')).pinObsForTests('off');
const { handleLiveSocket } = await import('../src/live/socket.js');
const { engineShows } = await import('../src/show/show-link.js');
const { handleShow } = await import('../src/show/routes.js');
const { program } = await import('../src/show/program.js');
const { UserError } = await import('../src/http-util.js');
type Guard = import('../src/guard.js').Guard;
type SessionParts = import('../src/live/socket.js').SessionParts;
type LiveCohost = import('../src/live/grok-voice.js').LiveCohost;
type LiveCohostHandlers = import('../src/live/grok-voice.js').LiveCohostHandlers;

const START = Date.parse('2026-12-09T19:00:00Z');
const FOUND = '2026-12-09T15:00:00.000Z';
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

class Studio extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  received: LiveEvent[] = [];
  send(data: unknown) {
    if (typeof data === 'string') this.received.push(JSON.parse(data) as LiveEvent);
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit('close');
  }
}

async function open(t: import('node:test').TestContext, params: Record<string, string>) {
  const studio = new Studio();
  let handlers!: LiveCohostHandlers;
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
  };
  const parts: Partial<SessionParts> = {
    openCohost: (_model, _persona, _setup, given) => {
      handlers = given;
      return cohost;
    },
    createReader: () => ({ voice: 'test', prepare: async (lines: string[]) => ({ ready: lines.length, of: lines.length, failed: null }), get: () => null }),
    openEars: async () => null,
    think: async () => null,
    thinkWell: async () => null,
    judgeBid: async () => null,
    onLog: () => undefined,
  };
  const url = new URL(`ws://localhost/live?${new URLSearchParams({ persona: 'gremlin', memory: 'off', name: 'Joel', model: 'gemini', ...params })}`);
  await handleLiveSocket(studio as unknown as import('ws').WebSocket, url, parts);
  await settle();
  // Whatever reaches the session's command handler, from the studio or from the show.
  const commands: LiveCommand[] = [];
  studio.on('message', (data: Buffer, isBinary: boolean) => void (!isBinary && commands.push(JSON.parse(data.toString('utf8')) as LiveCommand)));
  const pass = async (ms: number) => {
    for (let left = ms; left > 0; left -= 20) {
      t.mock.timers.tick(Math.min(20, left));
      await settle();
    }
  };
  return { studio, handlers: () => handlers, commands, pass };
}

/** A POST to the studio's show routes, as the studio makes it, without a network: the answer's status and body. */
async function post(pathname: string, body: unknown): Promise<{ status: number; body: Record<string, any> }> {
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', url: pathname, headers: { 'content-type': 'application/json' } });
  let status = 0;
  let text = '';
  const res = {
    writeHead(code: number) {
      status = code;
      return res;
    },
    setHeader: () => undefined,
    end(data?: string) {
      text = data ?? '';
    },
  };
  try {
    const answered = await handleShow(req as unknown as http.IncomingMessage, res as unknown as http.ServerResponse, new URL(pathname, 'http://127.0.0.1'), {} as Guard);
    assert.equal(answered, true, `${pathname} is one of the show routes`);
  } catch (err) {
    if (err instanceof UserError) return { status: err.status, body: { error: err.message } };
    throw err;
  }
  return { status, body: JSON.parse(text) as Record<string, any> };
}

const shows = (events: LiveEvent[]) => events.filter((event): event is Extract<LiveEvent, { type: 'show' }> => event.type === 'show');
const itemsTold = (commands: LiveCommand[]) => commands.filter((command): command is Extract<LiveCommand, { type: 'item' }> => command.type === 'item');

const headline = (id: string, title: string) => ({
  id,
  kind: 'headline',
  title,
  source: 'BBC News',
  url: `https://news.example/${id}`,
  summary: `What the feed said about ${id}.`,
  why: `PRIVATE why ${id}`,
  angle: `PRIVATE angle ${id}`,
  cohost: `Where Gremlin stands on ${id}.`,
  rights: 'link-only',
  origin: { from: 'news-rss', at: FOUND },
});

test("an item put on through the studio's route reaches the segment's own session: its next show event carries the item, and the session is handed what the cohost may know", async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: START });
  const store = engineShows();
  const show = store.create({
    title: 'Wednesday stream',
    segments: [
      { id: 'hits', kind: 'conversation', title: 'The hits', plan: { type: 'hits', items: [headline('bridge', 'Storm closes the bridge for a third day'), headline('trains', 'Trains run late across the north')] } },
      { id: 'posts', kind: 'chat', title: 'Posts', plan: { type: 'posts', items: [headline('ferry', 'The ferry is full')] } },
    ],
  });
  const id = show.rundown.showId;
  assert.equal((await post(`/api/show/shows/${id}/begin`, {})).body.show.state.itemId, 'bridge');
  const { studio, handlers, commands, pass } = await open(t, { show: id, segment: 'hits' });
  try {
    handlers().onEvent({ type: 'ready', voice: 'test' });
    await pass(100);
    // As it joins: the item that is already on, in the react scene, and the cohost's cut of it.
    const joined = shows(studio.received).at(-1)!.state;
    assert.deepEqual([joined.segmentId, joined.itemId, joined.scene], ['hits', 'bridge', 'react']);
    assert.equal(program.snapshot().scene, 'react', 'the program takes the react scene from the show');
    assert.deepEqual(program.snapshot().item, { kind: 'headline', title: 'Storm closes the bridge for a third day', source: 'BBC News' });
    assert.equal(itemsTold(commands).length, 1);
    assert.deepEqual(itemsTold(commands)[0], {
      type: 'item',
      item: { id: 'bridge', kind: 'headline', title: 'Storm closes the bridge for a third day', source: 'BBC News', summary: 'What the feed said about bridge.', cohost: 'Where Gremlin stands on bridge.' },
      segment: { title: 'The hits', type: 'hits' },
    });

    // Joel puts the next one on from the studio.
    const before = shows(studio.received).length;
    const put = await post(`/api/show/shows/${id}/item`, { itemId: 'trains' });
    assert.equal(put.status, 200);
    assert.equal(put.body.said, 'On: Trains run late across the north.');
    await pass(100);
    const next = shows(studio.received)[before];
    assert.equal(next?.state.itemId, 'trains', "the next show event on the segment's own connection carries the item");
    assert.equal(next?.state.scene, 'react');
    assert.equal(shows(studio.received).at(-1)!.state.itemId, 'trains');
    assert.equal(itemsTold(commands).at(-1)!.item!.id, 'trains');
    assert.equal(program.snapshot().item!.title, 'Trains run late across the north');

    // The session's own direction says something of its own (a mute): the item is still in what the studio is sent.
    assert.equal((await post(`/api/show/shows/${id}/mute`, { what: 'cohost', muted: true })).status, 200);
    await pass(100);
    const muted = shows(studio.received).at(-1)!.state;
    assert.deepEqual([muted.cohostMuted, muted.itemId], [true, 'trains']);
    await post(`/api/show/shows/${id}/mute`, { what: 'cohost', muted: false });
    await pass(100);

    // Past the last one: none on, the segment's own scene, and the session is told there is none.
    const past = await post(`/api/show/shows/${id}/item`, { step: 1 });
    assert.equal(past.body.said, 'That was the last item of this part.');
    await pass(100);
    const none = shows(studio.received).at(-1)!.state;
    assert.deepEqual([none.itemId, none.scene], [null, 'conversation']);
    assert.equal(program.snapshot().scene, 'conversation');
    assert.equal(program.snapshot().item, null);
    assert.equal(itemsTold(commands).at(-1)!.item, null);

    // Nothing private went to the studio's socket or to the session, and nothing of it broke the session.
    assert.equal(JSON.stringify(commands).includes('PRIVATE'), false, "Joel's notes are not the cohost's");
    assert.equal(studio.received.some((event) => event.type === 'error'), false, 'the session carries on');

    // The show moves on: this connection, about to be closed, is not handed the next segment's item.
    const told = itemsTold(commands).length;
    await post(`/api/show/shows/${id}/advance`, {});
    await pass(500);
    const moved = shows(studio.received).at(-1)!.state;
    assert.deepEqual([moved.segmentId, moved.itemId], ['posts', 'ferry'], 'the studio is told where the show is');
    assert.equal(itemsTold(commands).length, told);

    // What cannot be done is said plainly.
    const unknown = await post(`/api/show/shows/${id}/item`, { itemId: 'no-such-item' });
    assert.deepEqual([unknown.status, unknown.body.error], [404, 'There is no such item.']);
    const busy = await post(`/api/show/shows/${id}/abandon`, {});
    assert.deepEqual([busy.status, busy.body.error], [409, 'Close the session first.']);
  } finally {
    studio.close();
    await settle();
  }
  assert.equal(store.connections(id), 0);
  // The hits' session has closed and none has opened for the posts (the voice is down, and Joel carries on
  // by himself). The show tells the page its scene itself: there is nobody else to. The page is on the
  // posts' first item at once, then the item comes off, another goes on, and the page follows both.
  assert.deepEqual([program.snapshot().scene, program.snapshot().item?.title, program.snapshot().cohost], ['react', 'The ferry is full', null]);
  assert.equal((await post(`/api/show/shows/${id}/item`, { step: 1 })).body.said, 'That was the last item of this part.');
  assert.deepEqual([program.snapshot().scene, program.snapshot().item], ['chat', null]);
  assert.equal((await post(`/api/show/shows/${id}/item`, { itemId: 'ferry' })).body.said, 'On: The ferry is full.');
  assert.deepEqual([program.snapshot().scene, program.snapshot().item], ['react', { kind: 'headline', title: 'The ferry is full', source: 'BBC News' }]);
  assert.equal((await post(`/api/show/shows/${id}/abandon`, {})).body.said, 'The show is put away. It will not be played.');
});
