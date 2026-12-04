import { LIVE_SAMPLE_RATE } from '@yapped/shared';

/**
 * A stand-in for a reply's voice: a tone of its own with some grit, so no two replies have the same
 * samples and a misplaced or mixed-up piece shows in a byte comparison. `level` near full scale makes
 * overlapping voices clip, which is where the order of mixing matters.
 */
export function voice(reply: number, samples: number, level = 9000): Buffer {
  const pcm = Buffer.alloc(samples * 2);
  const hz = 110 + (Math.abs(reply) % 40) * 13;
  let seed = (Math.abs(reply) * 2654435761) >>> 0;
  for (let i = 0; i < samples; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const value = Math.round(level * Math.sin((2 * Math.PI * hz * i) / LIVE_SAMPLE_RATE)) + ((seed >>> 22) - 512);
    pcm.writeInt16LE(Math.max(-32768, Math.min(32767, value)), i * 2);
  }
  return pcm;
}
