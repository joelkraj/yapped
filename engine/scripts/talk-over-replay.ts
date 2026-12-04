/**
 * Replay a recorded session's microphone through the studio's talk-over rule, the loudness-only one
 * it had before 2026-12-04 beside the one now (studio/src/talk-over.ts), and print what each decided.
 *
 *   npx tsx scripts/talk-over-replay.ts <project id> [--at 26,27.9] [--span 3] [--ease 88]
 *
 * The project's tracks are only read. tracks/creator-mic.wav is cut into the 20 ms frames the studio
 * measures, at the live sample rate; tracks/cohost-voice.wav is what the studio was playing (the
 * cohost and the reader), for the new rule's allowance for its own echo; events/session.jsonl says
 * when each cohost reply was sounding, which is when talking over it can cut it off.
 *
 * It prints every hold and cut either rule would have made, and, for each time given with --at
 * (seconds of the recording's timeline), the frames around it a tenth of a second at a time: the old
 * rule's level and bar, and the new rule's speech-band level, room, voicing, echo allowance and
 * verdict.
 *
 * One caveat: the saved microphone is the raw one. The live feed had the browser's echo cancelling,
 * noise suppression and gain control on, so the levels here are not exactly the ones the studio saw.
 * Nothing here leaves this computer, and nothing is written.
 */
import fs from 'node:fs';
import path from 'node:path';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';
import { projectsDir } from '../src/config.js';
import { BREATH_MS, talkOverWatch, type ReplyNow } from '../../studio/src/talk-over.js';
import { holdsReply } from '../../studio/src/hold.js';

const FRAME = LIVE_SAMPLE_RATE / 50; // 20 ms, as the studio measures the mic
const AUDIBLE_AFTER = 0.15; // as studio/src/live-session.ts

const args = process.argv.slice(2);
const flag = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const id = args.find((one, i) => !one.startsWith('--') && !(i > 0 && args[i - 1]!.startsWith('--')));
if (!id) {
  console.error('usage: npx tsx scripts/talk-over-replay.ts <project id> [--at 26,27.9] [--span 3] [--ease 88]');
  process.exit(1);
}
const at = (flag('--at') ?? '').split(',').filter(Boolean).map(Number);
const span = Number(flag('--span') ?? 3);
const ease = Number(flag('--ease') ?? 88);

/** A wav's samples as floats at the live rate, mono (its first channel). */
function readWav(file: string): Float32Array {
  const wav = fs.readFileSync(file);
  let offset = 12;
  let rate = 0;
  let channels = 1;
  let bits = 16;
  while (offset + 8 <= wav.length) {
    const chunk = wav.toString('ascii', offset, offset + 4);
    const size = wav.readUInt32LE(offset + 4);
    if (chunk === 'fmt ') {
      channels = wav.readUInt16LE(offset + 10);
      rate = wav.readUInt32LE(offset + 12);
      bits = wav.readUInt16LE(offset + 22);
    }
    if (chunk === 'data') {
      if (bits !== 16) throw new Error(`${file}: ${bits}-bit audio`);
      const data = wav.subarray(offset + 8, offset + 8 + size);
      const frames = Math.floor(data.length / (2 * channels));
      const step = rate / LIVE_SAMPLE_RATE;
      const out = new Float32Array(Math.floor(frames / step));
      // Linear interpolation, as the studio's own resampling does (live-session.ts pumpMic).
      for (let i = 0; i < out.length; i++) {
        const p = i * step;
        const a = Math.floor(p);
        const b = Math.min(frames - 1, a + 1);
        const x = data.readInt16LE(a * 2 * channels) / 32768;
        const y = data.readInt16LE(b * 2 * channels) / 32768;
        out[i] = x + (y - x) * (p - a);
      }
      return out;
    }
    offset += 8 + size + (size & 1);
  }
  throw new Error(`${file}: no audio in it`);
}

