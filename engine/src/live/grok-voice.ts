import { fal } from '@fal-ai/client';
import WebSocket from 'ws';
import type { LiveEvent, Persona } from '@yapped/shared';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';
import { buildSystemPrompt, rehearsal } from '../cohost/persona.js';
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
   * With `passes`, it is only for the answer the cohost is about to give, and is dropped once it has
   * answered (on a service that can only be handed a note along with something else). Given a name
   * instead, it is kept until it is delivered, and takes the place of the last note with that name; with
   * no text it only removes that one.
   */
  note(text: string, respond?: boolean, delayMs?: number, passes?: boolean | string, ifSilent?: boolean): void;
  /**
   * Put something the cohost remembers into its mind, without making it speak. Unlike a note, it must
   * not wait for the producer's next cue: in open conversation there may never be one.
   * `onAbandoned` is called when it could not be put in at all (the voice was busy for too long, or not
   * ready yet), never when the connection was closing: the caller can then tell it again later.
   */
  remember?(text: string, onAbandoned?: () => void): void;
  /** Show the cohost a still from the creator's camera (a JPEG), on a service whose model can see. */
  see?(jpeg: Buffer): void;
  /** Make the cohost speak right now, over the creator if they are talking. */
  interject(text: string): void;
  /** How long the creator has been talking without a break, in ms. 0 when they are not. */
  creatorTalkingFor(): number;
  /**
   * The producer heard the creator say this and the voice service gave no sign of having heard it.
   * Passes the words on as text, so they are answered. Returns false if the service had heard after all.
   */
  unheard?(text: string): boolean;
  /**
   * For a cohost that does not hear the microphone itself: what the producer's ears have just written
   * down as the creator's sentence. With `answer` false it is only shown the words. A service that has
   * this is never sent `unheard`.
   */
  heard?(text: string, answer?: boolean): void;
  /**
   * For a cohost whose voice can be handed words: say exactly this, now, with no writer in between,
   * as its answer to `after` (the creator's words, if it has not been shown them). Returns false when
   * it cannot (it is in the middle of a line of its own). `then` is kept in front of its writer, which
   * writes the line after this one.
   */
  sayNow?(line: string, after?: string, then?: string): boolean;
  /**
   * The producer's ears have heard the creator finish a move, and their microphone has gone quiet: stop
   * waiting to be sure they have stopped. Returns false when nothing was sent (the cohost has the floor,
   * or the service has no such thing).
   */
  endOfTurn?(): boolean;
  /** The creator talked over the cohost after hearing only `playedMs` of its current reply. */
  interrupted(playedMs: number): void;
  /**
   * The studio stopped the reply under the creator's voice as it began and is waiting to start it again
   * (`again` false), or has now started it again from its first sound (`again` true). Either way it
   * will be sounding for longer than its length: the floor stays the cohost's until it is over.
   */
  heldBack?(again: boolean): void;
  /** True while the creator is speaking, the cohost is composing a reply, or its reply is still playing. */
  floorBusy(): boolean;
  /** When the floor last went quiet (epoch ms). Only meaningful when floorBusy() is false. */
  quietSince(): number;
  close(): void;
}

export interface LiveCohostHandlers {
  onEvent(event: LiveEvent): void;
  /** Cohost speech, same format as the mic audio. */
  onAudio(pcm: Buffer, recordedLaugh?: boolean): void;
  /** A fresh social punchline can be answered with just this laugh, before any generated words or sound go out. */
  takePunchlineLaugh?(): Buffer | null;
  /** The pending joke verdict, bounded by the studio's existing first-audio deadline. */
  waitForPunchline?(): Promise<void> | null;
  /**
   * Gemini received a voiced turn with no transcript and suppressed its audio. The handler may replace
   * that social turn with a fully framed local reply (for example, a selected recorded laugh). It must
   * return false when a spoken answer or game move is still owed.
   */
  onSuppressedWordless?(turn: { reply: number; latencyMs: number; answerOwed: boolean }): boolean;
  /** For the session log: what the voice service sent, and anything odd about the conversation's state. */
  onTrace?(what: string): void;
  /** What the voice service says it has counted so far (tokens in and out), each time it says. */
  onUsage?(usage: Record<string, unknown>): void;
  /**
   * The cohost called a tool. The returned value is shown to it as the result.
   * If the result has `mustSay` (a list of words, any one of which will do),
   * and the cohost did not say one of them in this reply, it is cued to speak
   * again: an action taken in silence is invisible on a voice call.
   */
  onToolCall?(name: string, args: Record<string, unknown>): unknown;
  /**
   * The cohost made a move and the line that goes with it was lost before a word of it was out. A move
   * is made by saying it, so the game takes it back if it can: returns what to tell the cohost about
   * that, or null if the move stands.
   */
  onMoveUnsaid?(): string | null;
  /** Everything sent to the voice service as text, in full, for the session log: cues with the notes that rode on them, and the results of moves. */
  onSent?(kind: 'asked' | 'result' | 'note', text: string): void;
  /**
   * The cohost's line commits to its move `afterMs` into the line: that is where the voice reaches the
   * number (the words are known before the voice gets there), or 0 for a move that needs no number.
   * The move is shown then.
   */
  onLineCommits?(afterMs: number): void;
  /** The cohost has now said the line for a move that was taken back: make the move. */
  onMoveSaid?(): { ok: boolean; reason?: string } | null;
  /** The whole of the reply now being spoken has been written (its voice may still be on the way): a move in its last sentence can be read now. */
  onWritten?(): void;
}

