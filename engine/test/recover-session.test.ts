import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { eventsFromLiveLog, findLiveLogs, headerRate, micRate, stillRecording } from '../src/live/recover.js';

/**
 * Recovering a session whose engine died before it saved, as the bunker game of 2026-11-25 did: its mic
 * file's header was never written, it has no sidecar, and the cohost's voice and the events existed only
 * in memory. Its live log (copied as a fixture, read-only) is the record of what happened.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const LOG_NAME = '2026-11-25T03-00-54-805Z.jsonl';
const SESSION = '2026-11-25-03-00-54-02fc58';
const realLog = fs.readFileSync(path.join(here, 'fixtures', 'live-log-bunker-crash.jsonl'), 'utf8');
/** The real session's mic file: 12,940,844 bytes, a 44-byte header of zeroes. */
const REAL_MIC_DATA = 12_940_844 - 44;

test('the rate of a mic file whose header was never written is the one that makes it as long as the session ran', () => {
  assert.equal(headerRate(Buffer.alloc(44)), 0);
  const events = eventsFromLiveLog(realLog, LOG_NAME, SESSION);
  const rate = micRate({ dataBytes: REAL_MIC_DATA, headerRate: 0, evidence: [{ seconds: events.lastSec, from: 'the live log' }] });
  assert.equal(rate.rate, 48000);
  assert.equal(rate.from, 'evidence');
  // The same file at 24 kHz would have run twice as long: the same evidence must not be read as that.
  assert.equal(micRate({ dataBytes: REAL_MIC_DATA / 2, headerRate: 0, evidence: [{ seconds: 134.8, from: 'log' }] }).rate, 24000);
  // A sidecar or a header that says a rate wins over any inference.
  assert.equal(micRate({ dataBytes: REAL_MIC_DATA, sidecarRate: 44100, headerRate: 48000, evidence: [] }).rate, 44100);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.write('WAVE', 8);
  header.writeUInt32LE(32000, 24);
  assert.equal(micRate({ dataBytes: REAL_MIC_DATA, headerRate: headerRate(header), evidence: [] }).rate, 32000);
});

test('a rate is never guessed: with no evidence, or none that fits, recovery stops and says why', () => {
  assert.throws(() => micRate({ dataBytes: REAL_MIC_DATA, headerRate: 0, evidence: [] }), /Give the rate with --rate/);
  // Nothing usual makes 12.9 MB last 60 seconds.
  assert.throws(() => micRate({ dataBytes: REAL_MIC_DATA, headerRate: 0, evidence: [{ seconds: 60, from: 'the live log' }] }), /no usual rate makes it as long as the session ran \(60\.0 s/);
  assert.equal(micRate({ dataBytes: REAL_MIC_DATA, headerRate: 0, given: 48000, evidence: [] }).from, 'given');
});

test('the events come back from the live log on the session clock, as the recording would have kept them', () => {
  const events = eventsFromLiveLog(realLog, LOG_NAME, SESSION);
  assert.equal(events.startEpochMs, 1_795_575_654_767);
  // The connection opened 38 ms after the camera started.
  assert.equal(events.connectionStartMs - events.startEpochMs, 38);
  assert.equal(events.lastSec, 134.838);
  const types = new Map<string, number>();
  for (const line of events.lines) types.set(String(line.type), (types.get(String(line.type)) ?? 0) + 1);
  // What the session kept: the game's boards, the creator's turns and words, the cohost's words.
  assert.equal(types.get('game'), 14);
  assert.equal(types.get('you-text'), 15);
  assert.equal(types.get('you-start'), 19);
  assert.equal(types.get('cohost-said'), 17);
  // What it never kept: the producer's traces and prompts, the voice service's usage.
  for (const never of ['trace', 'sent', 'usage-report', 'ears-hearing', 'played', 'interrupted']) assert.ok(!types.has(never), `${never} was kept`);
  // In order, never before the camera began, and every line timed.
  const times = events.lines.map((line) => line.t as number);
  assert.deepEqual(times, [...times].sort((a, b) => a - b));
  assert.ok(times[0]! >= 0);
  const first = events.lines.find((line) => line.type === 'you-text')!;
  assert.deepEqual(first, { t: 11.038, type: 'you-text', text: "Well, you have $20 too, so I guess it's both of ours." });
  // What was played and is gone with the engine's memory.
  assert.equal(events.played, 17);
  assert.equal(events.interrupted, 6);
  assert.equal(events.playedFromSec, 1.446);
  assert.equal(events.tornBytes, 0);
});

test('a half-written last line in the log is left out and counted, and the rest still comes back', () => {
  const whole = eventsFromLiveLog(realLog, LOG_NAME, SESSION);
  const torn = eventsFromLiveLog(realLog + '{"t":135.1,"type":"you-text","text":"and then I', LOG_NAME, SESSION);
  assert.deepEqual(torn.lines, whole.lines);
  assert.equal(torn.tornBytes, Buffer.byteLength('{"t":135.1,"type":"you-text","text":"and then I'));
  assert.throws(() => eventsFromLiveLog(realLog, LOG_NAME, 'some-other-session'), /never says it was recording into some-other-session/);
});

test('the live logs that recorded into a session are found by the session id they name', async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'yapped-recover-'));
  await fsp.mkdir(path.join(root, '_live-logs'));
  await fsp.writeFile(path.join(root, '_live-logs', LOG_NAME), realLog);
  await fsp.writeFile(path.join(root, '_live-logs', '2026-11-25T03-13-11-000Z.jsonl'), '{"t":0,"type":"ready"}\n');
  assert.deepEqual(
    (await findLiveLogs(root, SESSION)).map((file) => path.basename(file)),
    [LOG_NAME],
  );
  assert.deepEqual(await findLiveLogs(root, '2026-11-25-03-13-11-41a022'), []);
});

