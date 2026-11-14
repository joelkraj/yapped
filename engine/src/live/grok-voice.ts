import { fal } from '@fal-ai/client';
import type { LiveEvent, Persona } from '@yapped/shared';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';
import { buildSystemPrompt } from '../cohost/persona.js';
import { env } from '../env.js';
import { UserError } from '../http-util.js';

export const liveReady = () => !!env('FAL_KEY');

/** An action the cohost can take by calling it, instead of us guessing from what it said. */
export interface CohostTool {
  name: string;
  description: string;
  /** JSON Schema for the arguments. */
  parameters: Record<string, unknown>;
}

export interface LiveCohost {
  /** Feed mic audio: 16-bit mono PCM at LIVE_SAMPLE_RATE. */
  appendAudio(pcm: Buffer): void;
  /** Say something to the cohost as typed text instead of speech. */
  sendText(text: string): void;
  /**
   * Tell the cohost something from the producer: game state, a ruling, a cue.
   * It is context, not speech. With `respond`, the cohost then speaks.
   */
  note(text: string, respond?: boolean): void;
  /** The creator talked over the cohost after hearing only `playedMs` of its current reply. */
  interrupted(playedMs: number): void;
  /** True while the creator is speaking, the cohost is composing a reply, or its reply is still playing. */
  floorBusy(): boolean;
  /** When the floor last went quiet (epoch ms). Only meaningful when floorBusy() is false. */
  quietSince(): number;
  close(): void;
}

export interface LiveCohostHandlers {
  onEvent(event: LiveEvent): void;
  /** Cohost speech, same format as the mic audio. */
  onAudio(pcm: Buffer): void;
  /** For the session log: what the voice service sent, and anything odd about the conversation's state. */
  onTrace?(what: string): void;
  /** The cohost called a tool. The returned value is shown to it as the result. */
  onToolCall?(name: string, args: Record<string, unknown>): unknown;
}

export interface LiveCohostOptions {
  tools?: CohostTool[];
  /** Use this voice instead of the persona's own. */
  voice?: string;
  /** For tests: treat cohost speech as taking no time to play. */
  instantPlayback?: boolean;
}

const BYTES_PER_MS = (LIVE_SAMPLE_RATE * 2) / 1000;
/** If a reply was asked for and the service has said nothing at all for this long, stop waiting for it. */
const REPLY_GIVE_UP_MS = 8000;
const NOT_TRACED = new Set(['ping', 'response.output_audio.delta', 'response.audio.delta', 'response.output_audio_transcript.delta', 'response.function_call_arguments.delta']);

/**
 * A live speech-to-speech conversation with the cohost: Grok Voice (xAI),
 * reached through fal. The model hears the mic directly, decides when the
 * creator has finished a turn, and speaks back.
 *
 * fal relays xAI's realtime events unchanged. Checked against the live
 * service on 2026-11-13: session setup, spoken and typed turns, function
 * tools, and turn detection all work. `conversation.item.truncate` is
 * silently ignored, so a cut-off reply is corrected with a producer note.
 */
