import { captionGate } from './heard-captions';
import { holdStep, holdsReply, type Held } from './hold';
import { voiceChunkStart } from './voice-clock';
import type { GameAction, LiveCommand, LiveEvent } from '@yapped/shared';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';
import { engineSocketUrl } from './engine';

import { micReader, type MicReader } from './mic';
import { productionParams, publishLiveEvent, setLiveCommand } from './production/bus';

export type SavedRecording = Extract<LiveEvent, { type: 'saved' }>;

const BLOCK = LIVE_SAMPLE_RATE / 10; // send the mic in 100 ms pieces
const LEVEL_WINDOW = LIVE_SAMPLE_RATE / 50; // measure mic loudness every 20 ms

/** Where the talk-over slider starts: 0 is hardest to cut the cohost off, 100 is easiest. */
export const DEFAULT_TALK_OVER_EASE = 88;

/**
 * Turn the slider into the two things that decide a cut-off: how loud the
 * mic must be to count as speech, and how long the creator has to keep
 * talking over the cohost before it gives way. At 0 that is a second of a
 * clearly raised voice; at 100, about a third of a second of speech.
 *
 * It is never a single sound. A person who is talking does not stop dead
 * because the other one said "mm", scoffed, laughed or coughed, and a cohost
 * that does feels like a machine: it used to take a tenth of a second of
 * almost any noise, and in one two-minute game that cut it off five times,
 * twice before it had said a word.
 */
function talkOverSettings(ease: number) {
  const t = Math.max(0, Math.min(100, ease)) / 100;
  return {
    /** Mic loudness (0 to 1) below this never counts as the creator speaking. */
    minLevel: 0.06 - t * 0.04,
    /** How long the creator must keep talking over a reply that is already audible, in ms. */
    holdMs: Math.round(1000 - t * 700),
  };
}
/** A breath between words is not the end of what the creator is saying. A pause longer than this is. */
const BREATH_MS = 240;
/** A reply has to have been audible this long before talking counts as talking over it (seconds). */
const AUDIBLE_AFTER = 0.15;
/** A reply that is cut off dies away over this long, the way a voice does, instead of stopping on a click. */
const FADE_MS = 90;

export interface LiveHandle {
  /** False when the mic could not be opened; typed lines still work. */
  micOn: boolean;
  sendText(text: string): void;
  /** Make a game move by hand. */
  sendGame(action: GameAction): void;
  /** Change how easily talking cuts the cohost off (0 hardest, 100 easiest). Takes effect at once. */
  setTalkOverEase(ease: number): void;
  /** End the session and wait for the engine to write its recording. Resolves to where it went, or null if nothing was saved. */
  finish(): Promise<SavedRecording | null>;
  /** Change how fast the producer moves the game along (1 slowest, 100 fastest). Takes effect at once. */
  setPace(value: number): void;
  /** Send any other command to the engine (direction, mutes, markers...). */
  command(command: LiveCommand): void;
  stop(): void;
}

/**
 * Open a live conversation with the cohost. Mic audio goes up as 16-bit PCM,
 * cohost speech comes back the same way and is played as it arrives.
 *
 * Talking over the cohost cuts it off. The voice service sends a whole reply
 * within a second or so and we queue it for playback, so the cut has to
 * happen here: the mic level is watched locally and playback is dropped
 * once the creator has spoken loudly enough for long enough. How loud and
 * how long is the creator's own setting (the talk-over slider). The
 * service's "creator started talking" signal arrived up to a second late in
 * testing, so it only cuts playback when there is no mic to watch.
 */
