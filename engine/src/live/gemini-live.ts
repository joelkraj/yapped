import WebSocket from 'ws';
import type { LiveEvent, Persona } from '@yapped/shared';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';
import { buildSystemPrompt } from '../cohost/persona.js';
import { env } from '../env.js';
import { UserError } from '../http-util.js';
import type { LiveCohost, LiveCohostHandlers, LiveCohostOptions } from './grok-voice.js';

const MODEL = 'gemini-3.8-live';
/** How much conversation a session carries before the oldest of it is dropped. 0 keeps everything. */
const CONTEXT_TOKENS = Math.max(0, Number(env('YAPPED_LIVE_CONTEXT_TOKENS') ?? 16000) || 0);
const URL = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';
const BYTES_PER_MS = (LIVE_SAMPLE_RATE * 2) / 1000;
const REPLY_GIVE_UP_MS = 8000;

export const geminiKey = () => env('GEMINI_API_KEY') ?? env('GOOGLE_API_KEY');

/**
 * The cohost on Google's Gemini Live. It speaks a different protocol from
 * the other two (one `setup` message, then `realtimeInput` going up and
 * `serverContent` coming down), so it is its own adapter behind the same
 * interface. Written to Google's documentation as read on 2026-11-14.
 *
 * Differences that matter: the service does not announce when the creator
 * starts and stops talking, so that is inferred from when their words begin
 * to arrive and when the cohost starts to answer; and notes that must not
 * trigger a reply are held back and delivered with the next thing that does,
 * because a text message to this service always asks for an answer.
 */
