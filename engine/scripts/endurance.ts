/**
 * Endurance run of the recording path: a show of N minutes recorded in this process, through the same
 * code a real one goes through, with every outside service replaced by a stand-in.
 *
 *   npx tsx --expose-gc scripts/endurance.ts --minutes 10
 *   npx tsx --expose-gc scripts/endurance.ts --minutes 300 --fast 20     (five hours in fifteen minutes)
 *   options: --segment-minutes 20  --out <folder for the report>
 *
 * The projects folder it records into is a new temporary one, left in place for a look afterwards (its
 * path is in the report); the report and the exported samples go to --out.
 *
 * What is real: a capture session (project.ts) fed over WebSocket track sockets, exactly as the studio
 * feeds it: a voiced microphone signal made here (48 kHz PCM), and a small camera stream (VP8 and Opus
 * in WebM, made by the local ffmpeg from the same voice, 45 ms behind the mic as a phone's camera is),
 * finished with finishSession (the remux, the sync check, the timeline). The live side is the real live
 * socket (socket.ts, over a WebSocket) with its real recording lanes, a new connection for each segment
 * under one show id, one connection dropped without warning and opened again, and compose at the end.
 * The studio lease is the real one, and a render is queued on it (studioFree, as produce.ts waits)
 * while the show is recording.
 *
 * What is a stand-in: the cohost. The engine has no fake voice route of its own (replay-test and
 * live-test drive a running engine with real, billed providers), so the live socket is given a scripted
 * cohost (SessionParts.openCohost) that speaks real lines from the bunker draft of 25 November the way
 * the chain voice hands them over (each sentence's words, then its sound, faster than it plays), and the
 * studio's side of each live connection is played here: it says when each reply began to play, and talks
 * over every fifth one part way through. No mic audio goes to the cohost, no reader, no game, no memory.
 * The routing of /ws/track and /ws/live is a copy of server.ts's (startEngine would open the real
 * providers and the production queue).
 *
 * --fast N runs the clock N times faster: Date.now and performance.now are sped up for the whole process,
 * and the media is made N times faster than real time. The lanes' write timers, the lease's renewal and
 * the sockets still run on real time, so fast mode writes to disk N times less often per minute of show
 * than a real one: it is for finding what grows and what breaks with the length of a show, not for
 * timing. Nothing leaves the machine. The projects folder is a temporary one.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket, { WebSocketServer, type RawData } from 'ws';
import { LIVE_SAMPLE_RATE, type LiveEvent } from '@yapped/shared';

const arg = (name: string, fallback: string) => {
  const at = process.argv.indexOf(`--${name}`);
  return at > -1 ? (process.argv[at + 1] ?? fallback) : fallback;
};
const minutes = Number(arg('minutes', '10'));
const speed = Number(arg('fast', '1'));
if (!(minutes > 0) || !(speed >= 1)) throw new Error('--minutes must be above 0 and --fast at least 1');
const segmentMinutes = Number(arg('segment-minutes', String(minutes <= 20 ? minutes / 4 : 20)));
const here = path.dirname(fileURLToPath(import.meta.url));
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outDir = path.resolve(arg('out', path.join(os.tmpdir(), `yapped-endurance-${stamp}`)));

// Everything is written to a projects folder of its own, never Joel's.
const projects = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-endurance-projects-'));
process.env.YAPPED_PROJECTS = projects;
delete process.env.YAPPED_INITIATIVE;
delete process.env.YAPPED_PRODUCE_TESTS;

// The fast clock, before anything reads the time.
const realNow = Date.now.bind(Date);
const realPerf = performance.now.bind(performance);
const t0 = realNow();
const p0 = realPerf();
if (speed > 1) {
  Date.now = () => Math.round(t0 + (realNow() - t0) * speed);
  performance.now = () => p0 + (realPerf() - p0) * speed;
}
const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** Wait this much show time. */
const showSleep = (ms: number) => realSleep(ms / speed);

const { handleLiveSocket } = await import('../src/live/socket.js');
const { createSession, openTrack, finishSession } = await import('../src/project.js');
const { compose } = await import('../src/live/compose.js');
const { openLaneStats } = await import('../src/live/lane.js');
const { readStudioLease, studioFree, studioHolders } = await import('../src/live/open.js');
type LiveCohost = import('../src/live/grok-voice.js').LiveCohost;
type LiveCohostHandlers = import('../src/live/grok-voice.js').LiveCohostHandlers;
type SessionParts = import('../src/live/socket.js').SessionParts;