const script = path.join(here, '..', 'scripts', 'recover-session.ts');
/** Run the recovery script against a temporary projects folder; resolves with its output, rejects if it fails. */
function recoverSession(root: string, args: string[]): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', script, ...args], { cwd: path.join(here, '..'), env: { ...process.env, YAPPED_PROJECTS: root } });
    let text = '';
    child.stdout.on('data', (data) => (text += data));
    child.stderr.on('data', (data) => (text += data));
    child.on('exit', (code) => (code === 0 ? resolve(text) : reject(new Error(`recover-session exited ${code}:\n${text}`))));
  });
}

/** Set every file of a session's tracks and lanes as last written at `at`. */
async function stopWriting(dir: string, at: number) {
  for (const sub of ['tracks', 'lanes']) {
    const top = path.join(dir, sub);
    for (const entry of await fsp.readdir(top, { withFileTypes: true }).catch(() => [])) {
      const files = entry.isDirectory() ? (await fsp.readdir(path.join(top, entry.name))).map((name) => path.join(top, entry.name, name)) : [path.join(top, entry.name)];
      for (const file of files) await fsp.utimes(file, new Date(at), new Date(at));
    }
  }
}

test('a session the engine is still recording or finishing is not recovered under it', async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'yapped-recover-busy-'));
  const dir = path.join(root, SESSION);
  const connection = '2026-11-25T03-00-54-805Z';
  await fsp.mkdir(path.join(dir, 'tracks'), { recursive: true });
  await fsp.mkdir(path.join(dir, 'lanes', connection), { recursive: true });
  await fsp.writeFile(path.join(dir, 'tracks', 'creator-cam.raw.mp4'), 'camera still streaming');
  await fsp.writeFile(path.join(dir, 'tracks', 'creator-mic.wav'), Buffer.alloc(44 + 9600));
  await fsp.writeFile(path.join(dir, 'lanes', connection, 'events.jsonl'), '{"t":0,"type":"ready"}\n');
  const now = Date.now();

  // Its camera is still being streamed in: the script refuses, and every file is as it was.
  assert.match((await stillRecording(root, SESSION, now)) ?? '', /tracks\/creator-cam\.raw\.mp4 changed 0 s ago/);
  await assert.rejects(recoverSession(root, [SESSION]), /Not recovering .*still being written.*--force/s);
  assert.equal(fs.readFileSync(path.join(dir, 'tracks', 'creator-cam.raw.mp4'), 'utf8'), 'camera still streaming');

  // Nothing written for two minutes, but the engine's lease still names its live connection: still refused.
  await stopWriting(dir, now - 120_000);
  await fsp.mkdir(path.join(root, '_leases'));
  const lease = { v: 1, owner: { pid: 4242, sessionId: connection, kind: 'live' }, holders: [{ sessionId: connection, kind: 'live', since: new Date(now - 600_000).toISOString() }], startedAt: new Date(now - 600_000).toISOString(), renewedAt: new Date(now - 10_000).toISOString(), ttlMs: 30_000, releasedAt: null };
  await fsp.writeFile(path.join(root, '_leases', 'studio.json'), JSON.stringify(lease));
  assert.match((await stillRecording(root, SESSION, now)) ?? '', /holds the studio for its connection 2026-11-25T03-00-54-805Z/);
  // Another session's lease does not stop it, and neither does one released or long stale.
  await fsp.writeFile(path.join(root, '_leases', 'studio.json'), JSON.stringify({ ...lease, owner: { ...lease.owner, sessionId: 'other' }, holders: [{ ...lease.holders[0], sessionId: 'other' }] }));
  assert.equal(await stillRecording(root, SESSION, now), null);
  await fsp.writeFile(path.join(root, '_leases', 'studio.json'), JSON.stringify({ ...lease, releasedAt: new Date(now - 5000).toISOString() }));
  assert.equal(await stillRecording(root, SESSION, now), null);
  await fsp.writeFile(path.join(root, '_leases', 'studio.json'), JSON.stringify({ ...lease, renewedAt: new Date(now - 10 * 60_000).toISOString() }));
  assert.equal(await stillRecording(root, SESSION, now), null);
});

