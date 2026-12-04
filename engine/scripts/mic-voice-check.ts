/**
 * Run the producer's test for "the creator is talking" over his recorded microphone, the rule before
 * 2026-11-27 (loudness against a room capped at 0.012) beside the one now (src/live/mic-voice.ts), and
 * say how each did.
 *
 *   npx tsx scripts/mic-voice-check.ts [--speech reference.json] [--try fromHz=200,aboveRoom=3] [--lines] [project id ...]
 *
 * --try runs the rule a third time with those settings in place of its constants (see MicVoiceSettings),
 * and --lines draws each of his lines as each rule heard it. (--try voiced=0,toHz=0 is the rule of
 * 2026-11-27 to 2026-12-04: the speech band's loudness alone, with no top to the band and no pitch.)
 *
 * With no ids it checks the three games of 2026-11-27: one in a quiet room and two with a low rumble on
 * the microphone, where the old rule never found the room quiet. (In a worktree, set YAPPED_PROJECTS to
 * the real projects folder.) Each project's tracks/creator-mic.wav is cut into the tenths of a second
 * the studio sends, at the live sample rate, and its live log (found by the recording's session id)
 * gives the ground truth:
 *
 * - his lines: what the ears wrote down with confidence (logprob -0.5 or better), and anything else
 *   written down for him that is more than one of Whisper's stock phrases. For each: whether any voice
 *   was found in the stretch the ears read for it. In a quiet room that stretch is his line and a
 *   little; with the rumble the ears' own test took the room for him too, and it ran on for seconds.
 *   Where the line is in a quiet room, reckoned from the reading's timing: the share of its tenths
 *   found voiced, and the longest quiet inside it (the reader comes in on 0.5 to 0.6 s of quiet).
 * - --speech: speech found by another detector (a JSON of {project id: [[from, to], ...]} in seconds of
 *   track; Silero VAD's, say): the share of it found voiced, and the longest quiet inside one stretch.
 * - the stalls (log time, per project, in STALLS below): the quiet runs found there, and the share of
 *   the time away from his speech that is called quiet.
 *
 * Nothing here leaves this computer.
 */
import fs from 'node:fs';
import path from 'node:path';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';
import { projectsDir } from '../src/config.js';
import { micVoice, type MicVoiceSettings } from '../src/live/mic-voice.js';
import { onlyStockPhrase } from '../src/live/socket.js';

const GAMES = ['2026-11-27-19-39-08-f9340e', '2026-11-27-19-45-27-4df9c3', '2026-11-27-19-46-20-6b90ef'];
/** Stretches of log time where the game sat waiting on a quiet the rumble never gave (2026-11-27), and one in the quiet room. */
const STALLS: Record<string, { name: string; from: number; to: number }[]> = {
  '2026-11-27-19-46-20-6b90ef': [
    { name: 'clean-shirt stall', from: 86, to: 155 },
    { name: 'Lamborghini stall', from: 235, to: 311 },
  ],
  '2026-11-27-19-39-08-f9340e': [{ name: 'end of the draft', from: 224, to: 258 }],
};
const BLOCK = LIVE_SAMPLE_RATE / 10; // the studio sends the mic in 100 ms pieces (studio/src/live-session.ts)
const args = process.argv.slice(2);

type Rule = () => (pcm: Buffer) => { loud: boolean; ms: number };

/** The rule before 2026-11-27, as hearMic had it in src/live/socket.ts. */
const oldRule: Rule = () => {
  let micFloor = 0.004;
  let voiceLevel = 0.05;
  const voiceAt = () => Math.min(0.03, Math.max(0.008, voiceLevel * 0.1));
  return (pcm) => {
    const samples = pcm.length >> 1;
    let sum = 0;
    for (let i = 0; i < samples; i++) sum += (pcm.readInt16LE(i * 2) / 32768) ** 2;
    const level = Math.sqrt(sum / samples);
    const ms = (samples / LIVE_SAMPLE_RATE) * 1000;
    if (level < micFloor) micFloor = micFloor * 0.8 + level * 0.2;
    else micFloor = Math.min(0.012, micFloor + (level - micFloor) * Math.min(1, ms / 60_000));
    voiceLevel = Math.max(level, voiceLevel * 0.9995);
    return { loud: level >= Math.max(0.012, micFloor * 4, voiceAt()), ms };
  };
};