const MIC_RATE = 48_000;
const CAM_LAG_MS = 45;
const SHOW_ID = 'endurance';

/** A small deterministic random source, so two runs make the same show. */
function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The creator's voice: talk spurts of one and a half to four seconds, syllables about four a second on a
 * gliding pitch with a few harmonics, and pauses of half a second to two and a half, over a faint room.
 * Made 100 ms at a time, the same every run.
 */
function voiceMaker(rate: number) {
  const rand = prng(7);
  let talking = false;
  let left = 0; // samples left in this spurt or pause
  let phase = 0;
  let n = 0;
  return (samples: number) => {
    const out = Buffer.alloc(samples * 2);
    for (let i = 0; i < samples; i++, n++) {
      if (left <= 0) {
        talking = !talking;
        left = Math.round((talking ? 1.5 + rand() * 2.5 : 0.5 + rand() * 2) * rate);
      }
      left -= 1;
      const t = n / rate;
      let v = (rand() - 0.5) * 60; // the room
      if (talking) {
        const pitch = 120 + 25 * Math.sin(t * 1.3) + 10 * Math.sin(t * 5.1);
        phase += (2 * Math.PI * pitch) / rate;
        const syllable = Math.max(0, Math.sin(Math.PI * 4.2 * t)) ** 1.5;
        v += syllable * (6000 * Math.sin(phase) + 2500 * Math.sin(2 * phase) + 1400 * Math.sin(3 * phase + 0.4) + 700 * Math.sin(5 * phase));
      }
      out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v))), i * 2);
    }
    return out;
  };
}

/** A cohost sentence's sound: a tone with a voice's envelope, 65 ms a character (as the silent chain voice), the same for the same (connection, reply, sentence). */
function sentenceSound(connection: number, reply: number, sentence: number, text: string): Buffer {
  const samples = Math.max(1, Math.round(text.length * 0.065 * LIVE_SAMPLE_RATE));
  const out = Buffer.alloc(samples * 2);
  const pitch = 170 + ((connection * 37 + reply * 11 + sentence * 5) % 60);
  for (let i = 0; i < samples; i++) {
    const t = i / LIVE_SAMPLE_RATE;
    const envelope = Math.min(1, t / 0.02, (samples - i) / (0.02 * LIVE_SAMPLE_RATE)) * (0.55 + 0.45 * Math.abs(Math.sin(Math.PI * 3.7 * t)));
    out.writeInt16LE(Math.round(envelope * (7000 * Math.sin(2 * Math.PI * pitch * t) + 2000 * Math.sin(4 * Math.PI * pitch * t))), i * 2);
  }
  return out;
}

// The cohost's lines: real ones, from the bunker draft (copied into the tests' fixtures, read only).
const bunker = JSON.parse(fs.readFileSync(path.join(here, '..', 'test', 'fixtures', 'lane-replay-bunker.json'), 'utf8')) as { replies: { reply: number; text: string[] }[] };
const LINES = bunker.replies.filter((r) => r.reply > 0 && r.text.join('').length <= 90).map((r) => r.text.map((text) => text.trim()).filter(Boolean));

// ---- What is measured ----
interface Sample {
  showSec: number;
  rssMB: number;
  heapMB: number;
  arrayBuffersMB: number;
  lanes: number;
  lanePendingBytes: number;
  lanePendingLines: number;
  trackBufferedBytes: number;
  liveBufferedBytes: number;
  projectMB: number;
  freeDiskGB: number | null;
  holders: number;
}
const samples: Sample[] = [];
const notes: string[] = [];
let projectBytes = 0;
const laneHighWater = { bytes: 0, lines: 0 };
const reconnects: { atShowSec: number; dropped: string; opened: string }[] = [];
const segmentsOpened: { index: number; atShowSec: number; connection: string; refusedRecording?: boolean }[] = [];
const interrupts: { connection: number; reply: number; playedMs: number }[] = [];
let render: { queuedAtShowSec: number; ranAtShowSec: number | null; holdersWhenRan: number | null; leaseReleasedAtShowSec: number | null } = { queuedAtShowSec: 0, ranAtShowSec: null, holdersWhenRan: null, leaseReleasedAtShowSec: null };

const showStart = Date.now();
const showSec = () => (Date.now() - showStart) / 1000;
const mb = (bytes: number) => Math.round((bytes / 1e6) * 10) / 10;

async function folderBytes(dir: string): Promise<number> {
  let total = 0;
  for (const entry of await fsp.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += await folderBytes(full);
    else total += (await fsp.stat(full).catch(() => null))?.size ?? 0;
  }
  return total;
}

