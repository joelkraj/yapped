// Raw microphone audio, a frame at a time, in any browser.
//
// Chrome can read frames straight off the capture device (MediaStreamTrackProcessor), which is what
// the studio was built on: it keeps the device's own timestamps, so lost audio shows up as a gap.
// Safari, and so every browser on an iPhone, has no such thing for audio. There the mic is tapped
// through a small audio worklet instead. That path has no device timestamps: frames are stamped by
// counting samples, so audio the phone drops cannot be seen and is not filled in.

export interface MicFrame {
  readonly sampleRate: number;
  readonly numberOfFrames: number;
  /** Capture time in microseconds. */
  readonly timestamp: number;
  copyTo(dest: Float32Array, options?: { planeIndex: number; format: 'f32-planar' }): void;
  close(): void;
}

export interface MicReader {
  read(): Promise<{ done: boolean; value?: MicFrame }>;
  cancel(): Promise<void>;
}

declare const MediaStreamTrackProcessor: (new (init: { track: MediaStreamTrack }) => { readable: ReadableStream<MicFrame> }) | undefined;

// Runs on the audio thread. It hands the mic over in pieces of a twentieth of a second.
const TAP = `
class MicTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.piece = new Float32Array(Math.round(sampleRate / 20));
    this.filled = 0;
  }
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (channel) {
      for (let i = 0; i < channel.length; i++) {
        this.piece[this.filled++] = channel[i];
        if (this.filled === this.piece.length) {
          this.port.postMessage(this.piece.slice());
          this.filled = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('mic-tap', MicTap);
`;

/** Start reading a mic track. The caller reads frames until `done`, and cancels when finished. */
export async function micReader(track: MediaStreamTrack): Promise<MicReader> {
  if (typeof MediaStreamTrackProcessor !== 'undefined') {
    const reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
    return { read: () => reader.read(), cancel: () => reader.cancel() };
  }
  if (typeof AudioWorkletNode === 'undefined') throw new Error('This browser cannot read the microphone. Use Chrome, or Safari 14.5 or later.');

  const context = new AudioContext();
  await context.resume();
  const module = URL.createObjectURL(new Blob([TAP], { type: 'application/javascript' }));
  try {
    await context.audioWorklet.addModule(module);
  } finally {
    URL.revokeObjectURL(module);
  }
  const source = context.createMediaStreamSource(new MediaStream([track]));
  const tap = new AudioWorkletNode(context, 'mic-tap', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1 });
  // The tap only runs while it leads somewhere, so it is wired to the output through silence.
  const mute = context.createGain();
  mute.gain.value = 0;
  source.connect(tap).connect(mute).connect(context.destination);

  const waiting: Float32Array[] = [];
  let wake: (() => void) | null = null;
  let ended = false;
  let sent = 0;
  tap.port.onmessage = (event: MessageEvent<Float32Array>) => {
    waiting.push(event.data);
    wake?.();
  };
  const end = () => {
    ended = true;
    wake?.();
  };
  track.addEventListener('ended', end);

  return {
    async read() {
      while (!waiting.length && !ended) {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        wake = null;
      }
      const samples = waiting.shift();
      if (!samples) return { done: true };
      const timestamp = Math.round((sent / context.sampleRate) * 1e6);
      sent += samples.length;
      return {
        done: false,
        value: { sampleRate: context.sampleRate, numberOfFrames: samples.length, timestamp, copyTo: (dest) => dest.set(samples), close: () => undefined },
      };
    },
    async cancel() {
      track.removeEventListener('ended', end);
      end();
      tap.port.onmessage = null;
      source.disconnect();
      tap.disconnect();
      await context.close().catch(() => undefined);
    },
  };
}