export interface LiveCohostOptions {
  tools?: CohostTool[];
  /** Use this voice instead of the persona's own. */
  voice?: string;
  /** Which service to run on. xAI's realtime events follow OpenAI's, so one implementation serves both. */
  provider?: 'grok' | 'openai';
  /** For tests: treat cohost speech as taking no time to play. */
  instantPlayback?: boolean;
  /** The format of the game being played, so the cohost is shown how it sounds in that game. */
  game?: string;
  /**
   * The names of the things in the deck being played, for finding the takes in play only, and never put
   * in front of the cohost (see VoicePromptOptions.deckItems in cohost/persona.ts). Read by the Gemini
   * voice and the chain.
   */
  deckItems?: string[];
  /** Whether the creator is talking right now, by the microphone. The voice service only says so once they have stopped. */
  creatorTalking?(): boolean;
  /** What the producer's own ears heard the creator say since this moment (epoch ms), or '' for nothing. */
  creatorSaidSince?(at: number): string;
  /** Whether the reply about to start is expected to be a move said out loud: it then holds the floor for a moment, like a cut-in. */
  holdsFloor?(): boolean;
  /**
   * Whether the game could want a move made by a call right now. Where moves are made by saying them,
   * that is almost never, and a writer that is handed tools it will not use is slower to its first
   * word (Claude Sonnet 5.5, 2026-11-24: 0.6 s without them, 1.3 to 1.9 s with).
   */
  toolsNow?(): boolean;
  /** The creator's standing bid, or the sale just settled by a silent handover tool. */
  handoverPrice?(): { item: number; price: number; sold: boolean } | null;
  /** How long the creator's microphone has carried no voice, in ms. */
  creatorQuietMs?(): number;
  /** When the creator's microphone last carried a voice (epoch ms). */
  creatorLastVoiceAt?(): number;
  /** Whether the game took a move from the creator's last line: an answer to it is owed. */
  moveJustMade?(): boolean;
  /**
   * For a cohost whose words pass through the engine: a sentence its writer wants said, checked against
   * the board before it reaches the voice. Returns the true state when the sentence contradicts it (the
   * line is then written again from that), else null.
   */
  vet?(sentence: string): string | null;
  /** For tests: make no sound. A line takes as long as its words would, and nothing is sent to the voice service. */
  silentVoice?: boolean;
  /** The creator's name, so a line that calls them by it again too soon can be told from one that does not. */
  creatorName?: string;
  /** Until when the studio goes on playing what the cohost has been sent (epoch ms): later than the cohost's own reckoning when a line waited behind the reader. */
  soundingUntil?(): number;
  /** For a cohost whose words pass through the engine: runs of three words it wore out in earlier sessions on this deck (cohost/worn.ts), to leave out before a sentence is said. They arrive a moment after the game starts. */
  wornBefore?(): ReadonlySet<string>;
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
  const openai = options.provider === 'openai';
  const key = openai ? env('OPENAI_API_KEY') : env('FAL_KEY');
  if (!key) throw new UserError('Live conversation needs a FAL_KEY. Add it to the .env file and restart the engine.');
  if (!openai) fal.config({ credentials: key });

  const voice = options.voice ?? (openai ? 'cedar' : (persona.liveVoice ?? 'rex'));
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
  let seeding = false;
  let creatorStartedAt = 0;
  let holding = 0; // cues waiting out a deliberate pause before the cohost answers
  let overTalkNext = false; // the next reply is the cohost cutting in on purpose
  // A tool call made in the reply now being composed: whether it failed, and what has to be heard.
  // Judged when the reply ends, because the words often arrive after the call they go with.
  let toolCall: { failed: boolean; mustSay: string[]; sayIt?: string } | null = null;
  // Everything said in the reply now being composed. Kept apart from replyText, which restarts
  // whenever the voice service thinks it heard the creator, and so can lose words already said.
  let responseText = '';
  let lastHeardAt = Date.now(); // when the voice service last sent anything about a reply
  // Whether anything has been added to the conversation since the service last started a reply.
  // The service silently ignores a request to reply when there is nothing new to reply to.
  let newInput = false;

