import { LIVE_SAMPLE_RATE, type Persona } from '@yapped/shared';
import { buildSystemPrompt, rehearsal } from '../cohost/persona.js';
import { env } from '../env.js';
import { UserError } from '../http-util.js';
import { claudeClient, claudeCost } from '../llm/claude.js';
import type { LiveCohost, LiveCohostHandlers, LiveCohostOptions } from './grok-voice.js';

/**
 * The cohost as a chain of three, not one voice model: the producer's own ears (Whisper, on this
 * computer) write down what the creator said, Claude writes the cohost's line, and ElevenLabs says it.
 *
 * What it buys over a voice-to-voice model: the line is text before it is sound, written by a model
 * that holds a long character far better, and the voice is one the creator chose. What it gives up:
 * Claude gets the creator's words and not their tone, and every reply waits for the sentence to be
 * written down first (about a second after their last word) before a word of the answer is written.
 *
 * Measured from this computer on 2026-11-24, twenty lines: ElevenLabs v4 Turbo's first sound came 221 ms
 * after the text was sent (slowest 401 ms). The same model through fal took 2.2 s a line, which is why
 * this talks to ElevenLabs itself.
 */

export type ChainWriter = 'sonnet' | 'haiku';

const WRITERS: Record<ChainWriter, string> = { sonnet: 'claude-sonnet-5-5', haiku: 'claude-haiku-5-5' };
/** The creator's first choice of voice for the cohost (2026-11-24). A persona's own `chainVoice`, or ELEVENLABS_VOICE, comes first. */
const DEFAULT_VOICE = 'QCOsaFukRxK1IUh7WVlM';
const TTS_MODEL = 'eleven_v4_turbo';
/** Dollars a character of speech, at ElevenLabs' list price for the model above ($40 a million). */
const TTS_USD_PER_CHAR = 40 / 1_000_000;
const BYTES_PER_MS = (LIVE_SAMPLE_RATE * 2) / 1000;
/** A conversation is carried whole until it is this many turns long, and then loses its oldest stretch in one go: trimmed a turn at a time, nothing read before would ever be read from the cache. */
const TURNS_KEPT = 120;
const TURNS_DROPPED = 40;

export const chainReady = () => !!env('ELEVENLABS_API_KEY') && !!(env('ANTHROPIC_API_KEY') || env('ANTHROPIC_AUTH_TOKEN'));

export const SPOKEN_BY_A_VOICE = `HOW YOUR WORDS BECOME SOUND
Whatever you write is said out loud by a voice the moment you write it, so write only the words you say: no stage directions, no asterisks, no emoji, no quotation marks round your own line, no "Gremlin:" in front of it.
The voice can act. Now and then, where a person really would, put ONE of these in square brackets where it happens: [laughs] [chuckles] [sighs] [gasps] [groans] [whispers] [sarcastically] [excited] [annoyed] [deadpan]. Most lines have none. Never two in a line, and never one to decorate a line that is not felt.
You are not hearing the creator's voice: their words reach you written down by a transcriber. It mishears now and then, and it cannot tell you their tone. If a line of theirs makes no sense, say "Huh?" or "What?" the way anyone would.
A line that starts with PRODUCER: is the producer in your ear, not the creator. Nobody else hears it. Never answer it out loud and never repeat it.

HOW MUCH YOU SAY
One or two short sentences, and most of your lines are under twelve words. Three sentences only when the producer says to let it run. A size the producer gives you is a limit, not a suggestion: "three to six words" is at most six words.
A number said out loud is a bid. Say one only as your own bid. Never say their price or yours in passing ("you paid eight for that"), and never start a line with a number unless you are bidding it.`;

/** No reply is said past this many sentences, whatever was written: Haiku wrote one of 46 words in its first game. */
const MOST_SENTENCES = 4;

/** A sentence's worth of what is being written, as soon as there is one: the voice starts on it while the rest is still coming. */
export function takeSentences(buffer: string, over: boolean): { sentences: string[]; rest: string } {
  const sentences: string[] = [];
  let rest = buffer;
  for (;;) {
    // The end of a sentence, and then a space or the end of what there is. (Not a full stop inside a
    // number, and not one that has nothing after it yet: "Mr." and "3.5" both wait for what follows.)
    const end = /[.!?…]+["')\]]*\s+(?=\S)/.exec(rest);
    if (!end) break;
    const cut = end.index + end[0].length;
    const sentence = rest.slice(0, cut).trim();
    // A tag alone is not a sentence: it goes with the words after it.
    if (sentence.replace(/\[[^\]]*\]/g, '').trim().length < 2) break;
    sentences.push(sentence);
    rest = rest.slice(cut);
  }
  if (over && rest.trim()) {
    sentences.push(rest.trim());
    rest = '';
  }
  return { sentences, rest };
}

