import WebSocket from 'ws';
import type { LiveEvent, Persona } from '@yapped/shared';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';
import { buildSystemPrompt } from '../cohost/persona.js';
import { cohostGivesUp, numberInWords, wrongHandoverPrice } from '../game/spoken.js';
import { env } from '../env.js';
import { UserError } from '../http-util.js';
import type { LiveCohost, LiveCohostHandlers, LiveCohostOptions } from './grok-voice.js';

// (YAPPED_GEMINI_LIVE_MODEL tries another of the service's live models, for example gemini-2.5-flash-native-audio-latest.)
const MODEL = env('YAPPED_GEMINI_LIVE_MODEL') ?? 'gemini-3.8-live';
/** How much conversation a session carries before the oldest of it is dropped. 0 keeps everything. */
const CONTEXT_TOKENS = Math.max(0, Number(env('YAPPED_LIVE_CONTEXT_TOKENS') ?? 16000) || 0);
const URL = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';
const BYTES_PER_MS = (LIVE_SAMPLE_RATE * 2) / 1000;
/** How long a reply that was asked for may send nothing at all before it is given up on. (8 s until 2026-11-25: never reached in three real sessions, where the slowest first sound after a cue was 2.7 s.) */
const REPLY_GIVE_UP_MS = 5000;
/**
 * How long after the creator's last sound the service is taken to be about to answer them by itself.
 * Its first sound comes 1.24 to 1.76 s after theirs (median 1.46 s on bare bids). A cue sent inside
 * that second restarts the answer: 2.35 s at the median over 8 such turns against 1.59 s over the 21
 * with none, and the worst (3.3, 4.2 and 6.8 s) were cues that cut the answer off and were swallowed
 * (session of 2026-11-25T03-26-18). So a cue waits this second out: see `ask`.
 */
const ANSWER_SECOND_MS = 1900;
const VAD = env('YAPPED_GEMINI_VAD') ?? 'firm';
/** After a move made in silence, how long the line that goes with it has to arrive before it is asked for. */
const LINE_DUE_MS = 3500;
/** How soon after a move the reply nobody asked for starts. Measured: 0.5 to 1.7 seconds. */
const UNASKED_WITHIN_MS = 3500;
/** The same move with the same arguments inside this long is the service repeating itself, not a new move. */
const SAME_MOVE_MS = 4000;
/** How long the creator's microphone is held back from the service after a move made in silence. */
const MIC_HOLD_MS = 1500;
/** When that line is cut off by the creator speaking, how long it has to turn up in the answer to them. */
const LINE_AGAIN_MS = 5000;

export const geminiKey = () => env('GEMINI_API_KEY') ?? env('GOOGLE_API_KEY');

/** Where a line has this word or phrase in it, as a word ("one" is not in "someone"): -1 if nowhere. */
export function whereSaid(line: string, word: string): number {
  const lower = line.toLowerCase();
  const want = word.toLowerCase();
  for (let at = lower.indexOf(want); at !== -1 && want; at = lower.indexOf(want, at + 1)) {
    const before = lower[at - 1] ?? ' ';
    const after = lower[at + want.length] ?? ' ';
    if (!/[a-z0-9]/.test(before) && !/[a-z0-9]/.test(after)) return at;
  }
  return -1;
}

/**
 * How far into a line, in ms, the word that starts at `at` is heard. The words arrive in writing well
 * before the voice gets to them ("My code is smarter than you. Two dollars." was all there 0.3 s in,
 * two seconds before the "two"). Measured on fifteen recorded lines: 0.18 s before the first word,
 * 44 ms a letter, and a breath between sentences.
 */
export function heardAfterMs(line: string, at: number): number {
  return 180 + at * 44 + (line.slice(0, at).match(/[.!?]\s/g)?.length ?? 0) * 350;
}

/**
 * Now and then the service writes its own working-out into the account of what the cohost said: the
 * line, a blank line, and then "Context: ... Style Check: ... Draft: Oh, big one." followed by the
 * line it went on to say. None of that was spoken, and all of it would be a caption. Spoken words are
 * never written with line breaks, so a line break followed by a label is where the notes start: the
 * notes go, and what follows the draft (once, not twice) stays.
 */
const NOTE_LABEL = /\n\s*(?:context|style(?: check)?|content|draft|plan|thoughts?|thinking|notes?|goal|tone|constraints?|reasoning|analysis|check|response|output)\b[^:\n]{0,24}:/i;
export function withoutNotes(raw: string, final: boolean): string {
  const line = raw.indexOf('\n');
  if (line === -1) return raw;
  const head = raw.slice(0, line).trimEnd();
  const rest = raw.slice(line);
  // Not notes, or not yet known to be: the label can arrive a piece at a time, so a little is held.
  if (!NOTE_LABEL.test(rest)) return final || rest.trim().length > 40 ? raw : head;
  if (!final) return head;
  const drafts = [...rest.matchAll(/draft[^:\n]{0,24}:/gi)];
  const last = drafts.at(-1);
  let after = last ? rest.slice(last.index + last[0].length).trim() : '';
  if (after.includes('\n')) after = '';
  // The draft and then the line as said: "Oh, big one.Oh, big one."
  for (let k = 1; k < after.length; k++) {
    if (after.slice(0, k).trim() === after.slice(k).trim()) {
      after = after.slice(k).trim();
      break;
    }
  }
  return after ? `${head} ${after}` : head;
}

