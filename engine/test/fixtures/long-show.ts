import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ffmpeg } from '../../src/ffmpeg.js';

/**
 * A long show built from a real recorded game, for testing the long edit without recording one.
 *
 * Every line comes from the 27 November $20 mystery draft (mystery-b94d-session.jsonl): a challenge
 * segment is that game played again, every line as it was, moved to where the segment starts; a
 * conversation or chat segment is its talk alone (no game lines), round and round until the segment is
 * full; a break has nobody speaking. Lines are composed as live/compose.ts writes them: each tagged with
 * its segment and its lane, with the connection's own seq, and the show's id on a lifespan line. The
 * transcript (events/words.json) is made from the same lines, each word a third of a second, so nothing
 * needs transcribing. With `media`, it also makes the source tracks the renderer reads: a small test
 * camera, and a tone for each voice (cheap to make, hours long).
 *
 * It is synthetic: it shows that the edit indexes, chooses, chapters and cuts a long show correctly, never
 * that the show is any good.
 */

const here = path.dirname(fileURLToPath(import.meta.url));

interface Line {
  t: number;
  type: string;
  text?: string;
  durationSec?: number;
  [key: string]: unknown;
}

export interface ShowSegmentPlan {
  id: string;
  kind: 'challenge' | 'conversation' | 'chat' | 'break';
  title: string;
  minutes: number;
  participation?: string;
}

export interface LongShow {
  dir: string;
  sessionId: string;
  showId: string;
  durationSec: number;
  /** Where each segment starts on the session clock. */
  starts: Record<string, number>;
}

