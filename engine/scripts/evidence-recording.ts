/**
 * M1 exit evidence for the recording: what a cut-off reply is recorded as, and what a crash leaves.
 *
 *   npx tsx scripts/evidence-recording.ts --out ../evidence/m1/recording [--keep-chunks 6] [--kill-jitter-ms 120] [--trials 5]
 *
 * 1. Heard timing. The bunker draft (test/fixtures/lane-replay-bunker.json: the events, reply lengths
 *    and the studio's played/cut acknowledgements of 2026-11-25-03-13-11, with stand-in tones for the
 *    voice) is told to a real LiveRecording with each sentence's words handed over at their first
 *    sound, as the chain voice does. The lane is saved and composed, and every cut reply's line in
 *    lanes/placed.jsonl is printed with its sentences' offsets and whether each was heard all, part or
 *    none, beside where the cut fell.
 * 2. A crash. test/fixtures/lane-writer-child.ts, a separate process recording into a lane with the
 *    real writer, is killed outright (SIGKILL, which on Windows ends the process at once) a random few
 *    milliseconds after it has sealed some chunks, so the kill lands inside a chunk and a reply. The project is then composed and the recovery report printed: what was sealed,
 *    what was kept of the chunk being written, and what is missing.
 *
 * Everything is written in temporary folders and the --out folder. Nothing leaves this computer, and
 * the real recordings are never read or written.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';

// The capture side reads where projects live when it is first imported: keep it off the real ones.
process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-evidence-capture-'));
const { LiveRecording } = await import('../src/live/recording.js');
const { compose } = await import('../src/live/compose.js');
const { voice } = await import('../test/fixtures/lane-voice.js');

const RATE = LIVE_SAMPLE_RATE;
const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const out = path.resolve(flag('--out') ?? path.join(here, '..', '..', 'evidence', 'm1', 'recording'));
const keepChunks = Number(flag('--keep-chunks') ?? 6);
const killJitterMs = Number(flag('--kill-jitter-ms') ?? 120);
const trials = Number(flag('--trials') ?? 5);
await fsp.mkdir(out, { recursive: true });
const report: string[] = [];
const say = (line = '') => {
  report.push(line);
  console.log(line);
};

async function project(name: string): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), `yapped-evidence-${name}-`));
  const timeline = { version: 1, sessionId: name, createdAt: '2026-11-25T03:13:11.000Z', durationSec: 400, tracks: [] };
  await fsp.writeFile(path.join(dir, 'timeline.json'), JSON.stringify(timeline, null, 2));
  return dir;
}

// ---- 1. Heard timing on the bunker replay ----
interface Replay {
  startEpoch: number;
  attachAt: number;
  notes: { at: number; entry: Record<string, unknown> }[];
  replies: { reply: number; from: number; samples: number; text: string[] }[];
  acks: ({ at: number; op: 'played'; reply: number; atEpochMs: number; again?: boolean } | { at: number; op: 'held'; reply: number } | { at: number; op: 'cut'; reply: number; heardMs: number })[];
}
const fx = JSON.parse(await fsp.readFile(path.join(here, '..', 'test', 'fixtures', 'lane-replay-bunker.json'), 'utf8')) as Replay;
type Op = { at: number; seq: number; run: (r: InstanceType<typeof LiveRecording>, dir: string) => void };
const ops: Op[] = [];
const push = (at: number, run: Op['run']) => ops.push({ at, seq: ops.length, run });
push(fx.attachAt, (r, dir) => r.attach(dir, fx.startEpoch, 'bunker-replay'));
for (const note of fx.notes) push(note.at, (r) => r.note(note.entry));
for (const reply of fx.replies) {
  const pcm = voice(reply.reply, reply.samples);
  if (reply.reply < 0) {
    // The reader: sent whole, timed 80 ms on by the engine (as socket.ts does without an ack).
    push(reply.from, (r) => r.replyAudio(reply.reply, pcm));
    push(reply.from, (r) => r.replyText(reply.reply, reply.text.join('')));
    push(reply.from, (r) => r.played(reply.reply, reply.from + 80));
    continue;
  }
  // The cohost: 100 ms frames arriving four times faster than they play, each sentence's words with its first sound.
  const frames = Math.ceil(reply.samples / 2400);
  for (let k = 0; k < frames; k++) {
    const at = reply.from + k * 25;
    reply.text.forEach((text, j) => {
      if (Math.floor((j * frames) / reply.text.length) === k) push(at, (r) => r.replyText(reply.reply, text, reply.reply < 1_000_000));
    });
    push(at, (r) => r.replyAudio(reply.reply, pcm.subarray(k * 4800, Math.min(pcm.length, (k + 1) * 4800))));
  }
}
for (const ack of fx.acks) {
  if (ack.op === 'played') push(ack.at, (r) => r.played(ack.reply, ack.atEpochMs, ack.again === true));
  else if (ack.op === 'held') push(ack.at, (r) => r.held(ack.reply));
  else push(ack.at, (r) => r.cut(ack.reply, ack.heardMs));
}
ops.sort((a, b) => a.at - b.at || a.seq - b.seq);
let now = ops[0]!.at;
const realNow = Date.now;
Date.now = () => now;
const start = now;
const heardDir = await project('heard');
const recording = new LiveRecording({ clock: { now: () => now, mono: () => now - start }, flushMs: 3_600_000 });
let flushedAt = now;
for (const op of ops) {
  now = op.at;
  op.run(recording, heardDir);
  if (now - flushedAt >= 1000) {
    flushedAt = now;
    await recording.flush();
  }
}
await recording.save();
Date.now = realNow;
await compose(heardDir, { staleAfterMs: 0, preview: false });
const placed = (await fsp.readFile(path.join(heardDir, 'lanes', 'placed.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as { reply: number; startSample: number; samples: number; cut: boolean; sentences?: { text: string; startSample: number; samples: number; heard: string }[] });
const events = (await fsp.readFile(path.join(heardDir, 'events', 'session.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
const cut = placed.filter((p) => p.cut && p.reply > 0 && p.reply < 1_000_000);
await fsp.writeFile(path.join(out, 'heard-placed-cut-replies.jsonl'), cut.map((p) => JSON.stringify(p)).join('\n') + '\n');
await fsp.cp(path.join(heardDir, 'lanes', 'placed.jsonl'), path.join(out, 'heard-placed.jsonl'));
say(`# 1. Heard timing: the bunker replay through a real lane (${placed.length} placed, ${cut.length} cut cohost replies)`);
say(`project: ${heardDir}`);
for (const p of cut) {
  const endSec = (p.startSample + p.samples) / RATE;
  const line = events.find((e) => e.type === 'cohost-reply' && e.reply === p.reply);
  say();
  say(`reply ${p.reply}: placed at ${(p.startSample / RATE).toFixed(2)} s, cut at ${endSec.toFixed(2)} s (${(p.samples / RATE).toFixed(2)} s played)`);
  for (const s of p.sentences ?? []) say(`   ${s.heard.padEnd(4)} ${(s.startSample / RATE).toFixed(2)}-${((s.startSample + s.samples) / RATE).toFixed(2)} s  "${s.text.trim()}"`);
  say(`   recorded as heard: "${line?.text ?? ''}"${line?.cutPartWay ? `  (cut part way: "${String(line.cutPartWay)}")` : ''}`);
}

// ---- 2. A crash mid-recording ----
// The child seals a chunk every half second of audio and writes about 25 ms apart, four chunks to a
// two-second reply. Killing right as a seal is seen would land on a chunk (and, at a multiple of four, a
// reply) boundary with nothing in flight, which proves nothing about a torn chunk. So each kill waits a
// random few milliseconds more, and several kills are made; each one's as-left state is printed beside
// what compose made of it.
interface ChunkEntry { index: number; file: string; bytes: number; sealed?: boolean }
async function crash(trial: number): Promise<void> {
  say();
  say(`## kill ${trial}`);
  const killedDir = await project(`killed-${trial}`);
  const child = spawn(process.execPath, ['--import', 'tsx', path.join(here, '..', 'test', 'fixtures', 'lane-writer-child.ts'), killedDir, String(realNow())], { cwd: path.join(here, '..'), stdio: ['ignore', 'pipe', 'pipe'] });
  let errors = '';
  child.stderr.on('data', (data) => (errors += data));
  const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
  const laneDir = path.join(killedDir, 'lanes', 'killed-connection');
  const manifestFile = path.join(laneDir, 'manifest.json');
  let sealedBefore = 0;
  for (const deadline = realNow() + 60_000; realNow() < deadline; ) {
    const manifest = await fsp.readFile(manifestFile, 'utf8').then((raw) => JSON.parse(raw) as { chunks: ChunkEntry[] }, () => null);
    sealedBefore = manifest?.chunks.filter((chunk) => chunk.sealed).length ?? 0;
    if (sealedBefore >= keepChunks) break;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  if (sealedBefore < keepChunks) throw new Error(`the writer never got going: ${errors}`);
  const jitter = Math.floor(Math.random() * killJitterMs);
  await new Promise((resolve) => setTimeout(resolve, jitter));
  child.kill('SIGKILL');
  const code = await exited;
  say(`writer pid ${child.pid} killed with SIGKILL ${jitter} ms after its ${sealedBefore}th sealed chunk was seen (exit code ${code})`);

  // What the kill left, before compose touches anything.
  const asLeft = path.join(out, `killed-${trial}-lanes-as-left`);
  await fsp.cp(path.join(killedDir, 'lanes'), asLeft, { recursive: true });
  const manifest = JSON.parse(await fsp.readFile(manifestFile, 'utf8')) as { chunks: ChunkEntry[]; checkpoint: { count: number } };
  const files = (await fsp.readdir(laneDir)).filter((name) => name.startsWith('audio-')).sort();
  const inManifest = new Map(manifest.chunks.map((chunk) => [chunk.file, chunk]));
  const unlisted: string[] = [];
  for (const name of files) {
    const size = (await fsp.stat(path.join(laneDir, name))).size;
    const listed = inManifest.get(name);
    if (!listed || !listed.sealed || listed.bytes !== size) unlisted.push(`${name} ${size} bytes on disk (${listed ? `manifest: ${listed.sealed ? 'sealed' : 'open'} ${listed.bytes} bytes` : 'not in the manifest'})`);
  }
  const tail = async (name: string) => {
    const raw = await fsp.readFile(path.join(laneDir, name), 'utf8').catch(() => '');
    return { lines: raw.split('\n').filter(Boolean).length, endsWhole: raw.length === 0 || raw.endsWith('\n') };
  };
  const ev = await tail('events.jsonl');
  const seg = await tail('segments.jsonl');
  say(`as left: ${files.length} chunk files, ${manifest.chunks.filter((c) => c.sealed).length} sealed in the last checkpoint (#${manifest.checkpoint.count}); events.jsonl ${ev.lines} lines${ev.endsWhole ? '' : ', last one half written'}; segments.jsonl ${seg.lines} lines${seg.endsWhole ? '' : ', last one half written'}`);
  say(`   past the checkpoint: ${unlisted.length ? unlisted.join('; ') : 'nothing'}`);
  // The writer journals a 'done' line once all of a reply's sound is in. Recovery goes by those lines to
  // tell a reply the crash cut from a whole one, so which replies had one is shown beside the rest.
  const doneReplies = (await fsp.readFile(path.join(laneDir, 'segments.jsonl'), 'utf8').catch(() => ''))
    .split('\n')
    .filter((line) => line.includes('"kind":"done"'))
    // A kill can tear the last line; a torn one is not a done mark.
    .flatMap((line) => {
      try {
        return [(JSON.parse(line) as { reply: number }).reply];
      } catch {
        return [];
      }
    });
  say(`   replies marked done before the kill: ${doneReplies.length ? doneReplies.join(', ') : 'none'}`);

  const result = await compose(killedDir, { staleAfterMs: 0, preview: false });
  const lane = result.lanes[0]!;
  say(`composed: lane ${lane.id} ended by "${lane.endedBy}", cohost voice ${result.cohostVoiceSec.toFixed(2)} s, ${result.eventCount} events, missing audio ${lane.missingAudioSec} s`);
  say(`recovery: ${JSON.stringify(lane.recovered, null, 2)}`);
  const killedPlaced = (await fsp.readFile(path.join(killedDir, 'lanes', 'placed.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as { reply: number; startSample: number; samples: number; cut?: boolean; cutByCrash?: boolean });
  const wav = await fsp.readFile(path.join(killedDir, 'tracks', 'cohost-voice.wav'));
  let exact = 0;
  for (const p of killedPlaced) {
    const heard = wav.subarray(44 + p.startSample * 2, 44 + (p.startSample + p.samples) * 2);
    if (heard.equals(voice(p.reply, 2 * RATE).subarray(0, p.samples * 2))) exact++;
  }
  const last = killedPlaced.at(-1)!;
  const logged = (await fsp.readFile(path.join(killedDir, 'events', 'session.jsonl'), 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
  const started = logged.filter((e) => e.type === 'cohost-start').length;
  say(`placed replies: ${killedPlaced.length} (${started} started in the event log); equal sample for sample to the start of what was sent: ${exact}; last placed reply ${last.reply} kept ${(last.samples / RATE).toFixed(2)} of 2.00 s${last.samples < 2 * RATE ? ' (short of what was sent)' : ''}`);
  // How the product itself marks each reply, rather than this script's guess from its length: the placed
  // line's cut and cutByCrash, and what the event log keeps as heard.
  for (const p of killedPlaced) {
    const line = logged.find((e) => e.type === 'cohost-reply' && e.reply === p.reply);
    say(`   reply ${p.reply}: placed ${p.cut ? 'cut' : 'whole'}${p.cutByCrash ? ' (cut by the crash)' : ''}; logged as heard "${String(line?.text ?? '')}"${line?.cutPartWay ? `, cut part way "${String(line.cutPartWay)}"` : ''}`);
  }
  const again = await compose(killedDir, { staleAfterMs: 0, preview: false });
  say(`composed again: same recovery ${JSON.stringify(again.lanes[0]!.recovered) === JSON.stringify(lane.recovered)}, same track ${(await fsp.readFile(path.join(killedDir, 'tracks', 'cohost-voice.wav'))).equals(wav)}`);
  await fsp.cp(path.join(killedDir, 'tracks', 'cohost-voice.wav'), path.join(out, `killed-${trial}-cohost-voice.wav`));
  await fsp.cp(path.join(killedDir, 'events', 'session.jsonl'), path.join(out, `killed-${trial}-session.jsonl`));
  await fsp.cp(path.join(killedDir, 'lanes', 'placed.jsonl'), path.join(out, `killed-${trial}-placed.jsonl`));
}
say();
say(`# 2. A lane writer killed mid-recording, then composed (${trials} kills, each after ${keepChunks} sealed chunks and up to ${killJitterMs} ms more)`);
for (let trial = 1; trial <= trials; trial++) await crash(trial);
await fsp.writeFile(path.join(out, 'report.txt'), report.join('\n') + '\n');
say(`\nwritten to ${out}`);
