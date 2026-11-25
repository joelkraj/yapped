import { LIVE_SAMPLE_RATE, type Persona } from '@yapped/shared';
import { buildSystemPrompt, rehearsal } from '../cohost/persona.js';
import { env } from '../env.js';
import { UserError } from '../http-util.js';
import { claudeClient, claudeCost } from '../llm/claude.js';
import type { LiveCohost, LiveCohostHandlers, LiveCohostOptions } from './grok-voice.js';

/**
 * The cohost as a chain of three, not one voice model: the producer's own ears (Whisper, on this
 * computer) write down what the creator said, a language model writes the cohost's line, and
 * ElevenLabs says it.
 *
 * What it buys over a voice-to-voice model: the line is text before it is sound, written by a model
 * that holds a long character far better, and the voice is one the creator chose. What it gives up:
 * the writer gets the creator's words and not their tone, and every reply waits for the sentence to
 * be written down first (about a second after their last word) before a word of the answer is written.
 *
 * Measured from this computer on 2026-11-24, twenty lines: ElevenLabs v4 Turbo's first sound came 221 ms
 * after the text was sent (slowest 401 ms). The same model through fal took 2.2 s a line, which is why
 * this talks to ElevenLabs itself.
 *
 * The first three real games (the same evening): from the creator's last word to its first sound,
 * 2.2 s with Haiku and 3.3 s with Sonnet against Gemini Live's 1.5 s; $1.27 and $3.42 an hour against
 * $7.22. The creator liked Gemini Live best, then Sonnet, then Haiku.
 */

export type ChainWriter = 'sonnet' | 'haiku' | 'sol';

/**
 * Who writes. The prices are dollars a million tokens, in and out (what is read from the cache costs a
 * twentieth of `inUsd` on both services). `most` is how many sentences of a reply are said: usually,
 * and when the producer has said to let it run.
 */
const WRITERS: Record<ChainWriter, { model: string; by: 'claude' | 'openai'; inUsd: number; outUsd: number; most: [usual: number, long: number] }> = {
  // (Sonnet's lines ran to a median of nine words in its first real game, against five in the Shorts this is measured against.)
  sonnet: { model: 'claude-sonnet-5-5', by: 'claude', inUsd: 2, outUsd: 10, most: [2, 3] },
  // (Haiku wrote a line of 46 words in its first game, and was talking for 58% of its first real one.)
  haiku: { model: 'claude-haiku-5-5', by: 'claude', inUsd: 0.1, outUsd: 0.5, most: [2, 3] },
  sol: { model: 'gpt-6.2-sol', by: 'openai', inUsd: 2, outUsd: 10, most: [2, 3] },
};
/** The creator's first choice of voice for the cohost (2026-11-24). A persona's own `chainVoice`, or ELEVENLABS_VOICE, comes first. */
const DEFAULT_VOICE = 'QCOsaFukRxK1IUh7WVlM';
const TTS_MODEL = 'eleven_v4_turbo';
/** Dollars a character of speech, at ElevenLabs' list price for the model above ($40 a million). */
const TTS_USD_PER_CHAR = 40 / 1_000_000;
const BYTES_PER_MS = (LIVE_SAMPLE_RATE * 2) / 1000;
/** A conversation is carried whole until it is this many turns long, and then loses its oldest stretch in one go: trimmed a turn at a time, nothing read before would ever be read from the cache. */
const TURNS_KEPT = 120;
const TURNS_DROPPED = 40;
/** A sentence that looks finished is taken as finished when nothing more is written for this long: a one-sentence reply does not wait for the writer to say it is done. */
const SENTENCE_SETTLES_MS = 140;

export const chainReady = (writer: ChainWriter = 'sonnet') =>
  !!env('ELEVENLABS_API_KEY') && (WRITERS[writer].by === 'openai' ? !!env('OPENAI_API_KEY') : !!(env('ANTHROPIC_API_KEY') || env('ANTHROPIC_AUTH_TOKEN')));