export async function startLive(
  personaId: string,
  setup: string,
  deckId: string,
  settings: { model: string; voice: string; pace: number; name: string; reads: string; /** How Who Am I is played: 'turns' (a card at a time) or 'together' (a card on each head). */ who?: string; channel: string; /** Where the cohost hears the stream's chat from: 'restream', or '' for nowhere. */ chat?: string; /** Whether the cohost makes small sounds ("mm", a short laugh) while the creator talks. */ murmurs?: boolean; /** The camera's video, when the cohost may see the creator: a still of it is sent every few seconds. */ sees?: MediaStreamTrack | null; recording: { sessionId: string; startedAtEpochMs: number } | null },
  mic: MediaStream | null,
  onEvent: (event: LiveEvent) => void,
  onClose: () => void,
): Promise<LiveHandle> {
  const ws = new WebSocket(await engineSocketUrl('/ws/live', { persona: personaId, setup, deck: deckId, model: settings.model, voice: settings.voice, pace: String(settings.pace), name: settings.name, reads: settings.reads, ...(settings.who ? { who: settings.who } : {}), channel: settings.channel, ...(settings.chat?.trim() ? { chat: settings.chat.trim() } : {}), ...(settings.sees ? { sees: 'on' } : {}), ...(settings.murmurs ? { murmurs: 'on' } : {}), ...(new URLSearchParams(location.search).has('livetest') ? { memory: 'off' } : {}), ...productionParams() }));
  ws.binaryType = 'arraybuffer';

  const player = new AudioContext({ sampleRate: LIVE_SAMPLE_RATE });
  const playing = new Set<AudioBufferSourceNode>();
  let nextStart = 0;
  let chunkGaps = { count: 0, totalGapMs: 0, maxGapMs: 0 };
  const reportGaps = () => {
    if (chunkGaps.count) send({ type: 'playback-gaps', reply: currentReply, ...chunkGaps });
    chunkGaps = { count: 0, totalGapMs: 0, maxGapMs: 0 };
  };
  let replyStart: number | null = null; // when the current reply began playing, on the player's clock
  let currentReply = 0; // the engine's number for the reply now arriving
  let onSaved: ((saved: SavedRecording | null) => void) | null = null;
  // The cohost's voice goes through a volume control of its own, so a reply can be faded out.
  let voice = player.createGain();
  voice.connect(player.destination);
  const flushPlayback = (fadeMs = 0) => {
    const nodes = [...playing];
    playing.clear();
    nextStart = 0;
    if (!nodes.length) return;
    if (fadeMs <= 0) {
      for (const node of nodes) node.stop();
      return;
    }
    // What is playing fades on the old control; anything that starts now goes through a fresh one.
    const old = voice;
    old.gain.setValueAtTime(1, player.currentTime);
    old.gain.linearRampToValueAtTime(0.0001, player.currentTime + fadeMs / 1000);
    voice = player.createGain();
    voice.connect(player.destination);
    setTimeout(() => {
      for (const node of nodes) {
        try {
          node.stop();
        } catch {
          // It had already finished.
        }
      }
      old.disconnect();
    }, fadeMs + 40);
  };
  /** Cut the cohost off and tell the engine how much of the reply was actually heard. */
  const interrupt = () => {
    if (held && ws.readyState === WebSocket.OPEN) {
      // It was waiting to start again and will not: what was heard of it is what was heard before it stopped.
      ws.send(JSON.stringify({ type: 'interrupted', reply: currentReply, playedMs: heldAfterMs } satisfies LiveCommand));
    } else if (playing.size > 0 && replyStart !== null && ws.readyState === WebSocket.OPEN) {
      const command: LiveCommand = { type: 'interrupted', reply: currentReply, playedMs: Math.max(0, Math.round((player.currentTime - replyStart) * 1000)) };
      ws.send(JSON.stringify(command));
    }
    held = null;
    flushPlayback(FADE_MS);
    muted = true;
    captions.cut();
  };
  // A reply talked over as it starts is stopped and kept, to start again when the creator has
  // finished (see hold.ts). Everything of the reply that has arrived is kept for that.
  let replySound: ArrayBuffer[] = [];
  let held: Held | null = null;
  let heldBefore = false; // this reply has been held once already
  let heldAfterMs = 0; // how much of it had sounded when it was stopped
  let again = false; // the next sound played is the reply starting again
  const hold = () => {
    heldAfterMs = replyStart === null ? 0 : Math.max(0, Math.round((player.currentTime - replyStart) * 1000));
    heldBefore = true;
    held = { talkMs: 0, quietMs: 0 };
    flushPlayback(FADE_MS);
    replyStart = null;
    send({ type: 'held', reply: currentReply });
  };
  const resume = () => {
    held = null;
    again = true;
    for (const piece of replySound) play(piece);
  };
  // After an interruption, whatever is left of the old reply is thrown away
  // until the engine says a new reply has started.
  let muted = false;
  // A reply is being said from its start to its end, whether or not a piece of it is in the player at
  // this instant. (Going by the player alone, one late piece reset the count of how long the creator
  // had been talking over it.)
  let replyOpen = false;
  const play = (data: ArrayBuffer) => {
    const pcm = new Int16Array(data, 0, data.byteLength >> 1);
    if (pcm.length === 0 || muted) return;
    const buffer = player.createBuffer(1, pcm.length, LIVE_SAMPLE_RATE);
    const out = buffer.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) out[i] = pcm[i]! / 32768;
    const node = player.createBufferSource();
    node.buffer = buffer;
    node.connect(voice);
    const { start, gapMs } = voiceChunkStart(player.currentTime, nextStart, replyStart === null);
    nextStart = start;
    if (gapMs) {
      chunkGaps.count++;
      chunkGaps.totalGapMs += gapMs;
      chunkGaps.maxGapMs = Math.max(chunkGaps.maxGapMs, gapMs);
    }
    if (replyStart === null) {
      replyStart = nextStart;
      // Tell the engine the moment this reply is heard, so a recording can place it exactly.
      send({ type: 'played', reply: currentReply, atEpochMs: Math.round(Date.now() + (nextStart - player.currentTime + (player.outputLatency || 0)) * 1000), ...(again ? { again: true } : {}) });
      again = false;
    }
    node.start(nextStart);
    nextStart += buffer.duration;
    playing.add(node);
    node.onended = () => playing.delete(node);
  };

  /** The reader's line. It is not the cohost, so talking over it does not cut it off. */
  // (Also the cohost's small sounds while the creator talks: quieter, and like the reader not something talking cuts off.)
  const playReader = (base64: string, level = 1) => {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const pcm = new Int16Array(bytes.buffer, 0, bytes.byteLength >> 1);
    if (pcm.length === 0) return;
    const buffer = player.createBuffer(1, pcm.length, LIVE_SAMPLE_RATE);
    const out = buffer.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) out[i] = pcm[i]! / 32768;
    const node = player.createBufferSource();
    node.buffer = buffer;
    if (level === 1) node.connect(player.destination);
    else {
      const quiet = player.createGain();
      quiet.gain.value = level;
      node.connect(quiet).connect(player.destination);
    }
    node.start();
  };
  /** Each producer ruling has its own short audio signature, made here so no sound files are needed. */
  const playGameSound = (name: Extract<LiveEvent, { type: 'sound' }>['name']) => {
    const at = player.currentTime + 0.02;
    const notes: [number, number][] = name === 'sale'
      ? [[1975, 0], [2637, 0.09]]
      : name === 'lock'
        ? [[880, 0]]
        : name === 'reveal'
          ? [[659, 0], [523, 0.12]]
          : [[1047, 0], [1319, 0.08], [1568, 0.16]];
    const life = name === 'lock' ? 0.12 : name === 'reveal' ? 0.28 : 0.45;
    for (const [freq, delay] of notes) {
      const tone = player.createOscillator();
      const level = player.createGain();
      tone.type = name === 'lock' ? 'square' : name === 'reveal' ? 'sine' : 'triangle';
      tone.frequency.value = freq;
      level.gain.setValueAtTime(0.0001, at + delay);
      level.gain.exponentialRampToValueAtTime(name === 'lock' ? 0.12 : name === 'reveal' ? 0.16 : 0.22, at + delay + 0.008);
      level.gain.exponentialRampToValueAtTime(0.0001, at + delay + life);
      tone.connect(level).connect(player.destination);
      tone.start(at + delay);
      tone.stop(at + delay + life + 0.05);
    }
  };

  const send = (command: LiveCommand) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(command));
  };

  let talkOver = talkOverSettings(DEFAULT_TALK_OVER_EASE);
  let localEars = false; // the mic is being watched here for talk-over
  let immuneUntil = 0; // until then, talking does not cut the cohost off (it is cutting in on purpose)
  let heardCreator = false; // the voice service heard the creator since the cohost last started

  let stopped = false;
  let reader: MicReader | null = null;
  // A phone that dims and locks mid-session stops the camera and the mic, so the screen is held on.
  let awake: { release(): Promise<void> } | null = null;
  void (navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock
    ?.request('screen')
    .then((lock) => (awake = lock))
    .catch(() => undefined);
  // A phone that was locked, or a tab that was hidden, comes back with its sound suspended.
  const wake = () => {
    if (!stopped && document.visibilityState === 'visible' && player.state !== 'running') void player.resume().catch(() => undefined);
  };
  document.addEventListener('visibilitychange', wake);
  const stop = () => {
    document.removeEventListener('visibilitychange', wake);
    void awake?.release().catch(() => undefined);
    if (stopped) return;
    stopped = true;
    window.clearInterval(eyes);
    window.clearInterval(captionClock);
    void reader?.cancel().catch(() => undefined);
    mic?.getTracks().forEach((t) => t.stop());
    flushPlayback();
    void player.close();
    if (ws.readyState <= WebSocket.OPEN) ws.close();
    onSaved?.(null);
    setLiveCommand(null);
    onClose();
  };

  // The cohost's words go on screen as their sound is heard (see heard-captions.ts).
  const captions = captionGate((event) => {
    publishLiveEvent(event);
    onEvent(event);
  });
  const playedMs = () => (held || replyStart === null ? null : (player.currentTime - replyStart) * 1000);
  const captionClock = window.setInterval(() => captions.tick(playedMs(), performance.now()), 40);

  ws.onmessage = (msg) => {
    if (typeof msg.data !== 'string') {
      captions.sound(((msg.data as ArrayBuffer).byteLength / 2 / LIVE_SAMPLE_RATE) * 1000);
      if (muted) return;
      replySound.push(msg.data as ArrayBuffer);
      // While the reply is held, the rest of it is kept, not played.
      return held ? undefined : play(msg.data as ArrayBuffer);
    }
    const event = JSON.parse(msg.data) as LiveEvent;
    // The rest of a reply that was cut off was never heard, so its words are not shown either. They
    // used to arrive as a new subtitle that began in the middle of a sentence nobody had said.
    if (muted && event.type === 'cohost-text') return;
    if (event.type === 'you-start') {
      // With a mic, the slider decides what cuts the cohost off, so the voice
      // service's own (later, fixed) signal only marks that a reply is coming.
      heardCreator = true;
      if (!localEars) interrupt();
      // That signal comes with the creator's words, often after the cohost has begun to answer them.
      // Shown, it would close the cohost's line on screen in the middle of its sentence, and the rest
      // of the sentence would start a new line. While a reply is playing and has not been cut off,
      // the creator has not "started": the mic watch above is what says so.
      else if ((playing.size > 0 || replyOpen) && !muted) return;
    } else if (event.type === 'cohost-start') {
      // A reply to something the creator just said replaces whatever was still playing.
      // If the cohost is cutting in on purpose, the creator's voice must not shut it up for a moment.
      if (event.overTalk) immuneUntil = performance.now() + 2500;
      else if (heardCreator) interrupt();
      heardCreator = false;
      muted = false;
      replyOpen = true;
      replyStart = null;
      reportGaps();
      currentReply = event.reply;
      replySound = [];
      held = null;
      heldBefore = false;
      again = false;
    } else if (event.type === 'cohost-done') {
      replyOpen = false;
      reportGaps();
    } else if (event.type === 'reader') playReader(event.audio);
    else if (event.type === 'murmur') playReader(event.audio, 0.5);
    else if (event.type === 'sound') playGameSound(event.name);
    else if (event.type === 'saved') onSaved?.(event);
    captions.take(event, playedMs(), performance.now());
  };
  ws.onclose = stop;

  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error('Could not reach the engine. Is `pnpm dev` running?'));
  });

  if (settings.recording) send({ type: 'recording', ...settings.recording });
  setLiveCommand((command) => send(command));

  // A still of the camera for a cohost that may see them: small (it is billed for on every turn it
  // stays in view of), and no more often than the engine will pass one on.
  let eyes: number | undefined;
  if (settings.sees && settings.sees.readyState === 'live') {
    const view = document.createElement('video');
    view.muted = true;
    view.playsInline = true;
    view.srcObject = new MediaStream([settings.sees]);
    void view.play().catch(() => undefined);
    const still = document.createElement('canvas');
    const look = () => {
      if (stopped || ws.readyState !== WebSocket.OPEN || !view.videoWidth) return;
      const scale = Math.min(1, 384 / Math.max(view.videoWidth, view.videoHeight));
      still.width = Math.round(view.videoWidth * scale);
      still.height = Math.round(view.videoHeight * scale);
      still.getContext('2d')?.drawImage(view, 0, 0, still.width, still.height);
      const jpeg = still.toDataURL('image/jpeg', 0.6).split(',')[1];
      if (jpeg) send({ type: 'frame', jpeg });
    };
    eyes = window.setInterval(look, 6000);
    window.setTimeout(look, 1500);
  }

  const micTrack = mic?.getAudioTracks()[0];
  if (micTrack) reader = await micReader(micTrack).catch(() => null);
  const micOn = !!reader;
  if (reader) {
    localEars = true;
    // The quiet-room level is tracked so a noisy mic does not count as speech.
    let quietLevel = 0.005;
    let overMs = 0; // how long the creator has been talking over the reply now playing
    let gapMs = 0; // how long since their voice last carried
    const onLevel = (level: number) => {
      if (held) {
        // The reply is waiting for them to finish: it starts again in their first real pause, or is
        // dropped if they go on.
        const speaking = level >= Math.max(talkOver.minLevel, quietLevel * 4);
        if (!speaking) quietLevel = quietLevel * 0.95 + level * 0.05;
        const next = holdStep(held, speaking, 20);
        if (next === 'resume') resume();
        else if (next === 'drop') {
          replyOpen = false;
          interrupt();
          onEvent({ type: 'you-start' });
        }
        return;
      }
      if (level < Math.max(talkOver.minLevel, quietLevel * 4)) {
        quietLevel = quietLevel * 0.95 + level * 0.05;
        gapMs += 20;
        if (gapMs > BREATH_MS) overMs = 0;
        return;
      }
      gapMs = 0;
      // Only speech over a reply that can already be heard counts. The end of the creator's own
      // sentence, still sounding as the reply begins, is not them cutting in: that used to kill
      // replies before a word of them was out.
      const audible = (playing.size > 0 || replyOpen) && !muted && replyStart !== null && player.currentTime - replyStart > AUDIBLE_AFTER;
      if (!audible) {
        overMs = 0;
        return;
      }
      overMs += 20;
      if (overMs >= talkOver.holdMs && performance.now() > immuneUntil) {
        overMs = 0;
        // Barely begun: it is held, to start again when they stop, instead of being thrown away.
        if (holdsReply(player.currentTime - replyStart!, heldBefore)) return hold();
        replyOpen = false;
        interrupt();
        onEvent({ type: 'you-start' });
      }
    };
    void pumpMic(reader, ws, onLevel).catch(() => undefined);
  }

  return {
    micOn,
    sendText(text) {
      interrupt();
      send({ type: 'text', text });
    },
    setTalkOverEase(ease) {
      talkOver = talkOverSettings(ease);
    },
    finish() {
      return new Promise<SavedRecording | null>((resolve) => {
        if (ws.readyState !== WebSocket.OPEN) return resolve(null);
        onSaved = resolve;
        // Go quiet at once; the engine hangs up on the voice service and then writes the files.
        void reader?.cancel().catch(() => undefined);
        interrupt(); // whatever the cohost was still saying was not heard, so the recording must not keep it
        send({ type: 'finalize' });
        setTimeout(() => resolve(null), 60_000);
      }).finally(() => {
        onSaved = null;
        stop();
      });
    },
    setPace(value) {
      send({ type: 'pace', value });
    },
    sendGame(action) {
      send({ type: 'game', action });
    },
    command(command) {
      send(command);
    },
    stop,
  };
}

