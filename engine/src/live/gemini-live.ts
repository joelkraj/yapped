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
const VAD = env('YAPPED_GEMINI_VAD') ?? 'firm';
/** After a move made in silence, how long the line that goes with it has to arrive before it is asked for. */
const LINE_DUE_MS = 3500;
/** How soon after a move the reply nobody asked for starts. Measured: 0.5 to 1.7 seconds. */
const UNASKED_WITHIN_MS = 3500;
/** When that line is cut off by the creator speaking, how long it has to turn up in the answer to them. */
const LINE_AGAIN_MS = 5000;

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
  let toolCall: { mustSay: string[]; failed: boolean; sayIt?: string; why?: string; quiet: boolean; waited: boolean; again?: boolean } | null = null;
  let movedThisTurn = false; // the reply now arriving has made a move
  /**
   * The cohost is asked to make its move first and speak after: the service answers every move with
   * one more reply, so the line belongs in that reply. A move made in silence is therefore not chased
   * up at once. The line is given this long to arrive by itself.
   */
  let lineDueBy = 0;
  /**
   * When the cohost speaks first and moves after, the reply the service makes next is one nobody asked
   * for, and it has nothing to say ("To make the thought process simpler, no further moves are required
   * here."). If it starts by itself before this time, with nothing asked and nothing said by the
   * creator since the move, it is dropped unheard.
   */
  let unaskedUntil = 0;
  let muted: { text: string } | null = null; // the reply now arriving is being dropped unheard
  /** The last thing asked, so a cue the service swallowed can be asked again. */
  let lastAsk: { text: string; at: number; eaten: boolean } | null = null;
  let swallowed = 0; // cues swallowed since the cohost last spoke
  let lastMove: { key: string; at: number; response: unknown } | null = null;
  let heardAt = 0; // when the service last wrote down something the creator said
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
  /** Whether a line has this word or phrase in it, as a word: "one" is not in "someone". */
  const says = (line: string, word: string) => {
    const lower = line.toLowerCase();
    const want = word.toLowerCase();
    for (let at = lower.indexOf(want); at !== -1 && want; at = lower.indexOf(want, at + 1)) {
      const before = lower[at - 1] ?? ' ';
      const after = lower[at + want.length] ?? ' ';
      if (!/[a-z0-9]/.test(before) && !/[a-z0-9]/.test(after)) return true;
    }
    return false;
  };
  let askedBefore = 0; // when the cue (not a wait for a line) that the reply now due answers was sent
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
    unaskedUntil = 0; // whatever comes next has been asked for
    lineDueBy = 0;
    // A line still owed for an earlier move is overtaken by whatever is being asked now.
    if (toolCall?.waited) toolCall = null;
    lastAsk = { text: withNotes, at: Date.now(), eaten: false };
    askedBefore = Date.now();
    handlers.onTrace?.(`> asked: ${text.replace(/\s+/g, ' ').slice(0, 260)}`);
    send({ realtimeInput: { text: withNotes } });
  };
  /** What the cohost is told when a move was made and the words for it never came, or the move did not count. */
  const chaseUp = (move: NonNullable<typeof toolCall>) =>
    move.failed
      ? `PRODUCER: That move did not count${move.why ? `: ${move.why}` : '.'} If you said it out loud, they heard a bid that is not real, so put it right now, out loud: a number that works, or give it up.`
      : move.sayIt
        ? `PRODUCER: ${move.sayIt}`
        : move.mustSay[0]
          ? `PRODUCER: You did that without saying it out loud, so they do not know. Say it now, once, your way: ${move.mustSay[0]}.`
          : 'PRODUCER: They are waiting on you. Answer what they just said, out loud, in one short sentence. No move from you unless it is your go.';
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
      lineDueBy = 0;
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
          // This service answers in whatever language it thinks it heard, and it hears a cough as Spanish.
          // Google's own guidance is to say this in so many words.
          systemInstruction: { parts: [{ text: `${buildSystemPrompt(persona, showSetup, 'voice', options.game)}\n\nRESPOND IN ENGLISH. YOU MUST RESPOND UNMISTAKABLY IN ENGLISH, whatever language you think you heard: a word that sounded like another language was English that you misheard.` }] },
          ...(tools ? { tools } : {}),
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          // The service must not cut the cohost off itself: when it does, the cohost says the same line again
          // from the top. Talking over it is handled in the studio, which stops the playback and reports it.
          realtimeInputConfig: {
            activityHandling: 'NO_INTERRUPTION',
            // Left to its defaults the service takes a breath, a scoff or the room for the start of
            // a sentence, answers it (once in Spanish, once in Chinese), and then waits for the end of
            // speech that was never speech. So: slow to decide someone has started, quick to decide
            // they have stopped. YAPPED_GEMINI_VAD=default puts its own settings back.
            ...(VAD === 'default' ? {} : { automaticActivityDetection: { startOfSpeechSensitivity: 'START_SENSITIVITY_LOW', endOfSpeechSensitivity: 'END_SENSITIVITY_HIGH' } }),
          },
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
        // A move still waiting for its line belongs to the reply before this one: this is a new move.
        if (toolCall?.waited) toolCall = null;
        const responses = (msg.toolCall.functionCalls as { id: string; name: string; args?: Record<string, unknown> }[]).map((call) => {
          // Now and then the service makes the same move twice in a row. The second is not a new move:
          // it gets the same answer, and the game is not told.
          const key = `${call.name}:${JSON.stringify(call.args ?? {})}`;
          if (lastMove && lastMove.key === key && Date.now() - lastMove.at < 6000) {
            handlers.onTrace?.(`the same move again (${call.name}); answered as before`);
            return { id: call.id, name: call.name, response: lastMove.response };
          }
          const raw = handlers.onToolCall?.(call.name, call.args ?? {}) ?? { ok: false, reason: 'No such action.' };
          const { mustSay, sayIt, quiet, ...result } = (typeof raw === 'object' && raw !== null ? raw : { result: raw }) as { mustSay?: string[]; sayIt?: string; quiet?: boolean; ok?: unknown; reason?: unknown };
          toolCall = {
            why: result.ok === false && typeof result.reason === 'string' ? result.reason : toolCall?.why,
            mustSay: mustSay ?? toolCall?.mustSay ?? [],
            sayIt: sayIt ?? toolCall?.sayIt,
            failed: result.ok === false || (toolCall?.failed ?? false),
            quiet: !!quiet || (toolCall?.quiet ?? false),
            waited: false,
          };
          // The service answers every result with one more reply, whatever "SILENT" is meant to do
          // (it only applies to moves that do not block, and those make it say the line twice).
          const response = { result, scheduling: 'SILENT' };
          lastMove = { key, at: Date.now(), response };
          return { id: call.id, name: call.name, response };
        });
        handlers.onTrace?.(`toolCall ${responses.map((r) => r.name).join(', ')}${speaking ? ' (after speaking)' : ''}`);
        moveAnsweredAt = Date.now();
        movedThisTurn = true;
        expected = false;
        unaskedUntil = 0; // the reply this move brings is its own, and wanted
        // Whatever the producer has been holding for the cohost goes back with the result: on a voice
        // call the result is the one thing certain to be in front of it when it speaks next, and that
        // is exactly when it needs to know the item has just been sold, or what the creator bid.
        const notes = heldNotes.splice(0);
        if (notes.length && responses.length) {
          const last = responses.at(-1)!;
          responses[responses.length - 1] = { ...last, response: { ...(last.response as Record<string, unknown>), producer: notes.join(' ') } };
        }
        send({ toolResponse: { functionResponses: responses } });
      }
      const content = msg.serverContent;
      if (!content) return;

      if (typeof content.inputTranscription?.text === 'string' && content.inputTranscription.text) {
        expected = true;
        heardAt = Date.now();
        unaskedUntil = 0; // they have spoken: whatever is said next may be the answer to them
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
        // A cue that lands while the service is busy with a reply of its own cuts that reply off, and
        // is then sometimes never answered itself.
        if (lastAsk && !speaking && Date.now() - lastAsk.at < 2500) lastAsk.eaten = true;
      }
      for (const part of content.modelTurn?.parts ?? []) {
        const audio = part.inlineData?.data;
        if (typeof audio !== 'string') continue;
        const pcm = Buffer.from(audio, 'base64');
        lastAudioAt = Date.now();
        // The reply nobody asked for, after a move the cohost had already spoken for: not played.
        if (!speaking && !suspect && !muted && !expected && Date.now() < unaskedUntil) {
          muted = { text: '' };
          unaskedUntil = 0;
          responding = true;
        }
        if (muted) continue;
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
      if (muted) muted.text += words;
      else if (suspect) {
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
        if (muted) {
          handlers.onTrace?.(`dropped a reply nobody asked for: "${muted.text.trim().slice(0, 90)}"`);
          muted = null;
        }
        responding = false;
        strikes = 0;
        lastDoneAt = Date.now();
        if (spoke) swallowed = 0;
        // A cue that cut off some reply of the service's own and was then left unanswered is asked again, once.
        if (lastAsk) {
          if (lastAsk.eaten && !spoke && !movedThisTurn && swallowed < 1) {
            swallowed += 1;
            handlers.onTrace?.('the cue was swallowed; asking it again');
            waiting.unshift(lastAsk.text);
          }
          lastAsk = null;
        }
        if (toolCall) {
          // A move made without a word is invisible on a voice call. But the words may be on their way:
          // this service is asked to move first and speak in the reply it makes next (it always makes
          // one). They may also be out already: it sometimes says the line in one reply and moves in the next.
          // Only a line said since the cue (or the creator's words) that this move answers: an older
          // line that happens to hold the same word ("saving one for something better") is not it.
          const justSaid = Date.now() - lastLine.at < 5000 && lastLine.at > Math.max(askedBefore, creatorStoppedAt) ? lastLine.text : '';
          const words = `${justSaid} ${spoke ? replyText : ''}`;
          const saidIt = toolCall.mustSay.length ? toolCall.mustSay.some((word) => says(words, word)) : !!words.trim();
          if (movedThisTurn && !spoke && !toolCall.waited && (toolCall.failed || !saidIt)) {
            // Wait for the line. If the move did not count, the result has told it why, and it puts that right itself.
            toolCall.waited = true;
            lineDueBy = Date.now() + LINE_DUE_MS;
            responding = true;
            askedAt = Date.now();
          } else if (!movedThisTurn && !spoke && toolCall.waited && !toolCall.again && (toolCall.failed || !saidIt)) {
            // The line was cut off before a word of it was out: the creator spoke in the half second
            // between the move and the words, and this service drops a reply it has not started saying.
            // The line is still owed. Their words get an answer next, and it belongs in that answer.
            toolCall.again = true;
            lineDueBy = Date.now() + LINE_AGAIN_MS;
            responding = true;
            askedAt = Date.now();
            handlers.onTrace?.('the line for that move was cut off before it began; waiting for it in the next reply');
          } else {
            const move = toolCall;
            toolCall = null;
            lineDueBy = 0;
            // If the producer already has something newer to say, that is what gets said: asking for an
            // old bid to be spoken after the item has gone is how the cohost ends up saying "Three." at nothing.
            if (move.failed || !saidIt) {
              if (waiting.length) handlers.onTrace?.('the line for that move was never said; the game has moved on');
              else waiting.push(chaseUp(move));
            }
            // The words are out and the move is made, and one more reply is coming that nobody asked for.
            else if (movedThisTurn && move.quiet) unaskedUntil = Date.now() + UNASKED_WITHIN_MS;
          }
        }
        movedThisTurn = false;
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
    unheard(text) {
      if (!ready || closed) return false;
      // Only when the service really has gone deaf: it has written down nothing the creator said
      // lately, and it is not in the middle of answering them.
      if (Date.now() - heardAt < 4000 || speaking || Date.now() < playbackEndsAt) return false;
      handlers.onTrace?.(`did not hear the creator; passing on what the producer heard: "${text.slice(0, 100)}"`);
      creatorStoppedAt = Date.now();
      heardAt = Date.now();
      ask(text, true);
      return true;
    },
    creatorTalkingFor: () => (creatorSpeaking ? Date.now() - creatorStartedAt : 0),
    floorBusy() {
      const now = Date.now();
      // A reply that never comes, or that starts and is never finished, must not freeze the session:
      // everything else waits on the cohost having the floor. (A whole game once hung on this.)
      if (lineDueBy && now > lineDueBy && !speaking) {
        // The move was made and the words for it never came: ask for them.
        lineDueBy = 0;
        responding = false;
        const move = toolCall;
        toolCall = null;
        if (move) {
          handlers.onTrace?.('the line for that move never came; asking for it');
          ask(chaseUp(move));
        }
      }
      const neverCame = responding && !speaking && now - Math.max(askedAt, heardAt) > REPLY_GIVE_UP_MS && now - lastHeardAt > 1500;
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
        muted = null;
        movedThisTurn = false;
        lineDueBy = 0;
        replyText = '';
        lastDoneAt = now;
        strikes += 1;
        if (strikes >= 2) {
          // Twice in a row means the connection is dead in all but name. Drop it; it is reopened and resumed.
          strikes = 0;
          handlers.onTrace?.('no answer twice in a row; reconnecting');
          ws.terminate();
        } else if (waiting.length) ask(waiting.pop()!);
        // Nothing is queued to shake it loose, and a reply that hangs leaves the service answering
        // nobody until something is typed at it. So something is.
        else ask('PRODUCER: You went quiet. If they said something you have not answered, answer it now, to their face, in one short sentence. If not, pick up where the two of you left off, in a few words.');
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