/** Whether most of what one account of a sentence says is in the other account of it. */
export function sameWords(one: string, other: string): boolean {
  const wordsOf = (text: string) => text.toLowerCase().match(/[a-z0-9']+/g) ?? [];
  const theirs = new Set(wordsOf(other));
  const mine = wordsOf(one);
  return mine.length > 0 && mine.filter((word) => theirs.has(word)).length / mine.length >= 0.6;
}

/**
 * A cue's first sentence: up to the first stop outside brackets, so that a thing's card in brackets
 * ("Wi-Fi (Works. Nobody else is online)") goes with it whole. The whole text when it has one sentence.
 */
export function firstSentence(text: string): string {
  let depth = 0;
  for (let at = 0; at < text.length; at++) {
    const char = text[at]!;
    if (char === '(') depth += 1;
    else if (char === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0 && /[.!?]/.test(char) && /\s/.test(text[at + 1] ?? '')) return text.slice(0, at + 1);
  }
  return text;
}

/** Whether open-mic silence leaves an actual question waiting, rather than an ordinary remark. */
export function expectsSpokenAnswer(text: string): boolean {
  const line = text.trim();
  if (!line) return false;
  const last = line.split(/(?<=[.!?])\s+/).at(-1) ?? line;
  if (/\?\s*$/.test(last)) return true;
  return /^(?:who|what|when|where|why|how|which|whose|do|does|did|is|are|am|can|could|would|will|have|has|had|should|was|were)\b/i.test(last);
}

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
export function openGeminiCohost(persona: Persona, showSetup: string, handlers: LiveCohostHandlers, options: LiveCohostOptions = {}, connectSocket = (url: string) => new WebSocket(url)): LiveCohost {
  const key = geminiKey();
  if (!key) throw new UserError('Gemini Live needs a GEMINI_API_KEY (or GOOGLE_API_KEY). Add it to the .env file and restart the engine.');
  const voice = options.voice ?? 'Fenrir';

  let ready = false;
  let closed = false;
  let replyNumber = 0;
  let speaking = false; // the cohost's reply is arriving
  /**
   * Words written down for a reply before any of its sound has gone out. They are handed over with the
   * reply's start, so they are never anyone's but the reply they open, and dropped if the turn ends
   * (or is talked over) before it makes a sound: nothing of it was said. (Handed over at once, they
   * waited in the live socket for the next reply that did start, and opened its record with words
   * nobody heard.)
   */
  let unsounded = '';
  const sayWords = (delta: string) => {
    if (speaking) handlers.onEvent({ type: 'cohost-text', delta });
    else unsounded += delta;
  };
  const dropUnsounded = (why: string) => {
    if (!unsounded) return;
    if (unsounded.trim()) handlers.onTrace?.(`words written for a reply that never made a sound (${why}), not said: "${unsounded.trim().slice(0, 80)}"`);
    unsounded = '';
  };
  let responding = false; // a reply has been asked for and has not finished
  let askedAt = 0;
  let lastHeardAt = Date.now();
  let lastDoneAt = Date.now();
  let playbackEndsAt = 0;
  let replyBytes = 0;
  let replyStartedAt = 0;
  let replyText = '';
  // Head audio and captions must travel together. A written pass can settle the auction even before
  // the voice reaches the price, so neither is delivered until that price has been checked.
  type Handover = NonNullable<ReturnType<NonNullable<LiveCohostOptions['handoverPrice']>>>;
  let auctionLine: { bid: Handover; text: string; parts: { inlineData?: { data?: string } }[] } | 'discard' | false | null = null;
  let lastPriceRetry = '';
  let laughingInstead = false; // only the recorded laugh goes to the studio for this turn
  let laughContextDue = false;
  let heldText = ''; // transcript that may still be the start of a placeholder
  let written = { raw: '', out: '' }; // this turn's account of its words, and how much of it has been passed on
  let holding = 0;
  let creatorSpeaking = false;
  let creatorStartedAt = 0;
  let creatorStoppedAt = Date.now();
  let creatorText = '';
  let heldNotes: string[] = []; // notes waiting for the next message that asks for a reply
  /**
   * Held notes that are only worth having for the answer the cohost is about to give ("they are arguing
   * with you: ...", "they cut you off after ..."). Nothing can be put in front of it while it answers a
   * voice, so such a note used to sit until the next cue and ride on that: the next item's cue arrived
   * with an argument it had already answered, and its bid came out as a second go at the argument.
   */
  const passing = new Set<string>();
  /** Held notes that have a name: a new one with the same name takes the old one's place ("the bid to answer"). */
  const named = new Map<string, string>();
  let voiceAt = 0; // when the creator's microphone last carried their voice
  let earlyEndAt = 0; // when the service was last told the creator's turn was over (see endOfTurn)
  /** For the log: how long after that the service did something, while that is still what it is answering. */
  const sinceEarlyEnd = () => (earlyEndAt && Date.now() - earlyEndAt < 3000 ? `, ${Date.now() - earlyEndAt} ms after the early end` : '');
  let replyLoud = 0; // how much of the reply now arriving is sound, in ms
  /** The creator's words as the producer heard them, queued to be passed on once the reply now due is over. */
  let passedOn: { text: string; at: number } | null = null;
  let toolCall: { mustSay: string[]; failed: boolean; sayIt?: string; why?: string; quiet: boolean; waited: boolean; again?: boolean; claims: string[]; committed?: boolean } | null = null;
  /** How much of the reply now arriving the creator heard before talking over it, if they did. */
  let cutAt: number | null = null;
  let studioCutAt = 0; // when the studio stopped playing the reply now arriving, because the creator talked over it
  /** The reply now arriving only repeated moves already made: the line still owed for them is not this one. */
  let repeatOnly = false;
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
  /** Moves made in the last few seconds, by name and arguments, with what each was told. */
  const recentMoves = new Map<string, { at: number; response: unknown }>();
  /**
   * A move that was taken back because its line was lost before a word of it was out. If the cohost
   * says the line after all (the words in `mustSay`), the move is made then.
   */
  let owed: { mustSay: string[]; note: string; replies: number } | null = null;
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
  const says = (line: string, word: string) => whereSaid(line, word) !== -1;
  let askedBefore = 0; // when the cue (not a wait for a line) that the reply now due answers was sent
  let strikes = 0; // replies in a row that never arrived or never finished
  let overTalkNext = false;

  const fail = (message: string) => {
    if (!closed) handlers.onEvent({ type: 'error', message });
  };
  /** Takes one message from the voice service. Also called from here, to end a turn the service has silently dropped. */
  let receive: (msg: Record<string, any>) => void = () => undefined;
  /**
   * The first sound of a reply that has not yet had a sound in it. A reply opens with a breath of
   * silence, and when the service hears the creator just then it drops the reply and says nothing about
   * having done so. To this adapter the reply had started: everything waited three to four seconds for
   * the rest of it, five times in one game, and a bid said meanwhile was answered eight seconds late.
   * So a reply has not started until there is sound in it, or words for it; and one that stops at the
   * breath is over.
   */
  let lead: Buffer[] = [];
  /**
   * When the reply now arriving first had words written for it, and when its first sound was let out.
   * Now and then the service speaks with nothing written at all: the creator's own line said back to
   * them, a stray "Okay.", the start of its last line again. Whether such a reply can be stopped
   * before it is heard depends on whether the words of a real one reliably come before its sound, so
   * both moments are logged for every reply.
   */
  let wordsAt = 0;
  let soundAt = 0;
  /**
   * Measured over two replayed games: of 64 replies with words, every one had its first words written
   * before its first sound was let out, and the one reply with none was 2.3 s of voice. So a reply is
   * not let out on the strength of its sound alone: it waits for a word. One that never gets a word is
   * not played, and the creator's last line is put to the cohost again. (YAPPED_WORDLESS=play lets
   * them through as before.)
   */
  const playsWordless = env('YAPPED_WORDLESS') === 'play';
  /** How much voice a wordless reply has to have had to be more than its opening breath (ms). */
  const WORDLESS_VOICE_MS = 300;
  let wordlessAt = 0;
  const wordless = () => {
    handlers.onTrace?.('a reply had a voice and no words (their own line said back, or a stray sound): not played');
    const now = Date.now();
    const said = options.creatorSaidSince?.(Date.now() - 10_000).trim() ?? '';
    // An answer is owed to a question, and to a move: the game is waiting on the cohost's (it has a bid
    // to answer), or has just taken one from what they said. "I'm gonna pass" got a reply with a voice
    // and no words, which was not played, and then 10.9 s of nothing (2026-11-21T06-24-47 t=158.2): a
    // pass is not a question, so nobody asked again.
    const answerOwed = expectsSpokenAnswer(said) || !!toolCall?.waited || !!owed || options.holdsFloor?.() === true || options.moveJustMade?.() === true;
    // A funny remark may already have selected one of the persona's recorded laughs. The raw Gemini
    // sound remains suppressed; the socket may substitute a complete start/audio/done reply of its own.
    const reply = replyNumber + 1;
    const since = Math.max(creatorStoppedAt, askedAt);
    if (handlers.onSuppressedWordless?.({ reply, latencyMs: since ? now - since : 0, answerOwed })) {
      replyNumber = reply;
      handlers.onTrace?.('the suppressed wordless turn was answered with a selected recorded laugh');
      return;
    }
    // Once: if the next one is wordless too, asking a third time will not help.
    if (now - wordlessAt < 10_000) return;
    wordlessAt = now;
    // A laugh, breath or empty turn after a plain remark is not the creator being ignored. Moves made
    // by a call keep their own chase-up path below; this recovery is for a question or a move awaiting words.
    if (!answerOwed) {
      handlers.onTrace?.(`the unheard line was not a question or a move; not asking for a second reply${said ? ` ("${said.slice(0, 80)}")` : ''}`);
      return;
    }
    ask(
      said
        ? `PRODUCER: They just said to you: "${said.slice(0, 200)}". You gave them nothing back, and they are waiting. Answer it now, to their face, in one short sentence.`
        : // (With a move owed and no account of their words, it is not offered silence: asked for that, it gives another turn with no words in it.)
          options.holdsFloor?.() === true || options.moveJustMade?.() === true
          ? chaseUp({ mustSay: [], failed: false, quiet: false, waited: false, claims: [] })
          : 'PRODUCER: You gave them nothing back just then. If they said something to you, answer it now, to their face, in one short sentence. If not, say nothing.',
    );
  };
  let nudgedAt = 0; // when the service was last told that a turn with no sound in it was over
  const startLead = () => {
    const chunks = lead;
    lead = [];
    for (const pcm of chunks) hear(pcm);
  };
  const dropLead = () => {
    if (!lead.length || speaking || Date.now() - lastAudioAt < 900) return;
    const voiced = !wordsAt && loudMs(lead) >= WORDLESS_VOICE_MS;
    lead = [];
    if (!voiced) handlers.onTrace?.('a reply stopped before there was a sound in it; not waiting for it');
    // Over, as far as anyone can hear, with nothing said: a move whose line this was is taken back, and
    // whatever was waiting for the reply to end goes now.
    const asked = askedAt;
    const cued = askedBefore;
    receive({ serverContent: { turnComplete: true } });
    // It was a voice with no words to it: nothing of it was played, and they are answered properly.
    // (Unless the end of the turn just asked a cue that was waiting for it, as the turn's own end does
    // not: a cue held behind this reply's opening sound went, and then this asked for a second line on
    // top of it. Review of 2026-11-25.)
    if (voiced) return askedBefore === cued ? wordless() : handlers.onTrace?.('a reply had a voice and no words: not played');
    // If nothing was waiting, nothing has told the service that its turn is over, and until something
    // does it is not listening: a remark of the creator's went unanswered and a rank had to be passed
    // on by the producer, five seconds into such a turn. One line of text ends the turn. It is not
    // answered: the service swallows what reaches it while a turn is open (seven times of seven), and
    // if a reply did come it would be one nobody asked for, which is not played.
    if (askedAt === asked && !speaking && Date.now() - nudgedAt > 5000) {
      nudgedAt = Date.now();
      send({ realtimeInput: { text: 'PRODUCER: Saying nothing just then was fine. Keep listening to them. Do not answer this note.' } });
      handlers.onTrace?.('ended the turn that had no sound in it, so the service is listening again');
      expected = false;
      unaskedUntil = Date.now() + UNASKED_WITHIN_MS;
    }
  };
  /**
   * Whether a line makes a move with this number: the number in a finished sentence that is a bid or a
   * rank ("Two." "Two dollars." "I'll go two." "That's a two."), and not the opposite of one. Any short
   * line with the word in it used to do, so "That one hurts." made a one-dollar bid that had been taken back.
   */
  const makes = (line: string, word: string, over: boolean) => {
    const w = word.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const alone = new RegExp(`^(?:okay|ok|fine|yeah|so|um|uh|and|then|\\s)*\\$?${w}(?:\\s+(?:dollars?|bucks?))?$`);
    const framed = new RegExp(`\\b(?:i'?ll go|i'?ll say|i'?m at|go|bid|make it|number|rank|ranked|at|that'?s an?|it'?s an?|an?)\\s+\\$?${w}\\b|\\b${w}\\s+(?:dollars?|bucks?)\\b`);
    for (let from = 0; from < line.length; ) {
      const found = whereSaid(line.slice(from), word);
      if (found === -1) return false;
      const at = from + found;
      const start = Math.max(line.lastIndexOf('.', at - 1), line.lastIndexOf('?', at - 1), line.lastIndexOf('!', at - 1)) + 1;
      const end = line.slice(at).search(/[.?!]/);
      const sentence = line
        .slice(start, end === -1 ? line.length : at + end)
        .trim()
        .toLowerCase();
      const finished = end !== -1 || over;
      const asked = end !== -1 && line[at + end] === '?';
      if (finished && !asked && !/\b(?:no|not|nobody|never|nothing)\b|n't\b/.test(sentence) && (alone.test(sentence) || framed.test(sentence))) return true;
      from = at + word.length;
    }
    return false;
  };
  /** Whether a line states this word, not asks about it: "Seven?" is not a claim to have bid seven. */
  const states = (line: string, word: string) => {
    const at = whereSaid(line, word);
    if (at === -1) return false;
    const end = line.slice(at).search(/[.?!]/);
    return end === -1 || line[at + end] !== '?';
  };
  let ws!: WebSocket;
  let resumeHandle: string | null = null; // lets a new connection pick up the same conversation
  let reconnects = 0;
  let connectedAt = Date.now();
  const send = (message: Record<string, unknown>) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
  };
  const rememberLaugh = () => {
    if (!laughContextDue || ws.readyState !== WebSocket.OPEN) return;
    laughContextDue = false;
    send({ clientContent: { turns: [{ role: 'user', parts: [{ text: 'PRODUCER: The only thing they heard from you in that reply was a laugh at their joke. None of the words you composed were spoken.' }] }], turnComplete: false } });
  };
  /**
   * The creator's microphone, held back from the service between a move and the line that goes with it.
   * The service drops a reply it has not started saying the moment it hears the creator, and a creator
   * who answers the reader inside a second is heard in exactly that gap: the cohost's bid or rank was
   * then made and never said. Held for a second and a half at most, the audio goes on, in order, the
   * moment the line starts or the time is up, and is answered after the line.
   */
  let micHeld: Buffer[] = [];
  let micHoldUntil = 0;
  const sendMic = (pcm: Buffer) => send({ realtimeInput: { audio: { data: pcm.toString('base64'), mimeType: `audio/pcm;rate=${LIVE_SAMPLE_RATE}` } } });
  const releaseMic = () => {
    micHoldUntil = 0;
    const held = micHeld;
    micHeld = [];
    for (const pcm of held) sendMic(pcm);
  };
  /** Say something to the model as text. On this service that always asks for a reply. */
  // On this service any text that arrives while the cohost is speaking cuts the reply off, and the
  // cohost then says the same line again from the top. So a cue that comes in mid-reply waits here
  // until the reply has finished, unless it is meant to cut in.
  const waiting: string[] = [];
  /**
   * Cues that only ask for a reaction to what the creator has just done (see `note`), while they wait:
   * each with when the creator's voice was last on the microphone as it came in. Once the service has
   * answered them in words of its own, such a cue is not asked: its line would be a second answer.
   * What it says happened is kept for the next thing the cohost is asked (and dropped if it speaks
   * again unasked before that), unless it was only worth having for that answer (`passes`), when it
   * is dropped at once.
   */
  const reactions = new Map<string, { since: number; passes: boolean }>();
  /** Put-up cues whose first sentence has gone in ahead of them (see ask). */
  const toldAhead = new Set<string>();
  let answerTimer: ReturnType<typeof setTimeout> | undefined;
  /** The second in which the service answers them by itself is up: what waited for it is asked, unless that answer has begun (it then goes when the answer ends, or not at all: see reactions). */
  const askHeld = () => {
    answerTimer = undefined;
    if (closed || !waiting.length || speaking || responding || lead.length) return;
    ask(waiting.pop()!);
  };
  const ask = (text: string, cutIn = false) => {
    const stuck = responding && !speaking && Date.now() - lastHeardAt > REPLY_GIVE_UP_MS;
    if (!cutIn && (speaking || (responding && !stuck))) {
      waiting.push(text);
      handlers.onTrace?.('cue held until the reply finishes');
      return;
    }
    // Nor is a cue sent in the second the service is about to answer the creator by itself (see
    // ANSWER_SECOND_MS): they have spoken since its last turn ended, and a moment ago. It waits for that
    // answer to end like any cue that arrives during a reply, and is asked when the second is up if no
    // answer has begun. (The cue itself already waited for them to stop talking: see Set.cue.)
    const theirVoice = options.creatorLastVoiceAt?.() ?? 0;
    if (!cutIn && !stuck && theirVoice > lastDoneAt && Date.now() - theirVoice < ANSWER_SECOND_MS) {
      waiting.push(text);
      handlers.onTrace?.(`cue held: their voice was on the microphone ${Date.now() - theirVoice} ms ago, and the service is about to answer it`);
      // A thing just put up goes in at once as context that asks for no turn, its first sentence only:
      // held whole, the answer it gave meanwhile came from the last sale's board, "There's nothing on the
      // board right now." with Gordon Ramsay up and bid on (rank 5f of the second judging, 2026-11-25,
      // mystery-gemini-replay 39.6). The whole cue is still asked when the second is up.
      if (/^PRODUCER: (?:Next:|The reader just put up)/.test(text) && !toldAhead.has(text)) {
        toldAhead.add(text);
        send({ clientContent: { turns: [{ role: 'user', parts: [{ text: firstSentence(text) }] }], turnComplete: false } });
        handlers.onTrace?.(`what was put up went in ahead, as context: ${firstSentence(text).slice(0, 160)}`);
      }
      clearTimeout(answerTimer);
      answerTimer = setTimeout(askHeld, theirVoice + ANSWER_SECOND_MS - Date.now() + 20);
      answerTimer.unref?.();
      return;
    }
    // (The same when the opening sound of a reply has arrived and its words have not: that reply has
    // begun as far as the service is concerned. It ends like any other, or on its breath: see dropLead.)
    if (!cutIn && !stuck && lead.length) {
      waiting.push(text);
      handlers.onTrace?.('cue held: a reply of the service\'s own is arriving');
      return;
    }
    const queued = waiting.splice(0);
    for (const cue of [...queued, text]) reactions.delete(cue); // asked now: it is no longer waiting on anything
    const withNotes = [...heldNotes, ...queued, text].join('\n');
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
    handlers.onSent?.('asked', withNotes);
    send({ realtimeInput: { text: withNotes } });
  };
  /** Whether a line reads as making a move: a few words, or the words people bid and rank with. */
  const commits = (line: string) => line.trim().split(/\s+/).length <= 4 || /\$|\b(?:i'?ll|i will|i'?m|go|going|bid|bids|bidding|dollars?|bucks?|take it|have it|yours|mine|rank|ranked|number|put|putting|place|placing|lock(?:ed|ing)?|goes|at)\b/i.test(line);
  /** How much of this audio is sound, in ms. The service fills a reply that says nothing with silence, and now and then says a line it writes nothing down for. */
  const loudMs = (chunks: Buffer[]) => {
    const size = Math.round(LIVE_SAMPLE_RATE / 50) * 2;
    let frames = 0;
    for (const pcm of chunks) {
      for (let at = 0; at + size <= pcm.length; at += size) {
        let sum = 0;
        for (let i = at; i < at + size; i += 2) sum += (pcm.readInt16LE(i) / 32768) ** 2;
        if (Math.sqrt(sum / (size / 2)) > 0.01) frames += 1;
      }
    }
    return frames * 20;
  };
  /** A move that was waiting to be said is overtaken by a new one: so is the note that said it was taken back. */
  const dropOwed = () => {
    if (!owed) return;
    const stale = owed.note;
    heldNotes = heldNotes.filter((note) => note !== stale);
    owed = null;
  };
  /** The cohost has said the line for a move that was taken back: the move is made now. */
  const moveSaid = () => {
    const move = owed!;
    owed = null;
    heldNotes = heldNotes.filter((note) => note !== move.note); // no longer true: the move is on the board
    const made = handlers.onMoveSaid?.();
    if (made && !made.ok) waiting.push(chaseUp({ mustSay: [], failed: true, why: made.reason, quiet: false, waited: false, claims: [] }));
  };
  /** What the cohost is told when a move was made and the words for it never came, or the move did not count. */
  const chaseUp = (move: NonNullable<typeof toolCall>) =>
    move.failed
      ? `PRODUCER: That move did not count${move.why ? `: ${move.why}` : '.'} If you said it out loud, they heard something that is not on the board, so put it right now, out loud, in a few words.`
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
  const hear = (pcm: Buffer, recordedLaugh = false) => {
    if (!speaking) {
      if (micHoldUntil) releaseMic(); // the line has started: what the creator said meanwhile can be heard now
      cutAt = null;
      studioCutAt = 0;
      // A move that needs no number said is shown as its line starts.
      if (toolCall?.waited && !toolCall.mustSay.length) handlers.onLineCommits?.(0);
      // It is answering now: what was only worth having in front of it for this answer is old news after it.
      if (passing.size) {
        heldNotes = heldNotes.filter((note) => !passing.has(note));
        passing.clear();
      }
      creatorStopped();
      speaking = true;
      responding = true;
      replyText = '';
      replyBytes = 0;
      replyLoud = 0;
      replyStartedAt = Date.now();
      soundAt = replyStartedAt;
      const since = Math.max(creatorStoppedAt, askedAt);
      lineDueBy = 0;
      // The line that says a move holds the floor for a moment, like a cut-in: the creator often says
      // something the instant the reader stops, and half a second of that used to chop the bid in two.
      handlers.onEvent({ type: 'cohost-start', reply: ++replyNumber, latencyMs: Date.now() - since, ...(overTalkNext || toolCall?.waited || options.holdsFloor?.() ? { overTalk: true } : {}) });
      overTalkNext = false;
      if (unsounded) {
        const delta = unsounded;
        unsounded = '';
        handlers.onEvent({ type: 'cohost-text', delta });
      }
    }
    replyBytes += pcm.length;
    replyLoud += loudMs([pcm]);
    playbackEndsAt = options.instantPlayback ? Date.now() : replyStartedAt + replyBytes / BYTES_PER_MS;
    handlers.onAudio(pcm, recordedLaugh);
  };

  /**
   * Open the connection. Google closes every connection after about ten minutes, and now and then
   * one simply drops, so this is called again when that happens and the conversation carries on.
   */
  function connect() {
    ws = connectSocket(`${URL}?key=${encodeURIComponent(key!)}`);
    let heldForJoke: Record<string, any>[] | null = null;
    let releasingJoke = false;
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
          // (With the deck's things, for finding its takes only: a take shows when the game is about its
          // topic, the creator's decision of 2026-11-25, and the names are never put in the prompt.)
          systemInstruction: { parts: [{ text: `${buildSystemPrompt(persona, showSetup, 'voice', options.game, { deckItems: options.deckItems })}\n\nRESPOND IN ENGLISH. YOU MUST RESPOND UNMISTAKABLY IN ENGLISH, whatever language you think you heard: a word that sounded like another language was English that you misheard. The creator only ever speaks English, and their numbers are the words most often misheard: "nein" was nine, "siete" was seven, "drei" and "tres" were three, "dos" was two. They said the English number. Answer in English.` }] },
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
      heldForJoke = null;
      if (closed || code === 1000) return;
      const why = reason.length ? reason.toString().slice(0, 200) : `code ${code}`;
      // Google closes every connection after about ten minutes, so a long session reconnects many
      // times and that is normal. What is not normal is failing again and again in a row: a
      // connection that held for a couple of minutes wipes the slate.
      // (A connection that was made and then held, that is. This went by the time of the last one that
      // worked, so two minutes into an outage every failed try wiped the slate: the wait between tries
      // fell back to 0.3 s and stayed there, two tries a second from each open session, until the
      // service answered that the account was over its quota.)
      if (connectedAt && Date.now() - connectedAt > 120_000) reconnects = 0;
      connectedAt = 0;
      // Give up only after a couple of minutes of trying: a stream should ride out a bad patch.
      if (reconnects >= 30) return fail(`Gemini Live closed the session (${why}).`);
      reconnects += 1;
      handlers.onTrace?.(`connection dropped (${why}); reconnecting${resumeHandle ? ' and resuming' : ' with a fresh conversation'}`);
      // Whatever it was in the middle of is over.
      dropUnsounded('the connection dropped');
      if (speaking) {
        speaking = false;
        handlers.onEvent({ type: 'cohost-done' });
      }
      responding = false;
      lastDoneAt = Date.now();
      auctionLine = null;
      laughingInstead = false;
      muted = null;
      suspect = null;
      toolCall = null;
      dropOwed(); // and the note that said it was taken back
      lead = [];
      lineDueBy = 0;
      unaskedUntil = 0;
      movedThisTurn = false;
      repeatOnly = false;
      heldText = '';
      lastAsk = null;
      micHeld = [];
      micHoldUntil = 0;
      // Wait longer each time. Trying again at once, over and over, was answered with "this session is
      // already connected to an existing client" twenty-five times in a row: the service had not yet
      // let go of the connection that dropped.
      // Told it is asking too often, it asks a good deal less often.
      const overQuota = /quota|rate.?limit|resource.?exhausted|too many/i.test(why);
      setTimeout(() => !closed && connect(), overQuota ? 15_000 : Math.min(8000, 300 * 2 ** (reconnects - 1)));
    });

    ws.on('message', (data) => {
      if (closed) return;
      let msg: Record<string, any>;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      receive(msg);
    });
    receive = (msg) => {
      lastHeardAt = Date.now();
      if (msg.setupComplete) {
        handlers.onTrace?.(ready ? 'reconnected' : 'setupComplete');
        connectedAt = Date.now();
        // Only the first connection is the start of the session; a reconnect carries on quietly.
        // Mark it ready first: the game cues its opening line the moment it hears "ready".
        const first = !ready;
        ready = true;
        rememberLaugh();
        if (first) handlers.onEvent({ type: 'ready', voice });
        return;
      }
      if (msg.sessionResumptionUpdate?.resumable && typeof msg.sessionResumptionUpdate.newHandle === 'string') resumeHandle = msg.sessionResumptionUpdate.newHandle;
      if (msg.goAway) handlers.onTrace?.('the service is about to close this connection');
      // What Google has counted for the turn just finished. The cost of a session is built from these.
      if (msg.usageMetadata && typeof msg.usageMetadata === 'object') handlers.onUsage?.(msg.usageMetadata as Record<string, unknown>);
      if (msg.toolCall?.functionCalls) {
        // A move still waiting for its line belongs to the reply before this one: this is a new move.
        for (const [key, move] of recentMoves) if (Date.now() - move.at > SAME_MOVE_MS) recentMoves.delete(key);
        const calls = msg.toolCall.functionCalls as { id: string; name: string; args?: Record<string, unknown> }[];
        const keyOf = (call: { name: string; args?: Record<string, unknown> }) => `${call.name}:${JSON.stringify(call.args ?? {})}`;
        const fresh = calls.some((call) => !recentMoves.has(keyOf(call)));
        repeatOnly = !fresh;
        if (fresh) {
          if (toolCall?.waited) toolCall = null;
          dropOwed();
        }
        const responses = calls.map((call) => {
          // Now and then the service makes the same move twice in a row. The second is not a new move:
          // it gets the same answer, and the game is not told.
          const key = keyOf(call);
          const earlier = recentMoves.get(key);
          if (earlier) {
            handlers.onTrace?.(`the same move again (${call.name}); answered as before`);
            return { id: call.id, name: call.name, response: earlier.response };
          }
          const raw = handlers.onToolCall?.(call.name, call.args ?? {}) ?? { ok: false, reason: 'No such action.' };
          const { mustSay, sayIt, quiet, claims: claimed, ...result } = (typeof raw === 'object' && raw !== null ? raw : { result: raw }) as { mustSay?: string[]; sayIt?: string; quiet?: boolean; claims?: string[]; ok?: unknown; reason?: unknown };
          toolCall = {
            why: result.ok === false && typeof result.reason === 'string' ? result.reason : toolCall?.why,
            mustSay: mustSay ?? toolCall?.mustSay ?? [],
            sayIt: sayIt ?? toolCall?.sayIt,
            failed: result.ok === false || (toolCall?.failed ?? false),
            quiet: !!quiet || (toolCall?.quiet ?? false),
            waited: false,
            // The numbers in a move that was refused: a line that says one of them claims the move happened.
            // (And the words the game says would claim it: "Take it for five" on a give-up that was refused.)
            claims: [...(toolCall?.claims ?? []), ...(result.ok === false ? [...Object.values(call.args ?? {}).filter((value): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0).flatMap((n) => [String(n), numberInWords(n)]), ...(Array.isArray(claimed) ? claimed : [])] : [])],
          };
          // The service answers every result with one more reply, whatever "SILENT" is meant to do
          // (it only applies to moves that do not block, and those make it say the line twice).
          const response = { result, scheduling: 'SILENT' };
          // In single-card Who Am I, hearing the question or confirming the card changes
          // the correct response to the very same arguments. Let the game read its ledger.
          const readCurrentCard = options.game === 'who-am-i-turns' &&
            ['my_next_question', 'guess_my_card', 'creator_guessed', 'creator_gave_up'].includes(call.name);
          if (!readCurrentCard) recentMoves.set(key, { at: Date.now(), response });
          return { id: call.id, name: call.name, response };
        });
        handlers.onTrace?.(`toolCall ${responses.map((r) => r.name).join(', ')}${speaking ? ' (after speaking)' : ''}${sinceEarlyEnd()}`);
        if (fresh) {
          moveAnsweredAt = Date.now();
          movedThisTurn = true;
          expected = false;
        }
        unaskedUntil = 0; // the reply this move brings is its own, and wanted
        // Whatever the producer has been holding for the cohost goes back with the result: on a voice
        // call the result is the one thing certain to be in front of it when it speaks next, and that
        // is exactly when it needs to know the item has just been sold, or what the creator bid.
        // In one go it reported the creator's move and made its own. The answer to the report tells it to
        // make that move ("Now answer it: call place_bid first"), which it has just done, beside a result
        // that says not to move again; and the note the producer was holding for that answer says it a
        // third time. So the report is simply noted, and nothing that was only for the answer it has now
        // given rides along. (A move of the creator's is one whose name starts "creator_".)
        const went = (r: { response: unknown }) => (r.response as { result?: { ok?: unknown } }).result?.ok !== false;
        const madeOwn = responses.some((r) => !r.name.startsWith('creator_') && went(r));
        if (madeOwn) {
          for (let i = 0; i < responses.length; i++) {
            const r = responses[i]!;
            if (r.name.startsWith('creator_') && went(r)) responses[i] = { ...r, response: { result: { ok: true, result: 'Noted.' }, scheduling: 'SILENT' } };
          }
        }
        const notes = heldNotes.splice(0).filter((note) => !(madeOwn && passing.has(note)));
        if (madeOwn) passing.clear();
        if (notes.length && responses.length) {
          const last = responses.at(-1)!;
          responses[responses.length - 1] = { ...last, response: { ...(last.response as Record<string, unknown>), producer: notes.join(' ') } };
        }
        handlers.onSent?.('result', JSON.stringify(responses.map((r) => ({ name: r.name, ...(r.response as object) }))));
        send({ toolResponse: { functionResponses: responses } });
        // The move came before the words: until the words start, the service does not hear the creator.
        if (!speaking && env('YAPPED_HOLD_MIC') !== 'off') micHoldUntil = Date.now() + MIC_HOLD_MS;
      }
      let content = msg.serverContent;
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
        // The producer passed their words on because the service had written nothing down, and now it
        // has: the same sentence put to the cohost twice is answered twice.
        if (passedOn && Date.now() - passedOn.at < 6000 && waiting.includes(passedOn.text) && sameWords(passedOn.text, creatorText)) {
          waiting.splice(waiting.indexOf(passedOn.text), 1);
          passedOn = null;
          handlers.onTrace?.('the service heard them after all; their words are not passed on a second time');
        }
      }
      if (content.interrupted) {
        heldForJoke = null;
        if (auctionLine) auctionLine = 'discard';
        handlers.onTrace?.('interrupted');
        playbackEndsAt = Date.now();
        if (!speaking) dropUnsounded('talked over before its first sound');
        // A cue that lands while the service is busy with a reply of its own cuts that reply off, and
        // is then sometimes never answered itself.
        if (lastAsk && !speaking && Date.now() - lastAsk.at < 2500) lastAsk.eaten = true;
      }
      if (auctionLine === 'discard') {
        // The rest of an interrupted or abandoned generation is still that generation. Never play a
        // price suffix by itself or attach it to the next item.
        if (!content.turnComplete) return;
        auctionLine = null;
        content = { turnComplete: true };
      }
      // The studio already holds the first sound for a pending humor verdict. Keep the original
      // output here for that same interval so the adapter can still play just the laugh.
      const canLaugh = () => !wordsAt && !speaking && !suspect && !muted && !lastAsk && !waiting.length &&
        !toolCall && !owed && !movedThisTurn && !overTalkNext && !options.holdsFloor?.() && !content.interrupted &&
        (expected || Date.now() >= unaskedUntil) && !expectsSpokenAnswer(creatorText);
      const hasOutput = content.modelTurn?.parts?.length || content.outputTranscription?.text || content.turnComplete;
      if (!releasingJoke && hasOutput && !content.interrupted) {
        const pending = !heldForJoke && canLaugh() ? handlers.waitForPunchline?.() : null;
        if (pending || heldForJoke) {
          const batch = heldForJoke ??= [];
          // Input and control messages above have already been processed; replay only the output.
          const { inputTranscription, ...output } = content;
          batch.push(output);
          if (pending) void pending.then(() => {
            if (closed || heldForJoke !== batch) return;
            heldForJoke = null;
            releasingJoke = true;
            try { for (const part of batch) receive({ serverContent: part }); }
            finally { releasingJoke = false; }
          });
          return;
        }
      }
      const parts = content.modelTurn?.parts ?? [];
      const delta = content.outputTranscription?.text ?? '';
      if (auctionLine === null && (parts.length || delta)) {
        const bid = options.handoverPrice?.();
        auctionLine = bid ? { bid, text: '', parts: [] } : false;
      }
      if (auctionLine) {
        const held = auctionLine;
        held.parts.push(...parts);
        held.text += delta;
        responding = true;
        // Gemini sends the last output transcription before generationComplete, often well before
        // turnComplete. A full first sentence alone is not sufficient ("Six. Actually, take it for six.").
        if (!content.generationComplete && !content.turnComplete) return;
        const line = withoutNotes(held.text, true).replace(/\[[^\]]*\]|\([^)]*\)|\{[^}]*\}/g, '').trim();
        const hasAudio = held.parts.some((part) => part.inlineData?.data);
        const now = options.handoverPrice?.();
        const stale = now?.item !== held.bid.item || now.price !== held.bid.price || now.sold !== held.bid.sold;
        const wrong = wrongHandoverPrice(line, held.bid.price);
        if (stale || wrong || (line && !hasAudio)) {
          // Discard even the opening PCM. The board has not received a sentence, and the creator has
          // not heard a line to correct. Ask once for the original decision on the same item and bid.
          if (!content.turnComplete) return;
          const key = `${held.bid.item}:${held.bid.price}`;
          const note = 'Your last draft reply was withheld before playback. Nobody heard it.';
          if (!stale && wrong && lastPriceRetry !== key && !waiting.length) {
            lastPriceRetry = key;
            waiting.push(`PRODUCER: ${note} Their price is $${held.bid.price}. Hand this item to them in your own words, without a number.`);
          } else heldNotes.push(`PRODUCER: ${note}`);
          if (held.bid.sold && toolCall?.quiet) { toolCall = null; lineDueBy = 0; }
          handlers.onTrace?.(stale ? 'withheld a draft reply after the standing bid changed' : wrong ? `withheld a handover with the wrong sale price (board $${held.bid.price}): "${line.slice(0, 90)}"` : 'withheld a draft transcript that had no voice');
          content = { turnComplete: true };
        } else {
          content = { ...content, modelTurn: { parts: held.parts }, outputTranscription: { text: held.text } };
        }
        auctionLine = false;
      }
      if (content.turnComplete) auctionLine = null;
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
        if (muted || laughingInstead) continue;
        // A reply that starts by itself straight after a move, with the last line still fresh, may be that line again.
        if (!speaking && !suspect && !expected && !toolCall?.waited && Date.now() - moveAnsweredAt < 8000 && lastLine.text && Date.now() - lastLine.at < 12_000) {
          suspect = { audio: [], text: '' };
          responding = true;
        }
        if (suspect) suspect.audio.push(pcm);
        else if (speaking) hear(pcm);
        else {
          lead.push(pcm);
          // (Sound alone does not start a reply: see playsWordless.)
          if ((wordsAt || playsWordless) && loudMs(lead) >= 60) startLead();
        }
      }
      // Placeholders such as "<no speech detected>", "{pause}" or "..." are the service describing silence, not words.
      // They can arrive split across pieces ("<no", " speech>"), so an unfinished one is held until it closes.
      heldText += typeof content.outputTranscription?.text === 'string' ? content.outputTranscription.text : '';
      const open = Math.max(heldText.lastIndexOf('<'), heldText.lastIndexOf('{'));
      const unfinished = open !== -1 && !/[>}]/.test(heldText.slice(open)) && !content.turnComplete;
      // (And now and then it writes a word of its own English line in another script: "canned beans" and
      // then two Chinese characters for "any". The voice said it in English; the stray letters go.)
      const said = unfinished ? '' : heldText.replace(/<[^>]*>|\{[^}]*\}/g, '').replace(/[(\[*]\s*(?:scoffs?|laughs?|laughing|chuckles?|groans?|sighs?|gasps?|snorts?|grunts?|hmph)\s*[)\]*]\s*/gi, '').replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Cyrillic}\p{Script=Arabic}\p{Script=Devanagari}\p{Script=Thai}]+/gu, '');
      if (!unfinished) heldText = '';
      // (Its own notes, written into the account of what it said, are not words: see withoutNotes.)
      let spoken = said;
      if (said || content.turnComplete) {
        written.raw += said;
        const clean = withoutNotes(written.raw, !!content.turnComplete);
        // (Spaces already passed on before the line break came are not a reason to lose what follows.)
        const had = clean.startsWith(written.out) ? written.out : written.out.trimEnd();
        spoken = clean.startsWith(had) ? clean.slice(had.length) : '';
        if (clean.length < written.raw.length && content.turnComplete) handlers.onTrace?.('its own notes were written down as speech, and left out');
        written.out += spoken;
      }
      if (content.turnComplete) written = { raw: '', out: '' };
      const words = spoken && !/^[.\u2026\s]*$/.test(spoken) ? spoken : '';
      if (words && canLaugh()) {
        const laugh = handlers.takePunchlineLaugh?.();
        if (laugh) {
          lead = []; // no part of the generated reply has gone out yet
          laughingInstead = laughContextDue = true;
          hear(laugh, true);
        }
      }
      if (words && !wordsAt) wordsAt = Date.now();
      if (words && lead.length) startLead(); // words for it: it is a reply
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
          sayWords(held.text);
        } else if (content.turnComplete) {
          if (!suspect.text.trim() && loudMs(suspect.audio) >= 300) {
            // Sound with nothing written down for it is not a repeat: it is a line the service did not transcribe.
            const held = suspect;
            suspect = null;
            for (const pcm of held.audio) hear(pcm);
          } else {
            handlers.onTrace?.(`dropped a repeat of its last line: "${suspect.text.trim().slice(0, 60)}"`);
            suspect = null;
          }
        }
      } else if (words && !laughingInstead) {
        replyText += words;
        sayWords(words);
      }
      // The word alone is not enough ("no one bids on that" has "one" in it): the line has to be a
      // commitment, short or with the words people bid and rank with.
      // The line has reached the number: the board follows the voice, not the first sound of the line.
      if (toolCall?.waited && speaking && !toolCall.committed) {
        const at = Math.min(...toolCall.mustSay.map((word) => whereSaid(replyText, word)).filter((where) => where !== -1));
        if (Number.isFinite(at)) {
          toolCall.committed = true;
          handlers.onLineCommits?.(heardAfterMs(replyText, at));
        }
      }
      if (owed && speaking && (owed.mustSay.length ? owed.mustSay.some((word) => makes(replyText, word, !!content.turnComplete)) : !!replyText.trim())) moveSaid();
      // All of the line has been written, and the turn is not over until its voice has all arrived. A
      // sentence that ends what is written so far is not taken for finished ("Five." may yet be "Five...
      // for that?"), so a bid of one sentence reached the board when the turn ended: 0.5 to 1.2 s after
      // the voice had said it (2026-11-25T03-26-18 t=29.4: "Five." 1.24 s after their "$4.", on the
      // board 1.2 s after that). Nothing more is coming now, and whoever reads the line is told so.
      if (content.generationComplete && !content.turnComplete && speaking && !laughingInstead) handlers.onWritten?.();
      if (content.turnComplete) {
        handlers.onTrace?.('turnComplete');
        // A whole turn of voice with no word written for it was never let out.
        const unworded = !speaking && !wordsAt && loudMs(lead) >= WORDLESS_VOICE_MS;
        lead = []; // a turn that ended on its opening breath said nothing
        dropUnsounded('its turn ended');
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
        laughingInstead = false;
        rememberLaugh();
        strikes = 0;
        lastDoneAt = Date.now();
        if (spoke) swallowed = 0;
        // Two replies without the line: it is not coming. (The note that it was taken back stays, so it knows.)
        if (owed && spoke && ++owed.replies >= 2) owed = null;
        // A cue that cut off some reply of the service's own and was then left unanswered is asked again, once.
        if (lastAsk) {
          if (lastAsk.eaten && !spoke && !movedThisTurn && swallowed < 1) {
            swallowed += 1;
            handlers.onTrace?.('the cue was swallowed; asking it again');
            waiting.unshift(lastAsk.text);
          }
          lastAsk = null;
        }
        // A reply that only repeated moves is not the line they are waiting for: keep waiting for it.
        const onlyRepeated = repeatOnly && !spoke;
        repeatOnly = false;
        if (onlyRepeated && toolCall?.waited) {
          lineDueBy = Date.now() + LINE_DUE_MS;
          responding = true;
        } else if (toolCall) {
          // A move made without a word is invisible on a voice call. But the words may be on their way:
          // this service is asked to move first and speak in the reply it makes next (it always makes
          // one). They may also be out already: it sometimes says the line in one reply and moves in the next.
          // Only a line said since the cue (or the creator's words) that this move answers: an older
          // line that happens to hold the same word ("saving one for something better") is not it.
          const justSaid = Date.now() - lastLine.at < 5000 && lastLine.at > Math.max(askedBefore, creatorStoppedAt) ? lastLine.text : '';
          const words = `${justSaid} ${spoke ? replyText : ''}`;
          // (A line with sound in it and no words written down was said: the service does not always
          // write its own lines down, and a bid said that way was asked for a second time.)
          const unwritten = spoke && !replyText.trim() && replyLoud >= 300;
          const saidIt = unwritten || (toolCall.mustSay.length ? toolCall.mustSay.some((word) => says(words, word)) : !!words.trim());
          if (movedThisTurn && !spoke && !toolCall.waited && (toolCall.failed || !saidIt)) {
            // Wait for the line. If the move did not count, the result has told it why, and it puts that right itself.
            toolCall.waited = true;
            lineDueBy = Date.now() + LINE_DUE_MS;
            responding = true;
            askedAt = Date.now();
          } else if (!movedThisTurn && !spoke && toolCall.waited && !toolCall.again && (toolCall.failed || !saidIt)) {
            // The line was cut off before a word of it was out: the creator spoke in the half second
            // between the move and the words, and this service drops a reply it has not started saying.
            // A move is made by saying it. So where the game can, it takes the move back: nothing of it
            // was shown, and it does not stand in the way of what the creator does next. It is made
            // again the moment the cohost says it.
            const note = toolCall.failed ? null : (handlers.onMoveUnsaid?.() ?? null);
            if (note) {
              owed = { mustSay: toolCall.mustSay, note: `PRODUCER: ${note}`, replies: 0 };
              heldNotes.push(owed.note);
              recentMoves.clear(); // made again, it is a new move, not the service repeating itself
              toolCall = null;
              lineDueBy = 0;
              handlers.onTrace?.('the line for that move was cut off before it began; the move is taken back until it is said');
            } else {
              // It cannot be taken back (it settled something). The line is still owed: their words get
              // an answer next, and it belongs in that answer.
              toolCall.again = true;
              lineDueBy = Date.now() + LINE_AGAIN_MS;
              responding = true;
              askedAt = Date.now();
              handlers.onTrace?.('the line for that move was cut off before it began; waiting for it in the next reply');
            }
          } else {
            const move = toolCall;
            toolCall = null;
            lineDueBy = 0;
            // If the producer already has something newer to say, that is what gets said: asking for an
            // old bid to be spoken after the item has gone is how the cohost ends up saying "Three." at nothing.
            if (move.failed || !saidIt) {
              // A move that was refused is chased only when the line said it as though it had happened.
              // Chased whatever was said, the cohost said its line twice.
              const claimed = !move.failed || !spoke || move.claims.some((word) => states(words, word));
              if (waiting.length) handlers.onTrace?.('the line for that move was never said; the game has moved on');
              else if (claimed) waiting.push(chaseUp(move));
            }
            // The words are out and the move is made, and one more reply is coming that nobody asked for.
            else if (movedThisTurn && move.quiet) unaskedUntil = Date.now() + UNASKED_WITHIN_MS;
          }
        }
        movedThisTurn = false;
        if (cutAt !== null) {
          const totalMs = replyBytes / BYTES_PER_MS;
          if (replyText && cutAt < totalMs - 250) {
            const cut = Math.floor(replyText.length * Math.max(0, cutAt / totalMs));
            const heard = replyText.slice(0, replyText.lastIndexOf(' ', cut) + 1).trim();
            heldNotes.push(
              heard
                ? `PRODUCER: The creator cut you off. The only part of your last reply anyone heard was: "${heard}" The rest was never said.`
                : 'PRODUCER: The creator cut you off before any of your last reply was heard. It was never said.',
            );
            passing.add(heldNotes.at(-1)!); // about "your last reply": untrue once it has spoken again
          }
          cutAt = null;
        }
        if (spoke && replyText.trim()) lastLine = { text: replyText, at: Date.now() };
        // It has answered the creator in words of its own: a cue that only asked for a reaction to what
        // they did, and came in after they did it, is not asked on top of that (see reactions). What it
        // says happened is kept for the next thing the cohost is asked, marked as dealt with.
        const answered = spoke && !!replyText.trim();
        // A reply of give-up words and nothing else ("Take it.", "You got it.") is no answer to a sale it
        // won: it sounds like handing the thing back. (Rank 18 of the second judging, 2026-11-25: "Take it
        // for 6." got "Take it." twice, and that counted as its line about winning, mystery-gemini-scripted
        // 27.4 and 47.3.)
        const sentences = replyText.split(/(?<=[.!?])\s+/).map((one) => one.trim()).filter(Boolean);
        const onlyGaveUp = answered && sentences.length > 0 && sentences.every((one) => cohostGivesUp(one, true));
        for (const [cue, { since, passes }] of reactions) {
          const at = waiting.indexOf(cue);
          if (at === -1) reactions.delete(cue);
          else if (answered && replyStartedAt >= since && !(onlyGaveUp && / went to you for /.test(cue))) {
            waiting.splice(at, 1);
            reactions.delete(cue);
            if (!passes) {
              // (For the next thing it is asked and no longer: if it speaks again unasked first, this is old news.)
              // Only its first sentence, the fact ("Shrek went to you for $7."): passed on whole, its ask
              // came out one item late on top of his jab (rank 13 of the second judging, 2026-11-25,
              // mystery-gemini-scripted 51.2-52.5).
              heldNotes.push(`PRODUCER: This was for a moment you have since answered in words of your own. Keep what it tells you, and react to it no further: ${cue.replace(/^PRODUCER:\s*/, '').split(/(?<=[.!?])\s+/)[0]}`);
              passing.add(heldNotes.at(-1)!);
            }
            handlers.onTrace?.(`it answered them in its own words, so the reaction it was to be asked for is ${passes ? 'dropped' : 'only noted'}: ${cue.replace(/\s+/g, ' ').slice(0, 120)}`);
          }
        }
        if (soundAt) {
          const loud = Math.round(replyLoud);
          handlers.onTrace?.(
            wordsAt
              ? `reply timing: words ${wordsAt - soundAt} ms after its first sound, ${loud} ms of voice, ${replyText.trim().length} letters`
              : `reply timing: sound and no words, ${loud} ms of voice`,
          );
        }
        wordsAt = soundAt = 0;
        replyText = ''; // the next turn starts with nothing said
        // (Unless something else is about to be asked of it anyway.)
        if (unworded && !waiting.length) wordless();
        else if (unworded) handlers.onTrace?.('a reply had a voice and no words: not played');
        // Anything that came in while it was talking is delivered now, together, as one cue.
        if (waiting.length) ask(waiting.pop()!);
      }
    };
  }
  connect();

  return {
    appendAudio(pcm) {
      if (!ready || closed) return;
      dropLead(); // the microphone is the steadiest clock there is
      if (options.creatorTalking?.()) voiceAt = Date.now();
      if (micHoldUntil) {
        if (Date.now() < micHoldUntil) return void micHeld.push(pcm);
        releaseMic();
      }
      sendMic(pcm);
    },
    sendText(text) {
      if (!ready || closed) return;
      creatorStoppedAt = Date.now();
      ask(text);
    },
    remember(text, onAbandoned) {
      if (closed) return;
      // (Not ready yet: nothing can be put in, and whoever asked is told so rather than left believing it was.)
      if (!ready) return void onAbandoned?.();
      // Added to the conversation as context, with the turn left open, so nothing is said in answer
      // to it. While it is mid-reply the service is busy with that; it goes in the moment it is free.
      const add = () => send({ clientContent: { turns: [{ role: 'user', parts: [{ text: `PRODUCER: ${text}` }] }], turnComplete: false } });
      if (!speaking && !responding) return add();
      const waitUntil = Date.now() + 20_000;
      let settled = false; // (once only, however the timer is run)
      const timer = setInterval(() => {
        if (settled) return clearInterval(timer);
        if (closed) {
          settled = true;
          return clearInterval(timer);
        }
        // Busy the whole time: dropped, and said so (it was dropped silently before, and a stream item
        // told this way was lost to the cohost with nobody knowing).
        if (Date.now() > waitUntil) {
          settled = true;
          clearInterval(timer);
          return void onAbandoned?.();
        }
        if (speaking || responding) return;
        settled = true;
        clearInterval(timer);
        add();
      }, 250);
    },
    note(text, respond = false, delayMs = 0, passes: boolean | string = false, ifSilent = false) {
      if (!ready || closed) return;
      if (!respond) {
        const note = `PRODUCER: ${text}`;
        // Two orders for two bids, one of them already overtaken, went out together ("Go to $4", "Go to
        // $6"). With a name, the newer one replaces the older; with no text, the older is just removed.
        // A named note stays until it is delivered, replaced or removed.
        if (typeof passes === 'string') {
          const old = named.get(passes);
          if (old) {
            heldNotes = heldNotes.filter((held) => held !== old);
            passing.delete(old);
          }
          named.delete(passes);
          if (!text) return;
          named.set(passes, note);
        }
        heldNotes.push(note);
        // (A named note is the game's to take back when it stops being true; an unnamed one passes by itself.)
        if (passes === true) passing.add(note);
        return;
      }
      const cue = `PRODUCER: ${text}`;
      /**
       * `ifSilent`: the line asked for is only a reaction to what the creator has just done (the sale
       * after their pass). If the cue has to wait, and the service answers them in words of its own
       * meanwhile, it is not asked (see reactions): 4.2 s and 6.8 s of nothing came of asking a sale
       * cue on top of an answer already on its way (2026-11-21T06-24-47 t=139.2, 2026-11-25T03-26-18 t=231.0).
       * With `passes` as well, a cue that is not asked is not kept either.
       */
      const asked = () => {
        if (ifSilent) reactions.set(cue, { since: options.creatorLastVoiceAt?.() ?? 0, passes: passes === true });
        ask(cue);
      };
      if (delayMs <= 0) return asked();
      holding += 1;
      setTimeout(() => {
        holding -= 1;
        if (closed) return;
        // If the creator started talking during the pause, the note waits for the reply to them.
        if (creatorSpeaking) heldNotes.push(cue);
        else asked();
      }, delayMs);
    },
    interject(text) {
      if (!ready || closed) return;
      overTalkNext = true;
      ask(`PRODUCER: ${text}`, true);
    },
    interrupted(playedMs) {
      playbackEndsAt = Date.now();
      // Still arriving: how much of it there is, is not known yet. Settled when it ends.
      if (speaking) {
        cutAt = playedMs;
        studioCutAt = Date.now();
        return;
      }
      const totalMs = replyBytes / BYTES_PER_MS;
      if (!replyText || playedMs >= totalMs - 250) return;
      const cut = Math.floor(replyText.length * Math.max(0, playedMs / totalMs));
      const heard = replyText.slice(0, replyText.lastIndexOf(' ', cut) + 1).trim();
      heldNotes.push(
        heard
          ? `PRODUCER: The creator cut you off. The only part of your last reply anyone heard was: "${heard}" The rest was never said.`
          : 'PRODUCER: The creator cut you off before any of your last reply was heard. It was never said.',
      );
      passing.add(heldNotes.at(-1)!); // about "your last reply": untrue once it has spoken again
    },
    see(jpeg) {
      // A still, sent the way a camera frame is. It makes no reply by itself: it is what the model has
      // in front of it the next time it speaks. (Checked with scripts/vision-probe.ts: it said what
      // was in each of two pictures, at 64 to 256 tokens a picture.)
      if (ready && !closed) send({ realtimeInput: { video: { data: jpeg.toString('base64'), mimeType: 'image/jpeg' } } });
    },
    heldBack(again) {
      // Waiting to start again: a second and a half is the longest it waits. Started again: its whole
      // length from now.
      if (again) replyStartedAt = Date.now();
      playbackEndsAt = again ? replyStartedAt + replyBytes / BYTES_PER_MS : Math.max(playbackEndsAt, Date.now() + 1500);
    },
    unheard(text) {
      if (!ready || closed) return false;
      // (Whether the service heard the sentence is the caller's to judge: it knows when the sentence was
      // said. While the cohost is on a line of its own the service is not listening at all, a bid said
      // then is exactly what it misses, and this waits for the line to end like any other cue.)
      handlers.onTrace?.(`did not hear the creator; passing on what the producer heard${speaking || responding ? ' when this reply ends' : ''}: "${text.slice(0, 100)}"`);
      creatorStoppedAt = Date.now();
      heardAt = Date.now();
      ask(text);
      // Still waiting its turn? Then the service may yet write the same words down itself (see passedOn).
      passedOn = waiting.includes(text) ? { text, at: Date.now() } : null;
      return true;
    },
    /**
     * The service waits about 1.1 s of silence to be sure the creator has finished, and that is most of
     * the two seconds before a bid is answered. Told that the audio stream has ended, it stops waiting
     * (measured: the turn ends 0.1 to 0.3 s later, and the first sound comes about 0.4 s sooner when
     * this is sent within a quarter of a second of their last word). The microphone keeps flowing: this
     * is a nudge, not a pause, and if they do go on they are heard as usual. Nothing else did it:
     * "activityEnd" is ignored while the service does its own listening, text changes nothing, and a
     * shorter wait for everything cuts into their sentences.
     *
     * OFF unless YAPPED_EARLY_END=on. In a whole replayed game it did not pay: it could be sent for five
     * moves in sixteen (the rest were said under the cohost's line or the reader's), and on those the
     * voice came 1.4 to 3.1 s after the creator's, no sooner than without it. In the probe one line in
     * twelve after it came out in another language. Kept for the day the service answers faster.
     */
    endOfTurn() {
      if (!ready || closed || env('YAPPED_EARLY_END') !== 'on') return false;
      if (speaking || responding || micHoldUntil || Date.now() < playbackEndsAt) return false;
      send({ realtimeInput: { audioStreamEnd: true } });
      earlyEndAt = Date.now();
      return true;
    },
    creatorTalkingFor: () => (creatorSpeaking ? Date.now() - creatorStartedAt : 0),
    floorBusy() {
      const now = Date.now();
      // A reply that never comes, or that starts and is never finished, must not freeze the session:
      // everything else waits on the cohost having the floor. (A whole game once hung on this.)
      // While the creator is talking the service sits on its reply: nine cues of nine sent into their
      // speech were answered only once they had stopped. So no clock runs out on them. (A voice in the
      // last 1.2 s counts as talking: at 0.6 s the chase went out in one of their breaths.)
      if (options.creatorTalking?.()) voiceAt = now;
      if (lineDueBy && now > lineDueBy && !speaking && now - voiceAt < 1200) lineDueBy = voiceAt + 3000;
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
      // (Up to 25 seconds of it, so a loud room cannot freeze the session.)
      const waitedFrom = Math.max(askedAt, heardAt, now - askedAt < 25_000 ? voiceAt : 0);
      const neverCame = responding && !speaking && now - waitedFrom > REPLY_GIVE_UP_MS && now - lastHeardAt > 1500;
      dropLead();
      // (What arrived has been played out a second ago and nothing has come for two and a half.)
      // The creator talked over it and the studio stopped playing it. The service does not know: it sits
      // on the turn, hearing nothing, for as long as the line would have taken, and what they said over
      // it is lost on it. (Twice in one game that was three and four seconds of dead air after their
      // last word, and then an answer to something else.) Once they have stopped, the turn is ended from
      // here and the cohost is given their words to answer.
      const talkedOver = speaking && studioCutAt > 0 && now - studioCutAt > 500 && now - lastAudioAt > 400 && !options.creatorTalking?.();
      const neverEnded = talkedOver || (speaking && now - lastAudioAt > 2500 && now > playbackEndsAt + 1000);
      if (neverCame || neverEnded) {
        // The end packet can arrive after a complete local laugh or spoken guess. Closing
        // that reply is enough; another voice prompt would take the human's turn away.
        const yieldedFloor = neverEnded && !talkedOver &&
          (laughingInstead || (options.game === 'who-am-i-turns' && expectsSpokenAnswer(replyText)));
        handlers.onTrace?.(neverCame ? 'gave up waiting for a reply' : talkedOver ? 'they talked over the reply; ending it and answering them' : 'the reply never finished; moving on');
        // What of it was heard, worked out before the line is forgotten.
        let cutNote = '';
        if (cutAt !== null) {
          const totalMs = replyBytes / BYTES_PER_MS;
          const cut = Math.floor(replyText.length * Math.max(0, Math.min(1, totalMs ? cutAt / totalMs : 0)));
          const heard = replyText.slice(0, replyText.lastIndexOf(' ', cut) + 1).trim();
          const over = options.creatorSaidSince?.(studioCutAt - 1500).trim() ?? '';
          cutNote = `PRODUCER: They talked over you. ${heard ? `All anyone heard of your line was: "${heard}" The rest was never said.` : 'None of your line was heard: it was never said.'} ${
            over ? `What they said over you: "${over.slice(0, 240)}". Answer that now, to their face, in one short sentence.` : 'Answer what they said, to their face, in one short sentence.'
          }`;
          cutAt = null;
        }
        const wasTalkedOver = talkedOver;
        if (auctionLine) auctionLine = 'discard';
        studioCutAt = 0;
        dropUnsounded(neverCame ? 'gave up waiting for it' : 'the turn was ended here');
        if (speaking) {
          speaking = false;
          handlers.onEvent({ type: 'cohost-done' });
        }
        responding = false;
        toolCall = null;
        suspect = null;
        muted = null;
        laughingInstead = false;
        rememberLaugh();
        movedThisTurn = false;
        lineDueBy = 0;
        replyText = '';
        lastDoneAt = now;
        // Being talked over is not the service failing.
        if (!wasTalkedOver && !yieldedFloor) strikes += 1;
        if (strikes >= 2) {
          // Twice in a row means the connection is dead in all but name. Drop it; it is reopened and resumed.
          strikes = 0;
          handlers.onTrace?.('no answer twice in a row; reconnecting');
          ws.terminate();
        } else if (waiting.length) ask(cutNote ? `${cutNote}\n${waiting.pop()!}` : waiting.pop()!);
        else if (cutNote) ask(cutNote);
        // Nothing is queued to shake it loose, and a reply that hangs leaves the service answering
        // nobody until something is typed at it. So something is.
        else if (!yieldedFloor) ask('PRODUCER: You went quiet. If they said something you have not answered, answer it now, to their face, in one short sentence. If not, pick up where the two of you left off, in a few words.');
      }
      // The creator is only known to be talking while their words keep arriving.
      if (creatorSpeaking && Date.now() - lastHeardAt > 2500) creatorStopped();
      return creatorSpeaking || responding || holding > 0 || Date.now() < playbackEndsAt;
    },
    quietSince: () => Math.max(creatorStoppedAt, lastDoneAt, playbackEndsAt),
    close() {
      if (closed) return;
      closed = true;
      clearTimeout(answerTimer);
      ws.close(1000);
    },
  };
}