const dir = path.join(projectsDir, id);
const timeline = JSON.parse(fs.readFileSync(path.join(dir, 'timeline.json'), 'utf8')) as { tracks: { id: string; file: string; offsetSec: number }[]; events: string };
const track = (name: string) => timeline.tracks.find((one) => one.id === name);
const micTrack = track('creator-mic');
if (!micTrack) throw new Error(`${id}: no creator-mic track`);
const mic = readWav(path.join(dir, micTrack.file));
const cohostTrack = track('cohost-voice');
const cohost = cohostTrack ? readWav(path.join(dir, cohostTrack.file)) : new Float32Array(0);
const events = fs.readFileSync(path.join(dir, timeline.events ?? 'events/session.jsonl'), 'utf8').split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line) as { t: number; type: string; reply?: number; durationSec?: number; cut?: boolean; text?: string });
const replies = events.filter((e) => e.type === 'cohost-reply' && e.durationSec);

/** Timeline seconds of a sample of a track that starts `offsetSec` into the timeline. */
const timeOf = (sample: number, offsetSec: number) => sample / LIVE_SAMPLE_RATE + offsetSec;
const cohostLevel = (t: number) => {
  if (!cohostTrack) return 0;
  const from = Math.round((t - cohostTrack.offsetSec) * LIVE_SAMPLE_RATE);
  if (from < 0 || from + FRAME > cohost.length) return 0;
  let sum = 0;
  for (let i = from; i < from + FRAME; i++) sum += cohost[i]! * cohost[i]!;
  return Math.sqrt(sum / FRAME);
};
const replyAt = (t: number) => replies.find((r) => t >= r.t && t < r.t + r.durationSec!);

/** The rule before: the whole band's loudness against a quiet-room level that learnt only from frames under the bar. */
function oldRule(easeValue: number) {
  const t = Math.max(0, Math.min(100, easeValue)) / 100;
  const minLevel = 0.06 - t * 0.04;
  const holdMs = Math.round(1000 - t * 700);
  let quietLevel = 0.005;
  let overMs = 0;
  let gapMs = 0;
  return (frame: Float32Array, reply: ReplyNow) => {
    let sum = 0;
    for (const x of frame) sum += x * x;
    const level = Math.sqrt(sum / frame.length);
    const bar = Math.max(minLevel, quietLevel * 4);
    const speaking = level >= bar;
    let action: 'none' | 'hold' | 'cut' = 'none';
    if (!speaking) {
      quietLevel = quietLevel * 0.95 + level * 0.05;
      gapMs += 20;
      if (gapMs > BREATH_MS) overMs = 0;
    } else {
      gapMs = 0;
      if (!reply.audible) overMs = 0;
      else {
        overMs += 20;
        if (overMs >= holdMs) {
          overMs = 0;
          action = holdsReply(reply.playedS, false) ? 'hold' : 'cut';
        }
      }
    }
    return { level, bar, speaking, action };
  };
}

const old = oldRule(ease);
const now = talkOverWatch(LIVE_SAMPLE_RATE, ease);
interface Row { t: number; old: ReturnType<ReturnType<typeof oldRule>>; now: ReturnType<typeof now.hear>; playing: number }
const rows: Row[] = [];
for (let from = 0; from + FRAME <= mic.length; from += FRAME) {
  const frame = mic.subarray(from, from + FRAME);
  const t = timeOf(from, micTrack.offsetSec);
  const reply = replyAt(t);
  const state: ReplyNow = { audible: !!reply && t - reply.t > AUDIBLE_AFTER, playedS: reply ? t - reply.t : 0, heldBefore: false, immune: false, held: null };
  const playing = cohostLevel(t);
  rows.push({ t, old: old(frame, state), now: now.hear(frame, playing, state), playing });
}