  // The reply being spoken (or last spoken): what it says and how long its audio is.
  let speaking = false;
  // Words of a response written down before its first sound: handed over with the reply's start, and
  // dropped if the response ends with no sound (cancelled, or talked over first). Handed over at once,
  // they waited in the live socket for the next reply that did start and opened its record.
  let unsounded = '';
  const dropUnsounded = (why: string) => {
    if (!unsounded) return;
    if (unsounded.trim()) handlers.onTrace?.(`words written for a reply that never made a sound (${why}), not said: "${unsounded.trim().slice(0, 80)}"`);
    unsounded = '';
  };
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

  const onError = (err: { message?: string } | undefined) => fail(`The voice service reported a problem: ${err?.message ?? 'unknown error'}`);
  const onResult = (ev: Record<string, any>) => {
    {
      if (closed) return;
      if (!NOT_TRACED.has(ev.type)) handlers.onTrace?.(String(ev.type));
      if (ev.type !== 'ping') lastHeardAt = Date.now();
      switch (ev.type) {
        case 'session.updated':
          if (!ready) {
            ready = true;
            // Plant a few of the cohost's lines as turns it has already said. Not every service accepts
            // history written this way, so a refusal here is noted in the log and otherwise ignored.
            seeding = true;
            for (const turn of rehearsal(persona, 5, options.game)) {
              conn.send({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: turn.creator }] } });
              conn.send({ type: 'conversation.item.create', item: { type: 'message', role: 'assistant', content: [{ type: openai ? 'output_text' : 'text', text: turn.cohost }] } });
            }
            setTimeout(() => (seeding = false), 1500);
            handlers.onEvent({ type: 'ready', voice });
          }
          break;
        case 'input_audio_buffer.speech_started':
          creatorSpeaking = true;
          creatorStartedAt = Date.now();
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
        case 'response.output_audio_transcript.done':
          // The service's own final wording for this stretch of speech, in case any piece was missed.
          if (typeof ev.transcript === 'string' && !responseText.includes(ev.transcript)) responseText += ` ${ev.transcript}`;
          break;
        case 'response.created':
          dropUnsounded('a new response began');
          responseText = '';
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
            handlers.onEvent({ type: 'cohost-start', reply: ++replyNumber, latencyMs: waitingSince === null ? null : Date.now() - waitingSince, ...(overTalkNext ? { overTalk: true } : {}) });
            overTalkNext = false;
            if (unsounded) {
              const delta = unsounded;
              unsounded = '';
              handlers.onEvent({ type: 'cohost-text', delta });
            }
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
            responseText += ev.delta;
            replyText += ev.delta;
            // (Once this response has made a sound its words go straight on, as they always did.)
            if (speaking || replySpoke) handlers.onEvent({ type: 'cohost-text', delta: ev.delta });
            else unsounded += ev.delta;
          }
          break;
        case 'response.function_call_arguments.done': {
          let args: Record<string, unknown> = {};
          try {
            args = JSON.parse(ev.arguments || '{}');
          } catch {
            // Leave the arguments empty; the tool will reject the call.
          }
          const raw = handlers.onToolCall?.(String(ev.name), args) ?? { ok: false, reason: 'No such action.' };
          // `quiet` is a note for the Gemini adapter, not for the cohost.
          const { mustSay, sayIt, quiet: _quiet, ...result } = (typeof raw === 'object' && raw !== null ? raw : { result: raw }) as { mustSay?: string[]; sayIt?: string; quiet?: boolean; ok?: unknown };
          newInput = true;
          send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: ev.call_id, output: JSON.stringify(result) } });
          toolCall = { failed: result.ok === false || (toolCall?.failed ?? false), mustSay: mustSay ?? toolCall?.mustSay ?? [], sayIt: sayIt ?? toolCall?.sayIt };
          break;
        }
        case 'response.done':
          if (toolCall) {
            // If the cohost already said its piece alongside a successful action, a second reply would just repeat it.
            const spoken = responseText.toLowerCase();
            const saidIt = toolCall.mustSay.length === 0 || toolCall.mustSay.some((word) => spoken.includes(word.toLowerCase()));
            // Only a move made in total silence is chased up. If the cohost said anything, a late
            // "say the number" would arrive after the moment has passed and sound like a stale bid.
            const again = toolCall.failed || !spoken.trim();
            handlers.onTrace?.(`after its move (must say ${toolCall.mustSay[0] ?? 'nothing'}) it said "${spoken.trim().slice(0, 60)}": ${again ? (saidIt ? 'cued to speak' : 'cued to say the number') : 'nothing more needed'}`);
            if (!spoken.trim() && !saidIt) addText(`PRODUCER: ${toolCall.sayIt ?? `You did that without saying it out loud, so they do not know. Say it now, once, your way: ${toolCall.mustSay[0]}.`}`);
            if (again) wantResponse = true;
            toolCall = null;
          }
          responding = false;
          lastResponseDoneAt = Date.now();
          dropUnsounded('its response ended');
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
          if (seeding) {
            handlers.onTrace?.(`rehearsal lines were refused: ${JSON.stringify(ev.error ?? ev).slice(0, 160)}`);
            break;
          }
          fail(`The voice service rejected a request: ${ev.error?.message ?? ev.message ?? JSON.stringify(ev).slice(0, 200)}`);
          break;
      }
    }
  };

  const conn: { send(message: Record<string, unknown>): void; close(): void } = openai
    ? openAiSocket(key, onResult, onError)
    : fal.realtime.connect<Record<string, unknown>, Record<string, any>>('xai/grok-voice/realtime', {
        // The client's default throttle drops messages sent close together, which would lose mic audio.
        throttleInterval: 0,
        onError,
        onResult,
      });

  const pcmFormat = { format: { type: 'audio/pcm', rate: LIVE_SAMPLE_RATE } };
  const instructions = buildSystemPrompt(persona, showSetup, 'voice', options.game);
  const tools = options.tools?.length ? { tools: options.tools.map((tool) => ({ type: 'function', ...tool })) } : {};
  conn.send({
    type: 'session.update',
    session: openai
      ? {
          // OpenAI keeps the voice and the turn detection inside the audio settings.
          type: 'realtime',
          output_modalities: ['audio'],
          instructions,
          audio: {
            input: { ...pcmFormat, transcription: { model: 'gpt-4o-mini-transcribe' }, turn_detection: { type: 'server_vad' } },
            output: { ...pcmFormat, voice },
          },
          ...tools,
        }
      : {
          instructions,
          voice,
          turn_detection: { type: 'server_vad' },
          audio: { input: { ...pcmFormat, transcription: { model: 'grok-transcribe' } }, output: pcmFormat },
          ...tools,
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
    note(text, respond = false, delayMs = 0) {
      if (!text) return; // nothing to add: here a note goes in at once, so there is none to take back
      addText(`PRODUCER: ${text}`);
      if (!respond) return;
      if (delayMs <= 0) return requestResponse();
      // A person does not always answer at once. The pause is real silence, held here.
      holding += 1;
      setTimeout(() => {
        holding -= 1;
        // If the creator started talking during the pause, the reply to them covers it.
        if (!closed && !creatorSpeaking) requestResponse();
      }, delayMs);
    },
    interject(text) {
      if (!ready || closed) return;
      addText(`PRODUCER: ${text}`);
      overTalkNext = true;
      requestResponse();
    },
    creatorTalkingFor: () => (creatorSpeaking ? Date.now() - creatorStartedAt : 0),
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
      return creatorSpeaking || responding || wantResponse || holding > 0 || Date.now() < playbackEndsAt;
    },
    quietSince: () => Math.max(creatorStoppedAt, lastResponseDoneAt, playbackEndsAt),
    close() {
      if (closed) return;
      closed = true;
      conn.close();
    },
  };
}

