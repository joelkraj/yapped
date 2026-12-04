// A live connection recording into a lane until something kills it. The recording tests start this,
// wait until a few chunks are sealed, and kill it in the middle of writing, as an engine crash would.
// Usage: node --import tsx lane-writer-child.ts <projectDir> <sessionStartEpochMs>
import { LIVE_SAMPLE_RATE } from '@yapped/shared';
import { LiveRecording } from '../../src/live/recording.js';
import { voice } from './lane-voice.js';

const [dir, startArg] = process.argv.slice(2);
const start = Number(startArg);
const recording = new LiveRecording({ chunkSeconds: 0.5, flushMs: 40, checkpointMs: 150 });
recording.attach(dir!, start, 'killed-connection');
process.stdout.write('attached\n');

// Two-second replies, one after another on the session clock, each arriving twenty times faster than it plays.
const samples = 2 * LIVE_SAMPLE_RATE;
const frame = LIVE_SAMPLE_RATE / 10;
for (let reply = 1; ; reply++) {
  const pcm = voice(reply, samples);
  recording.note({ type: 'cohost-start', reply });
  recording.replyText(reply, `Line ${reply}.`);
  recording.played(reply, start + (reply - 1) * 2000);
  for (let at = 0; at < samples; at += frame) {
    recording.replyAudio(reply, pcm.subarray(at * 2, (at + frame) * 2));
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  // All of it has arrived, as the cohost's done says in a live session.
  recording.replyDone(reply);
}
