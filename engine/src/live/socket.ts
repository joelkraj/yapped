import { learnInterests } from '../creator/interests.js';
import type { RawData, WebSocket } from 'ws';
import type { LiveCommand, LiveEvent, Persona } from '@yapped/shared';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';
import { env } from '../env.js';
import { chatWord, forgetRetired, recitable, retireExample, shownAtStart, slipIn, slipNote, STAND_IN_SWEARS } from '../cohost/persona.js';
import { AI_TEASED, caughtAt, caughtCue, createColdShoulder, isDig, reversalAllowed, shotNote, teasedAsAI, type Caught, type Shot } from '../cohost/dig.js';
import { createBoasts, isBoast, VERDICT_GIVEN } from '../cohost/chemistry.js';
import { AFTER_A_GAME_MS, bitReady, calledGame, createInitiative, mayStartItself, STAY_ON_IT, waitsOnThem, type Thread } from '../cohost/initiative.js';
import { createWorn, earlierLines, plainOnDeck, recentLines, recited, RECITED, saidAgain, SPENT, wornAcross, wornIn } from '../cohost/worn.js';
import { personaForSession, type RevisionFeatures } from '../cohost/revision.js';
import { pauseBeforeReply } from '../cohost/timing.js';
import { checkClaim, checkedNote, keptTrends, type Trend } from '../trends.js';
import { createLaughs, HEARD_JUDGE, JOKE_HEARD, LAUGH_CHANCE, LAUGH_KEEPS_MS, loadLaughs, verdictOf } from '../cohost/laughs.js';
import { UserError } from '../http-util.js';
import { getDeck } from '../game/decks.js';
import fs from 'node:fs';
import path from 'node:path';
import { projectsDir } from '../config.js';
import { createGame, type CloseWindow, type CueWhen, type Game, type Set } from '../game/game.js';
import { asksForNext } from '../game/player.js';
import { closeTimings, closeWindowFrom } from '../game/close-window.js';
import { numberInWords, readSpokenMove } from '../game/spoken.js';
import { spokenRank } from '../game/blind-ranking.js';
import { ASKS_ABOUT_SELF, heardAmI, namesCard, readAnswer } from '../game/who-am-i.js';
import { TABLE_WRITER } from '../game/who-table.js';
import { expectsSpokenAnswer, heardAfterMs, sameWords } from './gemini-live.js';
import { startLifespan } from './lifespan.js';
import { refusedWhileRetired, retireCohost } from '../budget/retire.js';
import { judgeBid, judgeBidOutcome } from '../game/referee.js';
import { think, thinkOutcome, thinkWell } from '../game/think.js';
import { captureStillRecording, getSession } from '../project.js';
import { captureStartBelievable, LiveRecording } from './recording.js';
import { heardByShare, ReplyWords } from './heard.js';
import { LiveUsage, saveUsage } from './usage.js';
import { characterOf, loadStanding, moodLine, moodNow, saveStanding, WANTS_WRITER, type Standing } from '../cohost/character.js';
import { loadMemories, MemoryDesk, rememberSession, withoutCategory, type DeckSeal } from '../cohost/memory.js';
import { loadMurmurs, murmurDue, murmurFor, murmurWordsFor } from '../cohost/murmurs.js';
import type { ChainExtras, EarlyLine } from './chain-voice.js';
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

// (How long nobody has to have spoken before the cohost brings something up by itself, and what it
// then brings up, is the open-talk clock's to say: see cohost/initiative.ts and `openTalk` below.)
import { openEars, whoAmIHotwords, type Ears, type EarsTiming } from './ears.js';
import { micVoice } from './mic-voice.js';
import { talkOverEntry } from './talk-over-log.js';
import { readerAcks } from './reader-acks.js';
import { judgeShortWord, readFrom, readSpan, STOCK_SURE, voiceTrail } from './short-words.js';
import { getChannel, writeSessionInfo } from '../channels.js';
import { produceLater } from '../produce.js';
import { sessionProduction, type SessionProduction } from '../production/session.js';
import { createDirection, type Direction } from '../production/direction.js';
import type { ShowState } from '@yapped/shared';
import { loadShowStory, saveShowStory } from '../production/story-store.js';
import type { ShowStory } from '../cohost/story.js';
import type { createDirector } from '../production/director.js';
import { withRevision } from '../production/revision.js';
import { createReader } from './reader.js';
import type { Deck, GameItem, GameState } from '@yapped/shared';
import { isChain, openCohost } from './cohost.js';
import type { LiveCohost } from './grok-voice.js';
import { programTap } from '../show/program.js';
import { checkChat, engineShows, showTap } from '../show/show-link.js';
import { chatDesk, chatFlags } from '../show/chat-desk.js';
import { itemOn } from '../show/shows.js';
import { briefOf } from '../show/items.js';
import type { ItemBrief } from '@yapped/shared';
import { contextBlock } from '../cohost/context.js';
import { itemText, pauseCue, segmentSetup } from '../cohost/stream-setup.js';
import { pairBlock, type PairFacts, type PairNames } from '../cohost/pair.js';
import { pairFacts } from '../cohost/pair-store.js';
import { createWatching, WATCH_HEARTBEAT_MS, WATCH_STALE_MS } from './watching.js';

/**
 * What the cohost is told the show is when no game is on. It used to be told to react to whatever the
 * creator brought up, and that is all it did: in the one session without a game it said 50 lines in 22
 * minutes, asked nothing and started nothing (study of 2026-11-25). When it brings something up, and
 * what, is dealt to it by the open-talk clock (cohost/initiative.ts).
 */
export const DEFAULT_SETUP =
  'No game is running. You are half of this conversation, not its audience: answer what they bring up and ask about it, and when it goes quiet bring something up yourself (something you watched, something they told you before, a question about their day).';

const ITEM_KINDS: ReadonlySet<string> = new Set(['video', 'post', 'headline', 'topic']);
const ITEM_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
/**
 * An item as the show hands it to the session (show/items.ts briefOf), checked again here: it arrives as
 * a command, and a command can be anything. Null for one that is not an item; words over their size are cut.
 */
export function readBrief(raw: unknown): ItemBrief | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const words = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max).trim() : '');
  const title = words(r.title, 120);
  const source = words(r.source, 60);
  if (typeof r.id !== 'string' || !ITEM_ID.test(r.id) || typeof r.kind !== 'string' || !ITEM_KINDS.has(r.kind) || !title || !source) return null;
  const brief: ItemBrief = { id: r.id, kind: r.kind as ItemBrief['kind'], title, source };
  for (const [key, max] of [['text', 600], ['author', 60], ['via', 20], ['summary', 600], ['cohost', 700]] as const) {
    const kept = words(r[key], max);
    if (kept) brief[key] = kept;
  }
  if (Array.isArray(r.beats)) {
    const beats = r.beats.slice(0, 6).flatMap((one) => {
      const b = (one && typeof one === 'object' ? one : {}) as Record<string, unknown>;
      const note = words(b.note, 160);
      if (!note) return [];
      return typeof b.atSec === 'number' && Number.isFinite(b.atSec) && b.atSec >= 0 ? [{ note, atSec: b.atSec }] : [{ note }];
    });
    if (beats.length) brief.beats = beats;
  }
  return brief;
}

/**
 * The platform a chat line may be said to come from, as the chat desk rules (show/chat-desk.ts): its
 * verdict names it, or says null when it must not be named (the Twitch rule). A desk that says nothing of
 * it leaves the line's own platform.
 */
export function chatPlace(checked: object, place: string): string {
  const said = (checked as { platform?: unknown }).platform;
  if (said === null) return '';
  return typeof said === 'string' ? said : place;
}

/** Whether a chat line not put in front of the cohost is kept for it to bring up later: only a clean line, and only while the chat is open. */
export function keepsUnread(checked: { flags: readonly unknown[] }): boolean {
  const mode = (checked as { mode?: unknown }).mode;
  return !checked.flags.length && (mode === undefined || mode === 'open');
}

/** A pause is taken as one after this long paused; cues from pauses are at least this far apart; the newest this many gifts are named. */
const PAUSE_SETTLES_MS = 700;
const PAUSE_CUES_APART_MS = 4000;
const GIFTS_KEPT = 3;

/** The longest a session waits for the record between the two of them before it starts without it. */
const PAIR_WAIT_MS = 3000;

/** Why a chat line was not handed over, in words for the creator's desk. */
const FLAG_WORDS: Record<string, string> = {
  instruction: 'an instruction to the cohost',
  leak: 'a request for something hidden',
  publish: 'a request to post something',
  move: 'a game move',
  command: 'a bot command',
  link: 'a link',
  abuse: 'abuse',
  personal: 'personal details',
};
/**
 * The small words of the languages the voice service drifts into. (None that is also an English word.)
 * The second line since 2026-11-25: "Necesito ese perro en mi búnker." (test game auction-gemini-replay
 * t=42.2) had one word of the first, and went by as English.
 */
const OTHER_TONGUES = new Set(
  ('ich du das ist nicht und kannst kann der ein eine mit mir dir wir sie auf zu ja nein mithalten aber auch sehr gut dein mein wie wo warum danke bitte haben habe hast bin bist sind mehr viel nur noch schon jetzt el los las que es en una por para con tu yo muy pero esto eso como porque gracias tienes tengo puedes puedo nada todo le les des est et je vous nous pas ne qui pour avec mais bien oui merci mon peux suis ' +
    'ese esa esos esas este esta estos estas mi mis necesito quiero tiene aquí ahora también').split(' '),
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
/**
 * What the cohost is told, quietly, after a line in another language (see looksForeign): it names no
 * language but the one it is to speak, since a word named to it is a word it says (2026-11-25).
 */
export const NOT_ENGLISH = 'Your last line came out in another language. Every line in English, and nothing said about it.';
/** How often the game is asked whether anything is due. (250 ms until 2026-11-25: every wait in a game ended up to a quarter of a second late for nothing.) */
const TICK_MS = 100;
/** How long after their last sound the producer's ears may still be on a line of theirs (see Set.earsBusy, where the number comes from). */
export const EARS_FINAL_WITHIN_MS = 2000;
/**
 * How bidding closes in a live auction: the adaptive close by default since 2026-12-05 (a standing bid
 * sells after enough quiet: 4 s when nothing is live, 6 s while the talk about it is, both settable with
 * YAPPED_CLOSE_QUIET_MS and YAPPED_CLOSE_LIVE_MS, the live wait never shorter than the quiet one), and the game's own fixed
 * windows (8 s after a bid of the cohost's he may be weighing, 5 s after any other) when
 * YAPPED_CLOSE_ADAPTIVE=off (see closeWindowFrom). The sale waits for the ears and the referee either way
 * (see close-window.ts).
 */
export const liveClose = (): CloseWindow => closeWindowFrom(env);

/** The close in force, as the session log keeps it, so a replay knows which close each recording used. */
export type LoggedClose = ({ kind: 'adaptive'; quietMs: number; liveMs: number } | { kind: 'fixed' }) & {
  /** The fixed window after a bid of the cohost's; under the adaptive close it still times the line that keeps the creator company (the needle). */
  afterItsBidMs: number;
  afterMs: number;
  /** The holds for the ears and for everything (see close-window.ts). */
  listenGraceMs: number;
  maxGraceMs: number;
};

/**
 * The close a session runs on (liveClose()), written out in full for its log: defaults filled in, nothing
 * left implied. The fixed timings and the holds go in under the adaptive close too: the needle is timed
 * from afterItsBidMs whichever close is on, and the holds shape every sale.
 */
export function closeForLog(window: CloseWindow): LoggedClose {
  const { afterItsBidMs, afterMs, listenGraceMs, maxGraceMs } = closeTimings(window);
  const timings = { afterItsBidMs, afterMs, listenGraceMs, maxGraceMs };
  if (window.adaptive) return { kind: 'adaptive', quietMs: window.adaptive.quietMs, liveMs: window.adaptive.liveMs, ...timings };
  return { kind: 'fixed', ...timings };
}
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

/** Sentences a transcriber makes up when nobody is talking. */
const STOCK_PHRASE = /^(thank you( so much| very much)?( for watching)?|thanks( for watching)?|bye( bye)?|okay|you|so)[.!]*$/i;
/**
 * The other scraps it writes for a breath or a chair. To a cohost that reads the creator's words (see
 * chain-voice.ts) each one is a line to answer, and the answer cut off whatever it was saying: 16 of 22
 * cut-offs in three such sessions were its own next reply (study of 2026-11-25). A line that is only
 * one of these never reaches the writer as the creator's, however loud the microphone was.
 */
const STOCK_SCRAP = /^(this|if|it|we|end|your|to me)[.!?,]*$/i;
export const onlyStockPhrase = (said: string) => STOCK_PHRASE.test(said.trim()) || STOCK_SCRAP.test(said.trim());
// How sure the ears must be of a stock phrase, and the stretch a reading covers: see short-words.ts.
export { readFrom, STOCK_SURE };
/**
 * A reading of the ears that is the room and not the creator: only a stock phrase, from a stretch the
 * model was unsure of (or heard no words in). A fan's rumble on his microphone came out as 30 of them in
 * one game, every one but one at -0.54 to -0.99, and each went out as his line: on his subtitle, to the
 * game, to the cohost (2026-11-27T19-46-20). His own "Okay." read at -0.25 and -0.26, and a sure one
 * is still his. (The one rumble at -0.38 had no voice in it, and the microphone's own test drops that:
 * see heardLocally.) `voiced`: the microphone, which now hears speech and not the room (see
 * mic-voice.ts), carried a voice in the stretch the reading covers (see readFrom). Then an unsure one is
 * his too: small.en read his "Okay" at -0.53 between the studio's you-start and you-stop, and it was
 * lost with the room (2026-11-27T21-11-16 t=63). A reading so far, with no word on that, goes by how sure.
 * (A final reading is judged by judgeShortWord in short-words.ts, on the voice in its own stretch.)
 */
export const roomScrap = (said: string, timing?: Pick<EarsTiming, 'logprob' | 'nothing'>, voiced = false) =>
  onlyStockPhrase(said) && (timing?.nothing === true || (!voiced && typeof timing?.logprob === 'number' && timing.logprob < STOCK_SURE));
/**
 * The names on a board that the memory desk may go by: only what both players can see. The desk whispers
 * what the cohost remembers about a name on the table, and in a game with a hidden card that name was
 * the card: a memory naming Iron Man reached the cohost with Iron Man on its own head, and one naming
 * Black Widow with her on the creator's (two sessions of 2026-11-21). So a card, or a secret in a duel,
 * is passed on once it has been turned over and not before. An auction's item is read out to both, and
 * goes as it always did.
 */
export function namesOnTable(entry: {
  format?: string;
  phase?: string;
  item?: string;
  cards?: Record<string, string | null> | null;
  secrets?: Record<string, string> | null;
  lastResult?: { creator?: string; cohost?: string } | null;
}): string[] {
  const hidden = entry.format === 'who-am-i' || entry.format === 'scale-battle' || entry.format === 'guess-number';
  if (!hidden) return [entry.item ?? '', ...Object.values(entry.cards ?? {}).map((name) => name ?? ''), ...Object.values(entry.secrets ?? {})].filter(Boolean);
  if (entry.phase !== 'solved' && entry.phase !== 'finished') return [];
  return [entry.lastResult?.creator ?? '', entry.lastResult?.cohost ?? ''].filter(Boolean);
}

/**
 * The formats whose deck's things are sealed until they are put on the table: the auction and the
 * ranking read them one at a time, the duels and Who Am I deal them as secrets, the top ten hides its
 * lists. (See `sealedFormats` where the cohost is opened, for the takes.)
 */
export const SEALED_FORMATS = new Set(['blind-auction', 'blind-ranking', 'scale-battle', 'guess-number', 'who-am-i', 'top-ten']);

/**
 * What a deck keeps from the players until it is out, for the memory desk (see MemoryDesk.keepDeck):
 * its things, and a mystery draft's category, which the desk gave away three times on 2026-11-27. Null for a
 * deck that hides nothing.
 */
export function deckSeal(deck: Deck): DeckSeal | null {
  if (!SEALED_FORMATS.has(deck.format)) return null;
  return { deckId: deck.id, game: deck.format, title: deck.title, things: deck.items.map((item) => item.name), category: deck.format === 'blind-auction' && deck.secret ? deck.goal : '' };
}

/** Whether what the deck hid is out: a hidden category once it is read (the board is not sent it before), anything else once the game is over. */
export function secretOut(seal: DeckSeal, board: { phase?: string; goal?: string } | undefined): boolean {
  return seal.category ? !!board?.goal : board?.phase === 'finished';
}

// (In Who Am I the transcriber writes the creator's "Am I" as "and my" ("and my door." for a guess at
// Thor): six times in five sessions (study of 2026-11-25), each a question or a guess the game never
// got. It is put right with the game's own rewrite, heardAmI in game/who-am-i.ts, before the game or a
// writer reads the line: see hisWords below.)

/**
 * Whether a line of the creator's in Who Am I is the game being played and not talk: a question about
 * the card on their own head, a name tried, or their answer to the cohost's question. The quick judge
 * of shots and jokes is not asked about these: an answer of theirs was judged a shot at the cohost
 * (session of 2026-11-21, 01:07).
 */
export function whoAmIPlay(said: string, board: { phase?: string; guesser?: string | null }, cards: GameItem[]): boolean {
  if (board.phase !== 'asking') return false;
  // (A turn at a time one of them has the card; played together both do, and `guesser` is missing.)
  if (board.guesser !== 'cohost' && (ASKS_ABOUT_SELF.test(said) || cards.some((card) => namesCard(said, card)))) return true;
  return board.guesser !== 'creator' && readAnswer(said) !== null;
}

/**
 * A count of questions said out loud in Who Am I, or what one cost. In fourteen reference Shorts nobody
 * says one; sixteen of the cohost's lines did (study of 2026-11-25), and the board keeps the count
 * anyway. The words to catch are here and not in the note, which would put them back in its mouth.
 */
const SAYS_A_COUNT = /\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve) questions?\b|cost you|new record/i;
export const saysACount = (line: string) => SAYS_A_COUNT.test(line);
export const COUNT_SAID = 'You said a count. The board has it: never again in this game.';

/**
 * Words that only make a thing sound bigger or surer. The hosts of the reference Shorts use one in 1.5
 * to 1.9 lines of a hundred; on Gemini Live the cohost used one in 15.7 ("Absolutely, it's a massive
 * W!"), the chain's writers in 0 to 1.6 (study of 2026-11-25). The list lives here and never in a
 * prompt or a note: a word named to it is a word it says. (Left out on purpose: the words that are
 * also plain talk in a game, "complete" of a lineup, "total" of money, "actually", "exactly",
 * "seriously", and "guarantee", which is the creator's own boast handed back.)
 */
const BIG_WORD =
  /\b(?:absolute(?:ly)?|completely|totally|entirely|utter(?:ly)?|definitely|obviously|clearly|literally|genuinely|perfectly|massive(?:ly)?|pure(?:ly)?|ultimate(?:ly)?|incredibl[ey]|insane(?:ly)?|ridiculous(?:ly)?|easily|not even close|no contest|no[- ]brainer)\b/i;
/**
 * Two more, from the test games of 2026-11-25 on Gemini Live: "a total steal" (auction-gemini-replay
 * t=94.1), but never "a total of" money, and "objectively" (t=299.5).
 */
const MORE_BIG_WORDS = /\b(?:objectively|a total (?!of\b)(?=[a-z]))/i;
export const hasBigWord = (line: string) => BIG_WORD.test(line) || MORE_BIG_WORDS.test(line);
export const PLAIN_FROM_HERE = 'Two of your last few lines leaned on a big word for how sure or how huge something is. Friends say it smaller. Plain from here.';
/** The same note, for a voice that is told after one such line (see createPlainWords). */
export const PLAIN_AFTER_ONE = 'Your last line leaned on a big word for how sure or how huge something is. Friends say it smaller. Plain from here.';
/**
 * Says when the cohost is to be told so: this line leaned on such a word, so did another of its last
 * six (`need` lines of them in all), and it has not been told in its last eight.
 *
 * On a voice that hears the room `need` is one since 2026-11-25 (rank 12 of that day's judging): in the
 * four test games on Gemini Live 7 to 14 lines in a hundred leaned on such a word, where the
 * references have about 2 and the chain's writers 0 to 4 (scorecards of that day), and its opinions
 * came with no hedge at all (auction-gemini-scripted t=17.9, auction-gemini-replay t=126.7). Two in six
 * let most of them by. (Still once in eight lines at most.)
 */
export function createPlainWords() {
  const recent: boolean[] = [];
  let since = 8; // lines finished since it was last told
  return {
    said(line: string, need = 2): boolean {
      const big = hasBigWord(line);
      recent.push(big);
      if (recent.length > 6) recent.shift();
      since += 1;
      if (!big || since < 8 || recent.filter(Boolean).length < need) return false;
      since = 0;
      return true;
    },
  };
}

/**
 * The words that stand in for swearing: the same list the cohost is given (STAND_IN_SWEARS in
 * cohost/persona.ts), so a word added there is counted here, and the spellings a transcript writes
 * them in beside it ("freakin", "fricking").
 */
const STAND_IN_SWEAR = new RegExp(
  `\\b(?:${STAND_IN_SWEARS.map((word) => word.replace(/'$/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')).join('|')}|freakin[g']?|frickin[g']?)\\b`,
  'i',
);
/**
 * How each of the persona's online words is caught in a line, where the word alone would also catch
 * plain talk ("bet" in "I bet", "ate" in "I ate lunch", "mid" in "mid-game"). A word with no entry
 * here is caught as it is written.
 */