// ---- The engine's two sockets, routed as server.ts routes them ----
let connectionCount = 0;
const cohostLines = new Map<number, { connection: string | null; replies: Map<number, { sentences: string[]; sound: Buffer[] }> }>();

/** The scripted cohost for one live connection: a reply every seven seconds of show, spoken as the chain does. */
function scriptedCohost(index: number): SessionParts['openCohost'] {
  return (_model, _persona, _given, handlers: LiveCohostHandlers) => {
    const rand = prng(1000 + index);
    let reply = 0;
    let closed = false;
    const mine = { connection: null as string | null, replies: new Map<number, { sentences: string[]; sound: Buffer[] }>() };
    cohostLines.set(index, mine);
    void (async () => {
      await showSleep(2500);
      while (!closed) {
        reply += 1;
        const sentences = LINES[Math.floor(rand() * LINES.length)]!;
        const sound = sentences.map((text, i) => sentenceSound(index, reply, i, text));
        mine.replies.set(reply, { sentences, sound });
        handlers.onEvent({ type: 'cohost-start', reply, latencyMs: 600 });
        for (const [i, text] of sentences.entries()) {
          if (closed) break;
          handlers.onEvent({ type: 'cohost-text', delta: i === 0 ? text : ` ${text}` });
          // Sound arrives in 100 ms pieces, about four times faster than it plays.
          const pcm = sound[i]!;
          for (let at = 0; at < pcm.length && !closed; at += 4800) {
            handlers.onAudio(pcm.subarray(at, Math.min(pcm.length, at + 4800)));
            await showSleep(25);
          }
        }
        if (!closed) handlers.onEvent({ type: 'cohost-done' });
        await showSleep(7000);
      }
    })();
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
      close: () => void (closed = true),
    };
    return cohost;
  };
}

const parts = (index: number): Partial<SessionParts> => ({
  openCohost: scriptedCohost(index),
  createReader: () => ({ voice: 'endurance', prepare: async (lines: string[]) => ({ ready: lines.length, of: lines.length, failed: null }), get: () => null }),
  openEars: async () => null,
  think: async () => null,
  thinkWell: async () => null,
  judgeBid: async () => null,
});