export const SPOKEN_BY_A_VOICE = `HOW YOUR WORDS BECOME SOUND
Whatever you write is said out loud by a voice the moment you write it, so write only the words you say: no stage directions, no asterisks, no emoji, no quotation marks round your own line, no "Gremlin:" in front of it.
The voice can act. Now and then, where a person really would, put ONE of these in square brackets where it happens: [laughs] [chuckles] [sighs] [gasps] [groans] [whispers] [sarcastically] [excited] [annoyed] [deadpan]. Most lines have none. Never two in a line, and never one to decorate a line that is not felt.
You are not hearing the creator's voice: their words reach you written down by a transcriber. It mishears now and then, and it cannot tell you their tone. If a line of theirs makes no sense, say "Huh?" or "What?" the way anyone would.
A line that starts with PRODUCER: is the producer in your ear, not the creator. Nobody else hears it. Never answer it out loud and never repeat it.

HOW MUCH YOU SAY
One or two short sentences, and most of your lines are under twelve words. Three sentences only when the producer says to let it run. A size the producer gives you is a limit, not a suggestion: "three to six words" is at most six words.
A number said out loud is a bid. Say one only as your own bid. Never say their price or yours in passing ("you paid eight for that"), and never start a line with a number unless you are bidding it.
Their name is for the moments that matter: about one line in eight. A name on every line is a tic.
A thing you have said twice is spent. Make the point a new way or make a new point.

HOW TWO PEOPLE PLAY THIS ON CAMERA
Watch two friends do it and most of what they say is tiny: "Six." "Seven." "Take it." "Oh, come on." "No it's not!" A full sentence is the exception, and it earns its place.
When you raise in the middle of a bidding war, it is the number and nothing else, most of the time.
A line that answers their bid has one of two things in it: a higher number, or the words that give the thing up ("take it", "keep it", "it's yours", "I'm out"). "Take it. Enjoy your movies." A line with neither leaves the item hanging and the game waiting.
When a thing is read out you mostly go straight to the number; they do, seven times in eight. Now and then your opinion rides in with the bid: "Great course. I'll go two."
When an item has gone, one short line that gives something away: what you were up to ("I was trying to get you to eight."), how it feels ("I wanted that."), or what you make of what they just bought. If they say something back, answer that, in a few words.
You disagree out loud and you laugh out loud. "Mushroom Gorge blows." "No it does not!"`;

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

/** Whether what has been written so far ends where a sentence would: words, and then a stop. */
export const looksFinished = (buffer: string) => /[.!?…]["')\]]*\s*$/.test(buffer) && withoutTags(buffer).length >= 2;

/** The line as it is read and captioned: without the directions to the voice. */
export const withoutTags = (line: string) => line.replace(/\s*(?:\[[^\]]*\]|\*[^*]{1,30}\*)\s*/g, ' ').replace(/\s+/g, ' ').replace(/\s+([.,!?])/g, '$1').trim();

const SMALL = new Set(['the', 'a', 'an', 'of', 'to', 'for', 'and', 'or', 'but', 'is', 'it', 'its', "it's", 'i', "i'm", 'you', "you're", 'your', 'my', 'me', 'that', "that's", 'this', 'in', 'on', 'at', 'with', 'not', 'no', 'so', 'do', 'got', 'get', 'have', 'what', 'are', 'was', 'be', 'just']);

/**
 * What it has started doing in every line, to be told once before its next: the creator's name said
 * line after line, and a phrase it keeps coming back to. (Haiku's first real game: "Joel" in 35 lines of
 * 50, and "ten years of food" ten times.) Its last ten lines are what is looked at.
 */