const seconds = mic.length / LIVE_SAMPLE_RATE;
console.log(`${id}: ${seconds.toFixed(1)} s of microphone, ${replies.length} cohost replies, ease ${ease}`);
const share = (pick: (row: Row) => boolean) => `${Math.round((100 * rows.filter(pick).length) / rows.length)}%`;
console.log(`  frames taken for the creator's voice: old ${share((r) => r.old.speaking)}, new ${share((r) => r.now.evidence.speech)}`);
const describe = (t: number) => {
  const reply = replyAt(t);
  return reply ? `reply ${reply.reply} "${reply.text}"${reply.cut ? ' (was cut live)' : ''}, ${(t - reply.t).toFixed(2)} s in` : '';
};
for (const [name, pick] of [['old', (r: Row) => r.old.action], ['new', (r: Row) => r.now.action]] as const) {
  const acts = rows.filter((r) => pick(r) !== 'none');
  console.log(`  ${name} rule: ${acts.length} talk-over decision${acts.length === 1 ? '' : 's'}`);
  for (const r of acts) console.log(`    ${r.t.toFixed(2)} s  ${pick(r)}  ${describe(r.t)}`);
}

// Against the words written down for him afterwards (events/words.json), where there are any: how much
// of his speech each rule heard, and how much of the time well away from his words it took for him.
const wordsFile = path.join(dir, 'events', 'words.json');
if (fs.existsSync(wordsFile)) {
  const his = (JSON.parse(fs.readFileSync(wordsFile, 'utf8')) as { startSec: number; endSec: number; speaker: string }[]).filter((w) => w.speaker === 'creator');
  const inWord = (t: number) => his.some((w) => t >= w.startSec && t < w.endSec);
  const nearWord = (t: number) => his.some((w) => t >= w.startSec - 0.5 && t < w.endSec + 0.5);
  const speaking = rows.filter((r) => inWord(r.t));
  const away = rows.filter((r) => !nearWord(r.t));
  const overReply = (list: Row[]) => list.filter((r) => replyAt(r.t));
  const rate = (list: Row[], pick: (r: Row) => boolean) => (list.length ? `${Math.round((100 * list.filter(pick).length) / list.length)}%` : '-');
  console.log(`  against his ${his.length} written-down words (${(speaking.length / 50).toFixed(0)} s):`);
  for (const [name, pick] of [['old', (r: Row) => r.old.speaking], ['new', (r: Row) => r.now.evidence.speech]] as const) {
    console.log(`    ${name}: heard ${rate(speaking, pick)} of his word frames (${rate(overReply(speaking), pick)} of those over a reply); took ${rate(away, pick)} of the frames half a second or more from his words for him (${rate(overReply(away), pick)} while a reply sounded)`);
  }
}

const f = (value: number, places = 3) => value.toFixed(places).padStart(places + 3);
for (const centre of at) {
  console.log(`\naround ${centre} s (every 100 ms: old = whole-band level vs its bar; new = speech band, room, voicing, echo allowance, verdict)`);
  console.log('      t  old level    bar  says  |   band   room  voice   echo  needs  says  why');
  for (let i = 0; i < rows.length; i += 5) {
    const r = rows[i]!;
    if (r.t < centre - span || r.t > centre + span) continue;
    // A tenth of a second: five frames, shown by the loudest and whether any counted.
    const five = rows.slice(i, i + 5);
    const loudest = five.reduce((a, b) => (b.now.evidence.band > a.now.evidence.band ? b : a));
    const e = loudest.now.evidence;
    const oldSays = five.filter((x) => x.old.speaking).length;
    const newSays = five.filter((x) => x.now.evidence.speech).length;
    const acted = five.map((x) => [x.old.action !== 'none' ? `OLD ${x.old.action.toUpperCase()}` : '', x.now.action !== 'none' ? `NEW ${x.now.action.toUpperCase()}` : ''].join(' ').trim()).filter(Boolean).join(' ');
    console.log(`${r.t.toFixed(1).padStart(7)}  ${f(Math.max(...five.map((x) => x.old.level)))} ${f(r.old.bar)}  ${oldSays}/5  | ${f(e.band)} ${f(e.room)}  ${e.voicing.toFixed(2)} ${f(e.echo)} ${f(e.needs)}  ${newSays}/5  ${e.reasons.join(',')}${acted ? `  << ${acted}` : ''}${replyAt(r.t) ? '  [reply sounding]' : ''}`);
  }
}