const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 * 1024 });
const server = http.createServer((_req, res) => void res.writeHead(404).end());
server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (url.pathname === '/ws/live') {
    const index = Number(url.searchParams.get('n'));
    wss.handleUpgrade(req, socket, head, (ws) => void handleLiveSocket(ws, url, parts(index)));
    return;
  }
  const session = sessionsById.get(url.searchParams.get('session') ?? '');
  if (url.pathname !== '/ws/track' || !session) return void socket.destroy();
  let track: ReturnType<typeof openTrack>;
  try {
    const format = url.searchParams.get('format') === 'pcm' ? 'pcm' : 'media';
    track = openTrack(session, { trackId: url.searchParams.get('track') ?? '', format, ext: url.searchParams.get('ext') ?? undefined, sampleRate: Number(url.searchParams.get('rate')) || undefined });
  } catch (err) {
    notes.push(`track rejected: ${err instanceof Error ? err.message : err}`);
    return void socket.destroy();
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    ws.on('message', (data: RawData, isBinary: boolean) => {
      if (!isBinary) return;
      track.append(Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer));
    });
    ws.on('close', () => track.close());
    ws.on('error', () => track.close());
  });
});
const sessionsById = new Map<string, Awaited<ReturnType<typeof createSession>>>();
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = (server.address() as { port: number }).port;
const open = (pathname: string) =>
  new Promise<WebSocket>((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${pathname}`);
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });

// ---- The capture: microphone and camera over their track sockets ----
const capture = await createSession();
sessionsById.set(capture.id, capture);
const mic = await open(`/ws/track?session=${capture.id}&track=creator-mic&format=pcm&rate=${MIC_RATE}`);
const cam = await open(`/ws/track?session=${capture.id}&track=creator-cam&ext=webm`);
const startedAtEpochMs = Date.now();
const ffmpeg = spawn(
  'ffmpeg',
  ['-hide_banner', '-loglevel', 'error', '-f', 's16le', '-ar', String(MIC_RATE), '-ac', '1', '-i', 'pipe:0', '-f', 'lavfi', '-i', 'testsrc2=size=160x120:rate=10', '-map', '1:v', '-map', '0:a', '-shortest', '-c:v', 'libvpx', '-deadline', 'realtime', '-cpu-used', '8', '-b:v', '60k', '-g', '20', '-c:a', 'libopus', '-b:a', '24k', '-f', 'webm', '-cluster_time_limit', '1000', 'pipe:1'],
  { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
);
let ffmpegErrors = '';
ffmpeg.stderr.on('data', (data) => (ffmpegErrors = (ffmpegErrors + data).slice(-2000)));
let camBytes = 0;
ffmpeg.stdout.on('data', (data: Buffer) => {
  camBytes += data.length;
  if (cam.readyState === WebSocket.OPEN) cam.send(data);
});
const camDone = new Promise<void>((resolve) => ffmpeg.stdout.on('end', () => resolve()));
// The camera hears the same voice 45 ms after the mic does.
ffmpeg.stdin.write(Buffer.alloc(Math.round((CAM_LAG_MS / 1000) * MIC_RATE) * 2));
const speak = voiceMaker(MIC_RATE);
let micSamples = 0;
let mediaStopped = false;
const mediaPump = (async () => {
  while (!mediaStopped) {
    const due = Math.floor(((Date.now() - startedAtEpochMs) / 1000) * MIC_RATE);
    while (micSamples + 4800 <= due) {
      const block = speak(4800);
      micSamples += 4800;
      mic.send(block);
      if (!ffmpeg.stdin.write(block)) await new Promise<void>((resolve) => ffmpeg.stdin.once('drain', () => resolve()));
    }
    await realSleep(50);
  }
})();

// ---- The live side: segments under one show, one dropped and opened again ----
interface Live {
  ws: WebSocket;
  index: number;
  saved: Promise<LiveEvent | null>;
}
function openLive(index: number): Promise<Live> {
  return open(`/ws/live?${new URLSearchParams({ persona: 'gremlin', memory: 'off', name: 'Joel', model: 'chain-haiku', show: SHOW_ID, n: String(index) })}`).then((ws) => {
    connectionCount += 1;
    let current = 0;
    let started = false;
    let replyMs = 0;
    let resolveSaved!: (event: LiveEvent | null) => void;
    const saved = new Promise<LiveEvent | null>((resolve) => (resolveSaved = resolve));
    ws.on('close', () => resolveSaved(null));
    ws.on('message', (data: RawData, isBinary: boolean) => {
      if (isBinary) {
        // The studio plays it: the first piece of a reply is heard a tenth of a second on.
        if (!started && current) {
          started = true;
          ws.send(JSON.stringify({ type: 'played', reply: current, atEpochMs: Date.now() + 100 }));
        }
        replyMs += ((data as Buffer).length / 2 / LIVE_SAMPLE_RATE) * 1000;
        return;
      }
      const event = JSON.parse(String(data)) as LiveEvent;
      if (event.type === 'cohost-start') {
        current = event.reply;
        started = false;
        replyMs = 0;
      } else if (event.type === 'cohost-done' && current % 5 === 0) {
        // Every fifth reply is talked over part way through.
        const reply = current;
        const playedMs = Math.round(replyMs * 0.45);
        void showSleep(100 + playedMs).then(() => {
          if (ws.readyState !== WebSocket.OPEN) return;
          ws.send(JSON.stringify({ type: 'interrupted', reply, playedMs }));
          interrupts.push({ connection: index, reply, playedMs });
        });
      } else if (event.type === 'saved') resolveSaved(event);
    });
    ws.send(JSON.stringify({ type: 'recording', sessionId: capture.id, startedAtEpochMs }));
    return { ws, index, saved };
  });
}

async function liveConnectionName(index: number): Promise<string | null> {
  // The connection's lane is named after its live log; the newest lane folder that appeared is its.
  const lanesDir = path.join(capture.dir, 'lanes');
  for (let tries = 0; tries < 100; tries++) {
    const names = (await fsp.readdir(lanesDir).catch(() => [] as string[])).filter((name) => !name.includes('.'));
    const known = new Set(segmentsOpened.map((s) => s.connection));
    const fresh = names.filter((name) => !known.has(name));
    if (fresh.length) return fresh.sort().at(-1)!;
    await realSleep(50);
  }
  notes.push(`live connection ${index} never opened a lane: its recording was refused or never attached`);
  return null;
}

let live = null as Live | null; // (typed this way so the watcher below does not take it for always null)

// ---- Watching ----
let sampling = true;
const watcher = (async () => {
  let lastWalk = 0;
  while (sampling) {
    if (realNow() - lastWalk > 10_000) {
      lastWalk = realNow();
      projectBytes = await folderBytes(capture.dir);
    }
    const memory = process.memoryUsage();
    const lanes = openLaneStats();
    for (const lane of lanes) {
      laneHighWater.bytes = Math.max(laneHighWater.bytes, lane.highWaterBytes);
      laneHighWater.lines = Math.max(laneHighWater.lines, lane.highWaterLines);
    }
    const free = await fsp.statfs(projects).then((s) => (s.bavail * s.bsize) / 1e9, () => null);
    samples.push({
      showSec: Math.round(showSec()),
      rssMB: mb(memory.rss),
      heapMB: mb(memory.heapUsed),
      arrayBuffersMB: mb(memory.arrayBuffers),
      lanes: lanes.length,
      lanePendingBytes: lanes.reduce((sum, lane) => sum + lane.pendingBytes, 0),
      lanePendingLines: lanes.reduce((sum, lane) => sum + lane.pendingLines, 0),
      trackBufferedBytes: mic.bufferedAmount + cam.bufferedAmount,
      liveBufferedBytes: live?.ws.bufferedAmount ?? 0,
      projectMB: mb(projectBytes),
      freeDiskGB: free === null ? null : Math.round(free * 10) / 10,
      holders: studioHolders().length,
    });
    await realSleep(1000);
  }
})();
const gc = (globalThis as { gc?: () => void }).gc;

// ---- The show ----
const totalMs = minutes * 60_000;
const segmentMs = Math.max(30_000, segmentMinutes * 60_000);
const reconnectAt = totalMs * 0.45;
const renderAt = totalMs * 0.3;
let segment = 0;
let reconnected = false;
let renderQueued = false;
const startSegment = async () => {
  segment += 1;
  live = await openLive(segment);
  const name = await liveConnectionName(segment);
  segmentsOpened.push({ index: segment, atShowSec: Math.round(showSec()), connection: name ?? `(none for connection ${segment})`, ...(name ? {} : { refusedRecording: true }) });
  return name;
};
console.log(`Endurance: ${minutes} min of show${speed > 1 ? ` at ${speed}x (${(minutes / speed).toFixed(1)} min real)` : ''}, segments of ${(segmentMs / 60_000).toFixed(1)} min, projects in ${projects}`);
await startSegment();
let nextSegmentAt = segmentMs;
let heapAtMinute: number | null = null;
while (Date.now() - showStart < totalMs) {
  const elapsed = Date.now() - showStart;
  if (heapAtMinute === null && elapsed >= 60_000) {
    gc?.();
    heapAtMinute = process.memoryUsage().heapUsed;
  }
  if (!renderQueued && elapsed >= renderAt) {
    renderQueued = true;
    render.queuedAtShowSec = Math.round(showSec());
    // A cut queued mid-show waits on the lease exactly as produce.ts does (45 s after the last holder lets go).
    void studioFree(45_000).then(() => {
      render.ranAtShowSec = Math.round(showSec());
      render.holdersWhenRan = studioHolders().length;
    });
  }
  if (!reconnected && elapsed >= reconnectAt) {
    reconnected = true;
    // The connection drops without a word (a phone losing its network), and the studio opens it again.
    const dropped = segmentsOpened.at(-1)!.connection;
    live!.ws.terminate();
    await showSleep(2000);
    const opened = await startSegment();
    reconnects.push({ atShowSec: Math.round(showSec()), dropped, opened: opened ?? '(none)' });
  } else if (elapsed >= nextSegmentAt && totalMs - elapsed > 30_000) {
    // The next segment of the show: the studio finishes this connection and opens the next.
    nextSegmentAt += segmentMs;
    const was = live!;
    was.ws.send(JSON.stringify({ type: 'finalize' }));
    await startSegment();
    void was.saved;
  }
  await realSleep(200);
}

// ---- The end: the last segment and the capture are finished, as the studio finishes them ----
const endedAt = Date.now();
const last = live!;
last.ws.send(JSON.stringify({ type: 'finalize' }));
mediaStopped = true;
await mediaPump;
mic.close();
ffmpeg.stdin.end();
await camDone;
cam.close();
const report = await finishSession(capture, { wallDurationMs: endedAt - startedAtEpochMs, tracks: [], micClock: [] });
const savedEvent = await Promise.race([last.saved, realSleep(90_000).then(() => null)]);
// Every sealed lane onto the timeline (the earlier segments were composed before there was one).
const composed = await compose(capture.dir, { preview: false });
const lease = await readStudioLease();
render.leaseReleasedAtShowSec = lease?.releasedAt ? Math.round((Date.parse(lease.releasedAt) - showStart) / 1000) : null;
// The queued cut may run now (45 s after the last holder let go).
const renderWaitUntil = realNow() + 70_000;
while (render.ranAtShowSec === null && realNow() < renderWaitUntil) await realSleep(500);
gc?.();
const heapAtEnd = process.memoryUsage().heapUsed;
sampling = false;
await watcher;
projectBytes = await folderBytes(capture.dir);

// ---- Checks on what came out ----
const voiceFile = path.join(capture.dir, 'tracks', 'cohost-voice.wav');
const micFile = path.join(capture.dir, 'tracks', 'creator-mic.wav');
const placed = (await fsp.readFile(path.join(capture.dir, 'lanes', 'placed.jsonl'), 'utf8').catch(() => ''))
  .trim()
  .split('\n')
  .filter(Boolean)
  .map((line) => JSON.parse(line) as { lane: string; reply: number; startSample: number; samples: number; cut: boolean; sentences?: { heard: string }[] });

async function readRange(file: string, headerBytes: number, fromByte: number, bytes: number): Promise<Buffer> {
  const handle = await fsp.open(file, 'r');
  try {
    const out = Buffer.alloc(Math.max(0, bytes));
    const { bytesRead } = await handle.read(out, 0, out.length, headerBytes + fromByte);
    return out.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}
function wav(pcm: Buffer, rate: number): Buffer {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

// Where a reply's sound crosses from one lane chunk file into the next, on the session clock.
async function chunkBoundary(): Promise<{ lane: string; reply: number; atSec: number; exact: boolean | null } | null> {
  for (const p of placed) {
    if (p.reply <= 0 || p.cut) continue;
    const segments = (await fsp.readFile(path.join(capture.dir, 'lanes', p.lane, 'segments.jsonl'), 'utf8').catch(() => '')).trim().split('\n');
    let into = 0;
    let lastChunk: number | null = null;
    for (const line of segments) {
      if (!line) continue;
      const fact = JSON.parse(line) as { kind: string; reply: number; chunk: number | null; bytes: number };
      if (fact.kind !== 'audio' || fact.reply !== p.reply) continue;
      if (lastChunk !== null && fact.chunk !== lastChunk) {
        const atSample = p.startSample + into / 2;
        // The track there must be exactly the sound the cohost made (no voice overlaps it: replies are seven seconds apart).
        const conn = [...cohostLines.values()].find((c) => c.connection === p.lane);
        const expected = conn?.replies.get(p.reply) ? Buffer.concat(conn.replies.get(p.reply)!.sound) : null;
        let exact: boolean | null = null;
        if (expected) {
          const got = await readRange(voiceFile, 44, p.startSample * 2, Math.min(p.samples * 2, expected.length));
          exact = got.equals(expected.subarray(0, got.length));
        }
        return { lane: p.lane, reply: p.reply, atSec: atSample / LIVE_SAMPLE_RATE, exact };
      }
      lastChunk = fact.chunk;
      into += fact.bytes;
    }
  }
  return null;
}
for (const [index, lines] of cohostLines) lines.connection = segmentsOpened.find((s) => s.index === index)?.connection ?? null;
const boundary = await chunkBoundary();

const sampleDir = path.join(outDir, 'samples');
await fsp.mkdir(sampleDir, { recursive: true });
const voiceSec = composed.cohostVoiceSec;
const showLength = (endedAt - showStart) / 1000;
const moments: { name: string; atSec: number }[] = [
  { name: 'start', atSec: 5 },
  { name: 'middle', atSec: showLength / 2 },
  { name: 'end', atSec: Math.max(0, Math.min(voiceSec, showLength) - 8) },
  ...(boundary ? [{ name: 'chunk-boundary', atSec: Math.max(0, boundary.atSec - 2) }] : []),
  ...(reconnects[0] ? [{ name: 'reconnect', atSec: Math.max(0, reconnects[0].atShowSec - 5 - (startedAtEpochMs - showStart) / 1000) }] : []),
];
const exported: { name: string; atSec: number; cohost: string; mic: string; cohostPeak: number; micPeak: number }[] = [];
const peak = (pcm: Buffer) => {
  let top = 0;
  for (let i = 0; i + 1 < pcm.length; i += 2) top = Math.max(top, Math.abs(pcm.readInt16LE(i)));
  return top;
};
for (const moment of moments) {
  const seconds = 6;
  const cohostPcm = await readRange(voiceFile, 44, Math.round(moment.atSec * LIVE_SAMPLE_RATE) * 2, seconds * LIVE_SAMPLE_RATE * 2).catch(() => Buffer.alloc(0));
  const micPcm = await readRange(micFile, 44, Math.round(moment.atSec * MIC_RATE) * 2, seconds * MIC_RATE * 2).catch(() => Buffer.alloc(0));
  const cohostOut = path.join(sampleDir, `${moment.name}-cohost.wav`);
  const micOut = path.join(sampleDir, `${moment.name}-mic.wav`);
  await fsp.writeFile(cohostOut, wav(cohostPcm, LIVE_SAMPLE_RATE));
  await fsp.writeFile(micOut, wav(micPcm, MIC_RATE));
  exported.push({ name: moment.name, atSec: Math.round(moment.atSec * 10) / 10, cohost: cohostOut, mic: micOut, cohostPeak: peak(cohostPcm), micPeak: peak(micPcm) });
}

const sessionLines = (await fsp.readFile(path.join(capture.dir, 'events', 'session.jsonl'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
const replyLines = sessionLines.filter((line) => line.type === 'cohost-reply');
const max = (key: keyof Sample) => Math.max(...samples.map((s) => (typeof s[key] === 'number' ? (s[key] as number) : 0)));
const gaps = composed.lanes.reduce((sum, lane) => sum + lane.gaps.length, 0);
const result = {
  ranAt: new Date(t0).toISOString(),
  minutes,
  speed,
  segmentMinutes: segmentMs / 60_000,
  showSec: Math.round(showLength),
  realSec: Math.round((realNow() - t0) / 1000),
  projectsDir: projects,
  projectDir: capture.dir,
  memory: {
    rssHighWaterMB: max('rssMB'),
    heapHighWaterMB: max('heapMB'),
    arrayBuffersHighWaterMB: max('arrayBuffersMB'),
    heapAfterFirstMinuteMB: heapAtMinute === null ? null : mb(heapAtMinute),
    heapAtEndMB: mb(heapAtEnd),
    heapGrowthMB: heapAtMinute === null ? null : mb(heapAtEnd - heapAtMinute),
    gcExposed: !!gc,
  },
  queues: {
    lanePendingBytesMax: max('lanePendingBytes'),
    lanePendingLinesMax: max('lanePendingLines'),
    laneHighWater,
    trackSocketBufferedMax: max('trackBufferedBytes'),
    liveSocketBufferedMax: max('liveBufferedBytes'),
  },
  disk: { projectMB: mb(projectBytes), mbPerShowMinute: Math.round((mb(projectBytes) / (showLength / 60)) * 10) / 10, freeDiskGBAtEnd: samples.at(-1)?.freeDiskGB ?? null },
  capture: { pass: report.pass, checks: report.checks.map((c) => `${c.pass ? 'pass' : 'FAIL'}: ${c.name} (${c.detail})`), camMB: mb(camBytes), micSec: Math.round((micSamples / MIC_RATE) * 10) / 10 },
  live: {
    connections: connectionCount,
    segments: segmentsOpened,
    reconnects,
    lanes: composed.lanes.map((lane) => ({ id: lane.id, endedBy: lane.endedBy, replies: lane.replies, placed: lane.placed, gaps: lane.gaps.length, discontinuities: lane.discontinuities.length, damagedChunks: lane.damagedChunks.length, missingAudioSec: lane.missingAudioSec })),
    skippedLanes: composed.skipped,
    gaps,
    cohostVoiceSec: Math.round(composed.cohostVoiceSec * 10) / 10,
    cohostReplies: replyLines.length,
    cutReplies: replyLines.filter((line) => line.cut === true).length,
    cutPartWay: replyLines.filter((line) => typeof line.cutPartWay === 'string').length,
    interruptsSent: interrupts.length,
    lastSaved: savedEvent ? { onTimeline: (savedEvent as { onTimeline?: boolean }).onTimeline ?? null } : null,
  },
  chunkBoundary: boundary,
  render: { ...render, ranUnderLease: render.ranAtShowSec !== null && (render.holdersWhenRan ?? 0) > 0 },
  samples: exported,
  notes,
  ffmpegErrors: ffmpegErrors.trim() || null,
};

const md = [
  `# Endurance run: ${minutes} min of show${speed > 1 ? ` at ${speed}x` : ''}`,
  '',
  `Run ${result.ranAt}, ${result.realSec} s real, ${result.showSec} s of show. Project: \`${capture.dir}\`.`,
  '',
  '## Memory',
  `- rss high-water ${result.memory.rssHighWaterMB} MB, heap high-water ${result.memory.heapHighWaterMB} MB, array buffers high-water ${result.memory.arrayBuffersHighWaterMB} MB`,
  `- heap after the first minute ${result.memory.heapAfterFirstMinuteMB} MB, at the end ${result.memory.heapAtEndMB} MB: growth ${result.memory.heapGrowthMB} MB${gc ? ' (after a full GC each time)' : ' (no --expose-gc: without a forced GC)'}`,
  '',
  '## Queues',
  `- lane writes waiting: at most ${result.queues.lanePendingBytesMax} bytes and ${result.queues.lanePendingLinesMax} lines (lane high-water ${laneHighWater.bytes} bytes, ${laneHighWater.lines} lines)`,
  `- track sockets buffered at most ${result.queues.trackSocketBufferedMax} bytes; live socket at most ${result.queues.liveSocketBufferedMax} bytes`,
  '',
  '## Disk',
  `- project ${result.disk.projectMB} MB, ${result.disk.mbPerShowMinute} MB per minute of show (stand-in camera at 60 kb/s, so far below a real camera); ${result.disk.freeDiskGBAtEnd} GB free at the end`,
  '',
  '## Capture',
  `- ${report.pass ? 'all checks pass' : 'NOT all checks pass'}`,
  ...result.capture.checks.map((c) => `  - ${c}`),
  '',
  '## Live',
  `- ${result.live.connections} live connections (${segmentsOpened.length} segments, ${reconnects.length} forced reconnect${reconnects.length === 1 ? '' : 's'}), ${result.live.lanes.length} lanes composed, ${result.live.skippedLanes.length} skipped, ${gaps} gaps`,
  `- ${result.live.cohostReplies} cohost replies on the timeline (${result.live.cohostVoiceSec} s of track); ${result.live.interruptsSent} talked over, ${result.live.cutReplies} recorded as cut, ${result.live.cutPartWay} with a sentence cut part way`,
  ...result.live.lanes.map((lane) => `  - lane ${lane.id}: ended by ${lane.endedBy}, ${lane.replies} replies, ${lane.placed} placed, ${lane.gaps} gaps, ${lane.discontinuities} clock jumps, ${lane.damagedChunks} damaged chunks, ${lane.missingAudioSec} s missing`),
  ...segmentsOpened.filter((s) => s.refusedRecording).map((s) => `  - connection ${s.index} at ${s.atShowSec} s of show recorded nothing`),
  ...reconnects.map((r) => `- reconnect at ${r.atShowSec} s: ${r.dropped} dropped, ${r.opened} opened`),
  '',
  '## Lane chunk boundary',
  boundary ? `- reply ${boundary.reply} of ${boundary.lane} crosses a chunk file at ${boundary.atSec.toFixed(2)} s; the track there is ${boundary.exact ? 'sample for sample' : boundary.exact === false ? 'NOT' : 'not checked against'} the sound the cohost made` : '- no reply crossed a chunk boundary (run longer than a minute of cohost voice per lane)',
  '',
  '## Render under the lease',
  `- queued at ${render.queuedAtShowSec} s of show; the lease was released at ${render.leaseReleasedAtShowSec ?? '?'} s; the render ran at ${render.ranAtShowSec ?? 'never (did not get to run before the report)'} s with ${render.holdersWhenRan ?? '?'} holders: ${result.render.ranUnderLease ? 'it RAN UNDER THE LEASE' : 'it did not run under the lease'}`,
  '',
  '## Samples',
  ...exported.map((s) => `- ${s.name} at ${s.atSec} s: \`${s.cohost}\` (peak ${s.cohostPeak}), \`${s.mic}\` (peak ${s.micPeak})`),
  ...(notes.length ? ['', '## Notes', ...notes.map((n) => `- ${n}`)] : []),
  ...(result.ffmpegErrors ? ['', '## ffmpeg', '```', result.ffmpegErrors, '```'] : []),
  '',
].join('\n');
await fsp.writeFile(path.join(outDir, 'endurance.json'), JSON.stringify({ ...result, timeline: samples }, null, 2));
await fsp.writeFile(path.join(outDir, 'endurance.md'), md);
console.log(md);
console.log(`Report: ${path.join(outDir, 'endurance.md')} and endurance.json`);

wss.close();
server.close();
process.exit(0);