export function habits(lines: string[]): string {
  const recent = lines.slice(-10).map((line) => withoutTags(line));
  const out: string[] = [];
  // A name called out: after a comma, or opening the line before one.
  const names = new Map<string, number>();
  for (const line of recent.slice(-4)) {
    for (const match of line.matchAll(/(?:,\s+([A-Z][a-z]+)\b(?=[.?!,]|$))|(?:^([A-Z][a-z]+),)/g)) {
      const name = match[1] ?? match[2]!;
      names.set(name, (names.get(name) ?? 0) + 1);
    }
  }
  const called = [...names].find(([, count]) => count >= 2)?.[0];
  if (called) out.push(`You have said "${called}" in most of your last few lines. Not in this one.`);
  // Three words in a row that have come up in three of its lines.
  const seen = new Map<string, number>();
  for (const line of recent) {
    const words = line.toLowerCase().replace(/[^a-z0-9' -]/g, ' ').split(/\s+/).filter(Boolean);
    const mine = new Set<string>();
    for (let i = 0; i + 3 <= words.length; i++) {
      const three = words.slice(i, i + 3);
      if (three.filter((word) => !SMALL.has(word)).length >= 2) mine.add(three.join(' '));
    }
    for (const phrase of mine) seen.set(phrase, (seen.get(phrase) ?? 0) + 1);
  }
  const worn = [...seen].filter(([, count]) => count >= 3).sort((a, b) => b[1] - a[1]).map(([phrase]) => phrase);
  // (Overlapping threes of one phrase, "ten years of" and "years of food", are one habit.)
  const spent = worn.filter((phrase, i) => !worn.slice(0, i).some((other) => other.split(' ').filter((word) => phrase.split(' ').includes(word)).length >= 2)).slice(0, 2);
  if (spent.length) out.push(`You keep saying ${spent.map((phrase) => `"${phrase}"`).join(' and ')}. That is spent: not again in this game.`);
  return out.join(' ');
}

interface Call {
  id: string;
  name: string;
  input: Record<string, unknown>;
}
/** One turn of the conversation, as either service can be shown it. `raw` is Claude's own account of its turn, shown back to Claude as it was. */
type Turn = { role: 'user'; content: string } | { role: 'assistant'; content: string; calls?: Call[]; raw?: unknown } | { role: 'tool'; results: { id: string; content: string }[] };
interface Written {
  text: string;
  calls: Call[];
  /** What the writing cost, in dollars, and the service's own count for the log. */
  usd: number;
  counted: Record<string, unknown>;
  raw?: unknown;
}
type CohostToolSpec = { name: string; description: string; parameters: Record<string, unknown> };

export function openChainCohost(writer: ChainWriter, persona: Persona, showSetup: string, handlers: LiveCohostHandlers, options: LiveCohostOptions = {}): LiveCohost {
  const ttsKey = env('ELEVENLABS_API_KEY');
  if (!ttsKey) throw new UserError('This voice needs an ELEVENLABS_API_KEY. Add it to the .env file and restart the engine.');
  const who = WRITERS[writer];
  if (who.by === 'openai' && !env('OPENAI_API_KEY')) throw new UserError('This voice needs an OPENAI_API_KEY. Add it to the .env file and restart the engine.');
  const voice = options.voice ?? env('ELEVENLABS_VOICE') ?? (persona as { chainVoice?: string }).chainVoice ?? DEFAULT_VOICE;
  const client = who.by === 'claude' ? claudeClient({ maxRetries: 1, timeout: 30_000 }) : null;
  const system = `${buildSystemPrompt(persona, showSetup, 'voice', options.game)}\n\n${SPOKEN_BY_A_VOICE}`;
  const tools: CohostToolSpec[] = options.tools ?? [];

  let closed = false;
  // The conversation so far, as the writer is shown it. A few of the cohost's own lines are planted
  // first, as on the other services: how it sounds is caught from what it has "already said".
  const turns: Turn[] = rehearsal(persona, 5, options.game).flatMap((turn) => [
    { role: 'user' as const, content: turn.creator },
    { role: 'assistant' as const, content: turn.cohost },
  ]);
  /** What it has said out loud in this session, for catching its habits. */
  const lines: string[] = [];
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
    const ask = () =>
      fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voice}/stream?output_format=pcm_${LIVE_SAMPLE_RATE}`, {
        method: 'POST',
        headers: { 'xi-api-key': ttsKey!, 'Content-Type': 'application/json' },
        // What it said just before, so a second sentence carries on in the same breath and mood.
        body: JSON.stringify({ text, model_id: TTS_MODEL, ...(before ? { previous_text: before } : {}) }),
        signal: stop,
      });
    // Tried once more if it could not be reached, or was busy: a sentence that is written and never said is a hole in the line.
    let res = await ask().catch((err) => {
      if (stop.aborted) throw err;
      return null;
    });
    if (!res || res.status === 429 || res.status >= 500) {
      handlers.onTrace?.(`chain: the voice did not answer (${res ? res.status : 'no connection'}); asking once more`);
      await new Promise((resolve) => setTimeout(resolve, 300));
      res = await ask();
    }
    if (!res.ok || !res.body) throw new Error(`ElevenLabs answered ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`);
    let odd: Buffer | null = null; // half a sample left over from the last piece
    for await (const piece of res.body as unknown as AsyncIterable<Uint8Array>) {
      let pcm: Buffer = odd ? Buffer.concat([odd, Buffer.from(piece)]) : Buffer.from(piece);
      odd = pcm.length % 2 ? Buffer.from(pcm.subarray(pcm.length - 1)) : null;
      if (odd) pcm = pcm.subarray(0, pcm.length - 1);
      if (pcm.length) onAudio(pcm);
    }
  }

  /** Claude writes: no thinking before a line, since a second of thought is a second of dead air. (Sonnet 5.5 will not take "disabled"; "between_tools" is its way of saying the same.) */
  async function claudeWrites(shown: Turn[], withTools: boolean, stop: AbortSignal, onText: (delta: string) => void): Promise<Written> {
    const messages = shown.map((turn) =>
      turn.role === 'tool'
        ? { role: 'user', content: turn.results.map((result) => ({ type: 'tool_result', tool_use_id: result.id, content: result.content })) }
        : turn.role === 'assistant'
          ? { role: 'assistant', content: turn.raw ?? (turn.content || '(nothing)') }
          : { role: 'user', content: turn.content },
    );
    const stream = client!.messages.stream(
      {
        model: who.model,
        max_tokens: 1000,
        thinking: (writer === 'sonnet' ? { type: 'between_tools' } : { type: 'disabled' }) as never,
        output_config: { effort: 'low' },
        system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
        cache_control: { type: 'ephemeral' },
        ...(withTools ? { tools: tools.map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.parameters })) as never } : {}),
        messages: messages as never,
      },
      { signal: stop },
    );
    stream.on('text', onText);
    const message = await stream.finalMessage();
    if (message.stop_reason === 'refusal') throw new Error(`Claude declined to answer (${message.stop_details?.category ?? 'no reason given'})`);
    const calls = message.content.flatMap((block) => (block.type === 'tool_use' ? [{ id: block.id, name: block.name, input: (block.input ?? {}) as Record<string, unknown> }] : []));
    const text = message.content.map((block) => (block.type === 'text' ? block.text : '')).join('');
    return { text, calls, usd: claudeCost(message.model, message.usage) ?? 0, counted: { model: message.model, ...message.usage }, raw: message.content };
  }

  /** OpenAI writes. GPT-6.2 Sol will not write with no thinking at all: "low" is the least it takes. */
  async function openaiWrites(shown: Turn[], withTools: boolean, stop: AbortSignal, onText: (delta: string) => void): Promise<Written> {
    const messages: Record<string, unknown>[] = [{ role: 'system', content: system }];
    for (const turn of shown) {
      if (turn.role === 'tool') for (const result of turn.results) messages.push({ role: 'tool', tool_call_id: result.id, content: result.content });
      else if (turn.role === 'assistant')
        messages.push({ role: 'assistant', content: turn.content || null, ...(turn.calls?.length ? { tool_calls: turn.calls.map((call) => ({ id: call.id, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.input) } })) } : {}) });
      else messages.push({ role: 'user', content: turn.content });
    }
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env('OPENAI_API_KEY')}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: who.model,
        stream: true,
        stream_options: { include_usage: true },
        max_completion_tokens: 1500,
        reasoning_effort: 'low',
        ...(withTools ? { tools: tools.map((tool) => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.parameters } })) } : {}),
        messages,
      }),
      signal: stop,
    });
    if (!res.ok || !res.body) throw new Error(`OpenAI answered ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`);
    let text = '';
    let rest = '';
    let usage: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } } = {};
    const building: { id: string; name: string; args: string }[] = [];
    for await (const piece of res.body as unknown as AsyncIterable<Uint8Array>) {
      rest += Buffer.from(piece).toString();
      const events = rest.split('\n');
      rest = events.pop() ?? '';
      for (const event of events) {
        if (!event.startsWith('data: ') || event.includes('[DONE]')) continue;
        let json: any;
        try {
          json = JSON.parse(event.slice(6));
        } catch {
          continue; // not a whole event
        }
        if (json.usage) usage = json.usage;
        const delta = json.choices?.[0]?.delta;
        if (typeof delta?.content === 'string' && delta.content) {
          text += delta.content;
          onText(delta.content);
        }
        for (const part of delta?.tool_calls ?? []) {
          const at = (building[part.index ?? 0] ??= { id: '', name: '', args: '' });
          if (part.id) at.id = part.id;
          if (part.function?.name) at.name = part.function.name;
          if (part.function?.arguments) at.args += part.function.arguments;
        }
      }
    }
    const calls = building.filter(Boolean).map((call) => {
      let input: Record<string, unknown> = {};
      try {
        input = JSON.parse(call.args || '{}');
      } catch {
        // Left empty: the game will refuse the move.
      }
      return { id: call.id, name: call.name, input };
    });
    const cached = usage.prompt_tokens_details?.cached_tokens ?? 0;
    const usd = (((usage.prompt_tokens ?? 0) - cached) * who.inUsd + cached * who.inUsd * 0.05 + (usage.completion_tokens ?? 0) * who.outUsd) / 1e6;
    return { text, calls, usd, counted: { model: who.model, ...usage } };
  }

  /** Put what is waiting in front of it. Returns what to add for this one answer only, and whether the producer said to let it run. */
  function gather(): { passing: string; long: boolean } {
    const kept = notes.filter((note) => !note.passing).map((note) => `PRODUCER: ${note.text}`);
    const passing = notes.filter((note) => note.passing).map((note) => `PRODUCER: ${note.text}`);
    const long = notes.some((note) => /let it run/i.test(note.text));
    notes = [];
    // In the order it happened as nearly as can be told: what the producer made of their words rides
    // with the words (a bid's standing, a boast to hold on to), so the words come first.
    const shown = [...said, ...kept];
    said = [];
    if (shown.length) turns.push({ role: 'user', content: shown.join('\n') });
    // What it has fallen into saying, for this answer only.
    const tics = habits(lines);
    if (tics) passing.push(`PRODUCER: ${tics}`);
    return { passing: passing.join('\n'), long };
  }

  async function reply(overTalk: boolean, fixed?: string): Promise<void> {
    const stop = new AbortController();
    const mine = { id: ++replyNumber, stop, started: false, text: '', audioBytes: 0, startedAt: 0, done: false };
    current = mine;
    const askedAt = waitingSince;
    const began = Date.now();
    const { passing, long } = gather();
    const most = who.most[long ? 1 : 0];
    if (turns.length > TURNS_KEPT) {
      // Never from the middle of a move: a call's result is not shown without the call.
      let drop = TURNS_DROPPED;
      while (drop < turns.length && turns[drop]!.role !== 'user') drop += 1;
      turns.splice(0, drop);
    }
    if (!fixed && turns[turns.length - 1]?.role !== 'user' && !passing) turns.push({ role: 'user', content: 'PRODUCER: Go on.' });

    // Sentences go to the voice as they are finished, and are heard in the order they were written.
    let line: Promise<void> = Promise.resolve();
    const fetches: Promise<void>[] = [];
    let wroteAt = 0; // when the first word of it was written
    let sentencesSaid = 0;
    let cutShort = false; // it wrote more than is said
    let kept: string[] = []; // what of this round's writing goes to the voice
    let spoken = '';
    let chars = 0;
    const say = (written: string) => {
      if (sentencesSaid >= most) return void (cutShort = true);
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

    let settle: ReturnType<typeof setTimeout> | undefined;
    try {
      if (fixed) {
        // Words it was handed, with no writer in between: said as they are, and kept as its own line.
        wroteAt = began;
        say(fixed);
        turns.push({ role: 'assistant', content: fixed });
      }
      for (let round = 0; round < (fixed ? 0 : 4); round++) {
        const shown: Turn[] = passing ? [...turns, { role: 'user', content: passing }] : turns;
        let buffer = '';
        kept = [];
        const onText = (delta: string) => {
          if (!wroteAt) wroteAt = Date.now();
          clearTimeout(settle);
          buffer += delta;
          const { sentences, rest } = takeSentences(buffer, false);
          buffer = rest;
          for (const sentence of sentences) say(sentence);
          // Whether a sentence is over is only certain once the next one starts, and a reply of one
          // sentence has no next one: its voice waited for the writer to finish (most of a second, with
          // Sonnet). So a sentence that looks over, with nothing more written for a moment, is said.
          if (looksFinished(buffer))
            settle = setTimeout(() => {
              if (stop.signal.aborted || !buffer.trim()) return;
              const whole = buffer.trim();
              buffer = '';
              say(whole);
            }, SENTENCE_SETTLES_MS);
        };
        const withTools = tools.length > 0 && (round > 0 || (options.toolsNow?.() ?? true));
        const write = () => (who.by === 'openai' ? openaiWrites : claudeWrites)(shown, withTools, stop.signal, onText);
        // A connection that drops before a word is written is tried once more: one "fetch failed"
        // ended a whole test game on GPT-6.2 Sol. Once words are out, there is no taking them back.
        const written = await write().catch(async (err) => {
          if (stop.signal.aborted || closed || buffer || sentencesSaid) throw err;
          handlers.onTrace?.(`chain: the writer did not answer (${err instanceof Error ? err.message : err}); asking once more`);
          await new Promise((resolve) => setTimeout(resolve, 250));
          return write();
        });
        clearTimeout(settle);
        for (const sentence of takeSentences(buffer, true).sentences) say(sentence);
        // Counted as the voice services are: what the writing cost, turned into the tokens that would
        // cost the same at this writer's price for reading.
        handlers.onUsage?.({ input_tokens: Math.round((written.usd / who.inUsd) * 1e6), output_tokens: 0, chain: { ...written.counted, usd: written.usd } });
        // What was written and not said was never said: the conversation keeps only what went to the voice.
        const short = cutShort && !written.calls.length;
        turns.push({ role: 'assistant', content: short ? kept.join(' ') : written.text, ...(written.calls.length ? { calls: written.calls } : {}), ...(short ? {} : { raw: written.raw }) });
        if (!written.calls.length) break;
        turns.push({
          role: 'tool',
          results: written.calls.map((call) => {
            const raw = handlers.onToolCall?.(call.name, call.input) ?? { ok: false, reason: 'No such action.' };
            const { mustSay, sayIt, quiet: _quiet, ...result } = (typeof raw === 'object' && raw !== null ? raw : { result: raw }) as { mustSay?: string[]; sayIt?: string; quiet?: boolean };
            // A move made without a word is invisible on a call: it is told what still has to be heard.
            const owed = mustSay?.length && !mustSay.some((word) => spoken.toLowerCase().includes(word.toLowerCase())) ? { say_now: sayIt ?? `Say it out loud now, once, your way: ${mustSay[0]}.` } : {};
            return { id: call.id, content: JSON.stringify({ ...result, ...owed }) };
          }),
        });
      }
      await line;
      if (spoken) lines.push(spoken);
      if (chars) handlers.onUsage?.({ input_tokens: 0, output_tokens: Math.round(((chars * TTS_USD_PER_CHAR) / who.outUsd) * 1e6), chain: { voice: TTS_MODEL, chars } });
    } catch (err) {
      clearTimeout(settle);
      if (!stop.signal.aborted && !closed) {
        handlers.onTrace?.(`chain: the reply failed: ${err instanceof Error ? err.message : err}`);
        // Half a turn must not be left behind: a conversation that ends on a call with no result is refused.
        while (turns.length && turns[turns.length - 1]!.role === 'assistant' && (turns[turns.length - 1] as { calls?: Call[] }).calls?.length) turns.pop();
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
        if (last?.role === 'assistant' && !last.calls?.length) turns.pop();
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
    sayNow(line, after) {
      if (closed || !line.trim()) return false;
      if (current && !current.done) {
        // In the middle of a line of its own: that line is its answer.
        if (current.started) return false;
        current.stop.abort();
        const last = turns[turns.length - 1];
        if (last?.role === 'assistant' && !last.calls?.length) turns.pop();
        current = null;
      }
      if (after?.trim()) {
        said.push(after.trim());
        handlers.onSent?.('asked', after.trim());
      }
      void reply(false, line.trim());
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
      const text = cut?.text ?? (last?.role === 'assistant' ? last.content : '');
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