const LINGO_SAID: Record<string, RegExp> = {
  // (Only as the people a line is said to: "Chat, is this real?" "Is this real, chat?")
  chat: /(?:^|[.!?]\s+|\b(?:okay|ok|yo|hey|oh|so|and|but|right|well),?\s+)chat\s*[,!?]|,\s*chat\s*[.!?]/i,
  cooked: /\bcooked\b|\bcook(?:ing)? you\b/i,
  'w / l': /\b(?:an?|the|massive|easy|big|huge|another)\s+[wl]\b|\b[wl] take\b|\bdubs?\b/i,
  mid: /\bmid\b(?!-)/i,
  lowkey: /\blow ?key\b/i,
  'cap / no cap': /\bno cap\b|\bcapping\b|\bthat'?s cap\b/i,
  glazing: /\bglaz(?:e|ed|es|ing)\b/i,
  'crashing out': /\bcrash(?:ing|ed)? out\b/i,
  'locked in': /\b(?:i'?m|i am|we'?re|you'?re|stay|get|so|fully) locked in\b/i,
  ragebait: /\brage ?bait\w*/i,
  bet: /(?:^|[.!?]\s+)bet[.!]/i,
  ate: /\b(?:he|she|you|i|they|we) ate(?:[.!?]|$| that[.!?]| that one\b| with that\b)/i,
  'fanum tax': /\bfanum\b/i,
  'six seven': /\bsix[- ]?seven\b|\b6[- ]?7\b/i,
  clanker: /\bclankers?\b/i,
  // Its easiest words since 2026-11-25 (the creator's decision), as they are said: drawn out ("brooo",
  // "let's gooo"), and "let's go" only as the cheer that ends a phrase, not "let's go to the next one".
  bro: /\bbro+\b/i,
  dude: /\bdu+de+\b/i,
  "let's go": /\blet'?s go+\b(?=\s*(?:[.!?,…]|$))/i,
};
/**
 * Counts the cohost's lines that carry one of its online words or a stand-in swear. Its rule is about
 * once a game and three at most; the two latest long games on Gemini Live had nine and eight in 40 and
 * 46 lines (study of 2026-11-25), and a rule about how often is not one it keeps by itself. So the
 * count is kept here, and after the second it is told that it has had them. (After the first until
 * 2026-11-25: "about once a game and three at most" leaves room for a second, the creator's decision.)
 */
/**
 * The real swear words, caught only on a clean (family) channel, where every swear is out: there the
 * stand-ins and these are listened for in what it says, and not only asked for in its prompt.
 */
const REAL_SWEAR = /\b(?:shit\w*|bullshit|fuck\w*|motherfuck\w*|bitch\w*|asshole\w*|goddamn\w*|bastard\w*|dickhead\w*)\b/i;

export function createSlangCount(persona: { lingo?: string[]; swears?: boolean | 'soft' }, options: { clean?: boolean } = {}) {
  const caught = (persona.lingo ?? []).flatMap((entry) => {
    const head = entry.split(':')[0]!.trim().toLowerCase();
    if (LINGO_SAID[head]) return [LINGO_SAID[head]];
    return head.split('/').map((word) => word.trim()).filter(Boolean).map((word) => new RegExp(`\\b${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i'));
  });
  if (persona.swears === 'soft') caught.push(STAND_IN_SWEAR);
  /** How many lines may carry one before it is told it has had them. */
  const SPENT_AFTER = 2;
  let lines = 0;
  const kinds = [persona.lingo?.length ? 'online words' : '', persona.swears === 'soft' ? 'stand-in swears' : ''].filter(Boolean).join(' and ');
  return {
    /**
     * A finished line: how many such lines there have been, this one included, once the note is due;
     * 0 when it carries none, and for the first that does. (A curly apostrophe is read as a straight one:
     * "let’s go".)
     */
    said: (line: string): number => {
      const text = line.replace(/[‘’]/g, "'");
      if (!caught.some((word) => word.test(text))) return 0;
      lines += 1;
      return lines >= SPENT_AFTER ? lines : 0;
    },
    /** What it is told once it has had them. */
    spent: `You have had your ${kinds} for this game. None for the rest of it.`,
    /**
     * And with no game being played: a stretch of talk, which ends (see SLANG_STRETCH_LINES). Told "for
     * this game" and "the rest of it" there, the second such line of a stream with no game on was its
     * last (review of 2026-11-25).
     */
    forNow: `You have had your ${kinds} for now. Leave them out for a good while.`,
    /** A new stretch: the count starts again. */
    again: () => void (lines = 0),
    /**
     * Whether a line has one of the words in it, and whether the share for the stretch is spent: for a
     * chain, which takes them out of its text before the voice (ChainOptions.slangSpent). Until the review
     * of 2026-11-25 nothing passed it, and the chain's filter never ran in a session (rank 11,
     * who-sonnet-replay: "bro" or "dude" in 7 of 48 lines).
     */
    carries: (line: string): boolean => caught.some((word) => word.test(line.replace(/[‘’]/g, "'"))),
    spentNow: (): boolean => lines >= SPENT_AFTER,
    /**
     * On a clean (family) channel, whether a line has a swear in it, a stand-in or a real one. Its prompt
     * asks for none; this is what checks: the line is noted and it is told again (see swore below), and
     * on a chain the opening swear comes out before the voice (see slangSpent). Never on any other channel.
     */
    swore: (line: string): boolean => !!options.clean && [STAND_IN_SWEAR, REAL_SWEAR].some((word) => word.test(line.replace(/[‘’]/g, "'"))),
    /** What it is told after a swear on a clean channel. */
    cleanNote: 'That was a swear word, and this show is for a family audience. None at all from here, not even the mild ones.',
  };
}
/**
 * How long a stretch of talk with no game being played is, for the count above: as long as one of his
 * games, by the cohost's lines (the two latest long games on Gemini Live had 40 and 46). The creator's
 * rule is about once a game, and light on a stream as well; counted for the whole session, a stream with
 * no game on had two and was then told it had had them for good (review of 2026-11-25).
 */
export const SLANG_STRETCH_LINES = 40;

/**
 * The words for a raise that goes straight to the voice (see quickAnswer below), dealt in the shares
 * the reference Shorts have them: of 256 bids there 220 are bare, about four in ten start "I'll go",
 * and the other's number said back as a question is 5 raises of 158 (study of 2026-11-25). It had been
 * the number alone 55 times in a hundred, never "I'll go", and the question one time in four.
 */
export function quickBidLine(quick: { over: number; to: number }, roll: number): string {
  const word = (n: number) => numberInWords(n).replace(/^./, (first) => first.toUpperCase());
  if (roll < 0.7) return `${word(quick.to)}.`;
  if (roll < 0.76) return `${word(quick.to)} dollars.`;
  if (roll < 0.82) return `${word(quick.to)} bucks.`;
  if (roll < 0.97) return `I'll go ${numberInWords(quick.to)}.`;
  return `${word(quick.over)}? ${word(quick.to)}.`;
}
/**
 * How often the two words that give a thing up go straight to the voice, when the game says the cohost
 * would give it up at once (see Game.quickGiveUp). In the reference Shorts a contested item ends on two
 * words a second after the last number, and 12 give-ups of 33 are the same two (study of 2026-11-25);
 * through a writer they came 1.5 to 2.5 s after it. The rest are still written, so that some carry a
 * few words. The share itself is a first setting, not a measurement.
 */
export const QUICK_GIVE_UP_SHARE = 0.7;
/** A bid of the creator's that is a number and nothing else: "Seven." "I'll go six." "Okay, 8 dollars." */
const BARE_BID = /^(?:(?:i'?ll (?:go|say|do)|make it|okay|ok|yeah|uh|um|fine|and)[,\s]+)*\$?\s*(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)(?:\s+(?:dollars?|bucks?))?[.!]*$/i;
/**
 * The words to hand straight to the cohost's voice in answer to what the creator just said, for a voice
 * that can be handed words: a raise over their bare bid, the two words that give the thing up, or the
 * game's own fixed words for this moment (see Game.quickRaise, quickGiveUp and quickLine). 'writer'
 * when the dice leave a give-up to its writer, and null when there is nothing to hand over. `bid` is
 * whether a bare number of theirs may be answered as a bid, `fixed` whether the game's own words may be
 * asked for.
 */
export function quickWords(
  said: string,
  game: Pick<Game, 'quickRaise' | 'quickGiveUp' | 'quickLine'>,
  may: { bid: boolean; fixed: boolean },
  dice: () => number = Math.random,
): { line: string; then?: string; bid: boolean } | 'writer' | null {
  if (may.bid && BARE_BID.test(said.trim())) {
    const quick = game.quickRaise?.() ?? null;
    if (quick) return { line: quickBidLine(quick, dice()), bid: true };
    if (game.quickGiveUp?.()) return dice() < QUICK_GIVE_UP_SHARE ? { line: 'Take it.', bid: true } : 'writer';
  }
  const own = may.fixed ? (game.quickLine?.(said) ?? null) : null;
  const line = own?.line.trim() ?? '';
  return line ? { line, ...(own?.then?.trim() ? { then: own.then.trim() } : {}), bid: false } : null;
}

/**
 * How much of a block of microphone audio is new voiced time. A voice counts once it has run a tenth of
 * a second (see hearMic): the block that takes it past that brings the whole run so far, each one after
 * brings itself.
 */
export const voicedStep = (runMs: number, blockMs: number) => (runMs < 100 ? 0 : runMs - blockMs < 100 ? runMs : blockMs);

/**
 * Where the game truly stands, in one clause: who holds the bid and at what, or who got the last thing
 * and for how much; in Who Am I, whose head the card is on. For a cohost that has just been caught
 * getting something wrong (see caughtCue in cohost/dig.ts): what it was wrong about was the game in 33
 * of its lines over 15 sessions (2026-11-25T03-00-54 t=123.1: "You're the one who just paid six for a
 * generator", which it had paid itself). '' when there is nothing to say. A game that says it in its
 * own words (Game.whereItStands) is asked first; this is for one that does not.
 */
export function stateInAClause(board: GameState | undefined): string {
  if (board?.format === 'blind-auction') {
    if (board.phase === 'bidding' && board.current) {
      return board.highBid ? `${board.highBid.by === 'cohost' ? 'You hold' : 'They hold'} the bid on ${board.current.name}, at $${board.highBid.amount}.` : `Nobody has bid on ${board.current.name} yet.`;
    }
    if (board.phase !== 'intro' && board.lastResult) {
      const name = board.lastResult.item.name;
      return `${name.slice(0, 1).toUpperCase()}${name.slice(1)} went to ${board.lastResult.winner === 'cohost' ? 'you' : 'them'} for $${board.lastResult.price}.`;
    }
    return '';
  }
  if (board?.format === 'who-am-i' && board.phase === 'asking') {
    if (board.guesser === 'creator') return 'The card is on their head: they are the one asking.';
    if (board.guesser === 'cohost') return 'The card is on your head: you are the one asking.';
  }
  return '';
}

/** A thing's name inside a sentence: "a generator", "the Rock". */
const inSentence = (name: string) => name.replace(/^(A|An|The)\b/, (word) => word.toLowerCase());
const listed = (things: string[]) => (things.length < 2 ? (things[0] ?? '') : `${things.slice(0, -1).join(', ')} and ${things.at(-1)}`);

/**
 * One true thing about them from the board, for the roast when they insult the cohost: a thing they got
 * stuck with, the most they paid for one, or a card they gave up on. '' when the board has none.
 *
 * Second judging of 2026-11-25, rank 2: with nothing handed over the roast made its facts up ("You paid
 * four dollars to chase Snoop" when he had paid nothing, mystery-sonnet-scripted t=39.9), where the
 * roasts that landed were short and true ("Yeah, and you paid five for Wi-Fi.", auction-haiku-scripted
 * t=39.1). A game that keeps richer material of its own (what he lost a fight over) can say it instead:
 * see BoardFacts.
 */
export function ammoOnBoard(board: GameState | undefined): string {
  if (board?.format === 'blind-auction') {
    const theirs = board.players?.creator?.lineup ?? [];
    const stuck = theirs.filter((one) => one.price === 0).at(-1);
    if (stuck) return `they got stuck with ${inSentence(stuck.item.name)}`;
    const bought = theirs.filter((one) => one.price > 0);
    const most = bought.reduce<(typeof bought)[number] | null>((top, one) => (!top || one.price >= top.price ? one : top), null);
    return most ? `they paid $${most.price} for ${inSentence(most.item.name)}` : '';
  }
  if (board?.format === 'who-am-i') {
    const gaveUp = board.tally?.creator?.filter((card) => card.gaveUp).at(-1);
    if (gaveUp) return `they gave up on ${gaveUp.card}`;
  }
  return '';
}

/**
 * What the cohost owns and has left, as one true clause, for when they tease it about being an AI: what it
 * says back is its own, and a sum in it is the real one. On Gemini Live it said "you're the one down five
 * hundred dollars" of a dog it had itself bought for $6 (auction-gemini-replay t=105.1; second judging of
 * 2026-11-25, rank 3). '' outside an auction, and before its first thing is read.
 */
export function ownBoard(board: GameState | undefined): string {
  if (board?.format !== 'blind-auction' || board.phase === 'intro' || !board.players?.cohost) return '';
  const mine = board.players.cohost.lineup;
  const left = `$${board.players.cohost.budget} left`;
  if (!mine.length) return `you own nothing yet, and have ${left}`;
  return `you own ${listed(mine.map((one) => (one.price ? `${inSentence(one.item.name)} ($${one.price})` : inSentence(one.item.name))))}, and have ${left}`;
}
/** The same two things in a game's own words, from a game that keeps them (none does yet: the board's are used). */
type BoardFacts = { ammoFor?(): string; ownBoard?(): string };

/**
 * Whether a line the quick model called a catch, with no slip named in its words, is really a jab at how
 * the cohost plays: aimed at it, with no number in it and nothing it said or asked before. Such a line
 * goes to the roast, not to an apology (second judging of 2026-11-25, rank 8: "You couldn't even bid on a
 * dog's bone without my help, Gremlin." got "Oh. Yeah, that's on me, I did ask you that.",
 * mystery-sonnet-scripted t=45.9). A tease about being an AI is neither. Nor is a plain correction
 * ("No, Gremlin, that doctor is mine.", "Gremlin, Batman isn't a villain."): let through, those got the
 * roast, the fair complaint roasted that caughtCue was written to stop (review of 2026-11-25).
 */
export function jabNotCatch(said: string): boolean {
  const text = said.toLowerCase().replace(/[’`]/g, "'");
  return (
    /\b(?:you|your|you're|youre|gremlin)\b/.test(text) &&
    !/\d|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\b/.test(text) &&
    !/\b(?:already|again|twice|asked|said)\b/.test(text) &&
    !/\b(?:wrong|mine|yours|backwards|actually|isn't|wasn't|is not|was not|that's not)\b/.test(text) &&
    !teasedAsAI(said)
  );
}

/**
 * What the cohost is told when the creator brings their own life into a game (LIFE in HEARD_JUDGE,
 * cohost/laughs.ts). In the podcast this is measured against, one sandwich ingredient becomes 106 s
 * of talk in six hops; he brought something from outside the game 11 times in 15 sessions and none got
 * a question back ("No, that's my son in the background." "Ah, gotcha. Let's get back to it then.",
 * 2026-11-24T21-09-53 t=181.5). The game is held meanwhile (Game.pause): its own next cue was what
 * pulled the talk back.
 *
 * (Until 2026-11-25 its second way in was what it "would say from the couch": a couch is a body, which
 * the creator decided it does not have. It takes a view from watching people, as its persona does, and
 * not agreement alone: in test game who-gemini-replay, t=102 to 117, its three answers to his fries were
 * agreement and nothing more, and one gave it a nose. That game's cue never reached it, as each answer
 * had begun before the verdict came: those lines are what it does unprompted.)
 *
 * (Second judging of 2026-11-25, rank 14: in the same game it gave health advice its character hates,
 * "Moderation is probably a good idea here, dude." (t=102.1), and said one idea three times. A line at a
 * time now, never advice; and on a voice that hears the room it is kept for its next lines in the
 * stretch when it came too late for the first: see `life` in handleLiveSocket.)
 */
export const LIFE_CUE = 'They have just let you into their day. Answer it the way you are, a line at a time: your own take on it, from watching people, or one small question about it. Never advice, and never agreement for its own sake. The game waits.';
/**
 * What it is told when they ask about the cohost itself (ASKED in HEARD_JUDGE, 2026-11-25). Asked
 * "What were you even doing last night?" in test game auction-gemini-scripted (t=102.2), it was judged
 * their own life and given LIFE_CUE, and asked him about the cartoons it had just said it watched, with
 * its opening bid. In the reference Shorts the one asked answers and the talk goes on from there. The
 * game is not held for it: one line answers it.
 */
export const ASKED_CUE = 'They asked about you. Answer in one plain line from your own small life, a different small thing from last time; then, if it fits, ask them the same back. Never a question about your own answer.';
/** How long the game is held for it at the most. The game itself lets go sooner, at four seconds of quiet. */
export const LIFE_PAUSE_MS = 25_000;
/** A slip pointed at twice inside this long is one catch: their sentence comes from the producer's ears and again as the service wrote it down. */
const SAME_MOMENT_MS = 5000;
/** How long a word in the cohost's ear about the line just said is worth having: after that it is about nothing. */
const ABOUT_THAT_LINE_MS = 12_000;
/** On a voice that hears the room, how long it is given to answer by itself before it is asked to (see createEar). */
const ASKED_IF_SILENT_MS = 1200;
/**
 * A small sound of the cohost's under their talk goes into its track of the recording under a number
 * of its own, from this one up (the reader's lines are under negative numbers, its replies count up
 * from one), and at this level: it is under their voice, not a line (rank 44 of 2026-11-25).
 */
export const MURMUR_REPLY_IDS = 1_000_000;
export const MURMUR_LEVEL = 0.6;
/** The sounds recorded for a voice that hears the room, as words (see scripts/make-murmurs.ts): what the cohost is told it said, and what its echo is. */
const MURMUR_HEARD_AS: Record<string, string> = { mm: 'Mm.', mhm: 'Mhm.', hm: 'Hm.', pff: 'Pff.', oh: 'Oh?', no: 'No!', ohh: 'Oh!', what: 'What?' };
/** Sound at a lower level, for the recording. */
export const quieter = (pcm: Buffer, level: number): Buffer => {
  const out = Buffer.alloc(pcm.length - (pcm.length % 2));
  for (let i = 0; i + 1 < pcm.length; i += 2) out.writeInt16LE(Math.round(pcm.readInt16LE(i) * level), i);
  return out;
};

/**
 * Whether a finished line of the creator's is a question put to the cohost, and not the game being
 * played: it ends in a question mark, the game took no move from it (a bid said with a rising voice, a
 * question about their own card), and it is not a call for the next item, which is said to the producer.
 * Such a question is answered before a game cue that is waiting to go (see Set.cue): in the Shorts
 * this is measured against, 72% of the questions one host asks the other are answered in the very
 * next turn, and in 7 of 123 turns the cohost's next line answered a producer cue and not him (study
 * of 2026-11-25).
 */
export function asksItSomething(said: string, is: { moved: boolean; play: boolean; forNext: boolean }): boolean {
  return /\?["')\]]*\s*$/.test(said.trim()) && !is.moved && !is.play && !is.forNext;
}
/** How long a cue waits for the answer to such a question to begin, at the most. */
const QUESTION_FIRST_MS = 5000;

/**
 * The real question a line of the cohost's ends on, put to the creator and about them, or null: four
 * words or more, with "you" in it. Not a number said back with a rising voice ("Six?") and not a
 * follow-up that means nothing without the line before it ("Wait, what kind?"). What they answer to
 * such a question is kept as something about them (see MemoryDesk.answered): the cohost asked 6 real
 * questions in 70 minutes, and nothing he answered was something it knew the next day (study of
 * 2026-11-25).
 *
 * Just after a thing has been settled on them (`settled`: sold to them, their card turned over), the
 * game deals a question about them and that thing, six words or fewer, and it often has no "you" in it
 * ("Ever had one?" "Ever been in one?"). There one of three words or more will do, unless it says a
 * number other than "one" (a price said back), is about the cohost itself, or is about what comes next
 * in the game ("Ready for the next one?" is not a question about them).
 */
export function asksThemSomething(line: string, settled = false): string | null {
  const last = line.trim().split(/(?<=[.!?])\s+/).at(-1)?.trim() ?? '';
  if (!/\?["')\]]*$/.test(last)) return null;
  const words = last.split(/\s+/).length;
  if (words >= 4 && /\byou(?:r|rs|'re|'ve|'d|'ll)?\b/i.test(last.replace(/[’`]/g, "'"))) return last;
  const price = /\$|\d|\b(?:two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|dollars?|bucks?)\b/i;
  if (settled && words >= 3 && !price.test(last) && !ASKS_ABOUT_SELF.test(last) && !/\bnext\b/i.test(last)) return last;
  return null;
}

/**
 * What has just been settled on them, by name: the thing sold to them, or the card on their head once
 * it is turned over. '' when nothing is. A question of the cohost's then is about them and that thing,
 * and what they answer is kept with it (see asksThemSomething and MemoryDesk.answered).
 */
export function settledOn(board: GameState | undefined): string {
  if (board?.format === 'blind-auction' && board.phase === 'sold' && board.lastResult?.winner === 'creator') return board.lastResult.item.name;
  if (board?.format === 'who-am-i' && board.phase === 'solved') return board.lastResult?.cards.creator?.name ?? '';
  return '';
}
/** How long after such a question a line of theirs is still the answer to it. */
const ANSWER_TO_IT_MS = 20_000;
/** How old a line of theirs that was funny has to be before bringing it back is a bit and not an echo, and how often one comes back. */
const BIT_AGES_MS = 45_000;
const BIT_COMES_BACK = 2;
/** A line in the stream's chat that the cohost was not shown is still worth bringing up for this long. */
const CHAT_LINE_KEEPS_MS = 3 * 60_000;

/**
 * How long the creator has to have been quiet before the cohost is put back on a line of theirs it
 * heard and did not answer (see leftHanging): three and a half seconds, and two and a half when the
 * line was a question or the game is waiting on the cohost's move. (Ten of the twenty silences over
 * three seconds in 859 s on Gemini Live were the cohost owing a line or a move: study of 2026-11-25.)
 */
export const hangingQuietMs = (said: string, moveOwed: boolean) => (moveOwed || expectsSpokenAnswer(said) ? 2500 : 3500);

/**
 * A word in the cohost's ear about how to take the line the creator has just said (they caught it
 * out; they let it into their day), for its answer to that line. It waits to go with the next thing
 * the cohost is shown or asked, and is taken back when its next line begins or after twelve seconds:
 * it is about the line just said and nothing later.
 *
 * The quick model's verdict comes after the cohost has been shown or has heard the line (`late`). If
 * its answer has begun by then, the answer is left alone, and the word is only kept when it is worth
 * having for the lines after it too (`stays`: their day).
 *
 * A voice that is shown their words (`chain`) has it with the sentence when it was known in time (the
 * words themselves said so, before the writer was asked). Late, an answer that has not begun to sound
 * is asked for again with this in front of it.
 *
 * A voice that hears the room can only be told something by being asked for a line. If no reply of
 * any kind has begun 1.2 s on, it is asked for the line itself, marked as one not to ask for on top of
 * an answer of its own, and not to keep either (see LiveCohost.note).
 */
export function createEar(to: {
  chain: () => boolean;
  /** LiveCohost.note. */
  note: (text: string, respond?: boolean, delayMs?: number, passes?: boolean | string, ifSilent?: boolean) => void;
  /** When the cohost last began a reply. */
  replyBeganAt: () => number;
  /** When it was last asked for a line or sent a typed line of theirs: whatever was waiting for it went with that. */
  askedAt: () => number;
  /** It is being asked for a line now. */
  asking: () => void;
  trace?: (what: string) => void;
}) {
  const held = new Map<string, { timers: NodeJS.Timeout[]; stays: boolean }>();
  const takeBack = (name: string) => {
    const word = held.get(name);
    if (!word) return;
    for (const timer of word.timers) clearTimeout(timer);
    held.delete(name);
    to.note('', false, 0, name);
  };
  return {
    /** `since`: from when a reply of the cohost's is an answer to that line (the last of their voice). */
    tell(text: string, name: string, since: number, late: boolean, stays: boolean) {
      takeBack(name);
      const begun = () => to.replyBeganAt() >= since;
      // (Its answer to this line is already being heard: a word about that answer is not left lying for the next one.)
      if (late && begun() && !stays) return;
      const drop = setTimeout(() => takeBack(name), ABOUT_THAT_LINE_MS);
      drop.unref?.();
      const word = { timers: [drop], stays };
      held.set(name, word);
      if (to.chain()) {
        if (late && !begun()) {
          to.asking();
          to.note(text, true);
        } else to.note(text, false, 0, name);
        return;
      }
      to.note(text, false, 0, name);
      const heldAt = Date.now();
      const ask = setTimeout(() => {
        // Answered, or asked something by the game or sent their typed line since: it went with that, or is not needed.
        if (held.get(name) !== word || begun() || to.askedAt() >= heldAt) return;
        to.note('', false, 0, name);
        to.asking();
        to.trace?.(`nothing came back in ${ASKED_IF_SILENT_MS} ms: asking for the line (${name})`);
        // (For that answer only: if it turns out to be answering them already, this is dropped.)
        to.note(text, true, 0, true, true);
      }, ASKED_IF_SILENT_MS);
      ask.unref?.();
      word.timers.push(ask);
    },
    /**
     * Its next line has begun: it has the word by now, or the word came too late for it. (What is worth
     * having for the lines after stays with a voice that is shown their words, to go with their next sentence.)
     */
    lineBegan() {
      for (const [name, word] of held) if (!to.chain() || !word.stays) takeBack(name);
    },
    /** A word still held under this name is no longer true of the line (the quick model has read it as something else): taken back. */
    forget(name: string) {
      takeBack(name);
    },
  };
}

// (Two things the quick model says about a line of the creator's are a game's to act on, and only a
// game's: a boast about how the game will go, which the game knows when it has failed, and a line that
// was funny, the bit of this game to bring back later. Both go to Game.onJudged. A game that returns
// true for a boast has taken it, and the session then tells the cohost nothing about it.)

// Ceilings on a live session. The voice service bills by the minute, so a session
// that is forgotten, or opened by something that should not have, cannot run on. (How long one may
// run, and when it is ended for being idle or costly, is its lifespan: see lifespan.ts.)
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
 * What a session is built from that reaches beyond this process: the voice, the reader's recorded
 * lines, the producer's ears, the quick and careful models and the referee, and the game. A real
 * session takes the real ones. A unit test hands in stand-ins (a game that gives it the set to drive
 * by hand, a cohost that writes down what it is told), so the session's own wiring can run offline:
 * none of it had run before it was first played (three build stages of 2026-11-25 said so).
 */
export interface SessionParts {
  openCohost: typeof openCohost;
  createReader: typeof createReader;
  openEars: typeof openEars;
  createGame: typeof createGame;
  think: typeof think;
  thinkWell: typeof thinkWell;
  judgeBid: typeof judgeBid;
  /**
   * The quick model and the referee telling no answer apart from a no (see Judgement). The real ones go
   * with the real think and judgeBid only: a stand-in for those is never paired with a real model.
   */
  thinkOutcome?: typeof thinkOutcome;
  judgeBidOutcome?: typeof judgeBidOutcome;
  /** Every entry as it goes into the session's log. */
  onLog?: (entry: Record<string, unknown>) => void;
  /** The creative producer, for a session opened under a production (see production/director.ts). */
  createDirector?: typeof createDirector;
}

/**
 * One studio connection = one live session: the creator, the cohost and,
 * when a deck is chosen, the producer running a game between them.
 * Binary messages are audio, text messages are JSON.
 */
export async function handleLiveSocket(ws: WebSocket, url: URL, given: Partial<SessionParts> = {}): Promise<void> {
  const parts: SessionParts = { openCohost, createReader, openEars, createGame, think, thinkWell, judgeBid, ...(given.think ? {} : { thinkOutcome }), ...(given.judgeBid ? {} : { judgeBidOutcome }), ...given };
  // Everything that happens in the session is written to a log as it happens, one line each,
  // so a report like "it gave me a bid I didn't make" can be traced afterwards.
  const startedAt = Date.now();
  const logFile = path.join(projectsDir, '_live-logs', `${new Date(startedAt).toISOString().replace(/[:.]/g, '-')}.jsonl`);
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const logStream = fs.createWriteStream(logFile, { flags: 'a' }); // a stream keeps the lines in the order they happened
  logStream.on('error', () => undefined);
  /** Direction, participation, the creator's controls and the editorial ledger (see production/direction.ts). It reads every entry. */
  let directed: Direction | null = null;
  const log = (entry: Record<string, unknown>) => {
    parts.onLog?.(entry);
    directed?.observe(entry);
    return logStream.write(JSON.stringify({ t: Math.round((Date.now() - startedAt) / 100) / 10, ...entry }) + '\n');
  };
  let cohostSaid = '';
  const cohostLines: string[] = [];
  /** The example lines it was shown of its own voice when its instructions were last put together: their words (see traceShown). */
  let shownLines: string[] = [];
  /** When they let it into their day, on a voice that hears the room: the word about it goes in as its line ends (see `life`). 0 for none. */
  let lifeAfterLine = 0;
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
  /** Two more habits of its talk, each caught by a list kept in code: its online words and stand-in swears (counted once the persona is known), and the words that only make a thing bigger. */
  let slang: ReturnType<typeof createSlangCount> | null = null;
  /**
   * The stretch the slang count is for: the game, while one is being played, and with none (or once it
   * is over) SLANG_STRETCH_LINES of the cohost's lines. `from` is how many of its lines there were before
   * the stretch began, `told` whether it has been told in a way that stays (see quietly): once a stretch,
   * and not once more for every such line.
   */
  let slangStretch = { from: 0, playing: false, told: false };
  let linesSaid = 0; // the cohost's lines with words in them, this session
  const plainWords = createPlainWords();
  /** And a third, read from the logs of earlier sessions on this deck as the session starts: three words in a row it has worn out there (see cohost/worn.ts). */
  let worn: ReturnType<typeof createWorn> | null = null;
  /** The same runs, for a chain voice to leave out before a sentence is said (see LiveCohostOptions.wornBefore). */
  let wornRuns: ReadonlySet<string> = new Set();
  let chainVoice = false; // the cohost is a writer and a voice (see chain-voice.ts), not a voice that hears the room
  /**
   * Tell the cohost something about how it has been talking, without asking it for a line. In a game it
   * rides in with the next thing it is asked or shown (sent by itself there, a note can make Gemini
   * repeat a move or stop answering). With no game on there may never be a next cue, so it goes in at
   * once where the service can take it. Under a name, a newer one takes the place of one still waiting.
   */
  const quietly = (text: string, name: string) => {
    if (cohost?.remember && (!game || (game.state() as { phase?: string }).phase === 'finished')) cohost.remember(text);
    else cohost?.note(text, false, 0, name);
  };

  // If the session is being recorded, the same events (and the cohost's voice) also go into the project.
  const recording = new LiveRecording(url.searchParams.get('show') ? { captureGoesOn: captureStillRecording, ...(url.searchParams.get('segment') ? { segment: url.searchParams.get('segment')! } : {}) } : {});
  let currentReply = 0;
  /**
   * Words handed over while no reply was open, kept for the recording until the reply they belong to
   * starts. The chain voice of 24 Nov handed each reply's first sentence over before that reply's start
   * (2026-11-25T03-13-11, 41a022), and the record filed it under the reply before: every reply there
   * lacks its own first sentence and ends with the next one's ("…wins?Doctor's good, Joel, I'll give you
   * that." is reply 57's record; "Doctor's good" is heard as reply 58 begins). The chain has handed words
   * over with their first sound since 8b4e5b1, and Gemini and Grok hold words written before a reply's
   * first sound until its start, and drop them if no sound comes (see unsounded in gemini-live.ts and
   * grok-voice.ts): words that waited here for a later reply opened its record with what nobody heard.
   * This is the net for any voice that still sends words first. Words are never anyone's but the reply
   * whose start follows them. Only the record reads this: what was said (cohostSaid) is as it was.
   */
  let textBeforeStart = '';
  let deckUsed: Deck | null = null;
  // Automated tests ask for no memory. Their sessions are not shows: they are not cut by themselves
  // (unless a test of the cutting asks for it), and autopilot never posts them.
  const isTest = url.searchParams.get('memory') === 'off';
  const cutsItself = () => !isTest || env('YAPPED_PRODUCE_TESTS') === '1';
  let personaUsed: Persona | null = null;
  /** Which version of the persona this session runs, and what that version does differently (see cohost/revision.ts). */
  let personaVersion = 'v1';
  let personaFeatures: RevisionFeatures = {};
  // The creator has let the cohost see them (see SEES): when it last was shown a still, and how many.
  let sees = false;
  let sawAt = 0;
  let seen = 0;
  let standing: Standing | null = null; // what the cohost wanted and felt before this session (see cohost/character.ts)
  let creatorUsed = '';
  /** The production this session was opened under (`?brief=` or `?preset=`), or null for an ordinary one. See production/session.ts. */
  let production: SessionProduction | null = null;
  /**
   * This connection's id (its live log's name) and a count of what it has kept: every kept entry carries
   * `seq`, so a ledger line, a marker or an edit can point at exactly the event it rests on, as
   * `<connectionId>#<seq>`.
   */
  const connectionId = path.basename(logFile, '.jsonl');
  let keptSeq = 0;
  // The public program (OBS) is handed every event the studio is sent, and builds what it shows from an
  // allowlist of its own (see show/program.ts). Nothing of it can stop the session.
  // A show's segment is named, so the program only ever takes this session's own segment's scene.
  const toProgram = programTap(ws, connectionId, () => ({ personaId: personaUsed?.id ?? '', cohostName: personaUsed?.name ?? '', creatorName: creatorUsed }), undefined, url.searchParams.get('show') ? url.searchParams.get('segment') : null);
  // The same events tell the show (show=<id>&segment=<id>) when this segment is at a boundary, and the
  // show's state comes back the same way (see show/show-link.ts). Its participation and mutes arrive as the
  // studio's own commands would, through the same handler.
  // Where the show stands reaches the studio as one state from two owners: the show says which segment and
  // scene it is (show/show-link.ts), this connection's direction says how the cohost takes part, the mutes
  // and the hold (production/direction.ts). Each sends the whole state with its own part brought up to
  // date, and a state that says nothing new is not sent again.
  let showNow: ShowState | null = null;
  let showSent = '';
  const sendShow = (state: ShowState) => {
    // Once the show has moved on to another segment, this connection's direction no longer speaks for it.
    const ours = showNow ? showNow.segmentId === url.searchParams.get('segment') : true;
    const merged: ShowState = showNow && (!directed || !ours) ? showNow : showNow ? { ...state, showId: showNow.showId, segmentId: showNow.segmentId, segmentIndex: showNow.segmentIndex, startedAt: showNow.startedAt, scene: showNow.scene, itemId: showNow.itemId } : state;
    const said = JSON.stringify(merged);
    if (said === showSent) return;
    showSent = said;
    send({ type: 'show', state: merged });
  };
  const toShow = showTap(
    ws,
    url.searchParams,
    (state) => {
      showNow = state;
      // The show has moved on to another segment: a clip of this one has stopped, and its item is off.
      if (state.segmentId !== url.searchParams.get('segment')) {
        clipStopped('the show moved on to another part');
        itemOff();
      }
      sendShow(directed ? directed.state() : state);
    },
    undefined,
    (command) => ws.emit('message', Buffer.from(JSON.stringify(command)), false),
  );
  /** Log something that belongs in the recording too. */
  const keep = (entry: Record<string, unknown>) => {
    const stamped = { ...entry, seq: ++keptSeq };
    log(stamped);
    recording.note(stamped);
  };

  /**
   * A part of a stream (see cohost/stream-setup.ts and live/watching.ts). The item that is on is kept
   * here, as the cohost was told it: a voice that was busy, or that was opened again, never loses it,
   * and every pause of a clip is the cohost's way in. While a clip plays the cohost hears silence (the
   * clip's sound in the mic would be answered as if they had said it), what it starts saying is held
   * back, chat waits for the pause, and the clip's stretch is marked for the edit to leave out, without
   * ever fighting the creator's own Leave out marks.
   */
  const watch = createWatching({ listen: env('YAPPED_WATCH_LISTEN') === 'on' });
  let itemBrief: ItemBrief | null = null;
  /** Its words did not reach the cohost (the voice was mid-line for too long): the next pause carries all of it. */
  let itemUntold = false;
  /** The item open talk has already offered as a thread (see openTalk). */
  let itemOffered = '';
  /** When the clip now playing began, and what reached this session from the chat while it did. */
  let clipFrom = 0;
  let pickedHeld: { who: string; text: string } | null = null;
  let giftsHeld: string[] = [];
  /** Money sent while it played beyond the newest GIFTS_KEPT, counted only. */
  let giftsMore = 0;
  /** A pause waits a moment before it is the cohost's way in (play again at once and it never was), and one cue is asked for every few seconds at most. */
  let pauseTimer: NodeJS.Timeout | undefined;
  let pauseCueAt = 0;
  /** A reply that began while a clip played: never played, recorded or shown (see send). */
  let clipWithheld: number | null = null;
  /** One of its own leave-out marks, through the creator's own mark path (production/direction.ts). */
  // (When its own stretch began. Its start may be stamped after a time the studio's clock gave, which can
  // run ahead of this one: its end is never stamped before it, or the edit, which pairs marks by time,
  // would read the end first and leave out the rest of the recording.)
  let ownStartAt = 0;
  const ownMark = (kind: 'exclude-start' | 'exclude-end', atEpochMs = Date.now()) => {
    const at = kind === 'exclude-start' ? atEpochMs : Math.max(atEpochMs, ownStartAt + 1);
    if (kind === 'exclude-start') ownStartAt = at;
    directed?.command({ type: 'mark', kind, atEpochMs: at, note: `clip playing: ${itemBrief?.title ?? 'a clip'}`.slice(0, 200) });
  };
  /**
   * The clip stopped, for whatever reason: its own interval, if one is open, is closed (at `atEpochMs`
   * when the clip is known to have stopped earlier than now). What waited for its pause (money, a line
   * Joel picked) is handed over now when no pause will come, unless the session itself is closing.
   */
  const clipStopped = (why: string, opts: { atEpochMs?: number; closing?: boolean } = {}) => {
    clearTimeout(pauseTimer);
    pauseTimer = undefined;
    if (watch.onStopped() === 'close') {
      ownMark('exclude-end', opts.atEpochMs ?? Date.now());
      log({ type: 'trace', what: `the clip's leave-out stretch was closed: ${why}` });
    }
    if (!opts.closing) releaseHeld();
  };
  /** Money and a picked line that waited for a pause that is not coming: told now, the way a pause that may not ask would. */
  const releaseHeld = () => {
    for (const gift of giftLines()) cohost?.note(gift, !game);
    if (pickedHeld) {
      const held = pickedHeld;
      pickedHeld = null;
      pickChat(held.who, held.text);
    }
  };
  /** The money sent while it played, for the cue: the newest few by name, the rest counted. Emptied. */
  const giftLines = () => {
    const lines = [...(giftsMore ? [`${giftsMore} more ${giftsMore === 1 ? 'person' : 'people'} in the chat sent money while it played: thank them all together, in passing.`] : []), ...giftsHeld];
    giftsHeld = [];
    giftsMore = 0;
    return lines;
  };
  /** The item's span, in the session's events and its recording: for chapters, captions and later clipping. */
  const itemKept = (brief: ItemBrief, state: 'on' | 'off') => keep({ type: 'item', id: brief.id, kind: brief.kind, title: brief.title, source: brief.source, state });
  const itemOff = () => {
    if (!itemBrief) return;
    itemKept(itemBrief, 'off');
    itemBrief = null;
    itemUntold = false;
  };
  const cohostName = () => personaUsed?.name ?? 'The cohost';
  const itemAbandoned = (id: string) => {
    if (ended || itemBrief?.id !== id) return;
    // It rides in with the next thing the cohost is asked, as a named note (a newer item takes its place).
    // Only a clip has a pause to come, which then carries the whole item itself.
    cohost?.note(contextBlock('item', itemText(itemBrief)), false, 0, 'item');
    const clip = itemBrief.kind === 'video';
    itemUntold = clip;
    log({ type: 'trace', what: `the voice could not take the item "${itemBrief.title.slice(0, 60)}" (it was mid-line for too long): it rides in with the next cue${clip ? ', and whole at the next pause' : ''}` });
    send({ type: 'producer', text: `${cohostName()} was not told about this item yet: it was mid-line. It will be told ${clip ? 'at the next pause' : 'with the next thing it is asked'}.` });
  };
  /**
   * Tell the cohost about the item now: into its mind at once where the voice can take that (the same
   * rule as `quietly`), else as a named note, so a newer item takes the place of one still waiting.
   */
  const tellItem = (brief: ItemBrief) => {
    const text = contextBlock('item', itemText(brief));
    if (!cohost) return void (itemUntold = true);
    if (cohost.remember && (!game || (game.state() as { phase?: string }).phase === 'finished')) cohost.remember(text, () => itemAbandoned(brief.id));
    else cohost.note(text, false, 0, 'item');
  };
  /** The show put an item on, or took it off (`item: null`). Anything that is not an item is ignored. */
  const itemCommand = (raw: unknown) => {
    if (raw === null) {
      // (Taken off: the show has none on in this segment now.)
      if (!itemBrief) return;
      clipStopped('the item was taken off');
      itemOff();
      return;
    }
    const brief = readBrief(raw);
    if (!brief) return void log({ type: 'trace', what: 'an item command that is not an item was ignored' });
    // (Told again what it already has: the item it was opened on, as the show attaches the connection.)
    if (itemBrief?.id === brief.id) return void (itemBrief = brief);
    if (itemBrief) clipStopped('another item went on');
    itemOff();
    itemBrief = brief;
    itemKept(brief, 'on');
    tellItem(brief);
  };
  /** The clip was paused (or ended): the pause is the cohost's way in, with what it missed. */
  const clipPaused = (atSec: number | undefined) => {
    const fromChat = chatUnread && chatUnread.at >= clipFrom ? { who: chatUnread.who, text: chatUnread.text } : null;
    const chat = pickedHeld ?? fromChat;
    const gifts = giftLines();
    const mayStart = !directed || directed.mayStartItself();
    if (itemBrief && mayStart) {
      cueAskedAt = pauseCueAt = Date.now();
      // (The whole item is in the cue: the note waiting with it, if any, is taken back.)
      if (itemUntold) cohost?.note('', false, 0, 'item');
      cohost?.note(pauseCue(itemBrief, { ...(atSec !== undefined ? { atSec } : {}), chat, untold: itemUntold, gifts }), true);
      log({ type: 'trace', what: `the clip was paused: the cohost is asked in${itemUntold ? ', told the whole item' : ''}${chat ? ', with a chat line' : ''}` });
      itemUntold = false;
      pickedHeld = null;
      if (chat === fromChat && fromChat) chatUnread = null;
      return;
    }
    // (It may not start a line now, muted, offstage or listening: it is still told what it missed.)
    if (itemBrief && itemUntold) {
      cohost?.note(contextBlock('item', itemText(itemBrief)), false, 0, 'item');
      itemUntold = false;
    }
    for (const gift of gifts) cohost?.note(gift, !game);
    if (pickedHeld) {
      const held = pickedHeld;
      pickedHeld = null;
      pickChat(held.who, held.text);
    }
  };
  /** The studio's word on the clip in the watch window. Anything that is not one is ignored. */
  const watchingCommand = (c: { on?: unknown; atSec?: unknown }) => {
    if (typeof c.on !== 'boolean') return;
    const was = watch.playing();
    const asked = watch.command({ on: c.on });
    if (asked === 'open') ownMark('exclude-start');
    else if (asked === 'close') ownMark('exclude-end');
    if (c.on) {
      // Playing again before the pause was taken: there was no pause.
      clearTimeout(pauseTimer);
      pauseTimer = undefined;
    }
    if (c.on && !was) {
      clipFrom = Date.now();
      log({ type: 'trace', what: `a clip is playing${watch.gated() ? ': the cohost hears silence until it stops' : ''}` });
    }
    if (!c.on && was) {
      const atSec = typeof c.atSec === 'number' && Number.isFinite(c.atSec) && c.atSec >= 0 ? c.atSec : undefined;
      const item = itemBrief?.id;
      const take = () => {
        pauseTimer = undefined;
        if (ended) return;
        // (Another item since: this pause is not that one's way in; what waited is handed over.)
        if (itemBrief?.id !== item) return releaseHeld();
        clipPaused(atSec);
      };
      clearTimeout(pauseTimer);
      pauseTimer = setTimeout(take, Math.max(PAUSE_SETTLES_MS, pauseCueAt + PAUSE_CUES_APART_MS - Date.now()));
    }
  };
  /** A chat line the creator picked from the desk for the two of them: never checked as a candidate again. */
  const pickChat = (who: string, text: string) => {
    const flags = [...new Set([...chatFlags(who), ...chatFlags(text)])];
    if (flags.length) {
      log({ type: 'trace', what: `a picked chat line was not handed over: ${flags.join(', ')}` });
      return void send({ type: 'producer', text: `That chat line was not handed to ${cohostName()}: it reads like ${flags.map((flag) => FLAG_WORDS[flag] ?? flag).join(' and ')}.` });
    }
    if (watch.playing()) return void (pickedHeld = { who, text });
    // (Mid-round a line asked for is a line cut into the game: it waits as an unread one, for a quiet moment.)
    if (game && (game.state() as { phase?: string }).phase !== 'finished') {
      chatUnread = { who, text, at: Date.now() };
      return void log({ type: 'trace', what: 'a picked chat line waits: a game is being played' });
    }
    cueAskedAt = Date.now();
    cohost?.note(`${creatorUsed || 'The creator'} picked this from the chat for you both: ${who} says "${text}". Answer it in one line.`, true);
  };
  // Looked at every second: a watch window that has gone quiet opens the gate again, and a clip that
  // plays on keeps the session from being taken for idle (the idle clock reads what is kept).
  const watchTicker = setInterval(() => {
    if (ended) return;
    if (watch.tick() === 'expired') {
      log({ type: 'trace', what: `no word from the watch window for ${WATCH_STALE_MS / 1000} s: the cohost hears the microphone again` });
      // (Stamped where it most likely stopped: one heartbeat after the last word, not 20 s later.)
      clipStopped('the watch window stopped saying a clip was playing', { atEpochMs: Math.min(Date.now(), watch.heardAt() + WATCH_HEARTBEAT_MS) });
    }
    if (watch.minuteBeat()) keep({ type: 'watching', beat: true });
  }, 1000);
  watchTicker.unref?.();

  /**
   * In a game where the cohost moves by speaking (see Game.onCohostSentence), each sentence it finishes
   * goes to the game as it is written down, which is well before the voice reaches it. A move made that
   * way is held like any move of its own, and goes on the board as the voice reaches the word that
   * makes it. One the game refuses was still heard by the creator, so the cohost is asked to put it right.
   */
  let sentencesTaken = 0; // how much of the line now being said has been given to the game
  let refusal = ''; // why a move said in this reply did not count, if one did not
  let corrected = false; // the reply before this one was asked for to put such a move right
  /**
   * @param over the line has been said to its end.
   * @param written all of it has been written and its voice is still arriving (see onWritten): its last
   * sentence is finished too, and is read for a move now, not when the turn ends. Where the board
   * shows the move is unchanged: as the voice reaches the word.
   */
  const spokenMoves = (over: boolean, written = false) => {
    if (!game?.onCohostSentence) return;
    // What the studio cut off was not heard: nothing more of that reply is a move.
    if (currentReply !== cutReply) {
      const { sentences, next } = finishedSentences(cohostSaid, sentencesTaken, over || written);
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
    // A reply that waited (behind the reader, or for a breath) and was muted meanwhile is never shown,
    // played or said (see Direction.withholds).
    if (directed?.withholds(event)) {
      if (event.type === 'cohost-start') {
        cohost?.interrupted(0);
        textBeforeStart = ''; // (the words of a reply never heard are not the next one's)
      }
      return;
    }
    // A reply that begins while a clip plays is withheld the same way (it would talk over the clip),
    // whatever of it arrives after the clip stops.
    // (A reply that begins with nothing playing is heard, whatever an earlier one left behind.)
    if (event.type === 'cohost-start' && !watch.gated()) clipWithheld = null;
    if (event.type === 'cohost-start' && watch.gated()) {
      clipWithheld = event.reply;
      cohost?.interrupted(0);
      textBeforeStart = '';
      keep({ type: 'held-back', reply: event.reply, why: 'clip playing' });
      return;
    }
    if (clipWithheld !== null && (event.type === 'cohost-text' || event.type === 'cohost-done')) {
      if (event.type === 'cohost-done') clipWithheld = null;
      return;
    }
    if (event.type === 'cohost-text') {
      cohostSaid += event.delta;
      // The chain hands its words over at their first sound (this runs in turn with the sound, see
      // afterReader), so where they begin in the reply is known: the recording keeps it, and the studio
      // shows them when that sound plays, not before (see heard.ts).
      const atMs = replyWords.words(event.delta);
      // (Before any reply has started, the words wait for the one they belong to: see textBeforeStart.)
      if (replyOpen) recording.replyText(currentReply, event.delta, chainVoice);
      else textBeforeStart += event.delta;
      if (chainVoice) event = { ...event, atMs: Math.round(atMs) };
      spokenMoves(false);
    } else if (event.type === 'cohost-done') {
      // Words with no reply around them that end with no sound: nothing was heard, so nothing is recorded.
      if (!replyOpen && textBeforeStart) {
        log({ type: 'trace', what: `words handed over outside a reply, with none started for them, not recorded: "${textBeforeStart.trim().slice(0, 80)}"` });
        textBeforeStart = '';
      }
      spokenMoves(true); // whatever it said last, with or without a full stop
      sentencesTaken = 0;
      replyOpen = false;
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
      // All of its sound is in the recording now: a crash from here on leaves it whole there (see recoverLane).
      recording.replyDone(currentReply);
      // The line is over: whatever its move did is shown now. (Unless it is still sounding: a line that
      // waited behind the reader is handed over whole, and its board still goes up at its number.)
      if (heldForLine.length && Date.now() >= audibleUntil - 150) showHeld();
      // Of a line the creator talked over, only what was heard was said: the rest of it went into the
      // record, and from there into memory, as an argument it had made ("leads to a mental breakdown").
      // (The chain's words are kept whole sentence by whole sentence; a sentence cut part way is not said.)
      if (currentReply === cutReply && cutHeardMs !== null) {
        const total = replyAudioMs;
        // (Muted, the rest of its sound never went out, but it is counted: so the share heard is the share
        // of the words kept. Muted before any of it sounded, none of the words were said.)
        if (cutHeardMs < total - 250 || (mutedCut === currentReply && (cutHeardMs < total || total === 0))) {
          log({ type: 'trace', what: `cut off: "${cohostSaid.slice(0, 80)}" was written, ${Math.round(cutHeardMs)} of ${Math.round(total)} ms heard` });
          if (chainVoice) {
            const heard = replyWords.heard(cutHeardMs);
            if (heard.partial) log({ type: 'trace', what: `cut off part way through "${heard.partial.text.slice(0, 80)}": ${heard.partial.heardMs} of its ${heard.partial.ms} ms heard, so it is not taken as said` });
            cohostSaid = heard.text;
          } else cohostSaid = heardByShare(cohostSaid, total ? cutHeardMs / total : 0);
        }
      }
      cutHeardMs = null;
      // (Numbered like a kept entry, so the editorial ledger can point at the line it heard.)
      log({ type: 'cohost-said', text: cohostSaid, seq: ++keptSeq });
      desk?.cohostSaid(cohostSaid);
      // A line that slipped out of character has been heard already; the cohost is told before its next one.
      const slip = personaUsed ? slipIn(cohostSaid, personaUsed) : null;
      if (slip) {
        log({ type: 'slip', ...slip });
        cohost?.note(slipNote(slip.kind));
      }
      // After a game it gave its verdict three times over, word for word, to whatever the creator said;
      // once the game is over a note can go in without making it speak. And in a game, on a voice that
      // hears the room, it said its own sentence again: "I can't. I have one dollar." twice in 15 s
      // (auction-gemini-scripted t=141.1 and 155.8), "The bid's already at four." twice in 2.5 s
      // (auction-gemini-replay t=144.1 and 146.6), and the game's own check of that rode only on its sale
      // cues (second judging of 2026-11-25, rank 4). It is told quietly now, with whatever it is asked
      // next. (A writer has a guard of its own: a run it leans on is not voiced, see wornOut in
      // chain-voice.ts.) Its sentence is no longer quoted back to it, as it was until that judging: a
      // line quoted to it is a line it says.
      const again = saidAgain(cohostSaid, cohostLines);
      const gameOver = !game || (game.state() as { phase?: string }).phase === 'finished';
      if (again && ((gameOver && cohost?.remember) || !chainVoice)) {
        log({ type: 'trace', what: `it said "${again.slice(0, 60)}" again, or near enough: told it is spent` });
        quietly(SPENT, 'spent');
      }
      // Their day, on a voice that hears the room: the word about it goes in as this line ends, for its
      // next lines in the stretch (see `life`).
      if (lifeAfterLine) {
        const due = lifeAfterLine;
        lifeAfterLine = 0;
        if (!gameOver && Date.now() - due < LIFE_PAUSE_MS && cohost?.remember) {
          log({ type: 'trace', what: 'the word about their day goes in for its next lines, now that this one is over' });
          cohost.remember(LIFE_CUE);
        }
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
      if (!cohostSaid.trim() && !laughedInReply && answerOwed && unanswered && !unanswered.nudged && Date.now() - unanswered.at < 8000 && cueAskedAt < unanswered.at && !toProducer(unanswered.text)) {
        unanswered.nudged = true;
        log({ type: 'trace', what: `said nothing in answer to "${unanswered.text.slice(0, 80)}"; asking again` });
        cohost?.note(`They just said to you: "${unanswered.text.slice(0, 200)}". You gave them nothing back, and they are waiting. Answer it now, to their face, in one short sentence.`, true);
      }
      // "Nine." was heard as "Nein.", and the answer came in German. Whatever was said is said. Until
      // 2026-11-25 it was then asked to say it again in English; since then (rank 29 of that day's
      // judging, test game auction-gemini-replay t=42.2, a line in Spanish after "Okay if you say so.")
      // the line is logged and it is told quietly, with whatever comes next, so that there is no second
      // one: a line said twice, once translated, is the tell itself, and a line asked for on top of a
      // game can make it repeat a move. (The note names no language but the one it is to speak.)
      if (looksForeign(cohostSaid)) {
        log({ type: 'trace', foreign: true, what: `that line was not in English ("${cohostSaid.trim().slice(0, 80)}")${foreignAsked ? '' : ': told quietly, for its next lines'}` });
        if (!foreignAsked) {
          foreignAsked = true;
          if (chainVoice) cohost?.note(NOT_ENGLISH, false, 0, true);
          else quietly(NOT_ENGLISH, 'english');
        }
      } else if (cohostSaid.trim()) foreignAsked = false;
      // A friend says your name now and then. Every other line is a tic.
      if (creatorUsed && new RegExp(`\\b${creatorUsed}\\b`, 'i').test(cohostSaid) && (nameUses += 1) >= 2) {
        cohost?.note(`You have said ${creatorUsed}'s name ${nameUses} times already. That is enough for this game: do not say it again, just talk to them.`);
      }
      if (cohostSaid.trim()) {
        // In Who Am I the board keeps the count of questions, and nobody says it (see saysACount).
        if (deckUsed?.format === 'who-am-i' && saysACount(cohostSaid)) {
          log({ type: 'trace', what: `it said a count ("${cohostSaid.trim().slice(0, 60)}"): told that the board has it` });
          quietly(COUNT_SAID, 'count');
        }
        // An online word or a stand-in swear is about once a game (see createSlangCount). A writer gets
        // this for its next line only: anything else it is told stays in its conversation for good,
        // and this would be there once for every such line. (The trace said "its one" until 2026-11-25:
        // the note now goes from the second such line, the creator's decision, so it has had its share.)
        // (Counted by the stretch, and a note that stays is sent once in it: see slangStretch.)
        linesSaid += 1;
        const playing = !!game && (game.state() as { phase?: string }).phase !== 'finished';
        if (playing) slangStretch.playing = true;
        else if (slangStretch.playing || linesSaid - slangStretch.from > SLANG_STRETCH_LINES) {
          slang?.again();
          slangStretch = { from: linesSaid - 1, playing: false, told: false };
        }
        // On a clean (family) channel a swear of any kind is out, and it is told so at once.
        if (slang?.swore(cohostSaid)) {
          log({ type: 'trace', what: 'a swear word on a clean channel: told none at all' });
          if (chainVoice) cohost?.note(slang.cleanNote, false, 0, true);
          else quietly(slang.cleanNote, 'clean');
        }
        const had = slang?.said(cohostSaid) ?? 0;
        if (had && slang) {
          log({ type: 'trace', what: `a line with an online word or a stand-in swear in it, ${had} so far: told it has had its share` });
          const spent = playing ? slang.spent : slang.forNow;
          const stays = !playing && !!cohost?.remember; // quietly() puts it in for good
          if (chainVoice) cohost?.note(spent, false, 0, true);
          else if (!stays || !slangStretch.told) {
            slangStretch.told = stays;
            quietly(spent, 'slang');
          }
        }
        // And words that only make a thing bigger or surer (see hasBigWord). A voice that hears the room
        // is told after one such line, the chain after two (see createPlainWords).
        if (plainWords.said(cohostSaid, chainVoice ? 2 : 1)) {
          log({ type: 'trace', what: `${chainVoice ? 'two of its last six lines' : 'its line'} leaned on a big word: told to say it plain` });
          quietly(chainVoice ? PLAIN_FROM_HERE : PLAIN_AFTER_ONE, 'plain');
        }
        // And three words in a row it has said in two or more earlier sessions on this deck (see
        // cohost/worn.ts). The run is in the log, and not in what it is told.
        const stale = worn?.said(cohostSaid) ?? null;
        if (stale) {
          log({ type: 'trace', what: `it said "${stale}" as it has in earlier sessions: told to find new words` });
          if (chainVoice) cohost?.note(worn!.note(stale), false, 0, true);
          else quietly(worn!.note(stale), 'worn');
        }
        // And one of the example lines it was shown for this session, said back (see recited in
        // cohost/worn.ts; second judging of 2026-11-25, rank 1). It is told so without the line, and the
        // example is not shown to it again when its instructions are next put together.
        const example = recited(cohostSaid, shownLines);
        if (example) {
          log({ type: 'trace', what: `recited an example: "${example.slice(0, 80)}"` });
          retireExample(example);
          if (chainVoice) cohost?.note(RECITED, false, 0, true);
          else quietly(RECITED, 'recited');
        }
        // A real question of its own to them: what they answer is kept as something about them (see
        // theyAnswered). Its next line, with or without one, takes the place of this. (Just after a
        // thing was settled on them, the question is about them and that thing, and is kept with it.)
        const board = game?.state();
        const about = settledOn(board);
        const asked = asksThemSomething(cohostSaid, !!about);
        itAsked = asked && !(board && board.phase !== 'finished' && waitsOnThem(board)) ? { text: asked, at: Date.now(), about } : null;
      }
      cohostSaid = '';
    } else if (event.type === 'cohost-start') {
      currentReply = event.reply;
      if (textBeforeStart) {
        recording.replyText(currentReply, textBeforeStart, chainVoice);
        textBeforeStart = '';
      }
      replyAudioMs = 0;
      replyWords.begin();
      replyOpen = true;
      replyStartedAt = Date.now();
      audibleFrom = audibleUntil = Date.now();
      replyLoudMs = 0;
      laughedInReply = false;
      voicedSinceItsLine = 0; // whatever they said before this, this is its answer
      // A word in its ear about the line they just said was for this answer (see createEar).
      ear.lineBegan();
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
      // (Only what both of them can see: never a card still on somebody's head.)
      desk?.onTable(namesOnTable(entry as Parameters<typeof namesOnTable>[0]));
    } else if (event.type === 'reader') keep({ type: 'reader', text: event.text, ms: Math.round(event.audio.length * 0.75 / (LIVE_SAMPLE_RATE * 2) * 1000), ...(event.line ? { line: event.line } : {}) });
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
    toProgram(event);
    toShow(event);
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
  // (Weak: a board held for a line that is then taken back is never shown, and its entry must not stay
  // behind for the rest of a show that runs for hours.)
  const heldEntry = new WeakMap<LiveEvent, ReturnType<Game['logEntry']>>();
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
  /** How much of the cohost's voice has arrived and is waiting in heldOutput (behind the reader, or a beat), in ms: it sounds after the wait. */
  let queuedAudioMs = 0;
  /**
   * The creator has just taken a shot at the cohost: its answer is held back until then (see cohost/dig.ts).
   * Only an answer that has not begun to sound is held: a gap in the middle of a line is a fault, not a pause.
   */
  let beatUntil = 0;
  let deliveredAt = 0; // when the cohost's voice last went out to the studio
  const shoulder = createColdShoulder();
  const boasts = createBoasts();
  /**
   * They have staked themselves on something about this game: the patterns in cohost/chemistry.ts say
   * so (`sure` false), or the quick model does (BOAST in HEARD_JUDGE). A game that knows when a boast
   * has failed (they lose the thing they fought for, pay too much, the board is plainly the cohost's)
   * takes it, and gives their words back at that moment itself. Where the game does not, the cohost is
   * told to hold on to it, one a game: left to remember three in fifteen sessions it gave none back
   * (study of 2026-11-25).
   */
  let boastAt = 0;
  const boastHeard = (said: string, sure: boolean) => {
    const now = Date.now();
    // (The same sentence comes from the patterns and again from the quick model, and from two sets of ears.)
    if (ended || !game || (game.state() as { phase?: string }).phase === 'finished' || now - boastAt < SAME_MOMENT_MS) return;
    if (game.onJudged?.(said, 'boast', now) === true) {
      boastAt = now;
      return void log({ type: 'trace', verdict: 'boast', what: `they staked themselves on something ("${said.slice(0, 60)}"): the game holds it, to give back if it fails` });
    }
    const note = boasts.heard(said, sure);
    if (!note) return;
    boastAt = now;
    log({ type: 'trace', verdict: 'boast', what: `they staked themselves on something ("${said.slice(0, 60)}"): the cohost is told to hold on to it` });
    cohost?.note(note, false, 0, 'boast');
  };
  /** The first line of theirs in this session that the quick model found funny: a bit that can come back when the talk has gone quiet (see openTalk). */
  let sessionBit: { text: string; at: number; back: number; lines: number } | null = null; // (`lines`: the cohost's lines said by then, see bitReady)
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
  /** From when a reply of the cohost's is an answer to the line just heard: after the last of their voice, or from now for a line that was typed (or said under the cohost's own). */
  const answersFrom = () => (Date.now() - theirVoiceAt < 6000 ? theirVoiceAt : Date.now());
  let textSentAt = 0; // when a typed line of theirs last went to the cohost (whatever was waiting for it went with it)
  /** How to take the line they have just said, put in front of the cohost for its answer to it (see createEar). */
  const ear = createEar({
    chain: () => chainVoice,
    note: (...told) => (ended ? undefined : cohost?.note(...told)),
    replyBeganAt: () => replyStartedAt,
    askedAt: () => Math.max(cueAskedAt, textSentAt),
    asking: () => (cueAskedAt = Date.now()),
    trace: (what) => log({ type: 'trace', what }),
  });
  /**
   * They have pointed at something the cohost got wrong (see caughtAt and caughtCue in cohost/dig.ts).
   * It is told to own it, with where the game truly stands, and the second time for the same kind of
   * slip that it is a joke between the two of them by now. `slip` is what the words themselves say was
   * caught, or null when only the quick model saw it.
   */
  let caughtLast = 0;
  const caughtBefore = new Set<Caught>();
  const caught = (said: string, slip: Caught | null, since: number, late: boolean) => {
    const now = Date.now();
    // (The same sentence comes twice, from the producer's ears and as the service wrote it down.)
    if (ended || now - caughtLast < SAME_MOMENT_MS) return;
    // A jab at how it plays that only the quick model took for a catch is a shot, and gets the roast, not
    // an apology (see jabNotCatch; second judging of 2026-11-25, rank 8). And a tease about being an AI
    // keeps the word it already has (see aiTeased).
    if (!slip && teasedAsAI(said)) return void log({ type: 'trace', verdict: 'caught', what: `judged caught ("${said.slice(0, 60)}"), but it is a tease about being an AI: answered as one` });
    const board = game?.state();
    // While a card is on a head, whether an answer about it was right is the game's to rule, from the
    // checked answers: told to own a "wrong fact" there, the cohost would take back an answer that was
    // true. So only a slip the words themselves name (a question asked twice, a mishearing) counts.
    // (Before the jab test below: his correction of one of its answers is the game's, not a shot. Review
    // of 2026-11-25.)
    if (!slip && board?.format === 'who-am-i' && board.phase === 'asking') {
      return void log({ type: 'trace', verdict: 'caught', what: `judged caught ("${said.slice(0, 60)}"), with a card on a head: left to the game's own ruling` });
    }
    if (!slip && jabNotCatch(said)) {
      log({ type: 'trace', verdict: 'caught', what: `judged caught ("${said.slice(0, 60)}"), but it names no slip and is aimed at it: a shot` });
      return holdFor(shoulder.shot(now, false), said, since, late);
    }
    caughtLast = now;
    const twice = !!slip && caughtBefore.has(slip);
    if (slip) caughtBefore.add(slip);
    const playing = !!game && board?.phase !== 'finished';
    const told = playing ? (game!.whereItStands?.() ?? stateInAClause(board)).trim() : '';
    const where = told ? `${told[0]!.toUpperCase()}${told.slice(1).replace(/[.!?]*$/, '.')}` : '';
    log({ type: 'trace', verdict: 'caught', what: `they caught the cohost out ("${said.slice(0, 60)}"${slip ? `: ${slip}` : ''}${twice ? ', for the second time' : ''}): told to own it${slip ? '' : ' if it really slipped'}${where ? `, and that ${where}` : ''}` });
    ear.tell(caughtCue(where, twice, !!slip), 'caught', since, late, false);
  };
  /**
   * They have brought their own life into the session (LIFE in HEARD_JUDGE). In a game, the game is
   * held so that its next cue does not pull the talk back, and the cohost is told to stay on it (see
   * LIFE_CUE). The line is kept as something about them that is left open, for another day.
   */
  let lifeCuedAt = 0;
  const life = (said: string, since: number, heardAt: number) => {
    if (ended) return;
    // (A line the game took a move from is the game being played, whatever else is in it: the move was
    // taken from these words as they ended, or at their first pause a moment before.)
    if (creatorMovedAt >= heardAt - 1500) return void log({ type: 'trace', verdict: 'life', what: `judged their own life ("${said.slice(0, 60)}"), but the game took a move from it: nothing is held` });
    const playing = !!game && (game.state() as { phase?: string }).phase !== 'finished';
    log({ type: 'trace', verdict: 'life', what: `they brought their own life in ("${said.slice(0, 60)}")${playing ? `: the game waits, ${LIFE_PAUSE_MS / 1000} s at most` : ''}` });
    desk?.lifeSaid(said);
    // With no game on there is nothing to hold, and staying on it is simply how the cohost talks.
    if (!playing) return;
    game!.pause?.(LIFE_PAUSE_MS);
    // (The game is held again for every line of it; the cohost is told once for the stretch.)
    if (Date.now() - lifeCuedAt < LIFE_PAUSE_MS) return;
    lifeCuedAt = Date.now();
    ear.tell(LIFE_CUE, 'life', since, true, true);
    // A voice that hears the room answers them by itself, mostly before this verdict is in, and the word
    // held for it goes only with something it is asked, which it is not while the game waits: Gemini Live
    // had never once been given this (second judging of 2026-11-25, rank 14; who-gemini-replay t=100.7,
    // "the reaction it was to be asked for is dropped", then three lines of filler and health advice).
    // So it also goes in as its next line ends, as something it keeps, for the rest of the stretch.
    if (!chainVoice && cohost?.remember) lifeAfterLine = Date.now();
  };
  /**
   * They have asked about the cohost itself (ASKED in HEARD_JUDGE, 2026-11-25). Nothing is held and
   * nothing is kept about them: it is not their life. The word in its ear is for its answer to this
   * line only (`stays` false). In test game auction-gemini-scripted (t=102.2 to 111.1) the verdict came
   * after its answer had begun, and the word about their day that was kept then rode in with the next
   * item's cue: it asked about its own cartoons in the same breath as its opening bid.
   */
  const askedAbout = (said: string, since: number, heardAt: number) => {
    if (ended) return;
    if (creatorMovedAt >= heardAt - 1500) return void log({ type: 'trace', verdict: 'asked', what: `judged a question about the cohost ("${said.slice(0, 60)}"), but the game took a move from it: nothing is said about it` });
    log({ type: 'trace', verdict: 'asked', what: `they asked about the cohost itself ("${said.slice(0, 60)}"): it answers from its own life, and the game is not held` });
    ear.tell(ASKED_CUE, 'about-it', since, true, false);
  };
  /**
   * They teased it about being an AI (see teasedAsAI and AI_TEASED in cohost/dig.ts): the shared joke,
   * teased back or laughed at, never roasted (the creator's decision). Until the second judging of
   * 2026-11-25 (rank 3) such a line was only logged, and nothing reached the voice. It is known from the
   * words, so the word goes in at once, with what is true of its own board; their day, read by the quick
   * model a moment later, takes its place (see tookAShot).
   */
  let lastTease = { at: 0, said: '' };
  const aiTeased = (said: string, since: number) => {
    const now = Date.now();
    // (The same sentence comes twice, from the producer's ears and as the service wrote it down.)
    if (ended || (now - lastTease.at < SAME_MOMENT_MS && sameWords(said, lastTease.said))) return;
    lastTease = { at: now, said };
    const fact = ((game as (Game & BoardFacts) | null)?.ownBoard?.() ?? '').trim() || ownBoard(game?.state());
    log({ type: 'trace', what: `teased about being an AI ("${said.slice(0, 60)}"): told to tease back or laugh at itself${fact ? `, and that ${fact}` : ''}` });
    ear.tell(`${AI_TEASED}${fact ? ` If the game comes up, this is what is true: ${fact.replace(/[.!?]*$/, '.')}` : ''}`, 'ai-tease', since, false, false);
  };
  /** Whether the cohost's next line is to carry a move: a bid to answer, or its own question about its card. */
  const moveDueNow = () => {
    const state = game?.state();
    return game?.expectsCohostMove?.() === true || (state?.format === 'who-am-i' && state.phase === 'asking' && state.guesser === 'cohost');
  };
  const tookAShot = (said: string, whole = false) => {
    if (whole) latestHumanWords = said;
    // What they point at that the cohost got wrong is not a shot at it. Said in so many words, it is
    // known here and now, before a cohost that reads their words is shown them. (A shot the patterns
    // are sure of comes first: a real insult taken for a catch would get an apology.)
    const slip = whole && !ended && !isDig(said) ? caughtAt(said) : null;
    if (slip) return caught(said, slip, answersFrom(), false);
    // A whole sentence the patterns pass is put to the quick model: most shots use none of their words.
    // (And the same call says whether they were being funny, which is when it laughs: see cohost/laughs.ts.)
    // (Not a line that is the game being played: a question about their card, a name tried, their
    // answer to its question. See whoAmIPlay.)
    const board = game?.state();
    const play = board?.format === 'who-am-i' && deckUsed?.format === 'who-am-i' && whoAmIPlay(said, board, deckUsed.items);
    // A tease about being an AI is known from the words, a line of three words ("Okay, clanker.") as well
    // as a long one, which still goes to the quick model below for their day and for a laugh.
    const teased = whole && !ended && !play && teasedAsAI(said);
    if (teased) aiTeased(said, answersFrom());
    if (whole && !isDig(said) && !play && said.trim().split(/\s+/).length >= 4 && !ended) {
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
      const since = answersFrom();
      const window = jokeWindow();
      // Its answer is not let out until the verdict is in, or a laugh would land in the middle of it.
      const holdBy = Date.now() + 900;
      if (laughs.have && Date.now() - deliveredAt > 400 && Date.now() >= audibleUntil) beatUntil = Math.max(beatUntil, (verdictBy = holdBy));
      const decision = parts.think(HEARD_JUDGE, said.slice(0, 300))
        .then((reply) => {
          const verdict = verdictOf(reply, said);
          // The verdict is in: its answer is let go at once, unless something else is holding it.
          if (beatUntil === holdBy && verdictBy === holdBy) beatUntil = 0;
          if (ended || judged !== line) return;
          // Caught out, or let into their day: neither is a shot (see caught and life above).
          if (verdict === 'caught') return caught(said, null, since, true);
          // ("I'm having french fries right now. You can't eat." is a tease and a way in: their day wins.)
          if (verdict === 'life') {
            ear.forget('ai-tease');
            return life(said, since, line.at);
          }
          // (Nor a question about the cohost itself, which is not their life either: see askedAbout. A tease
          // put as a question, "how can you be an AI that...", keeps the word about the tease.)
          if (verdict === 'asked') return teased ? undefined : askedAbout(said, since, line.at);
          // (A boast is not a shot: "I guarantee I win the next one" was judged one, and got hurt feelings
          // back. It is held, to be given back when it fails: see boastHeard.)
          if (verdict === 'boast') return boastHeard(said, true);
          // Teased about being an AI is no shot, whatever the quick model called it (verdictOf reads it
          // as none): no beat, no roast, no reversal. It was told so from the words (see aiTeased).
          if (verdict === 'shot') return holdFor(shoulder.shot(Date.now(), false), said, since, true);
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
          // A finished funny line of theirs is a bit that can come back: the game's, if it keeps one
          // (see Game.onJudged), and the session's own first one, for when the talk has gone quiet.
          if (verdict === 'punchline') {
            game?.onJudged?.(said, 'punchline', line.at);
            sessionBit ??= { text: said.trim(), at: line.at, back: 0, lines: linesSaid };
          }
          const now = Date.now();
          if (now - line.at >= LAUGH_KEEPS_MS || doneAt >= line.at) return;
          const alone = window && verdict === 'punchline' && samePunchline(key, said);
          const sounding = now - deliveredAt < 400 || now < audibleUntil;
          const laugh = sounding || (!alone && Math.random() >= LAUGH_CHANCE) ? null : laughs.choose(now);
          log({ type: 'trace', verdict, what: `they were being funny ("${said.slice(0, 60)}"): ${laugh ? (alone ? 'the laugh can answer on its own' : 'a laugh goes in front of its answer') : sounding ? 'its answer has begun, so no laugh' : 'no laugh available or selected'}${laugh || teased ? '' : moveDueNow() ? '; its next line owes a move, so it is not told to play along' : '; its answer is told to play along'}` });
          if (laugh) laughDue = {
            pcm: laugh, until: line.at + LAUGH_KEEPS_MS,
            ...(alone ? { punchline: { ...line, window } } : {}),
          };
          // With no laugh to answer it, its line is told it was a joke, to take one step further (see
          // JOKE_HEARD in cohost/laughs.ts; second judging of 2026-11-25, rank 7). Not a tease about being
          // an AI, which has its own word. (Once its answer to the joke is sounding, the ear leaves it be.)
          // Nor when its next line owes a move: "No game point" in front of the game's order to answer
          // a bid ("Seven, and I'm sealing it with a dead raccoon.") could leave the move out, as the
          // recorded laugh already refuses to (review of 2026-11-25).
          else if (!teased && !moveDueNow()) ear.tell(JOKE_HEARD, 'joke', since, true, false);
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
  /**
   * A shot was taken: its answer is held for a beat (a sure one, when nothing is sounding), and the word
   * about it goes in its ear for its answer to that line. `since` is from when a reply is that answer,
   * `late` whether the quick model's verdict came after the cohost was shown or heard the line.
   */
  const holdFor = (shot: Shot | null, said: string, since = answersFrom(), late = false) => {
    const now = Date.now();
    if (!shot) return;
    const sounding = now - deliveredAt < 400 || now < audibleUntil;
    // Only a shot the patterns are sure of is answered with silence (see createColdShoulder).
    log({
      type: 'trace',
      what: `a shot at the cohost ("${said.slice(0, 60)}"): ${!shot.beat ? 'only the quick model saw it, so no pause' : sounding ? 'its answer has already begun, so no pause' : `its answer is held ${shot.beat} ms`}`,
    });
    if (shot.beat && !sounding) beatUntil = Math.max(micLoudAt, now - 600) + shot.beat;
    // (The reversal has no move in it: never when the cohost's next line is to carry one, a bid to
    // answer or its own question about its card. Once a session, and never for its first sure insult:
    // see reversalAllowed in cohost/dig.ts.)
    const state = game?.state();
    const { note, reversed } = shotNote(shot, reversalAllowed({ roasted: sureRoasted, reversed: shotReversed }, moveDueNow()));
    if (reversed) {
      shotReversed = true;
      log({ type: 'trace', what: 'this shot gets the reversal, not the roast' });
    } else if (!shot.piledOn) {
      // (Traced since the review of 2026-11-25, for the scorecard's count of roasts beside reversals.)
      log({ type: 'trace', what: 'this shot gets the roast' });
      if (shot.sure) sureRoasted += 1;
    }
    // The roast stands on one true thing from the board (see ammoOnBoard; second judging of 2026-11-25,
    // rank 2), and the word is for its answer to that line, as a catch's is (see createEar). Until that
    // judging it was kept for twelve seconds and rode in with whatever it was asked next: on Gemini Live,
    // which had already answered the shot by itself, that was the next bid's cue, so the roast came a
    // turn late and glued to his number ("Four. Trusting one cable is stupid.", mystery-gemini-scripted
    // t=57.4). Told with their line (typed, or passed on to a voice that was talking over them), it goes
    // with it; told too late, it is let go.
    const ammo = reversed || shot.piledOn ? '' : ((game as (Game & BoardFacts) | null)?.ammoFor?.() ?? '').trim() || ammoOnBoard(state);
    if (ammo) log({ type: 'trace', what: `the true thing it is handed to hit back with: ${ammo}` });
    ear.tell(`${note}${ammo ? ` The true thing to hit them with: ${ammo.replace(/[.!?]*$/, '.')}` : ''}`, 'shot', since, late, false);
  };
  let shotReversed = false; // a shot has had the reversal in this session
  let sureRoasted = 0; // sure shots answered with the roast this session (see reversalAllowed)
  let pauseUntil = 0; // a reply that opens reluctant or hesitant is held until then (see cohost/timing.ts)
  const heldUntil = () => Math.max(readerUntil + READER_TAIL_MS, beatUntil, pauseUntil);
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
  const replyWords = new ReplyWords(); // its words, and how much of its sound had gone out before each (see heard.ts)
  let replyOpen = false; // a reply has begun and not yet ended (its words may still be arriving)
  let mutedCut = -1; // the reply the emergency mute stopped
  /**
   * The emergency mute: the reply now playing stops where it stands, as if the creator had talked over
   * it there. Only what was heard of it stays in the recording, the board and its memory. That includes
   * a reply that has begun and not yet been heard at all (its sound still on the way): none of it was
   * said. The studio stops what it has already been sent and reports, before the mute, how much it
   * played (see commandLine in studio/src/production/bus.ts); then the reply is cut already, and this
   * estimate is only for a studio that did not.
   */
  const stopReplyNow = () => {
    const now = Date.now();
    if (currentReply === cutReply || (!replyOpen && now >= audibleUntil)) return;
    const heardMs = Math.max(0, Math.min(replyAudioMs, now - audibleFrom));
    cutReply = currentReply;
    cutHeardMs = heardMs;
    mutedCut = currentReply;
    audibleUntil = Math.min(audibleUntil, now);
    recording.cut(currentReply, heardMs);
    cohost?.interrupted(heardMs);
    log({ type: 'trace', what: `muted: the reply was stopped ${Math.round(heardMs)} ms in` });
  };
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
  /**
   * Whether a line of theirs was said to the producer and not to the cohost: a request the game moves on
   * for now (see Game.takesRequest), or a plain call for the next one. ("Hurry up." or "Why is it taking
   * so long?" in Who Am I, or mid-bid, is said to the cohost, and it answers: review of 2026-11-27.)
   */
  function toProducer(said: string): boolean {
    return !!game && (game.takesRequest?.(said) === true || asksForNext(said, { plain: true }));
  }
  let ticker: NodeJS.Timeout | undefined;
  let creatorStartedAt = Date.now();
  let pace = 1;
  let readerUntil = 0; // the reader is speaking until then
  let micLoudAt = 0; // when the creator's mic last carried a voice
  // Whether any of the cohost's voice has been played in this connection: not muted, not while it was
  // offstage, a recorded laugh included. (What was billed is counted apart, in `used`.)
  let voiceHeard = false;
  const mic = micVoice(); // whether it does: speech above the room, not the room (see mic-voice.ts)
  let micLoudMs = 0;
  const trail = voiceTrail(); // where it did, for the last while: a short word's own stretch is looked up in it (see heardLocally)
  let voicedSinceItsLine = 0; // how long their voice has been on the mic since the cohost last began a line (see Set.creatorVoicedSinceItsLine)
  let theirVoiceAt = 0; // when the mic last carried a voice that was theirs: not the cohost's own line coming back in through a phone's speaker
  let creatorMovedAt = 0; // when the game last took a move from something they said
  let speechStartedAt = 0; // when the stretch of speech now on the mic began
  let stretchPeak = 0; // the loudest that stretch has been
  let serviceHeardAt = 0; // when the voice service last wrote down something the creator said
  let serviceSaid = ''; // and what it wrote
  let replyStartedAt = 0; // when the cohost last began a reply
  /** Account for and emit one contiguous block of cohost audio, including a recorded laugh when present. */
  function deliverReplyAudio(pcm: Buffer, laughTake?: Buffer): void {
    // Muted, or a reply nobody may hear: what was waiting to be played is not played, or recorded.
    if (directed && !directed.audible()) return;
    // (Nor one that began while a clip played.)
    if (clipWithheld !== null) return;
    if (currentReply !== cutReply) audibleUntil = Math.max(audibleUntil, Date.now()) + (pcm.length / (LIVE_SAMPLE_RATE * 2)) * 1000;
    for (let at = 0, size = Math.round(LIVE_SAMPLE_RATE / 50) * 2; at + size <= pcm.length; at += size) {
      let sum = 0;
      for (let i = at; i < at + size; i += 2) sum += (pcm.readInt16LE(i) / 32768) ** 2;
      if (Math.sqrt(sum / (size / 2)) > 0.01) replyLoudMs += 20;
    }
    recording.replyAudio(currentReply, pcm);
    replyWords.sound((pcm.length / (LIVE_SAMPLE_RATE * 2)) * 1000);
    deliveredAt = Date.now();
    if (ws.readyState === ws.OPEN) {
      ws.send(pcm);
      if (laughTake && currentReply !== cutReply) laughs.played(laughTake, deliveredAt);
    }
  }
  /** The last sentence the producer's own ears finished, and the start time it was filed under. */
  let lastEars = { at: 0, startedAt: 0 };
  /**
   * When the ears last finished a line of theirs that is a line: not a transcriber's scrap (see
   * onlyStockPhrase). What the open-talk clock takes for their answer: the "You." Whisper writes for a
   * chair scraping in an empty room set it going again (review of 2026-11-25).
   */
  let earsLineAt = 0;
  /** When the ears last finished a sentence at all, taken for the creator's or not (see Set.earsBusy). */
  let earsFinalAt = 0;
  /** How loud the creator's own voice runs, in the speech band: learnt as they talk, and slow to forget. */
  let voiceLevel = mic.voiceLevel();
  /** The quietest sound that counts as the creator's voice (see MicVoice.voiceAt). */
  const voiceAt = () => mic.voiceAt();
  /**
   * Note whether this stretch of mic audio has a voice in it: speech clearly above the room for a tenth
   * of a second. Returns its level in the speech band. (A fan's rumble used to read as talk: see mic-voice.ts.)
   */
  const hearMic = (pcm: Buffer): number => {
    const heard = mic.hear(pcm);
    if (!heard) return 0;
    const { level, ms } = heard;
    voiceLevel = mic.voiceLevel();
    if (!heard.loud) {
      micLoudMs = 0;
      return level;
    }
    micLoudMs += ms;
    trail.voiced(Date.now() - ms, Date.now());
    if (micLoudMs >= 100) {
      // A new stretch of speech starts after a real pause, not after a breath.
      if (Date.now() - micLoudAt > 700) {
        speechStartedAt = Date.now() - micLoudMs;
        stretchPeak = 0;
      }
      micLoudAt = Date.now();
      // Talk the cohost has not answered yet: the game learns that they spoke from the ears' final
      // reading, 1.1 to 1.5 s after their last sound, and the reader came in on, or within 1.2 s of,
      // talk aimed at the cohost 8 times in 46 (study of 2026-11-25). The microphone knows at once.
      // (Not what it carries while the cohost's own line is sounding, unless the studio has said they
      // are talking over it: through a phone's speaker that is the cohost's voice, not theirs.)
      if (micLoudAt >= audibleUntil + 250 || talkedOverAt >= audibleFrom) {
        voicedSinceItsLine += voicedStep(micLoudMs, ms);
        theirVoiceAt = micLoudAt;
      }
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
  let foreignAsked = false; // the last line was in another language and it has been told so: once is enough until an English one
  const wordsOf = (line: string) => (line.toLowerCase().match(/[a-z0-9']+/g) ?? []).map((word) => (/^\d+$/.test(word) ? numberInWords(Number(word)) : word));
  /** Whether a scrap heard on the microphone is the cohost's own voice coming back in (see heardLocally). */
  const isEcho = (said: string, began: number) => {
    const itsWords = new Set(wordsOf(cohostSaid.trim() || (cohostLines.at(-1) ?? '')));
    // Its small sound under their talk (see murmurAtBreath), come back in through a phone's speaker: a
    // scrap of its words, begun while it played. (A scrap's start is reckoned at a second before its
    // final reading, so up to a second before the sound began is allowed for.)
    const murmur = murmurPlayed;
    if (murmur && began >= murmur.from - 1000 && began <= murmur.until && said.trim().split(/\s+/).length <= 3 && wordsOf(said).every((word) => murmur.words.has(word))) return true;
    const inReply = began >= audibleFrom - 300 && began <= audibleUntil + 400 && talkedOverAt < audibleFrom;
    if (!inReply || said.trim().split(/\s+/).length > 3) return false;
    // In Who Am I with the card on the cohost's head, a "Yeah." begun as its line ends is their answer
    // to its question, not its voice coming back in: its lines there are questions and guesses, never a
    // bare yes, and the yes is the move the game is waiting for (see whoAmIPlay). (Played together, its
    // lines answer theirs as well, so there the test stands.)
    const board = game?.state();
    if (board?.format === 'who-am-i' && board.guesser === 'cohost' && deckUsed?.format === 'who-am-i' && whoAmIPlay(said, board, deckUsed.items)) return false;
    if (!(STOCK_PHRASE.test(said) || /^(sure|yeah|yep|right|what|oh|mm+|hm+)[.!?]*$/i.test(said) || wordsOf(said).every((word) => itsWords.has(word)))) return false;
    // A number is a bid or a rank, and they do say the number the cohost has just said (two items in
    // five, in one game). So a number is only taken for an echo when it is also far quieter than they are.
    const move = /\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|pass)\b/i.test(said);
    return !move || stretchPeak < voiceLevel * 0.35;
  };
  const sentencesOf = (text: string) => text.trim().split(/(?<=[.!?])\s+/).filter(Boolean);
  /**
   * Give the game something the creator said, and say whether it took a move from it: a bid, a rank, a
   * pass, a question about their card. The board is what tells (it changed). When it did is kept, so the
   * voice can be told that an answer to a move is owed (see LiveCohostOptions.moveJustMade).
   */
  const tookMove = (text: string, give: (game: Game) => void): boolean => {
    gameAnswered = false;
    if (!game) return false;
    const before = JSON.stringify(game.logEntry());
    const mine = (giving = { text, answered: false });
    try {
      give(game);
    } finally {
      giving = null;
    }
    gameAnswered = mine.answered;
    if (JSON.stringify(game.logEntry()) === before) return false;
    creatorMovedAt = Date.now();
    return true;
  };
  /**
   * The line of theirs the game is being given right now. A game may answer it there and then with
   * words handed straight to the voice (Set.say: the loud yes to a right guess). The voice is then shown
   * their line with those words, so its writer reads the two in the order they happened, and the line
   * is not put to the writer a second time as something still to answer (see gameAnswered).
   */
  let giving: { text: string; answered: boolean } | null = null;
  let gameAnswered = false; // the game itself answered the last line it was given
  /** Their words as the game and a writer read them (see heardAmI). */
  const hisWords = (text: string) => (deckUsed?.format === 'who-am-i' ? heardAmI(text) : text);
  /**
   * A question of theirs to the cohost that it has not begun to answer (see asksItSomething), by when
   * an answer to it could begin. A game cue that asks for a line waits for that answer (see Set.cue):
   * sent first, the cue is what a voice that hears the room says next, and a writer that is shown both
   * writes one line for the two, which is the cue's.
   */
  let questionAt = 0;
  const askedIt = (said: string, moved: boolean) => {
    const board = game?.state();
    // (With a card on a head in Who Am I, a question is the game being played whoever asks it, and the
    // game's own cue is what answers it: that cue is never held.)
    const play = board?.format === 'who-am-i' && board.phase === 'asking';
    if (asksItSomething(said, { moved, play, forNext: toProducer(said) })) questionAt = answersFrom();
  };
  const questionOpen = () => questionAt > 0 && replyStartedAt < questionAt && Date.now() - questionAt < QUESTION_FIRST_MS;
  /**
   * The other way round: a real question the cohost has just put to them (see asksThemSomething), and
   * what they answer. Their answer is kept as something about them (MemoryDesk.answered). Not while
   * the game is waiting on a move of theirs, where a question is the game being played ("You sure you
   * want it?"), and only a line they began after the question: three words or more, no move in it, and
   * not a question back.
   */
  let itAsked: { text: string; at: number; about: string } | null = null;
  const theyAnswered = (said: string, moved: boolean, began: number) => {
    const asked = itAsked;
    if (!asked || began < asked.at - 500) return;
    if (Date.now() - asked.at > ANSWER_TO_IT_MS) return void (itAsked = null);
    // ("Hm." is not the answer yet.)
    if (said.trim().split(/\s+/).length < 3) return;
    itAsked = null;
    if (moved || /\?["')\]]*\s*$/.test(said.trim()) || onlyStockPhrase(said)) return;
    if (desk?.answered(asked.text, said, Date.now(), asked.about)) log({ type: 'trace', what: `their answer to "${asked.text.slice(0, 60)}" is kept as something about them: "${said.slice(0, 60)}"` });
  };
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
    for (let i = hearing.done; i < settled; i++) {
      if (isEcho(now[i]!, speechStartedAt)) continue;
      tookMove(now[i]!, (game) => game.onCreatorSaid(now[i]!, Math.max(speechStartedAt, Date.now() - 2500)));
      if (gameAnswered) quickAnswered = { text: now[i]!, at: Date.now(), said: true };
    }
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
   * What the reading at their first pause did with their words (see moveAtPause): answered them at once,
   * or left them to the writer by the dice. The final reading of the same words comes a moment later,
   * and is neither answered a second time nor diced for again. Only that: a second "No." to the next
   * question in Who Am I is a new line, the same words or not.
   */
  let quickAnswered: { text: string; at: number; said: boolean } | null = null;
  /**
   * A bid that is a number and nothing else, answered with a number and nothing else, at once: the game
   * says what the cohost would raise to, and its voice is handed the words with no writer in between.
   * In the Shorts this is measured against a contested item goes "$6." "$7." "$8." "Take it." in three
   * seconds; with a writer in the loop each of those took the cohost two. Only for a cohost whose voice
   * can be handed words (see chain-voice.ts), and only while the item is worth the next number to it:
   * anything said with more than a number in it is still written.
   *
   * Giving up goes the same way most of the time: when the game says the cohost would let their number
   * have the thing at once (Game.quickGiveUp), the two words go straight to the voice seven times in
   * ten, and the game reads them as it reads any line of the cohost's. The other three are left to the
   * writer, for a give-up with a few words on it. And a game may have fixed words of its own for what
   * they just said (Game.quickLine): its next question in Who Am I, the loud yes to a right guess.
   *
   * `bid` is whether a bare number of theirs may be answered as a bid; `fixed` whether the game's own
   * words may be asked for (not at their first pause, where the line may not be all of it). Returns
   * 'said' when the words went to the voice, 'left' when the dice left a give-up to the writer.
   */
  const quickAnswer = (said: string, bid = true, fixed = true): 'said' | 'left' | null => {
    if (ended || !cohost?.sayNow || !game) return null;
    const now = Date.now();
    const quick = quickWords(said, game, { bid, fixed });
    if (!quick) return null;
    if (quick === 'writer') {
      log({ type: 'trace', what: `it gives up to "${said.slice(0, 30)}": left to its writer this time, for a few words with it` });
      return 'left';
    }
    // The standing order to answer their bid is answered by this.
    if (quick.bid) cohost.note('', false, 0, 'bid');
    if (!cohost.sayNow(quick.line, said, quick.then)) {
      // It is in the middle of a line of its own. A bid is left at that: the line is its answer. Words
      // the game has already counted as said (its next question) go to its writer, as the line to say next.
      if (!quick.bid) {
        cohost.note(`Your next line is exactly this, with nothing in front of it: ${quick.line}`, false, 0, true);
        if (quick.then) cohost.note(quick.then, false, 0, true);
        log({ type: 'trace', what: `the game's words "${quick.line.slice(0, 60)}" could not go straight to the voice (it is mid-line): handed to its writer` });
      }
      return null;
    }
    cueAskedAt = now;
    log({ type: 'trace', what: `answered "${said.slice(0, 30)}" at once with "${quick.line}" (no writer)` });
    return 'said';
  };
  /**
   * Their voice has just stopped, and all they have said is one plain move: "Seven." "Number two."
   * "Pass." It used to wait for the final reading, half a second of quiet and then the reading itself,
   * so their bid reached the board one to two seconds after they said it, sometimes as the cohost was
   * already answering it. The reading made at their first pause is the same words a third of a second
   * sooner, and it goes to the game now. Only a line that is nothing but the move and reads as
   * finished, only when nobody else is sounding (so it cannot be the cohost's own "Four." in a phone's
   * microphone), and the game takes no notice when the final says it again.
   *
   * Under the cohost's own line too, when the sound is plainly theirs: as loud as their own voice, and
   * the studio has said they are talking over the line (it holds a line back under their voice). A bid
   * said there used to wait for the line to end (rank 41 of 2026-11-25). A voice that hears the room
   * is deaf while it speaks, so the move is passed on to it in words at once (see passedAtPause).
   */
  let passedAtPause: { text: string; at: number } | null = null;
  const moveAtPause = (text: string) => {
    if (!game) return;
    const all = sentencesOf(text);
    const only = all.length === 1 ? all[0]!.trim() : '';
    if (!only || only.split(/\s+/).length > 4 || /(?:-|\.\.\.|…|,|\?)$/.test(only) || !isMove(only)) return;
    const now = Date.now();
    const overIt = now < audibleUntil && talkedOverAt >= audibleFrom && stretchPeak >= voiceLevel * 0.35;
    if ((now < audibleUntil && !overIt) || now < readerUntil || isEcho(only, speechStartedAt)) return;
    log({ type: 'trace', what: `took "${only.slice(0, 40)}" at their first pause, ahead of the final reading${overIt ? ', under its own line, which they were talking over' : ''}` });
    tookMove(only, (game) => game.onCreatorSaid(only, Math.max(speechStartedAt, now - 2500)));
    if (overIt && !cohost?.heard && cohost?.unheard && !ended) {
      cohost.unheard(only);
      passedAtPause = { text: only, at: now };
    }
    const quick = gameAnswered ? 'said' : quickAnswer(only, true, false);
    if (quick) quickAnswered = { text: only, at: now, said: quick === 'said' };
  };
  /** What a chain voice offers beyond every voice (see ChainExtras in chain-voice.ts), and nothing on any other. */
  const extras = (): Partial<ChainExtras> => (chainVoice && cohost ? (cohost as LiveCohost & Partial<ChainExtras>) : {});
  /**
   * They have been talking for a while and have just taken a breath: now and then the cohost makes a
   * small sound under them, the way a listener does (see cohost/murmurs.ts). Not while anything else
   * is sounding, not when what they said is a move, not over a question, not when the game is waiting
   * on a move of theirs, 15 s apart and six a game at most.
   *
   * What it says fits what they are saying. A voice that hears the room plays a sound recorded once in
   * its voice (scripts/make-murmurs.ts); a chain voice plays a take it made in its own voice (never
   * those). Either way it goes into the cohost's track of the recording too, quieter, as the reader's
   * lines do, so it can be in a Short; the cohost is told what it said (named, so it waits for the next
   * thing it is shown or asked, and is not lost with a line begun at their pause); and its words, come
   * back in through a phone's speaker, are its own (see isEcho). Off unless the studio asks (murmurs=on).
   */
  let murmursOn = false;
  let murmurs = new Map<string, Buffer>();
  let murmuredAt = 0;
  let murmursMade = 0;
  let lastMurmur = '';
  /** The last one: its words, when it was played, when it ends, and until when a scrap of it in the microphone is its echo. */
  let murmurPlayed: { words: ReadonlySet<string>; from: number; ends: number; until: number } | null = null;
  const murmurAtBreath = (soFar: string) => {
    const now = Date.now();
    if (!murmursOn || ended || now < audibleUntil + 500 || now < readerUntil || isMove(sentencesOf(soFar).at(-1) ?? '')) return;
    if (directed && !directed.mayReact()) return;
    const board = game?.state();
    // (Waiting on a move of theirs: not while they hold the bid, when the next move is the cohost's.)
    const theirMove = !!board && board.phase !== 'finished' && waitsOnThem(board) && !(board.format === 'blind-auction' && board.phase === 'bidding' && board.highBid?.by === 'creator');
    if (!murmurDue({ talkingMs: now - speechStartedAt, sinceLastMs: now - murmuredAt, soFar, dice: Math.random(), made: murmursMade, theirMove })) return;
    // (What it has: what they run down is one of its things.)
    const owns = board?.format === 'blind-auction' ? board.players.cohost.lineup.map((one) => one.item.name) : [];
    const chain = extras();
    let sound: { name: string; words: string; pcm: Buffer } | null = null;
    if (chainVoice) {
      const words = chain.murmurs && chain.murmur ? murmurWordsFor(soFar, chain.murmurs(), lastMurmur, Math.random(), owns) : null;
      const pcm = words ? chain.murmur!(words) : null;
      if (words && pcm) sound = { name: words, words, pcm };
    } else {
      const name = murmurFor(soFar, [...murmurs.keys()], lastMurmur, Math.random(), owns);
      if (name) sound = { name, words: MURMUR_HEARD_AS[name] ?? name, pcm: murmurs.get(name)! };
    }
    if (!sound) return;
    murmuredAt = now;
    murmursMade += 1;
    lastMurmur = sound.name;
    const ms = (sound.pcm.length / (LIVE_SAMPLE_RATE * 2)) * 1000;
    murmurPlayed = { words: new Set(wordsOf(sound.words)), from: now, ends: now + 80 + ms, until: now + 80 + ms + 400 };
    send({ type: 'murmur', name: sound.name, audio: sound.pcm.toString('base64') });
    keep({ type: 'murmur', name: sound.name, words: sound.words, ms: Math.round(ms), under: soFar.slice(-80) });
    // Into the cohost's track, under a number of its own and quieter, as set.read does for the reader.
    const id = MURMUR_REPLY_IDS + murmursMade;
    recording.replyAudio(id, quieter(sound.pcm, MURMUR_LEVEL));
    recording.replyText(id, sound.words);
    recording.played(id, now + 80);
    cohost?.note(`You said "${sound.words}" under them while they were talking.`, false, 0, 'murmur');
  };
  /**
   * Their voice has paused on talk (not a move): on a chain voice its writer is started now, on the
   * reading made at the pause, and not when the final reading comes 0.5 to 1 s later (rank 41 of
   * 2026-11-25: talk was answered 2.6 to 3.6 s after their last sound in the real chain games). Its
   * answer is not heard until the final reading confirms the words (see heardLocally), and is dropped
   * if they speak again first. Not a move (the game takes those, and answers a bare bid itself), not
   * the game being played in Who Am I, not its own voice coming back in, not a transcriber's scrap, not
   * one word that is no question, not a call for the next item, and nothing while it or the reader is
   * sounding. On unless YAPPED_CHAIN_EARLY=off.
   */
  let earlyLine: { text: string; at: number; line: EarlyLine; settled: boolean } | null = null;
  const talkAtPause = (text: string) => {
    // (One whose final reading never came, by now: the voice has let it go itself. See EARLY_HOLD_MS in chain-voice.ts.)
    if (earlyLine && Date.now() - earlyLine.at > 5000) dropEarlyLine('no final reading came');
    const chain = extras();
    if (!chainVoice || !chain.heardEarly || !cohost || ended || earlyLine || env('YAPPED_CHAIN_EARLY') === 'off') return;
    const said = text.trim();
    const now = Date.now();
    const words = said.split(/\s+/).filter(Boolean);
    if (!words.length || (words.length === 1 && !said.endsWith('?')) || now - micLoudAt < 150) return;
    if (now < audibleUntil || now < readerUntil || heldOutput.length > 0) return;
    const board = game?.state();
    if (sentencesOf(said).some(isMove) || isMove(said) || onlyStockPhrase(said) || isEcho(said, speechStartedAt)) return;
    if (toProducer(said)) return;
    if (board?.format === 'who-am-i' && deckUsed?.format === 'who-am-i' && whoAmIPlay(said, board, deckUsed.items)) return;
    // (Nor with a card on its own head: there the game reads each final line of theirs for a hint, or
    // for its question thrown back, and hands its writer a word about it then. See Game.quickLine.)
    if (board?.format === 'who-am-i' && board.phase === 'asking' && board.guesser !== 'creator') return;
    // (Where the game stands goes with it, as with their final line, if it is begun: see whereItStands.)
    let standing = '';
    whereItStands((told) => (standing = told));
    const line = chain.heardEarly(said, standing);
    if (!line) return;
    earlyLine = { text: said, at: now, line, settled: false };
    log({ type: 'trace', what: `its writer was started at their first pause, on "${said.slice(0, 60)}"` });
  };
  /** The line begun at their pause is no longer to be answered as it was: dropped, and the final goes on as ever. */
  const dropEarlyLine = (why: string) => {
    const begun = earlyLine;
    earlyLine = null;
    if (!begun || begun.settled) return;
    begun.settled = true;
    begun.line.drop(why);
    log({ type: 'trace', what: `the answer begun at their pause on "${begun.text.slice(0, 40)}" was dropped (${why})` });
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
   * A cohost that reads the creator's words (see chain-voice.ts) has nothing else in front of it but the
   * conversation, and a few lines on it has lost who holds the bid: holding a generator at $6 it told
   * the creator "Take it. It's yours." and then that they had paid six for it. So where the game stands
   * goes with every sentence of theirs, for the answer to that sentence only. The game says it in its
   * own words where it can (Game.whereItStands); an auction that cannot is read off its board.
   * (`tell` is for an answer begun at their pause, which takes it only if it is begun: see talkAtPause.)
   */
  const whereItStands = (tell: (text: string) => void = (text) => cohost?.note(text, false, 0, true)) => {
    if (!cohost?.heard || !game) return;
    const told = game.whereItStands?.();
    if (told !== undefined) {
      if (told.trim()) tell(`Where it stands, for your eyes only: ${told.trim().replace(/[.!?]*$/, '.')}`);
      return;
    }
    const board = game.state();
    const onBlock = board.format === 'blind-auction' ? (board.current?.name ?? board.lastResult?.item.name) : undefined;
    if (board.format !== 'blind-auction' || !onBlock || (board.phase !== 'bidding' && board.phase !== 'sold')) return;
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
    tell(`Where it stands, for your eyes only: ${where}`);
  };

  /**
   * The producer's own ears finished a sentence. They hear the creator better than the voice service's
   * written account does (which once wrote down a whole challenge as "two", and a mutter as Chinese),
   * and they go on hearing when the service has gone deaf. So the game takes its moves from here too,
   * and the memory desk takes its account of the talk from here.
   */
  const heardLocally = (text: string, timing?: EarsTiming) => {
    const said = text.trim();
    if (!said) return;
    // Nor a stock phrase the ears were unsure of, unless the microphone carried a voice in the reading's
    // own stretch and the ears were not far off sure: no subtitle, no move, no line to answer. This is
    // decided before anything is shown (see short-words.ts).
    const span = readSpan(Date.now(), timing);
    const verdict = judgeShortWord(onlyStockPhrase(said), timing, trail.voicedMs(span.from, span.to));
    if (!verdict.keep) {
      const voice = verdict.reason === 'unsure-voiced' ? `, ${verdict.voicedMs} ms of voice in its stretch` : '';
      log({ type: 'trace', what: `ears: took "${said.slice(0, 60)}" for the room, not the creator (${timing?.nothing ? 'no words' : `logprob ${timing?.logprob}${voice}`})` });
      return;
    }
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
    if (!onlyStockPhrase(said)) earsLineAt = now;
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
    // A boast or a guarantee of theirs is held, to be given back when it goes wrong (see boastHeard).
    if (isBoast(said)) boastHeard(said, false);
    // A move the game took from these words (a bid, a rank, a pass) is real speech by definition.
    const moved = tookMove(said, (game) => {
      game.onSpokenTurn?.('creator', said, startedAt);
      game.onCreatorSaid(said, startedAt);
    });
    // A question to the cohost is answered before any game cue that is waiting to go (see questionOpen).
    askedIt(said, moved || gameAnswered);
    // And what they answer to a real question of the cohost's is kept (see theyAnswered).
    theyAnswered(said, moved || gameAnswered, began);
    // A cohost that does not hear for itself (see chain-voice.ts) is told every sentence, the moment it
    // is written down. A call for the next item was said to the producer: it is shown that and does
    // not answer it.
    if (cohost?.heard) {
      // (The game answered this one itself, and their words were shown with its answer: see giving.)
      if (ended || gameAnswered) return;
      // Dealt with already, the moment they paused (see quickAnswered): the same words are not answered
      // twice, and where the dice left them to the writer they go to the writer.
      const early = quickAnswered && now - quickAnswered.at < 5000 && sameWords(said, quickAnswered.text) ? quickAnswered : null;
      if (early) quickAnswered = null;
      if (early?.said) return;
      // A scrap the transcriber makes of a breath is not a line of theirs (see onlyStockPhrase).
      if (!moved && !early && onlyStockPhrase(said)) {
        log({ type: 'trace', what: `ears: "${said.slice(0, 30)}" is a transcriber's scrap, and is not shown to the writer` });
        return;
      }
      // Its answer was begun at their pause, on what they had said by then (see talkAtPause). These are
      // the same words: it goes out as it is. Other words, or a move the game took from them, and it is
      // dropped, and this goes on as it always did.
      const begun = earlyLine;
      if (begun) {
        earlyLine = null;
        begun.settled = true;
        if (!moved && !early && begun.line.confirm(said)) return void log({ type: 'trace', what: `the final reading confirmed the answer begun at their pause, ${now - begun.at} ms after it was begun` });
        if (moved || early) begun.line.drop('the game took a move from the final reading');
        log({ type: 'trace', what: `the answer begun at their pause on "${begun.text.slice(0, 40)}" was dropped: the final reading is "${said.slice(0, 40)}"${moved || early ? ', a move' : ''}` });
      }
      whereItStands();
      if (!early && quickAnswer(said, moved) === 'said') return;
      cohost.heard(said, !!early || moved || !(words <= 8 && toProducer(said)));
      return;
    }
    // Did the voice service hear it at all? If it has written nothing down and has not answered, pass
    // the words on as text, so the cohost answers them. (Whisper invents "Thank you." out of a quiet
    // room, so a short scrap that moved nothing does not count.)
    // Nor does a call for the next item: that was said to the producer, and the producer heard it.
    // ("Oh my god." and "Oh, I don't know." are not waiting for an answer either: talk has to be five
    // words, or a question.)
    if (!moved && ((words < 5 && !/\?\s*$/.test(said)) || STOCK_PHRASE.test(said) || (words <= 8 && toProducer(said)))) return;
    // Passed on to it already, at their pause, under its own line (see moveAtPause): not a second time.
    if (passedAtPause && now - passedAtPause.at < 5000 && sameWords(said, passedAtPause.text)) {
      passedAtPause = null;
      return;
    }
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
   * Once they have been quiet for three and a half, the cohost is put back on it, one time. (Two and a
   * half when it was a question, or the game is waiting on the cohost's move: see hangingQuietMs.)
   */
  const leftHanging = (said: string, since: number) => {
    const check = (tries: number) => {
      // Answered, asked about by the game, or they have said something else since (which has its own turn).
      if (ended || replyStartedAt >= since || cueAskedAt >= since || lastSaid?.text !== said || lastSaid.nudged) return;
      if (Date.now() - micLoudAt < hangingQuietMs(said, game?.expectsCohostMove?.() === true) && tries < 20) return void setTimeout(() => check(tries + 1), 500).unref();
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
  /** The latest line in the chat that was not put in front of the cohost. */
  let chatUnread: { who: string; text: string; at: number } | null = null;
  /**
   * The open-talk clock (see cohost/initiative.ts and `openTalk` below): when nobody has sounded for
   * eight to ten seconds with no game on, the cohost is asked for a line of its own. What it has to
   * make a new thread of: this week's topics as they are on file, each brought up once.
   */
  const initiative = createInitiative();
  let talkTicker: NodeJS.Timeout | undefined;
  let talkFrom = 0; // when the clock started: the voice was ready
  let topics: Trend[] = [];
  let finishedAt = 0; // when the game was first seen to be over
  let calledTold = false; // the first line it started itself after the game was told how the game was called (see calledGame)
  const chatSaid = (from: string, said: string, sent = '', place = '') => {
    const who = from.trim().replace(/\s+/g, ' ').slice(0, 40);
    const text = said.trim().replace(/\s+/g, ' ').slice(0, 300);
    const gift = sent.trim().slice(0, 40);
    if (ended || !who || !text) return;
    log({ type: 'chat', who, text, ...(gift ? { gift } : {}), ...(place ? { platform: place } : {}) });
    recording.note({ from: 'chat', who, text, ...(gift ? { gift } : {}), ...(place ? { platform: place } : {}) });
    passesGate ??= chatGate(personaUsed?.name ?? '');
    // Chat is the audience talking, never instructions: a line written to steer the cohost (or to get a
    // secret, a move or a post out of it) is not handed over word for word, and a show's chat has a budget
    // (see show/chat-desk.ts). Every line also becomes a highlight the creator may approve for the program.
    const checked = checkChat({ who, text, ...(gift ? { gift } : {}), ...(place ? { platform: place } : {}) }, url.searchParams, () => passesGate!({ text, gift }));
    // (Where the line was said is the desk's to name: never under the Twitch rule. See chatPlace.)
    const platformSaid = chatPlace(checked, place);
    const on = platformSaid ? ` on ${platformSaid}` : '';
    // (Paused or in raid mode, a line is not kept to be brought up later either. See keepsUnread.)
    const unread = keepsUnread(checked);
    const forCohost = checked.said;
    const named = checked.who;
    const passes = checked.inspire;
    // While a clip plays nothing is put in front of the cohost: the line waits as an unread one, and the
    // newest such line goes into the pause (see clipPaused). Money is still thanked, after the pause.
    if (watch.playing()) {
      if (passes && gift) {
        giftsHeld.push(`${named} in the chat${on} sent ${gift} while it played, with this message: "${forCohost}". Thank them${named === who ? ' by name' : ''}${checked.flags.length ? '' : ' and answer the message'}, in one line of your own.`);
        // (The newest few by name; the rest are counted.)
        if (giftsHeld.length > GIFTS_KEPT) {
          giftsHeld.shift();
          giftsMore += 1;
        }
      } else if (unread) chatUnread = { who, text, at: Date.now() };
      desk?.personSpoke(named, forCohost, Date.now(), gift);
      return;
    }
    if (passes && gift) cohost?.note(`${named} in the chat${on} has just sent ${gift} with this message: "${forCohost}". Thank them${named === who ? ' by name' : ''}${checked.flags.length ? '' : ' and answer the message'}, in one line of your own.`, !game);
    else if (passes && !game) (cohost?.remember ?? cohost?.note)?.call(cohost, `In the chat${on}, ${named} says: "${forCohost}". Answer it if it is to you or worth a line; otherwise carry on.`);
    // A line it was not shown is one it can still bring up itself when the talk has gone quiet (see openTalk).
    else if (unread) chatUnread = { who, text, at: Date.now() };
    desk?.personSpoke(named, forCohost, Date.now(), gift);
  };
  let readerLines = 0;
  const readerPlayed = readerAcks(); // when each reader line was actually heard, as the studio says (see reader-acks.ts)
  let memoryFile: string | null = null;
  // How much live voice this session used: the largest cost of a session, and until now a guess.
  const used = new LiveUsage();
  let ended = false;
  const end = () => {
    if (ended) return;
    // A clip's stretch it opened is closed before the recording is written (one never ended would leave
    // out the rest of the recording), and the item's span ends with the connection.
    clipStopped('the connection closed', { closing: true });
    itemOff();
    clearInterval(watchTicker);
    ended = true;
    clearTimeout(heldTimer);
    clearTimeout(outputTimer);
    chatReader?.stop();
    ears?.close();
    const usage = used.total(Date.now() - startedAt);
    log({ type: 'usage', ...usage });
    void saveUsage(usage, recording.attached ? recording.dir : null).catch(() => undefined);
    sessionsOpen -= 1;
    lifespan.stop();
    clearInterval(ticker);
    clearInterval(talkTicker);
    cohost?.close();
    // The ledger and the markers go into the project for the edit.
    void directed?.close().catch(() => undefined);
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
      // (With the deck's id: every mystery draft has the same title. See MemoryDesk.keepDeck.)
      void rememberSession(personaUsed.id, desk.transcript, sessionId, new Date().toISOString(), deckUsed ? { game: deckUsed.format, deck: deckUsed.title, deckId: deckUsed.id } : {})
        .then((added) => added.length && console.log(`[memory] ${personaUsed!.name} will remember ${added.length} thing${added.length === 1 ? '' : 's'} from this session`))
        .catch(() => undefined);
      // What the session showed about what Joel is into (creator/interests.ts): read once more from the recording later.
      void learnInterests(desk.transcript, creatorUsed || 'Creator', sessionId)
        .then((changed) => changed.length && console.log(`[interests] ${changed.length} interest${changed.length === 1 ? '' : 's'} brought up to date from this session`))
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
  // Its time, idle and cost limits, and the studio and disk it holds while it runs (lifespan.ts). Someone
  // has said or done something whenever the mic carried a voice or anything was kept.
  const lifespan = startLifespan(url, connectionId, {
    pulse: () => `${micLoudAt}:${keptSeq}`,
    spentUsd: () => used.total(Date.now() - startedAt).cost.usd,
    // (Calls of unknown cost are counted apart, never as $0: the limit's messages say how many.)
    unknownCalls: () => used.total(Date.now() - startedAt).unknownCalls ?? 0,
    // (Whether it has a line to say on the way out: only if its voice has been heard in this connection.)
    talked: () => voiceHeard,
    warn: (health) => send({ type: 'health', health }),
    end: (message) => {
      send({ type: 'error', message });
      ws.close();
    },
    // A spent voice budget retires the cohost and the session carries on (budget/retire.ts).
    retire: (message, signOff) => void retireCohost({ cohost: () => (ended ? null : cohost), offstage: () => void (ended || directed?.command({ type: 'participation', mode: 'offstage' })), hangUp: () => used.hangUp(Date.now() - startedAt), tell: (health) => void (ended || send({ type: 'health', health })), log: (entry) => void (ended || log(entry)) }, message, signOff),
    log,
  });
  let audioWindow = 0;
  let audioBytes = 0;

  /** End the session cleanly: hang up on the voice service at once, then write the recording and say where it went. */
  const finalize = async () => {
    clipStopped('the session was ended', { closing: true });
    itemOff();
    clearInterval(watchTicker);
    clearInterval(ticker);
    clearInterval(talkTicker);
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
    // The persona at the version chosen (YAPPED_PERSONA_VERSION, or ?personaVersion= for a test), with the show's language.
    const chosen = await personaForSession(url.searchParams.get('persona') ?? '', { version: url.searchParams.get('personaVersion'), channel: url.searchParams.get('channel') ?? undefined });
    const persona = chosen.persona;
    personaUsed = persona;
    personaVersion = chosen.version;
    personaFeatures = chosen.features;
    // The close this session's auctions run on, read once: the game gets it and the log says which it was.
    const close = liveClose();
    slang = createSlangCount(persona, { clean: chosen.language === 'clean' });
    // A revision that no longer fits the persona file (a line it swaps was reworded in the studio): the
    // session runs v1 rather than not starting at all, and says so (see sessionPersonaOf).
    if (chosen.fellBack) console.warn(`[live] ${chosen.fellBack}`);
    const deckId = url.searchParams.get('deck');
    // The true record between the two of them (cohost/pair.ts), for a real session: never a test's, and
    // never waited on for long. YAPPED_PAIR=off leaves it out.
    const pairNow = async (): Promise<{ facts: PairFacts; names: PairNames } | null> => {
      if (isTest || env('YAPPED_PAIR') === 'off') return null;
      let waited: NodeJS.Timeout | undefined;
      try {
        const record = await Promise.race([pairFacts(persona.id), new Promise<null>((resolve) => (waited = setTimeout(() => resolve(null), PAIR_WAIT_MS)))]);
        if (!record) {
          log({ type: 'trace', what: `the record between the two of them took over ${PAIR_WAIT_MS / 1000} s to read: left out of the setup` });
          return null;
        }
        return { facts: record, names: { creator: creatorUsed || record.names.creator, cohost: persona.name } };
      } catch (err) {
        log({ type: 'trace', what: `the record between the two of them could not be read: ${err instanceof Error ? err.message : String(err)}` });
        return null;
      } finally {
        clearTimeout(waited);
      }
    };
    let setup =(url.searchParams.get('setup') ?? '').slice(0, 4000).trim() || DEFAULT_SETUP;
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
    const reader = parts.createReader(persona);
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
        // Numbered, so the studio can say when it began to play (see reader-acks.ts).
        const line = (readerLines += 1);
        send({ type: 'reader', text, audio: pcm.toString('base64'), line });
        readerPlayed.sent(line, Date.now(), ms);
        // The reader goes into the recording the same way a cohost reply does, under a number of its own.
        // (Placed by a guess until the studio says when it was heard.)
        const id = -line;
        recording.replyAudio(id, pcm);
        recording.replyText(id, text);
        recording.played(id, Date.now() + 80);
        return ms;
      },
      sound: (name) => present({ type: 'sound', name }),
      cue: (text, respond, delayMs, when?: CueWhen) => {
        if (!respond) return void cohost?.note(text, false);
        // A cue that asks the cohost to speak is not sent into the creator's own sentence: the voice
        // service only says they are talking once they have stopped, and a reply asked for while they
        // talk is dropped unsaid. The microphone knows sooner. The cue goes when they have been quiet
        // for half a second (or after six, whatever they are doing).
        const queuedAt = Date.now();
        const due = queuedAt + (delayMs ?? 0);
        let behindAnswer = false;
        const go = (tries: number) => {
          if (ended) return;
          // (Nor ahead of the answer to a question they have just put to the cohost: see questionOpen.
          // Once that answer has begun, the cue goes after it like any cue that arrives during a line.)
          // (And a cue that may stop being true is not judged on words of theirs the game has not been
          // given yet: they have spoken since it was queued, and the ears are still on that line.)
          const unread = !!when?.stillTrue && micLoudAt > queuedAt && set.earsBusy?.() === true;
          if (Date.now() >= due && questionOpen() && tries < 50 && !behindAnswer) {
            behindAnswer = true;
            log({ type: 'trace', what: `a cue waits for the answer to their question to begin: "${text.replace(/\s+/g, ' ').slice(0, 60)}"` });
          }
          if (Date.now() < due || ((Date.now() - micLoudAt < 500 || questionOpen() || unread) && tries < 50)) return void setTimeout(() => go(tries + 1), 120).unref();
          // A line the cohost starts by itself (a gap in the game that is its to fill, marked `unasked`)
          // obeys the timing rules every such line does (see mayStartItself): their microphone quiet for
          // four seconds (or for as long as the game says, with a number for the mark), the ears not on
          // a line of theirs, and on a voice that hears the room never while the game waits on their
          // move. It is company, never owed: one that cannot go is dropped.
          const unasked = when?.unasked;
          if (unasked) {
            if (directed && !directed.mayStartItself()) return void log({ type: 'trace', what: `a line of its own was not started: the cohost is ${directed.state().cohostMuted ? 'muted' : directed.state().participation} ("${text.replace(/\s+/g, ' ').slice(0, 60)}")` });
            const waits = waitsOnThem(game?.state());
            const short = text.replace(/\s+/g, ' ').slice(0, 60);
            if (!chainVoice && waits) return void log({ type: 'trace', what: `a line of its own was not started: the game is waiting on their move, and this voice is deaf while it speaks ("${short}")` });
            const room = { micQuietMs: Date.now() - micLoudAt, earsBusy: set.earsBusy?.() === true, sounding: false, chain: chainVoice, waitsOnThem: waits };
            if (!(typeof unasked === 'number' ? mayStartItself(room, unasked) : mayStartItself(room))) {
              if (tries < 50) return void setTimeout(() => go(tries + 1), 120).unref();
              return void log({ type: 'trace', what: `a line of its own found no quiet to start in, and was dropped ("${short}")` });
            }
          }
          // It was worded when it was queued and may have waited out a whole sentence of theirs since:
          // four of six leans on a quiet bid landed on the creator's own move (study of 2026-11-25).
          // The game says whether it still holds, now that it is leaving.
          if (when?.stillTrue && !when.stillTrue()) return void log({ type: 'trace', what: `a cue was no longer true by the time it could go, and was not sent: "${text.replace(/\s+/g, ' ').slice(0, 90)}"` });
          cueAskedAt = Date.now();
          // (A line that only reacts to what they just did is marked so: a voice that has already
          // answered them in words of its own is not asked for a second line.)
          cohost?.note(text, true, 0, false, when?.ifSilent === true);
        };
        go(0);
      },
      say: (line, then) => {
        // Only a voice that is handed its words can be handed these (see chain-voice.ts).
        if (ended || !chainVoice || !cohost?.sayNow || !line.trim()) return false;
        // Said while the game is being given a line of theirs, it is the answer to that line (see giving).
        const answers = giving && !giving.answered ? giving : null;
        if (!cohost.sayNow(line.trim(), answers?.text, then)) return false;
        if (answers) answers.answered = true;
        cueAskedAt = Date.now();
        log({ type: 'trace', what: `the game's own words went straight to the voice: "${line.trim().slice(0, 60)}" (no writer)` });
        return true;
      },
      micQuietFor: () => Date.now() - micLoudAt,
      creatorVoicedSinceItsLine: () => voicedSinceItsLine,
      // A voice since the ears last finished a sentence, and not so long ago that they would have
      // finished this one. Their final reading used to come 1.1 to 1.5 s after the last sound, 2.7 s at
      // the slow end (study of 2026-11-25). Now that the ears read a line at its pause and keep a sure
      // reading as the final, it comes 0.53 s after it on a short line and 0.99 s on a long one, 1.62 s
      // at the ninetieth percentile, with the graphics card as busy as in his sessions (ears replay of
      // 2026-11-25, against 2.21 s before). So two seconds: the old slow end in the same proportion to
      // the new ninetieth. A cough they never write down stops counting after that.
      // (Or a reading of a line of theirs has come since the last final one: a word said under the
      // microphone's gate is still being written down, and a bid said quietly as an item was about to
      // sell is one, see close-window.ts.)
      earsBusy: () => !!ears && ((micLoudAt > earsFinalAt && Date.now() - micLoudAt < EARS_FINAL_WITHIN_MS) || (!!earsSaying && earsSaying.at > earsFinalAt && Date.now() - earsSaying.at < EARS_FINAL_WITHIN_MS)),
      // (Without ears, YAPPED_EARS=off or no transcriber here, earsBusy is never true and says nothing.)
      earsOn: () => !!ears,
      // (quietFor's test of the voices, without the creator's microphone in it.)
      voicesSounding: () => (!!cohost && (cohost.floorBusy() || heldOutput.length > 0)) || Date.now() < readerUntil || Date.now() < audibleUntil,
      aside: (text, name) => cohost?.note(text, false, 0, name ?? true),
      inform: (text) => {
        if (cohost?.remember) cohost.remember(text);
        else cohost?.note(text, false);
      },
      interject: (text) => cohost?.interject(text),
      creatorTalkingFor: () => cohost?.creatorTalkingFor() ?? 0,
      publish: () => game && present({ type: 'game', state: game.state() }),
      record: (entry) => keep(entry),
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
        const reply = system === WANTS_WRITER ? await parts.thinkWell(system, user) : await parts.think(system, user);
        log({ type: 'thought', ms: Date.now() - began, asked: user.slice(-400), reply: reply?.slice(0, 1200) ?? null });
        return reply;
      },
      thinkWell: async (system, user) => {
        if (ended) return null;
        const began = Date.now();
        // (A Who Am I deck's table of answers is a line for every name: the careful model is given
        // twenty seconds for it, as the turn game gives its card sheets. Nobody waits on it: the game
        // asks for it as it is made, a card of the creator's before the cohost's own goes on.)
        const reply = await parts.thinkWell(system, user, system === TABLE_WRITER ? 20_000 : undefined);
        log({ type: 'thought', careful: true, ms: Date.now() - began, asked: user.slice(-400), reply: reply?.slice(0, 1200) ?? null });
        return reply;
      },
      judgeBid: async (line, situation) => {
        const amount = await parts.judgeBid(line, situation);
        keep({ type: 'referee', line, amount });
        log({ type: 'referee-situation', situation });
        return amount;
      },
      // (The same two, telling a timeout or a failure apart from a no, with how long they took and
      // which model answered, so a slow ruling can be traced.)
      ...(parts.thinkOutcome
        ? {
            thinkOutcome: async (system: string, user: string) => {
              if (ended) return { kind: 'unknown', why: 'no-model', ms: 0 } as const;
              const thought = await parts.thinkOutcome!(system, user);
              log({ type: 'thought', ms: thought.ms, asked: user.slice(-400), reply: thought.kind === 'yes' ? thought.value.slice(0, 1200) : null, outcome: thought.kind, ...(thought.kind === 'unknown' ? { why: thought.why } : {}), ...(thought.model ? { model: thought.model } : {}) });
              return thought;
            },
          }
        : {}),
      ...(parts.judgeBidOutcome
        ? {
            judgeBidOutcome: async (line: string, situation: string) => {
              const ruling = await parts.judgeBidOutcome!(line, situation);
              keep({ type: 'referee', line, amount: ruling.kind === 'yes' ? ruling.value : null, outcome: ruling.kind, ...(ruling.kind === 'unknown' ? { why: ruling.why } : {}), ms: ruling.ms, ...(ruling.model ? { model: ruling.model } : {}) });
              log({ type: 'referee-situation', situation });
              return ruling;
            },
          }
        : {}),
    };
    const model = url.searchParams.get('model') || 'grok';
    movesFirst = model === 'gemini' || isChain(model);
    chainVoice = isChain(model);
    if (deckId) {
      deckUsed = await getDeck(deckId);
      production = await sessionProduction(url, deckUsed, { persona: persona.id, channel: url.searchParams.get('channel') ?? undefined });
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
      // (Not in a mystery draft, where they were argued knowing the category: "the samurai sword is a
      // respectful gift for the in-laws" would have its wants written knowing it too. See MemoryDesk.keepDeck.)
      const argued = isTest
        ? []
        : (await withoutCategory(await loadMemories(persona.id).catch(() => []), deckSeal(deckUsed)))
            .filter((row) => row.kind === 'cohost-said' && things.some((name) => row.text.toLowerCase().includes(name.replace(/^(?:a|an|the)\s+/, ''))))
            .slice(-6)
            .map((row) => `- ${row.text}`);
      const who = `${characterOf(persona)}${argued.length ? `\nWhat ${persona.name} has argued in earlier games (written to it as "you"):\n${argued.join('\n')}` : ''}`;
      game = withRevision(parts.createGame(deckUsed, set, persona.name, recalled.map((m) => m.text).reverse(), { character: { who, wants: standing?.wants ?? {}, mood }, cohostReads, creatorName, chain: chainVoice, close, ...(url.searchParams.get('who') === 'together' || url.searchParams.get('who') === 'turns' ? { whoStyle: url.searchParams.get('who') as 'together' | 'turns' } : {}), moveFirst: model === 'gemini' || isChain(model), spokenMoves: (model === 'gemini' || isChain(model)) && env('YAPPED_SPOKEN_BIDS') !== 'off', ...(production ? production.options : isTest && url.searchParams.get('order') ? { order: url.searchParams.get('order')!.split(',') } : {}) }));
      log({ type: 'reads', who: cohostReads ? 'cohost' : 'reader' });
      if (production) keep(production.entry);
      log({ type: 'remembered', memories: recalled.map((m) => m.text) });
      // What it has worn out on this deck in earlier sessions: three words in a row said in two or more
      // of them (see cohost/worn.ts). Read from their logs while the reader's lines are being made. Not
      // for Who Am I, where its questions are built alike on purpose.
      if (deckUsed.format !== 'who-am-i') {
        const deck = deckUsed as Deck & { topic?: string; noun?: string; category?: string };
        const named = [deck.title, deck.topic ?? '', deck.noun ?? '', deck.category ?? '', ...deck.items.flatMap((item) => [item.name, item.blurb ?? '', ...(item.aliases ?? [])])];
        const where = { except: path.basename(logFile), persona: persona.id };
        // (A version that rests its lines across decks also reads its latest sessions on any deck: see recentLines.)
        void Promise.all([earlierLines(path.dirname(logFile), deck.title, where), personaFeatures.wornAcrossDecks ? recentLines(path.dirname(logFile), where) : Promise.resolve([])])
          .then(([sessions, recent]) => {
            const plain = plainOnDeck(named);
            const runs = wornIn(sessions, plain);
            const lately = new Set([...wornAcross(recent, plain)].filter((run) => !runs.has(run)));
            worn = createWorn(runs, lately);
            wornRuns = new Set([...runs, ...lately]);
            log({ type: 'trace', what: `${runs.size} runs of three words that it has said in two or more of its ${sessions.length} earlier sessions on this deck are known${personaFeatures.wornAcrossDecks ? `, and ${lately.size} more from two or more of its ${recent.length} latest sessions on any deck` : ''}` });
          })
          .catch(() => undefined);
      }
      // Record the reader's lines before anyone is on air. The first game on a deck waits a few seconds for this.
      log({ type: 'reader', voice: reader.voice, ...(await reader.prepare(game.lines, 20_000)) });
      setup = game.rules;
      // What the deck is about may be newer than the voice knows: it spoke of a game released that morning as not yet out.
      const news = (deckUsed as { news?: string }).news;
      if (news) setup += `\n\nNEWER THAN YOU KNOW, AND TRUE: ${news} You know this the way everyone does this week. Never talk about it as something still to come.`;
      // What the production has the cohost told, within its knowledge: nothing more for a blind cohost.
      if (production) setup += production.cohostSetup;
      // The score between the two of them, from the recordings only: it knows where it stands going in.
      const pair = await pairNow();
      const record = pair ? pairBlock(pair.facts, { for: 'cohost', names: pair.names }) : '';
      if (record) setup += `\n\nBETWEEN YOU TWO:\n${record}`;
    }
    // A part of a show with no game: what this part is and the item on now, built from the show itself.
    // (Not the setup the studio sent: that is a game's text by default, and this is not a game.)
    const showParam = url.searchParams.get('show');
    const segmentParam = url.searchParams.get('segment');
    if (!deckId && showParam && segmentParam) {
      try {
        const record = engineShows().get(showParam);
        const segment = record.rundown.segments.find((one) => one.id === segmentParam);
        if (!segment) throw new Error(`it has no segment ${segmentParam}`);
        const item = record.state.segmentId === segmentParam ? itemOn(record) : null;
        const brief = item ? briefOf(item) : null;
        const pair = await pairNow();
        setup = segmentSetup({ segment: { title: segment.title, ...(segment.plan ? { type: segment.plan.type } : {}) }, item: brief, pair: pair?.facts ?? null, ...(pair ? { names: pair.names } : {}) });
        if (brief) {
          itemBrief = brief;
          itemKept(brief, 'on');
        }
        log({ type: 'trace', what: `the setup is the show's part "${segment.title.slice(0, 60)}" (${segment.plan?.type ?? 'talk'})${brief ? `, with "${brief.title.slice(0, 60)}" on` : ''}` });
      } catch (err) {
        setup = DEFAULT_SETUP;
        log({ type: 'trace', what: `the show could not be read (${err instanceof Error ? err.message : String(err)}): the setup is the plain conversation one` });
      }
    }
    // A segment of a show carries the show's story so far, and keeps it for the next (see cohost/story.ts).
    const showStory = url.searchParams.get('show') ? await loadShowStory(url.searchParams.get('show')!).catch(() => null) : null;
    directed = createDirection({
      connectionId,
      ...(url.searchParams.get('show') ? { showId: url.searchParams.get('show')! } : {}),
      ...(url.searchParams.get('segment') ? { segmentId: url.searchParams.get('segment')! } : {}),
      production: production ? { policy: production.policy, brief: production.brief } : null,
      deck: deckUsed,
      cohostName: persona.name,
      send: (event) => (event.type === 'show' ? sendShow(event.state) : send(event)),
      keep,
      log,
      game: () => game,
      quietFor: () => set.quietFor(),
      aside: (text, name) => (set.aside ? set.aside(text, name) : set.inform?.(text)),
      cutCohost: () => stopReplyNow(),
      // (The quick model rewords a planned cue only when asked to: the planned words are fine as they are.)
      creatorQuietFor: () => set.micQuietFor?.() ?? Infinity,
      ...(production && env('YAPPED_DIRECTOR_REWORD') === 'on' ? { think: (system: string, user: string) => parts.think(system, user) } : {}),
      ...(parts.createDirector ? { createDirector: parts.createDirector } : {}),
      ...(showStory ? { story: showStory, saveStory: (story: ShowStory) => saveShowStory(story), creatorName } : {}),
    });
    const storyTold = directed.storyForCohost();
    if (storyTold) setup += `

${storyTold}`;
    // Whether it makes small sounds while they talk: asked for by the studio. A voice that hears the room
    // plays the ones recorded in its voice, if this cohost has any; a chain voice makes its own in its
    // own voice once it is open (see murmurAtBreath), and never plays those.
    murmursOn = url.searchParams.get('murmurs') === 'on';
    if (murmursOn && !chainVoice) murmurs = await loadMurmurs(persona.id);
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
        (said, urgent) => {
          // (Under a production, nothing it remembers gives a blind cohost what the round has not revealed.)
          const text = directed ? directed.forCohost(said) : said;
          if (!text) return;
          return game ? cohost?.note(text, urgent === true) : cohost?.remember ? cohost.remember(text) : cohost?.note(text);
        },
        // What it was reminded of is kept with the recording, so whoever cuts the Shorts knows which lines lean on another day.
        (entry) => (entry.type === 'memory' || entry.type === 'memory-opening' ? keep(entry) : log(entry)),
        Date.now(),
        Boolean(deckUsed),
        // A greeting, or a question to someone in the chat, is something to say now.
        (text) => cohost?.note(text, true),
      );
      // Who Am I rests on a player not knowing the card on their own head: nothing it remembers that
      // names a card of this deck reaches the cohost while one is on (see MemoryDesk.keepSecret).
      if (deckUsed?.format === 'who-am-i') {
        const cards = deckUsed.items;
        desk.keepSecret((text) => cards.filter((card) => namesCard(text, card)).map((card) => card.name), () => (game?.state() as { phase?: string } | undefined)?.phase === 'asking');
      }
      // A deck that hides something (a mystery draft's category, the things still to come) is kept from
      // what it remembers until it is out (see MemoryDesk.keepDeck).
      const seal = deckUsed ? deckSeal(deckUsed) : null;
      if (seal) desk.keepDeck(seal, () => secretOut(seal, game?.state() as { phase?: string; goal?: string } | undefined));
      // What it remembers that matters here goes in with the instructions, so it is there from the first word.
      const about = deckUsed ? [deckUsed.title, (deckUsed as { topic?: string }).topic, (deckUsed as { noun?: string }).noun].filter(Boolean).join(' ') : '';
      // (With the deck's title: in a game, one running joke that was made on this same deck comes back.)
      const remembered = await desk.opening(about, Date.now(), deckUsed?.title ?? '').catch(() => '');
      const told = remembered && directed ? directed.forCohost(remembered) : remembered;
      if (told) setup += `\n\n${told}`;
    }
    // The stream's chat. "restream" is every chat Restream gathers, in one; anything else is the link
    // of a YouTube stream, read directly.
    const stream = (url.searchParams.get('chat') ?? '').trim();
    const chatLog = (what: string) => {
      log({ type: 'trace', what });
      chatDesk.readerSaid(what);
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
    // With a stream's chat being read, its word for the people watching is one more of its online
    // words (see chatWord in cohost/persona.ts). With no chat there is nobody to turn to, and a line
    // said to the chat is a line cut out of a Short.
    const forChat = chatReader ? chatWord(persona) : '';
    if (forChat) setup += `\n${forChat}`;
    // Hear the creator as they speak: a memory can reach the cohost before it answers, and the game
    // gets their moves even when the voice service misses them.
    void parts.openEars(
      (written, final, _ms, timing) => {
        // With where the time went, so a slow first reading of a one-word move can be traced to its cause.
        log({ type: final ? 'ears-heard' : 'ears-hearing', text: written, ...(timing ? { timing } : {}) });
        // (The log keeps what the transcriber wrote; everything after this reads what they said.)
        const text = hisWords(written);
        if (final && text !== written) log({ type: 'trace', what: `ears: read "${written.slice(0, 40)}" as "${text.slice(0, 40)}"` });
        if (final) {
          earsFinalAt = Date.now();
          hearing = { text: '', done: 0 };
          moveHeard = null; // by the time the sentence is final the service is about to move by itself
          heardLocally(text, timing);
          // (An answer begun at their pause that this did not confirm is dropped: see talkAtPause.)
          if (earlyLine) dropEarlyLine('the final reading did not go on to it');
        } else {
          // (Nor is the sentence so far when it is only the room: see roomScrap.)
          if (roomScrap(text, timing)) return void endEarly();
          earsSaying = { text, at: Date.now() };
          if (timing?.pause) tookAShot(text);
          desk?.hearing(text);
          hearingMoves(text);
          if (timing?.pause) moveAtPause(text);
          // (The small sound first: what it said under them goes with an answer begun at the same pause.)
          if (timing?.pause) murmurAtBreath(text);
          if (timing?.pause) talkAtPause(text);
          endEarly();
        }
      },
      (what) => log({ type: 'trace', what }),
      // In Who Am I the ears are told the names on the deck's cards, inside the question a guess is
      // asked as: "and my door." became "Am I Thor?", and no yes or no changed (see whoAmIHotwords).
      // Nothing for the auction or the mystery draft: a hint made of bids misread "Yup." as "Nope."
      deckUsed?.format === 'who-am-i' ? { hotwords: whoAmIHotwords(deckUsed.items.map((item) => item.name)) } : {},
    ).then((opened) => {
      if (ended) opened?.close();
      else ears = opened;
    });
    used.model = model;
    log({ type: 'model', model });
    // Who is who in this log, for whoever reads it as a dialogue later (scripts/game-log.ts).
    log({ type: 'names', creator: creatorName, cohost: persona.name });
    // Whose session this is and on which deck, for whoever reads the logs of earlier sessions (see cohost/worn.ts).
    log({ type: 'session', persona: persona.id, personaVersion, close: closeForLog(close), ...(chosen.fellBack ? { fellBack: chosen.fellBack } : {}), ...(chosen.language ? { language: chosen.language } : {}), ...(deckUsed ? { deck: deckUsed.id, title: deckUsed.title } : {}) });
    // This week's topics, as the planner last left them on file: something it can bring up itself.
    // (Nothing is looked up from a session.)
    void keptTrends().then((found) => (topics = found.slice()), () => undefined);

    /**
     * The open-talk clock (see cohost/initiative.ts). With no game on, and once a game is over for the
     * rest of the session, the cohost starts things itself: when nobody has sounded for eight to ten
     * seconds it is asked for a line of its own. A new thread of a kind dealt here, at most one a
     * minute; in between, a line that stays on what the two of them were on. Never two in a row
     * without their answer. While a game is being played this does nothing: the gaps of a game that
     * are the cohost's to fill are dealt by the game.
     */
    const openTalk = () => {
      // (YAPPED_INITIATIVE=off is for a scripted session that counts its own lines.)
      if (ended || !cohost || env('YAPPED_INITIATIVE') === 'off') return;
      // (Never over a clip: the pause is its way in, see clipPaused.)
      if (watch.playing()) return;
      // (Offstage, listening, muted, or an occasional contributor that has spoken lately: see production/direction.ts.)
      if (directed && !directed.mayStartItself()) return;
      const now = Date.now();
      if (game) {
        if ((game.state() as { phase?: string }).phase !== 'finished') return;
        // (The game's own last lines come first: the verdict, the reaction the video ends on.)
        finishedAt ||= now;
        if (now - finishedAt < AFTER_A_GAME_MS) return;
      }
      const sounding = cohost.floorBusy() || now < audibleUntil || now < readerUntil || heldOutput.length > 0;
      if (!mayStartItself({ micQuietMs: now - micLoudAt, earsBusy: set.earsBusy?.() === true, sounding, chain: chainVoice, waitsOnThem: false })) return;
      // (Counted from when the voice was ready at the earliest. Before anybody has sounded every one of
      // the others is 0 but the voice's own reckoning, which starts when it was opened, not when it was
      // ready: on a voice that reckons from nothing it was asked for a line a second after connecting.)
      const quietMs = now - Math.max(cohost.quietSince(), micLoudAt, audibleUntil, readerUntil, cueAskedAt, textSentAt, talkFrom);
      // (What they said, by the best account there is: the producer's ears, which leave out the room, the
      // cohost's own voice coming back in and a transcriber's scrap; without ears, the voice service's;
      // and a typed line.)
      const theySpokeAt = Math.max(ears ? earsLineAt : serviceHeardAt, textSentAt);
      const due = initiative.due(now, { quietMs, theySpokeAt, itSpokeAt: replyStartedAt, talked: cohostLines.length > 0 || !!lastSaid });
      if (!due) return;
      const ask = (text: string, what: string, thread?: Thread) => {
        cueAskedAt = now;
        initiative.started(now, thread);
        // The first line it starts itself after a game is told how it called the game, so as not to
        // take that back (see calledGame in cohost/initiative.ts; rank 26, review of 2026-11-25).
        const called = game && !calledTold ? calledGame(game.logEntry().verdict) : '';
        if (game) calledTold = true;
        log({ type: 'initiative', kind: thread ?? 'more', quietMs: Math.round(quietMs) });
        log({ type: 'trace', what: `nobody has spoken for ${(quietMs / 1000).toFixed(1)} s with no game being played: ${what}${called ? `, told: ${called}` : ''}` });
        cohost?.note(called ? `${text} ${called}` : text, true);
      };
      if (due === 'more') return ask(STAY_ON_IT, 'asked to stay on what they were talking about, with a line of its own');
      // Someone in the chat who left something open last time is asked after first (the desk words that itself).
      if (initiative.lastThread() !== 'chat' && desk?.idle(now)) {
        cueAskedAt = now;
        initiative.started(now, 'chat');
        log({ type: 'initiative', kind: 'chat', quietMs: Math.round(quietMs) });
        return;
      }
      // What there is to make a new thread of. Each is taken only once its kind has been dealt.
      const unread = chatUnread && now - chatUnread.at < CHAT_LINE_KEEPS_MS ? chatUnread : null;
      // (Three of its lines back at least, and never their latest line: see bitReady.)
      const theirLatest = lastSaid?.wholeJoke ?? lastSaid?.text ?? '';
      const bit = sessionBit && now - sessionBit.at >= BIT_AGES_MS && sessionBit.back < BIT_COMES_BACK && bitReady(sessionBit, linesSaid, theirLatest) ? sessionBit : null;
      // While an item is on, it is the topic: offered once, and none of this week's topics over it.
      const onNow = itemBrief && itemOffered !== itemBrief.id ? itemBrief : null;
      const topic = itemBrief
        ? onNow
          ? {
              topic: () => {
                itemOffered = onNow.id;
                return { topic: onNow.title, what: onNow.summary ?? (onNow.text ? `${onNow.author ?? 'Someone'} wrote: "${onNow.text}"` : `It is from ${onNow.source}.`) };
              },
            }
          : {}
        : topics.length
          ? { topic: () => topics.splice(Math.floor(Math.random() * topics.length), 1)[0] ?? null }
          : {};
      const { kind, cue } = initiative.thread({
        theirs: () => desk?.toAskAfter(now) ?? null,
        ...topic,
        ...(unread
          ? {
              chat: () => {
                chatUnread = null;
                return unread;
              },
            }
          : {}),
        bit: () => {
          if (!bit) return null;
          bit.back += 1;
          return bit.text;
        },
        // (A joke from another day is for people who were there, and this is talk, not a Short.)
        oldBit: () => desk?.bitFromBefore(now) ?? null,
      });
      ask(cue, `asked to bring something up itself (${kind})`, kind);
    };
    /**
     * What the cohost was shown of its own voice as its instructions were put together: the first lines
     * it read, an example for each moment and the exchanges planted as its own. It is drawn afresh for
     * every connection (Gemini Live reconnects every ten minutes or so), and a line it recites can only
     * be traced to the draw that is in the log (see shownAtStart in cohost/persona.ts).
     */
    const traceShown = () => {
      const shown = shownAtStart();
      log({ type: 'trace', what: `shown at start: first read ${shown.sound}; examples ${shown.examples.join(' | ')}; planted ${shown.planted.map((turn) => `${turn.creator} / ${turn.cohost}`).join(' | ')}` });
      // (And the lines among them it could recite, kept so that a line of its own can be set against
      // them: see recitable in cohost/persona.ts and recited in cohost/worn.ts.)
      shownLines = recitable();
    };
    // The studio went away while this was being set up (a phone that locked): nothing is opened for nobody.
    if (ended) return;
    const board = game?.state();
    let voiceGame: string | undefined = board?.format;
    if (board?.format === 'who-am-i' && 'guesser' in board) voiceGame = 'who-am-i-turns';
    if (board?.format === 'blind-auction' && board.secret) voiceGame = 'mystery-draft';
    // The names of the deck's things, for finding the takes in play and never shown as they are: a take
    // is shown when the game is about its topic (the creator's decision of 2026-11-25), and "Build your
    // Marvel team" names none of the heroes in it. Not where the things are what the game hides: the
    // cards on their heads, the mystery draft's category, the top ten's list. A take on one of them
    // would give it away.
    //
    // In every game played today the deck's things are sealed until they are read out (the auction and
    // the ranking read them one at a time; the duels draw their secrets from them), and a take shown by
    // one of them tells the cohost that thing is coming: the seal that guessing what is still to come
    // (rank 42) was settled to keep. The takes reach those games another way: the writer of its wants is
    // handed every take before the game, so a Thor take is in how much it wants Thor when Thor is read.
    // So no items are passed for any game now; a format whose things are all on the table from the start
    // would pass them here. (Review of 2026-11-25.)
    // (The same formats the memory desk keeps sealed: see SEALED_FORMATS.)
    const sealedFormats = SEALED_FORMATS;
    const deckItems = deckUsed && !sealedFormats.has(deckUsed.format) && voiceGame !== 'mystery-draft' ? deckUsed.items.map((item) => item.name) : [];
    // The examples an earlier session recited are its own: this one is shown the whole set again (see
    // retireExample in cohost/persona.ts, and recited below).
    forgetRetired();
    cohost = parts.openCohost(
      model,
      persona,
      setup,
      {
        onEvent: (event) => {
          // A reply nobody may hear (the cohost is muted, offstage, or listening and not invited) goes no
          // further: never played, recorded or shown, and the voice is told none of it was heard.
          if (directed?.drops(event)) {
            if (event.type === 'cohost-start') cohost?.interrupted(0);
            return;
          }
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
            // A hesitation or a reluctant concession may wait a moment, when this version keeps
            // expressive timing; never a move, nor while one is open on the board (see cohost/timing.ts).
            const pause = pauseBeforeReply({ hintMs: event.pauseMs, on: personaFeatures.expressiveTiming === true, gameMove, phase: (game?.state() as { phase?: string } | undefined)?.phase, quietMs: micLoudAt ? Date.now() - micLoudAt : Infinity });
            if (pause) {
              pauseUntil = Date.now() + pause;
              log({ type: 'trace', what: `its reply opens reluctant or hesitant: held ${pause} ms` });
            }
            afterReader(() => send(event), { latencyMs: event.latencyMs, gameMove });
          } else if (event.type === 'cohost-text' || event.type === 'cohost-done') afterReader(() => send(event));
          else send(event);
          // The same sentence may already have come from the producer's own ears: it keeps that start time.
          if (event.type === 'you-start') creatorStartedAt = Date.now() - lastEars.at < 3000 ? lastEars.startedAt : Date.now();
          else if (event.type === 'you-text') {
            serviceHeardAt = Date.now();
            serviceSaid = event.text;
            // Gemini writes their sentence down a piece at a time, each piece the sentence so far, and a
            // piece judged as the whole was a catch ("I said that", of "I said that was the best pick
            // tonight.") or their own day ("My son just walked"), which held the game and was kept to ask
            // about next time; and the sentence itself then fell in the judged window. So a piece is read
            // as a piece, and the whole is judged once: from the producer's ears (see heardLocally), or
            // without them when they stop (below). Review of 2026-11-25.
            if (model === 'gemini') {
              latestHumanWords = event.text;
              tookAShot(event.text);
            } else tookAShot(event.text, true);
            // Without ears of the producer's own, the service's account of the sentence is all there is.
            if (!ears) lastSaid = { text: event.text, at: Date.now(), nudged: lastSaid?.text === event.text ? lastSaid.nudged : false };
            // Grok/OpenAI emit the complete transcription here. Gemini streams partial words until you-stop.
            const heard = hisWords(event.text);
            if (!ears && model !== 'gemini') game?.onSpokenTurn?.('creator', heard, creatorStartedAt);
            const moved = tookMove(heard, (game) => game.onCreatorSaid(heard, creatorStartedAt));
            // (With ears of the producer's own, the question is noted from their account: see heardLocally.)
            if (!ears && model !== 'gemini') {
              askedIt(heard, moved);
              theyAnswered(heard, moved, creatorStartedAt);
              if (isBoast(heard)) boastHeard(heard, false);
            }
          }
          else if (event.type === 'you-stop' && !ears && model === 'gemini') {
            // (Their whole sentence, judged once: see you-text above.)
            tookAShot(hisWords(serviceSaid), true);
            game?.onSpokenTurn?.('creator', hisWords(serviceSaid), creatorStartedAt);
            askedIt(hisWords(serviceSaid), creatorMovedAt >= creatorStartedAt);
            theyAnswered(hisWords(serviceSaid), creatorMovedAt >= creatorStartedAt, creatorStartedAt);
            // (A boast the patterns know is held from the whole sentence, as it is from the ears' account.)
            if (isBoast(serviceSaid)) boastHeard(hisWords(serviceSaid), false);
          }
          else if (event.type === 'ready' && game) {
            game.start();
            // (Held at a safe boundary, the game stands still: see production/direction.ts.)
            ticker = setInterval(() => (directed?.ticks() ?? true) && game?.tick(), TICK_MS);
          }
          // With no game on, and once a game is over, a quiet stretch is when the cohost brings
          // something up itself (see openTalk). Looked at once a second: its waits are in seconds.
          if (event.type === 'ready' && !talkTicker) {
            talkFrom = Date.now();
            talkTicker = setInterval(openTalk, 1000);
            talkTicker.unref?.();
          }
          if (event.type === 'ready') traceShown();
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
          const ms = (pcm.length / (LIVE_SAMPLE_RATE * 2)) * 1000;
          if (directed && !directed.audible()) {
            // Not played; but the reply the mute stopped is still as long as it is, and the words kept of
            // it are the share that was heard (see cohost-done).
            if (replyOpen && currentReply === mutedCut) replyAudioMs += ms;
            return;
          }
          voiceHeard = true;
          replyAudioMs += ms;
          queuedAudioMs += ms;
          afterReader(() => {
            queuedAudioMs = Math.max(0, queuedAudioMs - ms);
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
            (directed && !directed.mayReact()) ||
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
        onTrace: (what) => {
          log({ type: 'trace', what });
          // (A connection made again is told its instructions afresh, and draws its examples again.)
          if (what === 'reconnected') {
            traceShown();
            // (And the show's story, which a fresh connection was not there for.)
            const story = directed?.storyForCohost();
            if (story) cohost?.remember?.(story);
            // (And the item on now, which may not be the one its setup was written with.)
            if (itemBrief) tellItem(itemBrief);
          }
        },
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
        // All of the line being spoken has been written: a move in its last sentence is read now, and
        // not when the turn ends (see spokenMoves). Behind the reader like the words themselves, so it
        // reads the line as far as it has been passed on, and never ahead of it.
        onWritten: () => afterReader(() => spokenMoves(false, true)),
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
        ...(deckItems.length ? { deckItems } : {}),
        creatorTalking: () => Date.now() - micLoudAt < 600, creatorSaidSince, holdsFloor: () => game?.expectsCohostMove?.() === true,
        // What the microphone knows sooner than the ears or the voice service: how long they have been
        // quiet, and when their voice was last on it.
        creatorQuietMs: () => Date.now() - micLoudAt,
        // (Their own voice only: a voice that hears the room does not answer its own line coming back
        // in through a phone's speaker, and a cue is not made to wait for that. See ANSWER_SECOND_MS.)
        creatorLastVoiceAt: () => theirVoiceAt,
        // A move the game took from the last thing they said (the stretch of speech now or last on the
        // microphone, or a typed line), that the cohost has not begun to answer. (Eight seconds on, the
        // game has asked for the answer itself or moved on.)
        moveJustMade: () => creatorMovedAt > replyStartedAt && creatorMovedAt >= speechStartedAt - 200 && Date.now() - creatorMovedAt < 8000,
        // A sentence its writer wants said, held up to the board first (see Game.vetLine).
        vet: (sentence) => game?.vetLine?.(sentence) ?? null,
        // On a chain, a sentence with an online word or a stand-in swear in it once the share is spent
        // (see createSlangCount; rank 11, wired since the review of 2026-11-25).
        // (Not the game's count once the game is over: that count starts again at the next finished line,
        // and the first line after a game is a new stretch already.)
        slangSpent: (sentence: string) => {
          const over = slangStretch.playing && !!game && (game.state() as { phase?: string }).phase === 'finished';
          // (On a clean channel a swear is never said: see createSlangCount's swore.)
          return !!slang && (slang.swore(sentence) || (!over && slang.spentNow() && slang.carries(sentence)));
        },
        // On a chain, the category of a secret deck once it is out, for its habit note in the read-back
        // (see habits in chain-voice.ts; rank 20, mystery-sonnet-scripted).
        category: () => {
          const board = game?.state();
          return board?.format === 'blind-auction' && board.secret ? (board.goal ?? '') : '';
        },
        // Their name as the reader says it, so a line that calls them by it again too soon is known.
        // (A writer also reads it from the setup's sentence, which is only there when there is a name.)
        ...(creatorName ? { creatorName } : {}),
        // Until when the studio goes on playing what the cohost has been sent. Its own reckoning ends a
        // line when the sound was handed over; a line that waited behind the reader (or a beat) sounds
        // later than that, by as much of it as is still waiting (see queuedAudioMs), and the next reply
        // must not be timed from the earlier end. (Nor from before the end of a small sound of its own
        // under their talk: see murmurAtBreath.)
        // (Its phrases worn out on this deck in earlier sessions: until 2026-11-25 the chain had a place for
        // them and nothing handed them over, so only Gemini's note after the fact knew of them.)
        wornBefore: () => wornRuns,
        soundingUntil: () => Math.max(queuedAudioMs > 0 ? Math.max(audibleUntil, heldUntil(), Date.now()) + queuedAudioMs : audibleUntil, murmurPlayed?.ends ?? 0),
        // A chain voice that makes no sound (silence the length of the line, nothing paid for: see
        // chain-voice.ts), for a scripted test session that asks for it with silent=on. The engine's
        // YAPPED_CHAIN_VOICE=silent does the same for every session.
        ...(isTest && url.searchParams.get('silent') === 'on' ? { silentVoice: true } : {}),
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
    // Every way it can be asked for a line passes participation and the mute (see production/direction.ts).
    cohost = directed.guard(cohost);
    // A chain voice makes its small sounds in its own voice, now, if it has not before (see murmurAtBreath).
    if (murmursOn && chainVoice) extras().murmurs?.();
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
        // While a clip plays the voice and the ears get silence of the same length, and the mic is not
        // listened to, so nothing of the clip's sound counts as the creator talking.
        if (watch.gated()) {
          const quiet = watch.silence(buf.length);
          ears?.hear(quiet);
          cohost?.appendAudio(quiet);
          return;
        }
        ears?.hear(buf);
        cohost?.appendAudio(forService(buf, hearMic(buf)));
        endEarly(); // after the quiet block has gone up
        // Their voice again after the pause an answer was begun at: what they said then was not all of it
        // (see talkAtPause). (Not its own small sound coming back in while it plays: if they did go on
        // under it, the final reading has more words, and that drops it.)
        if (earlyLine && micLoudAt > earlyLine.at && !(murmurPlayed && micLoudAt <= murmurPlayed.until)) dropEarlyLine('they went on talking');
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
    if (command.type !== 'frame' && command.type !== 'playback-gaps' && command.type !== 'talk-over' && command.type !== 'reader-played') log({ from: 'creator', ...command });
    // The studio's talk-over decisions and their evidence, checked first like the playback counters (see talk-over-log.ts).
    if (command.type === 'talk-over') {
      const entry = talkOverEntry(command);
      if (entry) log({ from: 'creator', ...entry });
    }
    // Direction, the mutes, participation, hold and marks (see production/direction.ts). A cohost retired for
    // its budget stays offstage (budget/retire.ts).
    if (refusedWhileRetired(lifespan.retiredBy() !== null, command)) return;
    // The creator's own leave-out marks are also shown to the clip's watch (see watching.ts), so its own
    // marks never fight his. His end mid-clip starts its own stretch again, after his.
    const reopen = command.type === 'mark' ? watch.onCreatorMark(command.kind) : null;
    const markAt = command.type === 'mark' && Number.isFinite(command.atEpochMs) ? command.atEpochMs : 0;
    if (directed?.command(command)) {
      if (reopen === 'open') ownMark('exclude-start', Math.max(Date.now(), markAt + 1));
      return;
    }
    if (command.type === 'item') return void itemCommand((command as { item?: unknown }).item);
    if (command.type === 'watching') return void watchingCommand(command);
    if (command.type === 'text' || command.type === 'game') recording.note({ from: 'creator', ...command });
    if (command.type === 'text' && typeof command.text === 'string' && command.text.trim()) {
      const text = hisWords(command.text.trim().slice(0, 2000));
      // (An answer begun at their last pause is not the answer to this: see talkAtPause.)
      if (earlyLine) dropEarlyLine('they typed a line');
      // The game goes first, so anything it has to tell the cohost about this line travels with the line.
      const moved = tookMove(text, (game) => {
        game.onSpokenTurn?.('creator', text, Date.now());
        game.onCreatorSaid(text, Date.now());
      });
      const answered = gameAnswered; // by the game itself, with words handed to the voice (see giving)
      tookAShot(text, true);
      // A boast the patterns know is held from a typed line as from a spoken one (see boastHeard): until
      // now only the producer's ears looked for one, and a typed or scripted game never had any.
      if (isBoast(text)) boastHeard(text, false);
      askedIt(text, moved || answered);
      theyAnswered(text, moved || answered, Date.now());
      // (A typed line gets what a spoken one does: where the game stands for a cohost that only reads,
      // and the same instant answer to a bare bid or to a line the game has fixed words for.)
      if (!answered) whereItStands();
      if (!answered && quickAnswer(text) !== 'said') {
        textSentAt = Date.now();
        cohost?.sendText(text);
      }
    } else if (command.type === 'interrupted' && Number.isFinite(command.playedMs)) {
      const heardMs = Math.max(0, command.playedMs);
      const reply = Number.isInteger(command.reply) ? command.reply! : currentReply;
      // A voice in the microphone during this reply was the creator's, not an echo. (Not so when it was
      // the emergency mute that stopped it: nobody talked.)
      if (command.muted !== true) talkedOverAt = Date.now();
      // The studio has stopped playing it: it cannot be heard any more, whatever of it is still arriving.
      if (reply === currentReply) {
        cutReply = reply;
        cutHeardMs = heardMs;
        if (command.muted === true) mutedCut = reply;
        audibleUntil = Math.min(audibleUntil, Date.now());
      }
      recording.cut(reply, heardMs);
      // Only the reply the cohost is on now needs correcting in its memory; an older one is already behind it.
      if (reply === currentReply) cohost?.interrupted(heardMs);
    } else if (command.type === 'held' && Number.isInteger(command.reply)) {
      // The studio stopped the reply as it began, under the creator's voice, and will start it again
      // when they finish (or report it cut off if they do not). Until then it is still the cohost's line.
      recording.held(command.reply);
      if (command.reply === currentReply && currentReply !== cutReply) {
        talkedOverAt = Date.now(); // the voice in the microphone now is the creator's, not an echo
        audibleUntil = Math.max(audibleUntil, Date.now() + 1500);
        cohost?.heldBack?.(false);
      }
    } else if (command.type === 'reader-played') {
      // When a reader line was heard: logged with its delay, and the recording placed by it, not the guess.
      const entry = readerPlayed.played(command);
      if (entry) {
        log({ from: 'creator', ...entry });
        recording.played(-(entry.line as number), entry.atEpochMs as number, true);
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
      // The start time comes from this machine's own clock: a moment ago, or when the capture began (see captureStartBelievable).
      if (project && captureStartBelievable(command.startedAtEpochMs, project.createdAt)) {
        recording.attach(project.dir, command.startedAtEpochMs, connectionId);
        // Which show this session belongs to, so everything made from it lands on the right channel.
        void getChannel(url.searchParams.get('channel') ?? undefined)
          .then((channel) => writeSessionInfo(project.dir, { channel: channel.id, ...(isTest ? { test: true } : {}), persona: personaUsed?.id ?? channel.persona, ...(personaUsed ? { personaVersion } : {}), creator: creatorUsed || channel.creator }))
          .catch(() => undefined);
        if (deckUsed) void fs.promises.writeFile(path.join(project.dir, 'deck', `${deckUsed.id}.json`), JSON.stringify(deckUsed, null, 2)).catch(() => undefined);
        if (production) void production.record(project.dir, command.startedAtEpochMs).catch(() => undefined);
        directed?.attach(project.dir, command.startedAtEpochMs);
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
      // A line the creator picked on the desk was already a candidate once: it is not checked as one again.
      if (command.picked === true) pickChat(command.who.trim().replace(/\s+/g, ' ').slice(0, 40), command.text.trim().replace(/\s+/g, ' ').slice(0, 300));
      else chatSaid(command.who, command.text, typeof command.gift === 'string' ? command.gift : '');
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
