import type { RawData, WebSocket } from 'ws';
import type { LiveCommand, LiveEvent, Persona } from '@yapped/shared';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';
import { env } from '../env.js';
import { getPersona, slipIn, slipNote } from '../cohost/persona.js';
import { createColdShoulder, isDig, LONG_SILENCE_MS, PILED_ON, REVERSAL_CHANCE, SHOT_REVERSED, SHOT_TAKEN } from '../cohost/dig.js';
import { createBoasts, isBoast, VERDICT_GIVEN } from '../cohost/chemistry.js';
import { checkClaim, checkedNote } from '../trends.js';
import { createLaughs, HEARD_JUDGE, LAUGH_CHANCE, LAUGH_KEEPS_MS, loadLaughs, verdictOf } from '../cohost/laughs.js';
import { UserError } from '../http-util.js';
import { getDeck } from '../game/decks.js';
import fs from 'node:fs';
import path from 'node:path';
import { projectsDir } from '../config.js';
import { createGame, type Game, type Set } from '../game/game.js';
import { asksForNext } from '../game/player.js';
import { numberInWords, readSpokenMove } from '../game/spoken.js';
import { spokenRank } from '../game/blind-ranking.js';
import { expectsSpokenAnswer, heardAfterMs, sameWords } from './gemini-live.js';
import { liveSessions } from './open.js';
import { judgeBid } from '../game/referee.js';
import { think, thinkWell } from '../game/think.js';
import { getSession } from '../project.js';
import { LiveRecording } from './recording.js';
import { LiveUsage, saveUsage } from './usage.js';
import { characterOf, loadStanding, moodLine, moodNow, saveStanding, WANTS_WRITER, type Standing } from '../cohost/character.js';
import { loadMemories, MemoryDesk, rememberSession } from '../cohost/memory.js';
import { loadMurmurs, murmurDue, murmurFor } from '../cohost/murmurs.js';
import { chatGate, videoIdFrom, watchYouTubeChat } from './chat.js';
import { watchRestreamChat } from './restream.js';

/**
 * A cohost that only hears is talking to a voice. Shown the creator's camera now and then it can do
 * what anyone on a video call does: notice the face they pull when they lose one, or what they are
 * doing while they think. Off unless the creator turns it on, and only where the voice model can see.
 */
const SEES =
  'You can see them through their camera: a still, every several seconds. Use it the way a friend on a video call would, now and then and only when there is something worth a remark: the look on their face when they lose one, what they are doing while they think, something behind them. One short remark, in passing, as part of whatever else you are saying. Never describe the picture, never say you were sent an image or a frame, and never comment on how they look in a way a friend would not. If you cannot make them out, say nothing about it.';
/** At most one still in this long reaches the voice service. */
const SEE_EVERY_MS = 12_000;

/** How long nobody has to have spoken before the cohost may bring something up by itself. */
const QUIET_BEFORE_PIPING_UP_MS = 20_000;
import { openEars, type Ears } from './ears.js';
import { getChannel, writeSessionInfo } from '../channels.js';
import { produceLater } from '../produce.js';
import { createReader } from './reader.js';
import type { Deck } from '@yapped/shared';
import { isChain, openCohost } from './cohost.js';
import type { LiveCohost } from './grok-voice.js';

const DEFAULT_SETUP = 'No game is running. This is open conversation: react to whatever the creator brings up.';
/** The small words of the languages the voice service drifts into. (None that is also an English word.) */
const OTHER_TONGUES = new Set(
  'ich du das ist nicht und kannst kann der ein eine mit mir dir wir sie auf zu ja nein mithalten aber auch sehr gut dein mein wie wo warum danke bitte haben habe hast bin bist sind mehr viel nur noch schon jetzt el los las que es en una por para con tu yo muy pero esto eso como porque gracias tienes tengo puedes puedo nada todo le les des est et je vous nous pas ne qui pour avec mais bien oui merci mon peux suis'.split(' '),
);
const ENGLISH_SMALL = new Set(
  "the you your i is it that to and a of for on in my me not don't can't with this have are was be at but just so what no do get got like all we they he she will would can need want go one two three four five six seven eight nine ten take it's i'll you're that's".split(' '),
);
/** A whole sentence (of four words or more) in this line that the cohost has already said in one of its earlier lines, if there is one. */
/**
 * A piece of the cohost's line as it is written down, without the stage directions the voice service
 * writes for the sounds it makes: "*(wheezing, breathless laugh)*", "(laughs)", "[laughing]". They come
 * in pieces, so `state` carries whether a bracket is open from one piece to the next.
 */
export function withoutDirections(delta: string, state: { depth: number }): string {
  let out = '';
  for (const char of delta) {
    if (char === '(' || char === '[') state.depth += 1;
    else if ((char === ')' || char === ']') && state.depth > 0) state.depth -= 1;
    else if (state.depth === 0 && char !== '*') out += char;
  }
  return out.replace(/^\s*…\s*/, '');
}

export function repeatsItself(line: string, earlier: string[]): string | null {
  const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9' ]/g, ' ').replace(/\s+/g, ' ').trim();
  const before = earlier.flatMap((said) => said.split(/(?<=[.!?])\s+/)).map(plain);
  for (const sentence of line.split(/(?<=[.!?])\s+/)) {
    const words = plain(sentence);
    if (words.split(' ').length >= 4 && before.includes(words)) return sentence.trim();
  }
  return null;
}

/**
 * The sentences of a line that are finished, from `from` on: each ends in a full stop, a question or
 * an exclamation mark that is followed by more of the line. One that ends the text so far waits for
 * the next piece ("Five." may yet be "Five... for that?"), unless the line is `over`. An ellipsis does
 * not end a sentence.
 */
