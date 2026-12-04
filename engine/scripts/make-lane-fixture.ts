// Turns one real recorded session into a replay script for the recording tests (engine/test/fixtures):
// what the live socket told the recording, in order and on its real clock, without any of the audio.
// The events come from the project's events/session.jsonl (they are exactly what was noted); the
// playback acknowledgements (played, played again, held, interrupted) and when each reply's sound began
// to arrive come from the connection's live log. Reply audio is not copied: the test makes its own
// from each reply's length, so the fixture stays small and holds no voice.
// Only reads its inputs.
// Usage: tsx scripts/make-lane-fixture.ts <projectDir> <liveLog.jsonl> <out.json>
import fs from 'node:fs';
import path from 'node:path';

const [projectDir, liveLog, out] = process.argv.slice(2);
if (!projectDir || !liveLog || !out) throw new Error('usage: make-lane-fixture <projectDir> <liveLog.jsonl> <out.json>');

type Line = Record<string, unknown> & { t: number; type?: string; from?: string };
const read = (file: string) =>
  fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as Line);

const session = read(path.join(projectDir, 'events', 'session.jsonl'));
const log = read(liveLog);
const recording = log.find((line) => line.from === 'creator' && line.type === 'recording');
if (!recording) throw new Error('the live log has no recording command');
const startEpoch = recording.startedAtEpochMs as number;

// The live log's t is seconds since the connection opened. Find that instant from the played acks,
// which carry both clocks (an ack is sent as its sound is scheduled, a moment before it plays).
const offsets = log.filter((line) => line.from === 'creator' && line.type === 'played' && line.again !== true).map((line) => (line.atEpochMs as number) - line.t * 1000);
offsets.sort((a, b) => a - b);
const logEpoch = Math.round(offsets[Math.floor(offsets.length / 2)]! - 150);
const atLog = (t: number) => logEpoch + Math.round(t * 1000);

const notes = session.filter((line) => line.type !== 'cohost-reply' && line.type !== 'reader-line').map(({ t, ...entry }) => ({ at: startEpoch + Math.round(t * 1000), entry }));
const placed = new Map(session.filter((line) => line.type === 'cohost-reply' || line.type === 'reader-line').map((line) => [line.reply as number, line]));

// Sentence pieces, as a writer hands them over one at a time. They join back into exactly the text.
const pieces = (text: string) => text.split(/(?<=[.?!])/).filter((piece) => piece.length > 0);

const replies: { reply: number; from: number; samples: number; text: string[] }[] = [];
for (let i = 0; i < log.length; i++) {
  const line = log[i]!;
  if (line.type !== 'cohost-start') continue;
  const reply = line.reply as number;
  const said = (log.slice(i + 1).find((next) => next.type === 'cohost-said')?.text as string | undefined) ?? '';
  const record = placed.get(reply);
  // A reply heard to its end is as long as its line in the recording. One cut off was longer than what
  // was heard; one never played is as long as its words would take.
  const heardSec = record ? (record.durationSec as number) : 0;
  const wholeSec = record && record.cut !== true ? heardSec : Math.max(heardSec + 1.5, said.length * 0.065);
  const text = record && record.cut !== true ? (record.text as string) : `${(record?.text as string | undefined) ?? ''} ${said}`.trim();
  replies.push({ reply, from: atLog(line.t), samples: Math.round(wholeSec * 24000), text: pieces(text) });
}
// The reader's lines are recorded by the engine when it sends them (played 80 ms later).
for (const [reply, record] of placed) {
  if (reply >= 0) continue;
  const at = startEpoch + Math.round(record.t * 1000) - 80;
  replies.push({ reply, from: at, samples: Math.round((record.durationSec as number) * 24000), text: [record.text as string] });
}

const acks = log
  .filter((line) => line.from === 'creator' && (line.type === 'played' || line.type === 'held' || line.type === 'interrupted'))
  .map((line) =>
    line.type === 'played'
      ? { at: atLog(line.t), op: 'played', reply: line.reply, atEpochMs: line.atEpochMs, ...(line.again === true ? { again: true } : {}) }
      : line.type === 'held'
        ? { at: atLog(line.t), op: 'held', reply: line.reply }
        : { at: atLog(line.t), op: 'cut', reply: line.reply, heardMs: line.playedMs },
  );

// What the old recording made of it, to check a replay against.
const voiceFile = path.join(projectDir, 'tracks', 'cohost-voice.wav');
const recorded = {
  lines: session.length,
  cohostReplies: session.filter((line) => line.type === 'cohost-reply').length,
  readerLines: session.filter((line) => line.type === 'reader-line').length,
  cut: session.filter((line) => line.cut === true).length,
  voiceBytes: fs.existsSync(voiceFile) ? fs.statSync(voiceFile).size - 44 : null,
};

const fixture = {
  source: `${path.basename(projectDir)} (events/session.jsonl) and _live-logs/${path.basename(liveLog)} (acks), made by scripts/make-lane-fixture.ts`,
  startEpoch,
  attachAt: atLog(recording.t),
  recorded,
  notes,
  replies,
  acks,
};
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(fixture) + '\n');
console.log(`${notes.length} events, ${replies.length} replies, ${acks.length} acks -> ${out}`);
