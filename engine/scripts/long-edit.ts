/**
 * The long edit of one recording, by hand: its index, the archive's chapters, the segments that stand on
 * their own, the review queue, and (if asked) one segment rendered with its chapters inside.
 *
 *   npx tsx scripts/long-edit.ts <session id>                       index, chapters, segments and queue
 *   npx tsx scripts/long-edit.ts <session id> --render <segment>    and render that segment, then check it
 *   npx tsx scripts/long-edit.ts --make-show --hours 3 [--media]    first write a synthetic long show (see
 *                                                                   test/fixtures/long-show.ts) and use it
 *
 * It reads YAPPED_PROJECTS like the engine. It never reads windows with a model: the windows' earlier
 * choices are used where there are any, and a recording with none has no moments (which the queue says).
 * Run it on a copy, never on Joel's projects folder: it writes `production/long/` into the project.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Timeline } from '@yapped/shared';

const arg = (name: string) => {
  const at = process.argv.indexOf(`--${name}`);
  return at > -1 ? process.argv[at + 1] : undefined;
};
const has = (name: string) => process.argv.includes(`--${name}`);

const { projectsDir } = await import('../src/config.js');
const { longOutputs, reviewQueue, writeQueue, LONG_DIR } = await import('../src/editing/long.js');
const { renderSegment, clock } = await import('../src/editing/long-segments.js');
const { ffmpeg, probe } = await import('../src/ffmpeg.js');

let sessionId = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : undefined;
if (has('make-show')) {
  // A synthetic show written into Joel's own projects folder would be listed as a real session. So it is
  // written only where YAPPED_PROJECTS points, and never into the repository's projects folder.
  const { repoRoot } = await import('../src/config.js');
  if (!process.env.YAPPED_PROJECTS || path.resolve(projectsDir) === path.resolve(repoRoot, 'projects')) {
    console.error('--make-show writes a synthetic session: set YAPPED_PROJECTS to a scratch folder (not the projects folder) first.');
    process.exit(1);
  }
  const { makeLongShow } = await import('../test/fixtures/long-show.js');
  const hours = Number(arg('hours') ?? '3');
  const minutes = hours * 60;
  // The shape of a Sunday show: talk, a challenge, chat, a break, a rematch, a long conversation, goodbye.
  const shape = [
    { id: 'open', kind: 'conversation' as const, title: 'Hello and what happened this week', share: 0.11 },
    { id: 'draft-1', kind: 'challenge' as const, title: 'The $20 mystery draft', share: 0.14 },
    { id: 'break-1', kind: 'break' as const, title: 'Break', share: 0.06 },
    { id: 'chat-1', kind: 'chat' as const, title: 'Reading chat', share: 0.17 },
    { id: 'draft-2', kind: 'challenge' as const, title: 'The rematch', share: 0.14 },
    { id: 'talk', kind: 'conversation' as const, title: 'Is the AI a sore loser', share: 0.27 },
    { id: 'close', kind: 'conversation' as const, title: 'Goodbye', share: 0.11 },
  ];
  // A session id the engine would make (six hex digits after the time), or Today and the learning view
  // pass it by: 'a1' and the hours, so a 3-hour show is ...-a10030 and a 1.5-hour one ...-a10015.
  sessionId = `2026-12-04-20-00-00-a1${String(Math.round(hours * 10)).padStart(4, '0')}`;
  if (fs.existsSync(path.join(projectsDir, sessionId))) console.log(`${sessionId} is already there; using it as it is.`);
  else {
    console.log(`Writing a synthetic ${hours}-hour show into ${projectsDir}${has('media') ? ', with test media' : ''}`);
    await makeLongShow(projectsDir, { sessionId, showId: `sunday-${String(hours).replace('.', '')}h`, segments: shape.map(({ share, ...s }) => ({ ...s, minutes: Math.round(minutes * share) })), media: has('media') });
  }
}
if (!sessionId) throw new Error('Name a session, or --make-show.');
const projectDir = path.join(projectsDir, sessionId);
const timeline = JSON.parse(await fsp.readFile(path.join(projectDir, 'timeline.json'), 'utf8')) as Timeline;

const started = Date.now();
const out = await longOutputs({ projectDir, timeline });
const built = new Map<string, { editId: string }>();
const segmentVideos = new Map<string, string>();
console.log(`\n${out.index.title} (${out.index.showId ?? 'not a show'}), ${clock(timeline.durationSec)}: ${out.index.segments.length} segments, ${out.index.segments.reduce((n, s) => n + s.windows.length, 0)} windows (${out.index.config.windowSec} s, overlapping by ${out.index.config.overlapSec} s), indexed in ${Date.now() - started} ms`);
for (const segment of out.segments) console.log(`  ${segment.selected ? 'OFFERED' : '       '} ${segment.id.padEnd(22)} ${clock(segment.startSec).padStart(8)}  ${clock(segment.durationSec).padStart(8)}  ${segment.reasons.join('; ')}`);
console.log(`\nArchive chapters (${path.join(projectDir, LONG_DIR, 'chapters.txt')}):\n${await fsp.readFile(path.join(projectDir, LONG_DIR, 'chapters.txt'), 'utf8')}`);

const which = arg('render');
if (which) {
  const segment = out.segments.find((s) => s.segmentId === which || s.id === which);
  if (!segment) throw new Error(`No segment ${which}.`);
  if (!segment.selected) console.log(`(${segment.id} is not offered: ${segment.reasons.join('; ')}. Rendering it anyway, as asked.)`);
  const outDir = path.join(projectDir, LONG_DIR, 'segments', segment.segmentId);
  const t0 = Date.now();
  const made = await renderSegment({ projectDir, timeline, candidate: segment, outDir, log: console.log });
  console.log(`Rendered in ${Math.round((Date.now() - t0) / 1000)} s: ${made.file}`);
  segmentVideos.set(segment.id, path.relative(projectDir, made.file).split(path.sep).join('/'));
  // What the file says about itself: its length, its streams and the chapters inside it.
  const probed = await probe(made.file);
  const { run } = await import('../src/ffmpeg.js');
  const chapters = JSON.parse((await run('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_chapters', made.file])).stdout.toString()) as { chapters: { start_time: string; tags?: { title?: string } }[] };
  console.log(`ffprobe: ${probed.durationSec.toFixed(2)} s (planned ${segment.durationSec.toFixed(2)} s); streams ${probed.streams.map((s) => `${s.codec_type}/${s.codec_name}${s.width ? ` ${s.width}x${s.height}` : ''}`).join(', ')}`);
  console.log(`chapters inside the file: ${chapters.chapters.map((c) => `${clock(Number(c.start_time))} ${c.tags?.title}`).join(' | ')}`);
  // A frame at the start and one at the second chapter, to look at.
  const frames = [0.5, Number(chapters.chapters[1]?.start_time ?? segment.durationSec / 2) + 1];
  for (const [i, at] of frames.entries()) {
    const png = path.join(outDir, `frame-${i + 1}.png`);
    await ffmpeg(['-ss', at.toFixed(2), '-i', made.file, '-frames:v', '1', png]);
    console.log(`frame at ${at.toFixed(1)} s: ${png}`);
  }
  await fsp.writeFile(path.join(outDir, 'check.json'), JSON.stringify({ file: made.file, durationSec: probed.durationSec, planned: segment.durationSec, streams: probed.streams.map((s) => ({ type: s.codec_type, codec: s.codec_name, width: s.width, height: s.height })), chapters: chapters.chapters.map((c) => ({ at: Number(c.start_time), title: c.tags?.title })), renderSec: Math.round((Date.now() - t0) / 1000) }, null, 2));
}

const queue = reviewQueue({ projectDir, index: out.index, events: out.events, editorial: out.editorial, candidates: out.candidates, segments: out.segments, built, segmentVideos });
await writeQueue(projectDir, queue);
console.log(`\nReview queue (${path.join(projectDir, LONG_DIR, 'queue.json')}): ${queue.counts.proposed} Shorts proposed, ${queue.counts.alternatives} alternatives, ${queue.counts.belowBar} below the bar, ${queue.counts.segments} segments offered.${queue.nothing ? `\n${queue.nothing}` : ''}`);