export function finishedSentences(line: string, from: number, over: boolean): { sentences: { text: string; at: number }[]; next: number } {
  const sentences: { text: string; at: number }[] = [];
  let next = from;
  const end = /(?<![.\u2026])[.!?]["')\u201d]?(?=\s)/g;
  end.lastIndex = from;
  for (let match = end.exec(line); match; match = end.exec(line)) {
    const stop = match.index + match[0].length;
    const text = line.slice(next, stop).trim();
    if (text) sentences.push({ text, at: next + (line.slice(next, stop).length - line.slice(next, stop).trimStart().length) });
    next = stop;
  }
  if (over && line.slice(next).trim()) {
    const rest = line.slice(next);
    sentences.push({ text: rest.trim(), at: next + (rest.length - rest.trimStart().length) });
    next = line.length;
  }
  return { sentences, next };
}

/** Whether a line of the cohost's is in another language: letters English does not have, or mostly the small words of German, Spanish or French. */
export function looksForeign(line: string): boolean {
  const tokens = line.toLowerCase().match(/[a-zà-ÿ']+/g) ?? [];
  if (tokens.length < 2) return false;
  if (/[äöüßñ¿¡àâçèêëîïôùûœ]/i.test(line)) return true;
  const foreign = tokens.filter((word) => OTHER_TONGUES.has(word)).length;
  const english = tokens.filter((word) => ENGLISH_SMALL.has(word)).length;
  return foreign >= 2 && foreign > english;
}
const TICK_MS = 250;
/** Only exceptionally quick natural replies need a chance for the creator to finish a breath. */
const NATURAL_REPLY_GAP_MS = 600;

/**
 * How much longer the first delivery of a natural reply should wait. The replay's two mid-sentence
 * replies began after only 303 ms and 171 ms; ordinary replies and game moves keep their fast path.
 */
export function naturalReplyHoldMs(now: number, lastVoiceAt: number, replyLatencyMs: number | null, gameMove: boolean): number {
  if (gameMove || lastVoiceAt <= 0 || replyLatencyMs === null || replyLatencyMs >= NATURAL_REPLY_GAP_MS) return 0;
  return Math.max(0, NATURAL_REPLY_GAP_MS - Math.max(0, now - lastVoiceAt));
}

/** A recorded laugh may stand in for a wordless social reply, but never for a game move. */
export function wordlessLaughCanStandAlone(words: string, movedInReply: boolean, gameMoveOwed: boolean, interrupted: boolean): boolean {
  return !words.trim() && !movedInReply && !gameMoveOwed && !interrupted;
}

const wordsKey = (text: string) => text.toLowerCase()
  .replace(/\b(by|after) our (?=\d)/g, '$1 hour ')
  .replace(/\b(\d{1,3})(?::00)?\b/g, (_, n: string) => numberInWords(Number(n)))
  .replace(/['’]s\b/g, 's').replace(/[^a-z0-9]+/g, ' ').trim();

/** Two ears can write numbers differently or join a preceding setup to the same punchline. */
export function samePunchline(key: string, latest: string): boolean {
  const sentences = latest.split(/(?<=[.!])\s+/);
  if (latest.includes('?') || sentences.some((s) => expectsSpokenAnswer(s) ||
    /^(?:please\s+)?(?:tell me|give me|answer|explain|remind me|check the score)\b/i.test(s.trim()))) return false;
  if (key === wordsKey(latest)) return true;
  return sentences.length > 1 && key.split(' ').length >= 4 && key === wordsKey(sentences.at(-1)!);
}

/** Only settled play leaves room for a joke to replace speech. The next card or item ends that window. */
export function settledJokeWindow(board: { format: string; phase: string; itemNumber?: number; round?: number } | undefined, verdictGiven: boolean): string | null {
  if (board?.phase === 'finished' && verdictGiven) return 'finished';
  if (board?.format === 'blind-auction' && board.phase === 'sold') return `sale-${board.itemNumber}`;
  if (board?.format === 'who-am-i' && board.phase === 'solved') return `round-${board.round}`;
  return null;
}

// Ceilings on a live session. The voice service bills by the minute, so a session
// that is forgotten, or opened by something that should not have, cannot run on.
const MAX_SESSION_MINUTES = Math.max(1, Number(env('YAPPED_MAX_SESSION_MINUTES')) || 30);
const MAX_SESSIONS_AT_ONCE = 2;
/** Mic audio is 48,000 bytes a second. Anything far beyond that is not a microphone. */
const MAX_AUDIO_BYTES_PER_SECOND = 4 * LIVE_SAMPLE_RATE * 2;
let sessionsOpen = 0;

/** What a cohost remembers about past games with this creator. One small file per persona. */
interface CohostMemory {
  games: number;
  /** `uses` counts how many games a memory has been brought up in; each is used once. */
  memories: { at: string; text: string; uses?: number }[];
}

/** The pace slider (1 slowest to 100 fastest) as a multiplier on the producer's waits: 2.5x down to 0.4x, 1x in the middle. */
const paceMultiplier = (value: number) => 2.5 * Math.pow(0.16, Math.max(1, Math.min(100, value)) / 100);

/**
 * One studio connection = one live session: the creator, the cohost and,
 * when a deck is chosen, the producer running a game between them.
 * Binary messages are audio, text messages are JSON.
 */
export async function handleLiveSocket(ws: WebSocket, url: URL): Promise<void> {
  // Everything that happens in the session is written to a log as it happens, one line each,
  // so a report like "it gave me a bid I didn't make" can be traced afterwards.
  const startedAt = Date.now();
  const logFile = path.join(projectsDir, '_live-logs', `${new Date(startedAt).toISOString().replace(/[:.]/g, '-')}.jsonl`);
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const logStream = fs.createWriteStream(logFile, { flags: 'a' }); // a stream keeps the lines in the order they happened
  logStream.on('error', () => undefined);
  const log = (entry: Record<string, unknown>) => logStream.write(JSON.stringify({ t: Math.round((Date.now() - startedAt) / 100) / 10, ...entry }) + '\n');
  let cohostSaid = '';
  const cohostLines: string[] = [];
  /** The creator's last whole sentence, by the best account there is of it, and whether its silence has been chased. */
  let lastSaid: { text: string; at: number; nudged: boolean; continued?: boolean; wholeJoke?: string } | null = null;
  /** The creator's last few sentences as the producer's own ears heard them, and the one still being said. */
  const earsSaid: { text: string; at: number }[] = [];
  let earsSaying: { text: string; at: number } | null = null;
  const creatorSaidSince = (at: number) => {
    const done = earsSaid.filter((one) => one.at >= at).map((one) => one.text);
    if (earsSaying && earsSaying.at >= at && !done.length) done.push(earsSaying.text);
    return done.join(' ');
  };
  let nameUses = 0; // how often the cohost has said the creator's name

  // If the session is being recorded, the same events (and the cohost's voice) also go into the project.
  const recording = new LiveRecording();
  let currentReply = 0;
  let deckUsed: Deck | null = null;
  // Automated tests ask for no memory. Their sessions are not shows: they are not cut by themselves
  // (unless a test of the cutting asks for it), and autopilot never posts them.
  const isTest = url.searchParams.get('memory') === 'off';
  const cutsItself = () => !isTest || env('YAPPED_PRODUCE_TESTS') === '1';
  let personaUsed: Persona | null = null;
  // The creator has let the cohost see them (see SEES): when it last was shown a still, and how many.
  let sees = false;
  let sawAt = 0;
  let seen = 0;
  let standing: Standing | null = null; // what the cohost wanted and felt before this session (see cohost/character.ts)
  let creatorUsed = '';
  /** Log something that belongs in the recording too. */
  const keep = (entry: Record<string, unknown>) => {
    log(entry);
    recording.note(entry);
  };

  /**
   * In a game where the cohost moves by speaking (see Game.onCohostSentence), each sentence it finishes
   * goes to the game as it is written down, which is well before the voice reaches it. A move made that
   * way is held like any move of its own, and goes on the board as the voice reaches the word that
   * makes it. One the game refuses was still heard by the creator, so the cohost is asked to put it right.
   */
  let sentencesTaken = 0; // how much of the line now being said has been given to the game
  let refusal = ''; // why a move said in this reply did not count, if one did not
  let corrected = false; // the reply before this one was asked for to put such a move right
  const spokenMoves = (over: boolean) => {
    if (!game?.onCohostSentence) return;
    // What the studio cut off was not heard: nothing more of that reply is a move.
    if (currentReply !== cutReply) {
      const { sentences, next } = finishedSentences(cohostSaid, sentencesTaken, over);
      sentencesTaken = next;
      for (const { text, at: startsAt } of sentences) {
        inOwnMove = true;
        let made: ReturnType<NonNullable<Game['onCohostSentence']>> = null;
        try {
          made = game.onCohostSentence(text);
        } finally {
          inOwnMove = false;
        }
        if (made && 'moved' in made) {
          movedInReply = true;
          const at = Math.max(startsAt, cohostSaid.toLowerCase().indexOf(made.moved.toLowerCase(), startsAt));
          const wait = audibleFrom + heardAfterMs(cohostSaid, at) - 80 - Date.now();
          clearTimeout(heldTimer);
          if (wait <= 0 || !heldForLine.length) showHeld();
          else heldTimer = setTimeout(showHeld, Math.min(wait, HOLD_FOR_LINE_MS));
          log({ type: 'trace', what: `took its move from what it said: "${text.slice(0, 60)}"` });
        } else if (made && 'refused' in made) {
          refusal = made.refused;
          log({ type: 'trace', what: `it said a move that did not count ("${text.slice(0, 60)}"): ${made.refused}` });
        }
      }
    }
    if (!over) return;
    // One correction for the reply, when it is over: not when a later sentence of it made a good move
    // ("Five. Really. Six."), and not for the reply that was itself asked for to put one right.
    const wrong = refusal && !movedInReply && !corrected ? refusal : '';
    corrected = !!wrong;
    refusal = '';
    if (wrong) {
      cueAskedAt = Date.now();
      cohost?.note(`What you just said did not count: ${wrong}`, true);
    }
  };

  const send = (event: LiveEvent) => {
    if (event.type === 'cohost-text') {
      cohostSaid += event.delta;
      recording.replyText(currentReply, event.delta);
      spokenMoves(false);
    } else if (event.type === 'cohost-done') {
      spokenMoves(true); // whatever it said last, with or without a full stop
      sentencesTaken = 0;
      doneAt = Date.now();
      // The funny-line verdict can select a recorded laugh even when the voice itself returns no audio.
      // Let that laugh be the whole social answer, but never consume a move the game is still owed or
      // resurrect a reply the creator has interrupted. A due laugh belongs to this turn only.
      const dueLaugh = currentLaugh();
      laughDue = null;
      const now = Date.now();
      if (
        dueLaugh?.until && dueLaugh.until >= now &&
        wordlessLaughCanStandAlone(cohostSaid, movedInReply, game?.expectsCohostMove?.() === true, currentReply === cutReply) &&
        now - deliveredAt > 400 && now >= audibleUntil && now - micLoudAt >= 250
      ) {
        const pcm = Buffer.concat([dueLaugh.pcm, Buffer.alloc(Math.round(LIVE_SAMPLE_RATE * 0.12) * 2)]);
        laughedInReply = true;
        replyAudioMs += (pcm.length / (LIVE_SAMPLE_RATE * 2)) * 1000;
        keep({ type: 'laugh', mode: 'alone', reply: currentReply, ms: Math.round(dueLaugh.pcm.length / ((LIVE_SAMPLE_RATE * 2) / 1000)) });
        deliverReplyAudio(pcm, dueLaugh.pcm);
      }
      // The line is over: whatever its move did is shown now. (Unless it is still sounding: a line that
      // waited behind the reader is handed over whole, and its board still goes up at its number.)
      if (heldForLine.length && Date.now() >= audibleUntil - 150) showHeld();
      // Of a line the creator talked over, only what was heard was said: the rest of it went into the
      // record, and from there into memory, as an argument it had made ("leads to a mental breakdown").
      if (currentReply === cutReply && cutHeardMs !== null) {
        const total = replyAudioMs;
        const cut = Math.floor(cohostSaid.length * Math.max(0, Math.min(1, total ? cutHeardMs / total : 0)));
        if (cutHeardMs < total - 250) {
          log({ type: 'trace', what: `cut off: "${cohostSaid.slice(0, 80)}" was written, ${Math.round(cutHeardMs)} of ${Math.round(total)} ms heard` });
          cohostSaid = cohostSaid.slice(0, cohostSaid.lastIndexOf(' ', cut) + 1).trim();
        }
      }
      cutHeardMs = null;
      log({ type: 'cohost-said', text: cohostSaid });
      desk?.cohostSaid(cohostSaid);
      // A line that slipped out of character has been heard already; the cohost is told before its next one.
      const slip = personaUsed ? slipIn(cohostSaid, personaUsed) : null;
      if (slip) {
        log({ type: 'slip', ...slip });
        cohost?.note(slipNote(slip.kind));
      }
      // After a game it gave its verdict three times over, word for word, to whatever the creator said.
      // In a game nothing can be handed to it between replies; once the game is over a note can go in
      // without making it speak, so it is told what it has just done.
      const again = repeatsItself(cohostSaid, cohostLines);
      if (again && cohost?.remember && (!game || (game.state() as { phase?: string }).phase === 'finished')) {
        log({ type: 'trace', what: `it said "${again.slice(0, 60)}" again; telling it so` });
        cohost.remember(`You have just said "${again}" again, in the same words as before, and they heard it both times. Do not say it again, or another version of it: answer the exact thing they say next, in a sentence you have not used.`);
      }
      // Its verdict on a finished game is given once: pushed on it, it gave it four times in five lines.
      if (!verdictGiven && cohostSaid.trim() && game && (game.state() as { phase?: string }).phase === 'finished' && cohost?.remember) {
        verdictGiven = true;
        cohost.remember(VERDICT_GIVEN);
      }
      if (cohostSaid.trim()) cohostLines.push(cohostSaid.trim());
      // A line with no move in it that plainly was one (see Game.onCohostSaid).
      if (cohostSaid.trim() && !movedInReply) {
        if (currentReply !== cutReply) game?.onSpokenTurn?.('cohost', cohostSaid.trim(), replyStartedAt);
        game?.onCohostSaid?.(cohostSaid.trim());
      }
      movedInReply = false;
      if (cohostLines.length > 12) cohostLines.shift();
      // The creator said a whole sentence and the answer was nothing at all: a breath, a placeholder.
      // To them that is being ignored, so the cohost is put back on it, once for that sentence.
      const unanswered = lastSaid;
      // (Not when they were asking the producer for the next item: saying nothing to that is right.)
      const answerOwed = !!unanswered && (expectsSpokenAnswer(unanswered.text) || game?.expectsCohostMove?.() === true);
      if (!cohostSaid.trim() && !laughedInReply && answerOwed && unanswered && !unanswered.nudged && Date.now() - unanswered.at < 8000 && cueAskedAt < unanswered.at && !(game && asksForNext(unanswered.text))) {
        unanswered.nudged = true;
        log({ type: 'trace', what: `said nothing in answer to "${unanswered.text.slice(0, 80)}"; asking again` });
        cohost?.note(`They just said to you: "${unanswered.text.slice(0, 200)}". You gave them nothing back, and they are waiting. Answer it now, to their face, in one short sentence.`, true);
      }
      // "Nine." was heard as "Nein.", and the answer came in German. Whatever was said is said; it is
      // asked for again in English, so the creator is not left with a line they cannot read.
      if (looksForeign(cohostSaid) && !foreignAsked) {
        foreignAsked = true;
        log({ type: 'trace', what: `that line was not in English ("${cohostSaid.trim().slice(0, 60)}"); asking for it again` });
        cohost?.note('You said that in another language. They only speak English, and so do you. Say it again in English, once, as if nothing happened.', true);
      } else if (cohostSaid.trim()) foreignAsked = false;
      // A friend says your name now and then. Every other line is a tic.
      if (creatorUsed && new RegExp(`\\b${creatorUsed}\\b`, 'i').test(cohostSaid) && (nameUses += 1) >= 2) {
        cohost?.note(`You have said ${creatorUsed}'s name ${nameUses} times already. That is enough for this game: do not say it again, just talk to them.`);
      }
      cohostSaid = '';
    } else if (event.type === 'cohost-start') {
      currentReply = event.reply;
      replyAudioMs = 0;
      replyStartedAt = Date.now();
      audibleFrom = audibleUntil = Date.now();
      replyLoudMs = 0;
      laughedInReply = false;
      // Its line has begun, so its last move was heard: it stands, whatever is cut off after this.
      lastOwnMove = null;
      game?.settle?.();
      // The line has begun. What its move did goes on the board when the line reaches its number (see
      // onLineCommits), or in two and a half seconds if it never says one.
      if (heldForLine.length) {
        clearTimeout(heldTimer);
        heldTimer = setTimeout(showHeld, 2500);
      }
      // How long the creator waited for this, by the microphone: from the last of their voice to the
      // first of the cohost's. (The voice service's own figure is 0 by construction.)
      if (micLoudAt > doneAt && Date.now() - micLoudAt < 15_000) event = { ...event, latencyMs: Date.now() - micLoudAt };
      if (earlyEndAt && Date.now() - earlyEndAt < 4000) log({ type: 'trace', what: `early end: its voice came ${Date.now() - earlyEndAt} ms after it, ${Date.now() - micLoudAt} ms after theirs` });
      earlyEndAt = 0;
      log(event);
    } else if (event.type === 'game') {
      // The log and the recording get the game's own account of the board, which may hold more than the studio is shown.
      // (A board held back for the cohost's line is written down as it stood when the move was made,
      // not as it stands when it is let out: the log and the recording used to get the newer board twice.)
      const entry = heldEntry.get(event) ?? game?.logEntry() ?? { phase: event.state.phase };
      heldEntry.delete(event);
      keep({ type: 'game', ...entry });
      // Something new on the table: if the cohost remembers it, the producer says so before anyone speaks.
      const shown = entry as { item?: string; cards?: Record<string, string | null> | null; secrets?: Record<string, string> | null };
      desk?.onTable([shown.item ?? '', ...Object.values(shown.cards ?? {}).map((v) => v ?? ''), ...Object.values(shown.secrets ?? {})]);
    } else if (event.type === 'reader') keep({ type: 'reader', text: event.text, ms: Math.round(event.audio.length * 0.75 / (LIVE_SAMPLE_RATE * 2) * 1000) });
    else if (event.type === 'sound') keep(event);
    // (Its small sounds are logged where they are made, by name: the sound itself is not written down again each time.)
    else if (event.type === 'murmur') void 0;
    else if (event.type === 'producer' || event.type === 'you-start' || event.type === 'you-stop' || event.type === 'you-text') {
      keep(event);
      // The producer's memory desk hears the creator, and may whisper something the cohost remembers.
      // (With ears of the producer's own, the desk goes by those: see heardLocally.)
      if (event.type === 'you-text' && !ears) desk?.creatorSaid(event.text);
    }
    else log(event);
    // What the creator sees as their own subtitle. The voice service's account of them is sometimes in
    // the wrong language altogether ("谢谢。" for a mutter), so with ears of the producer's own that
    // account is not shown once the ears have the sentence, or when it is plainly not English.
    if (event.type === 'you-text' && ears && !fromEars && (Date.now() - lastEars.at < 3000 || /[^\x00-\x7F]/.test(event.text))) return;
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(event));
  };
  let fromEars = false; // the sentence now being sent on is the producer's own ears' account

  /**
   * On Gemini the cohost makes its move first and says its line after. What the move does to the board,
   * and the sound that goes with it, wait for the line: a bid is made when it is said, and the creator
   * must not be able to read the cohost's rank off the screen before it has committed to it out loud.
   * (In one game the board showed its rank eight seconds before it said it.)
   */
  const HOLD_FOR_LINE_MS = 6000;
  let movesFirst = false;
  let inOwnMove = false; // the game is handling a move of the cohost's own
  let heldForLine: LiveEvent[] = [];
  const heldEntry = new Map<LiveEvent, ReturnType<Game['logEntry']>>();
  let heldTimer: NodeJS.Timeout | undefined;
  /** The cohost's last move of its own, and the one that was taken back and is made again if it is said. */
  let lastOwnMove: { name: string; args: Record<string, unknown>; item: number } | null = null;
  let owedMove: { name: string; args: Record<string, unknown>; item: number } | null = null;
  /** Which item the game is on, so a move taken back on one item is never made again on the next. */
  const itemNow = () => (game?.state() as { itemNumber?: number } | undefined)?.itemNumber ?? -1;
  let replyLoudMs = 0; // how much of the reply now arriving is actual sound
  let laughedInReply = false; // a delivered laugh is a natural answer even when no words follow it
  let movedInReply = false; // the cohost made a move of its own since its last line ended
  let doneAt = 0; // when the cohost last finished a line
  let cueAskedAt = 0; // when the game last asked the cohost for a reply
  /**
   * The reader and the cohost never sound together. What the cohost says while the reader is reading
   * (its voice, its words, the start and end of its reply) waits for the reader to finish, and then
   * follows on its heels. So a cue can go to the cohost the moment the reader starts, and its line
   * lands before the creator has had time to speak, instead of a second and a half after.
   */
  const READER_TAIL_MS = 120;
  /**
   * The creator often says something the instant the reader stops ("Ooh, a doctor"). The cohost's line
   * does not start on top of that: it waits for them to breathe, this long at the most.
   */
  const HOLD_FOR_BREATH_MS = 1500;
  let heldOutput: (() => void)[] = [];
  let outputTimer: NodeJS.Timeout | undefined;
  /**
   * The creator has just taken a shot at the cohost: its answer is held back until then (see cohost/dig.ts).
   * Only an answer that has not begun to sound is held: a gap in the middle of a line is a fault, not a pause.
   */
  let beatUntil = 0;
  let deliveredAt = 0; // when the cohost's voice last went out to the studio
  const shoulder = createColdShoulder();
  const boasts = createBoasts();
  let newsLooked = 0; // how many things they have told it that were looked up
  let newsAt = 0;
  let verdictGiven = false; // it has said its piece on the finished game, and been told that it has
  let laughs = createLaughs([]);
  let laughDue: { pcm: Buffer; until: number; punchline?: { key: string; at: number; window: string } } | null = null;
  let latestHumanWords = '';
  // Gemini can send the same transcript one fragment at a time. Check at delivery so
  // its opening words don't discard a joke the local ears already heard in full.
  const jokeWindow = () => settledJokeWindow(game?.state(), verdictGiven);
  const currentLaugh = () => {
    const punchline = laughDue?.punchline;
    if (punchline && (Math.max(cueAskedAt, talkedOverAt, speechStartedAt) >= punchline.at ||
      punchline.window !== jokeWindow() || !samePunchline(punchline.key, latestHumanWords))) return null;
    return laughDue;
  };
  let judged = { key: '', at: 0 };
  let verdictBy = 0; // until when its answer is held for the verdict on what they just said
  let jokeDecision: Promise<void> | null = null;
  const tookAShot = (said: string, whole = false) => {
    if (whole) latestHumanWords = said;
    // A whole sentence the patterns pass is put to the quick model: most shots use none of their words.
    // (And the same call says whether they were being funny, which is when it laughs: see cohost/laughs.ts.)
    if (whole && !isDig(said) && said.trim().split(/\s+/).length >= 4 && !ended) {
      const key = wordsKey(said);
      // (The same sentence comes twice, from the producer's ears and as the service wrote it down, and
      // not always in the same words: "Bet he's been" and "Betty's been".)
      // A local final can extend a joke during the normal duplicate-transcript window.
      // The second sentence needs a verdict on the whole thought before its first sound.
      const extendsJoke = laughDue?.punchline?.key === judged.key && key.startsWith(judged.key + ' ') &&
        /[.!?]["']?\s*$/.test(said);
      if ((!extendsJoke && Date.now() - judged.at < 2500) || (key === judged.key && Date.now() - judged.at < 5000)) return;
      const line = { key, at: Date.now() };
      judged = line;
      const window = jokeWindow();
      // Its answer is not let out until the verdict is in, or a laugh would land in the middle of it.
      const holdBy = Date.now() + 900;
      if (laughs.have && Date.now() - deliveredAt > 400 && Date.now() >= audibleUntil) beatUntil = Math.max(beatUntil, (verdictBy = holdBy));
      const decision = think(HEARD_JUDGE, said.slice(0, 300))
        .then((reply) => {
          const verdict = verdictOf(reply, said);
          // The verdict is in: its answer is let go at once, unless something else is holding it.
          if (beatUntil === holdBy && verdictBy === holdBy) beatUntil = 0;
          if (ended || judged !== line) return;
          // (A boast is not a shot: "I guarantee I win the next one" was judged one, and got hurt feelings back.)
          if (verdict === 'shot') return isBoast(said) ? undefined : holdFor(shoulder.shot(Date.now(), false), said);
          // News from the last year is newer than the cohost knows. It is looked up while they are still on
          // it (a few seconds), and the cohost is handed what is true: a few times a session at most.
          if (verdict === 'news') {
            if (newsLooked >= 5 || Date.now() - newsAt < 15_000) return;
            newsLooked += 1;
            newsAt = Date.now();
            log({ type: 'trace', what: `they told it some news ("${said.slice(0, 70)}"): looking it up` });
            return void checkClaim(said, deckUsed?.title ?? '').then((found) => {
              if (!found || ended) return;
              log({ type: 'news', said: said.slice(0, 200), ...found });
              cohost?.note(checkedNote(said, found), false, 0, 'news');
            });
          }
          if (verdict !== 'funny' && verdict !== 'punchline') return;
          const now = Date.now();
          if (now - line.at >= LAUGH_KEEPS_MS || doneAt >= line.at) return;
          const alone = window && verdict === 'punchline' && samePunchline(key, said);
          const sounding = now - deliveredAt < 400 || now < audibleUntil;
          const laugh = sounding || (!alone && Math.random() >= LAUGH_CHANCE) ? null : laughs.choose(now);
          log({ type: 'trace', verdict, what: `they were being funny ("${said.slice(0, 60)}"): ${laugh ? (alone ? 'the laugh can answer on its own' : 'a laugh goes in front of its answer') : sounding ? 'its answer has begun, so no laugh' : 'no laugh available or selected'}` });
          if (laugh) laughDue = {
            pcm: laugh, until: line.at + LAUGH_KEEPS_MS,
            ...(alone ? { punchline: { ...line, window } } : {}),
          };
        })
        .catch(() => undefined);
      if (window && laughs.have && !expectsSpokenAnswer(said)) {
        jokeDecision = decision;
        void decision.then(() => { if (jokeDecision === decision) jokeDecision = null; });
      }
      return;
    }
    holdFor(shoulder.heard(said, Date.now()), said);
  };
  const holdFor = (beat: number, said: string) => {
    const now = Date.now();
    if (!beat) return;
    const sounding = now - deliveredAt < 400 || now < audibleUntil;
    log({ type: 'trace', what: `a shot at the cohost ("${said.slice(0, 60)}"): ${sounding ? 'its answer has already begun, so no pause' : `its answer is held ${beat} ms`}` });
    if (!sounding) beatUntil = Math.max(micLoudAt, now - 600) + beat;
    // In the middle of a bid the game's own cue wins, and the shot went unanswered ("Six."). So the
    // cohost is told, with whatever it is asked next, that one is owed. Not for long: a roast that
    // arrives three items later is about nothing.
    const reversed = beat < LONG_SILENCE_MS && Math.random() < REVERSAL_CHANCE;
    if (reversed) log({ type: 'trace', what: 'this shot gets the reversal, not the roast' });
    cohost?.note(beat >= LONG_SILENCE_MS ? PILED_ON : reversed ? SHOT_REVERSED : SHOT_TAKEN, false, 0, 'shot');
    clearTimeout(shotTimer);
    shotTimer = setTimeout(() => cohost?.note('', false, 0, 'shot'), 12_000);
    shotTimer.unref();
  };
  let shotTimer: NodeJS.Timeout | undefined;
  const heldUntil = () => Math.max(readerUntil + READER_TAIL_MS, beatUntil);
  const direction = { depth: 0 };
  const spokenOnly = (delta: string) => withoutDirections(delta, direction);
  /** A suspiciously quick natural reply waits only before its first delivery, never between PCM chunks. */
  let naturalHoldLatency: number | null = null;
  let naturalHoldUntil = 0;
  const flushOutput = () => {
    outputTimer = undefined;
    const now = Date.now();
    const wait = heldUntil() - now;
    if (wait > 0) return void (outputTimer = setTimeout(flushOutput, wait));
    const naturalWait = now < naturalHoldUntil ? naturalReplyHoldMs(now, micLoudAt, naturalHoldLatency, false) : 0;
    if (naturalWait > 0) return void (outputTimer = setTimeout(flushOutput, Math.min(80, naturalWait, naturalHoldUntil - now)));
    if (now - micLoudAt < 250 && wait > -HOLD_FOR_BREATH_MS) return void (outputTimer = setTimeout(flushOutput, 80));
    const queue = heldOutput;
    heldOutput = [];
    naturalHoldLatency = null;
    naturalHoldUntil = 0;
    for (const deliver of queue) deliver();
  };
  const afterReader = (deliver: () => void, natural?: { latencyMs: number | null; gameMove: boolean }) => {
    const now = Date.now();
    const naturalWait = natural ? naturalReplyHoldMs(now, micLoudAt, natural.latencyMs, natural.gameMove) : 0;
    if (naturalWait > 0) {
      naturalHoldLatency = natural!.latencyMs;
      naturalHoldUntil = now + HOLD_FOR_BREATH_MS;
      log({ type: 'trace', what: `holding a quick natural reply for a full breath (${now - micLoudAt} ms quiet so far)` });
    }
    if (!heldOutput.length && now >= heldUntil() && naturalWait <= 0) return deliver();
    heldOutput.push(deliver);
    if (!outputTimer) outputTimer = setTimeout(flushOutput, Math.max(0, heldUntil() - now, naturalWait));
  };
  /** The span in which the cohost's current reply can be heard, and when the creator last talked over one. */
  let audibleFrom = 0;
  let audibleUntil = 0;
  let talkedOverAt = 0;
  let cutReply = -1; // the reply the studio stopped playing because the creator talked over it
  let cutHeardMs: number | null = null; // how much of that reply was played before it was stopped
  let replyAudioMs = 0; // how much sound the reply now arriving has had
  const showHeld = () => {
    clearTimeout(heldTimer);
    const events = heldForLine;
    heldForLine = [];
    for (const event of events) send(event);
  };
  /** Put a board or a sound in front of the creator: now, or when the cohost's line for it starts. */
  const present = (event: LiveEvent) => {
    if (inOwnMove && movesFirst) {
      if (event.type === 'game' && game) heldEntry.set(event, game.logEntry());
      heldForLine.push(event);
      return;
    }
    if (heldForLine.length) showHeld(); // something newer has happened: what was waiting goes first, in order
    send(event);
  };
  let cohost: LiveCohost | null = null;
  /** The cohost's long memory for this session. Off for automated tests, which must not teach it anything. */
  let desk: MemoryDesk | null = null;
  /** The producer's own ears on the creator's microphone, when this computer has a transcriber. */
  let ears: Ears | null = null;
  let game: Game | null = null;
  let ticker: NodeJS.Timeout | undefined;
  let creatorStartedAt = Date.now();
  let pace = 1;
  let readerUntil = 0; // the reader is speaking until then
  let micLoudAt = 0; // when the creator's mic last carried a voice
  let micFloor = 0.004; // the level of the room when nobody is talking
  let micLoudMs = 0;
  let speechStartedAt = 0; // when the stretch of speech now on the mic began
  let stretchPeak = 0; // the loudest that stretch has been
  let serviceHeardAt = 0; // when the voice service last wrote down something the creator said
  let serviceSaid = ''; // and what it wrote
  let replyStartedAt = 0; // when the cohost last began a reply
  /** Account for and emit one contiguous block of cohost audio, including a recorded laugh when present. */
  function deliverReplyAudio(pcm: Buffer, laughTake?: Buffer): void {
    if (currentReply !== cutReply) audibleUntil = Math.max(audibleUntil, Date.now()) + (pcm.length / (LIVE_SAMPLE_RATE * 2)) * 1000;
    for (let at = 0, size = Math.round(LIVE_SAMPLE_RATE / 50) * 2; at + size <= pcm.length; at += size) {
      let sum = 0;
      for (let i = at; i < at + size; i += 2) sum += (pcm.readInt16LE(i) / 32768) ** 2;
      if (Math.sqrt(sum / (size / 2)) > 0.01) replyLoudMs += 20;
    }
    recording.replyAudio(currentReply, pcm);
    deliveredAt = Date.now();
    if (ws.readyState === ws.OPEN) {
      ws.send(pcm);
      if (laughTake && currentReply !== cutReply) laughs.played(laughTake, deliveredAt);
    }
  }
  /** Sentences a transcriber makes up when nobody is talking. */
  const STOCK_PHRASE = /^(thank you( so much| very much)?( for watching)?|thanks( for watching)?|bye( bye)?|okay|you|so)[.!]*$/i;
  /** The last sentence the producer's own ears finished, and the start time it was filed under. */
  let lastEars = { at: 0, startedAt: 0 };
  /** How loud the creator's own voice runs: learnt as they talk, and slow to forget. */
  let voiceLevel = 0.05;
  /**
   * The quietest sound that counts as the creator's voice: a tenth of how loud they usually are, never
   * above 0.03 and never below 0.008. So a quiet microphone is not taken for silence, and a phone's
   * room noise (which reaches 0.013) is not taken for someone talking: on the phone the producer never
   * found three seconds of "silence" in which to read the next item, and waited out its longest clock.
   */
  const voiceAt = () => Math.min(0.03, Math.max(0.008, voiceLevel * 0.1));
  /** Note whether this stretch of mic audio has a voice in it: clearly above the room for a tenth of a second. */
  const hearMic = (pcm: Buffer): number => {
    const samples = pcm.length >> 1;
    if (!samples) return 0;
    let sum = 0;
    for (let i = 0; i < samples; i++) {
      const s = pcm.readInt16LE(i * 2) / 32768;
      sum += s * s;
    }
    const level = Math.sqrt(sum / samples);
    const ms = (samples / LIVE_SAMPLE_RATE) * 1000;
    // The room level follows the quietest the mic gets: down at once, up only very slowly, and never
    // past what a room can be. It used to creep up under a long sentence until the sentence itself read
    // as silence, and the game dealt the next round over someone in full flow.
    if (level < micFloor) micFloor = micFloor * 0.8 + level * 0.2;
    else micFloor = Math.min(0.012, micFloor + (level - micFloor) * Math.min(1, ms / 60_000));
    voiceLevel = Math.max(level, voiceLevel * 0.9995);
    if (level < Math.max(0.012, micFloor * 4, voiceAt())) {
      micLoudMs = 0;
      return level;
    }
    micLoudMs += ms;
    if (micLoudMs >= 100) {
      // A new stretch of speech starts after a real pause, not after a breath.
      if (Date.now() - micLoudAt > 700) {
        speechStartedAt = Date.now() - micLoudMs;
        stretchPeak = 0;
      }
      micLoudAt = Date.now();
    }
    stretchPeak = Math.max(stretchPeak, level);
    return level;
  };

  /**
   * What the voice service is given to hear. It takes a breath, a chair or the room for the start of
   * a sentence and answers it, so anything well under the level of the creator's own voice is turned
   * right down before it goes up. It is turned down, not cut out, and the gate stays open for half a
   * second after the last real sound, so the soft ends of words survive.
   *
   * The gate opens at the level that counts as the creator's voice (see voiceAt), which is learnt from
   * them as they talk.
   */
  let gateOpenUntil = 0;
  const forService = (pcm: Buffer, level: number): Buffer => {
    if (level >= voiceAt()) gateOpenUntil = Date.now() + 500;
    if (Date.now() < gateOpenUntil || env('YAPPED_NOISE_GATE') === 'off') return pcm;
    const quiet = Buffer.allocUnsafe(pcm.length);
    for (let i = 0; i + 1 < pcm.length; i += 2) quiet.writeInt16LE(Math.round(pcm.readInt16LE(i) * 0.06), i);
    return quiet;
  };

  /**
   * The creator is still talking. A move inside what they have said so far does not wait for the rest:
   * "All right, you can have it, I pass. I'm just trying to make sure you overpay..." gave the item up
   * seven seconds after "I pass", when the whole speech was over. A sentence of theirs goes to the game
   * once it is finished and has read the same through two reports running. (The game takes the whole
   * speech again when it ends; a move already made is not made twice.)
   */
  let hearing = { text: '', done: 0 };
  let foreignAsked = false; // the last line was asked for again in English: once is enough
  const wordsOf = (line: string) => (line.toLowerCase().match(/[a-z0-9']+/g) ?? []).map((word) => (/^\d+$/.test(word) ? numberInWords(Number(word)) : word));
  /** Whether a scrap heard on the microphone is the cohost's own voice coming back in (see heardLocally). */
  const isEcho = (said: string, began: number) => {
    const itsWords = new Set(wordsOf(cohostSaid.trim() || (cohostLines.at(-1) ?? '')));
    const inReply = began >= audibleFrom - 300 && began <= audibleUntil + 400 && talkedOverAt < audibleFrom;
    if (!inReply || said.trim().split(/\s+/).length > 3) return false;
    if (!(STOCK_PHRASE.test(said) || /^(sure|yeah|yep|right|what|oh|mm+|hm+)[.!?]*$/i.test(said) || wordsOf(said).every((word) => itsWords.has(word)))) return false;
    // A number is a bid or a rank, and they do say the number the cohost has just said (two items in
    // five, in one game). So a number is only taken for an echo when it is also far quieter than they are.
    const move = /\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|pass)\b/i.test(said);
    return !move || stretchPeak < voiceLevel * 0.35;
  };
  const sentencesOf = (text: string) => text.trim().split(/(?<=[.!?])\s+/).filter(Boolean);
  const hearingMoves = (soFar: string) => {
    if (!game) return;
    const now = sentencesOf(soFar);
    const before = sentencesOf(hearing.text);
    let settled = 0;
    // (The same words, however they were written: "three." "3." "Three." "3." "Three," came in turn for
    // one spoken rank, never the same string twice, and the rank waited seven seconds for the final.)
    const alike = (a: string, b: string) => a === b || wordsOf(a).join(' ') === wordsOf(b).join(' ');
    while (settled < now.length - 1 && settled < before.length && alike(now[settled]!, before[settled]!)) settled += 1;
    // (Not the cohost's own "Four." coming back through a phone's microphone: a move taken from that is its bid made twice.)
    for (let i = hearing.done; i < settled; i++) if (!isEcho(now[i]!, speechStartedAt)) game.onCreatorSaid(now[i]!, Math.max(speechStartedAt, Date.now() - 2500));
    hearing = { text: soFar, done: Math.max(hearing.done, settled) };
    // The sentence they are on now: if it is a move the game is waiting for, and reads as finished,
    // their turn can be ended the moment the microphone goes quiet (see endEarly).
    const closing = now.at(-1) ?? '';
    moveHeard = !/(?:-|\.\.\.|\u2026|,|\?)$/.test(closing.trim()) && isMove(closing) ? { text: closing, at: Date.now() } : null;
  };

  /**
   * The voice service waits a good second of silence before it lets the cohost answer, to be sure the
   * creator has finished. For talk that is right: they pause in the middle of sentences. For "five" or
   * "I pass" it is a second of nothing, and the producer's own ears already have the move. So when what
   * they have said so far ends in a complete move and their microphone has just gone quiet, the service
   * is told their turn is over. Only then: not under the reader or the cohost's own line, not for the
   * cohost's own voice coming back through a phone, and not once they have been quiet long enough that
   * the service is about to move anyway.
   */
  let moveHeard: { text: string; at: number } | null = null;
  let earlyEndAt = 0;
  const isMove = (sentence: string) => {
    const state = game?.state() as { format?: string; phase?: string; placed?: { creator: number | null }; boards?: { creator: unknown[] } } | undefined;
    if (state?.format === 'blind-auction' && state.phase === 'bidding') {
      const move = readSpokenMove(sentence);
      return !!move && (move.kind === 'bid' ? move.sure : !move.opening);
    }
    if (state?.format === 'blind-ranking' && state.phase === 'placing' && state.placed?.creator === null) return spokenRank(sentence, state.boards?.creator.length ?? 0) !== null;
    return false;
  };
  /**
   * Their voice has just stopped, and all they have said is one plain move: "Seven." "Number two."
   * "Pass." It used to wait for the final reading, half a second of quiet and then the reading itself,
   * so their bid reached the board one to two seconds after they said it, sometimes as the cohost was
   * already answering it. The reading made at their first pause is the same words a third of a second
   * sooner, and it goes to the game now. Only a line that is nothing but the move and reads as
   * finished, only when nobody else is sounding (so it cannot be the cohost's own "Four." in a phone's
   * microphone), and the game takes no notice when the final says it again.
   */
  /**
   * A bid that is a number and nothing else, answered with a number and nothing else, at once: the game
   * says what the cohost would raise to, and its voice is handed the words with no writer in between.
   * In the Shorts this is measured against a contested item goes "$6." "$7." "$8." "Take it." in three
   * seconds; with a writer in the loop each of those took the cohost two. Only for a cohost whose voice
   * can be handed words (see chain-voice.ts), and only while the item is worth the next number to it:
   * giving up, and anything said with more than a number in it, is still written.
   */
  let quickAnswered: { text: string; at: number } | null = null;
  const BARE_BID = /^(?:(?:i'?ll (?:go|say|do)|make it|okay|ok|yeah|uh|um|fine|and)[,\s]+)*\$?\s*(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)(?:\s+(?:dollars?|bucks?))?[.!]*$/i;
  const quickRaise = (said: string): boolean => {
    if (ended || !cohost?.sayNow || !game?.quickRaise || !BARE_BID.test(said.trim())) return false;
    const quick = game.quickRaise();
    if (!quick) return false;
    const word = (n: number) => numberInWords(n).replace(/^./, (first) => first.toUpperCase());
    const roll = Math.random();
    const line = roll < 0.55 ? `${word(quick.to)}.` : roll < 0.75 ? `${word(quick.to)} dollars.` : `${word(quick.over)}? ${word(quick.to)}.`;
    // The standing order to answer their bid is answered by this.
    cohost.note('', false, 0, 'bid');
    if (!cohost.sayNow(line, said)) return false;
    cueAskedAt = Date.now();
    quickAnswered = { text: said, at: Date.now() };
    log({ type: 'trace', what: `answered "${said.slice(0, 30)}" at once with "${line}" (no writer)` });
    return true;
  };
  const moveAtPause = (text: string) => {
    if (!game) return;
    const all = sentencesOf(text);
    const only = all.length === 1 ? all[0]!.trim() : '';
    if (!only || only.split(/\s+/).length > 4 || /(?:-|\.\.\.|…|,|\?)$/.test(only) || !isMove(only)) return;
    const now = Date.now();
    if (now < audibleUntil || now < readerUntil || isEcho(only, speechStartedAt)) return;
    log({ type: 'trace', what: `took "${only.slice(0, 40)}" at their first pause, ahead of the final reading` });
    game.onCreatorSaid(only, Math.max(speechStartedAt, now - 2500));
    quickRaise(only);
  };
  /**
   * They have been talking for a while and have just taken a breath: now and then the cohost makes a
   * small sound under them, the way a listener does (see cohost/murmurs.ts). Not while anything else
   * is sounding, not when what they said is a move, and not when the game is waiting on them for one.
   */
  let murmurs = new Map<string, Buffer>();
  let murmuredAt = 0;
  let lastMurmur = '';
  const murmurAtBreath = (soFar: string) => {
    const now = Date.now();
    if (!murmurs.size || ended || now < audibleUntil + 500 || now < readerUntil || isMove(sentencesOf(soFar).at(-1) ?? '')) return;
    if (!murmurDue({ talkingMs: now - speechStartedAt, sinceLastMs: now - murmuredAt, soFar, dice: Math.random() })) return;
    const name = murmurFor(soFar, [...murmurs.keys()], lastMurmur, Math.random());
    if (!name) return;
    murmuredAt = now;
    lastMurmur = name;
    send({ type: 'murmur', name, audio: murmurs.get(name)!.toString('base64') });
    log({ type: 'murmur', name, under: soFar.slice(-80) });
  };
  const endEarly = () => {
    if (!moveHeard || !cohost?.endOfTurn) return;
    const now = Date.now();
    const quiet = now - micLoudAt;
    if (micLoudAt > moveHeard.at + 400) return void (moveHeard = null); // they went on talking
    if (quiet < 180) return; // still talking, or the soft end of the word
    const { text, at } = moveHeard;
    moveHeard = null;
    const skipped =
      quiet > 550
        ? 'late'
        : now < readerUntil || now < audibleUntil + 200
          ? 'the floor is taken'
          : speechStartedAt < audibleUntil
            ? 'said under its line'
            : isEcho(text, speechStartedAt) || stretchPeak < voiceLevel * 0.35
              ? 'may be its own voice'
              : cohost.endOfTurn()
                ? ''
                : 'the cohost is busy';
    if (!skipped) earlyEndAt = now;
    log({ type: 'trace', what: `early end ${skipped ? `skipped (${skipped})` : 'sent'} for "${text.slice(0, 40)}": quiet ${quiet} ms, heard ${now - at} ms ago` });
  };

  /**
   * The producer's own ears finished a sentence. They hear the creator better than the voice service's
   * written account does (which once wrote down a whole challenge as "two", and a mutter as Chinese),
   * and they go on hearing when the service has gone deaf. So the game takes its moves from here too,
   * and the memory desk takes its account of the talk from here.
   */
  const heardLocally = (text: string) => {
    const said = text.trim();
    if (!said) return;
    const now = Date.now();
    const words = said.split(/\s+/).length;
    // Roughly when this sentence began: not before the mic's stretch of speech did.
    const began = Math.max(speechStartedAt, now - (words * 400 + 600));
    // The same sentence, as the voice service wrote it down a moment ago, is filed under one start time,
    // so the game does not take one line for two.
    const startedAt = now - serviceHeardAt < 4000 && creatorStartedAt >= began - 1500 ? creatorStartedAt : began;
    // Whisper writes sentences of its own into a quiet room ("Thank you.", "Thank you so much for
    // watching."). Nobody said them: the microphone carried no voice while they were being "said".
    // (The test is a wide one on purpose. A first version asked for a voice inside the sentence's own
    // estimated span, and threw away real one-word bids: "7", "One.", "three".)
    if (micLoudAt < now - 6000 || (STOCK_PHRASE.test(said) && words <= 6 && micLoudAt < now - 1500)) {
      log({ type: 'trace', what: `ears: took "${said.slice(0, 60)}" for the room, not the creator` });
      return;
    }
    // On a phone's speaker the cohost's own voice leaks into the microphone in short bursts, and the
    // ears write them down as the creator's: its "Four." under the creator's name, or a "Thank you."
    // made of nothing. A scrap that falls inside a reply, that the studio did not report as talking over
    // it, and that is the reply's own words or a filler word, is the cohost.
    // (Its words in the line being said now, as whole words, a number the same whether it is written
    // "7" or "seven". Matched loosely against its last two lines, a creator's real "One." was thrown
    // away as an echo of "money" and of "day one" from the line before.)
    if (isEcho(said, began)) {
      log({ type: 'trace', what: `ears: took "${said.slice(0, 60)}" for the cohost's own voice in the microphone` });
      return;
    }
    const setup = laughDue?.punchline;
    let wholeJoke = said;
    if (setup && laughDue && laughDue.until >= now && setup.window === jokeWindow() && lastSaid) {
      const before = lastSaid.wholeJoke ?? lastSaid.text;
      if (samePunchline(setup.key, before) && !samePunchline(setup.key, said)) {
        lastSaid.continued = true;
        wholeJoke = `${before.replace(/[.!?]?$/, '.')} ${said}`;
      }
    }
    tookAShot(wholeJoke, true);
    lastEars = { at: now, startedAt };
    const local = { text: said, at: now, nudged: false, continued: false, wholeJoke };
    lastSaid = local;
    earsSaid.push({ text: said, at: now });
    if (earsSaid.length > 6) earsSaid.shift();
    earsSaying = null;
    // The creator's subtitle shows what they actually said.
    fromEars = true;
    send({ type: 'you-text', text: said });
    fromEars = false;
    desk?.creatorSaid(said);
    // A boast or a guarantee of theirs is held, to be given back when it goes wrong (see cohost/chemistry.ts).
    const boast = game ? boasts.heard(said, now) : '';
    if (boast) {
      log({ type: 'trace', what: `they staked themselves on something ("${said.slice(0, 60)}"): the cohost is told to hold on to it` });
      cohost?.note(boast, false, 0, 'boast');
    }
    const board = game ? JSON.stringify(game.logEntry()) : '';
    game?.onSpokenTurn?.('creator', said, startedAt);
    game?.onCreatorSaid(said, startedAt);
    // A move the game took from these words (a bid, a rank, a pass) is real speech by definition.
    const moved = !!game && JSON.stringify(game.logEntry()) !== board;
    // A cohost that does not hear for itself (see chain-voice.ts) is told every sentence, the moment it
    // is written down. A call for the next item was said to the producer: it is shown that and does
    // not answer it.
    if (cohost?.heard) {
      if (ended) return;
      // It reads their words with nothing else in front of it but the conversation, and a few lines
      // on it has lost who holds the bid: holding a generator at $6 it told the creator "Take it. It's
      // yours." and then that they had paid six for it. Where the item stands goes with every sentence.
      const board = game?.state();
      const onBlock = board?.format === 'blind-auction' ? (board.current?.name ?? board.lastResult?.item.name) : undefined;
      if (board?.format === 'blind-auction' && onBlock && (board.phase === 'bidding' || board.phase === 'sold')) {
        const name = onBlock;
        const where =
          board.phase === 'sold'
            ? board.lastResult
              ? `${name} has gone to ${board.lastResult.winner === 'cohost' ? 'YOU' : 'THEM'} for $${board.lastResult.price}. That is settled.`
              : `Nobody took ${name}.`
            : !board.highBid
              ? `${name} is on the block and nobody has bid.`
              : board.highBid.by === 'cohost'
                ? `${name} is on the block and YOU hold the high bid, $${board.highBid.amount}. It is theirs to beat or let go. If they let it go it is YOURS: never tell them to take it.`
                : `${name} is on the block and THEY hold the high bid, $${board.highBid.amount}. It is yours to beat or give up.`;
        cohost.note(`Where it stands, for your eyes only: ${where}`, false, 0, true);
      }
      // Answered already, the moment they paused (see quickRaise): the same words are not answered twice.
      if (quickAnswered && now - quickAnswered.at < 5000 && sameWords(said, quickAnswered.text)) return;
      if (moved && quickRaise(said)) return;
      cohost.heard(said, moved || !(game && words <= 8 && asksForNext(said)));
      return;
    }
    // Did the voice service hear it at all? If it has written nothing down and has not answered, pass
    // the words on as text, so the cohost answers them. (Whisper invents "Thank you." out of a quiet
    // room, so a short scrap that moved nothing does not count.)
    // Nor does a call for the next item: that was said to the producer, and the producer heard it.
    // ("Oh my god." and "Oh, I don't know." are not waiting for an answer either: talk has to be five
    // words, or a question.)
    if (!moved && ((words < 5 && !/\?\s*$/.test(said)) || STOCK_PHRASE.test(said) || (game && words <= 8 && asksForNext(said)))) return;
    // Said under the cohost's own line and finished before the line was: the service was not listening,
    // for certain (seven of seven such lines in one session were lost). It goes the moment the line is
    // over; the adapter holds it until then.
    const spokeUntil = Math.min(micLoudAt, now);
    // (Unless the service has the same words down already: it heard them, and the reply now sounding is
    // its answer. Passed on again, the answer was started a second time over the creator.)
    const alreadyHeard = serviceHeardAt >= began - 500 && sameWords(said, serviceSaid);
    if (!alreadyHeard && spokeUntil > audibleFrom + 150 && spokeUntil < audibleUntil - 150 && cueAskedAt < now - 300) {
      if (!ended) cohost?.unheard?.(said);
      return;
    }
    const passOn = (tries: number) => {
      // Answered, or the game has already asked the cohost to speak about it. (A long sentence reaches
      // the ears a second or more after it ends, by when the answer has often begun; passed on then, it
      // was answered a second time. An answer is a reply that began 0.7 s or more after their last word.)
      if (ended || replyStartedAt >= Math.min(now - 300, spokeUntil + 700) || cueAskedAt >= now - 300) return;
      // The creator has added another sentence in the same social turn. Replaying the stale
      // setup alone as a new request would interrupt the live answer to the completed joke.
      if (!moved && local.continued) return;
      // Heard after all? For a move, anything written down since will do: the cohost hears a short word
      // better than the written account of it shows. For talk it has to be the sentence. One that began
      // under its line reached it as a tail ("central", for "Yeah, kind of overpaid, but water is so
      // essential"), which it did not answer, and that counted as heard.
      if (serviceHeardAt >= began - 500 && (moved || sameWords(said, serviceSaid))) {
        if (!moved) leftHanging(said, spokeUntil + 700);
        return;
      }
      // Still talking: the service writes a sentence down when it ends, so wait for the end of it, and
      // then for as long as its account takes to come (up to 1.4 s after their last word). Passed on at
      // 0.9 s, a speech went to the cohost a tenth of a second before the service wrote it down, and was
      // answered twice. A move is passed on sooner: a bid cannot wait.
      // (For as long as they go on, up to 18 s: at 5 s a long speech was passed on while it was being said.)
      if (Date.now() - micLoudAt < (moved ? 900 : 1600) && tries < 30) return void setTimeout(() => passOn(tries + 1), 600).unref();
      cohost?.unheard?.(said);
    };
    // (A move waits 1.2 s: across a day's sessions the service's own account of a short bid came up to
    // 1.8 s after the ears', and at 0.7 s the words went in as text on top of the turn that had them.)
    setTimeout(() => passOn(0), moved ? 1200 : 2500).unref();
  };
  /**
   * The creator said a whole sentence to the cohost, the voice service heard it, and nothing came back:
   * "Oh my god, what did we create?" and "A hot tub and a doctor." each hung for nine or ten seconds.
   * Once they have been quiet for three and a half, the cohost is put back on it, one time.
   */
  const leftHanging = (said: string, since: number) => {
    const check = (tries: number) => {
      // Answered, asked about by the game, or they have said something else since (which has its own turn).
      if (ended || replyStartedAt >= since || cueAskedAt >= since || lastSaid?.text !== said || lastSaid.nudged) return;
      if (Date.now() - micLoudAt < 3500 && tries < 20) return void setTimeout(() => check(tries + 1), 500).unref();
      lastSaid.nudged = true;
      log({ type: 'trace', what: `nothing came back for "${said.slice(0, 80)}"; asking for an answer` });
      cueAskedAt = Date.now();
      cohost?.note(`They said to you: "${said.slice(0, 200)}". You have not answered, and they are waiting. Answer it now, to their face, in one short sentence.`, true);
    };
    setTimeout(() => check(0), 1500).unref();
  };
  /**
   * Someone in the stream's chat said something, or sent money with a message. All of it is kept (what
   * a person says about themselves is remembered, and someone the cohost knows is greeted when they
   * turn up: see MemoryDesk.personSpoke). Only some of it is put in front of the cohost: money always,
   * a line with its name in it, and otherwise one line every so often. In a game only money is, where
   * a line said to the chat is a line cut out of a Short.
   */
  let passesGate: ((message: { text: string; gift?: string }) => boolean) | null = null;
  let chatReader: { stop(): void } | null = null;
  const chatSaid = (from: string, said: string, sent = '', place = '') => {
    const who = from.trim().replace(/\s+/g, ' ').slice(0, 40);
    const text = said.trim().replace(/\s+/g, ' ').slice(0, 300);
    const gift = sent.trim().slice(0, 40);
    if (ended || !who || !text) return;
    const on = place ? ` on ${place}` : '';
    log({ type: 'chat', who, text, ...(gift ? { gift } : {}), ...(place ? { platform: place } : {}) });
    recording.note({ from: 'chat', who, text, ...(gift ? { gift } : {}), ...(place ? { platform: place } : {}) });
    passesGate ??= chatGate(personaUsed?.name ?? '');
    if (passesGate({ text, gift })) {
      if (gift) cohost?.note(`${who} in the chat${on} has just sent ${gift} with this message: "${text}". Thank them by name and answer the message, in one line of your own.`, !game);
      else if (!game) (cohost?.remember ?? cohost?.note)?.call(cohost, `In the chat${on}, ${who} says: "${text}". Answer it if it is to you or worth a line; otherwise carry on.`);
    }
    desk?.personSpoke(who, text, Date.now(), gift);
  };
  let readerLines = 0;
  let memoryFile: string | null = null;
  // How much live voice this session used: the largest cost of a session, and until now a guess.
  const used = new LiveUsage();
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    clearTimeout(heldTimer);
    clearTimeout(outputTimer);
    chatReader?.stop();
    ears?.close();
    const usage = used.total(Date.now() - startedAt);
    log({ type: 'usage', ...usage });
    void saveUsage(usage, recording.attached ? recording.dir : null).catch(() => undefined);
    sessionsOpen -= 1;
    liveSessions.open = sessionsOpen;
    liveSessions.closedAt = Date.now();
    clearInterval(ticker);
    clearTimeout(timeLimit);
    cohost?.close();
    // What the cohost takes away from this game, for the next one. Kept on this machine only.
    const fresh = game?.memories() ?? [];
    if (memoryFile && fresh.length) {
      const file = memoryFile;
      void (async () => {
        const past = await fs.promises.readFile(file, 'utf8').then((raw) => JSON.parse(raw) as CohostMemory, () => ({ games: 0, memories: [] }) as CohostMemory);
        const at = new Date().toISOString().slice(0, 10);
        const next: CohostMemory = { games: past.games + 1, memories: [...past.memories, ...fresh.map((text) => ({ at, text }))].slice(-24) };
        await fs.promises.mkdir(path.dirname(file), { recursive: true });
        await fs.promises.writeFile(file, JSON.stringify(next, null, 2));
      })().catch(() => undefined);
    }
    // What it wanted and how it feels now go with it into its next game. (Not from a test: a scripted
    // game is not something that happened to it.)
    if (game?.character && personaUsed && standing && !isTest) {
      const left = game.character();
      const at = new Date().toISOString();
      const mood = Math.max(left.mood.anger, left.mood.glee) >= 0.2 ? { ...left.mood, at } : moodNow(standing.mood);
      void saveStanding(personaUsed.id, { wants: { ...standing.wants, ...left.wants }, mood }).catch(() => undefined);
      log({ type: 'trace', what: `character kept: ${Object.keys(left.wants).length} wants, mood anger ${left.mood.anger.toFixed(2)} glee ${left.mood.glee.toFixed(2)}${left.mood.about ? ` (${left.mood.about})` : ''}` });
    }
    // What is worth knowing weeks from now goes into the cohost's memory table.
    if (desk && personaUsed) {
      const sessionId = recording.dir ? path.basename(recording.dir) : undefined;
      // Whose memories these are goes with the recording, so they can be written again from its own
      // transcript once that exists (see rememberRecording).
      if (recording.dir && sessionId) {
        const note = { persona: personaUsed.id, names: { creator: creatorUsed || 'Creator', cohost: personaUsed.name }, sessionId, ...(deckUsed ? { game: deckUsed.format, deck: deckUsed.title } : {}), done: false };
        void fs.promises
          .mkdir(path.join(recording.dir, 'events'), { recursive: true })
          .then(() => fs.promises.writeFile(path.join(recording.dir!, 'events', 'memory.json'), JSON.stringify(note, null, 2)))
          .catch(() => undefined);
      }
      void rememberSession(personaUsed.id, desk.transcript, sessionId, new Date().toISOString(), deckUsed ? { game: deckUsed.format, deck: deckUsed.title } : {})
        .then((added) => added.length && console.log(`[memory] ${personaUsed!.name} will remember ${added.length} thing${added.length === 1 ? '' : 's'} from this session`))
        .catch(() => undefined);
    }
    // If the studio vanished without asking, still write what was recorded.
    if (recording.attached)
      void recording
        .save()
        .then((saved) => saved?.onTimeline && cutsItself() && produceLater(path.basename(saved.projectDir)))
        .catch(() => undefined);
    logStream.end();
  };
  sessionsOpen += 1;
  liveSessions.open = sessionsOpen;
  const timeLimit = setTimeout(() => {
    send({ type: 'error', message: `This session reached the ${MAX_SESSION_MINUTES} minute limit and was ended, so it cannot keep billing. Start a new one to carry on.` });
    ws.close();
  }, MAX_SESSION_MINUTES * 60_000);
  let audioWindow = 0;
  let audioBytes = 0;

  /** End the session cleanly: hang up on the voice service at once, then write the recording and say where it went. */
  const finalize = async () => {
    clearInterval(ticker);
    cohost?.close();
    try {
      const saved = await recording.save();
      if (saved) send({ type: 'saved', ...saved });
      // The session is on disk: start cutting its Shorts without being asked.
      if (saved?.onTimeline && cutsItself()) produceLater(path.basename(saved.projectDir));
    } catch (err) {
      send({ type: 'error', message: `The recording could not be saved: ${err instanceof Error ? err.message : err}` });
    }
    ws.close();
  };
  ws.on('close', end);
  ws.on('error', end);

  // The studio speaks as soon as the socket opens ("this session is being recorded"), but getting the
  // game ready below can take seconds: a new deck's reader lines have to be made first. What it says
  // in that time is kept and handled once the session is ready. Lost, the recording would never be
  // tied to this session, and the cohost's voice and the game's events would not be saved.
  const early: RawData[] = [];
  const hold = (data: RawData, isBinary: boolean) => {
    if (!isBinary && early.length < 50) early.push(data);
  };
  ws.on('message', hold);

  try {
    if (sessionsOpen > MAX_SESSIONS_AT_ONCE) throw new UserError('Too many live sessions are open at once. End one and try again.');
    const persona = await getPersona(url.searchParams.get('persona') ?? '');
    personaUsed = persona;
    const deckId = url.searchParams.get('deck');
    let setup = (url.searchParams.get('setup') ?? '').slice(0, 4000).trim() || DEFAULT_SETUP;
    const voice = /^[a-z]{2,12}$/.test(url.searchParams.get('voice') ?? '') ? url.searchParams.get('voice')! : undefined;
    pace = paceMultiplier(Number(url.searchParams.get('pace')) || 50);
    // (A phone that has never had a name typed into it sends none: the cohost then went a whole game
    // without knowing who it was playing.)
    const named = (url.searchParams.get('name') ?? '').trim() || (await getChannel(url.searchParams.get('channel') ?? undefined).then((channel) => channel.creator ?? '', () => ''));
    const creatorName = named
      .replace(/[^\p{L}\p{N} '-]/gu, '')
      .trim()
      .slice(0, 24)
      .replace(/^(?:me|creator|you)$/i, ''); // what a channel with no name set carries: not a name
    creatorUsed = creatorName;

    // The producer's hands on the set. The game only ever acts through these.
    const reader = createReader(persona);
    const set: Set = {
      announce: (text) => send({ type: 'producer', text }),
      read: (text) => {
        const pcm = reader.get(text);
        // With no recording of the line (no voice key, or it was not ready in time) it is shown instead.
        if (!pcm) {
          send({ type: 'producer', text });
          return 0;
        }
        const ms = (pcm.length / (LIVE_SAMPLE_RATE * 2)) * 1000;
        readerUntil = Date.now() + ms;
        send({ type: 'reader', text, audio: pcm.toString('base64') });
        // The reader goes into the recording the same way a cohost reply does, under a number of its own.
        const id = -(readerLines += 1);
        recording.replyAudio(id, pcm);
        recording.replyText(id, text);
        recording.played(id, Date.now() + 80);
        return ms;
      },
      sound: (name) => present({ type: 'sound', name }),
      cue: (text, respond, delayMs) => {
        if (!respond) return void cohost?.note(text, false);
        // A cue that asks the cohost to speak is not sent into the creator's own sentence: the voice
        // service only says they are talking once they have stopped, and a reply asked for while they
        // talk is dropped unsaid. The microphone knows sooner. The cue goes when they have been quiet
        // for half a second (or after six, whatever they are doing).
        const due = Date.now() + (delayMs ?? 0);
        const go = (tries: number) => {
          if (ended) return;
          if (Date.now() < due || (Date.now() - micLoudAt < 500 && tries < 50)) return void setTimeout(() => go(tries + 1), 120).unref();
          cueAskedAt = Date.now();
          cohost?.note(text, true);
        };
        go(0);
      },
      aside: (text, name) => cohost?.note(text, false, 0, name ?? true),
      inform: (text) => {
        if (cohost?.remember) cohost.remember(text);
        else cohost?.note(text, false);
      },
      interject: (text) => cohost?.interject(text),
      creatorTalkingFor: () => cohost?.creatorTalkingFor() ?? 0,
      publish: () => game && present({ type: 'game', state: game.state() }),
      recentLines: () => cohostLines,
      spokeAt: () => doneAt,
      // (Its line can still be sounding after its audio has all arrived: it waits behind the reader.)
      quietFor: () =>
        cohost && !cohost.floorBusy() && !heldOutput.length && Date.now() >= readerUntil && Date.now() >= audibleUntil && Date.now() - micLoudAt > 400
          ? Date.now() - Math.max(cohost.quietSince(), readerUntil, micLoudAt, audibleUntil)
          : 0,
      pace: () => pace,
      think: async (system, user) => {
        if (ended) return null; // the session is over: nothing more is asked on its behalf
        const began = Date.now();
        // What it wants of every thing in the game is decided once, before the first one comes up, and
        // everything it then says about them follows from it: that one is worth a better model.
        const reply = system === WANTS_WRITER ? await thinkWell(system, user) : await think(system, user);
        log({ type: 'thought', ms: Date.now() - began, asked: user.slice(-400), reply: reply?.slice(0, 1200) ?? null });
        return reply;
      },
      judgeBid: async (line, situation) => {
        const amount = await judgeBid(line, situation);
        keep({ type: 'referee', line, amount });
        log({ type: 'referee-situation', situation });
        return amount;
      },
    };
    const model = url.searchParams.get('model') || 'grok';
    movesFirst = model === 'gemini' || isChain(model);
    if (deckId) {
      deckUsed = await getDeck(deckId);
      // Automated tests ask for no memory, so a scripted game never becomes something the cohost "remembers" about the creator.
      if (url.searchParams.get('memory') !== 'off') memoryFile = path.join(projectsDir, '_memory', `${persona.id}.v2.json`);
      const past = memoryFile ? await fs.promises.readFile(memoryFile, 'utf8').then((raw) => JSON.parse(raw) as CohostMemory, () => null) : null;
      // Bring back at most two things, each at most once, so the cohost does not open every game
      // with the same memory. The ones chosen are marked as used straight away.
      // The opening line is about today's game. A memory belongs in it only when it is the score
      // between the two of them (who beat whom) or it is about this very game: anything else is a
      // digression to a viewer who was not there ("Last time you put mind reading first", to open a
      // doomsday-bunker auction).
      const today = [deckUsed.title, (deckUsed as { topic?: string }).topic].filter(Boolean).map((name) => String(name).toLowerCase());
      // (And of this very game, only the score: what was bought or ranked last time on the same deck
      // came back as if it were in this one, a fire in "my bunker" and a karate guy disarming people.)
      const fitsToday = (text: string) => /\b(beat|beaten|won|win|lost|lose|lucky)\b/i.test(text) && (today.some((name) => text.toLowerCase().includes(name)) || !/\b(bought|paid|ranked|put|placed|bid)\b/i.test(text));
      const recalled = (past?.memories ?? []).filter((m) => !m.uses && !m.text.includes('$') && fitsToday(m.text)).slice(-2);
      if (past && memoryFile && recalled.length) {
        for (const memory of recalled) memory.uses = 1;
        await fs.promises.writeFile(memoryFile, JSON.stringify(past, null, 2)).catch(() => undefined);
      }
      const cohostReads = url.searchParams.get('reads') === 'cohost';
      // Gemini answers every move with one more reply, so on it the cohost moves first and speaks in that reply.
      // Who it is between games: what it has wanted before, and the mood it left its last game in.
      standing = await loadStanding(persona.id).catch(() => null);
      const mood = moodNow(standing?.mood ?? null);
      // Positions it took in earlier games on the things in this one are part of who it is by now: what
      // it wants here is decided with them in view (it had ranked mind reading low, and argued for
      // that, before it was ever asked how much it wanted it).
      const things = deckUsed.items.map((item) => item.name.toLowerCase());
      const argued = isTest
        ? []
        : (await loadMemories(persona.id).catch(() => []))
            .filter((row) => row.kind === 'cohost-said' && things.some((name) => row.text.toLowerCase().includes(name.replace(/^(?:a|an|the)\s+/, ''))))
            .slice(-6)
            .map((row) => `- ${row.text}`);
      const who = `${characterOf(persona)}${argued.length ? `\nWhat ${persona.name} has argued in earlier games (written to it as "you"):\n${argued.join('\n')}` : ''}`;
      game = createGame(deckUsed, set, persona.name, recalled.map((m) => m.text).reverse(), { character: { who, wants: standing?.wants ?? {}, mood }, cohostReads, ...(url.searchParams.get('who') === 'together' || url.searchParams.get('who') === 'turns' ? { whoStyle: url.searchParams.get('who') as 'together' | 'turns' } : {}), moveFirst: model === 'gemini' || isChain(model), spokenMoves: (model === 'gemini' || isChain(model)) && env('YAPPED_SPOKEN_BIDS') !== 'off', ...(isTest && url.searchParams.get('order') ? { order: url.searchParams.get('order')!.split(',') } : {}) });
      log({ type: 'reads', who: cohostReads ? 'cohost' : 'reader' });
      log({ type: 'remembered', memories: recalled.map((m) => m.text) });
      // Record the reader's lines before anyone is on air. The first game on a deck waits a few seconds for this.
      log({ type: 'reader', voice: reader.voice, ...(await reader.prepare(game.lines, 20_000)) });
      setup = game.rules;
      // What the deck is about may be newer than the voice knows: it spoke of a game released that morning as not yet out.
      const news = (deckUsed as { news?: string }).news;
      if (news) setup += `\n\nNEWER THAN YOU KNOW, AND TRUE: ${news} You know this the way everyone does this week. Never talk about it as something still to come.`;
    }
    // Whether it makes small sounds while they talk: asked for by the studio, and only if this cohost has any recorded.
    if (url.searchParams.get('murmurs') === 'on') murmurs = await loadMurmurs(persona.id);
    // The recorded laugh is off unless asked for. Placed by a judge of what was funny, it was heard as
    // canned by the creator in a real game ("Don't ever laugh again. That was weird."), and played again
    // 38 seconds later. The takes and the code stay, for a voice that can laugh at the thing itself.
    if (url.searchParams.get('laughs') === 'on') laughs = createLaughs(await loadLaughs(persona.id));
    // Whether it may see them. (Asked for by the studio, and only kept if the voice model can.)
    sees = url.searchParams.get('sees') === 'on' && (url.searchParams.get('model') || 'grok') === 'gemini';
    if (sees) setup += `\n${SEES}`;
    // The mood it left its last game in, if it has not worn off, is the mood it starts this one in.
    standing ??= await loadStanding(persona.id).catch(() => null);
    const walksIn = moodLine(standing?.mood ?? null);
    if (walksIn) {
      setup += `\n${walksIn}`;
      log({ type: 'trace', what: `mood carried in: ${walksIn.slice(0, 90)}` });
    }
    if (creatorName) setup += `\nThe creator's name is ${creatorName}. Use it sparingly, the way you would with a friend.`;

    if (!isTest && env('YAPPED_MEMORY') !== 'off') {
      desk = new MemoryDesk(persona.id, { creator: creatorName || 'Creator', cohost: persona.name }, 
        // In a game a memory rides in with the producer's next cue. Sent on its own, as it is in open talk,
        // it can make Gemini repeat a move or stop answering (measured: scripts/gemini-tool-probe.ts).
        (text, urgent) => (game ? cohost?.note(text, urgent === true) : cohost?.remember ? cohost.remember(text) : cohost?.note(text)),
        // What it was reminded of is kept with the recording, so whoever cuts the Shorts knows which lines lean on another day.
        (entry) => (entry.type === 'memory' || entry.type === 'memory-opening' ? keep(entry) : log(entry)),
        Date.now(),
        Boolean(deckUsed),
        // A greeting, or a question to someone in the chat, is something to say now.
        (text) => cohost?.note(text, true),
      );
      // What it remembers that matters here goes in with the instructions, so it is there from the first word.
      const about = deckUsed ? [deckUsed.title, (deckUsed as { topic?: string }).topic, (deckUsed as { noun?: string }).noun].filter(Boolean).join(' ') : '';
      const remembered = await desk.opening(about).catch(() => '');
      if (remembered) setup += `\n\n${remembered}`;
    }
    // The stream's chat. "restream" is every chat Restream gathers, in one; anything else is the link
    // of a YouTube stream, read directly.
    const stream = (url.searchParams.get('chat') ?? '').trim();
    const chatLog = (what: string) => {
      log({ type: 'trace', what });
      // When it stops for a reason the creator can do something about, they are told on screen.
      if (!ended && /refused|quota|no video|never went live|giving up|not signed in/.test(what)) send({ type: 'producer', text: `The chat is not being read: ${what.replace(/^chat: /, '')}.` });
    };
    if (stream === 'restream' && !isTest) {
      chatReader = watchRestreamChat((message) => chatSaid(message.who, message.text, message.gift ?? '', message.platform ?? ''), { log: chatLog });
    } else if (stream && !isTest) {
      const key = env('YOUTUBE_API_KEY');
      if (!key) {
        log({ type: 'trace', what: 'chat: no YOUTUBE_API_KEY in .env, so the chat is not being read' });
        send({ type: 'producer', text: 'The chat is not being read: there is no YOUTUBE_API_KEY in .env.' });
      } else if (!videoIdFrom(stream)) {
        send({ type: 'producer', text: 'The chat is not being read: that is not a YouTube stream link.' });
      } else {
        chatReader = watchYouTubeChat(stream, key, (message) => chatSaid(message.who, message.text, message.gift ?? ''), { log: chatLog });
      }
    }
    // Hear the creator as they speak: a memory can reach the cohost before it answers, and the game
    // gets their moves even when the voice service misses them.
    void openEars(
      (text, final, _ms, timing) => {
        // With where the time went, so a slow first reading of a one-word move can be traced to its cause.
        log({ type: final ? 'ears-heard' : 'ears-hearing', text, ...(timing ? { timing } : {}) });
        if (final) {
          hearing = { text: '', done: 0 };
          moveHeard = null; // by the time the sentence is final the service is about to move by itself
          heardLocally(text);
        } else {
          earsSaying = { text, at: Date.now() };
          if (timing?.pause) tookAShot(text);
          desk?.hearing(text);
          hearingMoves(text);
          if (timing?.pause) moveAtPause(text);
          if (timing?.pause) murmurAtBreath(text);
          endEarly();
        }
      },
      (what) => log({ type: 'trace', what }),
    ).then((opened) => {
      if (ended) opened?.close();
      else ears = opened;
    });
    used.model = model;
    log({ type: 'model', model });
    // The studio went away while this was being set up (a phone that locked): nothing is opened for nobody.
    if (ended) return;
    const board = game?.state();
    let voiceGame: string | undefined = board?.format;
    if (board?.format === 'who-am-i' && 'guesser' in board) voiceGame = 'who-am-i-turns';
    if (board?.format === 'blind-auction' && board.secret) voiceGame = 'mystery-draft';
    cohost = openCohost(
      model,
      persona,
      setup,
      {
        onEvent: (event) => {
          // A sound it made is written down as a stage direction: not words, so not passed on as words.
          if (event.type === 'cohost-text') {
            const delta = spokenOnly(event.delta);
            if (!delta) return;
            event = { ...event, delta };
          } else if (event.type === 'cohost-done') direction.depth = 0;
          // What the cohost says waits for the reader to finish; everything else goes at once. A
          // natural reply that arrived inside a breath gets the same first-delivery hold. A game move
          // does not: a bid or rank is already a complete turn and must stay immediate.
          if (event.type === 'cohost-start') {
            const gameMove = event.overTalk === true || !!lastOwnMove || game?.expectsCohostMove?.() === true;
            afterReader(() => send(event), { latencyMs: event.latencyMs, gameMove });
          } else if (event.type === 'cohost-text' || event.type === 'cohost-done') afterReader(() => send(event));
          else send(event);
          // The same sentence may already have come from the producer's own ears: it keeps that start time.
          if (event.type === 'you-start') creatorStartedAt = Date.now() - lastEars.at < 3000 ? lastEars.startedAt : Date.now();
          else if (event.type === 'you-text') {
            serviceHeardAt = Date.now();
            serviceSaid = event.text;
            tookAShot(event.text, true);
            // Without ears of the producer's own, the service's account of the sentence is all there is.
            if (!ears) lastSaid = { text: event.text, at: Date.now(), nudged: lastSaid?.text === event.text ? lastSaid.nudged : false };
            // Grok/OpenAI emit the complete transcription here. Gemini streams partial words until you-stop.
            if (!ears && model !== 'gemini') game?.onSpokenTurn?.('creator', event.text, creatorStartedAt);
            game?.onCreatorSaid(event.text, creatorStartedAt);
          }
          else if (event.type === 'you-stop' && !ears && model === 'gemini') {
            game?.onSpokenTurn?.('creator', serviceSaid, creatorStartedAt);
          }
          else if (event.type === 'ready' && game) {
            game.start();
            ticker = setInterval(() => game?.tick(), TICK_MS);
          }
          // With no game on, a quiet stretch is when something it remembers about someone in the chat
          // can cross its mind (see MemoryDesk.idle).
          else if (event.type === 'ready' && !game && !ticker) {
            ticker = setInterval(() => {
              if (!cohost || cohost.floorBusy() || Date.now() < audibleUntil) return;
              if (Date.now() - Math.max(cohost.quietSince(), micLoudAt, audibleUntil) > QUIET_BEFORE_PIPING_UP_MS) desk?.idle();
            }, 2000);
          }
        },
        onUsage: (usage) => {
          used.counted(usage);
          // Kept as the service sent it, so the cost can be worked out again if the prices or the reading change.
          log({ type: 'usage-report', usage });
        },
        waitForPunchline: () => {
          const remaining = Math.min(beatUntil, verdictBy) - Date.now();
          if (!jokeDecision || remaining <= 0 || !jokeWindow()) return null;
          return Promise.race([jokeDecision, new Promise<void>((resolve) => setTimeout(resolve, remaining).unref())]);
        },
        takePunchlineLaugh: () => {
          const due = currentLaugh();
          const now = Date.now();
          if (!due?.punchline || due.until < now ||
            (earsSaying && earsSaying.at > due.punchline.at && !samePunchline(due.punchline.key, earsSaying.text)) ||
            doneAt >= due.punchline.at ||
            movedInReply || lastOwnMove || game?.expectsCohostMove?.() ||
            now - micLoudAt < 250 || now - deliveredAt <= 400 || now < audibleUntil ||
            heldOutput.length || now < heldUntil()) return null;
          laughDue = null;
          return due.pcm;
        },
        onAudio: (pcm, recordedLaugh) => {
          if (!recordedLaugh) used.spoke(pcm.length);
          replyAudioMs += (pcm.length / (LIVE_SAMPLE_RATE * 2)) * 1000;
          afterReader(() => {
            if (recordedLaugh) {
              laughedInReply = true;
              keep({ type: 'laugh', mode: 'alone', reply: currentReply, ms: Math.round(pcm.length / (LIVE_SAMPLE_RATE * 2) * 1000) });
              return deliverReplyAudio(pcm, pcm);
            }
            // They said something funny a moment ago: its laugh comes first, in the same voice and the same
            // stream, so it is heard, recorded and in the Short. (Decided as the voice goes out, not as it
            // arrives: an answer held back for the verdict had arrived before there was a laugh to give it.)
            if (laughDue && Date.now() - deliveredAt > 400 && Date.now() >= audibleUntil) {
              const laugh = laughDue.until >= Date.now() ? currentLaugh()?.pcm : null;
              laughDue = null;
              if (laugh) {
                laughedInReply = true;
                log({ type: 'laugh', mode: 'prefix', ms: Math.round(laugh.length / ((LIVE_SAMPLE_RATE * 2) / 1000)) });
                const head = Buffer.concat([laugh, Buffer.alloc(Math.round(LIVE_SAMPLE_RATE * 0.12) * 2)]);
                replyAudioMs += (head.length / (LIVE_SAMPLE_RATE * 2)) * 1000;
                return deliverReplyAudio(Buffer.concat([head, pcm]), laugh);
              }
            }
            deliverReplyAudio(pcm);
          });
        },
        onSuppressedWordless: ({ reply, latencyMs, answerOwed }) => {
          // The suppressed Gemini audio never opened a reply, so a selected laugh is sent only by opening
          // and closing a real local reply around it. No bare PCM is allowed to inherit an older reply id.
          const dueLaugh = currentLaugh();
          laughDue = null;
          const now = Date.now();
          if (
            !dueLaugh || dueLaugh.until < now || answerOwed ||
            !wordlessLaughCanStandAlone('', movedInReply, game?.expectsCohostMove?.() === true, false) ||
            now - deliveredAt <= 400 || now < audibleUntil
          ) return false;
          const pcm = Buffer.concat([dueLaugh.pcm, Buffer.alloc(Math.round(LIVE_SAMPLE_RATE * 0.12) * 2)]);
          afterReader(() => {
            send({ type: 'cohost-start', reply, latencyMs });
            laughedInReply = true;
            replyAudioMs += (pcm.length / (LIVE_SAMPLE_RATE * 2)) * 1000;
            keep({ type: 'laugh', mode: 'alone', reply, ms: Math.round(dueLaugh.pcm.length / ((LIVE_SAMPLE_RATE * 2) / 1000)) });
            deliverReplyAudio(pcm, dueLaugh.pcm);
            send({ type: 'cohost-done' });
          }, { latencyMs, gameMove: false });
          return true;
        },
        onTrace: (what) => log({ type: 'trace', what }),
        onSent: (kind, text) => log({ type: 'sent', kind, text }),
        // The move goes on the board as the voice reaches its number. The words are known well before
        // that, and can arrive while the reader still has the floor (a bid went up on the board under
        // "Next: a doctor."), so the board waits its turn behind the reader, like the voice, and then for
        // the number's place in the line.
        onLineCommits: (afterMs) =>
          afterReader(() => {
            if (!heldForLine.length) return;
            const wait = audibleFrom + afterMs - 80 - Date.now();
            clearTimeout(heldTimer);
            if (afterMs <= 0 || wait <= 0) showHeld();
            else heldTimer = setTimeout(showHeld, Math.min(wait, HOLD_FOR_LINE_MS));
          }),
        onToolCall: (name, args) => {
          if (!game) return { ok: false, reason: 'No game is running.' };
          // What the creator did is on the board at once. What the cohost did waits for its line.
          const own = !name.startsWith('creator_');
          owedMove = null; // a new move overtakes one that was waiting to be said
          inOwnMove = own;
          try {
            const result = game.onCohostMove(name, args);
            // Only a move of its own that went through can be taken back, and only until its line starts.
            lastOwnMove = own && (result as { ok?: boolean } | undefined)?.ok !== false ? { name, args, item: itemNow() } : null;
            if (own) movedInReply = true;
            return result;
          } finally {
            inOwnMove = false;
            if (heldForLine.length) {
              clearTimeout(heldTimer);
              heldTimer = setTimeout(showHeld, HOLD_FOR_LINE_MS);
            }
          }
        },
        onMoveUnsaid: () => {
          if (!game?.retract || !lastOwnMove) return null;
          // Nothing of it was shown, and if it is taken back nothing of it will be.
          const held = heldForLine;
          heldForLine = [];
          clearTimeout(heldTimer);
          const note = game.retract();
          if (!note) {
            heldForLine = held;
            if (held.length) heldTimer = setTimeout(showHeld, HOLD_FOR_LINE_MS);
            return null;
          }
          owedMove = lastOwnMove;
          lastOwnMove = null;
          log({ type: 'trace', what: `took back the cohost's ${owedMove.name}: its line was never said` });
          return note;
        },
        onMoveSaid: () => {
          const move = owedMove;
          owedMove = null;
          if (!move || !game || move.item !== itemNow()) return null; // the game has moved on: it is not made on another item
          const result = game.onCohostMove(move.name, move.args) as { ok?: boolean; reason?: string } | undefined;
          log({ type: 'trace', what: `the cohost has said it now, so its ${move.name} is made${result?.ok === false ? ` (refused: ${result.reason})` : ''}` });
          return { ok: result?.ok !== false, reason: result?.reason };
        },
      },
      {
        tools: game?.tools, voice, instantPlayback: url.searchParams.get('playback') === 'instant', game: voiceGame,
        creatorTalking: () => Date.now() - micLoudAt < 600, creatorSaidSince, holdsFloor: () => game?.expectsCohostMove?.() === true,
        // In an auction played by saying the bids, the one move made by a call is keeping or giving an item that is someone's to decide.
        toolsNow: () => {
          const board = game?.state();
          return !(board?.format === 'blind-auction' && env('YAPPED_SPOKEN_BIDS') !== 'off') || board.phase === 'choosing';
        },
        handoverPrice: () => {
          const auction = game?.state();
          if (auction?.format !== 'blind-auction') return null;
          if (auction.phase === 'bidding' && auction.highBid?.by === 'creator') return { item: auction.itemNumber, price: auction.highBid.amount, sold: false };
          if (auction.phase === 'sold' && lastOwnMove?.name === 'let_it_go' && auction.lastResult?.winner === 'creator') return { item: auction.itemNumber, price: auction.lastResult.price, sold: true };
          return null;
        },
      },
    );
    if (ws.readyState !== ws.OPEN) end();
  } catch (err) {
    send({ type: 'error', message: err instanceof Error ? err.message : 'Could not start the live session.' });
    ws.close();
    return;
  }

  const onMessage = (data: RawData, isBinary: boolean) => {
    const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);
    if (isBinary) {
      const second = Math.floor(Date.now() / 1000);
      if (second !== audioWindow) (audioWindow = second), (audioBytes = 0);
      audioBytes += buf.length;
      if (audioBytes <= MAX_AUDIO_BYTES_PER_SECOND) {
        used.heard(buf.length);
        ears?.hear(buf);
        cohost?.appendAudio(forService(buf, hearMic(buf)));
        endEarly(); // after the quiet block has gone up
      }
      return;
    }
    let command: LiveCommand;
    try {
      command = JSON.parse(buf.toString('utf8')) as LiveCommand;
    } catch {
      return;
    }
    // (A still from the camera is not written into the log: it is a picture of the creator, and a
    // session of them would be most of the file.)
    // Playback health is logged only after its counters are validated below.
    if (command.type !== 'frame' && command.type !== 'playback-gaps') log({ from: 'creator', ...command });
    if (command.type === 'text' || command.type === 'game') recording.note({ from: 'creator', ...command });
    if (command.type === 'text' && typeof command.text === 'string' && command.text.trim()) {
      const text = command.text.trim().slice(0, 2000);
      // The game goes first, so anything it has to tell the cohost about this line travels with the line.
      game?.onSpokenTurn?.('creator', text, Date.now());
      game?.onCreatorSaid(text, Date.now());
      tookAShot(text, true);
      // (A typed bare bid gets the same instant bare answer a spoken one does.)
      if (!quickRaise(text)) cohost?.sendText(text);
    } else if (command.type === 'interrupted' && Number.isFinite(command.playedMs)) {
      const heardMs = Math.max(0, command.playedMs);
      const reply = Number.isInteger(command.reply) ? command.reply! : currentReply;
      talkedOverAt = Date.now(); // a voice in the microphone during this reply was the creator's, not an echo
      // The studio has stopped playing it: it cannot be heard any more, whatever of it is still arriving.
      if (reply === currentReply) {
        cutReply = reply;
        cutHeardMs = heardMs;
        audibleUntil = Math.min(audibleUntil, Date.now());
      }
      recording.cut(reply, heardMs);
      // Only the reply the cohost is on now needs correcting in its memory; an older one is already behind it.
      if (reply === currentReply) cohost?.interrupted(heardMs);
    } else if (command.type === 'held' && Number.isInteger(command.reply)) {
      // The studio stopped the reply as it began, under the creator's voice, and will start it again
      // when they finish (or report it cut off if they do not). Until then it is still the cohost's line.
      if (command.reply === currentReply && currentReply !== cutReply) {
        talkedOverAt = Date.now(); // the voice in the microphone now is the creator's, not an echo
        audibleUntil = Math.max(audibleUntil, Date.now() + 1500);
        cohost?.heldBack?.(false);
      }
    } else if (command.type === 'played' && Number.isInteger(command.reply) && Number.isFinite(command.atEpochMs)) {
      recording.played(command.reply, command.atEpochMs, command.again === true);
      if (command.again === true && command.reply === currentReply && currentReply !== cutReply) {
        // Starting again from its first sound: everything timed from the start of the line starts again too.
        audibleFrom = Date.now();
        audibleUntil = Date.now() + replyAudioMs;
        cohost?.heldBack?.(true);
        log({ type: 'trace', what: 'the reply was held under their voice and has started again' });
      }
    } else if (
      command.type === 'playback-gaps' &&
      Number.isInteger(command.reply) && command.reply > 0 &&
      Number.isInteger(command.count) && command.count > 0 && command.count <= 10_000 &&
      Number.isFinite(command.maxGapMs) && command.maxGapMs >= 0 && command.maxGapMs <= 60_000 &&
      Number.isFinite(command.totalGapMs) && command.totalGapMs >= command.maxGapMs && command.totalGapMs <= 3_600_000
    ) {
      log({ from: 'creator', type: 'playback-gaps', reply: command.reply, count: command.count, maxGapMs: command.maxGapMs, totalGapMs: command.totalGapMs });
    } else if (command.type === 'recording' && typeof command.sessionId === 'string') {
      const project = getSession(command.sessionId);
      // The start time comes from this machine's own clock a moment ago; anything else is nonsense.
      if (project && Math.abs(Date.now() - command.startedAtEpochMs) < 10 * 60_000) {
        recording.attach(project.dir, command.startedAtEpochMs);
        // Which show this session belongs to, so everything made from it lands on the right channel.
        void getChannel(url.searchParams.get('channel') ?? undefined)
          .then((channel) => writeSessionInfo(project.dir, { channel: channel.id, ...(isTest ? { test: true } : {}), persona: personaUsed?.id ?? channel.persona, creator: creatorUsed || channel.creator }))
          .catch(() => undefined);
        if (deckUsed) void fs.promises.writeFile(path.join(project.dir, 'deck', `${deckUsed.id}.json`), JSON.stringify(deckUsed, null, 2)).catch(() => undefined);
      }
    } else if (command.type === 'frame' && typeof command.jpeg === 'string') {
      // A still from their camera. Every frame stays in what the voice service is billed for on each
      // turn, so they are rationed here whatever the studio sends: one every so often, and small.
      const now = Date.now();
      if (!sees || !cohost?.see || now - sawAt < SEE_EVERY_MS || command.jpeg.length > 400_000) return;
      sawAt = now;
      seen += 1;
      cohost.see(Buffer.from(command.jpeg, 'base64'));
      if (seen === 1 || seen % 10 === 0) log({ type: 'trace', what: `the cohost has been shown ${seen} still${seen === 1 ? '' : 's'} from the camera` });
    } else if (command.type === 'chat' && typeof command.who === 'string' && typeof command.text === 'string' && command.who.trim() && command.text.trim()) {
      chatSaid(command.who, command.text, typeof command.gift === 'string' ? command.gift : '');
    } else if (command.type === 'finalize') {
      void finalize();
    } else if (command.type === 'pace' && Number.isFinite(command.value)) {
      pace = paceMultiplier(command.value);
    } else if (command.type === 'game' && command.action && typeof command.action.kind === 'string') {
      game?.onAction(command.action);
    }
  };
  ws.off('message', hold);
  ws.on('message', onMessage);
  for (const data of early) onMessage(data, false);
}