const ruleWith = (settings: Partial<MicVoiceSettings>): Rule => () => {
  const mic = micVoice(LIVE_SAMPLE_RATE, settings);
  return (pcm) => mic.hear(pcm)!;
};
const tried = args.includes('--try')
  ? (Object.fromEntries((args[args.indexOf('--try') + 1] ?? '').split(',').map((pair) => pair.split('=')).map(([key, value]) => [key!.trim(), Number(value)])) as Partial<MicVoiceSettings>)
  : null;
const RULES: [string, Rule][] = [['old', oldRule], ['new', ruleWith({})], ...(tried ? [[`tried ${JSON.stringify(tried)}`, ruleWith(tried)] as [string, Rule]] : [])];

/** The track as the studio sends it: mono 16-bit at the live rate (from 48 kHz it takes every other sample). */
function readTrack(file: string): Buffer {
  const wav = fs.readFileSync(file);
  let at = 12;
  let rate = 0;
  let channels = 1;
  while (at + 8 <= wav.length) {
    const id = wav.toString('ascii', at, at + 4);
    const size = wav.readUInt32LE(at + 4);
    if (id === 'fmt ') {
      channels = wav.readUInt16LE(at + 10);
      rate = wav.readUInt32LE(at + 12);
    }
    if (id === 'data') {
      const data = wav.subarray(at + 8, at + 8 + size);
      const frames = Math.floor(data.length / (2 * channels));
      const step = rate / LIVE_SAMPLE_RATE;
      const out = Buffer.alloc(Math.floor(frames / step) * 2);
      for (let i = 0, p = 0; i < out.length / 2; i++, p += step) out.writeInt16LE(data.readInt16LE(Math.floor(p) * 2 * channels), i * 2);
      return out;
    }
    at += 8 + size + (size & 1);
  }
  throw new Error(`${file}: no audio in it`);
}

/** Each tenth: whether it counts as voice (a voice counts once it has run a tenth of a second, as in hearMic). */
function voiced(pcm: Buffer, rule: Rule): boolean[] {
  const hear = rule();
  const out: boolean[] = [];
  let run = 0;
  for (let at = 0; at + BLOCK * 2 <= pcm.length; at += BLOCK * 2) {
    const { loud, ms } = hear(pcm.subarray(at, at + BLOCK * 2));
    run = loud ? run + ms : 0;
    out.push(run >= 100);
  }
  return out;
}

interface Line {
  text: string;
  at: number; // log time the reading arrived
  read: [number, number]; // the stretch the ears read for it, log time
  span: [number, number]; // where the line itself was, as near as its timing and words say
}

type Entry = { t: number; type?: string; text?: string; timing?: { audio?: number; quiet?: number; behind?: number; logprob?: number }; atEpochMs?: number; startedAtEpochMs?: number; sessionId?: string };

function findLog(id: string): Entry[] {
  const dir = path.join(projectsDir, '_live-logs');
  for (const name of fs.readdirSync(dir).filter((one) => one.endsWith('.jsonl'))) {
    const text = fs.readFileSync(path.join(dir, name), 'utf8');
    if (!text.includes(`"sessionId":"${id}"`)) continue;
    return text.split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line) as Entry);
  }
  throw new Error(`no live log for ${id}`);
}

