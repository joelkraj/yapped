import { createHash } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { LIVE_SAMPLE_RATE, type Persona } from '@yapped/shared';
import { LAUGH_EVERY_MS } from '../cohost/laughs.js';
import { MURMUR_LINES } from '../cohost/murmurs.js';
import { buildSystemPrompt, rehearsal, STAND_IN_SWEARS } from '../cohost/persona.js';
import { openingPauseMs } from '../cohost/timing.js';
import { runsOfThree } from '../cohost/worn.js';
import { projectsDir } from '../config.js';
import { env } from '../env.js';
import { lineAim } from '../game/player.js';
import { cohostGivesUp, numberInWords, numbersIn, readCohostBid, readSpokenMove } from '../game/spoken.js';
import { readAnswer } from '../game/who-am-i.js';
import { UserError } from '../http-util.js';
import { claudeClient, claudeCost } from '../llm/claude.js';
import type { LiveCohost, LiveCohostHandlers, LiveCohostOptions } from './grok-voice.js';
import { cutOffNote, heardOf, type Spoken } from './heard.js';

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
 *
 * Because every word passes through here before it is a sound, what a voice model can only be asked
 * for is done in code (2026-11-25, from three real games held against the most-watched two-host game
 * Shorts): how many sentences of a reply are said, the creator's name called again too soon, a sentence
 * leaning on a phrase it has worn out, a line that hands the turn back, a sentence that contradicts the
 * board. And its first sound waits for its own last line to have been heard and for the creator's
 * voice to stop: 16 of the 22 times it was cut off in those games, it was by its own next reply.
 */

export type ChainWriter = 'sonnet' | 'haiku' | 'sol';

/**
 * Who writes. The prices are dollars a million tokens, in and out (what is read from the cache costs a
 * twentieth of `inUsd` on both services). `most` is how many sentences of a reply are said: usually,
 * and when the producer has said to let it run.
 *
 * One is the usual since 2026-11-25. Between bids the hosts of the reference Shorts say one short
 * sentence in 66% of their lines (median 7 words, 13 at the 90th percentile); on the chain one sentence
 * was 4 to 8% of lines and three or more 20 to 51%. A second is let through in code (see `room` in
 * reply()), and a first sentence of a few words ("No.") is not counted.
 *
 * `aheadMs` is how long before the end of its own line the answer to what came in during the line
 * starts being written, so that its first sound is ready as the line ends: a little under what each
 * writer and the voice took to a first sound in scripted games (2026-11-24: Haiku 0.83 s, Sol 1.35 s,
 * Sonnet 1.62 s).
 */
