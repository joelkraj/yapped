/**
 * The text of a transcribed word as captions show it. The transcript keeps what was heard; this only takes
 * out what nobody said: separators and symbols that came in with the cohost's reply text, and the odd
 * mishearing the game's own record can put right.
 *
 * (5 Dec evaluation: 5718f1's cohost words held nine "•" separators from its replies, one of them leading
 * a Gremlin caption in the edit; every session but four held a lone "-"; b5596f's "I bid 3" and "I bid 5"
 * were transcribed "a bit 3" and "a bit 5", and "a bit 3" was burned into three Shorts and the episode.)
 */

/**
 * Punctuation a caption keeps. Everything else that is not a Latin letter, a digit, a currency sign or a
 * space goes: bullets, dots used as separators, arrows, marks, emoji, other scripts. (cae512's Gremlin said
 * "不客气。" live; the captions are English.) Accents written as a separate mark ("cafe" + U+0301) and the
 * modifier-letter apostrophe ("donʼt") are part of the word and are kept; the word is composed first.
 */
const KEPT = /[^\p{Script=Latin}\p{M}\p{N}\p{Sc}\s.,!?;:'’‘ʼ"“”()\-–—…/&%#*@+°]/gu;

/** A word as captions show it, or '' when nothing in it is a word (a lone "•" or "-"). */
export function wordText(text: string): string {
  const kept = text.normalize('NFC').replace(KEPT, '').replace(/\s+/g, ' ').trim();
  return /[\p{Script=Latin}\p{N}]/u.test(kept) ? kept : '';
}

interface Timed {
  text: string;
  startSec: number;
  endSec: number;
  speaker: string;
}

interface GameState {
  t: number;
  type: string;
  format?: string;
  phase?: string;
  budgets?: unknown;
}

const NUMBER = /^\$?(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)[.,!?]*$/i;
/** What "bid" was heard as. ("bet" is not here: "I bet 5 he folds" is said during bidding.) */
const MISHEARD_BID = /^(bit|bed)$/i;

/**
 * Whether the game was taking bids at `at`: an auction, in its bidding phase, by the last game state
 * recorded at or before then.
 */
function biddingAt(states: GameState[], at: number): boolean {
  let last: GameState | undefined;
  for (const state of states) {
    if (state.t > at + 0.15) break;
    last = state;
  }
  if (!last) return false;
  const auction = last.format === 'blind-auction' || (!last.format && last.budgets !== undefined);
  return auction && last.phase === 'bidding';
}

/**
 * Every word as captions show it: what nobody said taken out (`wordText`), and words with nothing left
 * dropped. While an auction is taking bids, the creator's "a bit" or "a bed" straight before a number is
 * "I bid": the record shows a bid was being made then, and "a bit three" is not something anyone says.
 * Nothing else is changed: a word that was said stays as it was heard, and a lone number is a number said
 * (b5596f's lone "3" and "5" were the bids, said again).
 */
export function tidyWords<T extends Timed>(words: T[], events: { t: number; type: string }[] = []): T[] {
  const states = (events as GameState[]).filter((event) => event.type === 'game').sort((a, b) => a.t - b.t);
  const out = words.map((word) => ({ ...word, text: wordText(word.text) })).filter((word) => word.text);
  if (!states.length) return out;
  // (Each speaker's words in order, so "next" is the same speaker's next word.)
  const creator = out.filter((word) => word.speaker === 'creator').sort((a, b) => a.startSec - b.startSec);
  creator.forEach((word, i) => {
    const next = creator[i + 1];
    if (!MISHEARD_BID.test(word.text) || !next || !NUMBER.test(next.text) || next.startSec - word.endSec > 1) return;
    // (Only after "a": "a bit 3" and "a bed 5" are not said, where "bit 3" on its own might be a count.)
    const before = creator[i - 1];
    if (!before || !/^a$/i.test(before.text) || word.startSec - before.endSec >= 0.6) return;
    if (!biddingAt(states, word.startSec)) return;
    word.text = 'bid';
    before.text = 'I';
  });
  return out;
}