const words = (text: string) => text.toLowerCase().match(/[a-z0-9']+/g) ?? [];

function hisLines(log: Entry[]): Line[] {
  const lines: Line[] = [];
  const add = (e: Entry, timing: Entry['timing']) => {
    // A reading arrives `quiet` + `behind` after his last sound, and read `audio` of sound: a tenth before
    // he started, the line, and the half second of quiet that ended it.
    const end = e.t - ((timing?.quiet ?? 500) + (timing?.behind ?? 400)) / 1000;
    const read = timing?.audio ? (timing.audio - 600) / 1000 : Infinity;
    const said = Math.max(0.3, Math.min(read, 0.35 * words(e.text!).length + 0.4));
    lines.push({ text: e.text!, at: e.t, read: [end - Math.max(said, Number.isFinite(read) ? read : said) - 0.1, end], span: [end - said, end] });
  };
  for (const e of log) if (e.type === 'ears-heard' && e.text?.trim() && (e.timing?.logprob ?? 0) >= -0.5) add(e, e.timing);
  // Anything else written down for him: an unsure reading of real words, or only the voice service's account.
  for (const e of log) {
    if (e.type !== 'you-text' || !e.text?.trim() || onlyStockPhrase(e.text) || !words(e.text).length) continue;
    if (lines.some((line) => Math.abs(line.at - e.t) < 2.5)) continue;
    add(e, log.find((one) => one.type === 'ears-heard' && one.t === e.t && one.text === e.text)?.timing);
  }
  return lines.sort((a, b) => a.span[0] - b.span[0]);
}

const median = (values: number[]) => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
};
const most = (values: number[]) => Math.max(0, ...values);
const pct = (part: number, whole: number) => (whole ? `${Math.round((100 * part) / whole)}%` : '-');

/** Runs of quiet tenths inside [from, to) of track time, in seconds. */
function quietRuns(voice: boolean[], from: number, to: number): number[] {
  const runs: number[] = [];
  let run = 0;
  for (let i = Math.max(0, Math.floor(from * 10)); i < Math.min(voice.length, Math.ceil(to * 10)); i++) {
    if (!voice[i]) run += 1;
    else if (run) runs.push(run / 10), (run = 0);
  }
  if (run) runs.push(run / 10);
  return runs;
}

function check(id: string, reference: Record<string, [number, number][]>) {
  const pcm = readTrack(path.join(projectsDir, id, 'tracks', 'creator-mic.wav'));
  const log = findLog(id);
  const recording = log.find((e) => e.type === 'recording');
  const played = log.filter((e) => e.type === 'played' && e.atEpochMs).map((e) => e.atEpochMs! - e.t * 1000);
  // Track time = log time + this: the log's clock starts when the session opened, the track's when the studio began recording.
  const offset = recording?.startedAtEpochMs && played.length ? (median(played) - recording.startedAtEpochMs) / 1000 : 0;
  const lines = hisLines(log);
  const speech = reference[id];
  const seconds = pcm.length / 2 / LIVE_SAMPLE_RATE;
  // A quiet room: the ears' own test found his lines where they were (no line read more than 3 s past its words).
  const quietRoom = lines.every((line) => line.read[1] - line.read[0] - (line.span[1] - line.span[0]) < 3);
  console.log(`\n${id}: ${seconds.toFixed(0)} s of microphone, ${lines.length} lines of his in the log (track = log time + ${offset.toFixed(2)} s)${speech ? `, ${speech.reduce((sum, [a, b]) => sum + b - a, 0).toFixed(0)} s of reference speech` : ''}`);
  for (const [name, rule] of RULES) {
    const voice = voiced(pcm, rule);
    const tenths = (from: number, to: number) => voice.slice(Math.max(0, Math.floor((from + offset) * 10)), Math.ceil((to + offset) * 10));
    const runs = quietRuns(voice, 0, seconds);
    console.log(`  ${name}: voice ${pct(voice.filter(Boolean).length, voice.length)} of the time; quiet runs longest ${most(runs).toFixed(1)} s, median ${median(runs).toFixed(1)} s`);
    const missed = lines.filter((line) => !tenths(line.read[0] - 0.3, line.read[1] + 0.3).some(Boolean));
    let summary = `    his lines: voice found in ${lines.length - missed.length} of ${lines.length}`;
    if (quietRoom) {
      const inLines = lines.flatMap((line) => tenths(line.span[0], line.span[1]));
      const holes = lines.map((line) => most(quietRuns(voice, line.span[0] + offset, line.span[1] + offset)));
      summary += `, ${pct(inLines.filter(Boolean).length, inLines.length)} of their tenths voiced, longest quiet inside one ${most(holes).toFixed(1)} s (median ${median(holes).toFixed(1)})`;
    }
    console.log(summary + (missed.length ? `; none in: ${missed.map((line) => `"${line.text.slice(0, 30)}" (${line.at})`).join(', ')}` : ''));
    // --lines: each line's stretch, a tenth a letter (# voice, . quiet), the part where the line itself is in capitals.
    if (args.includes('--lines')) {
      for (const line of lines) {
        const from = Math.floor((line.read[0] - 0.3 + offset) * 10);
        const strip = voice.slice(Math.max(0, from), Math.ceil((line.read[1] + 0.3 + offset) * 10)).map((one, i) => {
          const t = (from + i) / 10 - offset;
          const inLine = t >= line.span[0] && t < line.span[1];
          return one ? (inLine ? '#' : '+') : inLine ? '_' : '.';
        });
        console.log(`      ${line.at.toFixed(1).padStart(6)} ${strip.join('').padEnd(40)} ${line.text.slice(0, 50)}`);
      }
    }
    if (speech?.length) {
      const inSpeech = speech.flatMap(([from, to]) => voice.slice(Math.floor(from * 10), Math.ceil(to * 10)));
      const holes = speech.map(([from, to]) => most(quietRuns(voice, from, to)));
      const outside: boolean[] = [];
      for (let i = 0; i < voice.length; i++) if (!speech.some(([from, to]) => i / 10 >= from - 0.3 && i / 10 < to + 0.3)) outside.push(voice[i]!);
      console.log(`    reference speech: ${pct(inSpeech.filter(Boolean).length, inSpeech.length)} of it voiced, longest quiet inside a stretch of it ${most(holes).toFixed(1)} s; away from it ${pct(outside.filter((one) => !one).length, outside.length)} called quiet`);
    }
    for (const stall of STALLS[id] ?? []) {
      const quiet = quietRuns(voice, stall.from + offset, stall.to + offset);
      // Away from his speech: outside the reference's stretches when there are some, or his lines' (each widened by 0.3 s).
      const his = speech?.length ? speech.map(([a, b]) => [a - offset, b - offset]) : lines.map((line) => line.span);
      let away = 0;
      let awayQuiet = 0;
      for (let t = stall.from; t < stall.to; t += 0.1) {
        if (his.some(([a, b]) => t >= a! - 0.3 && t <= b! + 0.3)) continue;
        away += 1;
        if (!voice[Math.floor((t + offset) * 10)]) awayQuiet += 1;
      }
      console.log(`    ${stall.name} (log ${stall.from}-${stall.to} s): quiet runs longest ${most(quiet).toFixed(1)} s, median ${median(quiet).toFixed(1)} s, ${quiet.filter((run) => run >= 2.2).length} of 2.2 s or more; ${pct(awayQuiet, away)} of the ${(away / 10).toFixed(0)} s away from his speech called quiet`);
    }
  }
}

const at = args.indexOf('--speech');
const reference = at >= 0 ? (JSON.parse(fs.readFileSync(args[at + 1]!, 'utf8')) as Record<string, [number, number][]>) : {};
// (The project ids: what is neither an option nor an option's value.)
const ids = args.filter((arg, i) => !arg.startsWith('--') && !['--speech', '--try'].includes(args[i - 1] ?? ''));
for (const id of ids.length ? ids : GAMES) check(id, reference);