const game = (): Line[] =>
  fs
    .readFileSync(path.join(here, 'mystery-b94d-session.jsonl'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Line);

const words = (text: string, from: number, speaker: 'creator' | 'cohost', durationSec?: number) => {
  const parts = text.split(/\s+/).filter(Boolean);
  const step = durationSec ? Math.max(0.12, durationSec / parts.length) : 0.33;
  return parts.map((word, i) => ({ text: word, startSec: Math.round((from + i * step) * 1000) / 1000, endSec: Math.round((from + i * step + step * 0.9) * 1000) / 1000, speaker }));
};

/**
 * When the show went on: the time its session id names (the engine names a session by its local start
 * time), or a fixed morning for an id that names none. Today and the learning view only count a show that
 * has begun.
 */
export function showBegunAt(sessionId: string): number {
  const m = /^(\d{4})-(\d\d)-(\d\d)-(\d\d)-(\d\d)-(\d\d)-/.exec(sessionId);
  return m ? new Date(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!).getTime() : Date.parse('2026-12-04T10:00:00.000Z');
}

/**
 * The session id `long-edit.ts --make-show` gives a synthetic show of `hours`: one the engine would make
 * (six hex digits after the time), so Today and the learning view do not pass it by. The digits are 'a1'
 * and the show's length in whole minutes, so two lengths never share an id (a folder already there is
 * reused as it is): 3 hours is ...-a10180, 1.25 hours ...-a10075. A length that is not whole minutes, or
 * is 10 000 minutes or more, is refused rather than rounded onto another length's id.
 */
export function longShowSessionId(hours: number): string {
  const minutes = hours * 60;
  if (!Number.isFinite(minutes) || minutes <= 0 || Math.abs(minutes - Math.round(minutes)) > 1e-9 || Math.round(minutes) >= 10_000) {
    throw new Error(`--hours ${hours} is not a whole number of minutes between 1 and 9999.`);
  }
  return `2026-12-04-20-00-00-a1${String(Math.round(minutes)).padStart(4, '0')}`;
}

/** Write a long show's project into `projectsDir/<sessionId>`, and its rundown into `projectsDir/_shows/<showId>`. */
export async function makeLongShow(projectsDir: string, opts: { sessionId: string; showId: string; segments: ShowSegmentPlan[]; media?: boolean }): Promise<LongShow> {
  const dir = path.join(projectsDir, opts.sessionId);
  for (const sub of ['tracks', 'events', 'edits']) await fsp.mkdir(path.join(dir, sub), { recursive: true });
  const source = game();
  const talk = source.filter((line) => (line.type === 'you-text' && (line.text ?? '').split(' ').length > 1) || line.type === 'cohost-reply');
  const span = talk.at(-1)!.t - talk[0]!.t + 8;
  const lines: string[] = [];
  const said: ReturnType<typeof words> = [];
  const starts: Record<string, number> = {};
  let at = 0;
  for (const [n, segment] of opts.segments.entries()) {
    const lane = `lane-${n + 1}`;
    let seq = 0;
    starts[segment.id] = at;
    const end = at + segment.minutes * 60;
    const put = (line: Line) => lines.push(JSON.stringify({ ...line, t: Math.round(line.t * 1000) / 1000, seq: ++seq, lane, segment: segment.id }));
    put({ t: at + 0.5, type: 'lifespan', kind: 'production', show: opts.showId });
    put({ t: at + 0.6, type: 'show', segmentId: segment.id });
    const say = (line: Line, t: number) => {
      if (line.type === 'you-text') said.push(...words(line.text!, t, 'creator'));
      else if (line.type === 'cohost-reply') said.push(...words(line.text!, t, 'cohost', line.durationSec));
      put({ ...line, t });
    };
    if (segment.kind === 'challenge') {
      // The game as it was played, from the segment's start.
      for (const line of source) if (at + 2 + line.t < end) say(line, at + 2 + line.t);
      // And talk after it, to fill the segment.
      for (let loop = at + 2 + source.at(-1)!.t + 10; loop + span < end; loop += span) for (const line of talk) say(line, loop + line.t - talk[0]!.t);
    } else if (segment.kind !== 'break') {
      for (let loop = at + 3; loop < end - 5; loop += span) for (const line of talk) if (loop + line.t - talk[0]!.t < end - 5) say(line, loop + line.t - talk[0]!.t);
    }
    at = end;
  }
  const durationSec = at;
  const begunAt = showBegunAt(opts.sessionId);
  // Sorted, as compose writes them.
  lines.sort((a, b) => (JSON.parse(a) as Line).t - (JSON.parse(b) as Line).t);
  await fsp.writeFile(path.join(dir, 'events', 'session.jsonl'), `${lines.join('\n')}\n`);
  said.sort((a, b) => a.startSec - b.startSec);
  await fsp.writeFile(path.join(dir, 'events', 'words.json'), JSON.stringify(said));
  await fsp.writeFile(path.join(dir, 'session.json'), JSON.stringify({ channel: 'main', creator: 'Joel', persona: 'gremlin', show: opts.showId }));
  const tracks: { id: string; kind: string; file: string; offsetSec: number; durationSec: number; sampleRate?: number }[] = [
    { id: 'creator-mic', kind: 'audio', file: 'tracks/creator-mic.wav', offsetSec: 0, durationSec, sampleRate: 8000 },
    { id: 'cohost-voice', kind: 'audio', file: 'tracks/cohost-voice.wav', offsetSec: 0, durationSec, sampleRate: 8000 },
  ];
  if (opts.media) {
    tracks.unshift({ id: 'creator-cam', kind: 'video', file: 'tracks/creator-cam.mp4', offsetSec: 0, durationSec });
    const d = durationSec.toFixed(0);
    await ffmpeg(['-f', 'lavfi', '-i', `testsrc2=size=320x180:rate=5:duration=${d}`, '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '50', '-pix_fmt', 'yuv420p', path.join(dir, 'tracks', 'creator-cam.mp4')]);
    await ffmpeg(['-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=8000:duration=${d}`, '-ac', '1', path.join(dir, 'tracks', 'creator-mic.wav')]);
    await ffmpeg(['-f', 'lavfi', '-i', `sine=frequency=660:sample_rate=8000:duration=${d}`, '-ac', '1', path.join(dir, 'tracks', 'cohost-voice.wav')]);
  } else {
    await fsp.writeFile(path.join(dir, 'tracks', 'creator-mic.wav'), 'mic');
    await fsp.writeFile(path.join(dir, 'tracks', 'cohost-voice.wav'), 'voice');
  }
  await fsp.writeFile(path.join(dir, 'timeline.json'), JSON.stringify({ version: 1, sessionId: opts.sessionId, createdAt: new Date(begunAt).toISOString(), durationSec, tracks, events: 'events/session.jsonl' }, null, 2));
  const showDir = path.join(projectsDir, '_shows', opts.showId);
  await fsp.mkdir(showDir, { recursive: true });
  await fsp.writeFile(
    path.join(showDir, 'show.json'),
    JSON.stringify({
      v: 1,
      // Made a quarter of an hour before it went on, and ended when the recording did, as a real show is.
      createdAt: begunAt - 15 * 60_000,
      begunAt,
      endedAt: begunAt + Math.round(durationSec * 1000),
      rehearsal: false,
      rundown: { v: 1, showId: opts.showId, title: 'Sunday long show', segments: opts.segments.map((s) => ({ id: s.id, kind: s.kind, title: s.title, participation: s.participation ?? 'active', scene: s.kind })) },
      progress: Object.fromEntries(opts.segments.map((s) => [s.id, { status: 'done' }])),
    }),
  );
  return { dir, sessionId: opts.sessionId, showId: opts.showId, durationSec, starts };
}