export function openLiveCohost(persona: Persona, showSetup: string, handlers: LiveCohostHandlers, options: LiveCohostOptions = {}): LiveCohost {
  const key = env('FAL_KEY');
  if (!key) throw new UserError('Live conversation needs a FAL_KEY. Add it to the .env file and restart the engine.');
  fal.config({ credentials: key });

  const voice = options.voice ?? persona.liveVoice ?? 'rex';
  let ready = false;
  let closed = false;

  // Turn tracking.
  let creatorSpeaking = false;
  let creatorStoppedAt = Date.now();
  let waitingSince: number | null = null; // when the creator's turn ended, for measuring the gap
  let responding = false; // the model is composing a reply
  let wantResponse = false; // a reply was asked for while one was already being composed
  let lastResponseDoneAt = Date.now();
  let replyNumber = 0;
  let lastHeardAt = Date.now(); // when the voice service last sent anything about a reply
  // Whether anything has been added to the conversation since the service last started a reply.
  // The service silently ignores a request to reply when there is nothing new to reply to.
  let newInput = false;

  // The reply being spoken (or last spoken): what it says and how long its audio is.
  let speaking = false;
  let replyText = '';
  let replyAudioBytes = 0;
  let replyStartedAt = 0;
  let replySpoke = false; // this response contained speech, not only a tool call
  let playbackEndsAt = 0;

  const fail = (message: string) => {
    if (!closed) handlers.onEvent({ type: 'error', message });
  };
  const send = (message: Record<string, unknown>) => {
    if (ready && !closed) conn.send(message);
  };
  const requestResponse = () => {
    if (responding) wantResponse = true;
    else {
      responding = true;
      lastHeardAt = Date.now();
      handlers.onTrace?.('> response.create');
      send({ type: 'response.create' });
    }
  };
  const addText = (text: string) => {
    newInput = true;
    send({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } });
  };

  const conn = fal.realtime.connect<Record<string, unknown>, Record<string, any>>('xai/grok-voice/realtime', {
    // The client's default throttle drops messages sent close together, which would lose mic audio.
    throttleInterval: 0,
    onError: (err) => fail(`The voice service reported a problem: ${err?.message ?? 'unknown error'}`),
    onResult: (ev) => {
      if (closed) return;
      if (!NOT_TRACED.has(ev.type)) handlers.onTrace?.(String(ev.type));
      if (ev.type !== 'ping') lastHeardAt = Date.now();
      switch (ev.type) {
        case 'session.updated':
          if (!ready) {
            ready = true;
            handlers.onEvent({ type: 'ready', voice });
          }
          break;
        case 'input_audio_buffer.speech_started':
          creatorSpeaking = true;
          speaking = false;
          handlers.onEvent({ type: 'you-start' });
          break;
        case 'input_audio_buffer.speech_stopped':
          creatorSpeaking = false;
          creatorStoppedAt = waitingSince = Date.now();
          handlers.onEvent({ type: 'you-stop' });
          break;
        case 'conversation.item.input_audio_transcription.completed':
          if (typeof ev.transcript === 'string' && ev.transcript.trim()) handlers.onEvent({ type: 'you-text', text: ev.transcript.trim() });
          break;
        case 'response.created':
          responding = true;
          newInput = false;
          replySpoke = false;
          break;
        case 'response.output_audio.delta':
        case 'response.audio.delta': {
          if (!speaking) {
            speaking = true;
            replySpoke = true;
            replyText = '';
            replyAudioBytes = 0;
            replyStartedAt = Date.now();
            handlers.onEvent({ type: 'cohost-start', reply: ++replyNumber, latencyMs: waitingSince === null ? null : Date.now() - waitingSince });
            waitingSince = null;
          }
          if (typeof ev.delta !== 'string') break;
          const pcm = Buffer.from(ev.delta, 'base64');
          replyAudioBytes += pcm.length;
          // Audio arrives faster than it plays, so playback runs on after the reply is "done".
          playbackEndsAt = options.instantPlayback ? Date.now() : replyStartedAt + replyAudioBytes / BYTES_PER_MS;
          handlers.onAudio(pcm);
          break;
        }
        case 'response.output_audio_transcript.delta':
          if (typeof ev.delta === 'string') {
            replyText += ev.delta;
            handlers.onEvent({ type: 'cohost-text', delta: ev.delta });
          }
          break;
        case 'response.function_call_arguments.done': {
          let args: Record<string, unknown> = {};
          try {
            args = JSON.parse(ev.arguments || '{}');
          } catch {
            // Leave the arguments empty; the tool will reject the call.
          }
          const result = handlers.onToolCall?.(String(ev.name), args) ?? { ok: false, reason: 'No such action.' };
          newInput = true;
          send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: ev.call_id, output: JSON.stringify(result) } });
          // If the cohost already said its piece alongside a successful action, a second reply would just repeat it.
          const failed = typeof result === 'object' && result !== null && (result as { ok?: unknown }).ok === false;
          if (failed || !replySpoke) wantResponse = true;
          break;
        }
        case 'response.done':
          responding = false;
          lastResponseDoneAt = Date.now();
          if (speaking) {
            speaking = false;
            handlers.onEvent({ type: 'cohost-done' });
          }
          if (wantResponse) {
            wantResponse = false;
            // If the reply that just finished already had everything in front of it, there is nothing left to answer.
            if (newInput) requestResponse();
            else handlers.onTrace?.('skipped a second reply: nothing new since the last one');
          }
          break;
        case 'error':
          fail(`The voice service rejected a request: ${ev.error?.message ?? ev.message ?? JSON.stringify(ev).slice(0, 200)}`);
          break;
      }
    },
  });

  const pcmFormat = { format: { type: 'audio/pcm', rate: LIVE_SAMPLE_RATE } };
  conn.send({
    type: 'session.update',
    session: {
      instructions: buildSystemPrompt(persona, showSetup, 'voice'),
      voice,
      turn_detection: { type: 'server_vad' },
      audio: { input: { ...pcmFormat, transcription: { model: 'grok-transcribe' } }, output: pcmFormat },
      ...(options.tools?.length ? { tools: options.tools.map((tool) => ({ type: 'function', ...tool })) } : {}),
    },
  });

  return {
    appendAudio(pcm) {
      // Audio that arrives before the session is set up is dropped rather than queued.
      send({ type: 'input_audio_buffer.append', audio: pcm.toString('base64') });
    },
    sendText(text) {
      if (!ready || closed) return;
      creatorStoppedAt = waitingSince = Date.now();
      addText(text);
      requestResponse();
    },
    note(text, respond = false) {
      addText(`PRODUCER: ${text}`);
      if (respond) requestResponse();
    },
    interrupted(playedMs) {
      const totalMs = replyAudioBytes / BYTES_PER_MS;
      playbackEndsAt = Date.now();
      if (!replyText || playedMs >= totalMs - 250) return; // it had finished, or near enough
      // Estimate the words that were heard from how much of the audio played.
      const cut = Math.floor(replyText.length * Math.max(0, playedMs / totalMs));
      const heard = replyText.slice(0, replyText.lastIndexOf(' ', cut) + 1).trim();
      addText(
        heard
          ? `PRODUCER: The creator cut you off. The only part of your last reply anyone heard was: "${heard}" The rest was never said, so do not refer back to it.`
          : 'PRODUCER: The creator cut you off before any of your last reply was heard. It was never said, so do not refer back to it.',
      );
      replyText = heard;
      replyAudioBytes = Math.round(playedMs * BYTES_PER_MS);
    },
    floorBusy() {
      // A reply that never comes must not freeze the show: after a long silence from the service, stop waiting.
      if ((responding || wantResponse) && Date.now() - lastHeardAt > REPLY_GIVE_UP_MS) {
        handlers.onTrace?.(`gave up waiting for a reply (responding=${responding}, wantResponse=${wantResponse})`);
        responding = wantResponse = false;
        lastResponseDoneAt = Date.now();
      }
      return creatorSpeaking || responding || wantResponse || Date.now() < playbackEndsAt;
    },
    quietSince: () => Math.max(creatorStoppedAt, lastResponseDoneAt, playbackEndsAt),
    close() {
      if (closed) return;
      closed = true;
      conn.close();
    },
  };
}