test('the recovery script finishes a crashed session with a zeroed mic header and rebuilds its events from the log', async (t) => {
  const tools = await import('../src/ffmpeg.js').then((ffmpeg) => ffmpeg.run('ffmpeg', ['-version']).then(() => ffmpeg, () => null));
  if (!tools) return t.skip('ffmpeg is not installed');
  // The real session's shape, three seconds long: a raw camera file, a mic with a header of zeroes and
  // no sidecar, no timeline, and the first three seconds of its live log.
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'yapped-recover-'));
  const dir = path.join(root, SESSION);
  await fsp.mkdir(path.join(dir, 'tracks'), { recursive: true });
  await fsp.mkdir(path.join(dir, 'events'), { recursive: true });
  await tools.ffmpeg(['-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=15', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', 'frag_keyframe+empty_moov', path.join(dir, 'tracks', 'creator-cam.raw.mp4')]);
  const firstSeconds = realLog
    .split('\n')
    .filter((line) => line && (JSON.parse(line) as { t: number }).t <= 2.9)
    .join('\n');
  // The mic ran as long as the log did (the crash stopped both), at 48 kHz.
  const micSamples = Math.round(eventsFromLiveLog(firstSeconds, LOG_NAME, SESSION).lastSec * 48000);
  await fsp.writeFile(path.join(dir, 'tracks', 'creator-mic.wav'), Buffer.alloc(44 + micSamples * 2));
  await fsp.mkdir(path.join(root, '_live-logs'));
  await fsp.writeFile(path.join(root, '_live-logs', LOG_NAME), firstSeconds + '\n');
  // The engine died a couple of minutes ago: nothing has written to the session since.
  await stopWriting(dir, Date.now() - 120_000);

  const out = await recoverSession(root, [SESSION]);
  assert.match(out, /mic rate: 48000 Hz: the mic file's header was never written and it has no sidecar/);
  const timeline = JSON.parse(await fsp.readFile(path.join(dir, 'timeline.json'), 'utf8')) as { tracks: { id: string; sampleRate?: number; durationSec: number }[]; events?: string };
  assert.equal(timeline.tracks.find((track) => track.id === 'creator-mic')!.sampleRate, 48000);
  assert.ok(Math.abs(timeline.tracks.find((track) => track.id === 'creator-mic')!.durationSec - micSamples / 48000) < 0.01);
  assert.equal(timeline.events, 'events/session.jsonl');
  const lines = (await fsp.readFile(path.join(dir, 'events', 'session.jsonl'), 'utf8')).trim().split('\n');
  assert.ok(lines.length > 3);
  assert.ok(lines.some((line) => line.includes('"type":"game"')));
  const report = JSON.parse(await fsp.readFile(path.join(dir, 'events', 'recovered.json'), 'utf8')) as { mic: { rate: number; from: string }; lost: string[] };
  assert.deepEqual([report.mic.rate, report.mic.from], [48000, 'evidence']);
  assert.ok(report.lost.some((line) => /cohost's voice: 1 replies were played .* cannot be recovered/.test(line)), report.lost.join('\n'));
  // The original camera file was turned into the finished one; the mic is the same file it was.
  assert.ok(fs.existsSync(path.join(dir, 'tracks', 'creator-cam.mp4')));
  assert.equal(fs.statSync(path.join(dir, 'tracks', 'creator-mic.wav')).size, 44 + micSamples * 2);
});