/**
 * Read mic frames, convert to mono 16-bit at LIVE_SAMPLE_RATE, and send in
 * 100 ms blocks. Reports the loudness of every 20 ms as it goes.
 */
async function pumpMic(reader: MicReader, ws: WebSocket, onLevel: (level: number) => void): Promise<void> {
  const block = new Int16Array(BLOCK);
  let filled = 0;
  let energy = 0;
  let measured = 0;
  let scratch = new Float32Array(0);
  let position = 0; // where the next output sample falls, in input samples, relative to this frame
  let previous = 0; // last input sample of the frame before, for interpolating across the join
  for (;;) {
    const { value: frame, done } = await reader.read();
    if (done || !frame) return;
    const count = frame.numberOfFrames;
    if (scratch.length < count) scratch = new Float32Array(count);
    frame.copyTo(scratch, { planeIndex: 0, format: 'f32-planar' });
    const step = frame.sampleRate / LIVE_SAMPLE_RATE;
    frame.close();
    while (position < count) {
      const index = Math.floor(position);
      const before = index === 0 ? previous : scratch[index - 1]!;
      const sample = before + (scratch[index]! - before) * (position - index);
      block[filled++] = Math.max(-32768, Math.min(32767, Math.round(sample * 32767)));
      energy += sample * sample;
      if (++measured === LEVEL_WINDOW) {
        onLevel(Math.sqrt(energy / LEVEL_WINDOW));
        energy = 0;
        measured = 0;
      }
      if (filled === BLOCK) {
        if (ws.readyState === WebSocket.OPEN) ws.send(block.slice());
        filled = 0;
      }
      position += step;
    }
    position -= count;
    previous = scratch[count - 1]!;
  }
}
