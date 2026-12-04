import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CONFIRM_STREAM, createObsControl, obsAuth, ObsError, type ObsControl, type ObsOptions } from '../src/show/obs.js';
import { ALL, FakeObs, PASSWORD, SCENES } from './fake-obs.js';

/**
 * OBS control against a stand-in for obs-websocket 5 on a free port: the real handshake (Hello, Identify
 * with the sha256 challenge, Identified), requests and their answers, and the events OBS sends
 * (fake-obs.ts). Nothing here reaches the real OBS. What is tried is what goes wrong on a show night:
 * the wrong password, OBS closed and opened again, a scene picked while OBS was away, someone changing
 * OBS by hand meanwhile.
 */

async function waitFor(check: () => boolean, what: string, ms = 3000) {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function setup(t: { after: (fn: () => Promise<void>) => void }, fake: FakeObs, options: Partial<ObsOptions> = {}) {
  await fake.listen();
  const lines: string[] = [];
  const obs = createObsControl({ url: fake.url, password: PASSWORD, reconnectMs: [15, 30], requestTimeoutMs: 1000, log: (line) => lines.push(line), ...options });
  t.after(async () => {
    await obs.close();
    await fake.close();
  });
  obs.start();
  return { obs, lines };
}

const everything = (obs: ObsControl, lines: string[]) => JSON.stringify([obs.state(), obs.health(), lines]);

test('connects with the challenge password, checks what this OBS can do, then reads its scene and outputs', async (t) => {
  const fake = new FakeObs();
  fake.scene = 'Yapped Conversation';
  fake.recording = true;
  const { obs, lines } = await setup(t, fake);
  const state = await obs.ready();
  assert.equal(state.status, 'ready');
  assert.deepEqual(state.version, { obs: '33.0.1', websocket: '5.7.6', rpc: 1 });
  assert.deepEqual(state.missing, []);
  assert.equal(state.scene, 'Yapped Conversation');
  assert.equal(state.recording, true);
  assert.equal(state.streaming, false);
  // Version first (the capability check), then the state, and nothing that changes OBS.
  assert.deepEqual(fake.typesOn(1), ['GetVersion', 'GetCurrentProgramScene', 'GetRecordStatus', 'GetStreamStatus']);
  assert.equal(fake.identifies[0].rpcVersion, 1);
  assert.notEqual(fake.identifies[0].authentication, PASSWORD, 'the password itself never goes over the socket');
  const [control, output] = obs.health();
  assert.equal(control.component, 'obs-control');
  assert.equal(control.state, 'ok');
  assert.equal(output.component, 'obs-output');
  assert.match(output.detail, /recording/);
  assert.ok(!everything(obs, lines).includes(PASSWORD), 'the password is never in the state, the health or the log');
});

test('the wrong password is refused once and not tried again in a loop; OBS is left alone', async (t) => {
  const fake = new FakeObs();
  const { obs, lines } = await setup(t, fake, { password: 'wrong-password' });
  await assert.rejects(obs.ready(), /refused the password/);
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(fake.connections, 1, 'a refused password is not retried every few milliseconds');
  assert.equal(obs.state().status, 'refused');
  assert.equal(obs.health()[0].state, 'down');
  await assert.rejects(obs.setScene('Yapped Break'), (err: unknown) => err instanceof ObsError && err.reason === 'not-connected');
  assert.equal(fake.received.length, 0);
  assert.ok(!everything(obs, lines).includes('wrong-password'));
});

test('OBS asking for a password when none is set says where to find it, and sends no guess', async (t) => {
  const fake = new FakeObs();
  const { obs } = await setup(t, fake, { password: '' });
  await assert.rejects(obs.ready(), /OBS_WEBSOCKET_PASSWORD is not set/);
  assert.equal(fake.identifies.length, 0);
});

test('an OBS without a request Yapped uses still connects; that one operation is refused without being sent', async (t) => {
  const fake = new FakeObs();
  fake.available = ALL.filter((name) => name !== 'StartRecord');
  const { obs } = await setup(t, fake);
  const state = await obs.ready();
  assert.deepEqual(state.missing, ['StartRecord']);
  assert.equal(obs.health()[0].state, 'degraded');
  await assert.rejects(obs.startRecord(), (err: unknown) => err instanceof ObsError && err.reason === 'unsupported');
  assert.ok(!fake.received.some((r) => r.type === 'StartRecord'));
  await obs.setScene('Yapped Chat');
  assert.equal(fake.scene, 'Yapped Chat');
});

test('explicit operations: asking for what is already so is not an error, and nothing toggles', async (t) => {
  const fake = new FakeObs();
  const { obs } = await setup(t, fake);
  await obs.ready();
  await obs.startRecord();
  await obs.startRecord();
  assert.equal(fake.recording, true, 'starting twice leaves it recording');
  const stopped = await obs.stopRecord();
  assert.equal(stopped.outputPath, 'E:/Yapped/2026-12-04 20-00-00.mp4');
  await obs.stopRecord();
  assert.equal(fake.recording, false, 'stopping twice leaves it stopped');
  await assert.rejects(obs.setScene('Just Chatting'), (err: unknown) => err instanceof ObsError && err.reason === 'refused-by-obs');
  assert.equal(fake.scene, 'Yapped Challenge');
  const stats = await obs.stats();
  assert.equal(stats.fps, 30);
  assert.equal(stats.outputSkipped, 1);
  assert.deepEqual(await obs.sceneNames(), SCENES);
  assert.equal((await obs.recordStatus()).active, false);
});

test('a scene changed in OBS by hand is followed from its event', async (t) => {
  const fake = new FakeObs();
  const { obs } = await setup(t, fake);
  await obs.ready();
  fake.setScene('Yapped Ending');
  await waitFor(() => obs.state().scene === 'Yapped Ending', 'the scene event');
  fake.setRecording(true);
  await waitFor(() => obs.state().recording === true, 'the record event');
});

test('after a drop it reconnects and reads the actual state before anything else; OBS kept recording meanwhile', async (t) => {
  const fake = new FakeObs();
  const { obs } = await setup(t, fake);
  await obs.ready();
  await obs.startRecord();
  fake.accepting = false;
  fake.drop();
  await waitFor(() => obs.state().status === 'down', 'the drop to be noticed');
  const [, output] = obs.health();
  assert.equal(output.state, 'stale', 'what OBS was doing is shown as old news, not as fine');
  assert.match(output.detail, /recording/);
  // While control is away, OBS carries on and its scene is changed by hand.
  fake.scene = 'Yapped Break';
  fake.accepting = true;
  await obs.ready();
  const second = fake.connections;
  assert.deepEqual(fake.typesOn(second), ['GetVersion', 'GetCurrentProgramScene', 'GetRecordStatus', 'GetStreamStatus']);
  assert.equal(obs.state().scene, 'Yapped Break');
  assert.equal(obs.state().recording, true);
  assert.equal(fake.recording, true, 'the recording was never touched by the reconnect');
  assert.equal(obs.health()[1].state, 'ok');
});

test('a scene picked while OBS was away is set once it is back, after the state is read; only the latest one', async (t) => {
  const fake = new FakeObs();
  const { obs } = await setup(t, fake);
  await obs.ready();
  fake.accepting = false;
  fake.drop();
  await waitFor(() => obs.state().status === 'down', 'the drop');
  for (const name of ['Yapped Conversation', 'Yapped Chat', 'Yapped Ending']) {
    await assert.rejects(obs.setScene(name), (err: unknown) => err instanceof ObsError && err.reason === 'not-connected');
  }
  assert.deepEqual(obs.state().pending, { scene: 'Yapped Ending' });
  fake.accepting = true;
  await obs.ready();
  const types = fake.typesOn(fake.connections);
  assert.deepEqual(types, ['GetVersion', 'GetCurrentProgramScene', 'GetRecordStatus', 'GetStreamStatus', 'SetCurrentProgramScene']);
  const sets = fake.received.filter((r) => r.type === 'SetCurrentProgramScene');
  assert.deepEqual(sets.map((r) => r.data?.sceneName), ['Yapped Ending'], 'the earlier picks are not replayed');
  assert.equal(fake.scene, 'Yapped Ending');
  assert.deepEqual(obs.state().pending, {});
});

test('a change made in OBS by hand while control was away wins over the wish made meanwhile', async (t) => {
  const fake = new FakeObs();
  const { obs, lines } = await setup(t, fake);
  await obs.ready();
  fake.accepting = false;
  fake.drop();
  await waitFor(() => obs.state().status === 'down', 'the drop');
  await assert.rejects(obs.setScene('Yapped Chat'));
  fake.scene = 'Yapped Break';
  fake.accepting = true;
  await obs.ready();
  assert.equal(fake.scene, 'Yapped Break');
  assert.ok(!fake.received.some((r) => r.type === 'SetCurrentProgramScene'));
  assert.ok(lines.some((line) => /changed to "Yapped Break" in the meantime/.test(line)));
});

test('a wish too old to still be wanted is dropped, not carried out late', async (t) => {
  const fake = new FakeObs();
  let clock = Date.parse('2026-12-04T20:00:00Z');
  const { obs } = await setup(t, fake, { now: () => clock, intentTtlMs: 15_000 });
  await obs.ready();
  fake.accepting = false;
  fake.drop();
  await waitFor(() => obs.state().status === 'down', 'the drop');
  await assert.rejects(obs.setScene('Yapped Chat'));
  await assert.rejects(obs.startRecord());
  clock += 60_000;
  fake.accepting = true;
  await obs.ready();
  assert.ok(!fake.received.some((r) => r.type === 'SetCurrentProgramScene' || r.type === 'StartRecord'));
  assert.equal(fake.scene, 'Yapped Challenge');
  assert.equal(fake.recording, false);
});

test('an answer lost with the connection: once back, OBS is read and the change is not sent again if it happened', async (t) => {
  const fake = new FakeObs();
  const { obs } = await setup(t, fake);
  await obs.ready();
  fake.swallow = 'StartRecord';
  const asked = obs.startRecord();
  await waitFor(() => fake.recording, 'OBS to start recording');
  fake.swallow = null;
  fake.drop();
  await assert.rejects(asked, (err: unknown) => err instanceof ObsError && err.reason === 'unknown');
  assert.deepEqual(obs.state().pending, { recording: true });
  await waitFor(() => obs.state().status === 'ready' && fake.connections === 2, 'the reconnect');
  assert.deepEqual(fake.typesOn(2), ['GetVersion', 'GetCurrentProgramScene', 'GetRecordStatus', 'GetStreamStatus']);
  assert.equal(fake.received.filter((r) => r.type === 'StartRecord').length, 1);
  assert.equal(obs.state().recording, true);
});

test('a stream is never started without the explicit confirmation, and never again on its own after a reconnect', async (t) => {
  const fake = new FakeObs();
  const { obs } = await setup(t, fake);
  await obs.ready();
  await assert.rejects(obs.startStream('yes' as typeof CONFIRM_STREAM), (err: unknown) => err instanceof ObsError && err.reason === 'not-confirmed');
  fake.accepting = false;
  fake.drop();
  await waitFor(() => obs.state().status === 'down', 'the drop');
  await assert.rejects(obs.startStream(CONFIRM_STREAM), (err: unknown) => err instanceof ObsError && err.reason === 'not-connected');
  fake.accepting = true;
  await obs.ready();
  assert.ok(!fake.received.some((r) => r.type === 'StartStream'), 'no StartStream reached OBS');
  assert.equal(fake.streaming, false);
});

test('OBS not open yet: it keeps trying, and connects when OBS appears', async (t) => {
  const fake = new FakeObs();
  fake.accepting = false;
  const { obs } = await setup(t, fake);
  await waitFor(() => fake.connections === 0 && obs.state().status === 'down', 'the first failed attempt');
  assert.equal(obs.health()[1].state, 'unknown', 'never read is unknown, not fine');
  fake.accepting = true;
  await obs.ready();
  assert.equal(obs.state().status, 'ready');
});

test('it only ever connects to this computer', () => {
  assert.throws(() => createObsControl({ url: 'ws://192.168.1.20:4455', password: PASSWORD }), /this computer/);
  assert.throws(() => createObsControl({ url: 'wss://example.com', password: PASSWORD }), /this computer/);
});

test('the challenge answer matches the obs-websocket 5 recipe', () => {
  // From the obs-websocket protocol document: password "supersecretpassword", salt and challenge as given.
  assert.equal(obsAuth('supersecretpassword', 'lM1GncleQOaCu9lT1yeUZhFYnqhsLLP1G5lAGo3ixaI=', '+IxH4CnCiqpX1rM9scsNynZzbOe4KhDeYcTNS3PDaeY='), '1Ct943GAT+6YQUUX47Ia/ncufilbe6+oD6lY+5kaCu4=');
});