/** The line as it is read and captioned: without the directions to the voice. */
export const withoutTags = (line: string) => line.replace(/\s*(?:\[[^\]]*\]|\*[^*]{1,30}\*)\s*/g, ' ').replace(/\s+/g, ' ').replace(/\s+([.,!?])/g, '$1').trim();

type Turn = { role: 'user' | 'assistant'; content: string | Record<string, unknown>[] };

export function openChainCohost(writer: ChainWriter, persona: Persona, showSetup: string, handlers: LiveCohostHandlers, options: LiveCohostOptions = {}): LiveCohost {
  const ttsKey = env('ELEVENLABS_API_KEY');
  if (!ttsKey) throw new UserError('This voice needs an ELEVENLABS_API_KEY. Add it to the .env file and restart the engine.');
  const model = WRITERS[writer];
  const voice = options.voice ?? env('ELEVENLABS_VOICE') ?? (persona as { chainVoice?: string }).chainVoice ?? DEFAULT_VOICE;
  const client = claudeClient({ maxRetries: 1, timeout: 30_000 });
  const system = `${buildSystemPrompt(persona, showSetup, 'voice', options.game)}\n\n${SPOKEN_BY_A_VOICE}`;
  const tools = (options.tools ?? []).map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.parameters }));

  let closed = false;
  // The conversation so far, as Claude is shown it. A few of the cohost's own lines are planted first,
  // as on the other services: how it sounds is caught from what it has "already said".
  const turns: Turn[] = rehearsal(persona, 5, options.game).flatMap((turn) => [
    { role: 'user' as const, content: turn.creator },
    { role: 'assistant' as const, content: turn.cohost },
  ]);
  /** What the producer has told it and it has not been shown yet. Named ones replace each other. */
  let notes: { text: string; name?: string; passing: boolean }[] = [];
  /** What the creator has said and it has not been shown yet. */
  let said: string[] = [];

  let creatorSpeaking = false;
  let creatorStartedAt = 0;
  let creatorStoppedAt = Date.now();
  let waitingSince: number | null = null;
  let replyNumber = 0;
  let holding = 0;
  let overTalkNext = false;
  let lastDoneAt = Date.now();
  let playbackEndsAt = 0;

  /** The reply being written and said. Only one at a time; a newer one stops it. */
  let current: { id: number; stop: AbortController; started: boolean; text: string; audioBytes: number; startedAt: number; done: boolean } | null = null;
  let wantAnother = false;

  const fail = (message: string) => {
    if (!closed) handlers.onEvent({ type: 'error', message });
  };

  // The service says nothing about the creator's voice: the microphone does. The studio is told when
  // they start and stop, as it is by a voice model that hears them itself.
  const watch = setInterval(() => {
    const talking = options.creatorTalking?.() ?? false;
    if (talking === creatorSpeaking) return;
    creatorSpeaking = talking;
    if (talking) {
      creatorStartedAt = Date.now();
      handlers.onEvent({ type: 'you-start' });
    } else {
      creatorStoppedAt = waitingSince = Date.now();
      handlers.onEvent({ type: 'you-stop' });
    }
  }, 80);
  watch.unref?.();

  /** One sentence, said: its sound as it arrives, in the session's own format. */
  async function speak(text: string, before: string, stop: AbortSignal, onAudio: (pcm: Buffer) => void): Promise<void> {
    const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voice}/stream?output_format=pcm_${LIVE_SAMPLE_RATE}`, {
      method: 'POST',
      headers: { 'xi-api-key': ttsKey!, 'Content-Type': 'application/json' },
      // What it said just before, so a second sentence carries on in the same breath and mood.
      body: JSON.stringify({ text, model_id: TTS_MODEL, ...(before ? { previous_text: before } : {}) }),
      signal: stop,
    });
    if (!res.ok || !res.body) throw new Error(`ElevenLabs answered ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`);
    let odd: Buffer | null = null; // half a sample left over from the last piece
    for await (const piece of res.body as unknown as AsyncIterable<Uint8Array>) {
      let pcm: Buffer = odd ? Buffer.concat([odd, Buffer.from(piece)]) : Buffer.from(piece);
      odd = pcm.length % 2 ? Buffer.from(pcm.subarray(pcm.length - 1)) : null;
      if (odd) pcm = pcm.subarray(0, pcm.length - 1);
      if (pcm.length) onAudio(pcm);
    }
  }

  /** Put what is waiting in front of it, and return what to add for this one answer only. */
  function gather(): string {
    const lines: string[] = [];
    const kept = notes.filter((note) => !note.passing).map((note) => `PRODUCER: ${note.text}`);
    const passing = notes.filter((note) => note.passing).map((note) => `PRODUCER: ${note.text}`);
    notes = [];
    // In the order it happened as nearly as can be told: what the producer made of their words rides
    // with the words (a bid's standing, a boast to hold on to), so the words come first.
    lines.push(...said, ...kept);
    said = [];
    if (lines.length) turns.push({ role: 'user', content: lines.join('\n') });
    return passing.join('\n');
  }

  async function reply(overTalk: boolean): Promise<void> {
    const stop = new AbortController();
    const mine = { id: ++replyNumber, stop, started: false, text: '', audioBytes: 0, startedAt: 0, done: false };
    current = mine;
    const askedAt = waitingSince;
    const began = Date.now();
    const passing = gather();
    if (turns.length > TURNS_KEPT) turns.splice(0, TURNS_DROPPED + (turns[TURNS_DROPPED]?.role === 'assistant' ? 1 : 0));
    if (turns[turns.length - 1]?.role !== 'user' && !passing) turns.push({ role: 'user', content: 'PRODUCER: Go on.' });

    // Sentences go to the voice as they are finished, and are heard in the order they were written.
    let line: Promise<void> = Promise.resolve();
    const fetches: Promise<void>[] = [];
    let wroteAt = 0; // when the first word of it was written
    let sentencesSaid = 0;
    let cutShort = false; // it wrote more than is said
    const kept: string[] = []; // what of this round's writing goes to the voice
    let spoken = '';
    let chars = 0;
    const say = (written: string) => {
      if (sentencesSaid >= MOST_SENTENCES) return void (cutShort = true);
      sentencesSaid += 1;
      kept.push(written);
      // A direction written the way a script has it (*scoffs*) is one to the voice, not a word to say.
      const sentence = written.replace(/\*([^*]{1,30})\*/g, '[$1]');
      const clean = withoutTags(sentence);
      if (!clean) return;
      const before = spoken;
      spoken = `${spoken} ${clean}`.trim();
      chars += sentence.length;
      const sound: Buffer[] = [];
      let live = false; // this sentence's turn to be heard has come
      const out = (pcm: Buffer) => {
        if (stop.signal.aborted || closed) return;
        if (!mine.started) {
          mine.started = true;
          mine.startedAt = Date.now();
          handlers.onTrace?.(`chain: first sound ${Date.now() - began} ms after it was asked, first word at ${wroteAt - began} ms (${writer})`);
          handlers.onEvent({ type: 'cohost-start', reply: mine.id, latencyMs: askedAt === null ? null : Date.now() - askedAt, ...(overTalk ? { overTalk: true } : {}) });
          waitingSince = null;
        }
        mine.audioBytes += pcm.length;
        // Sound arrives faster than it plays, so it goes on playing after the reply is "done".
        playbackEndsAt = options.instantPlayback ? Date.now() : mine.startedAt + mine.audioBytes / BYTES_PER_MS;
        handlers.onAudio(pcm);
      };
      // Asked for ahead of its turn, so the second sentence is ready when the first has been heard, but
      // never more than two at once: the plan this was built on allows three requests at a time, and
      // the fourth sentence of one reply was refused.
      const gate = fetches.length >= 2 ? fetches[fetches.length - 2]!.catch(() => undefined) : Promise.resolve();
      const fetched = gate.then(() => (stop.signal.aborted ? undefined : speak(sentence, before, stop.signal, (pcm) => (live ? out(pcm) : sound.push(pcm)))));
      fetched.catch(() => undefined);
      fetches.push(fetched);
      line = line.then(async () => {
        if (stop.signal.aborted) return;
        // Its words go out as its voice starts: the caption, the game and the record all read them.
        mine.text = `${mine.text} ${clean}`.trim();
        handlers.onEvent({ type: 'cohost-text', delta: mine.text === clean ? clean : ` ${clean}` });
        live = true;
        for (const pcm of sound.splice(0)) out(pcm);
        await fetched;
      });
      // A reply that is stopped part way leaves this to fail with nobody waiting on it, and a failure
      // nobody is waiting on stops the whole engine: it did, in the first game played on this
      // (2026-11-24), when a cue arrived on top of an answer whose voice had been asked for.
      line.catch(() => undefined);
    };

    try {
      for (let round = 0; round < 4; round++) {
        const messages = passing ? [...turns, { role: 'user' as const, content: passing }] : turns;
        const stream = client.messages.stream(
          {
            model,
            max_tokens: 1000,
            // No thinking before a line: a second of thought is a second of dead air. (Sonnet 5.5 will
            // not take "disabled"; this is its way of saying the same.)
            thinking: (writer === 'sonnet' ? { type: 'between_tools' } : { type: 'disabled' }) as never,
            output_config: { effort: 'low' },
            system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
            cache_control: { type: 'ephemeral' },
            ...(tools.length && (round > 0 || (options.toolsNow?.() ?? true)) ? { tools: tools as never } : {}),
            messages: messages as never,
          },
          { signal: stop.signal },
        );
        let buffer = '';
        stream.on('text', (delta) => {
          if (!wroteAt) wroteAt = Date.now();
          buffer += delta;
          const { sentences, rest } = takeSentences(buffer, false);
          buffer = rest;
          for (const sentence of sentences) say(sentence);
        });
        const message = await stream.finalMessage();
        for (const sentence of takeSentences(buffer, true).sentences) say(sentence);
        // Counted as the voice services are: what was read, with what came from the cache at its
        // price, and the voice's characters turned into the tokens that would cost the same.
        const usd = claudeCost(message.model, message.usage) ?? 0;
        handlers.onUsage?.({ input_tokens: Math.round((usd / (writer === 'sonnet' ? 2 : 0.1)) * 1e6), output_tokens: 0, chain: { model: message.model, ...message.usage, usd } });
        if (message.stop_reason === 'refusal') throw new Error(`Claude declined to answer (${message.stop_details?.category ?? 'no reason given'})`);
        const calls = message.content.filter((block) => block.type === 'tool_use');
        // What was written and not said was never said: the conversation keeps only what went to the voice.
        turns.push({ role: 'assistant', content: cutShort && !calls.length ? kept.join(' ') : (message.content as never) });
        if (!calls.length) break;
        const results = calls.map((call) => {
          const raw = handlers.onToolCall?.(call.name, (call.input ?? {}) as Record<string, unknown>) ?? { ok: false, reason: 'No such action.' };
          const { mustSay, sayIt, quiet: _quiet, ...result } = (typeof raw === 'object' && raw !== null ? raw : { result: raw }) as { mustSay?: string[]; sayIt?: string; quiet?: boolean };
          // A move made without a word is invisible on a call: it is told what still has to be heard.
          const owed = mustSay?.length && !mustSay.some((word) => spoken.toLowerCase().includes(word.toLowerCase())) ? { say_now: sayIt ?? `Say it out loud now, once, your way: ${mustSay[0]}.` } : {};
          return { type: 'tool_result', tool_use_id: call.id, content: JSON.stringify({ ...result, ...owed }) };
        });
        turns.push({ role: 'user', content: results });
      }
      await line;
      if (chars) handlers.onUsage?.({ input_tokens: 0, output_tokens: Math.round(((chars * TTS_USD_PER_CHAR) / (writer === 'sonnet' ? 10 : 0.5)) * 1e6), chain: { voice: TTS_MODEL, chars } });
    } catch (err) {
      if (!stop.signal.aborted && !closed) {
        handlers.onTrace?.(`chain: the reply failed: ${err instanceof Error ? err.message : err}`);
        // Half a turn must not be left behind: a conversation that ends on a call with no result is refused.
        while (turns.length && turns[turns.length - 1]!.role === 'assistant' && Array.isArray(turns[turns.length - 1]!.content) && (turns[turns.length - 1]!.content as { type?: string }[]).some((block) => block.type === 'tool_use')) turns.pop();
        if (!mine.started) fail(`The cohost could not answer: ${err instanceof Error ? err.message : 'unknown error'}`);
      }
    } finally {
      mine.done = true;
      lastDoneAt = Date.now();
      if (mine.started && !stop.signal.aborted) handlers.onEvent({ type: 'cohost-done' });
      if (current === mine) current = null;
      if (wantAnother && !closed) {
        wantAnother = false;
        if (said.length || notes.length) void reply(false);
      }
    }
  }

  /** Ask for a reply: now, or after the one being written if that has already started to be heard. */
  function respond(overTalk = false) {
    if (closed) return;
    if (current && !current.done) {
      // Not a word of it is out yet: it is written again with what has just come in, so there is one
      // answer to everything and not two in a row.
      if (!current.started) {
        current.stop.abort();
        // What it had written was never said. If it made a move on the way, the move stands in the conversation.
        const last = turns[turns.length - 1];
        if (last?.role === 'assistant' && typeof last.content !== 'string' && !(last.content as { type?: string }[]).some((block) => block.type === 'tool_use')) turns.pop();
        current = null;
      } else {
        wantAnother = true;
        return;
      }
    }
    void reply(overTalk || overTalkNext);
    overTalkNext = false;
  }

  // Nothing to connect to: it is ready as soon as whoever opened it has taken hold of it.
  setTimeout(() => {
    if (!closed) handlers.onEvent({ type: 'ready', voice });
  }, 0);

  return {
    appendAudio() {
      // The producer's ears hear the microphone; what they write down arrives through heard().
    },
    heard(text, answer = true) {
      if (closed || !text.trim()) return;
      said.push(text.trim());
      handlers.onSent?.('asked', text.trim());
      if (answer) respond();
    },
    unheard(text) {
      this.heard?.(text, true);
      return true;
    },
    sendText(text) {
      if (closed) return;
      creatorStoppedAt = waitingSince = Date.now();
      said.push(text);
      handlers.onSent?.('asked', text);
      respond();
    },
    note(text, answer = false, delayMs = 0, passes) {
      const name = typeof passes === 'string' ? passes : undefined;
      if (name) notes = notes.filter((note) => note.name !== name);
      if (!text) return;
      notes.push({ text, ...(name ? { name } : {}), passing: passes === true });
      if (answer) handlers.onSent?.('asked', `PRODUCER: ${text}`);
      if (!answer) return;
      if (delayMs <= 0) return respond();
      // A person does not always answer at once. The pause is real silence, held here.
      holding += 1;
      setTimeout(() => {
        holding -= 1;
        // If the creator started talking during the pause, the reply to them covers it.
        if (!closed && !creatorSpeaking) respond();
      }, delayMs);
    },
    remember(text) {
      notes.push({ text, passing: false });
    },
    interject(text) {
      if (closed) return;
      notes.push({ text, passing: false });
      overTalkNext = true;
      respond(true);
    },
    creatorTalkingFor: () => (creatorSpeaking ? Date.now() - creatorStartedAt : 0),
    interrupted(playedMs) {
      const cut = current;
      playbackEndsAt = Date.now();
      // Whatever of it is still being written or fetched is never heard.
      if (cut && !cut.done) cut.stop.abort();
      const last = [...turns].reverse().find((turn) => turn.role === 'assistant');
      const text = cut?.text ?? (typeof last?.content === 'string' ? last.content : '');
      const totalMs = (cut?.audioBytes ?? 0) / BYTES_PER_MS;
      if (!text || (totalMs && playedMs >= totalMs - 250 && cut?.done)) return;
      const upTo = Math.floor(text.length * Math.max(0, Math.min(1, totalMs ? playedMs / totalMs : 0)));
      const heardPart = text.slice(0, text.lastIndexOf(' ', upTo) + 1).trim();
      notes.push({
        text: heardPart
          ? `The creator cut you off. The only part of your last reply anyone heard was: "${heardPart}" The rest was never said, so do not refer back to it.`
          : 'The creator cut you off before any of your last reply was heard. It was never said, so do not refer back to it.',
        passing: false,
      });
    },
    floorBusy: () => creatorSpeaking || (!!current && !current.done) || holding > 0 || Date.now() < playbackEndsAt,
    quietSince: () => Math.max(creatorStoppedAt, lastDoneAt, playbackEndsAt),
    close() {
      if (closed) return;
      closed = true;
      clearInterval(watch);
      current?.stop.abort();
    },
  };
}