export function openGeminiCohost(persona: Persona, showSetup: string, handlers: LiveCohostHandlers, options: LiveCohostOptions = {}): LiveCohost {
  const key = geminiKey();
  if (!key) throw new UserError('Gemini Live needs a GEMINI_API_KEY (or GOOGLE_API_KEY). Add it to the .env file and restart the engine.');
  const voice = options.voice ?? 'Fenrir';

  let ready = false;
  let closed = false;
  let replyNumber = 0;
  let speaking = false; // the cohost's reply is arriving
  let responding = false; // a reply has been asked for and has not finished
  let askedAt = 0;
  let lastHeardAt = Date.now();
  let lastDoneAt = Date.now();
  let playbackEndsAt = 0;
  let replyBytes = 0;
  let replyStartedAt = 0;
  let replyText = '';
  let heldText = ''; // transcript that may still be the start of a placeholder
  let holding = 0;
  let creatorSpeaking = false;
  let creatorStartedAt = 0;
  let creatorStoppedAt = Date.now();
  let creatorText = '';
  let heldNotes: string[] = []; // notes waiting for the next message that asks for a reply
  let toolCall: { mustSay: string[]; failed: boolean; sayIt?: string; why?: string } | null = null;
  let lastAudioAt = 0; // when the cohost's voice last arrived
  let lastLine = { text: '', at: 0 }; // the cohost's last finished line
  /**
   * After a move, this service sometimes starts a second reply nobody asked for, and it is the line
   * the cohost has just said, again. Such a reply is held back while its words are compared with the
   * last line: if it is the same line it is dropped unheard, and if it turns out to be something new
   * it is let through, a few hundred milliseconds late.
   */
  let suspect: { audio: Buffer[]; text: string } | null = null;
  let moveAnsweredAt = 0; // when a move's result was last sent back
  let expected = false; // a reply is due: something was asked, or the creator has spoken, since that move
  const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
  let strikes = 0; // replies in a row that never arrived or never finished
  let overTalkNext = false;

  const fail = (message: string) => {
    if (!closed) handlers.onEvent({ type: 'error', message });
  };
  let ws!: WebSocket;
  let resumeHandle: string | null = null; // lets a new connection pick up the same conversation
  let reconnects = 0;
  let connectedAt = Date.now();
  const send = (message: Record<string, unknown>) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
  };
  /** Say something to the model as text. On this service that always asks for a reply. */
  // On this service any text that arrives while the cohost is speaking cuts the reply off, and the
  // cohost then says the same line again from the top. So a cue that comes in mid-reply waits here
  // until the reply has finished, unless it is meant to cut in.
  const waiting: string[] = [];
  const ask = (text: string, cutIn = false) => {
    const stuck = responding && !speaking && Date.now() - lastHeardAt > REPLY_GIVE_UP_MS;
    if (!cutIn && (speaking || (responding && !stuck))) {
      waiting.push(text);
      handlers.onTrace?.('cue held until the reply finishes');
      return;
    }
    const withNotes = [...heldNotes, ...waiting.splice(0), text].join('\n');
    heldNotes = [];
    responding = true;
    askedAt = lastHeardAt = Date.now();
    expected = true;
    handlers.onTrace?.('> text (asks for a reply)');
    send({ realtimeInput: { text: withNotes } });
  };
  const creatorStopped = () => {
    if (!creatorSpeaking) return;
    creatorSpeaking = false;
    creatorStoppedAt = Date.now();
    handlers.onEvent({ type: 'you-stop' });
  };

  /** The cohost's voice, to be heard: starts a reply if one is not under way. */
  const hear = (pcm: Buffer) => {
    if (!speaking) {
      creatorStopped();
      speaking = true;
      responding = true;
      replyText = '';
      replyBytes = 0;
      replyStartedAt = Date.now();
      const since = Math.max(creatorStoppedAt, askedAt);
      handlers.onEvent({ type: 'cohost-start', reply: ++replyNumber, latencyMs: Date.now() - since, ...(overTalkNext ? { overTalk: true } : {}) });
      overTalkNext = false;
    }
    replyBytes += pcm.length;
    playbackEndsAt = options.instantPlayback ? Date.now() : replyStartedAt + replyBytes / BYTES_PER_MS;
    handlers.onAudio(pcm);
  };

  /**
   * Open the connection. Google closes every connection after about ten minutes, and now and then
   * one simply drops, so this is called again when that happens and the conversation carries on.
   */
  function connect() {
    ws = new WebSocket(`${URL}?key=${encodeURIComponent(key!)}`);
    ws.on('open', () => {
      const tools = options.tools?.length
        ? [{ functionDeclarations: options.tools.map((tool) => ({ name: tool.name, description: tool.description, ...(Object.keys((tool.parameters as { properties?: object }).properties ?? {}).length ? { parameters: tool.parameters } : {}) })) }]
        : undefined;
      send({
        setup: {
          model: `models/${MODEL}`,
          generationConfig: { responseModalities: ['AUDIO'], speechConfig: { languageCode: 'en-US', voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } },
          systemInstruction: { parts: [{ text: buildSystemPrompt(persona, showSetup, 'voice', options.game) }] },
          ...(tools ? { tools } : {}),
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          // The service must not cut the cohost off itself: when it does, the cohost says the same line again
          // from the top. Talking over it is handled in the studio, which stops the playback and reports it.
          realtimeInputConfig: { activityHandling: 'NO_INTERRUPTION' },
          // Ask for a handle to resume with; on a reconnect, hand back the last one.
          sessionResumption: resumeHandle ? { handle: resumeHandle } : {},
          // Every turn is billed for the whole conversation so far, audio included, so a long session
          // costs more per turn the longer it runs. Past this many tokens the oldest turns are dropped
          // (the instructions are always kept). The cohost forgets the start of a long session; what
          // it should remember for good is the game's job to tell it again.
          ...(CONTEXT_TOKENS > 0 ? { contextWindowCompression: { triggerTokens: String(CONTEXT_TOKENS), slidingWindow: { targetTokens: String(Math.round(CONTEXT_TOKENS * 0.6)) } } } : {}),
        },
      });
    });
    ws.on('error', (err) => fail(`Could not reach Gemini Live: ${err.message}`));
    ws.on('close', (code, reason) => {
      if (closed || code === 1000) return;
      const why = reason.length ? reason.toString().slice(0, 200) : `code ${code}`;
      // Google closes every connection after about ten minutes, so a long session reconnects many
      // times and that is normal. What is not normal is failing again and again in a row: a
      // connection that held for a couple of minutes wipes the slate.
      if (Date.now() - connectedAt > 120_000) reconnects = 0;
      // Give up only after a couple of minutes of trying: a stream should ride out a bad patch.
      if (reconnects >= 30) return fail(`Gemini Live closed the session (${why}).`);
      reconnects += 1;
      handlers.onTrace?.(`connection dropped (${why}); reconnecting${resumeHandle ? ' and resuming' : ' with a fresh conversation'}`);
      // Whatever it was in the middle of is over.
      if (speaking) {
        speaking = false;
        handlers.onEvent({ type: 'cohost-done' });
      }
      responding = false;
      lastDoneAt = Date.now();
      // Wait longer each time. Trying again at once, over and over, was answered with "this session is
      // already connected to an existing client" twenty-five times in a row: the service had not yet
      // let go of the connection that dropped.
      setTimeout(() => !closed && connect(), Math.min(8000, 300 * 2 ** (reconnects - 1)));
    });

    ws.on('message', (data) => {
      if (closed) return;
      let msg: Record<string, any>;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      lastHeardAt = Date.now();
      if (msg.setupComplete) {
        handlers.onTrace?.(ready ? 'reconnected' : 'setupComplete');
        connectedAt = Date.now();
        // Only the first connection is the start of the session; a reconnect carries on quietly.
        // Mark it ready first: the game cues its opening line the moment it hears "ready".
        const first = !ready;
        ready = true;
        if (first) handlers.onEvent({ type: 'ready', voice });
        return;
      }
      if (msg.sessionResumptionUpdate?.resumable && typeof msg.sessionResumptionUpdate.newHandle === 'string') resumeHandle = msg.sessionResumptionUpdate.newHandle;
      if (msg.goAway) handlers.onTrace?.('the service is about to close this connection');
      // What Google has counted for the turn just finished. The cost of a session is built from these.
      if (msg.usageMetadata && typeof msg.usageMetadata === 'object') handlers.onUsage?.(msg.usageMetadata as Record<string, unknown>);
      if (msg.toolCall?.functionCalls) {
        const responses = (msg.toolCall.functionCalls as { id: string; name: string; args?: Record<string, unknown> }[]).map((call) => {
          const raw = handlers.onToolCall?.(call.name, call.args ?? {}) ?? { ok: false, reason: 'No such action.' };
          const { mustSay, sayIt, ...result } = (typeof raw === 'object' && raw !== null ? raw : { result: raw }) as { mustSay?: string[]; sayIt?: string; ok?: unknown; reason?: unknown };
          toolCall = {
            why: result.ok === false && typeof result.reason === 'string' ? result.reason : toolCall?.why, mustSay: mustSay ?? toolCall?.mustSay ?? [], sayIt: sayIt ?? toolCall?.sayIt, failed: result.ok === false || (toolCall?.failed ?? false) };
          // "SILENT" files the result away without prompting another reply. Left to its default, the service
          // has the cohost speak again once the result arrives, and it repeats the line it has just said.
          return { id: call.id, name: call.name, response: { result, scheduling: 'SILENT' } };
        });
        handlers.onTrace?.(`toolCall ${responses.map((r) => r.name).join(', ')}`);
        moveAnsweredAt = Date.now();
        expected = false;
        send({ toolResponse: { functionResponses: responses } });
      }
      const content = msg.serverContent;
      if (!content) return;

      if (typeof content.inputTranscription?.text === 'string' && content.inputTranscription.text) {
        expected = true;
        // The creator's words arriving is the only sign that they are talking.
        if (!creatorSpeaking) {
          creatorSpeaking = true;
          creatorStartedAt = Date.now();
          creatorText = '';
          handlers.onEvent({ type: 'you-start' });
        }
        creatorText += content.inputTranscription.text;
        handlers.onEvent({ type: 'you-text', text: creatorText.trim() });
      }
      if (content.interrupted) {
        handlers.onTrace?.('interrupted');
        playbackEndsAt = Date.now();
      }
      for (const part of content.modelTurn?.parts ?? []) {
        const audio = part.inlineData?.data;
        if (typeof audio !== 'string') continue;
        const pcm = Buffer.from(audio, 'base64');
        lastAudioAt = Date.now();
        // A reply that starts by itself straight after a move, with the last line still fresh, may be that line again.
        if (!speaking && !suspect && !expected && Date.now() - moveAnsweredAt < 8000 && lastLine.text && Date.now() - lastLine.at < 12_000) {
          suspect = { audio: [], text: '' };
          responding = true;
        }
        if (suspect) suspect.audio.push(pcm);
        else hear(pcm);
      }
      // Placeholders such as "<no speech detected>", "{pause}" or "..." are the service describing silence, not words.
      // They can arrive split across pieces ("<no", " speech>"), so an unfinished one is held until it closes.
      heldText += typeof content.outputTranscription?.text === 'string' ? content.outputTranscription.text : '';
      const open = Math.max(heldText.lastIndexOf('<'), heldText.lastIndexOf('{'));
      const unfinished = open !== -1 && !/[>}]/.test(heldText.slice(open)) && !content.turnComplete;
      const said = unfinished ? '' : heldText.replace(/<[^>]*>|\{[^}]*\}/g, '');
      if (!unfinished) heldText = '';
      const words = said && !/^[.\u2026\s]*$/.test(said) ? said : '';
      if (suspect) {
        suspect.text += words;
        const soFar = plain(suspect.text);
        // Still the same words as the last line? Keep holding. Anything else is a new line: let it out.
        const same = plain(lastLine.text).startsWith(soFar);
        if (!same) {
          const held = suspect;
          suspect = null;
          for (const pcm of held.audio) hear(pcm);
          replyText += held.text;
          handlers.onEvent({ type: 'cohost-text', delta: held.text });
        } else if (content.turnComplete) {
          handlers.onTrace?.(`dropped a repeat of its last line: "${suspect.text.trim().slice(0, 60)}"`);
          suspect = null;
        }
      } else if (words) {
        replyText += words;
        handlers.onEvent({ type: 'cohost-text', delta: words });
      }
      if (content.turnComplete) {
        handlers.onTrace?.('turnComplete');
        creatorStopped();
        const spoke = speaking;
        if (speaking) {
          speaking = false;
          handlers.onEvent({ type: 'cohost-done' });
        }
        responding = false;
        strikes = 0;
        lastDoneAt = Date.now();
        if (toolCall) {
          // A move made without a word is invisible on a voice call, so it is chased up once. But this
          // model often says the line in one turn and makes the move in the next: then the words are
          // already out, and asking for them again is how it ends up saying the same bid twice.
          const justSaid = Date.now() - lastLine.at < 5000 ? lastLine.text : '';
          const words = `${justSaid} ${spoke ? replyText : ''}`.toLowerCase();
          const saidIt = toolCall.mustSay.length ? toolCall.mustSay.some((word) => words.includes(word.toLowerCase())) : !!words.trim();
          const again = toolCall.failed || !saidIt;
          const { failed, sayIt, why } = toolCall;
          const number = toolCall.mustSay[0];
          toolCall = null;
          if (again)
            waiting.push(
              failed
                ? `PRODUCER: That move did not count${why ? `: ${why}` : '.'} If you said it out loud, they heard a bid that is not real, so put it right now, out loud: a number that works, or give it up.`
                : sayIt
                  ? `PRODUCER: ${sayIt}`
                  : number
                    ? `PRODUCER: You did that without saying it out loud, so they do not know. Say it now, once, your way: ${number}.`
                    : 'PRODUCER: Noted. Now answer them out loud, and make your own move if you have one.',
            );
        }
        if (spoke && replyText.trim()) lastLine = { text: replyText, at: Date.now() };
        replyText = ''; // the next turn starts with nothing said
        // Anything that came in while it was talking is delivered now, together, as one cue.
        if (waiting.length) ask(waiting.pop()!);
      }
    });
  }
  connect();

  return {
    appendAudio(pcm) {
      if (ready && !closed) send({ realtimeInput: { audio: { data: pcm.toString('base64'), mimeType: `audio/pcm;rate=${LIVE_SAMPLE_RATE}` } } });
    },
    sendText(text) {
      if (!ready || closed) return;
      creatorStoppedAt = Date.now();
      ask(text);
    },
    remember(text) {
      if (!ready || closed) return;
      // Added to the conversation as context, with the turn left open, so nothing is said in answer
      // to it. While it is mid-reply the service is busy with that; it goes in the moment it is free.
      const add = () => send({ clientContent: { turns: [{ role: 'user', parts: [{ text: `PRODUCER: ${text}` }] }], turnComplete: false } });
      if (!speaking && !responding) return add();
      const waitUntil = Date.now() + 20_000;
      const timer = setInterval(() => {
        if (closed || Date.now() > waitUntil) return clearInterval(timer);
        if (speaking || responding) return;
        clearInterval(timer);
        add();
      }, 250);
    },
    note(text, respond = false, delayMs = 0) {
      if (!ready || closed) return;
      if (!respond) {
        heldNotes.push(`PRODUCER: ${text}`);
        return;
      }
      if (delayMs <= 0) return ask(`PRODUCER: ${text}`);
      holding += 1;
      setTimeout(() => {
        holding -= 1;
        if (closed) return;
        // If the creator started talking during the pause, the note waits for the reply to them.
        if (creatorSpeaking) heldNotes.push(`PRODUCER: ${text}`);
        else ask(`PRODUCER: ${text}`);
      }, delayMs);
    },
    interject(text) {
      if (!ready || closed) return;
      overTalkNext = true;
      ask(`PRODUCER: ${text}`, true);
    },
    interrupted(playedMs) {
      playbackEndsAt = Date.now();
      const totalMs = replyBytes / BYTES_PER_MS;
      if (!replyText || playedMs >= totalMs - 250) return;
      const cut = Math.floor(replyText.length * Math.max(0, playedMs / totalMs));
      const heard = replyText.slice(0, replyText.lastIndexOf(' ', cut) + 1).trim();
      heldNotes.push(
        heard
          ? `PRODUCER: The creator cut you off. The only part of your last reply anyone heard was: "${heard}" The rest was never said.`
          : 'PRODUCER: The creator cut you off before any of your last reply was heard. It was never said.',
      );
    },
    creatorTalkingFor: () => (creatorSpeaking ? Date.now() - creatorStartedAt : 0),
    floorBusy() {
      const now = Date.now();
      // A reply that never comes, or that starts and is never finished, must not freeze the session:
      // everything else waits on the cohost having the floor. (A whole game once hung on this.)
      const neverCame = responding && !speaking && now - lastHeardAt > REPLY_GIVE_UP_MS;
      const neverEnded = speaking && now - lastAudioAt > 4000 && now > playbackEndsAt + 2500;
      if (neverCame || neverEnded) {
        handlers.onTrace?.(neverCame ? 'gave up waiting for a reply' : 'the reply never finished; moving on');
        if (speaking) {
          speaking = false;
          handlers.onEvent({ type: 'cohost-done' });
        }
        responding = false;
        toolCall = null;
        suspect = null;
        replyText = '';
        lastDoneAt = now;
        strikes += 1;
        if (strikes >= 2) {
          // Twice in a row means the connection is dead in all but name. Drop it; it is reopened and resumed.
          strikes = 0;
          handlers.onTrace?.('no answer twice in a row; reconnecting');
          ws.terminate();
        } else if (waiting.length) ask(waiting.pop()!);
      }
      // The creator is only known to be talking while their words keep arriving.
      if (creatorSpeaking && Date.now() - lastHeardAt > 2500) creatorStopped();
      return creatorSpeaking || responding || holding > 0 || Date.now() < playbackEndsAt;
    },
    quietSince: () => Math.max(creatorStoppedAt, lastDoneAt, playbackEndsAt),
    close() {
      if (closed) return;
      closed = true;
      ws.close(1000);
    },
  };
}