const OPENAI_MODEL = 'gpt-realtime-2.1';

/** A plain WebSocket to OpenAI's Realtime API. Messages sent before it opens wait until it does. */
function openAiSocket(key: string, onResult: (ev: Record<string, any>) => void, onError: (err: { message?: string }) => void) {
  const ws = new WebSocket(`wss://api.openai.com/v1/realtime?model=${OPENAI_MODEL}`, { headers: { Authorization: `Bearer ${key}` } });
  const waiting: string[] = [];
  let shut = false;
  ws.on('open', () => {
    for (const message of waiting.splice(0)) ws.send(message);
  });
  ws.on('message', (data) => {
    try {
      onResult(JSON.parse(data.toString()));
    } catch {
      // Not a message we understand.
    }
  });
  ws.on('error', (err) => onError({ message: err.message }));
  ws.on('close', (code, reason) => {
    if (!shut && code !== 1000) onError({ message: `the session was closed${reason.length ? `: ${reason.toString().slice(0, 200)}` : ` (code ${code})`}` });
  });
  return {
    send(message: Record<string, unknown>) {
      const text = JSON.stringify(message);
      if (ws.readyState === WebSocket.OPEN) ws.send(text);
      else if (ws.readyState === WebSocket.CONNECTING) waiting.push(text);
    },
    close() {
      shut = true;
      ws.close(1000);
    },
  };
}