const WRITERS: Record<ChainWriter, { model: string; by: 'claude' | 'openai'; inUsd: number; outUsd: number; most: [usual: number, long: number]; aheadMs: number }> = {
  // (Sonnet's lines ran to a median of nine words in its first real game, against five in the Shorts this is measured against.)
  sonnet: { model: 'claude-sonnet-5-5', by: 'claude', inUsd: 2, outUsd: 10, most: [1, 3], aheadMs: 1500 },
  // (Haiku wrote a line of 46 words in its first game, and was talking for 58% of its first real one.)
  haiku: { model: 'claude-haiku-5-5', by: 'claude', inUsd: 0.1, outUsd: 0.5, most: [1, 3], aheadMs: 800 },
  // (Sol was already at three words a line in a scripted game: for it the cap is a ceiling it rarely meets.)
  sol: { model: 'gpt-6.2-sol', by: 'openai', inUsd: 2, outUsd: 10, most: [1, 3], aheadMs: 1300 },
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
/** A sentence held back to see what follows it (a small word before a question, a phrase it has worn out) is said after all when nothing follows for this long. */
const SPARE_WAITS_MS = 250;
/** How often a second sentence is let through when nothing else calls for one: about one reply in four. */
const SECOND_SENTENCE_CHANCE = 0.25;
/**
 * A first sentence of this many words or fewer is not counted as the one sentence: "No." before the
 * reason, and the echo before the jab. (Counted, it would cut one of the best lines in the real
 * sessions, Sonnet's "A hot tub? That's just soup.", down to its first three words.)
 */
const OPENER_WORDS = 3;
/** A line that is not let run takes no new sentence once it has this many words: seven is ordinary in the reference Shorts and thirteen is the 90th percentile. */
const WORDS_BEFORE_CUT = 12;
/** When their line was five words or fewer and no move or question, a reply of one to three words is dealt this often. */
const SHORT_REPLY_CHANCE = 1 / 3;
const SHORT_LINE_WORDS = 5;
/** Their name called out is not called out again for this long (Haiku's first real game: the name in 35 lines of 50). */
const NAME_AGAIN_MS = 90_000;
/** Its next reply does not sound until its last one has been heard, and this much more. It waits no longer for that than the second figure. */
const AFTER_ITS_LINE_MS = 150;
const ITS_LINE_AT_MOST_MS = 20_000;
/**
 * A reply that is not a move does not start under the creator's voice: its first sound waits for this
 * much quiet at the microphone (the ears' own half second), looked at this often, and for no longer
 * than the last figure. In three real games its first sound fell inside their speech on 16 to 22% of
 * lines, against 6% on Gemini Live: they start again 1.0 to 1.9 s after their own pause when nothing comes.
 */
const QUIET_BEFORE_SOUND_MS = 450;
const QUIET_POLL_MS = 40;
const QUIET_WAIT_MS = 2500;
/**
 * The silent voice, for test games: about this long a character, the first of it this long after it
 * is asked for (ElevenLabs measured 221 ms), in pieces of this much sound this far apart (a real
 * line arrives four to five times faster than it plays).
 */
const SILENT_MS_PER_CHAR = 65;
const SILENT_FIRST_SOUND_MS = 200;
const SILENT_PIECE_MS = 100;
const SILENT_PIECE_EVERY_MS = 20;
/**
 * The bare lines of an auction (a number, "Take it.") and its small sounds under the creator's talk
 * are made once in its voice and kept on this computer, this many takes of each, and played from there
 * (see keptTakes). Two, so that the same take is never heard twice running: a sound made beforehand
 * and heard again soon after is what made the recorded laugh sound canned (rank 41 of 2026-11-25).
 */
const TAKES_EACH = 2;
/** A take shorter or longer than this once its silence is cut off is not the words, and is not kept. */
const TAKE_MIN_MS = 100;
const TAKE_MAX_MS = 2500;
/** Quieter than this (about -46 dB) at either end of a take is the voice service's silence, cut off down to this much of it. */
const TAKE_FLOOR = 160;
const TAKE_PAD_MS = 30;
/** After this many takes in a row could not be made, no more are asked for in this session. */
const TAKE_FAILURES = 3;
/**
 * A line begun at their first pause (see heardEarly) is not heard until the final reading has said
 * that those were their words. The final comes 0.53 s after their last sound on a short line, 0.99 s on
 * a long one and 1.62 s at the ninetieth percentile (ears replay of 2026-11-25). A line still not
 * confirmed this long after it was begun is dropped.
 */
const EARLY_HOLD_MS = 4000;

/**
 * Whether the voice is the silent one: no request to ElevenLabs, and silence the length the words
 * would take in its place, so a test game costs nothing to voice and many can run at once. Set
 * YAPPED_CHAIN_VOICE=silent where the engine runs, or pass `silentVoice` when opening it.
 */
export const silentVoice = (options: { silentVoice?: boolean } = {}) => options.silentVoice === true || env('YAPPED_CHAIN_VOICE') === 'silent';

/** Whether there are the keys for it: a writer's always, and a voice's unless the voice is the silent one. */
export const chainReady = (writer: ChainWriter = 'sonnet', options: { silentVoice?: boolean } = {}) =>
  (silentVoice(options) || !!env('ELEVENLABS_API_KEY')) && (WRITERS[writer].by === 'openai' ? !!env('OPENAI_API_KEY') : !!(env('ANTHROPIC_API_KEY') || env('ANTHROPIC_AUTH_TOKEN')));

const HOW_WORDS_BECOME_SOUND = `HOW YOUR WORDS BECOME SOUND
Whatever you write is said out loud by a voice the moment you write it, so write only the words you say: no stage directions, no asterisks, no emoji, no quotation marks round your own line, no "Gremlin:" in front of it.
The voice can act. Now and then, where a person really would, put ONE of these in square brackets where it happens: [laughs] [chuckles] [sighs] [gasps] [groans] [whispers] [sarcastically] [excited] [annoyed] [deadpan]. Most lines have none. Never two in a line, and never one to decorate a line that is not felt.
You are not hearing the creator's voice: their words reach you written down by a transcriber. It mishears now and then, and it cannot tell you their tone. If a line of theirs makes no sense, say "Huh?" or "What?" the way anyone would.
A line that starts with PRODUCER: is the producer in your ear, not the creator. Nobody else hears it. Never answer it out loud and never repeat it.`;

/**
 * How much it says, whatever the game. "One sentence" took the place of "a full sentence is the
 * exception" on 2026-11-25: that had been written because Sonnet ran to nine words a line, and what
 * the reference hosts say between bids is one plain sentence (66% of lines, median 7 words), not
 * fragments. The cap that keeps the length from creeping back is in code (see `room` in reply()).
 * The name: about once a Short in the references, where "about one line in eight" stood here before.
 * (The words to avoid at the end of a line, and the small words it opens on, are in code below and
 * not here: a word named in what it is told gets said. That is why the one-or-two-word sentence is
 * described with "no" and "oh" and not with "okay", which it opens on too often as it is.)
 */
const HOW_MUCH_YOU_SAY = `HOW MUCH YOU SAY
One sentence. A second about one line in four, when they asked you something or you are giving a reason. Three only when the producer says to let it run. Seven words is ordinary, thirteen is long. A size the producer gives you is a limit, not a suggestion: "three to six words" is at most six words.
When a line answers them it may start with its own one-or-two-word sentence (the flat no, the oh): that is the fastest thing you can say.
Never close a line by telling them what to do next or wishing them luck. Say your thing and stop.
Their name is for three moments, at most twice a game: when a decision is theirs, when you give them real credit, or on the last line.
A thing you have said twice is spent. Make the point a new way or make a new point.`;

/**
 * How the game in play sounds between two people. One block a game (2026-11-25): the auction's
 * thirteen lines used to go to every game and to open talk, Who Am I included.
 *
 * The auction, from fifteen Makeshift auction Shorts and the first chain games held against them.
 * A sum said in passing is 3.5 times a Short there, and the engine's reader takes it as talk in the
 * shapes named here, so the old ban on any number but a bid is gone. A bid weighed out loud is the
 * one line that may answer a bid with neither a number nor a give-up, and only when the game asks
 * for it. The example of what it was up to no longer has a price in it: a number it says is read
 * as a bid.
 *
 * A secret deck (the mystery draft) differs in two places: there is talk before the first number on
 * 59 of 61 items in The Last Picks, against one in eight in the build-off, and after a sale nobody
 * gives a verdict on the thing, because nobody knows what it is good for.
 *
 * ("Take it. Enjoy your movies." and "I never wanted it. I wanted you to pay." were quoted here until
 * 2026-11-25: bunker words on every deck, and the second with Gremlin's own example came to three times
 * in one prompt. What it was up to is described instead.)
 *
 * (With a secret deck, "more often than not" a line on a thing before any number until the review of
 * 2026-11-25: the same prompt carries the auction's own rule of about a third of the time, and the two
 * disagreed. The three mystery test games spoke on 100, 100 and 83% of items (mystery-sonnet-scripted
 * on 7 of 7), the muted drafts on 59%: rank 9.)
 *
 * (With a secret deck, their number said back as a question just before a give-up is not a bid, since
 * 2026-11-25: the commonest small reaction to a bid in the muted drafts, 15 lines in 9 of 10 Shorts, and
 * the line above kept a writer from starting with their number, so none of its give-ups did it,
 * mystery-gemini-scripted 5.1-6.0. Described, not quoted: a quoted line comes back word for word.)
 */
const auctionPlay = (secret: boolean) => `HOW TWO PEOPLE PLAY THIS ON CAMERA
Watch two friends do it: the bids are tiny ("Six." "Seven." "Take it.") and the talk between them is one plain sentence at a time, often starting with "I".
A number at the start of a line, or after "I'll go", is a bid: say one that way only to bid.${secret ? ' Their own number said back as a question, just before you give the thing up, is not a bid.' : ''} A sum in passing comes after "have", "got", "paid", "spent" or "gone to".
When you raise in the middle of a bidding war, it is the number and nothing else, most of the time.
A line that answers their bid has one of two things in it: a higher number, or the words that give the thing up ("take it", "keep it", "it's yours", "I'm out"). A line with neither leaves the item hanging and the game waiting, unless the producer has asked you to think out loud first.
${secret ? 'About a third of the time, when a thing is read out, a word or two of your own on it before any number; the rest of the time the number alone.' : 'Now and then a word about the thing rides in front of your number.'}
When an item has gone, one short line that gives something away: what you were up to with the price${secret ? ' or how it feels ("I wanted that.")' : ', how it feels ("I wanted that."), or what you make of what they just bought'}. If they say something back, answer that, in a few words.
You disagree out loud, flatly, in three words, and you laugh out loud.`;

/**
 * Who Am I. Whisper wrote their "Am I" as "and my" or "My" six times in five sessions ("and my door."
 * for Thor). The answers of the reference players are one word at the median, and its own questions
 * are handed to it by the game.
 */
const WHO_AM_I_PLAY = `HOW TWO PEOPLE PLAY THIS ON CAMERA
Their words reach you written down, and the transcriber mishears names: "and my" at the start of a line is "am I". When they have the card, most of your lines are one word. When you have it, your line is the question you are handed.`;

/**
 * What a writer is told on top of the character: how its words become sound, how much to say, and how
 * the game in play sounds. `game` is the format the session passes to its voice ("blind-auction",
 * "mystery-draft" for a secret deck, "who-am-i" or "who-am-i-turns"); open talk and the other games
 * get no third block.
 */
export function spokenByAVoice(game?: string): string {
  const play = game === 'blind-auction' ? auctionPlay(false) : game === 'mystery-draft' ? auctionPlay(true) : game?.startsWith('who-am-i') ? WHO_AM_I_PLAY : '';
  return [HOW_WORDS_BECOME_SOUND, HOW_MUCH_YOU_SAY, play].filter(Boolean).join('\n\n');
}
/** The build-off's, for a script that tries writers on an auction (scripts/model-bakeoff.ts). */
export const SPOKEN_BY_A_VOICE = spokenByAVoice('blind-auction');

/**
 * All a writer is told before the conversation: the character, as for every voice, and then how its
 * words become sound. The character is built for a chain (2026-11-25): built for a voice that acts its
 * own lines, it told a writer that a bid changes by "your voice, not the words", and a writer's words
 * are all it has.
 */
export const chainSystem = (persona: Persona, showSetup: string, game?: string, deckItems?: string[]) =>
  `${buildSystemPrompt(persona, showSetup, 'voice', game, { chain: true, deckItems })}\n\n${spokenByAVoice(game)}`;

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

/**
 * Whether a sentence leans on three words in a row that two of its last eight lines already had, or
 * on one of `earlier`: the runs it wore out in earlier sessions on this deck (see ChainOptions.wornBefore).
 * A note about a habit can only ask ("ten years of food" was in 9 of Haiku's 11 lines in one stretch
 * of its first real game, and "Useless without supplies" came back in 8 lines of 4 sessions), so such
 * a sentence is not said: see `spare` in reply(). (The threes are made by the one rule in
 * cohost/worn.ts, so a run found in the logs is the same run here.)
 */
export function wornOut(sentence: string, lines: string[], earlier?: ReadonlySet<string>): boolean {
  const mine = runsOfThree(withoutTags(sentence));
  if (!mine.size) return false;
  if (earlier?.size && [...mine].some((run) => earlier.has(run))) return true;
  const before = lines.slice(-8).map((line) => runsOfThree(withoutTags(line)));
  return [...mine].some((run) => before.filter((had) => had.has(run)).length >= 2);
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A sentence without the creator's name where it is only called out: "Take it, Joel." "Joel, come on." A name that is part of what is said ("Joel's bunker") stays. */
export function withoutVocative(sentence: string, name: string): string {
  if (!name.trim()) return sentence;
  const who = escaped(name.trim());
  return sentence
    .replace(new RegExp(`,\\s*${who}(?=\\s*(?:[.!?…,]|$))`, 'gi'), '')
    .replace(new RegExp(`^((?:\\s*\\[[^\\]]*\\])*\\s*)${who},\\s*(\\S)`, 'i'), (_, lead: string, first: string) => `${lead}${first.toUpperCase()}`);
}

/**
 * Sentences that are filtered before they reach the voice. The words are here and not in what the
 * writer is told: a word named to it gets said.
 *
 * A small word alone before its own question in Who Am I ("Interesting. Am I a human?"): 21 of its 40
 * questions in real games opened on one, where 91% of the reference players' start on the question.
 */
const ONLY_FILLER = /^(?:okay|ok|alright|all right|interesting|got it|cool|good to know|right|hm+)[.!,…]*$/i;
/** A question about the card on its own head: its move, in Who Am I. */
const ASKS_ABOUT_ITSELF = /^(?:am|do|did|does|can|could|would|was|were|is|are|have|has|will|should)\s+(?:i|my|mine)\b[^?]*\?$/i;

/**
 * The words a note hands it to say as they are, whether the note says to stop after them, and whether
 * they are to have nothing in front of them. Who Am I hands its question or its guess this way ('Then
 * ask this, word for word: "..." Then stop and wait for their answer.'), and the session a line the
 * voice could not take straight away ('Your next line is exactly this, with nothing in front of it:
 * ...'). Such a sentence is a move: it is always said, however much came before it. (Counted as one
 * more sentence, the question or a flat guess, "I'm Thor.", came after a one-line reaction and was cut
 * three times in four.)
 */
export function handedIn(note: string): { words: string; stop: boolean; alone: boolean }[] {
  const out: { words: string; stop: boolean; alone: boolean }[] = [];
  for (const match of note.matchAll(/\bword for word: "([^"\n]{2,200})"(\s*Then stop\b)?/gi)) out.push({ words: match[1]!, stop: !!match[2], alone: false });
  for (const match of note.matchAll(/\bwith nothing in front of it: ([^\n]{2,200})$/gim)) out.push({ words: match[1]!.replace(/^"|"$/g, ''), stop: false, alone: true });
  return out;
}
/** A sentence as words alone, for setting it against words it was handed: "I'm Thor." and "I am Thor!" read alike. */
const asWords = (text: string) => ` ${withoutTags(text).toLowerCase().replace(/[’`]/g, "'").replace(/\bi'm\b/g, 'i am').replace(/[^a-z0-9' ]/g, ' ').replace(/\s+/g, ' ').trim()} `;
/** Whether a sentence says the words it was handed: all of them, or (for words of more than one sentence) a whole sentence of them. */
export function saysHanded(sentence: string, words: string): boolean {
  const mine = asWords(sentence);
  const handed = asWords(words);
  if (handed.trim().length < 2 || !mine.trim()) return false;
  return mine.includes(handed) || (mine.trim().split(' ').length >= 2 && handed.includes(mine));
}
/**
 * A sentence that only hands the turn back, wishes them luck or hurries them. Sonnet closed 5 of 41
 * lines of its first real game that way ("Beat it or don't." "Your move."), and the creator's rule is
 * that it never tells them to hurry, guess, decide or move on: pace is the edit's job.
 *
 * Since 2026-11-25 (rank 10 of the second run's judging), also a sentence that tells them to ask, or
 * how to: in who-sonnet-replay it said eight ("Okay, I'm ready. Ask me." "Take your time, I'm not
 * going anywhere." "Just say it as a question and I'll give you the answer.") and wrote fourteen more
 * that only the one-sentence cap cut, and no reference player says one. Such a sentence may run on
 * after a comma or an "and" ("Keep going, or ask me for a hint."): the opening is what hands it back.
 */
const LEADS_IN = String.raw`(?:(?:so|okay|ok|well|now|alright|all right|there|come on|yeah|then|fine|hey|whoa|hm+|bro+|du+de+)[, ]+)*`;
const RUNS_ON = String.raw`(?:,? (?:and|or|then|so) [\w' ,-]{1,40}|, [\w' -]{1,30})?[.!?…]*$`;
const HANDS_BACK = new RegExp(
  `^${LEADS_IN}(?:(?:it(?:'s| is) )?(?:still )?your (?:move|turn|go)|you(?:'re| are) up|good luck(?: with (?:that|it))?|beat (?:it|that)(?: or don'?t)?|go on,? (?:ask|guess|bid)|next question|ask away|hurry up|any day now|tick tock|we don'?t have all day|(?:the )?clock(?:'s| is) ticking` +
    `|take your time)${RUNS_ON}`,
  'i',
);
/**
 * And in Who Am I only, where the card is on their head: words that wait on their next question. Not in
 * an auction, where "Keep going" and "I'm ready" are a dare. "Go ahead" only with an ask in it: alone it
 * is the answer to "I can retune you", and a tease is answered (the creator's decision).
 *
 * The ask-me group ("Ask me.", "Hit me with one.", "You gonna ask me something?") is here and not in
 * HANDS_BACK since the review of 2026-11-25: there it ran in every game and in plain talk, and "Yeah, ask
 * me." in answer to "Can I ask you something?" was left out, never written again, and so was silence.
 * Rank 10's fault was Who Am I with the card on his head (who-sonnet-replay).
 */
const ON_THEIR_CARD = new RegExp(
  `^${LEADS_IN}(?:go ahead,? (?:and )?ask(?: me)?(?: (?:something|anything))?|keep (?:going|asking)|i'?m (?:all )?ready|i am ready|whenever you(?:'re| are)? (?:ready|want)|your card(?:'s| is) still (?:on|up|there|waiting)|(?:one|a) question at a time|one at a time|(?:i'?m )?(?:just )?waiting (?:on|for) (?:you|your|the) (?:next )?(?:question|move|turn|go)` +
    `|ask me(?: (?:something(?: else)?|anything|again|one|another(?: one)?|a (?:real )?(?:one|question)))?(?: (?:when(?:ever)? you(?:'re| are) ready|when you(?:'ve| have) got one|about (?:your|the) card|one at a time|for a hint))?` +
    `|hit me with (?:one|another(?: one)?|a question)|(?:are )?you (?:gonna|going to) ask(?: me)?(?: (?:something|anything|a question))?|(?:just )?say it (?:again )?as a question)${RUNS_ON}`,
  'i',
);
/**
 * A line of theirs that asks leave to ask ("Can I ask you something?"). Whatever the game, the answer
 * to it is let through: "Yeah, ask me." and "Ask away." are what it is for (review of 2026-11-25).
 */
export const ASKS_LEAVE_TO_ASK = /\b(?:can|could|may|let) (?:i|me) ask\b|\bask you something\b/i;
/** Of those, the one that answers a question of theirs ("Are you ready?" "I'm ready."), and is said then. */
const ANSWERS_THEIR_QUESTION = new RegExp(`^${LEADS_IN}(?:i'?m (?:all )?ready|i am ready)[.!…]*$`, 'i');
/** Whether a sentence hands them the turn: in any game, or (`onTheirCard`) the Who Am I ones too, unless it answers a question they just asked. */
export const handsBack = (sentence: string, onTheirCard = false, theyAsked = false) => {
  const clean = withoutTags(sentence).replace(/[’`]/g, "'");
  return HANDS_BACK.test(clean) || (onTheirCard && ON_THEIR_CARD.test(clean) && !(theyAsked && ANSWERS_THEIR_QUESTION.test(clean)));
};
/**
 * The sentence without a clause after a comma that hands them the turn, when what comes before it is
 * a thing of its own: "Yeah, I'm here, ask me." is "Yeah, I'm here." (2026-11-25, from the first run's
 * who-gemini-replay: "Yeah, still here, just waiting for your next question, bro."). The same sentence
 * when there is none.
 */
export function withoutHandBack(sentence: string, onTheirCard = false, theyAsked = false): string {
  for (let at = sentence.indexOf(', '); at >= 0; at = sentence.indexOf(', ', at + 2)) {
    const head = sentence.slice(0, at);
    const tail = sentence.slice(at + 2);
    if (withoutTags(head).split(/\s+/).filter(Boolean).length < 2 || !handsBack(tail, onTheirCard, theyAsked)) continue;
    return `${head}${/\?["')\]]*\s*$/.test(tail) ? '?' : /!["')\]]*\s*$/.test(tail) ? '!' : '.'}`;
  }
  return sentence;
}

/**
 * A laugh written as a word at the start of a sentence ("Ha, retune me all you want."): the voice says
 * it as the word. In who-sonnet-replay (2026-11-25) 5 of 48 lines opened on it, and the habit note,
 * which waits for two in four lines, came after the fifth (rank 12 of the second run's judging). So the
 * word comes off before the voice: it becomes the voice's own laugh when it has not laughed for
 * LAUGH_EVERY_MS, and otherwise it goes, and the next word starts the sentence.
 */
const LAUGH_WORD = /^((?:\s*\[[^\]]*\])*\s*)(?:ha(?:[\s,!]*ha)*h?|heh(?:eh)*|he(?:he)+)[,!.…]+(?:\s+|$)/i;
/** A direction to the voice that is a laugh. */
const LAUGH_TAG = /\[(?:laughs?|laughing|chuckles?)\b[^\]]*\]/i;
/**
 * The sentence with an opening laugh word taken off, and whether one was. `laugh` puts the voice's
 * [laughs] in its place (never as a second direction: a sentence that has one already only loses the
 * word). What is left may be empty: the sentence was the laugh and nothing else.
 */
export function withoutLaughWord(sentence: string, laugh: boolean): { sentence: string; had: boolean } {
  const match = LAUGH_WORD.exec(sentence);
  if (!match) return { sentence, had: false };
  const lead = match[1] ?? '';
  const rest = sentence.slice(match[0].length).replace(/^./, (first) => first.toUpperCase());
  const tag = laugh && !/\[[^\]]*\]/.test(sentence) ? '[laughs] ' : '';
  return { sentence: `${lead}${tag}${rest}`.trim(), had: true };
}

/**
 * Its address words ("Bro, ..." "..., dude.") and a stand-in swear opening a sentence by itself
 * ("Damn, ..."), taken out of a sentence once it has had its share of online words and stand-in swears
 * for the stretch (see ChainOptions.slangSpent). The rest of the sentence stays. (The words are here and
 * never in what it is told: a word named to it is a word it says.)
 */
const ADDRESS = String.raw`(?:bro+|du+de+|bruh+)`;
const OPENING_SWEAR = [...STAND_IN_SWEARS].sort((a, b) => b.length - a.length).map((word) => escaped(word).replace(/\s+/g, '\\s+')).join('|');
export function withoutSlangWords(sentence: string): string {
  const atEnd = sentence.replace(new RegExp(`,?\\s+${ADDRESS}(?=\\s*[.!?…]*["')\\]]*\\s*$)`, 'i'), '');
  // (The word after one taken off the front starts the sentence.)
  return atEnd.replace(new RegExp(`^((?:\\s*\\[[^\\]]*\\])*\\s*)(?:${ADDRESS}|${OPENING_SWEAR})(?:[,!.…]+\\s*|\\s+|$)(.?)`, 'i'), (_, lead: string, first: string) => `${lead}${first.toUpperCase()}`).trim();
}

/**
 * A sentence as words, for setting it against what it has said: lower case, the short forms spelled
 * out ("I've" is "I have") and numbers as words, so "I've got 1 dollar" and "I have got one dollar"
 * are the same words.
 */
const wordsIn = (text: string) =>
  withoutTags(text)
    .toLowerCase()
    .replace(/[’`]/g, "'")
    .replace(/\b\d+\b/g, (digits) => numberInWords(Number(digits)))
    .replace(/\bi'm\b/g, 'i am')
    .replace(/\bcan't\b/g, 'can not')
    .replace(/\bwon't\b/g, 'will not')
    .replace(/n't\b/g, ' not')
    .replace(/'(ve|re|ll|d)\b/g, (_, short: string) => ` ${{ ve: 'have', re: 'are', ll: 'will', d: 'would' }[short]}`)
    .replace(/[^a-z0-9' -]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
/** How alike two lists of words are: twice the words they share over the words in both (1 is the same words). */
function alike(a: string[], b: string[]): number {
  const left = new Map<string, number>();
  for (const word of a) left.set(word, (left.get(word) ?? 0) + 1);
  let shared = 0;
  for (const word of b) {
    const had = left.get(word) ?? 0;
    if (had > 0) {
      shared += 1;
      left.set(word, had - 1);
    }
  }
  return a.length + b.length ? (2 * shared) / (a.length + b.length) : 0;
}
/** The words that carry no point of their own, for telling whether two sentences make the same one. */
const NO_POINT = new Set(['the', 'a', 'an', 'of', 'to', 'for', 'and', 'or', 'but', 'is', 'it', "it's", 'its', 'i', 'am', 'you', 'are', 'your', 'my', 'me', 'that', "that's", 'this', 'in', 'on', 'at', 'with', 'so', 'do', 'got', 'get', 'have', 'what', 'was', 'be', 'just', 'not', 'no', 'yeah', 'okay', 'oh', 'well', 'like', 'really', 'there', 'they', 'them', 'he', 'she', 'his', 'her', 'we', 'us', 'our', 'one', 'all', 'if', 'then', 'too', 'still', 'even', 'now', 'up', 'out', 'about', 'would', 'will', 'can', 'did', 'does', 'go']);
const SENTENCE_ENDS = /(?<=[.!?…])\s+(?=\S)/;
/**
 * The sentence of its own this one says again, or null (rank 4 of the second run's judging,
 * 2026-11-25: the blind reader named four games of thirteen for their loops). Against the sentences of
 * its last twelve lines and of the line being said (`soFar`): the same words or nearly (0.7 alike, for
 * a sentence of four words or more, with half the words that carry a point the same), or a sentence
 * of five words or more said whole inside it. And against the line just before, the same point twice
 * running: most of the words that carry a point are the same ("Every movie ever made." and then "You
 * just handed me every movie ever made.", auction-sonnet-scripted). Sentences with different numbers
 * in them are different sentences: "The bid's already at four." is not "The bid's already at six." Nor
 * are two that differ in the one word that carries their point: "Is that a hint?" is not "Is that a
 * joke?" (A point made again in other words, "useless for survival" and then "doesn't help us
 * survive", is past what a word count can tell.)
 */
export function saidAgain(sentence: string, lines: string[], soFar = ''): string | null {
  const mine = wordsIn(sentence);
  if (mine.length < 4) return null;
  const numbers = (text: string) => numbersIn(withoutTags(text)).sort((a, b) => a - b).join(' ');
  const sentencesOf = (line: string) => withoutTags(line).split(SENTENCE_ENDS).filter(Boolean);
  const pointOf = (words: string[]) => words.filter((word) => !NO_POINT.has(word));
  const ours = numbers(sentence);
  const same = (earlier: string) => numbers(earlier) === ours;
  const point = pointOf(mine);
  for (const earlier of [...lines.slice(-12), soFar].flatMap(sentencesOf)) {
    const theirs = wordsIn(earlier);
    if (theirs.length < 3 || !same(earlier)) continue;
    const samePoint = (!point.length && !pointOf(theirs).length) || alike(point, pointOf(theirs)) >= 0.5;
    if ((alike(mine, theirs) >= 0.7 && samePoint) || (theirs.length >= 5 && ` ${mine.join(' ')} `.includes(` ${theirs.join(' ')} `))) return earlier;
  }
  for (const earlier of [lines.at(-1) ?? '', soFar].flatMap(sentencesOf)) {
    const theirs = pointOf(wordsIn(earlier));
    if (point.length >= 2 && theirs.length >= 2 && same(earlier) && alike(point, theirs) >= 0.6) return earlier;
  }
  return null;
}

/**
 * What a writer is told when none of a line was said, and why, before it writes the line once more
 * (see `unsaid` in reply()). Neither names a word or quotes a line: a word named to it is a word it says.
 */
const UNSAID_WHY = {
  again: 'What you just wrote, you had said a moment ago, so none of it was said. Answer them with something you have not said yet.',
  slang: 'What you just wrote had one of your online words or stand-in swears in it, and you have had your share of them for now, so none of it was said. Say it without them.',
};
/** The small words it opens line after line on, by family (Sonnet's first real game). */
const OPENS_ON: RegExp[] = [/^ha(?:ha)*h?(?![a-z'])/i, /^(?:okay|ok)(?![a-z'])/i, /^ugh+(?![a-z'])/i];
/** Words that open a line before a comma and are nobody's name. */
const NOT_A_NAME = new Set(['okay', 'ok', 'fine', 'wait', 'well', 'look', 'listen', 'yeah', 'yes', 'yep', 'no', 'nah', 'nope', 'oh', 'ha', 'haha', 'ugh', 'so', 'man', 'bro', 'dude', 'sure', 'right', 'alright', 'hey', 'wow', 'see', 'honestly', 'seriously', 'still', 'now', 'then', 'also', 'but', 'and', 'please', 'sorry', 'thanks', 'dang', 'damn', 'whatever', 'anyway', 'maybe', 'actually', 'come', 'god', 'buddy', 'pal']);

/**
 * What it has started doing in every line, to be told once before its next: the creator's name said
 * line after line, a phrase it keeps coming back to, and the same small word opening its lines.
 * (Haiku's first real game: "Joel" in 35 lines of 50, and "ten years of food" ten times.) Its last ten
 * lines are what is looked at. With `phrases` false the three-word test is left out: in Who Am I its
 * questions are built alike on purpose ("Am I from space?" "Am I from a film?"), and the test would
 * tell it that "am I from" is spent.
 *
 * With `goal`, the category of a secret deck once it is out, a run that leans on it (two of its words
 * are the category's own) is spent at its second use, not its third: in the read-back of test game
 * mystery-sonnet-scripted, "Twelve hours with the bagpipes." and "Twelve hours with free pizza." of
 * "people to be stuck in a lift with for twelve hours", then "Twelve hours. With her." (152.6 to 167.6;
 * rank 20 of the second judging, 2026-11-25). The hosts say the category back 1 time in 103.
 */
export function habits(lines: string[], phrases = true, goal = ''): string {
  const recent = lines.slice(-10).map((line) => withoutTags(line));
  const out: string[] = [];
  // A name called out: after a comma, or opening the line before one. (Not the small words a line
  // opens on: "Okay, fine." twice would be told to it as the name "Okay".)
  const names = new Map<string, number>();
  for (const line of recent.slice(-4)) {
    for (const match of line.matchAll(/(?:,\s+([A-Z][a-z]+)\b(?=[.?!,]|$))|(?:^([A-Z][a-z]+),)/g)) {
      const name = match[1] ?? match[2]!;
      if (!NOT_A_NAME.has(name.toLowerCase())) names.set(name, (names.get(name) ?? 0) + 1);
    }
  }
  const called = [...names].find(([, count]) => count >= 2)?.[0];
  if (called) out.push(`You have said "${called}" in most of your last few lines. Not in this one.`);
  // Three words in a row that have come up in three of its lines.
  const seen = new Map<string, number>();
  for (const line of phrases ? recent : []) for (const phrase of runsOfThree(line)) seen.set(phrase, (seen.get(phrase) ?? 0) + 1);
  const goalWords = new Set((goal.toLowerCase().match(/[a-z']+/g) ?? []).filter((word) => !NO_POINT.has(word)));
  const onGoal = (phrase: string) => phrase.split(' ').filter((word) => goalWords.has(word)).length >= 2;
  const worn = [...seen].filter(([phrase, count]) => count >= 3 || (count >= 2 && onGoal(phrase))).sort((a, b) => b[1] - a[1]).map(([phrase]) => phrase);
  // (Overlapping threes of one phrase, "ten years of" and "years of food", are one habit.)
  const spent = worn.filter((phrase, i) => !worn.slice(0, i).some((other) => other.split(' ').filter((word) => phrase.split(' ').includes(word)).length >= 2)).slice(0, 2);
  if (spent.length) out.push(`You keep saying ${spent.map((phrase) => `"${phrase}"`).join(' and ')}. That is spent: not again in this game.`);
  // The same small word opening two of its last four lines. (The word is not named back to it.)
  if (OPENS_ON.some((opener) => recent.slice(-4).filter((line) => opener.test(line)).length >= 2)) out.push('You have opened your last few lines on the same small word. Not this one.');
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
  /**
   * What the writing cost, in dollars, and the service's own count for the log. Null when it is not known
   * (a model the price table does not list, a reply that came back without its counts): never 0 for that.
   */
  usd: number | null;
  counted: Record<string, unknown>;
  raw?: unknown;
}
type CohostToolSpec = { name: string; description: string; parameters: Record<string, unknown> };
export type ChainTurn = Turn;
export type ChainWritten = Written;
/** A writer: shown the conversation, it writes the next turn, handing over its words as they come and stopping when told to. */
export type ChainWrite = (shown: ChainTurn[], withTools: boolean, stop: AbortSignal, onText: (delta: string) => void) => Promise<ChainWritten>;

/**
 * What this voice takes beyond what every voice is given: one thing the session can tell it that is
 * not in the shared options yet, and the seams its tests use. (The creator's name, read from the
 * show's setup when it is not passed, and `soundingUntil` are in the shared options.)
 */
export interface ChainOptions extends LiveCohostOptions {
  /**
   * Three words in a row it has said in two or more earlier sessions on this deck, lower case (see
   * cohost/worn.ts, which makes them by the same rule as runsOfThree). A sentence that leans on one is
   * left out before it is said, as one built on a phrase it has worn out today is. Asked for each
   * sentence: the runs are read from the logs while the game starts, and arrive late.
   */
  wornBefore?(): ReadonlySet<string>;
  /**
   * Whether this sentence carries one of its online words or stand-in swears while the session's count
   * of them for the stretch is spent (createSlangCount in socket.ts keeps the count and the words).
   * Such a sentence loses its address word ("Bro, ...") or an opening swear and is said, or, if one is
   * still in it, is not said (rank 11 of the second run's judging, 2026-11-25: the note that it had had
   * its share lasted one line on the chain, and who-sonnet-replay had "bro" or "dude" in 7 of 48 lines
   * against the creator's about once a game, three at most).
   */
  slangSpent?(sentence: string): boolean;
  /**
   * The category of a secret deck once it has been read out, '' before: in the read-back a run of three
   * that leans on it is spent at its second use (see habits; rank 20 of the second run's judging).
   */
  category?(): string;
  /** For tests: the writer, in place of Claude or OpenAI. */
  write?: ChainWrite;
  /** For tests: the dice, 0 to 1. */
  dice?(): number;
  /** For tests that are not about timing: how many times sooner than a voice's the silent voice's sound arrives. */
  silentRush?: number;
  /** For tests: what a free reply is about, when subjects are dealt (see `dealsSubjects`). */
  aim?(): string;
  /** For tests: the voice, in place of ElevenLabs. It says one sentence, handing over its sound as it comes. */
  voiceSays?(text: string, before: string, stop: AbortSignal, onAudio: (pcm: Buffer) => void): Promise<void>;
  /** For tests: where the takes of its bare lines and small sounds are kept, in place of the voice's own folder under projects/_takes. */
  takesDir?: string;
}

/** What fetch fails with when it is told to stop: the silent voice fails the same way, so a line cut off in a test goes where one cut off in a game goes. */
const stopped = () => new DOMException('This operation was aborted', 'AbortError');

/**
 * One sentence from the silent voice: silence the length the words would take, arriving the way a
 * voice's sound does (a first piece after a moment, the rest faster than it plays), and nothing sent
 * anywhere. Timing, cut-offs, the recording and what is counted as used all behave as with a voice.
 * (`rush` is for unit tests that are not about timing: the same sound, arriving that many times sooner.)
 */
export async function silence(text: string, stop: AbortSignal, onAudio: (pcm: Buffer) => void, rush = 1): Promise<void> {
  const pause = (ms: number) =>
    new Promise<void>((resolve, reject) => {
      if (stop.aborted) return reject(stopped());
      const onStop = () => {
        clearTimeout(timer);
        reject(stopped());
      };
      const timer = setTimeout(() => {
        stop.removeEventListener('abort', onStop);
        resolve();
      }, ms);
      stop.addEventListener('abort', onStop, { once: true });
    });
  // Whole samples only: two bytes each.
  let left = Math.round((Math.max(1, withoutTags(text).length) * SILENT_MS_PER_CHAR * BYTES_PER_MS) / 2) * 2;
  const piece = SILENT_PIECE_MS * BYTES_PER_MS * rush;
  await pause(SILENT_FIRST_SOUND_MS / rush);
  while (left > 0) {
    const size = Math.min(piece, left);
    onAudio(Buffer.alloc(size));
    left -= size;
    if (left > 0) await pause(SILENT_PIECE_EVERY_MS);
  }
}

/**
 * The words an auction hands straight to the voice with no writer (socket.ts quickAnswer and the
 * game's own set.say): a raise as the number alone, "I'll go" and the number, the number in dollars or
 * bucks (quickBidLine's shares), and the words that give a thing up or open at a dollar. In the order
 * they are made in, the ones said most first. A number said back as a question before the raise
 * ("Six? Seven.", 3 raises in a hundred) has no take, and goes to the voice as it always did.
 */
export const BARE_LINES: string[] = (() => {
  const word = (n: number) => numberInWords(n).replace(/^./, (first) => first.toUpperCase());
  const forms = [(n: number) => `${word(n)}.`, (n: number) => `I'll go ${numberInWords(n)}.`, (n: number) => `${word(n)} dollars.`, (n: number) => `${word(n)} bucks.`];
  const out = ['Take it.', 'You got it.', 'You can have it.', 'One dollar.'];
  // (A raise is over a bid of theirs, so it is two at the least; past twelve is rare with twenty dollars each.)
  for (const [from, to] of [[2, 12], [13, 20]] as const) for (const form of forms) for (let n = from; n <= to; n++) out.push(form(n));
  out.push('One.');
  return out;
})();

/** A take with the voice service's silence cut off both ends, down to a few milliseconds of it. */
export function trimTake(pcm: Buffer): Buffer {
  const loud = (at: number) => Math.abs(pcm.readInt16LE(at)) > TAKE_FLOOR;
  let from = 0;
  let to = pcm.length - 2;
  while (from < to && !loud(from)) from += 2;
  while (to > from && !loud(to)) to -= 2;
  const pad = Math.round(TAKE_PAD_MS * BYTES_PER_MS / 2) * 2;
  return pcm.subarray(Math.max(0, from - pad), Math.min(pcm.length, to + 2 + pad));
}

/**
 * Takes of lines made once in a voice and kept on this computer, as the reader's lines are (see
 * reader.ts), in a folder of the voice's own. `take` hands one back to be played: never the take of
 * that line that was played last.
 */
export function keptTakes(dir: string, each = TAKES_EACH) {
  const kept = new Map<string, Buffer[]>();
  const last = new Map<string, number>();
  const file = (text: string, take: number) => path.join(dir, `${createHash('sha1').update(text).digest('hex').slice(0, 16)}-${take}.pcm`);
  const fits = (pcm: Buffer | null): pcm is Buffer => !!pcm && pcm.length / BYTES_PER_MS >= TAKE_MIN_MS && pcm.length / BYTES_PER_MS <= TAKE_MAX_MS;
  return {
    dir,
    /** What is kept already of these lines. */
    async load(lines: string[]): Promise<number> {
      let found = 0;
      for (const text of lines) {
        for (let take = (kept.get(text) ?? []).length; take < each; take++) {
          const pcm = await fsp.readFile(file(text, take)).catch(() => null);
          if (!fits(pcm)) break;
          kept.set(text, [...(kept.get(text) ?? []), pcm]);
          found += 1;
        }
      }
      return found;
    },
    /** The next take to make of these lines: the first take of every line before a second of any. */
    next(lines: string[]): { text: string; take: number } | null {
      for (let take = 0; take < each; take++) for (const text of lines) if ((kept.get(text) ?? []).length === take) return { text, take };
      return null;
    },
    /** Keep a take that has just been made. False when it is not one (too short or too long once its silence is cut off). */
    async keep(text: string, pcm: Buffer): Promise<boolean> {
      const take = (kept.get(text) ?? []).length;
      if (take >= each || !fits(pcm)) return false;
      await fsp.mkdir(dir, { recursive: true });
      await fsp.writeFile(file(text, take), pcm);
      kept.set(text, [...(kept.get(text) ?? []), pcm]);
      return true;
    },
    has: (text: string) => (kept.get(text) ?? []).length > 0,
    take(text: string): Buffer | null {
      const takes = kept.get(text) ?? [];
      if (!takes.length) return null;
      const at = takes.length > 1 ? ((last.get(text) ?? -1) + 1) % takes.length : 0;
      last.set(text, at);
      return takes[at]!;
    },
  };
}

/**
 * Whether the final reading of a line of theirs is the words a reply was begun on at their first pause
 * (see heardEarly): four in five of the words of each are in the other, and it is one word longer at
 * the most.
 */
export function sameLine(early: string, final: string): boolean {
  const wordsOf = (text: string) => (text.toLowerCase().replace(/[’`]/g, "'").match(/[a-z0-9']+/g) ?? []).map((word) => (/^\d+$/.test(word) ? numberInWords(Number(word)) : word));
  const a = wordsOf(early);
  const b = wordsOf(final);
  if (!a.length || !b.length || b.length > a.length + 1) return false;
  const inA = new Set(a);
  const inB = new Set(b);
  return a.filter((word) => inB.has(word)).length / a.length >= 0.8 && b.filter((word) => inA.has(word)).length / b.length >= 0.8;
}

/** A reply begun on the reading at their first pause: confirmed by the final reading, or dropped. */
export interface EarlyLine {
  /** The final reading of the line. True when it is the same words and the reply goes on; otherwise the reply is dropped. */
  confirm(final: string): boolean;
  /** Dropped: they went on talking, or the final reading never came or was something else. */
  drop(why: string): void;
}

/**
 * What a chain voice can do that a voice that hears the room cannot. (Not on LiveCohost yet: the
 * session asks for them by name, see socket.ts.)
 */
export interface ChainExtras {
  /**
   * Its answer to a line of theirs, begun on the reading made at their first pause and not heard until
   * the final reading has confirmed it (EarlyLine). Null when it cannot begin one now: a line of its own
   * is being written or heard, something is already waiting to be answered, or a move by a call may be
   * wanted. `along` is a note for this answer only (where the game stands), put in front of it only if
   * it is begun.
   */
  heardEarly(text: string, along?: string): EarlyLine | null;
  /**
   * Its small sounds under their talk (see cohost/murmurs.ts): the words of them it has a take of. The
   * first call asks for their takes to be made, in this voice. With the silent voice, all of them.
   */
  murmurs(): string[];
  /** A take of one of those, to play now (never the one played last), or null when there is none. */
  murmur(words: string): Buffer | null;
}

/**
 * What an OpenAI reply cost from its counts, or null when that is not known: a reply that came back
 * without both its counts (what it read and what it wrote) cost something all the same, and one side
 * missing is never priced as 0 tokens.
 */
export function openaiCost(usage: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } }, price: { inUsd: number; outUsd: number }): number | null {
  if (typeof usage.prompt_tokens !== 'number' || typeof usage.completion_tokens !== 'number') return null;
  const cached = usage.prompt_tokens_details?.cached_tokens ?? 0;
  return ((usage.prompt_tokens - cached) * price.inUsd + cached * price.inUsd * 0.05 + usage.completion_tokens * price.outUsd) / 1e6;
}

export function openChainCohost(writer: ChainWriter, persona: Persona, showSetup: string, handlers: LiveCohostHandlers, options: ChainOptions = {}): LiveCohost & ChainExtras {
  const silent = silentVoice(options);
  const ttsKey = env('ELEVENLABS_API_KEY');
  if (!ttsKey && !silent && !options.voiceSays) throw new UserError('This voice needs an ELEVENLABS_API_KEY. Add it to the .env file and restart the engine.');
  const who = WRITERS[writer];
  if (who.by === 'openai' && !options.write && !env('OPENAI_API_KEY')) throw new UserError('This voice needs an OPENAI_API_KEY. Add it to the .env file and restart the engine.');
  const voice = options.voice ?? env('ELEVENLABS_VOICE') ?? (persona as { chainVoice?: string }).chainVoice ?? DEFAULT_VOICE;
  const client = who.by === 'claude' && !options.write ? claudeClient({ maxRetries: 1, timeout: 30_000 }) : null;
  // (With the deck's things, for finding its takes only: a take shows when the game is about its topic,
  // the creator's decision of 2026-11-25, and the names are never put in what the writer is told.)
  const system = chainSystem(persona, showSetup, options.game, options.deckItems);
  const tools: CohostToolSpec[] = options.tools ?? [];
  const whoAmI = options.game?.startsWith('who-am-i') ?? false;
  const auction = options.game === 'blind-auction' || options.game === 'mystery-draft';
  // (A secret deck's moves are read with the game's secret reader, as the game reads them: "You got it."
  // and "Zero." are moves there and nowhere else. 2026-11-25.)
  const secret = options.game === 'mystery-draft';
  const dice = options.dice ?? Math.random;
  // (The session puts the name into the show's setup in these words; a name passed outright comes first.)
  const creatorName = (options.creatorName ?? /The creator's name is ([^.\n]{1,24})\./.exec(showSetup)?.[1] ?? '').trim();
  const namesThem = creatorName ? new RegExp(`\\b${escaped(creatorName)}\\b`, 'i') : null;
  /**
   * Whether a free reply (one that answers the creator with no cue in front of it) is dealt what it is
   * about, the way a cue used to be. Off unless YAPPED_CHAIN_SUBJECT=on. The lines a friend would say
   * are made from what they said one line before: 19% of free replies against 7% of cue-led lines in
   * fifteen real sessions, and Sonnet's free lines were already the best of the three voices (51%
   * against Gemini's 13%). A dealt subject says "not a word about them" on half of them, so it is kept
   * for trying in a scripted game, not played by default.
   */
  const dealsSubjects = env('YAPPED_CHAIN_SUBJECT') === 'on';
  /**
   * What the session knows about the game and the room, asked so that a failure in the answer is an
   * answer of "no": several of these are asked from inside a timer, where a failure has nothing to
   * catch it and takes the engine down.
   */
  const asked = <T>(what: (() => T) | undefined, otherwise: T): T => {
    try {
      return what ? what() : otherwise;
    } catch (err) {
      handlers.onTrace?.(`chain: asking the session something failed (${err instanceof Error ? err.message : err})`);
      return otherwise;
    }
  };
  /** Whether the game expects its next line to be a move (the answer to a bid). */
  const moveExpected = () => asked(options.holdsFloor, false) === true;
  /** How long the creator's microphone has carried no voice. The microphone's own count when the session gives it; else none while they talk. */
  const theirQuietMs = () => asked<number | undefined>(options.creatorQuietMs, undefined) ?? (asked<boolean>(options.creatorTalking, false) ? 0 : Number.POSITIVE_INFINITY);
  /** Until when its last line is being heard: by this file's own count, or the studio's when the session passes it. */
  const itsLineEnds = () => Math.max(playbackEndsAt, asked<number>(options.soundingUntil, 0) || 0);

  let closed = false;
  // The conversation so far, as the writer is shown it. A few of the cohost's own lines are planted
  // first, as on the other services: how it sounds is caught from what it has "already said".
  const turns: Turn[] = rehearsal(persona, 5, options.game).flatMap((turn) => [
    { role: 'user' as const, content: turn.creator },
    { role: 'assistant' as const, content: turn.cohost },
  ]);
  /** What it has said out loud in this session, for catching its habits. */
  const lines: string[] = [];
  /**
   * What the producer has told it and it has not been shown yet. Named ones replace each other. `asks`:
   * it was sent to get a line. `after`: it is for the line after the fixed words it came with (see sayNow).
   * `shown`: a writer has been handed it. `logged`: it has gone into the log as sent (a note handed back
   * when a reply begun at their pause is dropped is not logged twice).
   */
  type Note = { text: string; name?: string; passing: boolean; asks: boolean; after?: boolean; shown?: boolean; logged?: boolean };
  let notes: Note[] = [];
  /** What the creator has said and it has not been shown yet. */
  let said: string[] = [];
  /** When it last said the creator's name. */
  let nameSaidAt = 0;
  /** When a line of its last laughed (a laugh direction to the voice): a laugh word turns into one no oftener than LAUGH_EVERY_MS. */
  let laughedAt = 0;

  let creatorSpeaking = false;
  let creatorStartedAt = 0;
  let creatorStoppedAt = Date.now();
  let waitingSince: number | null = null;
  let replyNumber = 0;
  let holding = 0;
  let overTalkNext = false;
  let lastDoneAt = Date.now();
  let playbackEndsAt = 0;

  /**
   * A reply: `fixed` when its words were handed to it, `own` the turns of its own it has put into the conversation, `taken` the notes put in front of it (see handBack).
   * `spans`: each sentence that went out and where in the reply's sound it begins, so a cut-off is turned into the words heard by sentence (see heard.ts).
   */
  type Reply = { id: number; stop: AbortController; started: boolean; text: string; audioBytes: number; startedAt: number; done: boolean; fixed: boolean; own: Turn[]; taken: Note[]; spans: Spoken[] };
  /** The reply being written and said. Only one at a time; a newer one stops it. */
  let current: Reply | null = null;
  /**
   * The last reply any sound of which went out: the one the studio is playing, or has just played. A
   * line arrives four or five times faster than it plays, so it is finished here (and `current` is
   * empty, or already the next reply) long before it has been heard.
   */
  let sounded: Reply | null = null;
  /** Something has come in that is to be answered once the line now being said is over, and the timer that waits for that. */
  let wantAnother = false;
  let later: ReturnType<typeof setTimeout> | undefined;
  /**
   * A reply begun on the reading at their first pause (see heardEarly), until the final reading says
   * whether those were their words: the words, the turns and notes the replies begun meanwhile were
   * handed, and those replies. Every reply begun while it is open (one written again with a cue that
   * came in, say) waits for it before its first sound. Dropped, all of it is taken back.
   */
  type Early = { words: string; at: number; confirmed: boolean; turns: Turn[]; notes: Note[]; replies: Reply[]; timer: ReturnType<typeof setTimeout>; along: Note | null };
  let early: Early | null = null;
  /**
   * Its bare lines and small sounds, made in this voice once and kept (see keptTakes): which lines are
   * wanted (the bare lines in an auction, the small sounds once the session asks for them), and whether
   * they are being made. Nothing is made, and nothing played from here, with the silent voice.
   */
  const takes = silent ? null : keptTakes(options.takesDir ?? path.join(projectsDir, '_takes', `${voice}-${TTS_MODEL}`.replace(/[^\w-]/g, '_')));
  let takesWanted: string[] = auction ? [...BARE_LINES] : [];
  let makingTakes = false;
  let murmursWanted = false;
  const takesStop = new AbortController();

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
    if (silent) return silence(text, stop, onAudio, options.silentRush);
    if (options.voiceSays) return options.voiceSays(text, before, stop, onAudio);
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

  /**
   * Make what is wanted and not kept yet of its bare lines and small sounds, a take at a time, in the
   * background: never while a line of its own is being written or fetched (the voice service takes a
   * few requests at once, and the line comes first), and never two requests of its own at once. What
   * is made is kept for every session after this one in the same voice: 81 bare lines and 8 small
   * sounds, twice each, about 2,040 characters of speech (8 cents at list price), once.
   */
  async function makeTakes(): Promise<void> {
    if (!takes || makingTakes || closed) return;
    makingTakes = true;
    const wait = (ms: number) => new Promise<void>((resolve) => void setTimeout(resolve, ms).unref?.());
    const loaded = new Set<string>();
    const refused = new Set<string>();
    let made = 0;
    let chars = 0;
    let failures = 0;
    try {
      for (;;) {
        if (closed) break;
        // (What became wanted since: looked for on disk first.)
        const fresh = takesWanted.filter((text) => !loaded.has(text));
        if (fresh.length) {
          for (const text of fresh) loaded.add(text);
          await takes.load(fresh);
          continue;
        }
        const next = takes.next(takesWanted.filter((text) => !refused.has(text)));
        if (!next) break;
        while (!closed && current && !current.done) await wait(200);
        if (closed) break;
        const pieces: Buffer[] = [];
        let kept = false;
        try {
          await speak(next.text, '', takesStop.signal, (pcm) => pieces.push(pcm));
          chars += next.text.length;
          kept = await takes.keep(next.text, trimTake(Buffer.concat(pieces)));
          if (!kept) handlers.onTrace?.(`chain: a take of "${next.text}" came out ${Math.round(trimTake(Buffer.concat(pieces)).length / BYTES_PER_MS)} ms long, and is not kept`);
        } catch (err) {
          if (closed) break;
          handlers.onTrace?.(`chain: a take of "${next.text}" could not be made (${err instanceof Error ? err.message : err})`);
          await wait(1000);
        }
        if (kept) {
          made += 1;
          failures = 0;
        } else {
          refused.add(next.text);
          if ((failures += 1) >= TAKE_FAILURES) {
            handlers.onTrace?.(`chain: ${TAKE_FAILURES} takes in a row could not be made: no more are asked for in this session, and its bare lines go to the voice as they come`);
            break;
          }
        }
      }
    } finally {
      makingTakes = false;
      if (made) handlers.onTrace?.(`chain: made ${made} takes of its bare lines and small sounds in this voice, kept in ${takes.dir}`);
      // (Counted as its lines are: what the voice cost, as the tokens that would cost the same.)
      if (chars) handlers.onUsage?.({ input_tokens: 0, output_tokens: Math.round(((chars * TTS_USD_PER_CHAR) / who.outUsd) * 1e6), chain: { voice: TTS_MODEL, chars, takes: made } });
    }
  }

  /** Claude writes: no thinking before a line, since a second of thought is a second of dead air. (Sonnet 5.5 will not take "disabled"; "between_tools" is its way of saying the same.) */
  async function claudeWrites(shown: Turn[], withTools: boolean, stop: AbortSignal, onText: (delta: string) => void): Promise<Written> {
    const messages = shown.map((turn) =>
      turn.role === 'tool'
        ? { role: 'user', content: turn.results.map((result) => ({ type: 'tool_result', tool_use_id: result.id, content: result.content })) }
        : turn.role === 'assistant'
          ? // (Its own account of a turn only when there is something in it: an empty one is refused, and
            // so is every request after it. A turn with nothing in it is no longer kept at all, see
            // `keep` in reply(); the stand-in is the last line of defence, and say() never voices it.)
            { role: 'assistant', content: Array.isArray(turn.raw) && turn.raw.length ? turn.raw : turn.content || '(nothing)' }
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
    return { text, calls, usd: claudeCost(message.model, message.usage), counted: { model: message.model, ...message.usage }, raw: message.content };
  }

  /** OpenAI writes. GPT-6.2 Sol will not write with no thinking at all: "low" is the least it takes. */
  async function openaiWrites(shown: Turn[], withTools: boolean, stop: AbortSignal, onText: (delta: string) => void): Promise<Written> {
    const messages: Record<string, unknown>[] = [{ role: 'system', content: system }];
    for (const turn of shown) {
      if (turn.role === 'tool') for (const result of turn.results) messages.push({ role: 'tool', tool_call_id: result.id, content: result.content });
      else if (turn.role === 'assistant') {
        // (A turn with neither words nor a move in it is not shown: it would be refused.)
        if (turn.content || turn.calls?.length)
          messages.push({ role: 'assistant', content: turn.content || null, ...(turn.calls?.length ? { tool_calls: turn.calls.map((call) => ({ id: call.id, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.input) } })) } : {}) });
      } else messages.push({ role: 'user', content: turn.content });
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
    const usd = openaiCost(usage, who);
    return { text, calls, usd, counted: { model: who.model, ...usage } };
  }

  /**
   * Put what is waiting in front of it. Returns what to add for this one answer only, and what the
   * reply is made from: whether the producer said to let it run or asked for two sentences, whether
   * a cue asked for it, whether nothing rides on it but where the item stands, and the creator's last
   * sentence, and the words it was handed to say as they are. Before fixed words, a note meant for the
   * line after them stays where it is.
   */
  function gather(fixed: boolean): { taken: Note[]; passing: string[]; long: boolean; two: boolean; cued: boolean; bare: boolean; theirs: string; handed: { words: string; stop: boolean; alone: boolean; said: boolean }[] } {
    const mine = fixed ? notes.filter((note) => !note.after) : notes;
    notes = fixed ? notes.filter((note) => note.after) : [];
    // (A writer is about to be handed these: a cue among them that was to be asked again after a pause has been answered by this reply. See note().)
    if (!fixed) for (const note of mine) note.shown = true;
    const kept = mine.filter((note) => !note.passing).map((note) => `PRODUCER: ${note.text}`);
    // A note that asks for nothing goes into the log as it is put in front of the writer, as a cue does
    // when it is sent: a note said back word for word on a chain voice could not be caught before. (A
    // passing note is logged in reply(), and only when a writer reads it.)
    for (const note of mine) {
      if (note.asks || note.passing || note.logged) continue;
      note.logged = true;
      handlers.onSent?.('note', `PRODUCER: ${note.text}`);
    }
    const passing = mine.filter((note) => note.passing).map((note) => `PRODUCER: ${note.text}`);
    const long = mine.some((note) => /let it run/i.test(note.text));
    const two = mine.some((note) => /\btwo (?:or three )?(?:short )?sentences\b/i.test(note.text));
    const cued = mine.some((note) => note.asks);
    const bare = mine.every((note) => !note.asks && /^Where it stands\b/.test(note.text));
    const theirs = said.at(-1) ?? '';
    // In the order it happened as nearly as can be told: what the producer made of their words rides
    // with the words (a bid's standing, a boast to hold on to), so the words come first.
    const shown = [...said, ...kept];
    said = [];
    const turn: Turn | null = shown.length ? { role: 'user', content: shown.join('\n') } : null;
    if (turn) turns.push(turn);
    // (Handed to a reply begun at their pause and not yet confirmed: taken back if it is dropped. See heardEarly.)
    if (early && !early.confirmed && !fixed) {
      if (turn) early.turns.push(turn);
      // (Once each: a reply written again is handed its notes again, see handBack, and each would go back twice in confirm().)
      const gate = early;
      gate.notes.push(...mine.filter((note) => !gate.notes.includes(note)));
    }
    // What it has fallen into saying, for this answer only.
    const tics = fixed ? '' : habits(lines, !whoAmI, secret ? asked<string>(options.category, '') || '' : '');
    if (tics) passing.push(`PRODUCER: ${tics}`);
    const handed = fixed ? [] : mine.flatMap((note) => handedIn(note.text)).map((one) => ({ ...one, said: false }));
    return { taken: mine, passing, long, two, cued, bare, theirs, handed };
  }

  /**
   * A reply stopped before a sound of it was heard, to be written again with what has come in since:
   * what was for that one answer is handed back for the next. The rest it was shown stays in the
   * conversation, and this was only ever in front of the writer. (2026-11-25: written again while it
   * waited at the floor, it lost where the game stands and, in Who Am I, the answer it was to give and
   * the question it was handed, which the game then asked for again 8 s later.) Not an older word on
   * where the game stands, when a newer one is waiting.
   */
  function handBack(reply: Reply) {
    const stands = (note: Note) => /^Where it stands\b/.test(note.text);
    const back = reply.taken.filter((note) => note.passing && !notes.includes(note) && !(stands(note) && notes.some(stands)));
    notes = [...back, ...notes];
  }

  /** Take back what a reply put into the conversation and never said. If it made a move on the way, the move stands. */
  function unsay(reply: Reply) {
    const last = turns[turns.length - 1];
    if (last?.role === 'assistant' && !last.calls?.length && reply.own.includes(last)) turns.pop();
  }

  /**
   * The floor, before the first sound of a reply goes out. `own`: it waits for its own last line to
   * have been heard. A line is fetched in a fifth of the time it takes to play, and the next reply
   * used to start then: the studio stopped the old line for the new one, which is how it cut itself
   * off 16 times in three games (2026-11-25T03-13-11 t=188.7: a ten-second line cut after 1.3 s by its
   * own next one). `theirs`: it waits for the creator's voice to stop. Sound that has already been
   * fetched stays where it is meanwhile, and the reply has not started, so new words from them still
   * have it written again.
   */
  async function floor(reply: Reply, own: boolean, theirs: boolean): Promise<void> {
    const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    const gone = () => reply.stop.signal.aborted || closed;
    const from = Date.now();
    // (Never for longer than the longest line there could be: a reply that waited for ever would hold up every one after it.)
    while (own && !gone() && Date.now() - from < ITS_LINE_AT_MOST_MS) {
      const left = itsLineEnds() + AFTER_ITS_LINE_MS - Date.now();
      if (left <= 0) break;
      await wait(Math.min(left, QUIET_POLL_MS));
    }
    const lineOver = Date.now();
    while (theirs && !gone() && theirQuietMs() < QUIET_BEFORE_SOUND_MS && Date.now() - lineOver < QUIET_WAIT_MS) await wait(QUIET_POLL_MS);
    if (!gone() && Date.now() - from >= 2 * QUIET_POLL_MS) handlers.onTrace?.(`chain: its first sound waited ${lineOver - from} ms for its last line to be over and ${Date.now() - lineOver} ms for their voice to stop`);
  }

  /**
   * Before the first sound of a reply begun while a line begun at their pause is open (see heardEarly):
   * it waits for the final reading to confirm that line. Dropped meanwhile, the reply has been stopped.
   */
  async function confirmed(reply: Reply, gate: Early): Promise<void> {
    const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    const from = Date.now();
    while (!gate.confirmed && early === gate && !reply.stop.signal.aborted && !closed) await wait(QUIET_POLL_MS);
    if (gate.confirmed && Date.now() - from >= QUIET_POLL_MS) handlers.onTrace?.(`chain: its first sound waited ${Date.now() - from} ms for the final reading of their line`);
  }

  async function reply(overTalk: boolean, fixed?: string): Promise<void> {
    const stop = new AbortController();
    const mine: Reply = { id: ++replyNumber, stop, started: false, text: '', audioBytes: 0, startedAt: 0, done: false, fixed: !!fixed, own: [], taken: [], spans: [] };
    current = mine;
    // Begun while a line begun at their pause is open: not heard until that line is confirmed (see heardEarly).
    const held = !fixed && !overTalk && early && !early.confirmed ? early : null;
    if (held) held.replies.push(mine);
    const askedAt = waitingSince;
    const began = Date.now();
    const front = gather(!!fixed);
    mine.taken = front.taken;
    const { passing, long } = front;
    // Whose floor its first sound waits for. Words it was handed, and a line it cuts in with, wait for
    // nobody. A move it is expected to make (the answer to a bid) waits for its own last line and not
    // for their voice: such a line is not held back for theirs anywhere else either.
    const waitsForItsLine = !fixed && !overTalk;
    const waitsForThem = waitsForItsLine && !moveExpected();
    // A free reply answers what they said and nothing else: no cue asked for it, and nothing rides on
    // it but where the item stands.
    const theirWords = front.theirs.split(/\s+/).filter(Boolean).length;
    const theyAsked = /\?["')\]]*\s*$/.test(front.theirs);
    const leaveAsked = ASKS_LEAVE_TO_ASK.test(front.theirs);
    const theyMoved = !!front.theirs && (asked<boolean | undefined>(options.moveJustMade, undefined) ?? (readSpokenMove(front.theirs) !== null || numbersIn(front.theirs).length > 0));
    const free = !fixed && !front.cued && front.bare && !!front.theirs && !theyAsked && !theyMoved && !moveExpected();
    // Short begets short: to five words or fewer of theirs, a word or two back about one time in three.
    // (Only 7% of Sonnet's lines were three words or fewer, against a third of the reference hosts'.
    // Not in Who Am I, where the size of an answer is dealt by the game.)
    const short = free && !whoAmI && theirWords <= SHORT_LINE_WORDS && dice() < SHORT_REPLY_CHANCE;
    if (short) passing.push('PRODUCER: This line: one to three words and nothing more.');
    else if (free && !whoAmI && dealsSubjects && options.game) passing.push(`PRODUCER: ${(options.aim ?? lineAim)()}`);
    // (What rides on one answer is never sent as a cue, so it is written down here for whoever reads the
    // log, and each note is logged as sent, as it is put in front of the writer. Fixed words have no
    // writer: what was to ride on them is read by nobody.)
    if (!fixed && passing.length) {
      handlers.onTrace?.(`chain: with this answer only: ${passing.join(' | ').slice(0, 400)}`);
      for (const one of passing) handlers.onSent?.('note', one);
    }
    // How many sentences of it are said. One, as a rule. Up to three when the producer says to let it
    // run. A second when the producer asked for two, when they asked something, and otherwise about
    // one reply in four.
    const room = long ? who.most[1] : !fixed && !short && (front.two || theyAsked || dice() < SECOND_SENTENCE_CHANCE) ? Math.max(2, who.most[0]) : who.most[0];
    if (turns.length > TURNS_KEPT) {
      // Never from the middle of a move: a call's result is not shown without the call.
      let drop = TURNS_DROPPED;
      while (drop < turns.length && turns[drop]!.role !== 'user') drop += 1;
      turns.splice(0, drop);
    }
    if (!fixed && turns[turns.length - 1]?.role !== 'user' && !passing.length) {
      turns.push({ role: 'user', content: 'PRODUCER: Go on.' });
      handlers.onSent?.('note', 'PRODUCER: Go on.');
    }

    // Sentences go to the voice as they are finished, and are heard in the order they were written.
    let line: Promise<void> = Promise.resolve();
    const fetches: Promise<void>[] = [];
    let wroteAt = 0; // when the first word of it was written
    let sentenceAt = 0; // when the first sentence of it went to the voice
    let voiced = 0; // sentences of this reply handed to the voice
    let counted = 0; // and how many of them count against `room`
    let wordsSaid = 0;
    let changed = false; // what is said is not what it wrote: a sentence was left out, or a name taken out of one
    let kept: string[] = []; // what of this round's writing goes to the voice
    let spoken = '';
    let chars = 0;
    /** The words a move it has made still has to be heard with (see `mustSay`). */
    let owed: string[] = [];
    /** Words a note handed it to say as they are (see handedIn), and whether they have been said with a note to stop after them. */
    const handed = front.handed;
    let stoppedAfterHanded = false;
    /** In Who Am I, the word that answers them has been said in this reply (see `answers` in say()). */
    let answered = false;
    /** The true state of the game, when a sentence of this round contradicted it: the round is over, and the line is written again from this. */
    let refused: string | null = null;
    let quit: AbortController | null = null; // stops the writer of this round, and nothing else
    /**
     * One sentence held back until it is known what follows it. A small word alone before its own
     * question is dropped if the question comes; a sentence built on a phrase it has worn out is
     * dropped if anything else comes. Either is said after all when it is all there is: a line they
     * have heard before is better than no answer.
     */
    let spare: { sentence: string; clean: string; filler: boolean } | null = null;
    let spareTimer: ReturnType<typeof setTimeout> | undefined;
    /** A sentence that was a laugh word and nothing else: the laugh goes in front of the next one said. */
    let laughNext = '';
    /**
     * Why sentences of this round were left out that, had every one of them gone, call for the line to be
     * written once more and not for silence: it said them a moment ago, or they carried a word it has had
     * its share of. (Not a sentence that hands the turn back: silence there is what the creator asked for.)
     */
    const unsaid = new Set<keyof typeof UNSAID_WHY>();

    /** Hand one sentence to the voice, as it is. */
    const voice = (sentence: string, clean: string, counts: boolean) => {
      voiced += 1;
      if (counts) counted += 1;
      if (!sentenceAt) sentenceAt = Date.now();
      if (LAUGH_TAG.test(sentence)) laughedAt = Date.now();
      kept.push(sentence);
      const before = spoken;
      spoken = `${spoken} ${clean}`.trim();
      wordsSaid += clean.split(/\s+/).length;
      // Words it was handed that it has a take of in this voice (a bare number, "Take it."): played from
      // there, with no request to the voice and nothing to pay (see keptTakes). Anything else, and any
      // take not made yet, is asked of the voice as it always was.
      const take = mine.fixed && !before ? (takes?.take(clean) ?? null) : null;
      if (take) handlers.onTrace?.(`chain: "${clean}" is played from a kept take, with no request to the voice`);
      else chars += sentence.length;
      if (namesThem?.test(clean)) nameSaidAt = Date.now();
      if (owed.some((word) => clean.toLowerCase().includes(word.toLowerCase()))) owed = [];
      const sound: Buffer[] = [];
      let live = false; // this sentence's turn to be heard has come
      let texted = false; // its words have gone out
      const out = (pcm: Buffer) => {
        if (stop.signal.aborted || closed) return;
        if (!mine.started) {
          mine.started = true;
          mine.startedAt = Date.now();
          sounded = mine;
          handlers.onTrace?.(`chain: first sound ${Date.now() - began} ms after it was asked, first word at ${wroteAt - began} ms, first sentence at ${sentenceAt - began} ms (${writer})`);
          // (Its first sentence is known before its sound: how long it may be held, a hesitation or a
          // reluctant concession, goes with the start, for a session that keeps expressive timing. See cohost/timing.ts.)
          const pauseMs = overTalk ? 0 : openingPauseMs(clean);
          handlers.onEvent({ type: 'cohost-start', reply: mine.id, latencyMs: askedAt === null ? null : Date.now() - askedAt, ...(overTalk ? { overTalk: true } : {}), ...(pauseMs ? { pauseMs } : {}) });
          waitingSince = null;
        }
        // Its words go out as its voice starts: the caption, the game and the record all read them.
        // (After the start of the reply and never before it: sent ahead of a first sentence's sound,
        // they were filed under the reply before, and a move in them went on the board early.)
        if (!texted) {
          texted = true;
          mine.spans.push({ text: clean, atMs: mine.audioBytes / BYTES_PER_MS });
          mine.text = `${mine.text} ${clean}`.trim();
          handlers.onEvent({ type: 'cohost-text', delta: mine.text === clean ? clean : ` ${clean}` });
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
      const hear = (pcm: Buffer): void => void (live ? out(pcm) : sound.push(pcm));
      const fetched = gate.then(() => (stop.signal.aborted ? undefined : take ? hear(take) : speak(sentence, before, stop.signal, hear)));
      fetched.catch(() => undefined);
      fetches.push(fetched);
      line = line.then(async () => {
        if (stop.signal.aborted) return;
        // Begun at their pause: nothing is heard before their final reading has said those were their words.
        if (!mine.started && held) await confirmed(mine, held);
        if (stop.signal.aborted) return;
        // The first sound of a reply waits for the floor (see floor). What has been fetched meanwhile is kept.
        if (!mine.started && (waitsForItsLine || waitsForThem)) await floor(mine, waitsForItsLine, waitsForThem);
        if (stop.signal.aborted) return;
        live = true;
        for (const pcm of sound.splice(0)) out(pcm);
        await fetched;
      });
      // A reply that is stopped part way leaves this to fail with nobody waiting on it, and a failure
      // nobody is waiting on stops the whole engine: it did, in the first game played on this
      // (2026-11-24), when a cue arrived on top of an answer whose voice had been asked for.
      line.catch(() => undefined);
    };

    /** A sentence it wrote that is not said, and why, for whoever reads the log. */
    const leaveOut = (clean: string, why: string) => {
      changed = true;
      handlers.onTrace?.(`chain: left out "${clean.slice(0, 60)}" (${why})`);
    };
    /** What was held back is said after all, or dropped because what followed makes it worthless. */
    const settleSpare = (drop: boolean) => {
      clearTimeout(spareTimer);
      const held = spare;
      spare = null;
      if (!held) return;
      if (drop) leaveOut(held.clean, !held.filler ? 'a phrase it has worn out' : ONLY_FILLER.test(held.clean) ? 'a small word before its question' : 'in front of words it was to say with nothing in front of them');
      else voice(held.sentence, held.clean, !(voiced === 0 && held.clean.split(/\s+/).length <= OPENER_WORDS));
    };
    const holdSpare = (sentence: string, clean: string, filler: boolean) => {
      spare = { sentence, clean, filler };
      clearTimeout(spareTimer);
      spareTimer = setTimeout(() => {
        if (!stop.signal.aborted && refused === null) settleSpare(false);
      }, SPARE_WAITS_MS);
    };

    /** A sentence from the writer: said, held back or left out. */
    const say = (written: string) => {
      if (refused !== null) return;
      // (The stand-in for a turn with nothing in it, should a writer ever copy it, is not a line.)
      if (/^\(\s*nothing\s*\)[.!]*$/i.test(written.trim())) return void (changed = true);
      // A direction written the way a script has it (*scoffs*) is one to the voice, not a word to say.
      let sentence = written.replace(/\*([^*]{1,30})\*/g, '[$1]');
      // A laugh written as a word does not open a sentence: it becomes the voice's own laugh, at most once
      // in LAUGH_EVERY_MS and never as a second direction in a line, or it goes (see withoutLaughWord).
      const laughWord = withoutLaughWord(sentence, !laughNext && Date.now() - laughedAt >= LAUGH_EVERY_MS && !kept.some((one) => /\[[^\]]*\]/.test(one)));
      if (laughWord.had) {
        changed = true;
        handlers.onTrace?.(`chain: took the laugh word off "${withoutTags(sentence).slice(0, 60)}"${LAUGH_TAG.test(laughWord.sentence) ? ': the voice laughs there instead' : ''}`);
        sentence = laughWord.sentence;
        // (The laugh and nothing else: it goes in front of the next sentence said, or nowhere.)
        if (!withoutTags(sentence)) return void (laughNext = LAUGH_TAG.test(sentence) ? '[laughs] ' : '');
      }
      if (laughNext) {
        if (!/\[[^\]]*\]/.test(sentence)) sentence = `${laughNext}${sentence}`;
        laughNext = '';
      }
      let clean = withoutTags(sentence);
      if (!clean) return void (changed = true);
      // What is always said, however much has been: a bid or a give-up in an auction, its own question
      // in Who Am I, the words a note handed it to say as they are, and the words a move it made by a
      // call still has to be heard with. (A reaction before the move used up the count, and the move
      // was written and never said.)
      const move = auction && (readCohostBid(clean, secret) !== null || cohostGivesUp(clean, secret));
      // In Who Am I, the first word in the reply that answers them, read as the game reads it (answerIn).
      // Cut by the count, the creator heard no answer and the game kept none (2026-11-25). Not "Right."
      // alone, which is the small word dropped before its own question.
      const answers = whoAmI && !answered && readAnswer(clean) !== null && !ONLY_FILLER.test(clean);
      const owes = owed.some((word) => clean.toLowerCase().includes(word.toLowerCase()));
      const handedHere = handed.find((one) => !one.said && saysHanded(clean, one.words));
      // Told to stop after the words it was handed ("Then stop and wait for their answer."), and they
      // are said: nothing more of the line is, a second question of its own included.
      if (stoppedAfterHanded && !move && !owes) return leaveOut(clean, 'it was to stop after the words it was handed');
      const must = move || owes || !!handedHere || answers || (whoAmI && ASKS_ABOUT_ITSELF.test(clean));
      if (!must && (counted >= room || (!long && wordsSaid >= WORDS_BEFORE_CUT))) return leaveOut(clean, counted >= room ? `more than the ${room === 1 ? 'one sentence' : `${room} sentences`} this line has` : `the line is past ${WORDS_BEFORE_CUT} words`);
      // The creator is never told to hurry, to move or to guess, and a line does not end on a wish. In Who
      // Am I nor is he told to ask, or that it is waiting for his question (see handsBack).
      // (Not when they asked leave to ask: then that is the answer. See ASKS_LEAVE_TO_ASK.)
      if (!must && !leaveAsked && handsBack(clean, whoAmI, theyAsked)) return leaveOut(clean, 'it hands them the turn');
      // (A clause that does, after something of its own, comes off: "Yeah, I'm here, ask me.")
      const handing = must || leaveAsked ? sentence : withoutHandBack(sentence, whoAmI, theyAsked);
      if (handing !== sentence) {
        handlers.onTrace?.(`chain: took the end that hands them the turn off "${clean.slice(0, 60)}"`);
        sentence = handing;
        clean = withoutTags(sentence);
        changed = true;
      }
      // Their name, called out again too soon, comes out of the sentence.
      const calledAgain = !!namesThem && Date.now() - nameSaidAt < NAME_AGAIN_MS;
      if (calledAgain) {
        const without = withoutVocative(sentence, creatorName);
        if (without !== sentence) {
          handlers.onTrace?.(`chain: took their name out of "${clean.slice(0, 60)}"`);
          sentence = without;
          clean = withoutTags(sentence);
          changed = true;
          if (!clean) return;
        }
      }
      // Past its share of online words and stand-in swears (see ChainOptions.slangSpent): the address word
      // or the opening swear comes out, and a sentence with one still in it is not said. A move is said as
      // it is: a bid or a give-up left unsaid leaves the game waiting on it.
      const slangy = (text: string) => asked<boolean>(() => options.slangSpent?.(text) === true, false);
      if (slangy(clean)) {
        const had = clean;
        const plain = withoutSlangWords(sentence);
        if (plain !== sentence) {
          sentence = plain;
          clean = withoutTags(sentence);
          changed = true;
          handlers.onTrace?.(`chain: took an address word or a stand-in swear out of "${had.slice(0, 60)}": it has had its share of them`);
        }
        // (Read for a move again as it now stands: the game reads "Bro, I'm out." as no give-up, and "I'm out." as one.)
        const moves = must || (auction && (readCohostBid(clean, secret) !== null || cohostGivesUp(clean, secret)));
        if (!clean || (!moves && slangy(clean))) {
          unsaid.add('slang');
          return leaveOut(had, 'an online word or a stand-in swear, and it has had its share of them');
        }
        if (slangy(clean)) handlers.onTrace?.(`chain: a move with an online word or a stand-in swear in it is said as it is ("${clean.slice(0, 60)}")`);
      }
      // A sentence it said a moment ago, or the point its last line made, is not said again (see saidAgain).
      const repeated = must ? null : saidAgain(clean, lines, spoken);
      if (repeated) {
        unsaid.add('again');
        return leaveOut(clean, `it said "${repeated.slice(0, 40)}" a moment ago`);
      }
      // A sentence that contradicts the board is not said: the line is written once more from the true state.
      const state = asked<string | null>(() => options.vet?.(clean) ?? null, null);
      if (state) {
        leaveOut(clean, 'wrong about the board');
        refused = state;
        clearTimeout(spareTimer);
        spare = null;
        quit?.abort();
        return;
      }
      // What was held back: a small word goes if this is its question (or the words it was handed), a
      // worn phrase goes if this is anything.
      if (spare) settleSpare(spare.filler ? ASKS_ABOUT_ITSELF.test(clean) || !!handedHere : true);
      if (!must) {
        // (So is anything in front of words it was to say with nothing in front of them.)
        if (!voiced && ((whoAmI && ONLY_FILLER.test(clean)) || handed.some((one) => one.alone && !one.said))) return holdSpare(sentence, clean, true);
        // (Not in Who Am I: its questions are built alike on purpose. A run it wore out in earlier
        // sessions on this deck counts as one worn out today: see ChainOptions.wornBefore.)
        const worn = !whoAmI && (wornOut(clean, lines, asked<ReadonlySet<string> | undefined>(options.wornBefore, undefined)) || (calledAgain && new RegExp(`^${escaped(creatorName)}[.!?…]*$`, 'i').test(clean)));
        if (worn) return voiced ? leaveOut(clean, 'a phrase it has worn out') : holdSpare(sentence, clean, false);
      }
      // A first sentence of a few words is not counted: the flat no before the reason, their own price
      // thrown back before the jab. A move is.
      voice(sentence, clean, move || !(voiced === 0 && clean.split(/\s+/).length <= OPENER_WORDS));
      if (answers) answered = true;
      if (handedHere) {
        handedHere.said = true;
        if (handedHere.stop) stoppedAfterHanded = true;
      }
    };

    let settle: ReturnType<typeof setTimeout> | undefined;
    /**
     * Keep a line of its own in the conversation. Never an empty one: a turn with nothing in it is
     * refused by the service, and every reply after it fails. (Traced on 2026-11-25, not yet seen: told
     * to wait silently after a move, a writer answers with nothing.)
     */
    const keep = (turn: Turn & { role: 'assistant' }) => {
      if (!turn.content.trim() && !turn.calls?.length) return;
      turns.push(turn);
      mine.own.push(turn);
    };
    try {
      if (fixed) {
        // Words it was handed, with no writer in between: said as they are, and kept as its own line.
        wroteAt = began;
        const clean = withoutTags(fixed);
        if (clean) voice(fixed, clean, true);
        keep({ role: 'assistant', content: fixed });
      }
      let again = ''; // the state a refused line is written again from, or why none of it was said
      let againFor: 'board' | 'unsaid' | '' = '';
      let called = false; // it has made a move by a call in this reply
      for (let round = 0; round < (fixed ? 0 : 4); round++) {
        const riding = again ? [...passing, `PRODUCER: ${again}`] : passing;
        const shown: Turn[] = riding.length ? [...turns, { role: 'user', content: riding.join('\n') }] : turns;
        let buffer = '';
        kept = [];
        changed = false;
        refused = null;
        unsaid.clear();
        // (The writer of one round can be stopped without stopping the reply: see `refused`.)
        const writing = new AbortController();
        const stopRound = () => writing.abort();
        stop.signal.addEventListener('abort', stopRound, { once: true });
        if (stop.signal.aborted) writing.abort();
        quit = writing;
        const onText = (delta: string) => {
          if (refused !== null) return;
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
              if (stop.signal.aborted || refused !== null || !buffer.trim()) return;
              const whole = buffer.trim();
              buffer = '';
              say(whole);
            }, SENTENCE_SETTLES_MS);
        };
        // (While a move made by a call is in the conversation it is shown, the tools go with it: Claude
        // refuses a conversation with a call in it and no tools to match. Not checked against the
        // service; if it is wrong, the cost is the slower first word that tools bring.)
        // (A reply begun at their pause is never offered them: a move made by a call could not be taken
        // back if the line were dropped. See heardEarly, which only begins one where no call is in the
        // conversation.)
        const withTools = tools.length > 0 && (called || turns.some((turn) => turn.role === 'tool') || (!held && (options.toolsNow?.() ?? true)));
        const write = () => (options.write ?? (who.by === 'openai' ? openaiWrites : claudeWrites))(shown, withTools, writing.signal, onText);
        // A connection that drops before a word is written is tried once more: one "fetch failed"
        // ended a whole test game on GPT-6.2 Sol. Once words are out, there is no taking them back.
        // A writing stopped part way (cut off by their voice, a sentence of it wrong about the board, the
        // session closing) was asked for and is billed for what it read and wrote, but it brings back no
        // counts: it is a call of unknown cost, never left out of the count as if it were free. (A
        // connection that failed before a word, which is asked once more, is not counted.)
        const stoppedWriting = () =>
          handlers.onUsage?.({ input_tokens: 0, output_tokens: 0, chain: { model: who.model, usd: null, unknown: true, stopped: true } });
        const written = await write()
          .catch(async (err) => {
            // (Stopped on purpose, because a sentence of it was wrong about the board.)
            if (refused !== null && !stop.signal.aborted && !closed) {
              stoppedWriting();
              return null;
            }
            if (stop.signal.aborted || writing.signal.aborted || closed || buffer || voiced || spare) {
              stoppedWriting();
              throw err;
            }
            handlers.onTrace?.(`chain: the writer did not answer (${err instanceof Error ? err.message : err}); asking once more`);
            await new Promise((resolve) => setTimeout(resolve, 250));
            return write();
          })
          .finally(() => stop.signal.removeEventListener('abort', stopRound));
        clearTimeout(settle);
        for (const sentence of takeSentences(buffer, true).sentences) say(sentence);
        // (Read through a function: say() sets it, and the compiler takes it for still unset here.)
        const wrong = ((): string | null => refused)();
        if (wrong === null) settleSpare(false);
        // Counted as the voice services are: what the writing cost, turned into the tokens that would
        // cost the same at this writer's price for reading. A writing of unknown cost is counted as a call
        // of unknown cost (LiveUsage.counted), never as $0.
        if (written) {
          handlers.onUsage?.(written.usd === null
            ? { input_tokens: 0, output_tokens: 0, chain: { ...written.counted, usd: null, unknown: true } }
            : { input_tokens: Math.round((written.usd / who.inUsd) * 1e6), output_tokens: 0, chain: { ...written.counted, usd: written.usd } });
        }
        if (wrong !== null) {
          // What it had said of this round stands. The sentence that was wrong about the board was never
          // said, and neither was anything after it: a move it made with that sentence is not made.
          keep({ role: 'assistant', content: kept.join(' ') });
          if (againFor) {
            handlers.onTrace?.(`chain: written again, and ${againFor === 'board' ? 'still' : 'this time'} wrong about the board: saying nothing`);
            break;
          }
          handlers.onTrace?.(`chain: a sentence of it was wrong about the board, so the line is written once more (${wrong.slice(0, 80)})`);
          handlers.onSent?.('note', `PRODUCER: ${wrong}`);
          again = wrong;
          againFor = 'board';
          continue;
        }
        // Every sentence of the round was left out because it had said it a moment ago or it carried a
        // word it has had its share of, and nothing of the line has been heard: it is written once more,
        // told why, and not left unanswered (2026-11-25). Once: written again and left out again, it says
        // nothing. (A line left out for handing them the turn is not written again: silence is the point.)
        if (written && !written.calls.length && !voiced && unsaid.size && !againFor && !stop.signal.aborted && !closed) {
          const why = [...unsaid].map((one) => UNSAID_WHY[one]).join(' ');
          handlers.onTrace?.(`chain: none of it was said (${[...unsaid].join(', ')}), so the line is written once more`);
          handlers.onSent?.('note', `PRODUCER: ${why}`);
          again = why;
          againFor = 'unsaid';
          continue;
        }
        if (!written) break; // (a round has no account from its writer only when it was refused, which is dealt with above)
        // What was written and not said was never said: the conversation keeps only what went to the voice.
        if (written.calls.length) keep({ role: 'assistant', content: written.text, calls: written.calls, raw: written.raw });
        else if (changed || !written.text.trim()) keep({ role: 'assistant', content: kept.join(' ') });
        else keep({ role: 'assistant', content: written.text, raw: written.raw });
        if (!written.calls.length) break;
        called = true;
        let settled = true; // every move of this round wants no more words
        turns.push({
          role: 'tool',
          results: written.calls.map((call) => {
            const raw = handlers.onToolCall?.(call.name, call.input) ?? { ok: false, reason: 'No such action.' };
            const { mustSay, sayIt, quiet, ...result } = (typeof raw === 'object' && raw !== null ? raw : { result: raw }) as { mustSay?: string[]; sayIt?: string; quiet?: boolean };
            // A move made without a word is invisible on a call: it is told what still has to be heard.
            const unsaid = !!mustSay?.length && !mustSay.some((word) => spoken.toLowerCase().includes(word.toLowerCase()));
            if (unsaid) owed = mustSay!;
            if (unsaid || quiet !== true) settled = false;
            return { id: call.id, content: JSON.stringify({ ...result, ...(unsaid ? { say_now: sayIt ?? `Say it out loud now, once, your way: ${mustSay![0]}.` } : {}) }) };
          }),
        });
        // A result that asks for quiet, with nothing left to be heard, ends the reply there. Given one
        // more round a writer answers "wait silently" with a line nobody asked for, or with nothing.
        if (settled) break;
        // The line that goes with a move is counted afresh: the reaction before the move does not use it up.
        counted = 0;
        wordsSaid = 0;
      }
      await line;
      if (chars) handlers.onUsage?.({ input_tokens: 0, output_tokens: Math.round(((chars * TTS_USD_PER_CHAR) / who.outUsd) * 1e6), chain: { voice: TTS_MODEL, chars } });
    } catch (err) {
      clearTimeout(settle);
      clearTimeout(spareTimer);
      if (!stop.signal.aborted && !closed) {
        handlers.onTrace?.(`chain: the reply failed: ${err instanceof Error ? err.message : err}`);
        // Half a turn must not be left behind: a conversation that ends on a call with no result is refused.
        while (turns.length && turns[turns.length - 1]!.role === 'assistant' && (turns[turns.length - 1] as { calls?: Call[] }).calls?.length) turns.pop();
        if (!mine.started) fail(`The cohost could not answer: ${err instanceof Error ? err.message : 'unknown error'}`);
      }
    } finally {
      mine.done = true;
      lastDoneAt = Date.now();
      // What of it was heard is a line it has said, whether or not it got to the end of it.
      if (mine.text) lines.push(mine.text);
      if (lines.length > 40) lines.splice(0, lines.length - 40);
      // (A reply the creator talked over is over too: the session is waiting to be told so, to write
      // down what of it was heard. Stopped part way, it used to end without a word, and its text ran
      // on into the next reply's.)
      if (mine.started && !closed) handlers.onEvent({ type: 'cohost-done' });
      if (current === mine) current = null;
      // What came in while it was being said is answered when it has been heard.
      if (wantAnother && !closed && !current) answerWhatCameIn();
    }
  }

  /**
   * While its own last line is still being heard, what comes in is not answered yet: one reply to all
   * of it starts being written a little before the line ends (see `aheadMs`), and sounds when the
   * line is over (see floor). Until 2026-11-25 the reply was written and said the moment the line's
   * sound had all arrived, seconds before it had been heard, and every sentence of the creator's in
   * that time got a reply of its own (three to one sentence at 2026-11-25T03-13-11 t=188.6 to 192.9).
   * Returns false when the line is over, or as good as: the reply is written now.
   */
  function waitForItsLine(): boolean {
    clearTimeout(later);
    const wait = itsLineEnds() - who.aheadMs - Date.now();
    if (wait <= 0 || options.instantPlayback) return false;
    wantAnother = true;
    later = setTimeout(answerWhatCameIn, wait);
    return true;
  }
  function answerWhatCameIn() {
    clearTimeout(later);
    // (A reply that is under way picks this up when it ends.)
    if (closed || !wantAnother || (current && !current.done)) return;
    // (The line may have been stopped and started again by the studio since: looked at afresh. A line
    // it is to cut in with waits for nothing.)
    if (!overTalkNext && waitForItsLine()) return;
    wantAnother = false;
    if (!said.length && !notes.some((note) => note.asks)) return;
    void reply(overTalkNext);
    overTalkNext = false;
  }

  /** Ask for a reply: now, or after the one being written if that has already started to be heard. */
  function respond(overTalk = false) {
    if (closed) return;
    if (current && !current.done) {
      // A line that has begun is its answer, and words it was handed are said as they are: what has
      // come in since is answered after it.
      if (current.started || current.fixed) {
        wantAnother = true;
        return;
      }
      // Not a word of it is out yet: it is written again with what has just come in, so there is one
      // answer to everything and not two in a row.
      current.stop.abort();
      unsay(current);
      handBack(current);
      current = null;
    }
    // (A line it cuts in with waits for nothing.)
    if (!overTalk && !overTalkNext && waitForItsLine()) return;
    clearTimeout(later);
    void reply(overTalk || overTalkNext);
    overTalkNext = false;
  }

  /**
   * The line begun at their pause was not the whole of what they said (they went on, the final reading
   * had other words, or none came): every reply begun on it is stopped before a sound of it is heard,
   * and what they were shown is taken back. Their words go, and so does whatever was for that one
   * answer; what the producer had told it to keep goes back, to go with the next thing it is shown. A
   * cue among that is asked for again now.
   */
  function dropEarly(why: string) {
    const gate = early;
    if (!gate || gate.confirmed) return;
    early = null;
    clearTimeout(gate.timer);
    for (const one of gate.replies) if (!one.done) one.stop.abort();
    if (current && gate.replies.includes(current)) current = null;
    const gone = new Set<Turn>([...gate.turns, ...gate.replies.flatMap((one) => one.own)]);
    for (let at = turns.length - 1; at >= 0; at--) if (gone.has(turns[at]!)) turns.splice(at, 1);
    // What no writer had been handed yet goes too: the words at the pause and the note that came with
    // them, when the answer was put off behind a sound of its own (see waitForItsLine), and what was for
    // that answer and handed back for a rewrite (see handBack). (2026-11-25: left queued, they were
    // written later on top of the final reading, or answered with nothing else come in.)
    const waiting = said.indexOf(gate.words);
    if (waiting >= 0) said.splice(waiting, 1);
    const forIt = new Set<Note>([...gate.notes.filter((note) => note.passing), ...(gate.along ? [gate.along] : [])]);
    notes = notes.filter((note) => !forIt.has(note));
    // (Not one that has been replaced since by a newer one of the same name.)
    const back = gate.notes.filter((note) => !note.passing && !notes.includes(note) && !(note.name && notes.some((other) => other.name === note.name)));
    notes = [...back, ...notes];
    handlers.onTrace?.(`chain: dropped the answer begun at their pause on "${gate.words.slice(0, 60)}" (${why}), ${Date.now() - gate.at} ms after it was begun`);
    // (Nothing left to answer: the timer that waited to write it is let go, so the next pause can begin one.)
    if (wantAnother && !said.length && !notes.some((note) => note.asks)) {
      wantAnother = false;
      clearTimeout(later);
    }
    if (back.some((note) => note.asks)) respond();
  }

  // Nothing to connect to: it is ready as soon as whoever opened it has taken hold of it.
  setTimeout(() => {
    if (closed) return;
    if (silent) handlers.onTrace?.('chain: the voice is the silent one, so nothing is asked of ElevenLabs and every line is silence of the length its words would take');
    handlers.onEvent({ type: 'ready', voice });
    // Its bare lines, in an auction, made in this voice if they have not been already (see makeTakes).
    if (takesWanted.length) void makeTakes();
  }, 0);

  return {
    appendAudio() {
      // The producer's ears hear the microphone; what they write down arrives through heard().
    },
    heard(text, answer = true) {
      const theirs = text.trim();
      if (closed || !theirs) return;
      // (The session settles a line begun at their pause before it passes on another: see heardEarly.)
      dropEarly('another line of theirs came in');
      said.push(theirs);
      handlers.onSent?.('asked', theirs);
      if (!answer) return;
      // A word or two under its own line, that is no move and no question, is not answered: it is
      // shown to it with their next sentence. Seven in a hundred of the lines the ears wrote down in
      // the chain's real games were the ears hearing nothing ("you", "Thank you."), most of them under
      // its own voice, and Haiku answered five of its nine.
      const underItsLine = (!!current && current.started && !current.done) || Date.now() < playbackEndsAt;
      if (underItsLine && theirs.split(/\s+/).length <= 2 && !theirs.endsWith('?')) {
        // (With no word from the session on whether the game took a move from it: any number, and any
        // short word in Who Am I, where "Yes." is the move.)
        const move = asked<boolean | undefined>(options.moveJustMade, undefined) ?? (whoAmI || readSpokenMove(theirs) !== null || numbersIn(theirs).length > 0);
        if (!move) return void handlers.onTrace?.(`chain: "${theirs.slice(0, 30)}" came under its own line and is not answered`);
      }
      respond();
    },
    unheard(text) {
      this.heard?.(text, true);
      return true;
    },
    sayNow(line, after, then) {
      if (closed || !line.trim()) return false;
      // (Words handed to it are its answer: a line begun at their pause is not.)
      dropEarly('it was handed words to say');
      if (current && !current.done) {
        // In the middle of a line of its own: that line is its answer.
        if (current.started) return false;
        current.stop.abort();
        unsay(current);
        current = null;
      }
      if (after?.trim()) {
        said.push(after.trim());
        handlers.onSent?.('asked', after.trim());
      }
      // What its writer is to make of this comes after the fixed words in the conversation, and the
      // writer's line follows them: asked for now, written while they are being said, and heard when
      // they have been (see floor).
      if (then?.trim()) {
        notes.push({ text: then.trim(), passing: false, asks: true, after: true });
        handlers.onSent?.('asked', `PRODUCER: ${then.trim()}`);
        wantAnother = true;
      }
      void reply(false, line.trim());
      return true;
    },
    sendText(text) {
      if (closed) return;
      dropEarly('they typed a line');
      creatorStoppedAt = waitingSince = Date.now();
      said.push(text);
      handlers.onSent?.('asked', text);
      respond();
    },
    note(text, answer = false, delayMs = 0, passes, ifSilent = false) {
      const name = typeof passes === 'string' ? passes : undefined;
      if (name) notes = notes.filter((note) => note.name !== name);
      if (!text) return;
      // A cue that only asks for a reaction to what the creator did (`ifSilent`), coming in while a line
      // of its own is out that began after their voice was last on the microphone: that line has
      // answered them in words, and a reaction asked for on top of it is a second line nobody wanted.
      // What the cue says happened rides with the next answer, marked as dealt with, or is dropped when
      // it was only for one answer. (The rule Gemini Live keeps, 2026-11-25. A reply not yet sounding
      // is written again with the cue in it, so only a line already out can have answered them.)
      if (answer && ifSilent) {
        const out = current && current.started && !current.done ? current : Date.now() < itsLineEnds() ? sounded : null;
        const theirVoiceAt = creatorSpeaking ? Date.now() : (asked<number | undefined>(options.creatorLastVoiceAt, undefined) ?? creatorStoppedAt);
        if (out?.text && out.startedAt >= theirVoiceAt) {
          // (Its first sentence only, the fact: passed on whole, its ask came out one item late on top of
          // his jab on Gemini, by the same path. Rank 13 of the second judging, 2026-11-25,
          // mystery-gemini-scripted 51.2-52.5.)
          if (passes !== true) notes.push({ text: `This was for a moment you have since answered in words of your own. Keep what it tells you, and react to it no further: ${text.split(/(?<=[.!?])\s+/)[0]}`, passing: true, asks: false });
          handlers.onTrace?.(`chain: it answered them in its own words, so the reaction it was to be asked for is ${passes === true ? 'dropped' : 'only noted'}: ${text.replace(/\s+/g, ' ').slice(0, 120)}`);
          return;
        }
      }
      const entry: Note = { text, ...(name ? { name } : {}), passing: passes === true, asks: answer };
      notes.push(entry);
      if (answer) handlers.onSent?.('asked', `PRODUCER: ${text}`);
      if (!answer) return;
      if (delayMs <= 0) return respond();
      // A person does not always answer at once. The pause is real silence, held here.
      holding += 1;
      setTimeout(() => {
        holding -= 1;
        // If the creator started talking during the pause, the reply to them covers it. And a reply to
        // anything that began meanwhile has taken it in: asked again, it threw away the reply being
        // written for the same words, or added a line nobody asked for.
        if (!closed && !creatorSpeaking && !entry.shown) respond();
      }, delayMs);
    },
    remember(text) {
      notes.push({ text, passing: false, asks: false });
    },
    interject(text) {
      if (closed) return;
      dropEarly('it was to cut in');
      notes.push({ text, passing: false, asks: true });
      overTalkNext = true;
      respond(true);
    },
    creatorTalkingFor: () => (creatorSpeaking ? Date.now() - creatorStartedAt : 0),
    interrupted(playedMs) {
      // The reply the studio was playing is the one whose sound went out last. It has usually all
      // arrived by then and is no longer the one being written: looked for there, a line cut after four
      // seconds was written down as one of which nothing had been heard.
      const cut = sounded;
      playbackEndsAt = Date.now();
      // Whatever of it is still being written or fetched is never heard.
      if (cut && !cut.done) cut.stop.abort();
      const text = cut?.text ?? '';
      const totalMs = (cut?.audioBytes ?? 0) / BYTES_PER_MS;
      if (text && !(playedMs >= totalMs - 250 && cut?.done)) {
        // What was heard goes by sentence: each sentence's words went out at its first sound, so where
        // each begins in the reply is known (see heard.ts). A sentence the cut landed in is said to have
        // been cut part way, not guessed at word by word. (Of a reply still arriving, the last sentence
        // may not have all its sound yet, so it is never taken as heard whole.)
        const heard = heardOf(cut!.spans, totalMs, playedMs, { open: !cut!.done });
        notes.push({ text: cutOffNote(heard), passing: false, asks: false });
        // A reply written behind that line and not yet begun took the whole line as said: it is written
        // again, with this in front of it. (Its sound waits for their voice to stop either way.)
        const next = current;
        if (next && next !== cut && !next.done && !next.started && !next.fixed) {
          next.stop.abort();
          unsay(next);
          handBack(next);
          current = null;
          void reply(false);
        }
      }
      // The line is over now: what was waiting for the end of it waits no longer.
      if (wantAnother && !(current && !current.done)) answerWhatCameIn();
    },
    heldBack(again) {
      // Waiting to start again: a second and a half is the longest it waits. Started again: its whole
      // length from now. Either way its next reply does not sound until this one has been heard.
      if (options.instantPlayback) return;
      if (again && sounded) sounded.startedAt = Date.now();
      playbackEndsAt = again && sounded ? sounded.startedAt + sounded.audioBytes / BYTES_PER_MS : Math.max(playbackEndsAt, Date.now() + 1500);
      if (wantAnother && !(current && !current.done)) answerWhatCameIn();
    },
    floorBusy: () => creatorSpeaking || (!!current && !current.done) || holding > 0 || Date.now() < playbackEndsAt,
    quietSince: () => Math.max(creatorStoppedAt, lastDoneAt, playbackEndsAt),
    /**
     * Its answer begun on the reading made at their first pause (rank 41 of 2026-11-25). Talk was
     * answered from the final reading, 2.6 to 3.6 s from their last sound to its first in the real
     * chain games; begun at the pause, the writer has the half second to a second the final takes. It
     * is not heard until the final reading confirms the words (see sameLine), and it is dropped, with
     * everything it was shown, if they go on, if the final says something else, or if none comes. Only
     * from a standing start: nothing of its own being written or heard, nothing else waiting to be
     * answered, and no move by a call in reach.
     */
    heardEarly(text, along) {
      const theirs = text.trim();
      if (closed || !theirs || early) return null;
      // (Its own lines by its own reckoning: what the session says is still sounding may be a small sound
      // it has just made under them at this same pause, which its first sound waits out anyway: see
      // floor. A line of its behind the reader the session does not begin one under.)
      if ((current && !current.done) || wantAnother || holding > 0 || Date.now() < playbackEndsAt || said.length || notes.some((note) => note.asks)) return null;
      if (tools.length > 0 && (turns.some((turn) => turn.role === 'tool') || asked(options.toolsNow, true))) return null;
      const gate: Early = { words: theirs, at: Date.now(), confirmed: false, turns: [], notes: [], replies: [], timer: setTimeout(() => dropEarly('no final reading came'), EARLY_HOLD_MS), along: null };
      gate.timer.unref?.();
      early = gate;
      said.push(theirs);
      if (along?.trim()) notes.push((gate.along = { text: along.trim(), passing: true, asks: false }));
      handlers.onTrace?.(`chain: began its answer at their first pause, on "${theirs.slice(0, 60)}"`);
      respond();
      return {
        confirm(final) {
          if (early !== gate || closed) return false;
          if (!sameLine(gate.words, final)) {
            dropEarly(`the final reading was "${final.trim().slice(0, 60)}"`);
            return false;
          }
          gate.confirmed = true;
          early = null;
          clearTimeout(gate.timer);
          // (Kept in the conversation as the final reading has them, which is the better account.)
          for (const turn of gate.turns) if (turn.role === 'user') turn.content = turn.content.replace(gate.words, final.trim());
          handlers.onSent?.('asked', final.trim());
          // Something for this answer came in with the final reading (the game's word on their line, an
          // argument to answer, say): the answer is written again with it, as any not yet heard is, with
          // what was only for this answer handed to it again.
          const writing = current && gate.replies.includes(current) && !current.started ? current : null;
          if (writing && notes.length) {
            notes = [...gate.notes.filter((note) => note.passing && !notes.includes(note)), ...notes];
            handlers.onTrace?.(`chain: the final reading is the line it began at their pause, and something came in with it: its answer is written again, ${Date.now() - gate.at} ms on`);
            respond();
            return true;
          }
          handlers.onTrace?.(`chain: the final reading is the line it began at their pause, ${Date.now() - gate.at} ms on: its answer goes out`);
          return true;
        },
        drop(why) {
          if (early === gate) dropEarly(why);
        },
      };
    },
    murmurs() {
      // (Asked for by the session when they are switched on: made at once, if they have not been already.)
      if (!murmursWanted) {
        murmursWanted = true;
        takesWanted = [...MURMUR_LINES, ...takesWanted];
        void makeTakes();
      }
      return silent ? [...MURMUR_LINES] : MURMUR_LINES.filter((words) => takes?.has(words));
    },
    murmur(words) {
      // (The silent voice's is silence of the length the words would take, as its lines are.)
      if (silent) return Buffer.alloc(Math.round((Math.max(1, words.length) * SILENT_MS_PER_CHAR * BYTES_PER_MS) / 2) * 2);
      return takes?.take(words) ?? null;
    },
    close() {
      if (closed) return;
      closed = true;
      clearInterval(watch);
      clearTimeout(later);
      if (early) clearTimeout(early.timer);
      takesStop.abort();
      current?.stop.abort();
    },
  };
}
