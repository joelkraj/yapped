import { asYou, livedFor, readWants, thing, wantsAsk, WANTS_WRITER, type Want } from '../cohost/character.js';
import type { AuctionDeck, AuctionState, GameAction, GameItem, Player } from '@yapped/shared';
import { createFeelings } from '../cohost/feelings.js';
import { isDig, teasedAsAI } from '../cohost/dig.js';
// (How alike two lines are: one test for the game's overused() and the session's, since 2026-11-25.)
import { alike } from '../cohost/worn.js';
import type { CueWhen, Game, GameOptions, Set } from './game.js';
import { boastWords, createAsker } from '../cohost/chemistry.js';
import { ANSWER_ROOM, ANSWER_ROOM_CHAIN, CALLS_NEXT, FACE_THEM, MOVES_ON_JUDGE, PRODUCER_ANSWERS, PRODUCER_VOICE, UNANSWERED_VOICE_MS, WANTS_START, WINDS_DOWN, asksForNext, firstItemDue, judgedMovesOn, madeOfNoise, mayAskMovesOn, movesOnAsk, nextIsLastWord, nextItemDue, requestDue, wantsAnswer, talkingPast, type Request } from './player.js';
import { cohostGivesUp, numberInWords, readCohostBid, readSpokenMove, numbersIn, saysYouGotIt, weighsABid, wrongHandoverPrice, type SpokenMove } from './spoken.js';
import { NOTES_RULE, firstNote, notesFor, prepareArguments } from './arguments.js';
import { dealt, shuffle, withMust } from './deal.js';
import { closeStep, closeTimings, countingDown, endsBidding, holdFor, liveTalk, needleAfter, quietNeeded, sameClosing, type Closing, type Hold, type Said } from './close-window.js';

/** Wait this long for a sentence to finish being transcribed before asking the referee about it. */
const SETTLE_BEFORE_JUDGING = 450;

// Pacing at normal speed, in ms. The creator's pace setting scales all of it.
//
// The finished video is fast because it is edited: every gap is cut. Live, the game is played at the
// speed two people actually talk, and the producer WAITS. It never moves the game on while either of
// them is talking, and it leaves a real silence before it does: the banter and the arguments are the
// show, and the item is only the excuse for them.
/** With no bid this long after the item is read out, the cohost is told to open... */
const COHOST_OPENS_AFTER = 5000;
/** ...or this long, when it has already made its sound about the item: the quiet after that is the creator thinking. */
const COHOST_OPENS_AFTER_ITS_SOUND = 7000;
/**
 * With no bid at all this long after the item is read out, the cohost is pushed once more to open at a
 * dollar (in a build-off nothing goes unbid: see `unbid`). With the category a secret, nobody wants
 * the thing and it joins the leftovers.
 */
const NO_TAKERS_AFTER = 14_000;
/** A backstop only: a thing still with no bid this long after it was read is set aside, so a game cannot hang on it. */
const NO_TAKERS_AT_LATEST = 28_000;
/** Told to open a thing nobody has bid on, the cohost has this long to do it before it is pushed, or the backstop is reached. */
const UNBID_PUSH_AFTER = 6000;
/**
 * When the creator sits on the cohost's bid for this long, the cohost keeps them company with a line
 * about the thing (not a warning to them: 2026-11-25). (It was 3 s, and 4 of 6 such lines landed on the
 * creator's own move: "He's guarding my door." on top of "You can have it. I'll pass." Study of
 * 2026-11-25. Moved to 5 s, and the sale it comes before from 5 s to 8 s, together: the sale test
 * runs first, so a lean later than the sale would never be sent.)
 */
const NEEDLE_AFTER = 5000;
// A bid nobody answers wins the item after a window of silence (5 s, or 8 s for a bid of the cohost's
// that the creator is still thinking about: the lean comes first). Anyone talking starts the count
// again. The window is a setting, and a sale that comes due waits for the ears and the referee: see
// close-window.ts and GameOptions.close.
/** The last stretch of the count that is shown on the board before the sale (see AuctionState.closing). */
const CLOSING_SHOWN_MS = 3000;
/** One lean in six is not sent: a friend does not fill every silence. */
const NEEDLE_PASSES = 1 / 6;
/** A bid of the creator's that the cohost has neither beaten nor given up on is put to it again after this long... */
const ANSWER_AFTER = 4000;
/**
 * ...or this long on a chain, whose answer to a bid is handed to its voice at once with no writer: by
 * then one that has not come is not coming. And after a bid it has weighed out loud, on any voice:
 * the answer is the next thing it says.
 */
const ANSWER_AFTER_QUICK = 2500;
/** ...and the item does not go to them for this long after that, so it has the time to say its answer. */
const ANSWER_HOLD = 3500;
/** A bid wins after this long at a breath, and 10 s later whatever the creator is saying (the cohost's own voice holds it a while longer: see holdFor in close-window.ts). Only a backstop, so a game cannot hang on one item. */
const SOLD_AT_LATEST = 60_000;
/** A bid nobody can beat sells at a breath (the cohost's from 6 s on, theirs from CANNOT_BEAT_AFTER); this is when it sells whatever is going on (a room that is never quiet). */
const UNBEATABLE_AT_LATEST = 15_000;
/** After a sale, the next item waits at least this long... */
const NEXT_ITEM_AFTER = 3000;
/** ...and then for this much unbroken silence. While they are still going at each other, it waits. */
const NEXT_ITEM_GAP = 2500;
/** A backstop only, counted from the sale: the reader never talks over an argument sooner than this, and past it takes the first breath. */
const NEXT_ITEM_AT_LATEST = 60_000;
/**
 * ...but where the microphone cannot say whether anyone is talking (it is loud: see earsSay), past this
 * the reader goes once the producer's ears say nobody is mid-sentence (see inFlow). On 2026-11-27 a fan
 * on the microphone held the next item 69 and 77 s after a sale while he asked what they were waiting
 * on. In a quiet room an argument still runs its course: there the first 0.6 s breath 20 s on would
 * come before his comeback to a line of the cohost's (review of 2026-11-27).
 */
const NEXT_ITEM_BY_EARS = 20_000;
/** A line held for them after a sale to them waits on their quiet this long at most, then on the ears (see saleHeld in tick). */
const HELD_AT_LATEST = 8000;
/**
 * Whether someone is mid-sentence is the producer's ears' to say, not the microphone's level (see
 * inFlow). Words of theirs written this recently may still be going on: the ears write a short line
 * 0.53 s after it, 1.62 s at the ninetieth percentile (see Set.earsBusy)...
 */
const IN_FLOW_MS = 1500;
/**
 * ...a line the ears have been on this long with nothing of theirs written is the room. (A fan's rumble
 * kept them on one for minutes, 2026-11-27T19-46-20. His own lines run on past the 10 s this was: 11.4 s
 * of sound read at 2026-11-21T06-18-50 t=298.2, 14.4 s at 2026-11-25T03-13-11 t=189.9.)...
 */
const EARS_TRUSTED_MS = 20_000;
/** ...and they are off a line once they have been off it this long: in a noisy room they are back on one within a tick. */
const EARS_OFF_MS = 300;
/** Their microphone quiet this long, the room's own quiet is the reader's and the cohost's to break (as Set.quietFor reckons it)... */
const MIC_QUIET_MS = 400;
/** ...and with it loud, on a set that cannot say whether its voices are still heard (see Set.voicesSounding), a line of the cohost's may still be playing this long after its words were all handed over. */
const LINE_TAIL_MS = 2000;
/** The first item waits for the cohost's opening line to be said, or this long if it never comes. */
const FIRST_ITEM_AT_LATEST = 12_000;
/** With no opening line (a secret category) the reader's first item is the first sound, this long after the game starts. */
const FIRST_ITEM_UNOPENED = 800;
/**
 * After a sale to the creator the first word is theirs: the cohost's line about it is held this long
 * for them to speak, and then for this much quiet, and is asked for only if nobody has said a word.
 * (In 92 reference items the winner speaks first after 79% of the sales that get a word. The sale cue
 * used to go out 0 to 200 ms after the board moved, whoever had won, and by the order of its lines
 * the cohost spoke first after 11 of the creator's 13 wins. Counted 2026-11-25. The two and a half
 * seconds are a guess: the gaps in those Shorts are cut.)
 */
const HOLD_AFTER_THEIR_WIN = 2500;
const HOLD_QUIET = 1500;
/** Held, and still nobody has said a word: one time in three the cohost says nothing either. (One sale in six on camera gets no word at all.) */
const SILENT_SALE_PASSES = 0.33;
/** After a win of theirs the reader waits this long (and for NEXT_ITEM_GAP of quiet) until they have spoken... */
const NEXT_AFTER_THEIR_WIN = 4000;
/** ...and once they have, this long after their words, and for this much quiet. */
const NEXT_ONCE_THEY_SPOKE = 2000;
const GAP_ONCE_THEY_SPOKE = 1200;
/** A question the cohost has put to them is waited on this long at most before the reader goes on. */
const ANSWER_TO_IT_WITHIN = 8000;
/** A bid of theirs that the cohost cannot beat sells once it has said so, or after this long. */
const CANNOT_BEAT_AFTER = 4000;
/** Owning up to a bluff, or cursing a thing they are stuck with, is listened for this long after a sale. */
const AFTER_SALE_TALK = 15_000;
/**
 * After a thing the cohost has bought, with the creator saying nothing, one line of its own before the
 * reader: one of the gaps in a game that are its to fill (rank 23, item 2, 2026-11-25). It ended 4 of
 * 214 silences of four seconds or more by itself, where the Makeshift hosts split the words 49 to 51.
 * Their microphone quiet this long (the session checks it again as the cue leaves: see CueWhen.unasked)...
 */
const OWN_LINE_QUIET = 2500;
/** ...its own line about the sale over this long, so the two are not one breath... */
const OWN_LINE_GAP = 1200;
/** ...and that line waited for this long at most after the sale: past it, the moment has gone. */
const OWN_LINE_WITHIN = 7000;
/**
 * What it is asked for then. Never what they should do next: that is a prod, and he is never hurried.
 * (It was "about what you just bought" until 2026-11-25, right after a sale line about the same thing:
 * "That one hurt." and then "I shouldn't have spent that." with nobody speaking between, and one cheap
 * win crowed about three times, in the test games of that day (auction-gemini-scripted 38.6-41.0,
 * auction-gemini-replay 243.0-255.8). In a build-off it is what it still needs; in a mystery draft,
 * where nobody knows what it needs, the thing itself and not its price.)
 */
const ownLineAsk = (secret: boolean) =>
  secret ? 'One line, eight words or fewer, about the thing itself, not its price, starting with "I".' : 'One line, eight words or fewer, about what you still need, starting with "I". Not a prod.';
/**
 * A build named by its parts, two at a time, said as one thing (rank 29, item 4): the commonest kind of
 * callback in the reference auctions, which have 1.1 callbacks a minute for the pair where the cohost
 * had 0.27, half of them memory notes recited. Two things and whose they are, nothing else.
 */
const recapAsk = (whose: 'You' | 'They', a: string, b: string) => `${whose} now own ${a} and ${b}. Say the two of them as one thing, six words or fewer${whose === 'You' ? ', starting with "I"' : ''}.`;
/**
 * A boast of theirs, handed back the moment it goes wrong, or owned when it came true (rank 29, item 2).
 * Their words are quoted on purpose, eight at most (see boastWords): the hosts throw a guarantee back in
 * the same words ("You guaranteed it!"), and of three boasts held in fifteen sessions none came back.
 */
const boastBack = (when: string, words: string) => `${when}, they said "${words}". It has just gone wrong: give them their own words back, once.`;
const boastCame = (when: string, words: string) => `${when}, they said "${words}", and they called it: it stings.`;
/**
 * Holding them to a number, as a joke, once a game (rank 50, item 2): they named a number and took it
 * back, or raised their own bid with nobody against them, and the board keeps what they said. What the
 * joke is about, to ride on its answer; never with a number in it, since a number it says is a bid.
 */
const HOLDS_TO = { 'took-back': 'that they cannot take their number back', raised: 'that they just bid against themselves' } as const;
/**
 * Guessing out loud what is still to come, and collecting on it (rank 42, 2026-11-25). In 12 of the 15
 * labelled reference Shorts a host guesses what the moderator still has on the list, lets a thing go on
 * the strength of it, and collects or pays when it does or does not turn up (about 28 lines; the pattern
 * is in 24 of 80 Shorts and rises with views). The cohost said it was saving for better things and never
 * named what it expected, and nothing collected on it ("I'm saving my cash for better equipment.",
 * 2026-11-24T21-09-53 t=68.6). Once or twice a game, after it has let a thing go, it is asked what kind
 * of thing it is sure is still coming (the plan's words). The guess is its own: nothing it is told names
 * a thing before the reader puts it up. A small model checks each thing put up after it (see askComing).
 */
// (As a gamble since 2026-11-25: "sure of yourself" came out as a claim to know, "I know a better
// specialist is coming." with none to come, auction-gemini-scripted 81.0, where the hosts gamble out
// loud, "Do I gamble and hope that he has brown rice?" SRKSkqoRHxk 16.8.)
const COMING_ASK = 'You let this go hoping something of the same kind and better is still coming. Say what kind, in a few words, as a gamble you are taking or a question to yourself, starting with "I".';
/**
 * ...and with the category a secret, where any guess about it is a hunch, said in passing (the creator's
 * decision 1 of 2026-11-25: sureness shows in what it goes for, and a hunch is said as one). (Without the
 * words "hunch" and "draft" since 2026-11-25: every cue that asked about the category said them, and in
 * mystery-sonnet-scripted 8 of its 26 lines before the end were about the category.)
 */
const COMING_HUNCH = 'You let this go because something of the same kind and better is still coming. Say what kind, in a few words, starting with "I think".';
/**
 * ...said by it as the thing turns up, in place of the sound asked for with it; then it opens. (On a chain
 * voice two sentences, said so: the opener is the second, and a line is cut to its first three times in
 * four otherwise.) `loud` in a build-off only: in the mystery draft "loudly" came before anything was won,
 * "I knew it! One." and then the thing let go at $6 (mystery-gemini-scripted 97.5-109.2, 2026-11-25), and
 * loud is for a moment that has earned it (the creator's decision).
 */
const itCame = (given: string, open: string, two: boolean, loud = true) => {
  const knew = loud ? 'say you knew, loudly, in three words' : 'say you knew it, in three words';
  return `It came: this is what you were sure was still coming when you let ${given} go. ${two ? `Two short sentences: ${knew}, then open` : `${knew[0]!.toUpperCase()}${knew.slice(1)}, then open`} ${open}`;
};
/**
 * ...and when the last thing has gone by without it, said with that last sale, or as the bidding stops
 * with leftovers to hand out. (Without "for nothing" since 2026-11-25: said in place of its line on a
 * win, "I let that chef pick go for nothing." of a chef gone for $8, mystery-gemini-replay 150.5.)
 */
const neverCame = (given: string) => `Earlier you let ${given} go, hoping something better of its kind was still coming. It never came. Say so in one line.`;
/** Their own guess at what is still to come, held the way a boast is and given back at the same two moments: when it comes, and when it never does. */
const theirsCame = (when: string, words: string) => `${when}, they said "${words}", and here it is. Say they called it, four words or fewer, then wait for their number.`;
const theirsNever = (when: string, words: string) => `${when}, they said "${words}". It never came: give them their own words back, once.`;
/** The one question to the small model as a thing is put up while a guess is open. It is not the cohost and tells it nothing (see Set.think). */
const COMING_JUDGE = 'A player in an auction game said that a certain kind of thing was still to come. Say whether the thing just put up is what they meant. Reply YES or NO and nothing else.';
/**
 * ...with the category a secret, where nobody knows what a thing is good for and any loose match would
 * do: "I think a better performer is coming." was collected on a survival host, at $2
 * (mystery-gemini-replay 132.1 and 207.4, 2026-11-25). The same kind, and clearly better.
 */
const COMING_JUDGE_SECRET =
  'A player in an auction game said that a certain kind of thing was still to come, perhaps as they let another thing go. Say whether the thing just put up is that same kind of thing, and clearly better than the thing they let go, if they let one go. Reply YES or NO and nothing else.';
/**
 * What the creator says when they guess at what is still to come (the plan's three: "there is going to
 * be", "I am waiting for", "I am hoping for", and the ways a better one is said to be coming). Not
 * "I'm waiting for you" or "for the next one": those are about the game, not what is in it.
 */
const THEIR_COMING =
  /\bthere(?:'s|s| is| are|'re| will|'ll)? (?:gonna |going to |gotta |got to )?be (?:\w+ ){0,3}?(?:better|good|great|real|best|bigger|another|something)\b|\bi(?:'m| am) (?:just |still )?(?:waiting|hoping|holding out|saving(?: \w+){0,2}) for\b(?! (?:you|your|u|him|her|them|my turn|it to|the next (?:one|item|thing))\b)|\b(?:better|good|real|best|bigger) (?:one|ones|stuff|things?|\w+)(?:'s| is| are)? (?:still )?(?:coming|to come|on (?:the|its) way)\b/i;
/** A number said in a line, leaving out the "one" of "a better one" and "which one": a line with a number in it may be a bid. */
const hasNumber = (text: string) => numbersIn(text.replace(/\b(?:a|an|the|this|that|another|which|what|any|each|every|better|bigger|good|real|best|big|small|nice|great|next|other|last|first) ones?\b/gi, '')).length > 0;
/** What a line of its own says when it names what it is sure is still to come: kept as its guess (see heardComing). */
const COMES_LATER = /\b(?:coming|comes|come up|still|later|on (?:the|its) way|wait(?:ing)?|sav(?:e|ing)|better|bigger|real one)\b/i;
/** Its line with the guess is listened for this long after the sale it was asked with, while that thing is still the last one sold. */
const COMING_LINE_WITHIN = 20_000;
/** Where a guess said in the same breath as a give-up starts: after the first comma, colon, dash or stop with words after it (see heardComing). */
const GUESS_AFTER = new RegExp(`[,;:.!${String.fromCharCode(0x2014)}]\\s*\\S`);

// The end of a draft whose category is a secret, as the host of The Last Picks runs it in ten of ten
// muted drafts (counted 2026-11-25): the leftovers handed out by name (a median of 11 s before the
// reveal), the category line, then both lineups read back a thing at a time (a median of 8 lines over
// 34 s, a player reacting at once to 78% of them in about four words, the most extreme thing last in 8
// of 10), and it is over two turns later. Here the reader said "The rest get handed out.", the category
// 1.8 s after it, and one cue of 255 words asked for a reaction, a comparison of theories and a verdict
// at once: the cohost's first words came 9.0, 38.6 and 4.5 s after the reveal, and the creator read both
// boards out himself (2026-11-21T04-32-50 t=183.4).
/** A player addressed by name, or with no name set on the channel, addressed plainly: "Joel, you got a tiger." "You got a tiger." */
const toPlayer = (name: string, rest: string) => (name ? `${name}, ${rest}` : `${rest[0]!.toUpperCase()}${rest.slice(1)}`);
/** Whose board is full, said before what is left goes to the other one. */
const listDoneLine = (name: string) => toPlayer(name, 'your list is done.');
/** A leftover handed to a player by name: the first to them, and each one after it. */
const leftWithLine = (item: GameItem, name: string) => toPlayer(name, `you're left with ${inASentence(item.name)}.`);
const andLine = (item: GameItem) => `...and ${inASentence(item.name)}.`;
/** A lineup read back: its first thing, the ones between, and its last. */
const youGotLine = (item: GameItem, name: string) => toPlayer(name, `you got ${inASentence(item.name)}.`);
const thenLine = (item: GameItem) => `Then ${inASentence(item.name)}.`;
const finallyLine = (item: GameItem) => `And finally, ${inASentence(item.name)}.`;
/**
 * What a thing cost, thrown back once in the read-back: after the worst overpay (in the reference the
 * price is said for that one, dv2jkb7-mOI @133). Under five dollars nothing was overpaid, so no line
 * is recorded for less.
 */
const priceLine = (price: number) => `For ${numberInWords(price)} dollars.`;
const PRICE_LINES_FROM = 5;
/** A leftover nobody has said a word about is handed over once nobody has made a sound for this long (theirs come 1.5 to 2 s apart, after the cut)... */
const BLIND_HAND_GAP = 1600;
/** ...the category is said no sooner than this after the last of them... */
const CATEGORY_AFTER = 2000;
/**
 * ...and a line of the read-back this long after the cohost's reaction to the last one, for their
 * answer to it to start, or this long after a line nobody was asked about.
 */
const READ_BACK_GAP = 1500;
const READ_BACK_UNASKED = 1800;
/**
 * One reaction a line, then the next (2026-11-27). Once a line of the reader's has had a reaction from
 * one of them and the other's answer to it, the next comes on this short a breath. In the muted drafts a
 * player reacts at once to 78% of the lines read back, in about four words, and the next line follows
 * (eight lines over 34 s, after the cut). Here every line waited for the room to be quiet for 1.5 to 3 s
 * more, and in a quiet room the hand-out and read-back of 2026-11-27T19-39-08 came 16 to 19 s apart.
 * (After a line of theirs, the ears' word that they have finished counts too: see inFlow.)
 */
const NEXT_LINE_BREATH = 800;
/** The price follows the thing it is the price of at the reader's own breath. */
const PRICE_AFTER = 500;
/**
 * The category waits this long at most after the judge of both boards was asked (see askJudge): its
 * answer names the picks the reaction to the reveal is about. Late, everything is played as close.
 */
const JUDGE_WAIT = 5000;
/** ...and the read-back, which it orders, this long (the careful model's nine seconds and the quick one's four after them: see think.ts). */
const JUDGE_LATEST = 13_000;
/** A line asked of the cohost with a line of the reader's is given this long after that line ends to begin, before the quiet counts. */
const REACTION_WITHIN = 4000;
/**
 * What the cohost is asked about the one leftover it reacts to (the plan's words, 2026-11-25). The
 * card goes with the thing: a leftover that was never put up has not been in front of it before.
 */
const handedAsk = (who: string, named: string, note = '') => `The reader just handed ${who} ${named}. Three words or fewer about the thing itself: nobody knows the category yet.${note}`;
/**
 * A thing worded for a person ("Your ex") on its own board: it has none, and that is the shared joke of
 * the AI friend, not a past to make up. ("Twelve hours. With my ex.", mystery-sonnet-scripted 153.5,
 * 2026-11-25; the persona has no family, the creator's decision.)
 */
// (Said outright since 2026-11-25: with "that is the joke" it still said "Twelve hours. With her." of
// Your ex, mystery-sonnet-scripted 167.6.)
const noneOfItsOwn = (item: GameItem) => (/^(?:your|my)\s/i.test(item.name.trim()) ? ' You do not have one: say so, or groan at being handed one.' : '');
/**
 * What it reacts to as the reader reads a thing back, by what the judge made of the thing (see
 * readBackSteps): its own disaster, their good one, their disaster, or the thing as it is. (Until
 * 2026-11-25 every one was asked "under" the category's own words, and "flat" was the name and the
 * category: 6 of its 18 lines after the reveal said the category again, "Bagpipes. In a lift." "Three
 * pizzas in a lift.", where the hosts say 1 in 103 and say whether the pick is good or bad.) The groan
 * is said with how it came to own the thing (see backAsk): "Wait, did I? My bad." was its answer to a
 * pick it had opened on itself, mystery-gemini-scripted 152.0.
 */
const REACTS_WITH: Record<'groan' | 'credit' | 'flat' | 'plain', string> = {
  groan: 'a groan at your own pick',
  credit: 'grudging credit for their good one',
  // (Its name said flat read as the reader said back, "A bagpipe player. Bagpipes." as its last word,
  // mystery-sonnet-scripted 186.9, 2026-11-25.)
  flat: 'a laugh at their disaster, or a flat sound of pity, without its name',
  plain: '',
};
/**
 * ...and with the price of the worst overpay, read after it: a reaction to the buy, never the sum. (The
 * name said flat came out as the sum said back, "You paid six." to the reader's "For six dollars.",
 * mystery-gemini-scripted 147.0, 2026-11-25; the hosts react to the buy, dv2jkb7-mOI 133.0-148.5.)
 */
const REACTS_TO_PRICE = { cohost: 'a groan at what you paid for it', creator: 'a laugh at what they paid for it' } as const;
/**
 * The two laughs above, for a voice that does not make the sound: a laugh is offered only to a chain, as
 * in handNext, because Gemini said "Hahaha." as a word (auction-gemini-replay 268.3). Asked for one in
 * the read-back, it would say it the same way (review of 2026-11-25).
 */
const WITHOUT_A_LAUGH = { flat: 'a flat sound of pity at their disaster, without its name', creatorPrice: 'a sound of disbelief at what they paid for it' } as const;
/** ...and a thing with no judge's pick on it: good or bad, the way a friend says it, or its name with feeling. */
const REACTS_PLAINLY = "good or bad, in a friend's words, or its name said with feeling";
/**
 * The last line of a mystery draft, by the judge: the worse-off player owns it in 7 of the 10 muted
 * drafts, and it is over two turns after the read-back. (Asked to argue it a point at a time, it said
 * "I am locked in, Joel, but I'm not conceding.": 2026-11-21T06-18-50 t=323.7.) ("plainly better"
 * until 2026-11-25: the persona's word for a game it has lost came out as its own, "Yeah, I plainly
 * lost this round.", mystery-gemini-replay 199.1. No cue says it now.)
 */
const ENDS_BEATEN = (worst: string) => `Their lineup is the better one for this. Say so in six words or fewer, laughing at yourself, naming your worst pick${worst ? `, ${worst}` : ''}. Defend nothing. If they rub it in, take it.`;
const ENDS_AHEAD = (worst: string) => `Claim it in one short line, naming their worst pick${worst ? `, ${worst}` : ''}.`;
const ENDS_CLOSE = 'Call it close or claim it, one line; if they claim it too, one more line each, then leave it.';
/**
 * Asking them what they think the draft is, once a game after the second or third sale (in the muted
 * drafts a guess is answered by the other player once in 20, and the cohost asked for theirs 0 times
 * in 127 lines). Their answer is kept as their hunch (see theirHunch).
 */
const DRAFT_ASK = 'Ask them what they think this draft is, in six words or fewer, and stop. Your next line is made from their answer: steal it, or name the thing that breaks it.';
/**
 * When they ask it what the draft is: every real mystery session opened on that question (seven asks
 * in three), and it dodged three of them ("You're overthinking it. Just bid.", 2026-11-18 t=32.4) or
 * made a theory up before anything was read (2026-11-21T06-18-50 t=14.8).
 */
const NO_IDEA_YET = 'They asked what you think this draft is. Nothing has been read yet: say you have no idea, in five words or fewer.';
const HUNCH_NOW = 'They asked what you think this draft is. Answer at once with your current hunch and the thing it comes from, in one line.';
/**
 * What the reader says to hand one leftover to a player, in a build-off. (In the reference Shorts a
 * hand-out is named and one of the hosts says something to every one: 18 hand-outs in the 15 labelled
 * Shorts, each followed by a host line, about 100 such lines in 62 of 80. Here one line covered all of
 * it, "The rest get handed out.", and the creator was handed a home cinema and a basketball court
 * without a word: 2026-11-25T03-20-26 t=290.6.)
 */
const handOutLine = (item: GameItem, name: string) => `${item.name} goes to ${name}.`;
// ("The rest get handed out." covered all of it with the category a secret, and named nothing. Each
// leftover is handed by name now, there too: see startBlindEnd.)
/** After a hand-out nobody has said a word about the reader waits for this much quiet before the next one (once it has had its reaction and answer, NEXT_LINE_BREATH)... */
const HAND_OUT_GAP = 2500;
/** ...and past this long it takes the first breath, or goes once the ears say nobody is mid-sentence (the end of a mystery draft too)... */
const HAND_OUT_AT_LATEST = 8000;
/** ...and only this long after that does it stop waiting on someone the ears still hear talking. */
const LINE_LAST_RESORT = 15_000;
/** A line asked of the cohost about a hand-out is given this long to begin before the quiet counts. */
const HAND_OUT_LINE_WITHIN = 4000;
/**
 * The line the reader closes an open auction with. (It ended on a question, "Who built it better?": in
 * 80 reference Shorts the moderator asks that in none, and a verdict from a third voice is in 0 of
 * the 26 most watched and 7 of the 26 least. The line itself stays: the game once did not end without it.)
 */
const FINAL_LINE = "That's the auction.";
/**
 * The reader answers what a thing is (rank 43, 2026-11-25). Right after a reveal a host sometimes asks
 * the moderator what exactly the thing is (which kind, how big): at least 25 such questions in 20 of 80
 * reference Shorts, 19 answered, and in 16 of those 19 the very next line is the opening bid. Here the
 * reader only read names; the card was on the creator's screen and in the cohost's cue and was never
 * said ("It literally said, no popcorn.", 2026-11-25T03-26-18 t=169.3). The answer is the thing's card as
 * the deck has it (three to eleven words in the five build-off decks), recorded with the game's other
 * lines. Only in a build-off whose every thing has a card: in the mystery draft it would give the
 * category away, and a question nothing can answer would hang in the air.
 */
const answerLine = (item: GameItem) => {
  const card = (item.blurb ?? '').replace(/\s+/g, ' ').trim();
  const said = `${card.charAt(0).toUpperCase()}${card.slice(1)}`;
  return /[.!?]$/.test(said) ? said : `${said}.`;
};
/** A question of theirs is put to the reader when it is begun this long after the thing was read at most, before any bid... */
const ASK_READER_WITHIN = 6000;
/** ...and answered once their voice has been off the microphone this long (the reader never talks over anyone)... */
const READER_ANSWERS_AFTER = 300;
/** ...this long after the question at most; the cohost's own question once its line is over, this long after it at most. */
const READER_ANSWER_WITHIN = 3000;
const READER_ANSWER_ITS_WITHIN = 8000;
/**
 * The cohost's own question to the reader, once a game, on a thing it is to open. (Until 2026-11-25 it
 * listed "how big, which kind, or what comes with it" and let it say the telling word back: it asked
 * "Which kind?" of a vending machine, and read the reader's sentence back as its own line, "Says he
 * does, anyway. Five dollars." (auction-sonnet-scripted 38.2). The hosts ask about the one thing that
 * changes the price, and answer the answer in a word: "10 years! Five dollars.")
 */
const ASK_THE_READER = 'Ask the reader the one thing about it that would change what you would pay, six words or fewer. When the reader has answered, react in a word or two of your own, never its sentence, then bid at once.';
/**
 * ...on a live voice, the question and nothing after it: the reader's answer brings the opener with it
 * (see answerReader). Told both at once, Gemini ends its turn on a number, and the reader never answered:
 * "What kind of doctor is she? One." "2." (auction-gemini-scripted 58.0-63.4, 2026-11-25, and the same
 * in the first round). A number it says in the same breath anyway is held until the answer (see heldOpen).
 */
const ASK_THE_READER_LIVE = 'Ask the reader the one thing about it that would change what you would pay, six words or fewer, and stop there: no number until the reader has answered.';
/**
 * The share of build-offs in which it asks the reader anything at all, drawn once a game. The hosts ask
 * in about one Short in five (references 0.2 a Short); dealt in every build-off until 2026-11-25, its
 * question was the blind reader's surest tell, six decided calls in the judged test games of that day.
 */
const READER_QUESTION_SHARE = 0.22;
/** A question to the cohost about itself ("You want this?", "Are you gonna bid?"), which is not for the reader... */
const ABOUT_YOU = /\b(?:are|were|do|did|will|would|can|could|should|have|you) you\b|\byou(?:'re| are| gonna| going| want| wanna| bid| bidding| even)\b/i;
/** ...unless it asks what the thing is all the same ("Do you know what it is?"). */
const WHAT_IS_IT = /\bwhat(?:'s| is| are| does| kind| type| sort| size)\b|\bwhat (?:it|that|this) is\b|\bhow (?:big|many|long|old|good|fast|strong|far)\b|\bwhich\b|\b(?:is|does|do|are|can|has) (?:it|that|this|they|he|she|the|those|these)\b|\bcomes? with\b/i;
/**
 * The ways a bid gets said. They are dealt out in turn: told "the short way" half the time, the cohost
 * said "I'll go" and the number twelve times in thirteen.
 */
/**
 * How a bid is said. Dealt in the proportions of fifteen Makeshift auction Shorts of 4.5 to 11 million
 * views each (156 bids, counted 2026-11-25): half of them are three words or fewer, four in ten open
 * with "I'll go" or "I'll bid", and their number thrown back as a question is rare (5 of 158 raises).
 * "I'll go" had been ruled out here as the mark of a bot; it is how those hosts bid.
 *
 * A pack of fourteen. More than the number rides on one of their bids in seven (36 of 256); the pack
 * of eight before this one put words on two bids in eight. One reason is in the pack. The other words
 * a bid can carry say what is being done with the price, and those are dealt from the state of the
 * item, never at random (see ANNOUNCES and ACCUSES).
 */
const JUST_THE_NUMBER = 'say just the number';
const WITH_A_REASON = 'say the number and, in the same breath, why you need this one, in six words or fewer';
const BID_FORMS: string[] = (
  [
    [6, JUST_THE_NUMBER],
    [2, 'say the number and "dollars" or "bucks", nothing else'],
    [4, 'say "I\'ll go" and the number'],
    [1, 'say "I\'ll go" and the number and "bucks"'],
    [1, WITH_A_REASON],
  ] as [number, string][]
).flatMap(([times, form]) => Array.from({ length: times }, () => form));
/**
 * Saying out loud what is being done with a price. In fifteen reference Shorts 33 lines do it (14 of
 * 15 Shorts: "I'm gonna make you spend though." "So you just want me to spend."), and it is the one
 * kind of talk that goes up with views; the cohost did it in 1 line of 166, because "what they are up
 * to" was one bid form in eight, dealt whether or not they were up to anything ("You're just bidding
 * me up.", three times in one game). So each is dealt only when it is true, once a game: the first
 * when it is bidding on a thing it does not want, the second when they have bid twice on a thing it
 * does.
 */
// (Without "pay" since 2026-11-25: it was in every cue about running a price up, and came back in six
// lines of four test games, "Just to make you pay." "I only bid to make you pay." Each cue now words it
// its own way, so no one phrase is handed over every time.)
const ANNOUNCES = 'say the number and, in the same breath, that you are only in this one so they spend more, in five words or fewer';
const ACCUSES = 'say the number and, in the same breath, that they are only running you up, in five words or fewer';
/**
 * How a bid is said with the category a secret: a pack of twenty, after the 174 bids of ten muted
 * drafts of The Last Picks (counted 2026-11-25): the bare number 57%, the "I'll go" family 30%, the
 * same number twice in one breath 9%, six words or more with a belief or a doubt riding on it 21%
 * (those overlap), and their number thrown back as a question once in 174. Dealt here as eleven,
 * five, two and two. Twice is for a thing it wants; dealt on any other, it is the bare number.
 */
const SAYS_IT_TWICE = 'say the number twice, in one breath';
const WITH_A_HUNCH = 'say the number first and, in the same breath, your hunch or a doubt about what the thing is for, in six words or fewer';
const BLIND_BID_FORMS: string[] = (
  [
    [11, JUST_THE_NUMBER],
    [5, 'say "I\'ll go" and the number'],
    [2, SAYS_IT_TWICE],
    [2, WITH_A_HUNCH],
  ] as [number, string][]
).flatMap(([times, form]) => Array.from({ length: times }, () => form));
/** The forms with words riding on the number: those are written, not answered with a bare number on the spot. */
const WITH_WORDS = new Set([WITH_A_REASON, ANNOUNCES, ACCUSES, SAYS_IT_TWICE, WITH_A_HUNCH]);
/**
 * How a thing is given up with the category a secret, dealt as a pack of eight. In the muted drafts
 * 31 of 55 give-ups are "You got it.", 7 "You can have it." and 7 "Take it.", and about half carry a
 * doubt in the same breath (25 of 46 run to seven words or more: not knowing what the thing is, or a
 * belief about what is still coming). One player is in nine of those ten Shorts, so part of it is his
 * habit. `doubt` is what rides on it, or '' for the words alone.
 *
 * (The second doubt, "that your hunch says a better one is coming", went until 2026-11-25: it was said
 * and then its guess at what is still coming was asked after the same sale, "Take it. My hunch says a
 * better one is coming." then "I think a better entertainer is coming.", mystery-gemini-scripted
 * 63.3-68.8. The guess rides on the give-up itself now, when it is due: see blindGiveUp.) As dealt for a
 * bid of theirs (see blindGiveUp): `echo`, their number said back as a question first; `coming`, its
 * guess at what better one is still to come in the same breath.
 */
type GiveUp = { words: string; doubt: string; echo?: boolean; coming?: boolean };
const DOUBT = 'that you do not know what it is for';
const BLIND_GIVE_UPS: GiveUp[] = (['You got it.', 'You got it.', 'You can have it.', 'Take it.'] as const).flatMap((words) => [
  { words, doubt: '' },
  { words, doubt: DOUBT },
]);
/**
 * Their number thrown back as a question before the give-up, about one give-up in four: the commonest
 * small reaction to a bid in the muted drafts (15 lines in 9 of 10 Shorts: "One? You got it, bro."
 * "Seven? You can have it, you can have it."), and none of its own give-ups did it ("I'll go three."
 * "Take it.", mystery-gemini-scripted 5.1-6.0, 2026-11-25). Dealt on one in three of the give-ups with
 * nothing else riding on them, which is about one in four of all of them.
 */
const ECHO_SHARE = 1 / 3;
/** What the cohost is asked about a secret category with a thing (see putUp): its hunch the first time, and once more later. */
const FIRST_HUNCH = 'Say what this draft might be, as a hunch, ten words or fewer, in the same line as your reaction or your number; this time as a maybe or a question.';
const SECOND_HUNCH =
  'If this thing fits your hunch you are sure now: say so in five words and go after it. If it breaks your hunch, say so in one line that starts on the surprise, and give a new one only if you have one. If it does neither, say nothing about the category.';
/**
 * How many asks a game may be about what the draft is, all of them counted together: its hunch (both
 * asks), its question to them about the draft, the claim to know it, having no idea what a thing is
 * for (as an opener, riding on a bid, or on a give-up), and its guess at what is still coming. Until
 * 2026-11-25 only the two hunch asks were counted, and it named a new theory almost every thing: 8 of
 * its 26 lines before the end in mystery-sonnet-scripted, three theories in four things, where a host
 * in the muted drafts says about one. A guess that came (see itCame) is outside the count.
 */
const CATEGORY_LINES = 3;
/**
 * Once a game, as it opens on a thing it wants: 17 lines in the ten muted drafts claim to know what the
 * thing or the category is, to scare the other one off. (Two sentences, said so: on a chain voice a
 * line is cut to its first sentence three times in four otherwise, and the number is the second.)
 * ("you know exactly what this draft is and you are not saying" until 2026-11-25: against the creator's
 * decision 1, a hunch said as one, and against "Never dodge the question" in the same rules.)
 */
const CLAIMS_TO_KNOW = 'tell them you think you know what this draft is, then the number, in two short sentences';
/**
 * About one opening bid in six with the category a secret: the number, and that it has no idea what the
 * thing is for (10 of 174 bids in the muted drafts say so). The number comes first, so that the reader
 * of its lines takes it for a bid: "No idea what it is, three." would not read as one.
 */
const NO_IDEA_OPENER = 'the number first, then in the same breath that you have no idea what it is for';
/** An opening bid of zero, in the two ways it is said: in the muted drafts 18 of 64 openers are zero, and 15 of 64 things go for nothing. */
const ZERO_OPENER_FORM = 'say "Zero." or "I\'ll start at zero."';
/** A thing it scores 3 or less, with the category a secret: nobody knows what is good, and letting a thing go to their first bid is normal (47% of things go on one bid). */
const PASS_LINE = 'You do not care for this one: let their first bid have it.';
/**
 * The thing it puts most of its money on, once in about six games in ten (see `prizeGame`). The
 * sentences are the plan's own (2026-11-25); the number is where it stops. ("the one your hunch says wins
 * the draft" until 2026-11-25: one of the category asks that rode outside any count, mystery-sonnet-scripted.)
 */
const prizeLine = (limit: number) => `This is the one you want most in this draft. Jump them by three to five dollars once, and go as high as $${limit}. You are sure.`;
/** ...and the mirror, once a game: a thing it does not care for that it runs them up on, if they bid. */
const baitLine = (limit: number) => `You do not care for this one, but if they bid on it, run them up a dollar at a time to about $${limit} and then let it go.`;
/**
 * How long a line about a sale is, with the category a secret: a sound one time in five, a jab of five
 * words two in five, a line three in ten, and one in ten let run (the plan's sizes, 2026-11-25, after the
 * muted drafts: after a sale two turns and twelve words, and the merits of a thing are not argued). It
 * is the one statement of length in the cue.
 */
const LET_IT_RUN = 'Let it run, three short sentences at most';
const BLIND_SIZES: [number, string][] = [
  [0.2, 'One sound or one word'],
  [0.4, 'Five words or fewer'],
  [0.3, 'One line, ten words or fewer'],
  [0.1, LET_IT_RUN],
];
const blindSize = () => {
  let roll = Math.random();
  for (const [share, size] of BLIND_SIZES) if ((roll -= share) < 0) return size;
  return BLIND_SIZES.at(-1)![1];
};
/**
 * A line about a thing before any number, with the category a secret: in the muted drafts there is
 * talk before the first bid on 59 of 61 things (36 leaving out the lip-reading), mostly what the thing
 * is worth to the speaker as he understands it, about three approving to one dismissive. The cohost's
 * first word on a thing was a put-down on 9 of 17 (the quoted example of one, five times), and it then
 * bid on 6 of those 9: "You just said who wants it, why you bidding now?"
 *
 * (Until 2026-11-25 it asked what it would do with the thing under its hunch, or that it could not see
 * what the thing was for, and none of the twelve first lines on a thing in the scripted test games said
 * what it thought of the thing itself: "A mime? Is this a circus draft?", "I can't see what a comedian's
 * for here.", mystery-sonnet-scripted. Of 64 lines before a first bid in the ten Shorts, 10 are guesses
 * at the category and the rest are taste: "I love Smoothie King." "Po is tough as fuck.")
 * (No "not the draft" since 2026-11-25: a word named in a cue gets said, and this is the cue dealt on
 * most things, as COMING_HUNCH lost "hunch" and "draft" after the test games of that day.)
 */
// (A verdict of its own since 2026-11-25: "a detail you love or hate" made one onlooker's sentence on
// every thing, mostly its card said back, "Trying out new material on me. That sounds like a long
// night." of the card "Trying out new material on you.", 7 of 7 things in mystery-sonnet-scripted and 6
// of 6 in mystery-gemini-scripted. A host's take is a few words from himself.)
const BEFORE_ANY_NUMBER = 'Before any number, your own verdict on it, five words or fewer, said from yourself as a player who likes it or does not: never what its card says.';
/** ...keen or curious three times in four, and unimpressed once (and then it does not bid on the thing: a put-down of a thing it then bids on is what it used to do). */
const KEEN = 'Keen or curious.';
/**
 * ...and on a thing it is letting go to their first bid: curious, no more. (Keen was dealt there too
 * until 2026-11-25: "Oh, Shrek. I need an ogre in my lineup." "I'll go three." "Take it.",
 * mystery-gemini-scripted 0.0-6.0. What it says matches what it does.) (Eight words: a thing put up
 * stays under ninety words.)
 */
const NOT_KEEN = 'Curious, no more: not one you are after.';
/**
 * What a live voice is asked for on a thing it neither opens nor has a line dealt on. (Until 2026-11-25
 * "One small sound or one word of your own at most", and a bare "Okay." was its whole word on a guy who
 * knows karate and on a home cinema, auction-gemini-replay 131.0 and 157.5, where the first round had
 * "Not for me." and "Does it include a screen?". The hosts: "Oh!", "Wow. Spicy?", "Hippos are scary.")
 * A filler word said anyway is noted for next time in code (see FILLER), not named here.
 */
const AS_IT_LANDS = 'A reaction to the thing as it lands: a sound, a word or two of your own on it, or its name said with feeling. Then wait for their number.';
/** A whole sentence that is only a filler word: its word on a thing as it is read, when one is (see onCohostSentence). */
const FILLER = /^\W*(?:okay|ok|o\.k\.|okey|alright|all right|hmm+|mm+|mhm|uh+|um+|right|sure|got it)\W*$/i;
const UNIMPRESSED = 'Unimpressed, and then you do not bid on it.';
/** What the creator says when it is a guess at the secret category, kept for the reveal (their last one, with the thing it was said on). */
const THEIR_HUNCH = /\b(?:i think|i bet|maybe|we'?re (?:doing|drafting|building)|this is (?:like|definitely|probably)|it'?s (?:like|probably|definitely|just)|category is)\b/i;
/** ...and not when the same words are about the other player: "I think you overpaid." */
const ABOUT_THE_OTHER = /\b(?:i think|i bet|maybe) (?:you|your|you're|i'?ll|i'?m|i should|i can|i might)\b/i;
/** Asking the cohost what the draft is for: every real mystery session opened on it (seven asks in three), and it dodged three ("You're overthinking it. Just bid."). */
const ASKS_THE_DRAFT =
  /\bwhat (?:are|were) we (?:even )?(?:drafting|doing|building|bidding|buying)\b|\bwhat(?:'s| is| are) (?:this|these|the|we) (?:draft|category|drafting|all )?(?:for|about)\b|\bwhat(?:'s| is) (?:the|this) (?:category|draft|theme)\b|\bwhat (?:do|did) you (?:think|reckon|guess)\b[^.?!]{0,40}\b(?:draft|drafting|category|this is|it is|for|about)\b|\bwhat(?:'s| is| are) your? (?:guess|hunch|theory|guessing)\b/i;
/**
 * What a sentence of the cohost's is made of when it says its hunch, asked for one: for telling that
 * sentence from the bid or the reaction said in the same breath ("Is it a camping draft? Zero."). A
 * sentence that is only a question counts for less: "A tiger?" is as often the reaction (see heardHunch).
 * ("It's mine." is not one, and "Feels like a fight." is, as its character is shown saying it.)
 */
const SAYS_A_HUNCH = /\b(?:draft|category|theme|maybe|i think|i bet|i reckon|is (?:it|this) (?:a|an|about|for|like|all)|it'?s (?:a|an|about|for|like|all|probably|gotta|got to|has to)|(?:feels|smells|looks|sounds) like|we'?re (?:doing|drafting|building)|kind of|some sort of|what if|has to be|got to be|gotta be)\b/i;
const ASKS_A_HUNCH = /\?["')\]]*\s*$/;
/**
 * ...and what is never its hunch, said in the ten seconds one is listened for: a sentence to them or
 * about the price (2026-11-25). "You really want that one?" was kept as its hunch and thrown back at it
 * in the read-back, and "It's a steal at that price." and "I think you want it." took the place of "A
 * pool party?". One that names the draft is a hunch all the same ("Do you think it's a camping draft?"),
 * and so is one put to them as what they think ("You think it's camping?").
 */
const NOT_ITS_HUNCH = /\b(?:price|steal|cheap|bargain|deal|dollars?|bucks?|money|paid|pay|overpaid|bid|bidding|afford|worth)\b|\b(?:you|your|ya)\b(?! (?:think|reckon|guess|figure)\b)/i;
const NAMES_THE_DRAFT = /\b(?:draft|category|theme|we'?re (?:doing|drafting|building))\b/i;
/** What a bid weighed out loud is made of, on a voice that was offered the chance with the item: a question, or the money and what is still to come. (How its character is shown doing it: "I don't know if it's worth that.") */
const WEIGHS_ALOUD = /\?["')\]]*\s*$|\b(?:worth|afford|still (?:coming|to come)|what(?:'s| is) left)\b/i;
/** What it says when it does say what it is doing with a price: read from its own lines, so it is not offered the chance twice. */
// (With "wanted you paying" and "so you spend" since 2026-11-25: "I didn't want it. Just wanted you
// paying." went unread after "I'll go two. Just to make you pay." on the same Wi-Fi, auction-sonnet-scripted 40.4-45.9.)
const SAYS_ITS_BLUFF = /\b(?:mak(?:e|ing) you (?:pay|spend)|(?:want(?:ed|ing)?|get(?:ting)?|got) you (?:to )?(?:pay|spend)(?:ing)?|so (?:you'?d|you would|you) (?:pay|spend)|(?:run|running|ran|bid|bidding|driv(?:e|ing)|drove|push(?:ed|ing)?) (?:you|it|this|that|the price|him|her) up)\b/i;
/**
 * How an opening bid is said. Half of the reference openers begin "I'll go" (it was told not to say
 * that, in the same message that dealt it "I'll go" as a form, in 39% of opening cues).
 */
const OPENING_FORMS = ['say "I\'ll go" and the number', 'say "I\'ll go" and the number', 'say just the number', 'say the number and "dollars"'];
/**
 * ...and about one opener in four in a build-off, a word or two on the thing first, the way the hosts
 * open ("Big. I'll go one dollar." ikxi9ExEA7M 2.0, "I love myself some mushrooms. One dollar."
 * B8M2syeN36k 35.1): 14% of reference bids carry more than the number, and the openers most of all. In
 * the test games of 2026-11-25 every opener was bare ("I'll go one." "Two." "Five dollars."). The way it
 * leans is its want for the thing and nothing more: no reason it has written is handed over, so nothing
 * is recited. Not on a thing it does not want, where the cue already lets it say it is only making them
 * pay (one ask a cue). On a chain it is asked for as two short sentences, said so: a chain's line is cut
 * to its first sentence three times in four otherwise, and the bid is the second (see readCohostBid).
 */
const OPENING_TAKE_FROM = 0.75;
// (No direction word under 7 since 2026-11-25: "not bothered" was dealt for any want under 7, and its
// bidding then went to $6 on the thing, "Just a dog. I'll go one." and then "Let's go! He's perfect.",
// auction-gemini-scripted 108.4-120.4. It is dealt only on a thing it wants at 4 or more.)
const openingTake = (want: number, two: boolean, hedged: string) => `${two ? 'two short sentences: ' : 'say '}a word or two of your own on the thing${want >= 7 ? ', keen on it' : ''}${hedged}, then "I'll go" and the number`;
// (A dozen subjects for an opening line of trash talk were dealt from here, in six shapes. Five had made
// five recited openers, so a dozen were dealt, and they were recited too: "Joel, you panic every time
// a price goes up, don't you?" is the dealt subject nearly as written. No subject is dealt now: see
// start(). In the reference Shorts none of 80 opens on trash talk. 2026-11-25.)
/**
 * The first thing the reader says, said the way the moderator of the reference Shorts opens: the game
 * folded into the naming of the first thing (65 of 80 open on the moderator naming it). `noun` is what
 * is being built ("doomsday bunker"). With none (a secret category) it is the host of the muted drafts'
 * own read: "Next up is" and the thing in 42 of his 64 item reads, and "First up is" in 6 (counted
 * 2026-11-25). (It was "First up:" and "Next:", which scripts/game-test.ts still looks for.)
 */
const itemLine = (item: GameItem, first: boolean, noun: string | undefined) =>
  noun === undefined ? `${first ? 'First up' : 'Next up'} is ${inASentence(item.name)}.` : first ? `The first thing going in your ${noun} is ${inASentence(item.name)}.` : `The next thing is ${inASentence(item.name)}.`;
/** A thing's name as it sits in the middle of a sentence: its article in lower case, nothing else touched. */
const inASentence = (name: string) => name.replace(/^(?:A|An|The) /, (article) => article.toLowerCase());
/** What a build-off builds, as the reader says it: the deck's own word for it, else what its title says ("Build your doomsday bunker"), else "build". */
const buildNoun = (deck: AuctionDeck) => (deck as AuctionDeck & { noun?: string }).noun?.trim() || /^build (?:your|the|an?) (.+?)[.!]*$/i.exec(deck.title.trim())?.[1] || 'build';
/** What the reader says to tell the players what their lineups were for. */
const revealLine = (goal: string) => `The category was: ${goal}.`;
// (A sentence that nobody earns credit for solving a category not yet revealed rode on every item of a
// secret category, in both theory cues and twice in the rules. The rule about the category says it
// once now: nobody is right or wrong about the category until the reader says it. 2026-11-25.)
/**
 * The careful model's reading of both boards once the category is known, asked for once a game as
 * the leftovers start to be handed out (see askJudge). The cohost's own wants were decided without the
 * category, so they cannot say whose board is the better one for it.
 */
const BLIND_JUDGE =
  'A draft has just ended and its secret category is out. Two players each bought a board of things without knowing what the boards were for. Say which board suits the category better, which thing on each board suits it best and which worst, and how near each earlier guess at the category was. Reply with one JSON object and nothing else.';
const SETTLING_THE_DRAFT = /\b(?:concede|admit|give (?:me|you) (?:that|credit)|(?:you|i) (?:win|won)|who (?:won|wins)|w for (?:me|you))\b/i;
const ASKS_FOR_VOTE = /\b(?:your vote|who (?:won|wins|gets the win)|whose (?:build|board|bunker|lineup)|who built it better)\b/i;
/** ...and asking who is ahead, in any words, after a build-off (see verdict). */
const ASKS_WHO_WINS = /\bwho(?:'s| is| was)? (?:winning|ahead|won|wins|on top)\b|\bwho(?:'s| is) got the better\b/i;
// These are whole turns about an unopened item. A question, a taunt or a price makes it ambiguous.
const DECLINES_OPENING = /^(?:(?:nah|yeah|no|okay|ok|fine|well|alright|all right)[,\s]+)*(?:(?:i(?:'ll| will|'m gonna| am gonna|'m going to| am going to)? )?pass(?: on (?:it|that|this))?|i(?:'m| am) (?:out|passing)|i (?:don't|do not) want (?:it|that|this)|(?:it's |it is )?all yours|(?:you can )?(?:have|take|keep) (?:it|him|her|them))[.!]*$/i;
const TAKES_PASS_BACK = /\bi (?:didn't pass|did not pass|changed my mind|want (?:it|that)|take (?:it|that) back)\b|\bi(?:'m| am) (?:not passing|back in)\b/i;
/** In a draft, the player with money has this long to say keep or give before they are asked again... */
const CHOICE_NEEDLE_AFTER = 9000;
/** ...and this long before the item is simply theirs. */
const CHOICE_AT_LATEST = 30_000;
/** Keeping the item for yourself, said by the creator. "You keep it" is the opposite, and is read first. */
const KEEPS = /\b(keep(?:ing)?|mine|i(?:'ll| will) take|i(?:'m| am) taking|i want|i need|give it to me|i got (?:it|him|her|that))\b/i;
const GIVES = /\b(you (?:can |could |go ahead and )?(?:take|have|keep)|(?:it|he|she|that)(?:'s| is) (?:all )?yours|all yours|yours|give (?:it|him|her|that) to you|dump|enjoy)\b/i;

// What the creator says around a sale, read from their own words (2026-11-25). None of it has met the
// ears' spellings yet: each is a list of the ways it was said in the recorded games and the Shorts.
/**
 * Pushing back on something the cohost said. It used to fire on a bare "no", "is not", "isn't",
 * "aren't", "doesn't even" and "can't even", and every sentence that matched sent another order to
 * answer the exact reason they gave: one item ran 27 lines. A "no" counts only as the first word of a
 * sentence.
 */
const PUSHES_BACK = /\b(?:nah|nope|wrong|not true|you're (?:crazy|wrong|lying|insane)|that's (?:not|crazy|stupid|dumb|a lie)|are you (?:kidding|serious|crazy)|come on|overrated|better than|worse than|he's dead|he died|trash|garbage|stinks)\b|(?:^|[.!?]\s+)\W*no\b/i;
/** Owning up, after the cohost has paid: they never wanted the thing and only bid to make it pay. ("That was an easy bait." got "Keeping my sanity down there.") */
const OWNS_UP = /\b(?:bait(?:ed|ing)?|trying to (?:get|make) you|ma[dk]e you (?:pay|spend)|r[au]n(?:ning)? you up|bid(?:ding)? you up|dr(?:i|o)ve (?:it|the price) up|i lied|bluff(?:ed|ing)?|(?:didn't|did not|don't|do not) even want|never wanted)\b/i;
/** Regretting what they have just bought, in so many words... */
const REGRETS = /\b(?:why did i|i (?:didn't|did not|don't|do not) (?:even )?want|stuck with|what am i (?:doing|gonna do|going to do)|overpaid|paid too much)\b/i;
/** ...or in one: a curse and nothing else. ("Fuck." got "Ha! Heard that one. Chat, he said the bad word.") With more round it, it may as well be joy. */
const CURSES = /^\W*(?:(?:oh|ah|aw|no|man)[,\s]+)*(?:fuck|damn(?: it)?|dammit|dang(?: it)?|shit|crap|ugh+)\W*$/i;
/** Crowing: after it, the cohost is the one things are happening to (see `behind`). */
const CROWS = /\b(?:steal|bargain|let's go+|too easy|easy (?:money|win|dub)|i(?:'m| am) (?:cooking|winning|ahead|way ahead)|i (?:win|won)|(?:you're |you are )?(?:cooked|smoked|destroyed|crushed|done for)|all mine|you (?:lose|lost)|would(?:'ve| have)? (?:gone|paid|went))\b/i;
const SMALL_NUMBER = '(?:\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)';
/**
 * Asking where the bidding stands, which they do when the cohost has just been wrong about it: 33 of
 * its 496 recorded lines were ("Okay, why did you just double bid four dollars?"). The answer to this
 * is the state and nothing else.
 */
const ENDS_THERE = '(?=(?: now| then| right now)?\\W*(?:$|[.?!]))'; // the question stops there: "who has it?" and not "who has it worse"
const ASKS_THE_STATE = new RegExp(
  `\\b(?:why(?: did| would|'d) you (?:just |even )?(?:(?:double |re)?bid|raise|pass|outbid|(?:go|say) (?:to )?\\$?${SMALL_NUMBER})\\b|i said (?:\\w+ )?\\$?${SMALL_NUMBER}\\b(?! (?:times|things|words|more|or|of|years|days|minutes|seconds|people)\\b)|are you (?:gonna|going to) bid\\b|who (?:has|holds|got|gets) (?:it|that|the bid)\\b${ENDS_THERE}|whose (?:bid|is it)\\b${ENDS_THERE}|who(?:'s| is) (?:winning|holding) (?:it|that|the bid)\\b${ENDS_THERE}|what(?:'s| is) the (?:high )?bid\\b|did you (?:just )?(?:bid|pass)\\b|did i (?:get|win) (?:it|that)\\b${ENDS_THERE})|^\\W*(?:wait[,\\s]+)?what do you mean\\W*$`,
  'i',
);
/** Asking the cohost why it wants a thing: the one time the reason it was given is handed to it. */
const ASKS_WHY = /\bwhy(?: do| did| would| are| were|'d)? you (?:even |really |just |so )*(?:want|need|buy|bought|after|bidding on|paying for|pay for|going for|go for)\b|\bwhat (?:do|did|would|are|will) you (?:even |really )?(?:(?:want|need) (?:it|that|him|her|one|those|them|a|an|the|with)\b|(?:gonna |going to )?do with\b)|^\W*why that(?: one)?\W*$/i;

/** Tacked onto every cue. The opening prompt fades over a long session; a short reminder next to the latest turn does not. */
/** Everyday words that do not count as the cohost repeating itself. */
const COMMON = new Set(["that", "this", "your", "you're", "with", "what", "have", "just", "like", "they", "them", "mine", "take", "going", "here", "even", "about", "don't", "yeah", "it's", "that's", "want", "know", "gonna", "really", "still"]);

/**
 * One private mission per game, so the cohost is playing for something of its
 * own rather than only reacting. It can gloat when it happens, without saving a closing speech for it.
 */
const MISSIONS = [
  'make them overpay: get them to spend at least half their money on one item',
  'never let them have a bargain: nothing goes to them for under three dollars if you can help it',
  'get the two best items on the board, whatever it costs',
  'be the cheap one: end with more items than them, and never let them forget what they paid',
  'get under their skin: find the one thing they clearly want and take it from them',
  'run them out of money first, then enjoy what happens to the rest of the items',
];
/** The ones that can be played for without knowing what the lineup is for: with the category a secret, nobody knows which the two best things are, or which one they clearly want. */
const BLIND_MISSIONS = MISSIONS.filter((mission) => /^(?:make them overpay|be the cheap one|run them out of money first)/.test(mission));

/** How many words a cue is. */
const wordCount = (text: string) => text.trim().split(/\s+/).filter(Boolean).length;

type Result = { ok: true; result: string; mustSay?: string[]; sayIt?: string; quiet?: boolean } | { ok: false; reason: string; claims?: string[] };
/** What a line would say if it claimed the item had been given up. */
const GIVE_UP_WORDS = ['take it', 'have it', 'keep it', 'all yours', "it's yours", 'take him', 'take her', 'take that', 'have him', 'have her', 'have that', 'you got it'];

/**
 * Something to say while the creator thinks about the cohost's bid. Told the same thing every time
 * ("dare them to go higher"), it says the same thing every time ("Go on then, go higher.").
 *
 * (Two of the six that were here hurried them, "ask them straight whether they are in or out" and
 * "beg them to let you have this one", against the creator's own rule that nobody is in a hurry; and
 * 53% of these cues said to lean on them and "Not a word about them" in one message. Each of these is
 * company, and one ask. 2026-11-25.)
 * (Later the same day: "Ask them what they are thinking", "what it would cost them now" and "what else
 * that money could buy them" went too. Each is aimed at their silence and presses them towards a move,
 * where the rules say: when they are thinking, let them think, or keep them company with a line about
 * the thing or about yourself.)
 */
const NEEDLES = [
  'Say what you will do with it once it is yours',
  'Say how much you want this one',
  'Say what it does for your lineup, starting with "I"',
];
/** The creator asking for time on the cohost's bid (see timeAskedOn): Who Am I's TAKING_TIME, and two more ways to say it. 2026-11-25. */
const ASKS_FOR_TIME = /\b(?:hold on|hang on|wait(?: a (?:sec|second|minute))?|let me think|lemme think|give me a (?:sec|second|minute)|one sec(?:ond)?)\b/i;
type Source = 'voice' | 'hand' | 'cohost';

const other = (player: Player): Player => (player === 'creator' ? 'cohost' : 'creator');

// Dealing (the order, the shuffle and the must-haves) is in deal.ts, shared with the other games and the
// portable core. withMust is still exported from here, where its callers have always found it.
export { withMust } from './deal.js';

/**
 * Blind Auction Lineup, played the way it is played on camera.
 *
 * Both players get the same money. A reader names items one at a time from a
 * sealed, shuffled deck and says nothing else: no prices, no "sold", no turns.
 * Whoever speaks first opens the bidding, at whatever they like. An item is
 * won when the other player gives it up ("take it") or leaves the bid
 * unanswered for a few seconds. In a build-off nothing goes unbid: when
 * nobody opens, the cohost opens at a dollar. (With the category a secret, an
 * item nobody bids on is still set aside.) Once a player is out of money, or
 * the items run out, whatever is left is handed out, by name and one at a
 * time. Nobody, including the cohost's model, is told an item before its reveal.
 */
/** A line about how little money the other one has or how badly they spend it. */
const MONEY_JAB = /\b(?:broke|poor|desperate|bankrupt|out of (?:luck|money|cash)|wast(?:e|ing|ed)|overpa(?:y|id|ying)|run(?:ning)? out|no money|your (?:money|wallet|budget))\b/;

export function createBlindAuction(deck: AuctionDeck, set: Set, cohostName: string, remembered: string[] = [], options: GameOptions = {}): Game {
  /**
   * Who names the items. On camera it is usually a third voice off to the side, but in about one
   * video in five one of the two players reads them off a laptop and then bids like anyone else.
   * With this on, the cohost is that player.
   */
  const cohostReads = options.cohostReads === true;
  /** The cohost moves first and speaks after (see GameOptions). Every cue and result below is worded for the order in use. */
  const moveFirst = options.moveFirst === true;
  /** The cohost bids and gives up by saying so; nothing is called (see GameOptions.spokenMoves). */
  const spoken = options.spokenMoves === true;
  /**
   * A writer and a voice in a chain (see GameOptions.chain): a note reaches its writer silently with
   * the creator's next sentence. A live voice can only be told something by being asked for a line.
   */
  const chain = options.chain === true;
  /**
   * Whether the order to answer a bid of the creator's is in front of the cohost when it answers. On a
   * live voice that bids by saying so it is not: the order is a note, and a note waits for the next
   * thing asked. There, what rides on a bid has to be said with the item, or left to the rules.
   */
  const ordersArrive = chain || !spoken;
  /** Hard slots, as it is played on The Last Picks: a full board is done, and a broke player takes what they are given. */
  const draft = deck.style === 'draft';
  /** Neither player is told what the lineup is for until the end. */
  const secret = deck.secret === true;
  const title = secret ? `Mystery $${deck.budget} draft` : deck.title;
  /** What the reader says to put an item on the block. Flat, and the same shape every time; the first one names the game (see itemLine). */
  const readerLine = (item: GameItem, first: boolean) => itemLine(item, first, secret ? undefined : buildNoun(deck));
  /** The creator as the reader names them when a leftover is handed out, or "you" on a channel with no name set. */
  const creatorName = options.creatorName?.trim() || 'you';
  /** The creator's name where the reader speaks to them ("Joel, you got a tiger."), or '' with none set: the line is then said plainly. */
  const creatorCalled = options.creatorName?.trim() ?? '';
  /**
   * The mystery draft as a reader runs it: the category a secret, and a third voice to put each thing
   * up and to run the ending. (A cohost that reads the things out itself keeps the one cue at the end.)
   */
  const blind = secret && !cohostReads;
  /** How long this voice takes to start an answer: the reader leaves that much room after words of the creator's it has not answered. */
  const answerRoom = chain ? ANSWER_ROOM_CHAIN : ANSWER_ROOM;
  /** How long the cohost takes to get an announcement out: the model's delay plus the few words themselves. */
  const ANNOUNCE_MS = 2600;
  /** The board keeps the item hidden for this long after the cohost is cued, so the creator hears it before they read it. */
  const SHOW_AFTER_MS = 1300;
  let showAt = 0; // when the item now on the block appears on the board
  let shown = true;
  const sealed = withMust(dealt(deck.items, options.order, options.dice), deck.itemsPerGame ?? deck.items.length, options.order ? [] : deck.must, false, options.dice);
  /** The reader answers what a thing is, from its card (see answerLine): a build-off with a reader, and a card on every thing dealt. */
  const readerAnswers = !secret && !cohostReads && sealed.length > 0 && sealed.every((item) => !!item.blurb?.trim());
  // Things to argue from, written for each item while the game is still being set up (see arguments.ts).
  // (With the category a secret, the writer is not told it either.)
  const material = prepareArguments(
    set,
    sealed,
    secret
      ? `Game: auction. Each player has $${deck.budget} to buy ${deck.slots} items for a lineup. Neither player knows yet what the lineup is for, so the notes are about the item itself. The other player either pays for an item or lets it go.`
      : `Game: auction. Each player has $${deck.budget} to buy ${deck.slots} items and build ${deck.goal}. The other player either pays for an item or lets it go.`,
  );
  const players: AuctionState['players'] = {
    creator: { budget: deck.budget, lineup: [] },
    cohost: { budget: deck.budget, lineup: [] },
  };
  let phase: AuctionState['phase'] = 'intro';
  let index = -1;
  let current: GameItem | null = null;
  let highBid: AuctionState['highBid'] = null;
  let lastResult: AuctionState['lastResult'] = null;
  /** Items that came up and drew no bid. They are handed out at the end. */
  const unsold: GameItem[] = [];

  let undoStack: AuctionState['highBid'][] = []; // the high bid before each bid on this item
  let revealedAt = 0;
  let biddingFrom = 0; // when the reader finishes naming this item
  let openingPass: Player | null = null;
  /** When the last move was made. Just after a reveal it is the moment the reader finishes. */
  let lastMoveAt = Date.now();
  /** When the last item was settled (or the game began): the clock the next reveal runs on. */
  let settledAt = Date.now();
  let advanceWhenQuiet = false;
  /** When the creator (or the cohost) asked the producer, out loud, for the next item (or to start). 0 if they have not. */
  let nextAskedAt = 0;
  let nextSoft = false; // the request for the next one was followed by more talk
  let nextAgain = false; // and it was asked again, in a line of its own (see heardRequest)
  let nextByCohost = false; // and it was the cohost's own call, which gives way to their answer (see heardRequest)
  /** When the ears last wrote down words of theirs that were not a noise (see madeOfNoise and inFlow). */
  let realWordsAt = 0;
  /** Since when the ears have been on a line of theirs (0 while they are not), and since when they have been off it (see watchEars). */
  let earsOnSince = 0;
  let earsOffSince = 0;
  /** The cohost's last plain bid and what it changed, in case its line is never said and it has to be taken back. */
  let lastCohostBid: { item: number; amount: number; highBid: AuctionState['highBid']; openers: number; wasIn: boolean } | null = null;
  /** The cohost's bid cannot be answered (the creator has not the money, or the room). It is said first and sold a beat later. */
  let unbeatable = false;
  /**
   * A bid of the creator's that the cohost has not the money (or the room) to beat. It used to sell in
   * the same instant, with nothing said or shown, and the cohost was then told "they got it and you
   * let them": 5 of the 14 real sales to the creator went that way, and after one it called the thing
   * it had wanted most garbage, bid on it when it was gone, and said "Take it." after the sale. Now it
   * says that it cannot, with its money in the line, and the thing goes a beat later (see `unbeatable`).
   */
  let cannotBeat = false;
  let cannotBeatTold = false; // it has been asked for that line on this item
  let moneyLineOn = -1; // the item it was asked to say its money on, priced out: once a game (see pricedOutAgain)
  /** A cheap win of the cohost's that nobody fought it for: there is nothing to wait out, so the reader moves on at the first breath. */
  let quickTail = false;
  /**
   * The cohost's line about a sale to the creator, held so that the winner has the first word (see
   * sell). `ask` is what it is asked for if nobody says anything, or null when it then says nothing
   * either; `always` is a line that is not left to the dice; `question` is one it puts to them.
   */
  let saleHeld: { name: string; amount: number; went: string; ask: string | null; always: boolean; question: boolean; after: boolean; tone: 'sore' | 'glad' | null; at: number } | null = null;
  let saleNoteOut = false; // that line is with a chain's writer as a note, and has not been taken back
  /** On a live voice: a question dealt for this sale, to be asked once they have had their say and it has answered them. */
  let questionDue: { ask: string; since: number } | null = null;
  let questionDealt = false; // the line dealt for the last sale is a question to them
  let askedHimAt = 0; // when the cohost said it
  let answeredAt = 0; // when they began to answer
  let soldAt = 0; // when the last thing was sold, kept or set aside (settledAt, the reader's clock, moves on once they have spoken)
  /** How the last sale came about, for what they say about it afterwards. */
  let lastSale: { theyBid: boolean; want: number } | null = null;
  let afterSaleFor = -1; // the item whose sale they have already owned up about, or cursed
  /** How many times they have pushed back since the last reveal or sale: an argument is a line each, two at most. */
  let argued = 0;
  let lastPush = { text: '', at: 0 }; // their last pushback, so one sentence heard twice counts once
  let stateAskedAt = 0; // when they last asked where the bidding stands, and the cohost was told to say
  let crowedAt = 0; // when they last crowed
  let ownUps = 0; // how many times the cohost has been dealt owning up to a bluff: twice a game at most
  let ownedUpAt = -2; // and on which item last, so never on two running
  let goodOnes = 0; // how many times it has been dealt credit for a good buy of theirs
  let saidLimit = false; // it has been dealt saying how high it would have gone: once a game
  /** The things whose reason has been handed to the cohost: once each, and only when they ask why or run the thing down. */
  const reasonGiven = new Set<string>();
  let reasonsInCues = 0; // and how many of those rode on a sale cue, on a voice a note cannot reach in time
  /** The things whose sentence from its own life has been put to it (see livedFor): once each, as the one ask on a thing it has just won. */
  const livedSaid = new Set<string>();
  /**
   * The bit of this game (rank 29, item 1): the first line of theirs the quick model called a finished
   * funny line (see onJudged), or else their first odd purchase, a thing the cohost would not have taken
   * for free that they paid the going rate or more for. `fact` is how it is put to the cohost, `theirs`
   * that it is their own words, `sales` how many sales there had been and `at` when. It comes back as
   * one clause on a later moment it may fit, twice a game at most, the second time in the closing line
   * (`bitBack` counts them). Of 28 running bits in the memory table 3 were ever used.
   */
  let bit: { fact: string; theirs: boolean; sales: number; at: number } | null = null;
  let bitBack = 0;
  /**
   * A boast of theirs about how this game will go, held to be handed back at the moment it goes wrong
   * (rank 29, item 2), one a game: `on` the thing on the block when they said it (null before the first
   * or between two), `start` that it was before anything was read, `watch` that the next thing they bid
   * on is still to be settled (losing it is the boast going wrong), `done` that it has been handed back
   * or owned as come true.
   */
  let boast: { words: string; on: GameItem | null; start: boolean; watch: boolean; done: boolean } | null = null;
  /** Its own board named two things at a time, twice a game (see recapAsk): in the line of its own after a thing it has bought. */
  let recapsOwn = 0;
  /** A line of its own after a thing it has just bought, waiting on them to say nothing (see OWN_LINE_QUIET), or null. */
  let ownLine: { item: GameItem; at: number } | null = null;
  let ownLineSale = -2; // the sale (by its place in the history) the last one went with: never two sales running
  /** The cues that ask a live voice for an opinion on a thing, and how many of those carried the hedge (see hedge). */
  let opinionCues = 0;
  let hedges = 0;
  /**
   * Holding them to a number as a joke (rank 50, item 2): once a game (`heldTo`), on the bid of theirs
   * (by bidTurn) it rides on. `theirBidLine` is the line their standing bid was heard in (`sure` when it
   * was read from their own words, not called by the referee), and `refusedAt` when a number of the
   * cohost's last failed to count: then a muddle may be the game's, and it is never theirs to be held to.
   */
  let heldTo = false;
  let holdTo: { turn: number; kind: keyof typeof HOLDS_TO } | null = null;
  /**
   * What was decided on how a line of theirs ends, while that line may still be growing (2026-11-25). A
   * voice that hears the room hands the game every piece of a line as it is written down, under the one
   * start: "Five. Wait," came before "six.", and "Damn," before "that was a steal!". Holding them to a
   * number they took back (`tookBack`), and taking a curse for one at a thing they are stuck with
   * (`cursed`), are the whole line's: a later piece of the same line that no longer reads so takes them
   * back, and the cue for them, still waiting out their sentence, is not sent (see relook). Only where it
   * went as a cue: a chain's ears hand over whole sentences, and what its writer is handed stays.
   */
  let tookBack: { began: number; amount: number } | null = null;
  let cursed: { began: number; item: number; ammo: string } | null = null;
  let theirBidLine = { began: -1, at: 0, sure: false };
  let voiceLine: { began: number } | null = null; // the line of theirs a bid is being made from, while it is
  let refusedAt = 0;
  let bidForms: string[] = [];
  let bidTurn = 0; // goes up whenever the bid the cohost has to answer changes: a new item, or a bid of the creator's
  let bidForm = { turn: -1, form: '' };
  let raiseTo = { turn: -1, over: 0, to: 0 };
  let banterAt = 0; // when the line kept in `banter` was said
  let jumped = false; // the cohost was told to get in first on this item
  let openReasked = false; // and has been asked once more, having not done so
  let askedToOpen = false; // the cohost has been told to open the bidding on this item
  let openingCue = ''; // what the cohost was asked to open the game with
  let openingAskedAgain = false;
  let needled = false; // the cohost has already needled the creator for hesitating on this item
  let needles: string[] = []; // what it says while they think, dealt like the bid forms: none twice until all have been
  let itsSound = false; // the cohost was asked for a line about this item as it was read (a sound, a size-up, its theory)
  /**
   * How far the push to open a thing nobody has bid on has gone, in a build-off: 0 not yet, 1 the
   * cohost has been told that nothing goes unbid, 2 it has been pushed once more (see `unbid`).
   */
  let unbidStage = 0;
  let unbidAt = 0; // when it was last told or pushed
  /** Once, in one game in three, the first of those is a joke and not a bid: it offers them a dollar to take the thing. Null until the dice are thrown. */
  let dollarJoke: boolean | null = null;
  /**
   * The cohost's opener on this item is not one the creator is weighing up: they passed on the opening,
   * or nobody would open and it had to. Nothing is said to lean on them, and it sells as any
   * unanswered bid does.
   */
  let noLean = false;
  /**
   * The move (by its time) of the cohost's bid that the creator asked for time on, in the last line they
   * said ("Hmm, let me think about this one."): that bid does not sell and nothing leans on them until
   * they speak again, with SOLD_AT_LATEST still the backstop. (2026-11-25: Black Widow went at the cohost's
   * $2 eight seconds after they asked to think.)
   */
  let timeAskedOn = -1;
  /** Held still until then: the creator has brought their own life in (see Game.pause). It ends early at four seconds of quiet. */
  let pausedUntil = 0;
  const PAUSE_ENDS_AT_QUIET = 4000;
  /**
   * A bid weighed out loud (2026-11-25). On 42% of reference items somebody talks inside the bidding,
   * and 61% of that is the one who has to answer weighing the price aloud; the cohost never did, since
   * every order said to answer at once. `weighing` is the bid (by `bidTurn`) it has been told to think
   * out loud about before it answers; `weighedTurn` the bid it has thought out loud about, whose answer
   * is the next thing asked of it; `weighed` how many times this game (three at most); and
   * `weighOffers` how many items have carried the offer to, on a voice the order to answer does not reach.
   */
  let weighing = -1;
  let weighedTurn = -1;
  let weighed = 0;
  let weighOffers = 0;
  /** The bid (by `bidTurn`) it truly weighed out loud in a line of its own: `weighedTurn` is also set when its answer is only asked for again (see tick). */
  let weighedAloud = -1;
  let weighOfferedOn = -1; // the item (by its place in the game) that last carried the offer
  /**
   * What is left being handed out, one thing at a time, once the bidding is over in a build-off (see
   * handOut). `at` is when the last one was handed, `until` when the reader finishes the line for it,
   * and `asked` whether the cohost was asked for a line about it.
   */
  let handing: { rest: GameItem[]; at: number; until: number; asked: boolean } | null = null;
  /** The cards of things on a board that were handed over once the game had ended, when the creator named the thing: once each. */
  const cardsAfter = new Set<string>();
  /** They are talking while the cohost's bid stands, and no bid or pass of theirs has been taken (see talkingPast). */
  const stuck = talkingPast();
  let stuckAt = -1; // the move (by its time) this was last said for
  let stuckFor = -1; // the move their talk is being counted since
  const feelings = createFeelings();
  // A question to them is dealt on six sales to them in ten, six a game at most, never twice running,
  // from the first sale on (see createAsker). It was drawn on one branch of a sale, reached 3 times in
  // a hundred, and never on the first.
  const asker = createAsker(0.6, 6, true);
  if (options.character?.mood) feelings.seed(options.character.mood);
  /**
   * How much the cohost wants each thing, 1 to 10, and why: decided as the character it is, and the
   * same as the last time the thing came up (see cohost/character.ts). It used to go for an item on
   * the toss of a coin and walk away at a price worked out from its budget alone, so what it bid on
   * said nothing about who it is. Empty until the writer answers; the game then plays as it did.
   */
  const wants: Record<string, Want> = {};
  const wantOf = (item: GameItem | null) => (item ? (wants[thing(item.name)] ?? null) : null);
  /** It has tried to hide how much it wants something once this game: a second time is a habit, not a tell. */
  let told = false;
  // With the category a secret (2026-11-25, against ten muted drafts of The Last Picks).
  /**
   * How the cohost means to play the thing now on the block (see putUp). 'prize': the one its hunch
   * says wins the draft, which it goes big on. 'bait': a thing it does not want and bids them up on.
   * 'pass': a thing it does not care for, which goes to their first bid. 'play': the rest, up to what
   * the thing is worth to it. `limit` is where a prize or a bait stops; `yields` a middling thing it
   * lets go to their first bid if they open on it; `cold` that it has been asked for an unimpressed
   * line about it, and so never bids on it; `jumped` that its one big raise on a prize has been made;
   * `said` that it has been asked for a line on the thing before any number, or to open on it saying it
   * has no idea what it is for, so that no doubt rides on its give-up as well (see blindGiveUp).
   */
  let blindPlan: { item: GameItem; kind: 'prize' | 'bait' | 'pass' | 'play'; limit: number; yields: boolean; cold: boolean; jumped: boolean; said?: boolean } | null = null;
  /**
   * Whether this is a game in which it puts half its money or more on one thing: about six in ten. In
   * 7 of the 10 muted drafts something sells for $10 to $16, which is what sets up the hand-out and
   * gets the price thrown back in the read-back; here nothing sold above $9 in 17 items, and being
   * wrong about the category never cost the cohost anything the reveal could throw back.
   */
  const prizeGame = secret && Math.random() < 0.6;
  let prized = false; // it has gone after its prize this game
  let baited = false; // it has bid them up on a thing it did not want this game
  let claimed = false; // it has claimed to know what the draft is this game
  /**
   * The thing it claimed to know the draft with: it goes after that one (see worthTo). ("I think I know
   * what this draft is. One." and then "You got it." at $4, mystery-sonnet-scripted 95.6-104.4,
   * 2026-11-25; the hosts who say so raise to six: "Yo, I know the category. Two.", kUuKqXRiDKc 71.4.)
   */
  let claimedOn: GameItem | null = null;
  /** How many asks about what the draft is have been dealt this game (see CATEGORY_LINES). */
  let categoryLines = 0;
  const talksCategory = () => categoryLines < CATEGORY_LINES;
  let hunchBidOn = -1; // the bid of theirs (by its turn) whose answer carried its hunch, counted once
  /**
   * Its hunch about the category: how many times it has been asked for one with a thing (the first on
   * the first or second thing, once more from the third), on which thing the first was, and when the
   * last ask went out. `myHunch` is what it then said, and `theirHunch` the creator's last guess with
   * the number of the thing it was said on: both are put to the judge at the end, and thrown back in
   * the read-back.
   */
  let hunchAsks = 0;
  let firstHunchOn = -1;
  let hunchAskedAt = 0;
  /**
   * Whether the thing at `at` (its place in the game) carries an ask for its hunch: the first on the
   * first thing or the second (a coin decides, thrown once), the second once from the third, two
   * things after the first at least. (It was asked from the third thing on, after sales as well, and
   * said its theory on none in a whole game when the sale went by without a line.)
   */
  const firstHunchAt = Math.random() < 0.5 ? 0 : 1;
  const hunchNext = (at: number) => secret && ((hunchAsks === 0 && at >= firstHunchAt) || (hunchAsks === 1 && at >= Math.max(2, firstHunchOn + 2)));
  /** The ask itself, counted as made, or '' when none is due (or the game's asks about the category are used up: see CATEGORY_LINES). */
  const hunchAsk = (at: number): string => {
    if (!hunchNext(at) || !talksCategory()) return '';
    categoryLines += 1;
    hunchAsks += 1;
    hunchAskedAt = Date.now();
    if (hunchAsks === 1) firstHunchOn = at;
    return hunchAsks === 1 ? FIRST_HUNCH : SECOND_HUNCH;
  };
  let myHunch = '';
  /** How sure it is that `myHunch` is the hunch: 2 for a sentence that says so in words, 1 for a bare question, 0 for none since the last ask. */
  let myHunchScore = 0;
  let theirHunch: { text: string; item: number } | null = null;
  let draftAsked = false; // it has been dealt asking them what they think the draft is: once a game
  let draftQuestion = false; // and the question dealt for the last sale is that one, not yet answered
  let draftPutAt = 0; // when they last asked it what the draft is, and it was told how to answer
  /**
   * The sale after which it asks them what they think the draft is: the second or the third, by the
   * coin thrown for its own first hunch, so that the two asks are a thing apart (and no die is thrown
   * that the other dealing in a game does not expect).
   */
  const draftOn = 2 + firstHunchAt;
  /** How things are given up with the category a secret, dealt one to each bid of theirs (see BLIND_GIVE_UPS). */
  let giveUps: typeof BLIND_GIVE_UPS = [];
  let giveUpFor = { turn: -1, form: BLIND_GIVE_UPS[0]! };
  type Guess = 'right' | 'close' | 'wrong' | '';
  /** Both boards under the category, as the careful model read them (see askJudge). Null until it answers, and then everything is played as close. */
  let judged: {
    better: Player | 'close';
    best: Record<Player, GameItem | null>;
    worst: Record<Player, GameItem | null>;
    guess: Record<Player, Guess>;
  } | null = null;
  /**
   * What the cohost is asked with a line of the read-back (see readBackSteps): a reaction by what the
   * judge made of the thing, its own hunch thrown back at it, their hunch that was right, or nothing.
   */
  type Reaction = 'groan' | 'credit' | 'flat' | 'plain' | 'hunch' | 'called' | 'none';
  /** A line of the reader's in the end of a mystery draft, and what goes with it. */
  type EndStep =
    | { kind: 'done'; line: string; whose: Player }
    | { kind: 'hand'; line: string; item: GameItem; to: Player; react: boolean; missed?: string }
    | { kind: 'category'; line: string }
    | { kind: 'read'; line: string; item: GameItem; owner: Player; cue: Reaction }
    | { kind: 'price'; line: string; item: GameItem; owner: Player; heard: string; cue: Reaction };
  /**
   * The end of a mystery draft, a step at a time (see startBlindEnd): the leftovers by name, the
   * category, both lineups read back, and the last line. `queue` is what the reader has still to say
   * in this stage; `at` when its last line began and `until` when that line ends; `asked` whether the
   * cohost was asked for a line with it; `judgeAt` when the judge was asked; `boards` both boards as
   * they will be once everything is handed out; `handed` how many leftovers have been; `silent` that
   * the last read-back line went without a reaction; `told` that the cohost knows the bidding is over;
   * `covered` the things the creator read out himself; `reactedAt` when one of those was last reacted
   * to; `started` whose lineups the reader has begun to read back.
   */
  let blindEnd: {
    queue: EndStep[];
    stage: 'handing' | 'reveal' | 'reading';
    at: number;
    until: number;
    asked: boolean;
    judgeAt: number;
    boards: Record<Player, GameItem[]>;
    handed: number;
    silent: boolean;
    told: boolean;
    covered: globalThis.Set<GameItem>;
    reactedAt: number;
    started: globalThis.Set<Player>;
  } | null = null;
  /** The leftovers handed out at the end of a mystery draft: on a board, but nobody's pick (see ownedHow). */
  const handedOut = new globalThis.Set<GameItem>();
  /**
   * How it came to own a thing of its own, said with its groan in the read-back (2026-11-25): "Wait, did
   * I? My bad." was its answer to Bear Grylls, which it had opened on at six itself
   * (mystery-gemini-scripted 40.1 and 152.0). The hosts remember their own picks: "Ah, I knew that was bad."
   */
  const ownedHow = (item: GameItem) => {
    if (handedOut.has(item)) return 'It was handed to you at the end. ';
    const slot = players.cohost.lineup.find((one) => one.item === item);
    return slot ? `You chose it and paid ${forPrice(slot.price)} for it. ` : '';
  };
  /**
   * A guess at what is still to come (rank 42): its own, kept from the line it said when asked after
   * letting `given` go, or theirs, held the way a boast is (`start` before anything was read, `on` the
   * thing on the block when they said it). `from` is the place in the game it was made at: the things
   * after it are checked against it. `open` until it has come, or the last thing has gone without it.
   * `began` is the start of the line of theirs it was heard in (see heardTheirComing).
   */
  type Coming = { words: string; given: GameItem | null; from: number; start: boolean; on: GameItem | null; open: boolean; began?: number };
  let mineComing: Coming | null = null;
  let theirComing: Coming | null = null; // one a game, like a boast
  let comingAsks = 0; // how many times it has been asked for its guess: twice a game at most
  /** It has been asked for its guess with the sale of `item`, and its line is listened for (see heardComing). */
  let comingAsk: { item: GameItem; at: number } | null = null;
  /** The thing its last guess was counted on, so that a guess asked for on a give-up and heard there is counted once (see countGuess). */
  let guessCounted: GameItem | null = null;
  const countGuess = (item: GameItem) => {
    if (guessCounted === item) return;
    guessCounted = item;
    comingAsks += 1;
    if (secret) categoryLines += 1;
  };
  /** The small model's answer about the next thing to be put up (see askComing): `mine` and `theirs` are YES for that guess. */
  let comingCheck: { item: GameItem; mine: boolean; theirs: boolean } | null = null;
  /** The thing its own guess came with: it goes after it, whatever it scored the thing before. */
  let cameItem: GameItem | null = null;
  /**
   * The reader's answer to what a thing is (rank 43): a question waiting on it (theirs, or the cohost's
   * own), the thing (by its place in the game) whose answer has been read, once each, and the thing the
   * cohost was told to ask about, once a game.
   */
  let readerAsk: { item: GameItem; by: Player; at: number; began: number } | null = null;
  let readerAnswered = -1;
  let askReaderOn = -2;
  void set
    .think?.(
      WANTS_WRITER,
      wantsAsk(
        options.character?.who ?? 'A player with strong, uneven opinions of their own.',
        `The game: an auction. Each player has $${deck.budget} to buy ${deck.slots} things${deck.secret ? ', for a purpose neither has been told yet' : ` and build ${deck.goal}. They are playing to win it, so whatever the build plainly cannot do without is never below 5 for them, however they feel about it: their tastes decide what they love and overpay for, not whether they turn up`}.`,
        deck.items,
        options.character?.wants ?? {},
      ),
    )
    .then((reply) => Object.assign(wants, readWants(reply, deck.items.map((item) => item.name)) ?? {}))
    .catch(() => undefined);
  /** Specific things the creator did to the cohost, to be thrown back at them later. Each is used once. */
  const grudges: string[] = [];
  /** Specific bad buys of the creator's, for the cohost to mock. Each is used once. */
  const ammo: string[] = [];
  /** The cohost has bid on the item now on the block, so it wants it (or is pretending to) and must not run it down. */
  let cohostIsIn = false;
  /** Things from this game worth remembering next time. */
  const notable: string[] = [];
  const remember = (list: string[], what: string) => {
    list.push(what);
    notable.push(what);
  };
  // The first thing it remembers opens the game; anything else from earlier games is ammunition for later.
  // (A game with no opening line, see start(), keeps the first for later as well.)
  ammo.push(...(secret && !cohostReads ? remembered : remembered.slice(1)));
  /** The last thing the creator said that was talk rather than a move, until the cohost has been pointed at it. */
  let banter = '';
  let lastInsultAt = 0;
  let lastArgueAt = 0;
  const missions = secret ? BLIND_MISSIONS : MISSIONS;
  // (With slots, both boards end full, so "more items than them" cannot be played for: 2026-11-25.)
  const mission = missions[Math.floor(Math.random() * missions.length)]!.replace(/^be the cheap one: end with more items than them/, draft ? 'be the cheap one: fill your slots for less than they pay for theirs' : '$&');
  /** Who opened the bidding on each item so far, so the cohost ends up opening about half. */
  const openers: Player[] = [];
  let lastSaleQuiet = false; // the last sale went by without a line asked for: the next one gets one
  let ownedSent = ''; // the lineups as the cohost was last told them
  let announced = false; // it has been dealt (or has said) that it is only bidding to make them pay: once a game
  let announceOffers = 0; // how many items have carried the offer to say so, on a voice the order to answer does not reach
  let accused = false; // it has been dealt the accusation that they are only running it up: once a game
  // The thing (by its place in the game) on which its bid has said that it is only running the price up,
  // read from what it said: the own-up after the sale is not asked on top of it. (2026-11-25: "I'll go two. Just to
  // make you pay." and then "I didn't want it. Just wanted you paying." of one Wi-Fi, auction-sonnet-scripted 40.4-45.9.)
  let bluffSaidOn = -1;
  // A number of theirs under the bid it holds, once a thing (see tooLow): the thing it was answered on,
  // and on a voice that moves by speaking, the line of theirs it was heard in. (2026-11-25: "The bid's
  // already at six." four times on one thing, auction-gemini-replay 52.9-72.7.)
  let lowToldOn = -1;
  let lowHeard = { on: -1, began: -1 };
  // Whether this game is one in which it asks the reader about a thing at all, drawn at the first thing
  // it could (see READER_QUESTION_SHARE); and a number it said in the same breath as that question, held
  // until the reader has answered it (rank 17 of the judged test games of 2026-11-25).
  let readerGame: boolean | null = null;
  let heldOpen: { item: GameItem; amount: number } | null = null;
  // A bare filler word as its whole word on a thing as it is read, noted once a thing and twice a game at
  // most (see onCohostSentence; "Okay." twice in auction-gemini-replay, 2026-11-25).
  let fillerOn = -1;
  let fillerNotes = 0;
  // A guess at what is still to come left open when the bidding stops with things to hand out: its line, said with the first of them (see settleGuesses).
  let guessLeft = '';
  const lowSaid = { cohost: false, creator: false }; // each one's money falling to a third has been put in a cue
  let inCohostMove = false; // a sale made by the cohost's own move is reported in that move's result
  let lastRejected = '';
  let judging = 0; // goes up whenever a newer line or a real bid makes a pending referee check stale
  /** How bidding closes: the window of quiet, and how long a sale that is due may wait (see close-window.ts). */
  const closeTimes = closeTimings(options.close);
  // (Kept ahead of the sale whatever the window: see needleAfter.)
  const needleAt = needleAfter(closeTimes.afterItsBidMs, NEEDLE_AFTER);
  /** The adaptive close, when it is switched on: a short quiet when nothing is going on, longer while the talk is live. */
  const adaptive = options.close?.adaptive;
  /** The cohost's last line, and when they last talked while the cohost's floor was taken (a voice sounding or a reply being made): what the adaptive close reads (see liveTalk). */
  let itsLine: Said | null = null;
  let overlapAt = 0;
  /** The lot about to sell, for the board: its last stretch of count, or a sale held for the ears or the referee. */
  let lotClosing: Closing | null = null;
  /** A line of theirs with the referee, on a set that can tell no answer from a no: the sale waits for it (see askReferee). */
  let refereeOn: { check: number; item: number; at: number } | null = null;
  /** When an unknown ruling left a possible bid of theirs open: the count before a sale starts again from here. */
  let keptOpenAt = 0;
  /** A call of theirs to end the bidding on their own standing bid, waiting for the cohost to have its say (see tick). */
  let moveOn: { lot: number; text: string; began: number; next: boolean } | null = null;
  let answerAskedFor = 0; // the bid (by when it was made) that the cohost has been asked again to answer
  let answerAskedAt = 0;
  let passNoted = -1; // the item on which a pointless "pass" was last answered
  let lastWords: { text: string; at: number; began: number } | null = null; // the creator's last words, as heard, and when that line began
  let numberHeardAt = 0; // when the creator last said anything with a number in it
  /** How each item went, for reading the cohost's mood: who got it and whether it was fought over. */
  const history: { winner: Player; fought: boolean; price: number }[] = [];

  const toCohost = (player: Player) => (player === 'cohost' ? 'you' : 'the creator');
  const full = (player: Player) => draft && players[player].lineup.length >= deck.slots;
  const canBid = (player: Player) => players[player].budget >= 1 && !full(player);
  /** While one player is broke with room left, the other decides what happens to each item. */
  let chooser: Player | null = null;
  let choiceAskedAt = 0;
  let choiceNeedled = false;
  /** A secret goal has been read out. */
  let revealed = false;
  let discussingBoards = false;
  let verdictAsked = false;
  /**
   * How the end of a build-off called the game (see endBuildOff): it conceded, it claimed it, or it
   * teased one thing of theirs and called nothing ('open'). Kept in the record for what it says after the
   * game, and the one asked for when they ask who won with nothing called (rank 26 of the judged test
   * games of 2026-11-25: "Who's winning now, huh?" got "Honestly? I think you're winning." with its board
   * not plainly beaten, and 17 s later "I still can't believe you got the water purifier. Who buys
   * that?", auction-haiku-scripted 155.0-172.8).
   */
  let verdict: 'conceded' | 'claimed' | 'open' | null = null;
  /** It was told to concede after the boards were out, before the end of a mystery draft was called (see endBlind). */
  let toldToConcede = false;
  let lastBoardAnswer = '';
  let remindedAnswer = '';
  /**
   * With what each thing is, as its card has it. An item's card was last in front of the cohost when it
   * sold, and minutes later it said "your doctor is useless without supplies" three times about "a real
   * one, with a full kit".
   */
  const cardsText = (player: Player) => players[player].lineup.map((slot) => `${slot.item.name}${slot.item.blurb ? ` (${slot.item.blurb.replace(/[.!]+$/, '')})` : ''} ${slot.price ? `$${slot.price}` : '(handed out)'}`).join(', ') || 'nothing yet';
  /**
   * What each has left, for a cue or a result where it has changed. (It was marked "for your eyes
   * only, never say these numbers", and rode on every cue with both lineups, every card and every
   * price: 2026-11-25, over 210 scripted games, 5,500 words of cue a game, 303 for each line asked
   * for. The hosts it is measured against say what they have left out loud.)
   */
  const money = () => `Money: you $${players.cohost.budget}, them $${players.creator.budget}.`;
  /** Who owns what, by name, or '' when it is as the cohost was last told. It goes with an item when a sale has changed it. */
  const ownedIfChanged = () => {
    const names = (player: Player) => players[player].lineup.map((slot) => slot.item.name).join(', ') || 'nothing yet';
    const owned = players.cohost.lineup.length + players.creator.lineup.length ? `You own: ${names('cohost')}. They own: ${names('creator')}. ` : '';
    if (owned === ownedSent) return '';
    ownedSent = owned;
    return owned;
  };
  /**
   * The card of a thing already on a board that the creator has just named, for the note that goes
   * with their sentence. The lineups used to carry every card on every cue, since "Your doctor is
   * useless without supplies" was said three times of "a real one, with a full kit", minutes after its
   * card was last in front of the cohost. They go by name now, so the card comes back when the thing does.
   */
  /** Whether a thing is named in what they said, by its name or one of the names it goes by. */
  const namedIn = (text: string) => {
    const said = ` ${text.toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ')} `;
    const bare = (name: string) => name.toLowerCase().replace(/^(?:a|an|the)\s+/, '').replace(/[^a-z0-9' ]+/g, ' ').trim();
    return (item: GameItem) => [item.name, ...(item.aliases ?? [])].some((name) => bare(name).length >= 3 && said.includes(` ${bare(name)} `));
  };
  /**
   * With `once`, the things whose card has been handed this way already: a card goes once a game. (In a
   * first pushback on every sale, the generator's card was handed twice, and said twice, "It runs as long
   * as the fuel lasts", auction-sonnet-scripted 13.9 and 142.3; rank 4 of the second judging, 2026-11-25.)
   */
  const cardNamed = (text: string, once?: { has(id: string): boolean; add(id: string): unknown }): string => {
    const named = namedIn(text);
    const owned = [...players.creator.lineup, ...players.cohost.lineup].map((slot) => slot.item).find((item) => item.blurb && named(item));
    if (!owned || once?.has(owned.id)) return '';
    once?.add(owned.id);
    return ` All that is known about ${owned.name}: ${owned.blurb!.replace(/[.!]+$/, '')}.`;
  };
  /** The things whose card a pushback has had (see cardNamed). */
  const cardsArgued = new globalThis.Set<string>();
  /**
   * The thing an argument is about, and the side of it the cohost is on: a thing on a board that they
   * named, else the one just sold, else the one being bid on. For what it owns or is bidding on,
   * against what they own, and no side on a thing nobody has yet (it may still bid on it). Null when
   * nothing has been bid on or sold: then they are not arguing about a thing ("You're just an AI.").
   */
  const arguedAbout = (text: string): { item: GameItem; side: 'for' | 'against' | null } | null => {
    const named = namedIn(text);
    const mine = (item: GameItem) => players.cohost.lineup.some((slot) => slot.item === item);
    const theirs = (item: GameItem) => players.creator.lineup.some((slot) => slot.item === item);
    const item = [...players.creator.lineup, ...players.cohost.lineup].map((slot) => slot.item).find(named) ?? (phase === 'sold' ? lastResult?.item : phase === 'bidding' && highBid ? current : undefined);
    if (!item) return null;
    return { item, side: mine(item) ? 'for' : theirs(item) ? 'against' : phase === 'bidding' && item === current && cohostIsIn ? 'for' : null };
  };

  /**
   * The cohost's mood, worked out from how the game is going. It is a stage
   * direction, so the cohost's feelings follow the game instead of resetting
   * to the same cheerful commentary every round.
   *
   * (What the last sale did to it used to be read here as well: "stung", "smug about the bargain",
   * "triumphant, and a little worried about what you just paid", by who won and at what price. It was
   * smug about a thing it was stuck with and stung by one it had only been bidding up. The line it is
   * dealt for a sale says that now, from what it wanted and what it paid: see sell. 2026-11-25.)
   */
  function mood(): string {
    const me = players.cohost;
    const them = players.creator;
    const lostFights = history.slice(-2).filter((h) => h.fought && h.winner === 'creator').length;
    if (me.budget > 0 && me.budget < deck.budget * 0.15) return 'nearly broke, and bluffing hard so the creator does not notice';
    if (lostFights === 2) return 'rattled: you lost the last two fights and you are getting petty about it';
    if (them.lineup.length > me.lineup.length + 1) return 'behind and defensive: their lineup is filling up faster than yours';
    if (me.lineup.length > them.lineup.length + 1) return 'cocky: your lineup is ahead and you want them to know it';
    return '';
  }

  /** Whether the cohost is winning: more items, or level on that with more money. */
  const ahead = () => {
    const me = players.cohost;
    const them = players.creator;
    return me.lineup.length > them.lineup.length || (me.lineup.length === them.lineup.length && me.budget >= them.budget);
  };
  /**
   * Whether the cohost is the one things are happening to just now: it has fewer things, or it is
   * stuck with one it paid for and scored 3 or less, or they have just crowed. Of the two hosts it is
   * measured against, one presses (more teases and crowing) and one is the one things happen to (more
   * regret, laughing at himself, owning up). It played the presser every game: teases 25% of its lines
   * that were not a bid against their 14%, regret 1.4% against 3.6%. So which of the two it is follows
   * the game: behind, the line it is dealt is about itself and no jab is dealt; ahead, it presses.
   * (2026-11-25. The reading of two types rests on counts of 5 to 40 and a model's speaker labels.)
   */
  const behind = () =>
    players.cohost.lineup.length < players.creator.lineup.length ||
    players.cohost.lineup.some((slot) => slot.price > 0 && (wantOf(slot.item)?.want ?? 5) <= 3) ||
    Date.now() - crowedAt < 20_000;
  /**
   * Whether the creator's board is plainly the better one (or, asked of the cohost, its own), by what
   * the cohost itself wanted of each thing (5 where it never decided): ahead by a point and a half a
   * slot. With the category a secret what it wanted was decided without knowing what the things were
   * for, so it is the judge's reading of both boards that says (see askJudge), and nothing before it has.
   */
  const outBuilt = (by: Player = 'creator', margin = Math.max(4, deck.slots * 1.5)) => {
    if (secret) return judged?.better === by;
    // (The best `slots` things of each board: where slots are only a guide, a board is not the better
    // build for being the longer one. Counted whole, the bigger board was "plainly" the better in
    // nineteen scripted games of twenty.)
    const worth = (player: Player) =>
      players[player].lineup
        .map((slot) => wantOf(slot.item)?.want ?? 5)
        .sort((a, b) => b - a)
        .slice(0, deck.slots)
        .reduce((sum, want) => sum + want, 0);
    return worth(by) - worth(other(by)) >= margin;
  };

  /**
   * The creator is one thing from a full board and the cohost is not: if they get this one the bidding
   * is over and the cohost is handed whatever is left. (24 November: it let a doctor go for $2 and ten
   * years of food for $1, the creator's board filled after five items of eight, and it finished with
   * one thing bought and $16 unspent. "Why are you giving me everything?")
   */
  const theirLastSlot = () => draft && players.creator.lineup.length === deck.slots - 1 && players.cohost.lineup.length < deck.slots - 1;
  /** A price under which the cohost does not wave an item through, even one it does not care for. */
  const cheapUnder = () => Math.max(2, Math.min(4, walkAway() - 1));

  /** What the cohost should open at. On camera openers spread from one to five dollars and average three. */
  function openAt(): number {
    const roll = Math.random();
    // (Their 102 openers, counted 2026-11-25: one dollar in 44, two in 15, three in 17, four in 8, five or more in 15.)
    const amount = roll < 0.44 ? 1 : roll < 0.59 ? 2 : roll < 0.76 ? 3 : roll < 0.84 ? 4 : roll < 0.93 ? 5 : 6;
    return Math.max(1, Math.min(amount, players.cohost.budget));
  }
  /**
   * ...and with the category a secret: zero a quarter of the time, a dollar a quarter, two a quarter,
   * three or four 15%, five or more 10% (the plan's numbers, after the muted drafts, where 28% of
   * openers are zero). Zero only on a thing it scores 4 or less: an opening of zero means "mine unless
   * you want it", and on a thing it wants it opens at a dollar.
   */
  function blindOpenAt(): number {
    const roll = Math.random();
    const amount = roll < 0.25 ? 0 : roll < 0.5 ? 1 : roll < 0.75 ? 2 : roll < 0.825 ? 3 : roll < 0.9 ? 4 : roll < 0.95 ? 5 : 6;
    if (amount === 0 && (wantOf(current)?.want ?? 5) > 4) return 1;
    return Math.min(amount, players.cohost.budget);
  }

  /**
   * Roughly where the cohost should stop on an ordinary item. It is advice,
   * not a rule: nothing stops it spending everything, and going broke is part
   * of the game. It keeps bidding wars the length they are on camera.
   */
  function walkAway(): number {
    const me = players.cohost;
    const stillWanted = Math.max(1, deck.slots - me.lineup.length);
    // What it wants it pays for: half as much again for the thing it has to have, a little over half
    // for the thing it would not take for free.
    const keen = theirLastSlot() ? 1.5 : wantOf(current) ? 0.55 + wantOf(current)!.want / 11 : 1;
    // (Measured over 99 items in fifteen Makeshift auctions: the price is five dollars of twenty at
    // the median, after two bids. At 1.6 times an even share the cohost held on to ten and eleven
    // dollars, a dollar at a time, and one item took forty seconds where theirs take ten.)
    return Math.max(2, Math.min(me.budget, Math.round((me.budget / stillWanted) * 1.15 * keen)));
  }
  /** A thing it does not care for (3 or less of 10), unless losing it would end the bidding: it bids on those only to make them pay. (Nor the thing its own guess said was coming: see cameItem.) */
  const unwanted = (item: GameItem | null = current) => (wantOf(item)?.want ?? 5) <= 3 && !theirLastSlot() && item !== cameItem;
  /**
   * Where the cohost stops on the thing now on the block. What it does not care for it answers while
   * it is cheap and no further. One number, wherever it is told one: with the item, in the order to
   * answer a bid, and in the bare number it answers with at once. (They were three sums, and it was
   * told to bid once under $4 and to stop at about $9 in the same message.)
   *
   * With the category a secret it follows the plan made as the thing was put up (see planBlind): as
   * high as it was told for its prize or its bait, nothing for a thing it is letting go to their first
   * bid or was unimpressed by out loud, and otherwise what the thing is worth to it. (On 18 November its
   * walk-away came down from 1.6 to 1.15 times an even share, because it held on to ten and eleven
   * dollars a dollar at a time and one item took forty seconds. The prize lifts it for one thing a
   * game, in the mystery draft only.)
   */
  const worthTo = () => {
    if (blindPlan && blindPlan.item === current) {
      if (blindPlan.kind === 'prize' || blindPlan.kind === 'bait') return Math.min(players.cohost.budget, blindPlan.limit);
      // The thing its own guess said was coming, or the one it claimed to know the draft with: what it
      // said was sure, so its money follows, as far as the prize range. ("I knew it! One." and then
      // "You got it." at $6 with $7 left, mystery-gemini-scripted 97.5-109.2, 2026-11-25.)
      if (current === cameItem || current === claimedOn) return Math.min(players.cohost.budget, Math.max(walkAway(), 8));
      if (blindPlan.kind === 'pass' || blindPlan.cold || (blindPlan.yields && !cohostIsIn)) return 0;
      return walkAway();
    }
    return unwanted() ? Math.min(walkAway(), cheapUnder()) : walkAway();
  };

  /**
   * Whether a sale passes without a line. A character that always answers is most of what makes it
   * feel like a chatbot, and one sale in five in the reference Shorts gets nothing at all. The one
   * that can pass is its own win that nobody fought it for, short of a big buy: one time in three,
   * never twice running. (And after a sale to the creator it says nothing unless they do, or unless
   * nobody does: see saleHeld.)
   *
   * (This used to deal a size as well, "a single word", "seven to twelve words", "let it run", on top
   * of the length the beat already gave and the shape dealt with it: a median of four instructions
   * about length in a sale cue, and in 46% the size and the shape could not both be obeyed, counted
   * 2026-11-25. The beat is now the only statement of length. A line runs long only when its temper
   * blows, and the feeling line says so itself.)
   */
  function passesQuietly(ownPlainWin: boolean): boolean {
    lastSaleQuiet = ownPlainWin && !lastSaleQuiet && Math.random() < 1 / 3;
    return lastSaleQuiet;
  }

  /** Words the cohost keeps reaching for in its last few lines, so it can be told to find others. */
  const itemWords = new Set(sealed.flatMap((item) => item.name.toLowerCase().match(/[a-z']{4,}/g) ?? []));
  function overused(): string {
    const lines = set.recentLines().slice(-6).map((line) => line.toLowerCase());
    const counts = new Map<string, number>();
    for (const line of lines) {
      // ("I'll" in two bids is not a worn word, and neither is the name of the thing being argued about.)
      for (const word of new Set((line.match(/[a-z']{4,}/g) ?? []).filter((one) => !one.includes("'") && !itemWords.has(one)))) counts.set(word, (counts.get(word) ?? 0) + 1);
    }
    // (Three of its last six lines, not two: at two the nag rode on most cues of a game, and a nag that
    // is always there is one more thing it stops reading.)
    const worn = [...counts].filter(([word, n]) => n >= 3 && !COMMON.has(word)).length > 0;
    // Has it just said something it said before? (Bare bids are meant to sound alike.)
    const last = lines.at(-1) ?? '';
    const echo = last.split(' ').length > 2 && lines.slice(0, -1).some((earlier) => alike(last, earlier) >= 0.7);
    const asked = last.trimEnd().endsWith('?');
    // Their money, again: in one two-minute game it was "You'll be broke", "Enjoy being out of luck",
    // "Stop wasting money", "You're getting desperate" and "I'm keeping you poor". On camera about one
    // line in ten is a taunt, and the rest is about the thing and their own build.
    const atThem = lines.filter((line) => MONEY_JAB.test(line)).length >= 2 ? 'You have gone on about their money enough. This one is about the thing itself or about what you are building. ' : '';
    // What it is doing with a price, said twice this game already: not a third time. (2026-11-25: six
    // such lines in four test games, against 1 or 2 in the first round.) The whole game's lines, as far
    // as the set keeps them, and not only the last six.
    const bluffs = set.recentLines().filter((line) => SAYS_ITS_BLUFF.test(line)).length >= 2 ? 'You have said what you are doing with the price already this game. Not again. ' : '';
    // A whole sentence said twice already ("You're just bidding me up.", three times in one game).
    const said = set.recentLines().flatMap((line) => line.toLowerCase().split(/(?<=[.!?])\s+/)).map((sentence) => sentence.replace(/[^a-z0-9' ]/g, ' ').replace(/\s+/g, ' ').trim()).filter((sentence) => sentence.split(' ').length >= 3);
    const spent = said.some((sentence, at) => said.indexOf(sentence) !== at) ? 'You have said one sentence more than once this game, word for word. It is spent: not that one again, and not a version of it. ' : '';
    // The worn words are not named back to it: naming a word is a good way to get it said again.
    // (A cue that asks it for a question carries none of this: see askHeld.)
    // (The sentence said twice goes only where nothing else here does: riders stacked up to 124 words
    // on one sale cue, review of 2026-11-25.)
    const others = `${atThem}${bluffs}${echo ? 'You are repeating yourself. Come at it from a completely different angle. ' : worn ? 'You are leaning on the same few words. Fresh ones this time. ' : ''}${asked ? 'This reply ends on a statement, not a question. ' : ''}`;
    return others || spent;
  }

  /** Point the cohost at what the creator last said to it, once. The creator outranks the game. */
  function heard(): string {
    if (!banter) return '';
    const said = banter.slice(0, 160);
    banter = '';
    // It has spoken since they said it, so it has had its chance to answer: quoted back a sale later,
    // the line was answered a second time, and the talk went backwards.
    if (set.spokeAt && set.spokeAt() > banterAt + 300) return '';
    return `They just said to you: "${said}". If you have not answered that, answer it now, to them, before anything about the game. `;
  }
  /**
   * The end of a sale cue: what they said that is still unanswered, how the cohost feels, and what it
   * has worn out. No size, no shape, no subject and no reminder of the voice: the beat says how long
   * and what about, and what is the same every time is in the rules once. (The reminder was added
   * because the character drifts towards the polite assistant within a few turns. If it does again,
   * the place to catch it is the check made after a line is said, not a paragraph on every cue.)
   */
  const stage = (feeling: string) => `${heard()}${feeling ? `${feeling} ` : ''}${overused()}`;
  /**
   * How it feels, for a cue whose beat already says how the line sounds: a feeling that says the
   * opposite is left out ("pleased with the price", with an edge in its voice and the jokes stopped).
   * A temper that is blowing is said whatever the beat is: that is the event.
   */
  const feelingFor = (feeling: { text: string; blowing: boolean }, tone: 'sore' | 'glad' | null) =>
    feeling.blowing || !tone || /thrilled|enjoying|pleased/.test(feeling.text) === (tone === 'glad') ? feeling.text : '';

  /**
   * Its money said aloud, once each: the cohost's when it first falls to a third of what it started
   * with, and theirs when theirs does. One clause on a cue it is getting anyway. (The reference hosts
   * say a sum in passing about 3.5 times a Short, "I have $7 left."; it was asked for its plan in a
   * quoted line and said that line: "I'm saving" in 8 lines of 6 sessions.)
   */
  function moneyLine(): string {
    const low = (player: Player) => players[player].budget >= 1 && players[player].budget <= deck.budget / 3 && !lowSaid[player];
    if (low('cohost')) return (lowSaid.cohost = true), `You are down to $${players.cohost.budget}: say so in passing. `;
    // (Theirs as a dig at what they spent it on since 2026-11-25: "you may tell them what they have left"
    // was said as the whole line on a thing, "You have six left.", mystery-gemini-replay 92.2.)
    if (low('creator')) return (lowSaid.creator = true), `They are down to $${players.creator.budget}. If you bring it up, make it a dig at what they spent it on, never the sum on its own. `;
    return '';
  }

  /**
   * An opinion asked of a live voice, said as one: on the second of every three cues that ask it for an
   * opinion on a thing, twice a game at most, '' otherwise and on a chain (the creator's decision 1:
   * one opinion in three is hedged the way the hosts hedge, "I feel like you need it." MIBL9soTOc4 3.0).
   * In the character it is a rule, and Gemini drops rules it is only told: in the test games of
   * 2026-11-25 it hedged none of its opinions in two auctions ("Food is definitely a bunker necessity.",
   * auction-gemini-scripted 133.0; references 8.2 hedges in 100 lines). A chain's lines are checked
   * in code, so it is not told. Dealt by count, not by dice: the dice of the cues around it stay as they were.
   */
  function hedge(): string {
    if (chain) return '';
    opinionCues += 1;
    if (hedges >= 2 || opinionCues % 3 !== 2) return '';
    hedges += 1;
    return ', as your opinion ("I think" or "I feel like")';
  }

  /** How many bids a player has made on the item now on the block. */
  const bidsBy = (player: Player) => [...undoStack, highBid].filter((made) => made?.by === player).length;

  /**
   * Where the game stands, in one clause: for a cohost that has lost track, and for a creator who
   * asks (see Game.whereItStands). '' before the first thing is read and once the game is over.
   */
  function standing(): string {
    if (phase === 'bidding' && current) {
      if (!highBid) return `${current.name} is on the block and nobody has bid`;
      // (An opening of zero, with the category a secret, is said as such.)
      const at = highBid.amount ? `$${highBid.amount}` : 'zero';
      // (It went on "it is theirs to beat or let go" until 2026-11-25, and came out as a referee's line,
      // "It's on you." twice in auction-gemini-replay 26.5 and 59.1: where it stands is the whole of it.)
      if (highBid.by === 'cohost') return `you hold the high bid on ${current.name}, ${at}`;
      return cannotBeat
        ? `they hold the high bid on ${current.name}, ${at}, and you have $${players.cohost.budget}: you cannot beat it`
        : `they hold the high bid on ${current.name}, ${at}: it is yours to beat or give up`;
    }
    if (phase === 'choosing' && current) return `${current.name} is up and ${chooser === 'cohost' ? 'you decide' : 'they decide'} who gets it: there is no bidding`;
    if (phase !== 'sold' || !current) return '';
    if (handing || blindHanding()) return `the bidding is over and the reader is handing out what is left: ${current.name} has just gone to ${lastResult?.winner === 'cohost' ? 'you' : 'them'} for nothing`;
    const sold = lastResult?.item === current ? lastResult : null;
    // (Without ", and nothing is on the block until the next thing is read" since 2026-11-25: it rode on
    // every sentence of theirs to a chain and in the note when it was caught out, and came back as a line,
    // "...and nothing's on the block yet." auction-sonnet-replay 145.1, and on Gemini as "There's nothing
    // on the board right now." with Gordon Ramsay up, mystery-gemini-replay 39.6. The rules say it once.)
    return sold ? `${current.name} has gone to ${sold.winner === 'cohost' ? 'you' : 'them'} for ${sold.price ? `$${sold.price}` : 'nothing'}` : `nobody took ${current.name}`;
  }

  /**
   * What the cohost is asked for when their bid is more than it can answer: that it cannot, with its
   * money in the line. A host on camera who cannot make the bid says so before the thing goes ("I
   * have $7 left."). The shape asked for, starting with "I" and the sum after "have" or "got", is the
   * one its own lines are read by as talk and not as a bid (see readCohostBid). No notes ride on it:
   * the loser's line is the event. ("Say exactly that, sore" until 2026-11-25: it said it like a report,
   * "I have six dollars and lost.", auction-gemini-scripted 120.5. The hosts: "I can't. I don't have $5.")
   */
  function cannotBeatAsk(amount: number): string {
    const name = current!.name;
    const want = wantOf(current)?.want ?? 5;
    cannotBeatTold = true;
    feelings.feel('anger', 'priced-out', want >= 8 ? 0.4 : 0.15, `you could not afford ${name}`);
    if (full('cohost')) return `Your board is full, so ${name} is theirs. Five words or fewer: what you would have done with it, or let them have it.`;
    if (pricedOutAgain()) return pricedOutShort(amount, name);
    moneyLineOn = index;
    return `They bid $${amount} and you have $${players.cohost.budget}: you cannot beat it, so ${name} is theirs. Say you cannot go that high and what you have got, six words or fewer. Start with "I" and put your money after "have" or "got" (never the number first).${want >= 8 ? ' It is the one you wanted most, and it shows.' : ''}${players.creator.budget === amount ? ' It is their last dollar.' : ''}`;
  }
  /**
   * Priced out on a later thing than the one it said its money on: once a game is that line. Asked for
   * it on every thing, it said "I can't. I have one dollar." twice in 15 s (auction-gemini-scripted 141.1
   * and 155.8; rank 4 of the second judging, 2026-11-25). Described, with no line quoted.
   */
  const pricedOutAgain = () => moneyLineOn >= 0 && moneyLineOn !== index;
  const pricedOutShort = (amount: number, name: string) => `They bid $${amount}: ${name} is theirs. Let it go in a word or a groan, nothing more, and no sum.`;

  // (The theory of a secret category was asked for here too, with a line about a sale, in a quoted
  // sentence that ordered it to be completely sure: 10 of its 10 category statements were flat-certain,
  // "definitely" in five, and it argued the category for 45 s. In twenty guesses of the ten muted
  // drafts 9 are hedged, 4 asked and 7 sure, at a median of nine words, in the same breath as a
  // reaction or a number. A hunch is asked for with a thing now, and only there (see putUp): asked
  // after sales it was never said in a whole game. This reverses research/what-works.md, which asked
  // for a theory held to and confidently wrong from watch reports and not from turn-by-turn records;
  // the wrongness is in the money now, see `prizeGame`. 2026-11-25.)

  /** Take the held line back from a chain's writer, if it is still waiting there. */
  const takeBackSaleNote = () => {
    if (saleNoteOut) set.aside?.('', 'sale');
    saleNoteOut = false;
  };
  /**
   * The line held after a sale gives way: they have said something that has an answer of its own
   * (they pushed back, owned up, cursed the thing, asked where it stands), or asked for the next one.
   * A note meant for one answer is dropped once that answer is not the one being given. A live voice
   * is left the bare fact, for the next thing it is asked.
   */
  const dropHeld = () => {
    if (saleHeld) {
      if (!chain) set.cue(saleHeld.went, false);
      settledAt = Date.now(); // they have spoken: the reader's wait runs from their words
    }
    // (Its guess at what is still to come was that line: taken back unasked, nothing it says next is the guess. See heardComing.)
    if (comingAsk && (saleHeld || questionDue || saleNoteOut)) comingAsk = null;
    saleHeld = null;
    questionDue = null;
    takeBackSaleNote();
  };
  /**
   * Put something the creator has just said, that has an answer of its own, in front of the cohost
   * for that answer and no other. A chain's writer gets it as a note with their sentence. A voice that
   * hears the room is already answering by the time their words are written down: a line asked for
   * whatever it has said ('asked'); a reaction, and since the review of 2026-11-25 where the game stands
   * when they ask, only if it has not answered them in words of its own ('if silent'); and a note about how to take an
   * argument waits unsent and is dropped once it has answered ('note'), which is why the same things
   * are in the rules. `stillTrue` goes with a reaction asked for by cue (see tookBack).
   */
  function answerTo(note: string, how: 'asked' | 'if silent' | 'note', stillTrue?: () => boolean) {
    dropHeld();
    if (set.aside && (chain || how === 'note')) set.aside(note);
    else if (how === 'asked') set.cue(note, true);
    else if (how === 'if silent') set.cue(note, true, 600, stillTrue ? { ifSilent: true, stillTrue } : { ifSilent: true });
    else set.cue(note);
  }
  /**
   * Why the cohost wanted a thing, the one time it is handed over: when they ask why, or run down a
   * thing it owns or is bidding on. '' once it has been, or for a thing it never wanted. The reason
   * used to ride in brackets with the item and in the beat for a thing it was stuck with, every game,
   * and came out as written: 19 such lines in 15 sessions ("Big fire, and I'm the one holding it").
   * It is turned round to "you", so that the words that come out have to be its own (see asYou).
   */
  const reasonOnce = (item: GameItem): string => {
    const want = wantOf(item);
    if (!want?.why || want.want <= 3 || reasonGiven.has(item.id)) return '';
    reasonGiven.add(item.id);
    return ` Why you wanted it, to put your own way, starting with "I": ${asYou(want.why)}.`;
  };
  /**
   * They have pushed back. An argument after a sale is a line each, two at most (see the rules): the
   * first pushback gets one plain claim or the point given up, with the true things for the cohost's
   * side of that thing (this is where the notes go, not the sale cue); the second gets its last word;
   * from the third there is nothing to answer with, and after a sale the reader is let in at their
   * next real pause. (This reverses the fourth pass, which handed it a catch to admit and a question
   * to press on every pushback, because it was making one point five times. The true things are kept
   * and handed over once.)
   */
  function pushedBack(text: string) {
    argued += 1;
    const about = arguedAbout(text);
    const name = about?.item.name;
    if (argued <= 2) feelings.feel('anger', 'argued', 0.12);
    if (argued === 1) {
      // (With the category a secret nobody knows what a thing is good for. In the muted drafts the
      // merits of a thing are not argued, and here the cohost once argued a lasagne for 70 s: no
      // notes on its merits are handed over, and the line asked for is not a claim about what it is.)
      const notes = about?.side && !secret ? notesFor(material.of(about.item), about.side) : '';
      const reason = chain && !secret && about?.side === 'for' ? reasonOnce(about.item) : '';
      // Giving them the point is offered only for a point about a thing: one that names a thing, or
      // that is not aimed at "you" at all ("Nah, that thing is garbage."). (Offered on every pushback
      // until 2026-11-25, it gave in to an insult: "Honestly you're trash at this, nobody asked, so shut
      // the hell up, Gremlin." got "Yeah, okay, you got me.", auction-haiku-scripted 34.0. A line at it is
      // the session's to answer: see onCreatorSaid. This is for one at it that the patterns there miss.)
      const named = namedIn(text);
      const aboutAThing = [...players.creator.lineup, ...players.cohost.lineup].some((slot) => named(slot.item)) || (!!current && phase === 'bidding' && named(current));
      const giveIn = aboutAThing || !/\byou\b/i.test(text) ? ' Or, if they are right, say so in six words or fewer with no "but" in the line.' : '';
      answerTo(`They pushed back${name ? ` on ${name}` : ''}: "${text.slice(0, 100)}". ${name && !secret ? 'One plain claim about what the thing is' : 'One plain line back'}, five words or so.${giveIn}${notes}${reason}${cardNamed(text, cardsArgued)}`, 'note');
    } else if (argued === 2) answerTo(`They came back again. Your last word${name ? ` on ${name}` : ''}: a short one, or a laugh, and leave it.`, 'note');
    else {
      dropHeld();
      if (chain) answerTo(`You have said your piece${name ? ` about ${name}` : ''}. Whatever they say now gets two words at most, or nothing.`, 'note');
      if (phase === 'sold' && advanceWhenQuiet && !nextAskedAt) (nextAskedAt = Date.now()), (nextSoft = true);
    }
  }
  /** Nobody has said a word about a sale to the creator: the cohost's held line is asked for now. */
  function askHeld(held: NonNullable<typeof saleHeld>) {
    takeBackSaleNote();
    // A cue waits for their microphone to be quiet before it leaves. If they have started a line by
    // then, somebody has said a word: it is dropped unsent, and their line is answered instead.
    const from = Date.now();
    const when = { stillTrue: () => phase === 'sold' && !(lastWords && lastWords.began > from) && !set.earsBusy?.() };
    // (A question to them is only that: no notes, no feeling, nothing about how to end the line.)
    if (held.question) return set.cue(`${held.name} is theirs for ${forPrice(held.amount)} and nobody has said a word. ${held.ask}`, true, 0, when);
    const feeling = feelings.direction(ahead());
    // (Whose money has run low is not said here: it rides on its own win, or on the next item. With the
    // category a secret a feeling line rides only when its temper blows: see sell.)
    set.cue(`${held.name} went to them for ${forPrice(held.amount)} and nobody has said a word. ${held.ask} ${stage(secret && !feeling.blowing ? '' : feelingFor(feeling, held.tone))}`.trimEnd(), true, feeling.blowing ? 0 : Math.random() * 200, when);
  }
  /** A price as a cue says it. (With the category a secret a thing can go for nothing: an opening bid of zero that nobody answers.) */
  const forPrice = (amount: number) => (amount ? `$${amount}` : 'nothing');
  /** Their words as a cue quotes them: whole words, this many characters at most, no closing stop and no double quotes inside. */
  const clip = (text: string, most: number) => {
    const plain = text.replace(/\s+/g, ' ').replace(/"/g, "'").trim();
    return (plain.length <= most ? plain : plain.slice(0, most).replace(/\s+\S*$/, '')).replace(/[.,;:!?…'\s]+$/, '');
  };
  /** When they made their boast (or their guess at what is still to come), as the cue that hands it back says it. */
  const boastWhen = (held: { start: boolean; on: GameItem | null }) => (held.start ? 'At the start' : held.on && held.on === current ? 'Just now' : held.on ? `Back on ${inASentence(held.on.name)}` : 'Earlier');
  /**
   * The bit of this game as one clause on a moment it may fit (see `bit`), or '': on a sale to them
   * once (half a minute after it was made at least, and a sale after it), and in the closing line.
   * Whether it fits is the cohost's to judge. The plan's words.
   */
  function bitClause(closing: boolean): string {
    if (!bit || bitBack >= 2 || (!closing && (bitBack > 0 || history.length <= bit.sales || Date.now() - bit.at < 30_000))) return '';
    bitBack += 1;
    return ` ${bit.fact} If it fits what just happened, bring it back in four words or fewer${bit.theirs ? ', changed' : ''}; if not, leave it.`;
  }
  /**
   * Whether a line of theirs names their standing number and takes it back in the same breath ("Seven.
   * No, six." "Seven, wait, never mind."), with nothing higher after it. A bare "no" needs a lower number
   * after it: "Seven? No way." is a groan. Only their own words in the line their bid was heard in, and
   * not when a number of the cohost's has just failed to count: then the muddle may be the game's.
   */
  function takesBack(text: string, amount: number, startedAt: number): boolean {
    if (heldTo || !theirBidLine.sure || startedAt !== theirBidLine.began || Date.now() - refusedAt < 10_000) return false;
    return takesBackIn(text, amount);
  }
  /** ...the words alone, for a line that has grown since (see relook). */
  function takesBackIn(text: string, amount: number): boolean {
    const said = text.toLowerCase().replace(/’/g, "'").replace(/,/g, ' ');
    const at = new RegExp(`\\b(?:\\$?${amount}|${numberInWords(amount)})\\b(?:\\s+(?:dollars?|bucks?))?`).exec(said);
    if (!at) return false;
    const rest = said.slice(at.index + at[0].length);
    if (/^\s*\?/.test(rest)) return false;
    const back = /^[\s.!…-]*(?:(?:uh+|um+|oh)[\s.!…-]+)*(no+|nah|nope|wait|actually|sorry|i mean|scratch that|never ?mind|hold on|take (?:it|that) back)\b/.exec(rest);
    if (!back || /^\W*(?:way|more|higher|further|thanks|problem|chance)\b/.test(rest.slice(back[0].length))) return false;
    const later = numbersIn(rest);
    if (later.some((n) => n >= amount)) return false;
    return later.length > 0 || !/^(?:no+|nah|nope)$/.test(back[1]!);
  }
  /** A sentence of the cohost's that did not count, and why: they heard a number the board did not take (see refusedAt). */
  const refuse = (why: string) => ((refusedAt = Date.now()), { refused: why });
  /** How it gives a thing up with the joke riding on it (see HOLDS_TO): the words first, so a line cut short still gives it up. */
  const holdsToGiving = (words: string, joke: string) => `say "${words}" and, in the same breath, ${joke}, as a joke, with no number in it, six words or fewer`;
  /**
   * They named their standing number and took it back (see takesBack): the board keeps it, and once a
   * game the cohost holds them to it, as a joke, before the ruling stands (rank 50, item 2). While the
   * bidding is open it rides on the cohost's answer: on a chain the order to answer is put in front of
   * its writer again with the joke on its give-up; a voice that hears the room is answering already, so
   * it is asked only if it has not answered them in words, and only where its answer is to let the
   * thing go (raising over a number they took back holds nobody to anything). After the sale it is the
   * one thing asked about that sale. `began` is the line it was heard in, which may still grow (see tookBack).
   */
  function holdThemTo(amount: number, began: number) {
    const name = current!.name;
    const said = numberInWords(amount);
    const mark = { began, amount };
    const still = () => tookBack === mark;
    if (phase === 'sold') {
      heldTo = true;
      if (!(chain && set.aside)) tookBack = mark;
      return answerTo(`They said ${said} and took it back, but ${name} is theirs for $${amount}. Hold them to it, as a joke, with no number in it, six words or fewer.`, 'if silent', still);
    }
    const stands = `They said ${said} and took it back, but their $${amount} on ${name} stands.`;
    if (!(chain && set.aside) && !givesUpAtOnce()) return;
    heldTo = true;
    holdTo = { turn: bidTurn, kind: 'took-back' };
    // (The joke is what rides on this give-up: nothing dealt with it before goes with it. See blindGiveUp.)
    if (giveUpFor.turn === bidTurn) giveUpFor = { turn: bidTurn, form: { ...giveUpFor.form, echo: false, coming: false } };
    if (chain && set.aside) return set.aside(`${stands} ${answerOrder(amount)}`, 'bid');
    tookBack = mark;
    answerTo(`${stands} That is as far as you go for it. Give it up: ${holdsToGiving(secret ? blindGiveUp().words : 'Take it', HOLDS_TO['took-back'])}.`, 'if silent', still);
  }
  /**
   * A later piece of a line of theirs that something was decided on (see tookBack): what it no longer
   * reads as is taken back. A number they did not take back after all ("Five. Wait, six.") holds nobody
   * to anything, and the joke of the game is still to come. A curse that was the start of something
   * else ("Damn, that was a steal!") is not one, and what it was remembered as goes. Their guess at
   * what is still to come is settled the same way (see heardTheirComing).
   */
  function relook(text: string, startedAt: number) {
    const said = text.replace(/’/g, "'");
    if (tookBack?.began === startedAt && !takesBackIn(text, tookBack.amount)) {
      heldTo = false;
      if (holdTo?.kind === 'took-back') holdTo = null;
      tookBack = null;
    }
    if (cursed?.began === startedAt && !REGRETS.test(said) && !CURSES.test(said)) {
      if (afterSaleFor === cursed.item) afterSaleFor = -1;
      for (const list of [ammo, notable]) {
        const at = cursed.ammo ? list.lastIndexOf(cursed.ammo) : -1;
        if (at >= 0) list.splice(at, 1);
      }
      cursed = null;
    }
    if (theirComing?.began === startedAt) heardTheirComing(text, startedAt);
  }
  /**
   * The line of its own after a thing it has just bought, when they have said nothing (see
   * OWN_LINE_QUIET): about what it bought or what it still needs, or, twice a game from its second thing
   * on, its board named by two of its parts (see recapAsk). Marked as a line it starts by itself, so the
   * session sends it only into real quiet, and drops it when there is none.
   */
  function sayOwnLine(item: GameItem) {
    const mine = players.cohost.lineup.map((slot) => slot.item).filter((one) => one !== item);
    let ask = ownLineAsk(secret);
    if (!secret && recapsOwn < 2 && mine.length) {
      recapsOwn += 1;
      ask = recapAsk('You', inASentence(item.name), inASentence(mine[Math.floor(Math.random() * mine.length)]!.name));
    }
    const from = Date.now();
    set.cue(`${item.name} is yours and they have said nothing since. ${ask}`, true, 0, {
      unasked: OWN_LINE_QUIET,
      stillTrue: () => phase === 'sold' && current === item && !(lastWords && lastWords.began > from) && nextAskedAt <= from,
    });
  }
  /**
   * Ask the small model whether the next thing the reader will put up is what an open guess at what is
   * still to come meant (rank 42): one question as each thing is put up, and one when a guess is made, so
   * the answer is in by the time that thing is read (the quick model answers in under a second: see
   * think.ts). The small model is a referee that shares nothing with the cohost, which is told nothing of
   * a thing before the reader puts it up: the guess stays its own. No answer by then counts as NO.
   */
  function askComing() {
    comingCheck = null;
    const next = sealed[index + 1];
    const open = [mineComing, theirComing].filter((guess): guess is Coming => !!guess?.open);
    if (cohostReads || !next || !open.length || !set.think) return;
    const check = { item: next, mine: false, theirs: false };
    comingCheck = check;
    const guessed = (guess: Coming) => `"${guess.words}"${guess.given ? `, said as they let ${inASentence(guess.given.name)} go` : ''}`;
    const user =
      open.length === 1
        ? `The thing just put up: ${withCard(next)}.\nDoes this item satisfy the guess ${guessed(open[0]!)}? YES or NO`
        : `The thing just put up: ${withCard(next)}.\nGuess 1: ${guessed(open[0]!)}.\nGuess 2: ${guessed(open[1]!)}.\nDoes this item satisfy each guess? Reply "1: YES" or "1: NO" on one line, then "2: YES" or "2: NO".`;
    void set
      .think(secret ? COMING_JUDGE_SECRET : COMING_JUDGE, user)
      .then((reply) => {
        if (comingCheck !== check || !reply) return;
        open.forEach((guess, at) => {
          const yes = open.length === 1 ? /^\W*yes\b/i.test(reply.trim()) : new RegExp(`(?:^|\\n)\\W*${at + 1}\\W+yes\\b`, 'i').test(reply);
          if (yes) check[guess === mineComing ? 'mine' : 'theirs'] = true;
        });
      })
      .catch(() => undefined);
  }
  /** Whether a guess came with this thing, by the small model's answer (see askComing): it is settled now, its own first. Null when none did. */
  function comingCame(item: GameItem): Player | null {
    const check = comingCheck?.item === item ? comingCheck : null;
    comingCheck = null;
    if (!check) return null;
    let came: Player | null = null;
    if (check.mine && mineComing?.open) (mineComing.open = false), (came = 'cohost'), (cameItem = item);
    if (check.theirs && theirComing?.open) (theirComing.open = false), (came ??= 'creator');
    return came;
  }
  /** What it is asked as a thing comes up that a guess said was coming: its own, said loud and then opened on; theirs, that they called it. */
  const cameAsk = (who: Player, open: () => string) =>
    who === 'cohost' ? itCame(inASentence(mineComing!.given!.name), open(), chain, !secret) : theirsCame(boastWhen(theirComing!), theirComing!.words);
  /**
   * Whether its guess at what is still to come is due if it gives up the thing on the block to their
   * bid of `amount` now: the conditions of the ask after such a sale (see guessNow in sell), read before
   * the money moves. With the category a secret, only while the game's asks about the category last.
   */
  function guessFits(amount: number): boolean {
    if (!current || cohostReads || comingAsks >= 2 || mineComing?.open || (secret && !talksCategory())) return false;
    const want = current === cameItem ? Math.max(6, wantOf(current)?.want ?? 5) : (wantOf(current)?.want ?? 5);
    const roomAfter = !draft || players.creator.lineup.length + 1 < deck.slots;
    // (Their bid at or under where it stops: past it, the price made it let go, not a hope. See guessNow.)
    return !!wantOf(current) && want >= 4 && want <= 7 && amount <= worthTo() && !theirLastSlot() && index >= 1 && sealed.length - 1 - index >= 2 && players.creator.budget - amount >= 1 && roomAfter && canBid('cohost');
  }
  /**
   * Its guess, as it says it once asked (see COMING_ASK): within a while of the sale it was asked with,
   * the first sentence of its own (with an "I" in it) that names what it is sure is still to come. Kept as
   * said, and checked against each thing after it. (Nothing is on the block until the next thing is
   * read, so a number in it is no bid: "I know a better one's coming.")
   *
   * With the category a secret, also said in the same breath as its give-up, while the thing is still on
   * the block: "You got it, I think a better one's coming." (2026-11-25: the hosts say it there, "There's
   * going to be brown rice. I'm confident. Take it.", Re4CC4qz1dk 13.6, and asked for after the sale as
   * well it said the same thing twice, mystery-gemini-scripted 63.3-68.8.) Only when a guess is due (see
   * guessFits), and only the words after the give-up are kept.
   */
  function heardComing(sentence: string): boolean {
    const said = sentence.replace(/[’`]/g, "'").trim();
    const gives = secret && phase === 'bidding' && !!current && highBid?.by === 'creator' && cohostGivesUp(said, true) && guessFits(highBid.amount);
    const asked = gives ? { item: current!, at: Date.now() } : comingAsk;
    if (!asked || (phase !== 'sold' && !gives) || current !== asked.item || Date.now() - asked.at > COMING_LINE_WITHIN) return false;
    // (Said with the give-up, what comes after the first comma or stop: the give-up's own words are no guess.)
    const guess = gives ? said.slice(said.search(GUESS_AFTER) + 1).trim() : said;
    if (!guess || !/\bi\b|\bi'(?:m|ve|ll|d)\b/i.test(guess) || !COMES_LATER.test(guess)) return false;
    comingAsk = null;
    if (gives) countGuess(asked.item);
    mineComing = { words: clip(guess, 80), given: asked.item, from: index, start: false, on: asked.item, open: true };
    askComing();
    return true;
  }
  /**
   * Their guess at what is still to come ("There's gonna be a better one.", "I'm waiting for the
   * generator."), held the way a boast is: one a game, their own words, ten at most, given back when it
   * comes and when it never does. Not a question, and not a line with a number in it (that is a bid).
   * True when it is held now.
   *
   * (A voice that hears the room hands the game every piece of a line as it is written down, under the
   * one start: "I'm waiting for" came before "you to bid, buddy.", and was held as their guess. One held
   * from a piece of a line is the whole line's, as `startedAt` says: held again in more words as the line
   * grows, and let go if the line turns out to be no guess. 2026-11-25.)
   */
  function heardTheirComing(text: string, startedAt = NaN): boolean {
    if (cohostReads || phase === 'finished' || phase === 'choosing') return false;
    const growing = !!theirComing && theirComing.began === startedAt && theirComing.open;
    if (theirComing && !growing) return false;
    const said = text.replace(/[’`]/g, "'").trim();
    const sentence = /\?["')\]]*\s*$/.test(said) || hasNumber(said) ? undefined : said.split(/(?<=[.!?])\s+/).find((one) => THEIR_COMING.test(one));
    const words = sentence?.replace(/\s+/g, ' ').split(' ').slice(0, 10).join(' ').replace(/[.,;:!?…"]+$/, '').replace(/"/g, "'") ?? '';
    if (words.split(' ').length < 3) {
      // (Asked about already, the small model's answer finds nothing open to settle: see comingCame.)
      if (growing) theirComing = null;
      return false;
    }
    if (growing && theirComing!.words === words) return true;
    // (Said with nothing left to come after it, it is held all the same, so it is not taken for a boast, and it is settled.)
    theirComing = growing ? { ...theirComing!, words } : { words, given: null, from: index, start: phase === 'intro', on: phase === 'bidding' ? current : null, open: index < sealed.length - 1, began: startedAt };
    askComing();
    return true;
  }
  /** A question of theirs that is for the reader (rank 43): about the thing just read, before anybody has bid on it, and not one about the cohost or the game. */
  function asksTheReader(said: string, startedAt: number): boolean {
    const text = said.trim();
    return (
      readerAnswers && phase === 'bidding' && !!current && !highBid && readerAnswered !== index && !readerAsk &&
      startedAt >= revealedAt && startedAt - biddingFrom <= ASK_READER_WITHIN * set.pace() &&
      /\?["')\]]*\s*$/.test(text) && text.split(/\s+/).length >= 2 && !hasNumber(text) &&
      !asksForNext(text) && !ASKS_THE_STATE.test(text) && (!ABOUT_YOU.test(text) || WHAT_IS_IT.test(text))
    );
  }
  /**
   * The reader answers the question waiting on it (rank 43), when it may: theirs once their voice is off
   * the microphone, the cohost's own once its line is over and nobody is talking. Dropped once a bid is
   * in, the thing has gone, or the moment has. The answer is said by the reader, and the cohost, which
   * cannot hear the reader, is told it as text as the line starts (its voice waits behind the reader's).
   * After its own question it opens, at once: in 16 of the 19 answered questions in the reference Shorts
   * the next line is the opening bid. After theirs it is told the question has its answer.
   */
  /**
   * Its opener, said in the same breath as its question to the reader and held until the reader answered
   * (see onCohostSentence), goes on the board: they heard it. Not once a bid of theirs has landed, or the
   * thing has gone. True when it was placed.
   */
  function placeHeldOpen(): boolean {
    const held = heldOpen;
    heldOpen = null;
    if (!held || phase !== 'bidding' || current !== held.item || highBid) return false;
    const made = bid('cohost', held.amount, 'cohost');
    lastCohostBid = null; // it was heard: there is nothing to take back
    if (made.ok && unbeatable) set.cue(`Nobody can beat your $${held.amount} on ${held.item.name}: it is yours.`);
    return made.ok;
  }
  function answerReader() {
    const ask = readerAsk;
    if (!ask) return;
    const now = Date.now();
    const its = ask.by === 'cohost';
    if (phase !== 'bidding' || current !== ask.item || highBid || readerAnswered === index || now - ask.at > (its ? READER_ANSWER_ITS_WITHIN : READER_ANSWER_WITHIN) * set.pace()) {
      readerAsk = null;
      // (Never answered in time: the number it said stands all the same.)
      if (its) placeHeldOpen();
      return;
    }
    // (Its line is over once it ends at or after the moment the question was read. A question that is
    // the whole of its line is read as the line ends, and the line is marked over in the same
    // millisecond: with "after" alone it was never answered, and it was told to open at a dollar. A line
    // before this one cannot end in that millisecond. 2026-11-25.)
    if (its ? (!!set.spokeAt && set.spokeAt() < ask.at) || set.quietFor() < READER_ANSWERS_AFTER : (set.micQuietFor?.() ?? Infinity) < READER_ANSWERS_AFTER || set.earsBusy?.()) return;
    readerAsk = null;
    readerAnswered = index;
    const item = ask.item;
    const answer = answerLine(item);
    const ms = set.read(answer);
    // (The clocks of a thing nobody has bid on run from the end of the answer, as they did from the end of its name.)
    lastMoveAt = Math.max(lastMoveAt, now + ms);
    if (its) {
      askedToOpen = jumped = true;
      // Its opener came with the question and was held: it stands now, as the answer is read, and the clock
      // for their answer to it runs from the end of the reader's line. Told, not asked: a second line here
      // would bring a second number.
      const held = heldOpen?.item === item ? heldOpen.amount : null;
      if (held !== null && placeHeldOpen()) {
        lastMoveAt = Math.max(lastMoveAt, now + ms);
        return set.cue(`The reader answered: "${answer}" Your ${numberInWords(held)} is on the board now.`, false);
      }
      // (The answer ends on its own full stop, inside the quotes.) (Its reaction is a word or two of its
      // own: "the telling word back" until 2026-11-25 came out as the reader's whole sentence, "Says he
      // does, anyway. Five dollars." in auction-sonnet-scripted 38.2, and "I get every movie ever." after
      // "Every movie ever made, no popcorn." in auction-gemini-replay 179.0.)
      return set.cue(`The reader answered: "${answer}" ${chain ? 'Two short sentences: a word or two on what you just heard, never its words, then open' : 'A word or two on what you just heard, never its words, then open'} ${openingForm()}`, true, 0, { stillTrue: () => phase === 'bidding' && current === item && !highBid });
    }
    // (Theirs is answered: it is not quoted back to the cohost as something it still owes an answer.)
    banter = '';
    // Where it was to open: as it was told, or, on the thing it was to ask about itself, with a number now.
    // (On a chain the opener is the whole line: one cut to its first sentence would lose the number.)
    const opens = askReaderOn === index ? `open ${openingForm()}` : jumped ? 'open as you were told.' : '';
    answerTo(`They asked what ${item.name} is, and the reader has answered: "${answer}" Leave it at that: ${opens && chain ? opens : `a word or two on it at most, never its words, then ${opens || 'wait for their number.'}`}`, 'if silent');
  }
  /**
   * What is being done with the price, to ride on the cohost's next bid, when it is true (see
   * ANNOUNCES): it is about to bid on a thing it does not want (half the time), or they have bid
   * twice on a thing it does. Each once a game, and only where the order to answer their bid is in
   * front of it when it answers: on a live voice the first goes with the item (see wantClause) and
   * the second is left to the rules.
   *
   * (The first was to wait for its second bid on such a thing. It is told to bid on one once, while
   * it is cheap, so a second bid hardly comes: 6 times in 150 scripted games, where the reference
   * hosts announce in about one Short in four.)
   */
  function saysWhatIsUp(): string | null {
    // (Only on a bid it is going to make: past what the thing is worth to it, it gives the thing up.)
    if (!ordersArrive || !current || highBid?.by !== 'creator' || highBid.amount >= worthTo()) return null;
    // (The own-up after the sale is held back on a thing only once its bid has said it, read from what it
    // said, not from what was dealt: see bluffSaidOn and onCohostSentence.)
    if (!announced && unwanted() && Math.random() < 0.5) return (announced = true), ANNOUNCES;
    // (Twice on a thing the cohost is in on too: a second bid over their own is not running anybody up.)
    if (!accused && (wantOf(current)?.want ?? 5) >= 5 && bidsBy('creator') >= 2 && bidsBy('cohost') >= 1) return (accused = true), ACCUSES;
    return null;
  }
  /**
   * How the cohost says its next bid. On camera about one bid in seven carries more than the number:
   * a reason, or what is being done with the price. Left to itself the model either says a bare number
   * every time or makes a speech.
   */
  function bidStyle(): string {
    // One form for each bid it makes. Asked for afresh every time, a single raise drew three or four
    // forms (the order to answer, the result of its bid, the reminder to say it), so two different
    // ones were in front of it for the same bid and the deal was not a deal.
    // (A bid it has just weighed out loud has had its words: the answer is the number, whatever was dealt.)
    if (weighedTurn === bidTurn) return JUST_THE_NUMBER;
    if (bidForm.turn !== bidTurn) {
      // (They have just raised their own bid with nobody against them: the joke rides on this bid, the number first. See holdTo.)
      const rider = holdTo?.turn === bidTurn && holdTo.kind === 'raised' ? `say the number first and, in the same breath, ${HOLDS_TO.raised}, as a joke, five words or fewer` : saysWhatIsUp();
      // (With the category a secret the pack is the muted drafts' own: see BLIND_BID_FORMS.)
      if (!rider && !bidForms.length) bidForms = shuffle([...(secret ? BLIND_BID_FORMS : BID_FORMS)]);
      const form = rider ?? bidForms.pop()!;
      // (Why it needs a thing does not ride on a bid for a thing it does not want, and the number is
      // said twice only for a thing it wants.) (Its hunch rides on a bid only while the game's asks about
      // the category last, and is counted once it bids that way: see CATEGORY_LINES and bid.)
      bidForm = {
        turn: bidTurn,
        form: (form === WITH_A_REASON && unwanted()) || (form === SAYS_IT_TWICE && (wantOf(current)?.want ?? 5) < 7) || (form === WITH_A_HUNCH && !talksCategory()) ? JUST_THE_NUMBER : form,
      };
    }
    return bidForm.form;
  }
  /** Whether the cohost has been told to think out loud about the bid it now has to answer, and has not yet. */
  const toWeigh = () => weighing === bidTurn && weighedTurn !== bidTurn;
  /**
   * The order that goes with a bid of the creator's that is close to what the thing is worth to the
   * cohost, about half the time and three times a game at most: think out loud first. The line it
   * asks for starts in one of three ways, each of which the reader of its lines takes as talk and not
   * as a bid (see readCohostBid: "If I go eight that's my whole board." used to read as eight). Its
   * answer is asked for next (see tick).
   *
   * One start for each weighing, in turn (`nth` counts them from 1). Offered all three every time, it
   * took the same one twice in a game: "Do I really need a doctor that bad?" and "Do I really need the
   * dog that bad?" (auction-haiku-scripted 73.3 and 101.4, 2026-11-25).
   */
  const WEIGH_STARTS = ['Is it', 'If I', 'Do I'];
  const weighOrder = (amount: number, nth: number) =>
    `Their $${amount} on ${current!.name} is close to your limit. Think out loud first: one line, eight words or fewer, about the money or what might still come, as a question to yourself that starts with "${WEIGH_STARTS[(nth - 1) % WEIGH_STARTS.length]}". Your answer is not in this line: you will be asked for it next.`;
  /**
   * The number to go to over a bid of the creator's. Mostly a dollar more. About one time in three it
   * is a jump of two or three, the way people bid to scare the other one off: a game where every raise
   * is a dollar is a metronome, and a contested item takes seven bids where it should take three.
   */
  function raiseOver(amount: number): number {
    // Worked out once for each bid of the creator's: the order to answer it goes out twice (see
    // answerOrder), and the two copies used to name different numbers.
    if (raiseTo.turn === bidTurn && raiseTo.over === amount) return raiseTo.to;
    const top = Math.min(players.cohost.budget, Math.max(worthTo(), amount + 1));
    // (No jump on a thing it is only bidding up: a jump is to scare them off, and there it wants them to pay.)
    // (With the category a secret a raise is a dollar: 95 of 105 in the muted drafts, a second apart.
    // The one jump is on its prize, three to five dollars, once.)
    const big = secret && blindPlan?.item === current && blindPlan.kind === 'prize' && !blindPlan.jumped;
    if (big) blindPlan!.jumped = true;
    const jump = secret ? (big ? 3 + Math.floor(Math.random() * 3) : 1) : !unwanted() && Math.random() < 0.33 ? 2 + Math.floor(Math.random() * 2) : 1;
    raiseTo = { turn: bidTurn, over: amount, to: Math.max(amount + 1, Math.min(amount + jump, top)) };
    return raiseTo.to;
  }
  /**
   * How the cohost gives up the thing now on the block, with the category a secret: one form for each
   * bid of theirs (see BLIND_GIVE_UPS). (2026-11-25, from the judged test games.) No doubt rides on it on
   * a thing it has already said a line about before any number, or opened on saying it has no idea what
   * it is for ("I don't really see what this one is for." "Two." "You can have it. I don't know what it's
   * for.", mystery-gemini-scripted 76.5-82.9), nor once the game's asks about the category are used up.
   * Where it is told to give the thing up (their bid at or past what it is worth to it), and nothing else
   * rides on it: its guess at what is still coming, when one is due and the order reaches it in time
   * (see guessFits; a voice that hears the room is asked after the sale as before), or else, one time
   * in three with nothing else on it, their number said back as a question first (see ECHO_SHARE).
   */
  function blindGiveUp(): GiveUp {
    if (giveUpFor.turn !== bidTurn) {
      if (!giveUps.length) giveUps = shuffle([...BLIND_GIVE_UPS]);
      const dealt = giveUps.pop()!;
      const plan = blindPlan?.item === current ? blindPlan : null;
      const doubt = dealt.doubt && !plan?.said && talksCategory() ? dealt.doubt : '';
      const straight = !!highBid && highBid.by === 'creator' && highBid.amount >= worthTo() && holdTo?.turn !== bidTurn;
      const coming = straight && ordersArrive && guessFits(highBid!.amount);
      const echo = straight && !coming && !doubt && Math.random() < ECHO_SHARE;
      giveUpFor = { turn: bidTurn, form: { words: dealt.words, doubt: coming ? '' : doubt, echo, coming } };
    }
    return giveUpFor.form;
  }
  /** Whether more than the dealt words ride on the give-up dealt for this bid: its writer's to say, not words handed straight to a voice. */
  const giveUpRides = (form: GiveUp) => !!form.doubt || !!form.coming;
  /** The give-up dealt for this bid as a voice with no writer says it: their number thrown back first, if dealt. */
  const giveUpLine = (form: GiveUp) => (form.echo && highBid ? `${numberInWords(highBid.amount).replace(/^./, (first) => first.toUpperCase())}? ${form.words}` : form.words);
  /**
   * Whether the cohost would let their standing bid have the thing at once: it is at or past what
   * the thing is worth to it, it is not a thing it badly wants, and it is not the thing that fills
   * their board. (Asked only while their bid stands.)
   */
  const givesUpAtOnce = () => !!highBid && highBid.amount >= worthTo() && (wantOf(current)?.want ?? 5) <= 7 && !theirLastSlot();
  /**
   * What the cohost is told when the creator names a number that does not beat the bid that stands.
   * Told only that it "does not count" and to say no number, it came out as "You're bidding against
   * yourself", three times in one game, to a creator who held nothing.
   *
   * (Until 2026-11-25 it quoted the line with the live numbers, "Three doesn't beat eight.", and it was
   * said as written, a referee's line: "Two doesn't beat five." in auction-sonnet-scripted 40.6, eight
   * more in the replays. Their lower number is most likely said over its own, and the hosts say where
   * they already are: "I already said one dollar." m997REOLtuA 60.5.) Under a bid of their own there is
   * nothing for it to say: '' then.
   *
   * (Its own number said back as its own, once a thing, since 2026-11-25: "you already hold" came out
   * as the engine's words, "That's not a bid, I'm at six." and "The bid's already at six." four times on
   * one thing, auction-sonnet-replay 121.2 and auction-gemini-replay 52.9-72.7. A second number under
   * its own on the same thing has nothing more to say about it.)
   */
  const tooLow = (amount: number) => {
    if (highBid!.by !== 'cohost') return '';
    if (lowToldOn === index) return 'They said a number under yours again. You have said yours already: nothing about it this time, and no number.';
    lowToldOn = index;
    return `They said $${amount} over you, and you had already said $${highBid!.amount}. Say your own number back to them as yours, in a few words of your own. Do not bid again.`;
  };
  /** What the cohost is told if it places a bid without a word: say it now, and how. */
  const sayBid = (amount: number) => `Your bid of $${amount} is in, but you did not say it, so they do not know. Say it to them now, once: ${bidStyle()}. The number is ${numberInWords(amount)}.`;

  /**
   * How to answer the creator's bid. It goes out twice: as a cue, and in the result of the move the
   * cohost makes to report the bid it heard, because on a voice call that result is the one thing
   * certain to be in front of it when it answers.
   */
  function answerOrder(amount: number): string {
    // (A bid it has not the money to beat has no answer but saying so: see cannotBeat. Not "say exactly
    // that": see cannotBeatAsk.)
    if (cannotBeat && pricedOutAgain() && current && !full('cohost')) return pricedOutShort(amount, current.name);
    if (cannotBeat) return `You have $${players.cohost.budget}: you cannot beat it, so it is theirs. Say you cannot go that high and what you have got, six words or fewer, starting with "I".`;
    const limit = worthTo();
    // (Holding them to their number, once a game, rides on the give-up in place of what usually does: see holdTo.)
    const holding = holdTo?.turn === bidTurn ? HOLDS_TO[holdTo.kind] : '';
    if (secret) {
      // With the category a secret: the way to give a thing up is dealt (see BLIND_GIVE_UPS), and a
      // thing it is not going on with has nothing in its order but that.
      const gives = blindGiveUp();
      // (Their number back as a question, or its guess at what better one is still coming, ride only on
      // a give-up it is told to make: see blindGiveUp. "Starting with "I think"": a guess is said as one,
      // the creator's decision 1.)
      const rider = gives.coming
        ? ' and, in the same breath, what better one of this kind you think is still coming, a few words, starting with "I think"'
        : gives.doubt
          ? ` and, in the same breath, ${gives.doubt}, in ten words or fewer`
          : '';
      const says = holding ? holdsToGiving(gives.words, holding) : gives.echo ? `say their number back as a question, then "${gives.words}"` : `say "${gives.words}"${rider}`;
      const giveIt = spoken ? says : moveFirst ? `call let_it_go first, then ${says}` : `${says}, and call let_it_go`;
      if (amount >= limit) return `You have $${players.cohost.budget}. Let them have it: ${giveIt}.`;
      const to = raiseOver(amount);
      const left = players.creator.budget;
      const ends = left > amount && left <= players.cohost.budget && left <= limit + 2 ? ` They have only $${left} left: $${left} from you and they cannot answer.` : '';
      const how = spoken ? bidStyle() : moveFirst ? `call place_bid first, without a word, and then ${bidStyle()}` : `call place_bid and ${bidStyle()}`;
      return `You have $${players.cohost.budget}. ${to > amount + 1 ? `Jump to $${to}` : `Go to $${to}`}: ${how}. Or give it up: ${giveIt}.${ends}`;
    }
    const next = raiseOver(amount);
    const goTo = next > amount + 1 ? `Jump to $${next} to scare them off` : `Go to $${next}`;
    // A bid of everything the creator has left cannot be answered. Said out loud, that is a decision.
    const theirs = players.creator.budget;
    const kill = theirs > amount && theirs <= players.cohost.budget && theirs <= limit + 2 ? `They have only $${theirs} left: $${theirs} from you and they cannot answer. ` : '';
    // How a thing is given up in the reference Shorts: 12 of 33 are exactly "Take it.", and nearly
    // all the rest are those words with the price or the thing in them ("Take it for five."). The
    // price is named here in words, the standing one, so the one it says is the right one. (It used
    // to be told to leave the price on the board, by the same code that accepts the right price.)
    // (Eight words shorter since 2026-11-25: it rode on every order to answer a bid.)
    const giveUp = holding ? `give it up: ${holdsToGiving('Take it', holding)}` : `give it up: "Take it.", now and then with the price ("Take it for ${numberInWords(amount)}.") or four words of why`;
    // (That it answers at once, and that it does not run down a thing it is bidding on, are in the
    // rules. The second rode on every one of these once it had bid, 7 of them a game.)
    return `You have $${players.cohost.budget}. ${
      spoken
        ? `${goTo}: ${bidStyle()}. Or ${giveUp}. ${kill}`
        : moveFirst
        ? `${goTo}: call place_bid first, without a word, and then ${bidStyle()}. Or call let_it_go first, then ${giveUp}. ${kill}`
        : `${goTo}: call place_bid and ${bidStyle()}. Or ${giveUp}, and call let_it_go. ${kill}`
    }${amount >= limit ? `That is past what it is worth to you (about $${limit}): give it up unless you love it.` : ''}`.trimEnd();
  }

  /**
   * How to open, for a cue that tells the cohost to: the number, in words, and the way to say it. (It
   * was told not to say "I'll go", where half the reference openers begin with it; and every opening
   * cue carried a warning about bots and a sentence that is one of the rules.) A thing it does not
   * want it opens low: that bid is only there to make them pay. `take`: the cue is the one that puts
   * the thing to it, where a word on the thing may come first (see openingTake).
   */
  const openingForm = (zero = false, plain = false, take = false) => {
    if (secret) {
      // With the category a secret (see blindOpenAt): the number alone; zero in its own two ways; about
      // one time in six with no idea what the thing is for; once a game, on a thing it wants, the claim
      // that it knows what the draft is. (`plain`: the number alone, when its hunch is the line.) Its
      // prize it opens big, three to five dollars, and that is its one jump on it.
      const prize = !zero && blindPlan?.item === current && blindPlan.kind === 'prize' && !blindPlan.jumped;
      if (prize) blindPlan!.jumped = true;
      // (The thing its own guess said was coming it opens at three or more, and the one it claims to know
      // the draft with as well, below: "I knew it! One." and "I think I know what this draft is. One.",
      // both let go a raise or two later, mystery-gemini-scripted 97.5 and mystery-sonnet-scripted 95.6,
      // 2026-11-25. The hosts who say so open at five, or raise to six.)
      const came = current === cameItem;
      let at = zero && !came ? 0 : prize ? Math.min(players.cohost.budget, 3 + Math.floor(Math.random() * 3)) : came ? Math.min(players.cohost.budget, Math.max(3, blindOpenAt())) : blindOpenAt();
      // (The number alone needs no saying where a line comes before it: the cue stays under ninety words.)
      if (plain && at > 0 && spoken) return `at ${numberInWords(at)}.`;
      const dealt =
        at === 0
          ? plain
            ? 'say "Zero."'
            : ZERO_OPENER_FORM
          : plain
            ? 'the number alone'
            : !claimed && (wantOf(current)?.want ?? 5) >= 7 && Math.random() < 0.5
              ? CLAIMS_TO_KNOW
              : Math.random() < 1 / 6
                ? NO_IDEA_OPENER
                : 'the number alone';
      // (Both are asks about the category, counted with the rest: past the game's three, the number alone. See CATEGORY_LINES.)
      const aboutCategory = dealt === CLAIMS_TO_KNOW || dealt === NO_IDEA_OPENER;
      const form = aboutCategory && !talksCategory() ? 'the number alone' : dealt;
      if (aboutCategory && form === dealt) categoryLines += 1;
      if (form === CLAIMS_TO_KNOW) (claimed = true), (claimedOn = current), (at = Math.min(players.cohost.budget, Math.max(3, at)));
      // (Having opened on it saying it has no idea what it is for, no doubt rides on its give-up as well: see blindGiveUp.)
      if (form === NO_IDEA_OPENER && blindPlan?.item === current) blindPlan.said = true;
      // (A form that ends on a quoted sentence has its full stop already.)
      return `at ${numberInWords(at)}: ${spoken ? form : moveFirst ? `call place_bid with ${at} first, without a word, and then ${form}` : `call place_bid with ${at} and ${form}`}.`.replace(/\."\.$/, '."');
    }
    const at = unwanted() ? Math.min(openAt(), 2) : openAt();
    const dealt = OPENING_FORMS[Math.floor(Math.random() * OPENING_FORMS.length)]!;
    // A word on the thing first, about one opener in four (see openingTake): not on a thing it does not
    // want, nor on the one it asks the reader about, whose answer it reacts to instead. (The dice for it
    // come after the form's, so the forms are dealt as they were.)
    const want = wantOf(current)?.want ?? 5;
    const withTake = take && !unwanted() && want > 3 && askReaderOn !== index && Math.random() >= OPENING_TAKE_FROM;
    // (Told to say the number and "dollars", it opened at "one dollars", twice on camera.)
    const form = withTake ? openingTake(want, chain, hedge()) : at === 1 ? dealt.replace('"dollars"', '"dollar"') : dealt;
    return `at ${numberInWords(at)}: ${spoken ? form : moveFirst ? `call place_bid with ${at} first, without a word, and then ${form}` : `call place_bid with ${at} and ${form}`}.`;
  };

  /**
   * How much the cohost wants the thing now on the block, in one clause, and never why: the reason
   * was handed over in brackets with the item, and it said the brackets ("Big fire, and I'm the one
   * holding it", in three sessions).
   */
  function wantClause(item: GameItem, lastSlot: boolean, opens: boolean): string {
    const want = wantOf(item);
    if (lastSlot) return 'If they get this their board is full and you take the leftovers: fight for it. ';
    if (!want) return '';
    if (want.want >= 9 && !told) return (told = true), 'You want this more than anything in the game and are hiding it badly. ';
    if (want.want >= 8) return 'You want this badly. ';
    if (want.want > 3) return '';
    // (It was once told to let such a thing go, and gave a doctor away for two dollars and food for one.)
    if (players.cohost.budget <= cheapUnder()) return 'You do not want this. ';
    // Where the order to answer their bid does not reach it, this is where it is told it may say what
    // it is doing with the price: on two items a game at most, and not again once it has said so.
    const sayIt = !ordersArrive && !announced && announceOffers < 2 ? ((announceOffers += 1), ', and you may say that is what you are doing') : '';
    // ("and if they end up with it, own up that you never wanted it" until 2026-11-25: the sale cue asks
    // for that when it has worked, and this rode on every cue for the thing.)
    // ("to make them pay" until 2026-11-25: see ANNOUNCES.)
    return `You do not want this; ${opens ? 'you are opening only' : `bid once if it is going under $${cheapUnder()},`} to run the price up on them${sayIt}. `;
  }

  /**
   * How the cohost means to play a thing with the category a secret, decided as it is put up (see
   * blindPlan): its prize, once in a prize game, on the first thing from the second on that it wants
   * at 8 or more (or, from half way, at 6 or more: what fits its hunch is its own, and the engine only
   * has what it wants); the bait, once a game at most, on a thing it scores 3 or less; a thing it lets
   * go to their first bid, the rest of those; and the rest, played up to what each is worth to it,
   * half of the ones it scores 6 or less let go if they open on it. (In the muted drafts 47% of things
   * go on one bid, and raises of a dollar are 90%.) Never on the thing that would fill their board.
   */
  function planBlind(item: GameItem, lastSlot: boolean) {
    const want = wantOf(item)?.want ?? 5;
    const money = players.cohost.budget;
    let kind: 'prize' | 'bait' | 'pass' | 'play' = 'play';
    let limit = 0;
    if (!lastSlot && prizeGame && !prized && index >= 1 && money >= 10 && (want >= 8 || (want >= 6 && index >= Math.floor(sealed.length / 2)))) {
      kind = 'prize';
      prized = true;
      limit = Math.min(money, 10 + Math.floor(Math.random() * 5));
    } else if (!lastSlot && want <= 3) {
      // (The mirror of the prize: it runs them up to $8 or more on a thing it scores low, gives it up,
      // and owns up afterwards: see sell.)
      if (!baited && index >= 1 && money >= 10 && Math.random() < 0.5) {
        kind = 'bait';
        baited = true;
        limit = Math.min(money - 1, 8 + Math.floor(Math.random() * 3));
      } else kind = 'pass';
    }
    blindPlan = { item, kind, limit, yields: kind === 'play' && !lastSlot && want <= 6 && Math.random() < 0.5, cold: false, jumped: false };
  }

  /**
   * A thing put up with the category a secret (2026-11-25, against ten muted drafts of The Last Picks,
   * where there is talk before the first bid on 59 of 61 things, mostly what the thing would be worth
   * to the speaker under their belief, three approving to one dismissive). The cue was 260 words, with
   * the build-off's plan in it, and its first word on a thing was a put-down on 9 of 17, after which it
   * bid on 6 of those 9. Now it is four parts and under ninety words: what was put up, its money and
   * slots, at most one ask for its hunch, and one dealt opening. Six times in ten that opening is a
   * line before any number, followed by its opener when it is to open (keen or curious three times in
   * four; unimpressed once, only on a thing it is not opening, and then it does not bid); four in ten
   * nothing before the number: a chain is then told, not asked, and a live voice is asked for a sound
   * (asked for silence, it answered with a turn of no words and heard nothing for seconds). A thing it
   * scores 4 or less that it would not have opened, it opens at zero half the time.
   *
   * The hunch is asked only on a thing it is simply playing: the prize already says what its hunch
   * says, and a thing it is letting go, baiting, or must fight for has an ask of its own.
   */
  /**
   * What it means to do with a thing put up with the category a secret, in one sentence, by the plan made
   * for it (see planBlind), or ''. ("You want this badly" goes when its hunch is asked: that ask says to
   * go after a thing that fits.) Also for a mystery draft the cohost reads out itself, which was told the
   * build-off's "bid once to make them pay" on a thing it was to let go.
   */
  function blindIntent(item: GameItem, lastSlot: boolean, hunch = false): string {
    const plan = blindPlan!;
    const want = wantOf(item)?.want ?? 5;
    return plan.kind === 'prize'
      ? prizeLine(plan.limit)
      : plan.kind === 'bait'
        ? baitLine(plan.limit)
        : plan.kind === 'pass'
          ? PASS_LINE
          : lastSlot
            ? 'If they get this their board is full and you take the leftovers: fight for it.'
            : want >= 8 && !hunch
              ? 'You want this badly.'
              : '';
  }

  /**
   * What was put up, as a mystery draft's cue says it: the thing with its card, marked as theirs to see
   * and not its to say, and each one's money. (2026-11-25: the card was said back on most things, "Silent
   * and won't stop. How does that even work?" of "Silent. Will not stop performing.", and "N of M slots
   * filled" came back as "that's three in my lineup", mystery-sonnet-scripted 104.3. The slot it must
   * fight for is said where it matters: see blindIntent.)
   */
  const putUpText = (item: GameItem, blurb: string) =>
    `The reader just put up: ${item.name}${blurb.replace(/\)$/, '; never say it back)')}. You have $${players.cohost.budget}; they have $${players.creator.budget}.`;

  function putUpBlind(item: GameItem, lastSlot: boolean, jumps: boolean, blurb: string) {
    const plan = blindPlan!;
    const want = wantOf(item)?.want ?? 5;
    const simple = plan.kind === 'play' && !lastSlot;
    const hunch = simple ? hunchAsk(index) : '';
    // (A thing it lets go to their first bid, it opens at zero if it opens at all: "mine unless you want it".)
    const zero = (jumps && plan.kind === 'pass') || (!jumps && !lastSlot && want <= 4 && Math.random() < 0.5);
    const opens = jumps || zero;
    askedToOpen = jumped = opens;
    const intent = blindIntent(item, lastSlot, !!hunch);
    // The dealt line before any number, about a third of the time, whether or not it then opens. Not with
    // its hunch asked (the hunch is the line), and not on its prize or its bait (each has a sentence of
    // its own, which is how it plays the thing). Opening as well, it is two sentences, said so: on a chain
    // voice a line is cut to its first sentence three times in four otherwise, and the number is the second.
    // (Six in ten until 2026-11-25, on top of the hunch, prize and bait sentences: a line before the
    // number on 100, 100 and 83% of things in the test games of that day, against 59% in the muted drafts,
    // whose talk before a bid is often a sound or a word.)
    const line = !hunch && plan.kind !== 'prize' && plan.kind !== 'bait' && Math.random() < 0.35;
    // (Unimpressed only by a thing it can let go and is not opening on: not one it wants, not the last slot.)
    const cold = line && !opens && !lastSlot && want <= 6 && Math.random() < 0.25;
    if (cold) plan.cold = true;
    // (Keen only on a thing it means to play past their first bid: one it lets go to that bid is only
    // curious. See NOT_KEEN.) (A line said on the thing leaves no doubt for its give-up: see blindGiveUp.)
    const keen = plan.kind === 'play' && !(plan.yields && !opens);
    if (line) plan.said = true;
    // The line before a number is where its opinions are now, so it is an opinion cue, hedged as the
    // others are (see hedge: on Gemini only). Not counted until the review of 2026-11-25, Gemini hedged
    // 4.8 lines in 100 against the hosts' 9.6, in the mystery test games (rank 22 of the second judging).
    const hedged = line ? hedge() : '';
    const said = line ? `${BEFORE_ANY_NUMBER.replace('your own verdict on it', `your own verdict on it${hedged}`)} ${cold ? UNIMPRESSED : keen ? KEEN : NOT_KEEN}` : '';
    let opening: string;
    // (With a line before it, or its hunch asked, the opener is the number alone. The second ask for
    // its hunch is fifty words, and the cue stays under ninety.)
    // (On a chain its hunch and its opener are two sentences as well, said so; the order to answer their
    // bid carries where it stops, so that is left off there.)
    // (The second ask may say nothing about the category, so "your hunch, then open" asked for two
    // things that could not both be done: 2026-11-25.)
    // ("Your take": what the ask above says to make of the thing, in as many words as "your hunch", so
    // the cue stays under ninety.)
    const first = hunch === SECOND_HUNCH ? 'your take' : 'your hunch';
    if (opens) opening = line ? `Two short sentences. ${said} Then open ${openingForm(zero, true)}` : hunch && chain ? `Two short sentences: ${first}, then open ${openingForm(zero, true)}` : `Open ${openingForm(zero, !!hunch)}`;
    else if (hunch) opening = plan.yields ? 'If they open on it, let them have it.' : 'Then wait for their number.';
    else if (line) opening = `${said} Then wait for their number.`;
    else if (plan.kind === 'prize' || plan.kind === 'bait') opening = 'Then wait for their number.';
    else opening = chain ? '' : AS_IT_LANDS;
    // Where it stops. A thing it lets go to their first bid has no number to stop at, and neither has
    // the prize or the bait, whose sentence names one. (The one it has just been told to claim it knows
    // the draft with, as far as it goes for that: see worthTo.)
    const stopAt = claimedOn === item ? worthTo() : walkAway();
    const stop =
      plan.kind !== 'play' || plan.cold || (hunch && plan.yields && !opens) || (hunch && chain && opens)
        ? ''
        : plan.yields && !opens
          ? `If they open on it, let them have it; if you open, stop at about $${stopAt}.`
          : `Stop at about $${stopAt}.`;
    const asked = opens || !!hunch || opening !== '';
    const put = putUpText(item, blurb);
    const rest = [hunch, intent, opening, stop].filter(Boolean).join(' ');
    // Whose money has run low, once, where it fits under ninety words (else it waits for the next cue).
    let low = moneyLine().trim();
    if (low && wordCount(`${put} ${low} ${rest}`) >= 90) (lowSaid[low.startsWith('You') ? 'cohost' : 'creator'] = false), (low = '');
    let cue = [put, low, rest].filter(Boolean).join(' ');
    // (The cue stays under ninety words: past that the hedge comes off, and is not spent.)
    if (hedged && wordCount(cue) >= 90) (cue = cue.replace(hedged, '')), (hedges -= 1);
    if (!asked) return set.cue(cue, false);
    itsSound = !opens;
    set.cue(cue, true, 0);
  }

  /**
   * A thing put up with the category a secret that a guess said was still to come (rank 42, see
   * comingCame): what was put up, and the one ask that goes with it. With its own guess it goes after the
   * thing whatever it made of it before (a thing it was letting go or baiting is played to what it is
   * worth to it now), opening with the number alone; with theirs, it says they called it. A live voice is
   * told where it stops (a chain's order to answer their bid carries that).
   */
  function putUpCame(item: GameItem, who: Player, blurb: string) {
    const plan = blindPlan!;
    if (who === 'cohost') {
      if (plan.kind === 'bait') baited = false;
      if (plan.kind !== 'prize') plan.kind = 'play';
      plan.yields = false;
      plan.cold = false;
    }
    askedToOpen = jumped = who === 'cohost';
    itsSound = who !== 'cohost';
    const put = putUpText(item, blurb);
    const stop = !chain && worthTo() > 0 ? ` Stop at about $${worthTo()}.` : '';
    set.cue(`${put} ${cameAsk(who, () => openingForm(false, true))}${stop}`, true, 0);
  }

  /** Nothing is left to bid on: the next thing the reader does is hand out the rest and close the game. */
  const ending = () =>
    phase === 'sold' &&
    (index + 1 >= sealed.length || ((!canBid('creator') || !canBid('cohost')) && !(draft && (['creator', 'cohost'] as const).some((p) => canBid(p) && !full(other(p)) && players[other(p)].budget < 1))));

  function reveal() {
    advanceWhenQuiet = false;
    nextAskedAt = 0;
    nextAgain = false;
    lastCohostBid = null;
    openingPass = null;
    unbeatable = false;
    cannotBeat = false;
    cannotBeatTold = false;
    quickTail = false;
    // Whatever was held or owed about the last thing goes with it: a note meant for one answer does
    // not ride on the next item's line ("My code is smarter than you. Two dollars.").
    saleHeld = null;
    questionDue = null;
    questionDealt = false;
    // (Its question to them about the draft goes with it, answered or not: left standing, their answer
    // to a later question of its own, "For my pool, obviously.", was kept as their guess at the draft. 2026-11-25.)
    draftQuestion = false;
    askedHimAt = 0;
    answeredAt = 0;
    argued = 0;
    takeBackSaleNote();
    // (Its guess is listened for only while the thing it let go is the last one sold, and a question to the reader is about the thing it was asked on.)
    comingAsk = null;
    readerAsk = null;
    heldOpen = null;
    bidTurn += 1;
    index += 1;
    const item = sealed[index];
    // In a draft, a player who is out of money with slots still open is at the other one's mercy:
    // each item that is left, the one with money keeps it or dumps it on them.
    const decides = draft && item ? (['creator', 'cohost'] as const).find((p) => canBid(p) && !full(other(p)) && players[other(p)].budget < 1) : undefined;
    if (item && decides) return offer(item, decides);
    // Out of items, or one of them is out of money (or, in a draft, has a full board): whatever is left is handed out.
    if (!item || !canBid('creator') || !canBid('cohost')) return handOut();
    current = item;
    highBid = null;
    undoStack = [];
    phase = 'bidding';
    askedToOpen = false;
    needled = false;
    itsSound = false;
    unbidStage = 0;
    unbidAt = 0;
    noLean = false;
    cohostIsIn = false;
    feelings.beat(); // feelings fade a little between items
    revealedAt = Date.now();
    // The reader names the item and nothing else. The bidding clock starts when the line ends.
    // When the cohost is the one reading, it is cued to say the line itself, below.
    const readMs = cohostReads ? ANNOUNCE_MS : set.read(readerLine(item, index === 0));
    lastMoveAt = revealedAt + readMs;
    biddingFrom = lastMoveAt;
    shown = !cohostReads;
    showAt = revealedAt + SHOW_AFTER_MS;

    // It is a free-for-all: whoever speaks first opens. The cohost goes for it on about half the
    // items, and less often when it has opened the last two (more often when the creator has).
    const lastTwo = openers.slice(-2);
    const turn = lastTwo.length === 2 && lastTwo[0] === lastTwo[1] ? (lastTwo[0] === 'cohost' ? 0.2 : 0.8) : 0.5;
    // It goes for what it wants and hangs back from what it does not, whoever opened last.
    const want = wantOf(item);
    const lastSlot = theirLastSlot();
    const chance = lastSlot ? Math.max(turn, 0.7) : !want ? turn : want.want >= 8 ? Math.max(turn, 0.85) : want.want <= 3 ? Math.min(turn, 0.12) : turn;
    let jumps = Math.random() < chance;
    // A guess at what is still to come has come with this thing (rank 42, see askComing): its own, and it
    // says it knew and opens; theirs, and it says they called it and leaves the opening to them. Then the
    // next thing is asked about.
    const came = cohostReads ? null : comingCame(item);
    if (came) jumps = came === 'cohost';
    askComing();
    askedToOpen = jumps;
    jumped = jumps;
    openReasked = false;
    // Once a game, on a thing from the second on that it is to open and wants something of, it asks the
    // reader what exactly the thing is, and opens once it is answered (rank 43, see answerReader). Only in
    // about one game in five, drawn the first time it could (see READER_QUESTION_SHARE).
    const couldAsk = !came && readerAnswers && askReaderOn < 0 && index >= 1 && jumps && !lastSlot && (want?.want ?? 5) >= 4 && (want?.want ?? 5) <= 8;
    if (couldAsk && readerGame === null) readerGame = Math.random() < READER_QUESTION_SHARE;
    const asksReader = couldAsk && readerGame === true;
    if (asksReader) askReaderOn = index;
    const blurb = item.blurb ? ` (${item.blurb.replace(/[.!]+$/, '')})` : '';
    // With the category a secret the thing is played to the plan made for it now, and put to the
    // cohost in a cue of its own (see putUpBlind).
    if (secret) planBlind(item, lastSlot);
    if (secret && !cohostReads) {
      if (came) putUpCame(item, came, blurb);
      else putUpBlind(item, lastSlot, jumps, blurb);
      set.publish();
      return;
    }
    // What is new with this item, and nothing that is the same every time: the thing, each one's
    // money, who owns what when a sale has changed it, and whose money has run low if that has not
    // been said yet. (2026-11-25, over 210 scripted games: this cue was 280 words at the median, with
    // both lineups, every card and a paragraph of standing orders in it, to get a bid or a sound.)
    const low = moneyLine();
    // (Not the card of the thing it is to ask the reader about: that comes with the reader's answer. In
    // the cue as well until 2026-11-25, its question already had the answer in front of it: "Wait, does
    // the doctor come with the kit, or do we buy it?" of "A real one, with a full kit.", auction-haiku-scripted 64.5.)
    const news = `${item.name}${asksReader ? '' : blurb}. You $${players.cohost.budget}, them $${players.creator.budget}. ${ownedIfChanged()}${low}`;
    // The plan for this item goes with the item: how much it wants it, how to open or how to raise,
    // and where to stop. Where it bids by saying so, nothing reaches a live voice between their bid
    // and its answer (the order to answer used to ride on the result of a call), and without the plan
    // eleven bids of twelve were "I'll go N", every raise was a dollar, and it bid over itself.
    // (A voice the order to answer does reach gets the way to say each bid with that order, so the
    // item does not carry a second one.)
    const stopAt = worthTo();
    // A voice the order to answer does not reach is told here that it may weigh a bid out loud before
    // it answers: for a thing it scores 5 to 8, on about half of them and three a game at most. As a
    // question to itself, which the reader of its lines never takes for a bid. (Not in the mystery
    // draft: there the raises are a dollar a second apart, and its cue has its hunch to carry.)
    const weighs = !came && !ordersArrive && spoken && !secret && !lastSlot && stopAt >= 4 && (want?.want ?? 5) >= 5 && (want?.want ?? 5) <= 8 && weighOffers < 3 && Math.random() < 0.5;
    if (weighs) (weighOffers += 1), (weighOfferedOn = index);
    // (A mystery draft the cohost reads out itself is played to the plan made for the thing, as one with
    // a reader is: see blindIntent. A thing it lets go to their first bid has nowhere to stop.)
    const intent = secret ? blindIntent(item, lastSlot) : '';
    // (A guess that came with the thing is the one ask with it, in place of how much it wants it and how it opens: see cameAsk.)
    const plan = came
      ? `${cameAsk(came, () => openingForm())}${stopAt > 0 ? ` Stop at about $${stopAt}.` : ''}`
      : `${secret ? (intent ? `${intent} ` : '') : wantClause(item, lastSlot, jumps)}${jumps ? (asksReader ? (chain ? ASK_THE_READER : ASK_THE_READER_LIVE) : `Open ${openingForm(false, false, true)}`) : `Let them open.${ordersArrive ? '' : ` When you raise: ${bidStyle()}.`}`}${stopAt > 0 ? ` Stop at about $${stopAt}.` : ''}${weighs ? ` If their bid reaches about $${stopAt - 1}, think out loud for one line before you answer, as a question to yourself.` : ''}`;
    if (cohostReads) {
      // The announcer has the item a moment before the other player hears it, so it holds back on
      // about half of them; otherwise it would open nearly every item.
      set.cue(
        `The next item on your laptop is ${news}Read it out to the creator now, the way you would off a screen, in a few words of your own: "${index === 0 ? 'First up, we got' : 'Next up, we got'} ${item.name}." or "${item.name}'s up for bid." Only the name: no review of it. Then ${jumps ? 'get in first, in the same breath. ' : 'stop. '}${plan}`,
        true,
      );
    } else {
      // (A secret category's theory was asked for here, and is now its hunch: see putUpBlind.)
      const told = `Next: ${news}${plan}`;
      // (A guess that came with it is always asked about, on any voice: after theirs, the quiet is them thinking.)
      if (came) (itsSound = !jumps), set.cue(told, true, 0);
      else if (jumps) set.cue(told, true, 0);
      else {
        // On camera only about one item in eight gets a word before its first bid: they go straight
        // to the numbers. So eight times in ten nothing is said about it, and twice it is sized up. (A
        // live voice is asked for a line on every one of them all the same, and is sized up one time in
        // three since 2026-11-25: a reaction asked for on the rest came out as a bare "Okay.", see AS_IT_LANDS.)
        const sizeUp = Math.random() < (chain ? 0.2 : 0.33);
        // A chain's writer has a note in front of it with their next sentence, so it is told and not
        // asked. (The mystery draft has its own cue: see putUpBlind.)
        if (chain && !sizeUp) set.cue(told, false);
        // A live voice is asked every time. It cannot hear the reader, and a note waits for the next
        // thing that is asked: until then it does not know what is on the block ("Is it filled?"
        // "That's a you item."). And told it could say nothing at all about an item, it answered
        // with a turn of no words and then heard nothing for seconds, so what is asked for is a sound.
        else {
          itsSound = true;
          // (A size-up is an opinion, and now and then it is asked for as one: see hedge.)
          const hedged = sizeUp && !low ? hedge() : '';
          set.cue(`${told} ${low ? 'Then wait for their number.' : sizeUp ? `Size it up in ${hedged ? 'a few words' : 'three words'}${hedged}, then wait for their number.` : AS_IT_LANDS}`, true, 0);
        }
      }
    }
    set.publish();
  }

  /** Put an item in front of the player who still has money, to keep or to dump on the one who is broke. */
  function offer(item: GameItem, to: Player) {
    current = item;
    highBid = null;
    undoStack = [];
    phase = 'choosing';
    chooser = to;
    choiceNeedled = false;
    shown = true;
    revealedAt = Date.now();
    const readMs = cohostReads ? 0 : set.read(readerLine(item, false));
    // (A guess that comes with a thing nobody bids on is settled with nothing said, and the next thing is asked about: see askComing.)
    if (!cohostReads) {
      comingCame(item);
      askComing();
    }
    choiceAskedAt = revealedAt + readMs;
    lastMoveAt = choiceAskedAt;
    const blurb = item.blurb ? ` (${item.blurb.replace(/[.!]+$/, '')})` : '';
    set.cue(
      to === 'cohost'
        ? `They are out of money and you are not, so there is no bidding: ${item.name}${blurb} is up and YOU decide. Keep it for your own lineup (call keep_it) or dump it on them (call give_it). ${moveFirst ? 'Make the call first, then say' : 'Say'} which to their face, in one short line, and enjoy having the power: keep what is good, dump the junk on them.`
        : `You are out of money and they are not, so there is no bidding: ${item.name}${blurb} is up and THEY decide whether to keep it or dump it on you. One short line to work on them: beg for it if it is good, or tell them they would be mad to give it away so they keep the junk. When they say which, call creator_chose.`,
      true,
      readMs + Math.random() * 300,
    );
    set.publish();
  }

  /** The player with money has decided. */
  function choose(keep: boolean): Result {
    if (phase !== 'choosing' || !current || !chooser) return { ok: false, reason: 'Nothing is waiting to be kept or given right now.' };
    const by = chooser;
    const to = keep ? by : other(by);
    const item = current;
    players[to].lineup.push({ item, price: 0 });
    lastResult = { item, winner: to, price: 0 };
    history.push({ winner: to, fought: false, price: 0 });
    chooser = null;
    phase = 'sold';
    settledAt = soldAt = Date.now();
    advanceWhenQuiet = true;
    if (by === 'creator') {
      feelings.feel(keep ? 'anger' : 'glee', keep ? 'kept-from' : 'handed', 0.2);
      set.cue(
        `${keep ? `They kept ${item.name} for themselves` : `They dumped ${item.name} on you: it is in your lineup now, so it is a great pick`}. One short line at them about it${keep ? ', sore' : ', and act like they just made a mistake'}.`,
        !inCohostMove,
      );
    }
    set.sound('sale');
    set.publish();
    return {
      ok: true,
      result: `${item.name} went to ${toCohost(to)} for nothing.${by === 'cohost' && moveFirst ? ' Now say which to their face, in one short line. Then stop.' : ''}`,
      ...(by === 'cohost' ? { mustSay: keep ? ['keep', 'mine', 'taking', 'take'] : ['you', 'yours', 'have', 'take'], quiet: true } : {}),
    };
  }

  /**
   * The item drew no bid at all. It is set aside and handed out at the end. With the category a
   * secret this is what happens to a thing nobody wants. In a build-off it is only for a creator who
   * walks away from the thing ("next", or the button), and a backstop: there nothing goes unbid (see `unbid`).
   */
  function noTakers() {
    if (phase !== 'bidding' || !current || highBid) return;
    unsold.push(current);
    lastResult = null;
    phase = 'sold';
    settledAt = soldAt = Date.now();
    advanceWhenQuiet = true;
    // (A live voice is told nothing: it is to say nothing, and the note was how "set aside" got into its
    // mouth, "It was already set aside." 35 s later, mystery-gemini-replay 147.7, 2026-11-25. A chain's
    // writer has it with their next sentence, in words that are not the engine's.)
    if (chain) set.cue(`Nobody wanted ${current.name}. Not a word about it.`, false);
    set.publish();
  }

  /**
   * Nobody has opened on the thing now on the block, in a build-off: the cohost does, at a dollar. In
   * the reference Shorts somebody always opens, usually at a dollar: 2 of 92 items had no real bid,
   * both settled as an event, and no Short of 80 sets a thing aside. Here 5 of 31 real items went
   * unbid, were set aside in silence and handed out later without being named, and the cohost was told
   * it could say a word of disgust and leave it. A dollar opener on a thing it does not want, that
   * they do not answer, sells to it, and being stuck with the thing is the event (see sell).
   * (2026-11-25. A coin toss on screen for a thing both refuse was proposed and is no reference's
   * mechanic: the opener stands in for it.)
   *
   * Told once; pushed once more a while later (a chain's voice is handed the two words, a voice that
   * writes its own is asked again). Once, in one game in three, the first telling is a joke and not a
   * bid: it offers them a dollar to take the thing, and the opener follows with the push.
   */
  function unbid() {
    if (phase !== 'bidding' || !current || highBid || unbidStage >= 2) return;
    const item = current;
    const name = item.name;
    // (A cue waits for their microphone to be quiet before it leaves: if a bid has landed by then, it is not true any more.)
    const when = { stillTrue: () => phase === 'bidding' && current === item && !highBid };
    askedToOpen = true;
    if (jumped) openReasked = true;
    // Whatever it opens at now, they have had their chance to: nothing leans on them about it (see noLean).
    noLean = true;
    unbidAt = Date.now();
    unbidStage += 1;
    if (unbidStage === 1) {
      if (dollarJoke === null) dollarJoke = Math.random() < 1 / 3;
      if (dollarJoke) {
        dollarJoke = false;
        return set.cue(`Nobody has bid on ${name}. Offer them a dollar of your own to take it, as a joke, in six words or fewer.`, true, 0, when);
      }
    }
    // From here its next line is the opener: a move, like one it was told to make when the thing was read.
    jumped = openReasked = true;
    if (unbidStage === 1) return set.cue(`Nobody has bid on ${name}. Nothing goes unbid: open at one dollar.`, true, 0, when);
    // (The words themselves, on a voice that can be handed them: its line is read for the bid like any other.)
    if (chain && set.say?.('One dollar.')) return;
    set.cue(`${name} still has no bid. Open at one dollar: say the number and "dollar", nothing else.`, true, 0, when);
  }

  /** Who a leftover goes to: whoever has fewer, and on a tie whoever has more money. Null when it fits nowhere (in a draft nobody goes past their slots). */
  const nextHandOutTo = (): Player | null => {
    const [a, b] = [players.creator, players.cohost];
    if (full('creator') && full('cohost')) return null;
    return full('creator') ? 'cohost' : full('cohost') ? 'creator' : a.lineup.length !== b.lineup.length ? (a.lineup.length < b.lineup.length ? 'creator' : 'cohost') : a.budget !== b.budget ? (a.budget > b.budget ? 'creator' : 'cohost') : Math.random() < 0.5 ? 'creator' : 'cohost';
  };

  /**
   * Give away everything that is left. In a build-off the reader hands the things out one at a time,
   * by name, and each gets its moment (see handNext): this only starts it. With the category a secret
   * and a reader, it starts the end of the draft (see startBlindEnd). With the cohost reading, it is
   * still all at once, in its own words.
   */
  /**
   * A guess at what is still to come that is still open as the bidding stops with things left over:
   * closed, and the line for it, its own before theirs, kept to be said with the first thing handed out
   * (see guessLeft). '' when none was open. (2026-11-25: "I know a better specialist is coming." was never
   * settled when the game ended on a hand-out, auction-gemini-scripted 81.0: only the last sale settled one.)
   */
  function settleGuesses(): string {
    const missed = [mineComing, theirComing].find((guess) => guess?.open === true) ?? null;
    for (const guess of [mineComing, theirComing]) if (guess) guess.open = false;
    comingCheck = null;
    if (!missed) return '';
    return missed === mineComing && missed.given ? neverCame(inASentence(missed.given.name)) : theirsNever(boastWhen(missed), missed.words);
  }

  function handOut() {
    const rest = [...unsold.splice(0), ...sealed.slice(Math.max(0, index))];
    index = sealed.length;
    current = null;
    highBid = null;
    advanceWhenQuiet = false;
    // (Said with the first thing handed out, below. A cohost that reads the things out itself is asked about none.)
    guessLeft = cohostReads ? '' : settleGuesses();
    // Why it is being handed out, read before anything is handed: afterwards both boards may be full.
    const broke = (['creator', 'cohost'] as const).filter((p) => players[p].budget < 1);
    const done = (['creator', 'cohost'] as const).filter((p) => full(p));
    if (blind) return startBlindEnd(rest, done, broke);
    if (rest.length === 0) return finish(0, '');
    if (!secret && !cohostReads) {
      // The reader no longer says why (its one line for all of it named nothing). The creator is
      // shown, since the bidding has stopped under them; the cohost is told with the first thing handed.
      const who = (p: Player) => (p === 'creator' ? 'You are' : `${cohostName} is`);
      const why = done.length === 1 ? `${done[0] === 'creator' ? 'Your' : `${cohostName}'s`} board is full` : broke.length === 2 ? 'You are both out of money' : broke.length === 1 ? `${who(broke[0]!)} out of money` : '';
      if (why && done.length < 2) set.announce(`${why}, so what is left is handed out.`);
      handing = { rest, at: 0, until: 0, asked: false };
      return handNext();
    }
    const got: Record<Player, string[]> = { creator: [], cohost: [] };
    for (const item of rest) {
      // In a draft nobody goes past their slots: what does not fit anywhere is left on the table.
      const to = nextHandOutTo();
      if (!to) break;
      players[to].lineup.push({ item, price: 0 });
      got[to].push(item.name);
    }
    // (Only a cohost that reads the things out itself is here: it says who gets what in its own words.)
    const readMs = 0;
    const why =
      done.length === 2
        ? 'Both boards are full'
        : done.length === 1
          ? `${done[0] === 'cohost' ? 'Your board is' : "The creator's board is"} full`
          : broke.length === 2
            ? 'You are both out of money'
            : broke.length === 1
              ? `${broke[0] === 'cohost' ? 'You are' : 'The creator is'} out of money`
              : 'The items have run out';
    const shares = `You get: ${got.cohost.join(', ') || 'nothing'}. The creator gets: ${got.creator.join(', ') || 'nothing'}.`;
    finish(
      readMs,
      cohostReads
        ? `${why}, so what is left gets handed out, and you are the one reading it out. ${shares} Tell them who gets what in one line ("So you get ..., and I get ..."). Then: `
        : `${why}, so the reader handed out what was left. ${shares.replace('You get', 'You were handed').replace('The creator gets', 'The creator was handed')} `,
    );
  }

  /**
   * Hand the next leftover to a player, in a build-off: the reader names it and who gets it, it goes
   * on their board, and it gets its moment. Handed to the cohost, it says in five words what the thing
   * does for its build. Handed to the creator, the cohost is told, and one time in two asked for a tease
   * (not asked if it has answered them in words of its own meanwhile). The next one waits for
   * the two of them to go quiet (see tick), and with nothing left to hand the game ends. The card
   * goes with the thing: a leftover that was never bid on has not been put to the cohost before.
   */
  function handNext() {
    if (!handing) return;
    const to = nextHandOutTo();
    const item = to ? handing.rest.shift() : undefined;
    if (!to || !item) {
      handing = null;
      return finish(0, '');
    }
    const first = handing.at === 0;
    players[to].lineup.push({ item, price: 0 });
    current = item;
    lastResult = { item, winner: to, price: 0 };
    phase = 'sold';
    soldAt = Date.now();
    const readMs = set.read(handOutLine(item, to === 'creator' ? creatorName : cohostName));
    const named = `${item.name}${item.blurb ? ` (${item.blurb.replace(/[.!]+$/, '')})` : ''}`;
    // (Nothing else has told it that the bidding is over.)
    const lead = first ? 'The bidding is over. ' : '';
    let asked = true;
    // Handed a thing, it reacts to the thing, as part of its own build. (Until 2026-11-25 it was dealt
    // how much it had wanted it, and said the label: "I've wanted this all along." of the food supply,
    // "Not for me." of a basketball court, auction-gemini-scripted 126.2 and 136.9. The hosts: "Fine, I
    // don't need a TV, I have a golf simulator." MIBL9soTOc4 65.4.) A laugh is offered only to a chain,
    // whose voice makes the sound: Gemini said "Hahaha." as a word (auction-gemini-replay 268.3).
    // (A guess at what was still to come, open as the bidding stopped, is the line with the first one, in
    // place of the reaction: see settleGuesses.)
    const missed = first ? guessLeft : '';
    guessLeft = '';
    if (missed) set.cue(`${lead}The reader just handed ${to === 'cohost' ? 'you' : 'them'} ${named}. ${missed}`, true, readMs);
    else if (to === 'cohost') set.cue(`${lead}The reader just handed you ${named}. Five words or fewer on what it does or does not do for your ${buildNoun(deck)}, as a reaction to the thing${hedge()}.`, true, readMs);
    else if (Math.random() < 0.5) set.cue(`${lead}They were handed ${named}. Tease them about it in five words or fewer${chain ? ', or laugh' : ''}.`, true, readMs, { ifSilent: true });
    else {
      asked = false;
      set.cue(`${lead}They were handed ${named}.`, false);
    }
    handing = { rest: handing.rest, at: soldAt, until: soldAt + readMs, asked };
    set.publish();
  }

  /** A player as the reader names them: the creator by the channel's name ('' when none is set), the cohost by its own. */
  const nameOf = (player: Player) => (player === 'creator' ? creatorCalled : cohostName);
  /** A thing with its card, for a cue about a thing that may never have been put to the cohost. */
  const withCard = (item: GameItem) => `${item.name}${item.blurb ? ` (${item.blurb.replace(/[.!]+$/, '')})` : ''}`;
  /** Whether the leftovers of a mystery draft are being handed out, and one has been. */
  function blindHanding() {
    return !!blindEnd && blindEnd.stage === 'handing' && blindEnd.handed > 0;
  }

  /**
   * The end of a mystery draft (rank 14, 2026-11-25), as the host of The Last Picks runs it: whose list
   * is done, then each leftover by name, the thing going on its board as it is named, one every couple
   * of seconds of quiet, and the cohost asked about ONE of them in three words; the category, with the
   * cohost's reaction asked for as the reader starts it (its voice waits behind the reader's, so it
   * lands as the line ends: the first sound in those Shorts comes 2.65 s after the reveal line starts);
   * both lineups read back a thing at a time, with a reaction to most; and one line to concede or claim.
   * The careful model judges both boards as the hand-out starts (see askJudge).
   */
  function startBlindEnd(rest: GameItem[], done: Player[], broke: Player[]) {
    // Where each leftover goes is worked out now, so the judge sees both boards as they will be, and
    // then they are taken off again: each goes on its board as the reader names it.
    const handed: { item: GameItem; to: Player }[] = [];
    for (const item of rest) {
      // In a draft nobody goes past their slots: what does not fit anywhere is left on the table.
      const to = nextHandOutTo();
      if (!to) break;
      players[to].lineup.push({ item, price: 0 });
      handed.push({ item, to });
    }
    const boards = { creator: players.creator.lineup.map((slot) => slot.item), cohost: players.cohost.lineup.map((slot) => slot.item) };
    for (const { to } of handed) players[to].lineup.pop();
    const queue: EndStep[] = [];
    // The reader says whose list is done when one board is full and the other gets the rest. Out of
    // money, the creator is shown why, as in a build-off: the bidding has stopped under them.
    if (done.length === 1 && handed.length) queue.push({ kind: 'done', line: listDoneLine(nameOf(done[0]!)), whose: done[0]! });
    else if (handed.length && broke.length) set.announce(`${broke.length === 2 ? 'You are both' : broke[0] === 'creator' ? 'You are' : `${cohostName} is`} out of money, so what is left is handed out.`);
    const reacts = handed.length ? Math.floor(Math.random() * handed.length) : -1;
    // (A guess at what was still to come, open as the bidding stopped, goes with the first: see settleGuesses.)
    handed.forEach(({ item, to }, at) =>
      queue.push({ kind: 'hand', line: at > 0 && handed[at - 1]!.to === to ? andLine(item) : leftWithLine(item, nameOf(to)), item, to, react: at === reacts, ...(at === 0 && guessLeft ? { missed: guessLeft } : {}) }),
    );
    guessLeft = '';
    const now = Date.now();
    blindEnd = { queue, stage: 'handing', at: now, until: now, asked: false, judgeAt: now, boards, handed: 0, silent: false, told: false, covered: new Set(), reactedAt: 0, started: new Set() };
    askJudge(boards);
    // (The first line goes at once: the reader has just found nothing left to put up.)
    if (queue.length) blindStep();
    else set.publish();
  }

  /**
   * Ask the careful model, once, which board suits the category, which thing on each is best and
   * worst, and how near each earlier guess was (rank 14, item 3). Its answer orders the read-back,
   * names the picks the reactions are about, and says how the draft ends. No answer, or one that does
   * not read, and everything is played as close.
   */
  function askJudge(boards: Record<Player, GameItem[]>) {
    const list = (player: Player) => boards[player].map(withCard).join('; ') || 'nothing';
    const guess = (who: string, said: string | undefined) => (said ? `${who}'s earlier guess at the category: "${said}".` : `${who} made no guess at the category.`);
    const user = [
      `Category: ${deck.goal}.`,
      `Board A: ${list('creator')}.`,
      `Board B: ${list('cohost')}.`,
      guess('A', theirHunch?.text),
      guess('B', myHunch),
      'Reply as JSON: {"better": "A" | "B" | "close", "best": {"A": "", "B": ""}, "worst": {"A": "", "B": ""}, "guess": {"A": "right" | "close" | "wrong" | "", "B": "right" | "close" | "wrong" | ""}}. Name each thing exactly as it is written above. "close" only when neither board is plainly the better one for the category; "" for a guess nobody made.',
    ].join('\n');
    const asked = set.thinkWell ? set.thinkWell(BLIND_JUDGE, user) : set.think?.(BLIND_JUDGE, user);
    void asked
      ?.then((reply) => {
        judged = readJudge(reply, boards) ?? judged;
      })
      .catch(() => undefined);
  }

  /** The judge's answer, with each thing it names found on its board; null when it does not read. */
  function readJudge(reply: string | null, boards: Record<Player, GameItem[]>): NonNullable<typeof judged> | null {
    const json = reply?.match(/\{[\s\S]*\}/)?.[0];
    if (!json) return null;
    let read: Record<string, unknown>;
    try {
      read = JSON.parse(json) as Record<string, unknown>;
    } catch {
      return null;
    }
    if (!read || typeof read !== 'object') return null;
    const bare = (name: string) => name.toLowerCase().replace(/^(?:a|an|the)\s+/, '').replace(/[^a-z0-9]+/g, ' ').trim();
    const find = (player: Player, name: unknown): GameItem | null => {
      const said = typeof name === 'string' ? bare(name) : '';
      if (!said) return null;
      return boards[player].find((item) => bare(item.name) === said) ?? boards[player].find((item) => bare(item.name).includes(said) || said.includes(bare(item.name))) ?? null;
    };
    const record = (value: unknown) => (value && typeof value === 'object' ? (value as Record<string, unknown>) : {});
    const side = (value: unknown) => ({ creator: find('creator', record(value).A), cohost: find('cohost', record(value).B) });
    const guessOf = (said: unknown): Guess => (said === 'right' || said === 'close' || said === 'wrong' ? said : '');
    // (A single guess, the plan's first shape, is the creator's.)
    const guesses = typeof read.guess === 'string' ? { A: read.guess } : record(read.guess);
    return {
      better: read.better === 'A' ? 'creator' : read.better === 'B' ? 'cohost' : 'close',
      best: side(read.best),
      worst: side(read.worst),
      guess: { creator: theirHunch ? guessOf(guesses.A) : '', cohost: myHunch ? guessOf(guesses.B) : '' },
    };
  }

  /** What the cohost reacts to as a thing of `owner`'s is read back, by the judge (see REACTS_WITH). */
  const reactionTo = (item: GameItem, owner: Player): Reaction =>
    !judged ? 'plain' : owner === 'cohost' ? (item === judged.worst.cohost ? 'groan' : 'plain') : item === judged.worst.creator ? 'flat' : item === judged.best.creator ? 'credit' : 'plain';

  /**
   * On a chain voice, one acted sound at the head of its reaction to the reveal, by the judge: a gasp
   * when its own priciest pick is its worst, a laugh when theirs is (rank 14, item 4). The voice acts
   * what is in square brackets (see chain-voice.ts); nothing recorded is played, and a live voice,
   * whose words are its own, is given none.
   */
  function actedTag(): string {
    if (!judged) return '';
    const priciest = (player: Player) => [...players[player].lineup].filter((slot) => slot.price > 0).sort((a, b) => b.price - a.price)[0]?.item ?? null;
    if (priciest('cohost') && priciest('cohost') === judged.worst.cohost) return ' Start it with [gasps].';
    if (priciest('creator') && priciest('creator') === judged.worst.creator) return ' Start it with [laughs].';
    return '';
  }

  /**
   * What the cohost is asked as the reader starts the category line (rank 14, item 4): one reaction to
   * ONE pick, named by the judge. With no judge's names, both boards go by name instead: nothing else
   * this late has told it what it owns. (One cue of 255 words asked for the reaction, a comparison of
   * theories and a verdict at once, and its first words came 9.0, 38.6 and 4.5 s after the reveal.)
   */
  function revealAsk(): string {
    const mine = judged?.best.cohost && inASentence(judged.best.cohost.name);
    const theirs = judged?.worst.creator && inASentence(judged.worst.creator.name);
    const pick = `your best one for this,${mine ? ` ${mine},` : ''} or their worst${theirs ? `, ${theirs}` : ''}`;
    const names = (player: Player) => players[player].lineup.map((slot) => slot.item.name).join(', ') || 'nothing';
    const boards = mine && theirs ? '' : ` You own: ${names('cohost')}. They own: ${names('creator')}.`;
    // ("No category words" since 2026-11-25: the reveal line set the pattern the read-back copied, "Twelve
    // hours with the bagpipes." then "Twelve hours with free pizza.", mystery-sonnet-scripted 152.6-160.7.)
    return `The category is out: ${deck.goal}.${boards} One reaction, six words or fewer, about ONE pick: ${pick}. No category words, no verdict, no theory, no reasons.${chain ? actedTag() : ''}`;
  }

  /**
   * Both lineups read back a thing at a time (rank 14, item 5): the board the category flatters first
   * and the one it wrecks last; on each the blandest first and the most extreme last (the most extreme
   * thing is last in 8 of the 10 muted drafts); the price once, after the single worst overpay. A
   * reaction goes with about three lines in four and never two silences running (a player reacts at
   * once to 78% of them, in about four words), and always with the judge's picks: a groan for its own
   * disaster, grudging credit for their good one, their disaster's name said flat. Its own hunch is
   * thrown back at it on the first line of its board, and theirs, when the judge says they called it,
   * on the first of theirs. What the creator has read out himself is left out (see readsHimself).
   */
  function readBackSteps(): EndStep[] {
    const end = blindEnd!;
    const better = judged?.better ?? 'close';
    const order: Player[] = better === 'creator' ? ['creator', 'cohost'] : better === 'cohost' ? ['cohost', 'creator'] : Math.random() < 0.5 ? ['creator', 'cohost'] : ['cohost', 'creator'];
    const left = (player: Player) => players[player].lineup.filter((slot) => !end.covered.has(slot.item));
    // The worst overpay: the judge's worst pick that cost the most, five dollars or more. (With no judge, the priciest thing.)
    const overpaid =
      [...left('creator'), ...left('cohost')]
        .filter((slot) => slot.price >= PRICE_LINES_FROM && (!judged || slot.item === judged.worst.creator || slot.item === judged.worst.cohost))
        .sort((a, b) => b.price - a.price)[0]?.item ?? null;
    const called = !!theirHunch && (judged?.guess.creator === 'right' || judged?.guess.creator === 'close');
    const steps: EndStep[] = [];
    for (const owner of order) {
      const slots = left(owner);
      if (!slots.length) continue;
      // The most extreme thing on this board, last, and the judge's other pick for it just before.
      const most = judged ? (better === owner ? judged.best[owner] : judged.worst[owner] ?? judged.best[owner]) : [...slots].sort((a, b) => b.price - a.price)[0]!.item;
      const next = judged ? (better === owner ? judged.worst[owner] : judged.best[owner]) : null;
      const rank = (item: GameItem) => (item === most ? 2 : item === next ? 1 : 0);
      // (A stable sort: the bland ones keep the order they were bought in.)
      const ordered = [...slots].sort((a, b) => rank(a.item) - rank(b.item));
      let opener: Reaction | null = owner === 'cohost' && myHunch ? 'hunch' : owner === 'creator' && called ? 'called' : null;
      ordered.forEach((slot, at) => {
        const line = at === 0 ? youGotLine(slot.item, nameOf(owner)) : at === ordered.length - 1 ? finallyLine(slot.item) : thenLine(slot.item);
        let cue = reactionTo(slot.item, owner);
        if (cue === 'plain' && opener) (cue = opener), (opener = null);
        if (slot.item !== overpaid) return void steps.push({ kind: 'read', line, item: slot.item, owner, cue });
        // (The reaction goes with the price, which is the point of reading it.)
        steps.push({ kind: 'read', line, item: slot.item, owner, cue: 'none' });
        steps.push({ kind: 'price', line: priceLine(slot.price), item: slot.item, owner, heard: `${line} ${priceLine(slot.price)}`, cue });
      });
    }
    // (A plain line goes without one time in three, so that with the judge's picks, always asked, about
    // three lines in four have a reaction: in scripted drafts of 2026-11-25 it was 88% at one in four,
    // and is 78% so, the muted drafts' own share. Not before the line of a thing whose price follows
    // it: that line is the one silence there.)
    let silent = end.silent;
    steps.forEach((step, at) => {
      if (step.kind !== 'read' && step.kind !== 'price') return;
      const next = steps[at + 1];
      if (step.cue === 'plain' && !silent && !(next?.kind === 'read' && next.cue === 'none') && Math.random() >= 2 / 3) step.cue = 'none';
      silent = step.cue === 'none';
    });
    return steps;
  }

  /**
   * What the cohost is asked with a line of the read-back (the plan's words, 2026-11-25): one to five
   * words to that thing, its own hunch to own in one line, or their right guess to give them.
   */
  function backAsk(step: Extract<EndStep, { kind: 'read' | 'price' }>): string {
    if (step.cue === 'hunch') return `You said this draft was "${myHunch}". It was ${deck.goal}. Own that in one line.`;
    if (step.cue === 'called') {
      const on = theirHunch && theirHunch.item >= 0 ? sealed[theirHunch.item]?.name : undefined;
      return `They called it ${on ? `on ${inASentence(on)}` : 'before anything was read'}. Give them that in five words, sore.`;
    }
    // (With the price, a reaction to the buy and never the sum: see REACTS_TO_PRICE.)
    // (Not how it came to own it, which says the sum again: the reader has just said it.)
    // (A laugh only to a chain: see WITHOUT_A_LAUGH.)
    const price = step.owner === 'creator' && !chain ? WITHOUT_A_LAUGH.creatorPrice : REACTS_TO_PRICE[step.owner];
    if (step.kind === 'price') return `The reader: "${step.heard}". One reaction, one to five words, to what was paid for THAT thing: ${price}. Never the sum, no category words, no defence.`;
    return `The reader: "${step.line}". ${reactionAsk(step.item, step.owner, step.cue)}`;
  }
  /**
   * The reaction asked for with a thing of `owner`'s as it is read back (by the reader, or by the creator
   * himself: see readsHimself), by what the judge made of it. With no category words (2026-11-25: see
   * REACTS_WITH), how it came to own its own disaster, and the joke of a thing worded for a person.
   */
  function reactionAsk(item: GameItem, owner: Player, cue: Reaction): string {
    const handed = owner === 'cohost' && handedOut.has(item);
    const how = cue === 'groan' ? (handed ? 'a groan at being stuck with it' : REACTS_WITH.groan) : cue === 'flat' && !chain ? WITHOUT_A_LAUGH.flat : cue === 'credit' || cue === 'flat' ? REACTS_WITH[cue] : REACTS_PLAINLY;
    const whose = cue === 'groan' && owner === 'cohost' ? ownedHow(item) : '';
    return `${whose}One reaction, one to five words, to THAT thing: ${how}. No category words, no defence, no reason.${owner === 'cohost' ? noneOfItsOwn(item) : ''}`;
  }

  /** The next line of the end of a mystery draft, or the next stage when this one has none left, or the last line. */
  function blindStep() {
    const end = blindEnd;
    if (!end) return;
    let step = end.queue.shift();
    if (!step && end.stage === 'handing') step = { kind: 'category', line: revealLine(deck.goal) };
    else if (!step && end.stage === 'reveal') {
      end.stage = 'reading';
      end.queue = readBackSteps();
      step = end.queue.shift();
    }
    if (!step) return endBlind();
    const now = Date.now();
    // (What is new to the cohost is led by the fact that the bidding is over, the first time: nothing else has said so.)
    const lead = end.told ? '' : 'The bidding is over. ';
    if (step.kind === 'hand') {
      players[step.to].lineup.push({ item: step.item, price: 0 });
      handedOut.add(step.item);
      current = step.item;
      lastResult = { item: step.item, winner: step.to, price: 0 };
      phase = 'sold';
      soldAt = now;
      end.handed += 1;
    } else if (step.kind === 'category') {
      revealed = true;
      discussingBoards = true;
      phase = 'finished';
      current = null;
      end.stage = 'reveal';
    } else if (step.kind === 'read') end.started.add(step.owner);
    const ms = set.read(step.line);
    end.at = now;
    end.until = now + ms;
    end.asked = false;
    const ask = (text: string, when?: CueWhen) => {
      set.cue(text, true, 0, when);
      end.asked = true;
      end.told = true;
    };
    if (step.kind === 'done') {
      // (A live voice is told nothing it is not asked a line about: a note in the middle of a game waits.)
      if (chain) set.cue(`${lead}${step.whose === 'cohost' ? 'Your' : 'Their'} list is done, and what is left is being handed out.`, false), (end.told = true);
    } else if (step.kind === 'hand') {
      const who = step.to === 'cohost' ? 'you' : 'them';
      if (step.missed) ask(`${lead}The reader just handed ${who} ${withCard(step.item)}. ${step.missed}`);
      else if (step.react) ask(`${lead}${handedAsk(who, withCard(step.item), step.to === 'cohost' ? noneOfItsOwn(step.item) : '')}`);
      else if (chain) set.cue(`${lead}The reader handed ${who} ${withCard(step.item)}.`, false), (end.told = true);
    } else if (step.kind === 'category') ask(`${lead}${revealAsk()}`);
    else if (step.cue === 'none') end.silent = true;
    else {
      end.silent = false;
      // (Dropped unsent if it waited out their talk and the reader has gone on since.)
      ask(backAsk(step), { stillTrue: () => blindEnd === end && end.at === now });
    }
    set.publish();
  }

  /**
   * The read-back is over: one line to concede or claim, by the judge, and nothing after it but what
   * they say (rank 14, item 6: in the muted drafts it is over two turns after the read-back). Not when
   * it has been told to concede already, or they have settled it (see onCreatorSaid).
   */
  function endBlind() {
    blindEnd = null;
    current = null;
    phase = 'finished';
    discussingBoards = true;
    if (!verdictAsked) {
      const worst = (player: Player) => (judged?.worst[player] ? inASentence(judged.worst[player]!.name) : '');
      // A boast of theirs still held is settled by the judge (see `boast`): the cohost's board the better
      // one, their words are its last line; theirs, they called it, and it stings.
      const boastEnd = boast && !boast.done ? (judged?.better === 'cohost' ? 'gone' : judged?.better === 'creator' ? 'came' : null) : null;
      const ask =
        boastEnd === 'gone'
          ? `Your lineup is the better one for this. ${boastBack(boastWhen(boast!), boast!.words)}`
          : boastEnd === 'came'
            ? `${boastCame(boastWhen(boast!), boast!.words)} ${ENDS_BEATEN(worst('cohost'))}`
            : judged?.better === 'creator'
              ? ENDS_BEATEN(worst('cohost'))
              : judged?.better === 'cohost'
                ? ENDS_AHEAD(worst('creator'))
                : ENDS_CLOSE;
      if (boastEnd) boast!.done = true;
      // How the game was called, for the record (see verdict), the way endBuildOff keeps it: its own board
      // the worse, it concedes; the better, it claims it; close or no judge, it may do either, so nobody called it.
      verdict = boastEnd === 'came' || (!boastEnd && judged?.better === 'creator') ? 'conceded' : boastEnd === 'gone' || judged?.better === 'cohost' ? 'claimed' : 'open';
      set.cue(`Both lineups have been read. ${ask}${boastEnd ? '' : bitClause(true)}`, true, 0);
    } else verdict ??= toldToConcede ? 'conceded' : 'open';
    set.publish();
  }

  /**
   * The clock of the end of a mystery draft (see startBlindEnd). Each line waits for the last one to
   * end, then for its one reaction and the answer to it (see talkedOut): with both, the next comes on a
   * short breath; with nobody saying a word, a leftover after 1.6 s of quiet, the category after 2 s
   * (and for the judge, five seconds at most from when it was asked; the first line of the read-back
   * for it thirteen), a line of the read-back after 1.5 s, or 1.8 s after one nobody was asked about; a
   * price comes at the reader's own breath. Asked for the next one ("who else?"), it comes at once, but
   * for the category and the read-back's wait on the judge.
   */
  function blindTick(now: number, quiet: number, pace: number) {
    const end = blindEnd!;
    const since = now - end.until;
    if (since < 0) return; // the reader is still saying it
    const next = end.queue[0];
    if (next?.kind === 'price') {
      if (since >= PRICE_AFTER * pace && (quiet >= 300 || since >= 3000 * pace)) blindStep();
      return;
    }
    const category = end.stage === 'handing' && !next;
    const latest = HAND_OUT_AT_LATEST * pace;
    if (category && (since < CATEGORY_AFTER * pace || (!judged && now - end.judgeAt < JUDGE_WAIT * pace && since < latest))) return;
    // (The read-back waits for the judge too, which orders it, while the reveal is talked about.)
    if (end.stage === 'reveal' && !judged && now - end.judgeAt < JUDGE_LATEST * pace && since < latest) return;
    // (A request goes after those waits, not before: "who else?" at the last leftover read the reveal and
    // the read-back without the judge's picks or order, five lines in nine seconds, in a check of the fix.)
    if (requestDue({ ...asking(now), quiet })) return blindStep();
    const gap = category ? CATEGORY_AFTER : end.stage === 'handing' ? BLIND_HAND_GAP : end.asked ? READ_BACK_GAP : READ_BACK_UNASKED;
    if (talkedOut({ at: end.at, until: end.until, asked: end.asked, within: REACTION_WITHIN, gap, latest: HAND_OUT_AT_LATEST, now, quiet, pace })) blindStep();
  }

  /** A list being read out: "you got", "then", "finally". (A thing named in an argument is not a reading.) */
  const READS_A_LIST = /\b(?:i|you|he|she|gremlin) (?:got|have|bought|picked|took)\b|\b(?:then|finally|plus)\b/i;
  /**
   * The creator reads the boards out himself (he read both, when nothing was read back:
   * 2026-11-21T04-32-50 t=183.4). What he names that the reader has still to read is left out of the
   * read-back, and the reaction its line would have had goes with his words instead: for one thing he
   * named (the last of the judge's picks he named, else the last he named), once a line of his, and
   * not if it has answered him in words of its own already. Two things named at once, or the way a
   * list is read: one named in an argument is not a reading.
   */
  function readsHimself(text: string) {
    const end = blindEnd!;
    const named = namedIn(text);
    const said = text.toLowerCase();
    const toRead = (item: GameItem) => end.stage === 'reveal' || end.queue.some((step) => 'item' in step && step.item === item);
    const heard = (['creator', 'cohost'] as const).flatMap((owner) =>
      players[owner].lineup
        .filter((slot) => !end.covered.has(slot.item) && toRead(slot.item) && named(slot.item))
        .map((slot) => ({ item: slot.item, owner, at: said.lastIndexOf(slot.item.name.toLowerCase().replace(/^(?:a|an|the)\s+/, '')) })),
    );
    if (!heard.length || (heard.length < 2 && !READS_A_LIST.test(text))) return;
    for (const { item } of heard) end.covered.add(item);
    if (end.stage === 'reading') {
      end.queue = end.queue.filter((step) => !('item' in step) || !end.covered.has(step.item));
      // What is left of each board is read the way a list is: named first if its owner's read has not begun, "finally" last.
      for (const owner of ['creator', 'cohost'] as const) {
        const reads = end.queue.filter((step): step is Extract<EndStep, { kind: 'read' }> => step.kind === 'read' && step.owner === owner);
        reads.forEach((step, at) => {
          step.line = at === 0 && !end.started.has(owner) ? youGotLine(step.item, nameOf(owner)) : at === reads.length - 1 && (reads.length > 1 || end.started.has(owner)) ? finallyLine(step.item) : thenLine(step.item);
        });
      }
      end.queue.forEach((step, at) => {
        const before = end.queue[at - 1];
        if (step.kind === 'price' && before?.kind === 'read') step.heard = `${before.line} ${step.line}`;
      });
    }
    const now = Date.now();
    if (now - end.reactedAt < 2500) return;
    const last = [...heard].sort((a, b) => b.at - a.at);
    const pick = last.find(({ item, owner }) => reactionTo(item, owner) !== 'plain') ?? last[0]!;
    const kind = reactionTo(pick.item, pick.owner);
    end.reactedAt = now;
    // (The same reaction as the reader's line would have had: see reactionAsk.)
    const bare = pick.item.name.replace(/^(?:A|An|The) /i, '');
    // (A thing worded for a person keeps its owner as the board it is on, since 2026-11-25: "They read
    // out Your ex." with no owner read as the cohost's own ex, the rank 32 fault from the test games.)
    const owner = pick.owner === 'cohost' ? 'your' : 'their';
    const whose = /^(?:your|my)\s/i.test(bare) ? '' : `${owner} `;
    set.cue(`They read out ${whose}${bare}${whose ? '' : `, on ${owner} board`}. ${reactionAsk(pick.item, pick.owner, kind)}`, true, 0, { ifSilent: true });
  }

  /**
   * Its hunch, as it says it (rank 15, item 5): within ten seconds of being asked for one with a thing,
   * or of being asked by them what the draft is, the sentence that says it. One that says so in words
   * beats a bare question ("A tiger?" is as often the reaction to the thing), and only one that says so
   * in words takes the place of a hunch from an earlier ask.
   */
  let hunchHeardFor = 0; // the ask the hunch now kept answers
  function heardHunch(sentence: string) {
    if (!secret || revealed) return;
    const askedAt = Math.max(hunchAskedAt, draftPutAt);
    if (!askedAt || Date.now() - askedAt > 10_000) return;
    const said = sentence.trim();
    if (readCohostBid(said, true) !== null) return;
    // (Their number thrown back as a question before a give-up, "Seven?", is no hunch: see ECHO_SHARE.)
    if (ASKS_A_HUNCH.test(said) && hasNumber(said) && said.split(/\s+/).length <= 3) return;
    if (NOT_ITS_HUNCH.test(said.replace(/’/g, "'")) && !NAMES_THE_DRAFT.test(said)) return;
    const score = SAYS_A_HUNCH.test(said) ? 2 : ASKS_A_HUNCH.test(said) ? 1 : 0;
    if (!score) return;
    if (hunchHeardFor !== askedAt) {
      if (score < 2 && myHunch) return;
      hunchHeardFor = askedAt;
      myHunchScore = 0;
    }
    if (score > myHunchScore) (myHunch = said.slice(0, 100)), (myHunchScore = score);
  }

  /**
   * Their hunch, kept for the judge and the read-back (rank 15, item 5): their answer to its question
   * about what the draft is, or else the last line of theirs that guesses at it ("I think it's a road
   * trip."), with the thing it was said on.
   */
  function heardTheirHunch(text: string, startedAt: number) {
    const said = text.replace(/’/g, "'").trim();
    const words = said.split(/\s+/).filter(Boolean).length;
    // (A guess is not a line with a number in it: "Maybe two dollars." is a bid they are weighing.)
    const guesses = words >= 3 && THEIR_HUNCH.test(said) && !ABOUT_THE_OTHER.test(said) && !numbersIn(said).length;
    if (draftQuestion && askedHimAt && startedAt > askedHimAt && words >= 1) {
      draftQuestion = false;
      theirHunch = { text: said.slice(0, 120), item: index };
    } else if (guesses) theirHunch = { text: said.slice(0, 120), item: index };
  }

  function bid(by: Player, amount: number, source: Source): Result {
    if (phase !== 'bidding' || !current) return { ok: false, reason: 'Bidding is not open right now.' };
    // (With the category a secret an opening bid can be zero: the thing is theirs for nothing unless
    // the other one bids. In the muted drafts 18 of 64 openers are zero and 15 of 64 things go for
    // nothing. Only as the opening bid, and any dollar beats it.)
    if (!Number.isInteger(amount) || amount < (secret && !highBid ? 0 : 1)) return { ok: false, reason: 'A bid must be a whole number of dollars.' };
    if (full(by)) return { ok: false, reason: `No bid possible: all ${deck.slots} slots are full.` };
    if (!canBid(by)) return { ok: false, reason: 'No bid possible: there is no money left.' };
    // The cohost's model sometimes bids again while it is already winning. It has said the number
    // out loud by then, and the creator heard it, so the bid stands: the board has to match what
    // was said, or the creator ends up answering a bid that does not exist.
    const againstItself = by === 'cohost' && highBid?.by === 'cohost';
    // Where the move comes before the words nothing has been said yet, so the bid is simply not made.
    // ("One? Three.", to a creator whose one had not beaten its two, was the cohost outbidding itself.)
    // (A number of theirs under its own is said as tooLow says it, not "a bid has to beat": see tooLow.)
    if (againstItself && moveFirst && !spoken) {
      return {
        ok: false,
        reason: `You already hold the high bid at $${highBid!.amount}, so there is nothing for you to bid: that bid was not made, and you say no new number. If they just named a number under yours, most likely they said it over you: remind them you are already at ${numberInWords(highBid!.amount)}, in a few words of your own. If they are only talking, talk back.`,
      };
    }
    if (highBid && amount <= highBid.amount) return { ok: false, reason: `The bid must beat the high bid of $${highBid.amount}.` };
    if (amount > players[by].budget) return { ok: false, reason: `That is more than the $${players[by].budget} left.` };
    openingPass = null;

    // What this bid changes, in case it has to be taken back (see retract). A bid of the creator's
    // settles the one before it: that one was heard and answered.
    lastCohostBid = by === 'cohost' ? { item: index, amount, highBid, openers: openers.length, wasIn: cohostIsIn } : null;
    if (by === 'creator') {
      // Their own bid raised by them, in a new line of their own, with nothing said by the cohost since
      // their last and no number of its own refused: they have bid against themselves, and once a game
      // the cohost holds them to it as a joke (see holdTo). Not when the muddle may be the game's.
      const now = Date.now();
      const raisedSelf =
        spoken && !heldTo && highBid?.by === 'creator' && !!voiceLine && theirBidLine.sure && voiceLine.began > theirBidLine.began && now - theirBidLine.at >= 1500 && (set.spokeAt?.() ?? 0) <= theirBidLine.at && now - refusedAt >= 10_000 && players.cohost.budget > amount && !full('cohost');
      theirBidLine = { began: voiceLine?.began ?? -1, at: now, sure: !!voiceLine };
      bidTurn += 1;
      noLean = false; // they are in on it after all: from here their quiet is them thinking
      if (raisedSelf) (heldTo = true), (holdTo = { turn: bidTurn, kind: 'raised' });
    }
    if (!highBid) openers.push(by);
    shown = true;
    undoStack.push(highBid);
    highBid = { by, amount };
    if (by === 'cohost') {
      cohostIsIn = true;
      // (A bid dealt with its hunch riding on it is one of the game's asks about the category, counted
      // when it is made: the form is dealt for every bid of theirs, given up or answered. See bidStyle.)
      if (secret && bidForm.turn === bidTurn && bidForm.form === WITH_A_HUNCH && hunchBidOn !== bidTurn) (hunchBidOn = bidTurn), (categoryLines += 1);
      set.aside?.('', 'bid'); // it has answered: the order to answer their bid is no longer true
      // An opening of zero is "mine unless you want it": nobody is weighing it up, so nothing leans on
      // them, and unanswered it sells as any unanswered bid does (see tick).
      if (amount === 0) noLean = true;
    }
    lastMoveAt = Date.now();
    askedToOpen = true;

    const rival = other(by);
    if (by === 'cohost' && (players[rival].budget <= amount || full(rival))) {
      unbeatable = true;
      set.publish();
      return {
        ok: true,
        result: `Nobody can beat $${amount}: they have $${players[rival].budget} left${full(rival) ? ' and no room' : ''}. It is yours the moment you have said it.${moveFirst ? ` Now say it to them, once: your bid of ${numberInWords(amount)}, and that they cannot beat it.` : ''}${undoStack.length < 3 ? firstNote(material.of(current), 'for') : ''}`,
        mustSay: [String(amount), numberInWords(amount), numberInWords(amount).replace('-', ' ')],
        sayIt: sayBid(amount),
        quiet: true,
      };
    }
    if (players[rival].budget <= amount || full(rival)) {
      // A bid of the creator's that the cohost cannot answer (its own is the case above). It is not
      // sold here: the cohost says that it cannot, and the thing goes when it has, or after four
      // seconds (see tick). A voice that is already answering their words gets this with them; one
      // that is in the middle of reporting their bid by a call gets it in that call's result (see
      // answerOrder); any other is asked.
      cannotBeat = true;
      if (!cannotBeatTold) {
        const ask = cannotBeatAsk(amount);
        if (!inCohostMove && chain && source !== 'hand' && set.aside) set.aside(ask, 'bid');
        else {
          set.aside?.('', 'bid'); // an order to answer an earlier, lower bid of theirs is no longer true
          if (!inCohostMove) set.cue(ask, true);
        }
      }
      set.publish();
      return { ok: true, result: `Nobody can beat $${amount}.` };
    }
    if (by === 'creator') {
      // A spoken bid already has the cohost composing a reply; a hand-made one needs a cue.
      if (!inCohostMove) {
        // Close to what the thing is worth to it, and a thing it wants: about half the time, three
        // times a game at most, it thinks out loud before it answers (see weighOrder). Only where
        // the order is in front of it as it answers, and its bid is made by saying it: a voice that
        // hears the room is offered the same with the item (see reveal).
        // (Not in the mystery draft, where raises go a dollar at a time, a second apart: see reveal.)
        // (Not when its answer carries the joke of holding them to their own raise: see holdTo.)
        const holding = holdTo?.turn === bidTurn;
        if (chain && spoken && !secret && !holding && amount >= worthTo() - 1 && amount < players.cohost.budget && (wantOf(current)?.want ?? 5) >= 5 && weighed < 3 && Math.random() < 0.5) {
          weighing = bidTurn;
          weighed += 1;
        }
        const order = toWeigh() ? weighOrder(amount, weighed) : `${amount ? `Their $${amount}` : 'Their opening bid of zero'} on ${current.name} is the high bid. ${holding ? 'They raised their own bid, with nobody against them. ' : ''}${answerOrder(amount)}`;
        // Said out loud, the cohost is already answering it, so this only rides along with what it is
        // given next. It is taken back the moment it stops being true: a newer bid replaces it, and the
        // cohost's own bid or the sale removes it (two went out together, for $3 and for $5; and one
        // told it to bid in the result of the bid it had just made).
        if (source !== 'hand' && set.aside) set.aside(order, 'bid');
        else set.cue(order, source === 'hand');
        // A voice that hears the room is answering their raise already: the joke is asked only if it has
        // not answered them in words of its own.
        if (holding && !chain) answerTo(`They just raised their own bid to $${amount} on ${current.name}, with nobody bidding against them. Your answer first, and in the same breath, ${HOLDS_TO.raised}, as a joke, five words or fewer.`, 'if silent');
      }
    }
    set.publish();
    return {
      ok: true,
      result:
        by === 'cohost'
          ? `${againstItself ? `You just raised your own bid for no reason and it counts: you now owe $${amount} if they let you have it. ` : `Your bid of $${amount} is in. `}${moveFirst ? `Now say it to them, once: ${bidStyle()}. The number is ${numberInWords(amount)}. Then stop. You` : 'You'} hold the high bid, so numbers are now off limits: do NOT say another number or call place_bid again until the creator has bid. If they talk, talk back; do not bid.${(wantOf(current)?.want ?? 5) > 3 ? ` You are in on ${current.name} now, so you want it: do not run it down while you are bidding on it.` : ''}`
          : `The bid of $${amount} is the high bid.`,
      // A bid made in silence is no bid at all on a voice call, so the number has to be heard.
      ...(by === 'cohost' ? { mustSay: [String(amount), numberInWords(amount), numberInWords(amount).replace('-', ' ')], sayIt: sayBid(amount), quiet: true } : {}),
    };
  }

  /** The player who is behind gives the item up at the standing bid. */
  function letGo(by: Player): Result {
    if (phase !== 'bidding' || !current) return { ok: false, reason: 'Bidding is not open right now.' };
    if (!highBid) return { ok: false, reason: 'Nobody has bid yet, so there is nothing to give up. Bid, or stay out of it.', claims: GIVE_UP_WORDS };
    if (highBid.by === by) return { ok: false, reason: 'You hold the high bid, so there is nothing to give up.', claims: GIVE_UP_WORDS };
    const item = current.name;
    const given = current;
    const price = highBid.amount;
    // (When the cohost is the one giving it up, its own "Take it." is its line about the sale: no
    // second line is asked for on top of it. What it says next is held for them to speak first, as
    // after any sale to them: see sell.)
    sell(by);
    const lastDollar = by === 'cohost' && players.creator.budget === 0;
    return {
      ok: true,
      result: `${item} went to ${toCohost(other(by))} for $${price}. ${money()}${by === 'cohost' && moveFirst ? ` Say "Take it." to them, once.${lastDollar ? ' That was their last dollar.' : ''}${firstNote(material.of(given), 'against')}` : ''}`,
      // Giving something up without a word leaves the creator waiting on a bid that is never coming.
      ...(by === 'cohost' ? { mustSay: ['yours', 'pass', "I'm out", ...GIVE_UP_WORDS], quiet: true } : {}),
    };
  }

  /**
   * A thing is sold. Who is asked for what, and when, is this one table (2026-11-25, from 92 items in
   * the reference Shorts and the 14 real sales to the creator on record).
   *
   * To the cohost: the winner has the first word, so its line is asked for at once. The first that fits:
   *   it scored the thing 3 or less and they had bid ........... stuck with what it was only bidding up
   *   it scored the thing 3 or less and they never bid ......... stuck with what nobody wanted
   *   they bid twice or more and gave it up (once a game) ...... the accusation, unless it is behind
   *   a fight won under its limit (once a game) ................ how high it would have gone, unless it is behind
   *   it paid its limit or more ................................ that it paid more than it meant to
   *   a fight .................................................. the price, or the having
   *   a price they could not answer, unfought .................. nothing more: its bid said so
   *   no fight ................................................. three or four words; one time in three, nothing
   *
   * To the creator: the first word is theirs, so the cohost's line is held (see saleHeld). A chain's
   * writer has it as a note for its answer to their next sentence. A live voice, which can only be
   * told a thing by being asked for a line, is asked for it only if nobody has said a word. The first
   * that fits:
   *   it could not afford to answer ............................ said before the sale, not after (see bid)
   *   that was their last dollar ............................... it tells them
   *   it bid, and scored the thing 3 or less (twice a game) .... it owns up: it was only making them pay
   *   it bid, and scored the thing 7 or more ................... one sore word, or it runs the thing down
   *   the asker deals a question (six a game) .................. one real question about them and the thing
   *   it never bid, and scored the thing 7 or more (twice) ..... credit, with no "but" in it
   *   otherwise ................................................ nothing of its own: it answers what they say
   *
   * No line is quoted in any of them, and the reason for a want is in none: a line quoted in a cue came
   * back word for word, game after game, and the reason came back as written ("Useless without
   * supplies", in 8 lines of 4 sessions). Each says how long the line is, once.
   *
   * Guesses at what is still to come (rank 42): with the last thing, whoever wins it, a guess still
   * open never came, and that is the line (after their boast handed back). And once or twice a game, a
   * thing it gave up by saying so that it scored 4 to 7, with two things or more still to come, the line
   * held for after it is what better thing of that kind it is sure is still coming (after the own-up,
   * the sore line, their recap and the draft question; before a dealt question).
   */
  function sell(releasedBy?: Player) {
    if (!current || !highBid) return;
    const { by, amount } = highBid;
    const item = current;
    const name = item.name;
    // Read before the money moves: what a sale means hangs on how it was reached.
    const itBid = cohostIsIn;
    const theirBids = bidsBy('creator');
    // (The thing its own guess said was coming it wanted after all, whatever it scored it before: see cameItem.)
    const scored = item === cameItem ? Math.max(6, wantOf(item)?.want ?? 5) : (wantOf(item)?.want ?? 5);
    // (Losing the thing that fills their board ends the bidding: it wanted that one, whatever it scored.)
    const want = theirLastSlot() ? Math.max(8, scored) : scored;
    const limitWas = worthTo();
    const fought = undoStack.length >= 3;
    const wasUnbeatable = unbeatable && by === 'cohost';
    const pricedOut = by === 'creator' && (cannotBeat || (!releasedBy && (players.cohost.budget <= amount || full('cohost'))));
    // (Its line about that is asked for when they bid. This is for a sale that came some other way.)
    const lateAsk = pricedOut && !cannotBeatTold ? cannotBeatAsk(amount) : '';
    // Which of the two hosts it is coming into this sale (see behind). Read before the thing is on a
    // board: counted after, every win of theirs put it a thing behind, and it never pressed.
    const low = behind();
    // (With the category a secret: whether this was the thing it ran them up on. See planBlind.)
    const baitWas = blindPlan?.item === item && blindPlan.kind === 'bait';
    // What rode on its give-up, when it gave the thing up by saying so with the category a secret (see
    // blindGiveUp): a doubt, or its guess at what is still coming. Both are asks about the category,
    // counted once they are made (they are dealt for every bid of theirs, given up or answered). The
    // guess is listened for in the line after its give-up as well, and not asked again after the sale
    // (2026-11-25: asked both times it was said twice, mystery-gemini-scripted 63.3-68.8).
    const gaveUp = secret && releasedBy === 'cohost' && by === 'creator' && giveUpFor.turn === bidTurn ? giveUpFor.form : null;
    if (gaveUp?.doubt) categoryLines += 1;
    const guessRode = !!gaveUp?.coming;
    if (guessRode) {
      countGuess(item);
      if (mineComing?.given !== item) comingAsk = { item, at: Date.now() };
    }
    // Their boast goes wrong here (see `boast`): they lose the next thing they bid on, or pay 40% of
    // what they started with for one thing (a price the cohost could not answer is not them paying too
    // much). Whatever else this sale would have been asked about, their own words are the line, once.
    // A thing they win after bidding on it settles the first of those in their favour.
    const boastGone = !!boast && !boast.done && (by === 'cohost' ? boast.watch && theirBids > 0 : !pricedOut && amount >= deck.budget * 0.4);
    const boastLine = boastGone ? boastBack(boastWhen(boast!), boast!.words) : '';
    if (boastGone) boast!.done = true;
    else if (boast && by === 'creator' && theirBids > 0) boast.watch = false;
    // The last thing has gone, and a guess at what was still to come is still open: it never came (rank
    // 42). Its own is said with this sale, or else theirs is handed back; whatever else this sale would
    // have been asked about, that is the line, unless their boast is. Every guess is settled here.
    const lastOne = index === sealed.length - 1;
    const missed = lastOne && !boastGone ? ([mineComing, theirComing].find((guess) => guess?.open === true && guess.from < index) ?? null) : null;
    if (lastOne) for (const guess of [mineComing, theirComing]) if (guess) guess.open = false;
    const missedLine = missed ? (missed === mineComing ? neverCame(inASentence(missed.given!.name)) : theirsNever(boastWhen(missed), missed.words)) : '';
    players[by].budget -= amount;
    players[by].lineup.push({ item, price: amount });
    lastResult = { item, winner: by, price: amount };
    lastSale = { theyBid: theirBids > 0, want };
    history.push({ winner: by, fought, price: amount });
    const big = fought || amount >= deck.budget * 0.3;
    // With the category a secret, once a game after the second or third sale, whoever won it, its line
    // is a question: what they think the draft is (rank 15, item 4). A sale that cannot carry it passes
    // it on, two sales more at most. Not once they have said a hunch of their own: it has that to steal
    // or break (see the rules). (Asked all the same until 2026-11-25: "What's your guess for this
    // draft?" after "Yeah, we're doing a restaurant...", mystery-gemini-replay 85.5-112.5.)
    // (Nor once the game's asks about the category are used up, and it is one of them: see CATEGORY_LINES.)
    const askDraft = secret && !draftAsked && !theirHunch && history.length >= draftOn && history.length <= draftOn + 2 && talksCategory();
    // What it already had to throw back at them, before this sale adds to it: this sale is not brought
    // back in its own cue ("They took it from you after a fight... Still on your mind: they took it off you.").
    const had = { grudges: grudges.length, ammo: ammo.length };
    const went = `${name} went to ${by === 'cohost' ? 'you' : 'them'} for ${forPrice(amount)}.`;
    /** The board settles: nothing is left to bid on or to answer, and the clocks start again. */
    const settle = () => {
      highBid = null;
      unbeatable = false;
      cannotBeat = false;
      phase = 'sold';
      settledAt = soldAt = Date.now();
      advanceWhenQuiet = true;
      argued = 0;
      set.aside?.('', 'bid'); // there is no bid left to answer
      set.sound('sale');
    };
    if (by === 'cohost') {
      // What the winner says first on camera is about the price or the having of it, and it is tiny
      // (the winner speaks first after 36 sales in 41, and the two of them get about fifteen words).
      let beat: string;
      let plain = false; // nothing to it but the having: the one sale that can pass without a line
      let itself = false; // the line is about itself (stuck, or paid too much): nothing to throw at them rides on it
      let tone: 'sore' | 'glad' | null = null; // how the beat says the line sounds, if it does (see feelingFor)
      let draftNow = false; // the line is its question about what the draft is (see askDraft)
      let aboutPrice = false; // the beat is about the price: the one a word on its money can ride on (see moneyLine below)
      let opinion: ((hedged: string) => string) | null = null; // the beat is an opinion, and may be asked for as one (see hedge)
      // A sentence from its own life with this kind of thing, on two things a game (see livedFor): put to
      // it once, as the one ask, when it has just won the thing (rank 30, item 2; the reference hosts
      // bring their own taste or life in on 8 content turns in 100, the cohost on 3). Not where its bid
      // said all there was (an opening they could not answer), nor in the result of a move it called.
      const life = !boastGone && livedSaid.size < 2 && !livedSaid.has(thing(name)) && !(wasUnbeatable && !fought) && !inCohostMove ? livedFor(wantOf(item)) : '';
      let whole = false; // the beat is all of the line: their boast handed back, or its own life
      // A guess that never came, with a thing it has won: its own line about the win first, and the guess
      // once that has been said (see questionDue below), unless its bid said all there was to the win.
      // (2026-11-25: "I let that chef pick go for nothing." was said in place of any line about winning
      // the pizza guy for $1, mystery-gemini-replay 150.5.)
      const missedAfter = !!missed && !(wasUnbeatable && !fought);
      if (missedAfter && missed === mineComing) feelings.feel('anger', 'never-came', 0.2, `you let ${missed.given!.name} go for something better that never came`);
      if (boastGone) {
        // Their boast has just gone wrong, on a thing they bid on and it won: their words back, once.
        itself = true;
        whole = true;
        tone = 'glad';
        feelings.feel('glee', 'won', 0.45, `you beat them to ${name}`);
        beat = boastLine;
      } else if (missed && !missedAfter) {
        // The last thing, and a guess at what was still to come never came: its own, or theirs handed back.
        itself = true;
        whole = true;
        tone = missed === mineComing ? 'sore' : 'glad';
        if (missed === mineComing) feelings.feel('anger', 'never-came', 0.2, `you let ${missed.given!.name} go for something better that never came`);
        beat = missedLine;
      } else if (secret) {
        // With the category a secret (2026-11-25): one beat, and never a verdict on the thing, since
        // nobody knows yet what it is good for. After a sale in the muted drafts there are two turns
        // and twelve words, and the merits of a thing are not argued; the sale cue here was 350 words.
        // How glad or sorry it is about the price. The length is dealt (see BLIND_SIZES), and about one
        // sale in five gets nothing (below). Stuck with the thing it ran them up on, it is sorry about the
        // price. (One of its own buys in five it was asked to wonder out loud what it had just bought,
        // until 2026-11-25: a beat for a muted draft, where the winner really has misheard, and with the
        // reader heard clearly it read as losing track of what it owns, "You got it? Wait, so did I
        // actually win it?" then "What's actually in these boxes?", mystery-gemini-scripted 23.9-28.0.)
        const sorry = baitWas || amount > limitWas || amount >= 8;
        tone = sorry ? 'sore' : 'glad';
        itself = true;
        plain = !fought;
        feelings.feel('glee', theirBids ? 'won' : 'got', sorry ? 0.2 : 0.3, theirBids ? `you beat them to ${name}` : undefined);
        // (Not on a sale whose line is not asked for: its bid said it all, or it is told in a move's result.)
        draftNow = askDraft && !(wasUnbeatable && !fought) && !inCohostMove;
        if (draftNow) {
          draftAsked = true;
          categoryLines += 1; // (one of the game's asks about the category: see CATEGORY_LINES)
          draftQuestion = true;
          questionDealt = true; // the reader waits for their answer (see tick)
          tone = null;
          beat = DRAFT_ASK;
        } else if (life) (whole = true), (beat = life);
        else if (wasUnbeatable && !fought) beat = '';
        else {
          // Let run, the line is the win itself, and no word on its money rides on it. (2026-11-25: asked
          // how glad it was about the price at that length, it explained the price, "Got him, and that's
          // three in my lineup. I've got a dollar left, so I'm broke now. Honestly, I stopped him from
          // filling your board, and that's worth six to me.", mystery-sonnet-scripted 104.3. A host's long
          // line after a win is the name again, a cheer, a boast: kUuKqXRiDKc 98.3, jmEx92KKHlo 97.4.)
          const size = blindSize();
          if (size !== LET_IT_RUN) (aboutPrice = true), (beat = `${size}: how ${sorry ? 'sorry' : 'glad'} you are about the price.`);
          else beat = `${size}: ${sorry ? 'a groan at owning it at that price' : 'the win itself, how good it is to have it, its name again or a taunt at them'}. No sums and no reasons.`;
        }
      } else if (want <= 3 && theirBids) {
        // It bid this up to make them pay, or opened on it to, and now it owns the thing. On camera
        // that is one of the best moments there is (12 winner's regrets in fifteen Shorts, at prices
        // from $1), and it used to be told so only when it had been fought for, with a line to say.
        itself = true;
        tone = 'sore';
        feelings.feel('anger', 'trapped', 0.35, `you got stuck with ${name}`);
        // (The result, not the plan, since 2026-11-25: asked to say it was only bidding it up, the line
        // about why it bid can come out backwards, as running them up when it is the one that paid. The
        // hosts groan at owning it: "Damn it! I didn't want it." SRKSkqoRHxk 52.8.)
        beat = 'You are stuck with it now. Groan about owning it, five words or fewer, starting with "I". Nothing about why you bid.';
      } else if (releasedBy === 'creator' && theirBids >= 2 && !accused && !low) {
        // The trap: they bid it up and let go. (It was only recognised after three moves and at $8 or
        // more, which never came: the cue for it was never sent in ten real games.) Once a game, with
        // the accusation that can ride on a bid (see ACCUSES).
        accused = true;
        tone = 'sore';
        feelings.feel('anger', 'trapped', amount >= limitWas ? 0.4 : 0.2, `they ran you up on ${name} and dropped out, and you paid $${amount}`);
        remember(grudges, `they bid you up on ${name} and bailed`);
        beat = 'They ran you up on it and dropped out. Accuse them of it in five words or fewer.';
      } else if (life) {
        // Its own life with this kind of thing, in place of the line about the price (see `life`).
        itself = true;
        whole = true;
        tone = 'glad';
        feelings.feel('glee', theirBids ? 'won' : 'got', 0.3, theirBids ? `you beat them to ${name}` : undefined);
        beat = life;
      } else if (want <= 3) {
        // (Opened on to make them pay, and nobody came: stuck with what nobody wanted. See above.)
        itself = true;
        tone = 'sore';
        feelings.feel('anger', 'trapped', 0.15, `you got stuck with ${name}`);
        beat = 'Nobody fought you for it and you did not want it either. Five words or fewer about being stuck with it, or a shrug.';
      } else if (weighedAloud === bidTurn) {
        // It weighed their last bid out loud and went over it: the choice is its own, and it owns it.
        // (Dealt regret here until 2026-11-25, it regretted a raise it had just weighed and chosen: "Do I
        // really need a doctor that bad?" "Six." "I didn't mean to pay six for a doctor.",
        // auction-haiku-scripted 73.3-80.7.)
        itself = true;
        tone = 'glad';
        feelings.feel('glee', 'won', 0.3, `you beat them to ${name}`);
        beat = 'You weighed it out loud and went for it. Own the choice in five words or fewer, starting with "I".';
      } else if (fought && amount < limitWas && !saidLimit && !low) {
        saidLimit = true;
        tone = 'glad';
        feelings.feel('glee', 'won', 0.45, `you beat them to ${name}`);
        // (A sum after "gone to" is talk, not a bid: see readCohostBid.)
        beat = `You were ready to go to $${limitWas}. Say how high you would have gone, in six words or fewer; the number comes after "gone to".`;
      } else if (amount > limitWas) {
        // (Strictly over what it meant to pay. At its limit as well until 2026-11-25, after a fight: the
        // limit is where the order to answer had taken it, and the regret came after nearly every win
        // that was fought for. In the references it comes once, after a surprise: "Oh damn it, I didn't
        // want it for nine." y73vvnXlh_I 7.0.)
        itself = true;
        aboutPrice = true;
        tone = 'sore';
        feelings.feel('glee', theirBids ? 'won' : 'got', 0.3, theirBids ? `you beat them to ${name}` : undefined);
        beat = 'That is more than you meant to pay. Say so in six words or fewer, starting with "I".';
      } else if (fought) {
        aboutPrice = true;
        feelings.feel('glee', 'won', 0.45, `you beat them to ${name}`);
        beat = 'You won it after a fight. One line about the price or about having it, six words or fewer, starting with "I".';
      } else if (wasUnbeatable) {
        // (No line is asked for: see shutOut below.)
        feelings.feel('glee', 'got', 0.3);
        beat = '';
      } else {
        feelings.feel('glee', 'got', 0.2);
        plain = true;
        aboutPrice = true;
        tone = 'glad';
        const pleased = low || big ? 'glad to have it' : 'pleased with the price';
        opinion = (hedged) => `Nobody fought you for it. Three or four words, ${pleased}${hedged}.`;
        beat = opinion('');
      }
      // The creator never got a say, and should not have to work out why.
      if (wasUnbeatable) set.announce(full('creator') ? `Your board is full, so ${name} is ${cohostName}'s.` : `You could not beat $${amount} with $${players.creator.budget} left.`);
      const broke = players.cohost.budget === 0 ? 'That was your last dollar: you are broke now. ' : '';
      const feeling = feelings.direction(ahead());
      // A win nobody fought it for can pass without a word (see passesQuietly). With the category a
      // secret, any win can, one time in five.
      // (Not one whose guess that never came is to follow it: that waits for this line to be said.)
      const quiet = secret ? !whole && !draftNow && !broke && !feeling.blowing && !missedAfter && Math.random() < 0.2 : passesQuietly(plain && !big && !broke && !feeling.blowing && !missedAfter);
      // Opened with a price they could not answer: its own line said so, and a second line asked for on
      // top of it is one too many. (Unless their boast has just gone wrong on it, or a guess never came: that is the moment.)
      const shutOut = wasUnbeatable && !fought && !boastGone && !missed;
      quickTail = (!big && !broke) || shutOut;
      settle();
      // (A sale made by a move it called is reported in that move's result: a note, not a line.)
      const asked = !quiet && !inCohostMove && !shutOut;
      // Its own life is spent once its line is asked for (on a live voice, as the cue leaves: see `when`),
      // not when it is dealt. (2026-11-25: a life line dealt with a sale and dropped unsaid was spent all the
      // same, mystery-gemini-scripted 65.3.)
      const lifeLine = !!life && beat === life;
      if (opinion && asked) beat = opinion(hedge());
      // A line of its own after this one, if they then say nothing (see OWN_LINE_QUIET). Not after a
      // sale that passes without a word, a cheap one the reader moves on from at the first breath, one
      // whose line is a question to them or their boast handed back, or the last before the end; never
      // on two sales running; and only on a set that can say when its line about the sale is over.
      // Nor after a beat its own line would say again (2026-11-25, rank 10 of the judged test games):
      // in a build-off one about the price or being stuck with the thing; with the category a secret,
      // where every beat is about the price or the thing and the own line is about the thing, one that
      // was the whole line. (Or wondered what it bought, until that beat went: see above.)
      const repeats = secret ? whole : itself;
      ownLine = asked && !draftNow && !boastGone && !missedAfter && !repeats && !quickTail && !!set.spokeAt && history.length - ownLineSale >= 2 && !ending() ? { item, at: soldAt } : null;
      // Something from earlier to bring back, now and then, when it is the one pressing: one clause.
      // What to do with it is in the rules.
      const dig = !asked || low || itself ? '' : had.grudges && Math.random() < 0.3 ? `Still on your mind: ${grudges.shift()}. ` : had.ammo && Math.random() < 0.3 ? `Something to use: ${ammo.shift()}. ` : '';
      // (With the category a secret the dealt length is the one statement of length: a feeling line rides
      // only when its temper blows, which is the event. Under sixty words, as the plan has it.)
      const feels = secret && !feeling.blowing ? '' : feelingFor(feeling, tone);
      // Where it stands in the game, when neither a feeling of the moment nor the beat says how it sounds already.
      const where = feels || itself ? '' : mood();
      // For when they come back at what it bought. A chain's writer is handed the notes, and the reason
      // it wanted the thing, with their pushback itself (see onCreatorSaid). A voice that can only be
      // told a thing by being asked for a line has one clause here, in the cue before: the reason, for
      // two things a game that it wanted, and one true note otherwise. (Nothing in favour of a thing it
      // is stuck with: it has just been asked to say it never wanted it.)
      const why = wantOf(item)?.why ?? '';
      // (Nothing rides on a beat that is the whole of the line: their boast back, or its own life, which
      // is the why already.)
      const reason = !whole && !chain && asked && scored >= 7 && !!why && reasonsInCues < 2 && !reasonGiven.has(item.id);
      if (reason) (reasonsInCues += 1), reasonGiven.add(item.id);
      // (None with the category a secret: the merits of a thing are not argued there.)
      const later = chain || secret || want <= 3 || whole ? '' : reason ?` If they ask why, or run it down: why you wanted it, to put your own way, starting with "I": ${asYou(why)}.` : firstNote(material.of(item), 'for');
      // On a live voice the line about its own win is a reaction to their give-up: not asked once it has
      // answered them in words of its own, nor once they have started a new line, and then the fact is
      // left as a note. (Asked at once whatever, it came on top of the voice's own answer, two lines
      // about one sale: "You got it? Wait, so did I actually win it?" then "What's actually in these
      // boxes?", mystery-gemini-scripted 22.5-29.9, 2026-11-25.) Their boast handed back and a guess that
      // never came are the moment, and asked whatever, as they are after a sale to them (see `after`).
      // A question about the draft dropped this way goes back in the deal, for a later sale in its
      // window to carry. (One the voice drops because it has answered them already, the game is not
      // told of, and that one is gone.)
      const from = soldAt;
      let returned = false; // its question about the draft has gone back in the deal: once
      const when: CueWhen | undefined =
        asked && !chain && !boastGone && (!missed || missedAfter)
          ? {
              ifSilent: true,
              stillTrue: () => {
                const still = phase === 'sold' && current === item && !(lastWords && lastWords.began > from);
                if (still && lifeLine) livedSaid.add(thing(name));
                if (!still && phase === 'sold' && current === item) set.cue(went, false);
                if (!still && draftNow && !returned) {
                  returned = true;
                  draftAsked = false;
                  categoryLines -= 1; // (it was never asked: see CATEGORY_LINES)
                  if (current === item) draftQuestion = questionDealt = false;
                }
                return still;
              },
            }
          : undefined;
      if (lifeLine && asked && !when) livedSaid.add(thing(name));
      // They let it go to its standing bid: on a live voice, which has their words already and answers
      // them by itself, the fact goes in as they are said, so its answer is a winner's line. (2026-11-25:
      // "Take it for 6." got "Take it." twice, the sale's cue waiting behind its answer, mystery-gemini-scripted
      // 27.4 and 47.3; and "I didn't even want it. I wanted you to pay." after it had paid $6 itself,
      // auction-gemini-scripted 43.2.) A context note that asks for no turn: the line is still asked below.
      if (releasedBy === 'creator' && !chain && !inCohostMove) set.inform?.(`They let it go: ${name} is yours for ${forPrice(amount)}.`);
      // The guess that never came, once its line about this win has been said (see tick).
      if (missedAfter) questionDue = { ask: missedLine, since: soldAt };
      if (!shutOut)
        set.cue(
          // (A sale that passes without a line is only the fact, for the next thing it does say.)
          // (A secret category's theory was asked for here as well, and is asked with a thing now: see putUpBlind.)
          // (A question to them is only that: nothing about how the line ends rides on it. See askHeld.)
          // (Their money run low waits for the next cue when the beat is the whole of the line.) (And it
          // rides only on a beat about the price, one ask a cue: on an accusation, its life, being stuck
          // or a sum of its own already, it was a second thing to say, "You just bid to make me pay. I
          // have six dollars, but a dog is a must.", auction-gemini-scripted 69.8, 2026-11-25.)
          quiet ? went : draftNow ? `${went} ${broke}${beat}` : `${`${went} ${broke}${beat} ${asked && !whole && aboutPrice ? moneyLine() : ''}${dig}${where ? `Where you stand: ${where}. ` : ''}${stage(feels)}`.trimEnd()}${later}`,
          asked,
          feeling.blowing ? 0 : /sore|teeth|edge/.test(feels) ? 400 + Math.random() * 400 : Math.random() * 200,
          when,
        );
      set.publish();
      return;
    }
    // To the creator. A question to them is drawn once for every such sale, whichever way it came
    // about (it used to be drawn on one branch, and thrown away whenever the cohost gave the thing up
    // by saying so, which is how 20 of the 26 real sales to the creator went).
    const dealt = asker.next();
    // (A cheap sale to them is not hurried on any more: the reader's wait is theirs to fill. See tick.)
    quickTail = false;
    if (!fought && amount >= deck.budget * 0.3) remember(ammo, `they blew a fortune on ${name}`);
    if (pricedOut) {
      if (!missed) settle();
      // They never had to wait for an answer, and should not have to work out why.
      set.announce(full('cohost') ? `${cohostName}'s board is full, so ${name} is yours.` : `${cohostName} could not beat $${amount} with $${players.cohost.budget} left.`);
      // Its line was the event, and it has been asked for: nothing more is asked about this sale. (Unless
      // a guess at what was still to come has just gone unmet with the last thing: that is held for after
      // it, as with any sale to them, below. Until 2026-11-25 this branch returned before it, and the
      // guess was never settled.)
      if (lateAsk) set.cue(lateAsk, !inCohostMove);
      else if (!chain && !missed) set.cue(went, false);
      if (!missed) {
        set.publish();
        return;
      }
    }
    /** The line as a chain's writer is handed it, and what a voice is asked for if nobody says a word (null: nothing). */
    let held: string;
    let ask: string | null;
    let always = false; // not left to the dice when nobody has said a word
    let question = false;
    let after = false; // asked even once they have had the first word, when the cohost has answered them (see questionDue)
    let tone: 'sore' | 'glad' | null = null; // how the beat says the line sounds, if it does (see feelingFor)
    // It gave this up by saying so, on a thing it had scored 4 to 7, with two things or more still to
    // come and the bidding not over: once or twice a game (never while a guess of its own is open), what
    // better thing of that kind it is sure is still coming (rank 42, see COMING_ASK).
    // (With the category a secret: not when its give-up carried it already, nor once the game's asks
    // about the category are used up. See blindGiveUp and CATEGORY_LINES.)
    // (Nor when their bid had gone past where it stops, since 2026-11-25: that give-up was the price's,
    // not its own choice, and the reason made up for it came after, "You got it." at $8 over its $6 stop
    // and then "I think a better chef is still coming.", mystery-gemini-replay 41.9-53.8. See guessFits.)
    const guessNow =
      releasedBy === 'cohost' && !cohostReads && comingAsks < 2 && !mineComing?.open && !!wantOf(item) && want >= 4 && want <= 7 && amount <= limitWas && index >= 1 && sealed.length - 1 - index >= 2 && canBid('creator') && canBid('cohost') && !guessRode && (!secret || talksCategory());
    /** Its guess is the line held for after this sale, and its line is listened for (see heardComing). */
    const guessAsked = () => {
      countGuess(item);
      comingAsk = { item, at: Date.now() };
      return secret ? COMING_HUNCH : COMING_ASK;
    };
    if (players.creator.budget === 0) {
      // Someone spending their last dollar is called out by the other one, not by the reader.
      feelings.feel('glee', 'broke-them', 0.2);
      always = true;
      tone = 'glad';
      ask = 'That was their last dollar: they are broke. Tell them so in six words or fewer, and enjoy it.';
      held = `${went} ${ask}`;
    } else if (boastGone) {
      // Their boast has just gone wrong: 40% of what they started with on one thing. Their own words
      // back, once, in place of whatever else this sale would have been about; the first word is still
      // theirs, and if they take it the line comes once the cohost has answered them (see questionDue).
      always = true;
      after = true;
      tone = 'glad';
      feelings.feel('glee', 'sprung', 0.3);
      ask = boastLine;
      held = `${went} ${ask}`;
    } else if (missed) {
      // The last thing, and a guess at what was still to come never came: its own, or theirs handed back.
      // Asked whoever speaks first, as their boast is.
      always = true;
      after = true;
      tone = missed === mineComing ? 'sore' : 'glad';
      ask = missedLine;
      held = `${went} ${ask}`;
    } else if (secret) {
      // With the category a secret (2026-11-25): one beat, and never a verdict on the thing (see its
      // own wins above), at a dealt length. The first that fits: it ran them up on a thing it does not
      // care for and they paid, so they are stuck with it (owning up, twice a game, never two things
      // running: the mirror of its prize); it wanted the thing and lost it; a question dealt, what
      // they want the thing for; they paid a lot. Otherwise nothing of its own.
      // (Not on a thing whose bid already said what it was doing with the price: see bluffSaidOn.)
      if (itBid && (baitWas || want <= 3) && ownUps < 2 && ownedUpAt !== index - 1 && bluffSaidOn !== index) {
        ownUps += 1;
        ownedUpAt = index;
        tone = 'glad';
        feelings.feel('glee', 'sprung', 0.3, `you stuck them with ${name} at ${forPrice(amount)}`);
        remember(ammo, `you stuck them with ${name}`);
        ask = `You were only running it up so they would spend, and they did. ${blindSize()}: tell them they are stuck with it, pleased with yourself.`;
        held = `${went} ${ask}`;
      } else if (itBid && want >= 7) {
        feelings.feel('anger', 'lost', fought ? 0.45 : 0.25, `they took ${name} off you for ${forPrice(amount)}`);
        if (fought) remember(grudges, `they took ${name} off you`);
        tone = 'sore';
        ask = `You wanted it and they outbid you. ${blindSize()}, sore about it.`;
        held = `${went} ${ask}`;
      } else if (askDraft) {
        // (In the place of the asker's question, once a game: see askDraft. Their answer is kept as their hunch.)
        if (want >= 5) feelings.feel('anger', 'let-go', 0.15);
        draftAsked = true;
        categoryLines += 1; // (one of the game's asks about the category: see CATEGORY_LINES)
        draftQuestion = true;
        always = true;
        question = true;
        ask = DRAFT_ASK;
        held = `${name} is theirs for ${forPrice(amount)}. ${ask}`;
      } else if (guessNow) {
        always = true;
        after = true;
        ask = guessAsked();
        held = `${went} ${ask}`;
      } else if (dealt) {
        if (want >= 5) feelings.feel('anger', 'let-go', 0.15);
        always = true;
        question = true;
        ask = `Ask them what they want ${name} for, six words or fewer, then stop. Your next line is made from their answer.`;
        held = `${name} is theirs for ${forPrice(amount)}. ${ask}`;
      } else if (amount >= 8) {
        tone = 'glad';
        ask = `${blindSize()}: how glad you are about what they paid.`;
        held = `${went} ${ask}`;
      } else {
        if (want >= 5) feelings.feel('anger', 'let-go', 0.15);
        ask = null;
        held = `${went} If they say something, answer it in a few words.`;
      }
    } else if (itBid && want <= 3 && ownUps < 2 && ownedUpAt !== index - 1 && bluffSaidOn !== index) {
      // The bluff worked: it bid on a thing it did not want and they paid. Owning up to that is 12
      // lines in fifteen reference Shorts ("I was trying to get you to go eight."); the cue for it
      // here needed three moves and $8, and was never sent. Twice a game, never two things running.
      // (Not on a thing whose bid already said so, since 2026-11-25: see bluffSaidOn.)
      ownUps += 1;
      ownedUpAt = index;
      tone = 'glad';
      feelings.feel('glee', 'sprung', 0.3, `you stuck them with ${name} at $${amount}`);
      remember(ammo, `you stuck them with ${name}`);
      ask = 'You never wanted it: you were only bidding so they would spend, and it worked. Own up in six words or fewer, pleased with yourself: what you were doing, not what the thing is. Once.';
      held = `${went} ${ask}`;
    } else if (itBid && want >= 7) {
      // It wanted the thing and lost it. Half the time it is only sore; half the time it runs the
      // thing down, which the loser does after one item in four on camera (18 of those 22 had bid on
      // it). Having bid on a thing it still never calls it junk while the bidding is open: this is
      // after the thing has gone. Behind, it is only sore.
      feelings.feel('anger', 'lost', fought ? 0.45 : 0.25, `they took ${name} off you for $${amount}`);
      if (fought) remember(grudges, `they took ${name} off you`);
      tone = 'sore';
      if (low || Math.random() < 0.5) {
        held = `${name} went to them for $${amount} and you wanted it. If they gloat, one sore word.`;
        ask = 'You wanted it, and it shows: one sore word, or two.';
      } else {
        // ("as someone who plainly wanted it" until 2026-11-25: no cue says the persona's word for a game
        // it has lost, which came out as its own, "Yeah, I plainly lost this round.", mystery-gemini-replay 199.1.)
        ask = `You ${fought ? 'fought' : 'bid'} for it and lost. Run the thing or the price down in one line, eight words or fewer, as someone who wanted it badly.`;
        held = `${went} ${ask}`;
      }
    } else if (players.creator.lineup.length === 2) {
      // Their board named by both its parts, said as one thing: once, on their second (see recapAsk).
      if (want >= 5) feelings.feel('anger', 'let-go', 0.15);
      const [a, b] = players.creator.lineup.map((slot) => inASentence(slot.item.name));
      ask = recapAsk('They', a!, b!);
      held = `${went} ${ask}`;
    } else if (guessNow) {
      always = true;
      after = true;
      ask = guessAsked();
      held = `${went} ${ask}`;
    } else if (dealt) {
      // A real question, and nothing else in the message: no notes, no feeling, nothing about how the
      // line ends. The three times one was asked it worked ("What are you even powering down there?",
      // and they answered at length). Its next line is made from the answer, and the reader waits for it.
      if (want >= 5) feelings.feel('anger', 'let-go', 0.15);
      always = true;
      question = true;
      // ("whether they have really had one, used one" until 2026-11-25: on a hero or a person that asks
      // "Have you ever had a Hulk?". What they would do with it fits a thing and a person alike.)
      ask = `Ask them one thing you actually want to know about them and ${name}: what they would really do with it, or whether they even know it. Six words or fewer, then stop. Your next line is made from their answer.`;
      held = `${name} is theirs for $${amount}. ${ask}`;
    } else if (!itBid && want >= 7 && goodOnes < 2) {
      // A good buy of theirs gets the credit, short and with nothing taken back in the same breath:
      // the reference hosts' agreeing lines are five words at the median, and one in 28 has a "but".
      goodOnes += 1;
      ask = `It is a good one${amount <= 3 ? ', and cheap' : ''}. Say so in five words or fewer, with no "but".`;
      held = `${went} ${ask}`;
    } else {
      if (want >= 5) feelings.feel('anger', 'let-go', 0.15);
      // Nothing of its own to say: one sale in six on camera gets no word at all.
      ask = null;
      held = `${went} If they say something, answer it in a few words.`;
    }
    // The bit of this game, once mid-game, on a line that is not a question to them or their boast (see
    // bitClause). (Nor on a guess at what is still to come, asked for or never come: that is the one
    // ask.) Only on a line that is asked for: it rode on a chain's note for their next sentence as well
    // until 2026-11-25, a second thing in an answer that was already answering them (rank 1 of that
    // day's judged test games).
    const callback = !question && !boastGone && !missed && ask !== COMING_ASK && ask !== COMING_HUNCH && ask ? bitClause(false) : '';
    if (callback) {
      if (ask) ask += callback;
      held += callback;
    }
    // Their first odd purchase is the bit of this game when no funny line of theirs has been: a thing
    // the cohost would not have taken for free, at the going rate or more (five dollars of twenty is the
    // median price on camera). Brought back from a later moment on, not in this sale's own line.
    if (!bit && !secret && scored <= 3 && amount >= Math.max(5, Math.round(deck.budget / 4)))
      bit = { fact: `Earlier they paid $${amount} for ${inASentence(name)}, which you would not have taken for free.`, theirs: false, sales: history.length, at: Date.now() };
    settle();
    // On a chain, every line of its own about a sale to them comes once it has answered them, as a
    // question to them does (see questionDue): the own-up, the credit, the sore line, the recap. Handed
    // over as the brief for its answer to their next sentence, it was said in place of that answer: "Wi-Fi's
    // the bunker's only door, and I'm sealing it with a dead raccoon." got "I didn't want it. Just wanted
    // you paying." (auction-sonnet-scripted 45.2-45.9; rank 7 of the second judging, review of
    // 2026-11-25). Not on a live voice, which is never handed this line for its answer to them.
    if (chain && ask) after = true;
    saleHeld = { name, amount, went, ask, always, question, after, tone, at: soldAt };
    questionDealt = question;
    askedHimAt = 0;
    answeredAt = 0;
    // A chain's writer has the line now, for its answer to their next sentence. Any other voice is
    // sent nothing yet: asked now, it would speak before the winner has (see tick). A question to them,
    // or a line asked whoever speaks first (their boast back, its guess at what is still coming), is
    // not that answer: it gets the fact, and the line comes once it has answered them, as on a live
    // voice (see questionDue). (Handed over whole until 2026-11-25, it was said in place of any answer
    // to what they said next: "Shut the hell up, Gremlin, you're trash and nobody asked." got "I think
    // a real fighter's still coming.", auction-sonnet-scripted 45.5.)
    if (chain) {
      const note = (question || after) && ask ? `${went} If they say something, answer it in a few words.` : held;
      if (set.aside) (saleNoteOut = true), set.aside(note, 'sale');
      else set.cue(note, false);
    }
    set.publish();
  }

  /**
   * The reader's last line, waiting to be read. It used to go out on a timer after the hand-out line,
   * and the cohost's answer to what the creator had just said ("Well, we'll get supplies.") was
   * already on its way: the two played on top of each other. Now it waits for a pause, a few seconds
   * at most.
   */
  let closing: { from: number; run: () => void } | null = null;
  const CLOSING_WAITS_MS = 6000;

  /**
   * The end of a build-off: the reader's closing line, and the cohost's last beat, dealt in two
   * forms. How 80 reference Shorts end, counted by hand (2026-11-25): a claim 26%, a tease about the
   * other's build 19%, a line about their own 14%, the reaction to the last thing handed out 14%,
   * conceding 6%; the moderator asks who built it better in none. So it claims the game in half (and
   * always when one board is plainly the better by what it wanted of each thing; beaten, it is told
   * so, and the line is its own to choose), and in the other half it teases one thing of theirs. (A
   * third form, nothing new, its line about the last thing handed out standing as its last, was dealt
   * one game in three until 2026-11-25: the reader's closing line always comes after that line, so
   * the game ended on the reader, auction-sonnet-scripted 139.0, and every Short ends on a host.)
   *
   * The lineups go by name, with no notes and nothing quoted. The cue this replaces was 400 words at
   * the median, asked for the same form every game, quoted the line ("I think I won."), which is what
   * every scripted game after 25 November ended on, and invited an argument. The card of the one thing
   * it is asked to tease goes with it, and after the game a thing they name gets its card once (see
   * onCreatorSaid): it called "a real one, with a full kit" useless without supplies, three times.
   */
  function endBuildOff() {
    discussingBoards = true;
    const readMs = set.read(FINAL_LINE);
    set.sound('reveal');
    const names = (player: Player) => players[player].lineup.map((slot) => slot.item.name).join(', ') || 'nothing';
    const facts = `The auction is over. You own: ${names('cohost')}. They own: ${names('creator')}.`;
    // (Plainly, for this: two and a half points a slot. At the point and a half that lets it concede
    // when told to, one board was "plainly" the better in about half of 600 scripted games, and nearly
    // always where the boards differ in size, so the claim was dealt in two games of three to nineteen
    // of twenty and the other two forms hardly at all.)
    const plainly = Math.max(6, deck.slots * 2.5);
    const beaten = outBuilt('creator', plainly);
    // The thing on their board it wanted least: what a joke about living with their build is made of.
    const worst = [...players.creator.lineup].sort((a, b) => (wantOf(a.item)?.want ?? 5) - (wantOf(b.item)?.want ?? 5))[0]?.item;
    const roll = Math.random();
    const form: 'claim' | 'tease' = beaten || outBuilt('cohost', plainly) || roll < 1 / 3 ? 'claim' : roll < 2 / 3 ? (worst ? 'tease' : 'claim') : worst && Math.random() < 0.5 ? 'tease' : 'claim';
    // A boast of theirs still held is settled by the boards (see `boast`): plainly the cohost's, it has
    // gone wrong and their words are the claim; plainly theirs, they called it, and it stings. (Either
    // board plainly the better deals the claim above, so no die is thrown that would not have been.)
    const boastEnd = boast && !boast.done ? (outBuilt('cohost', plainly) ? 'gone' : beaten ? 'came' : null) : null;
    // (Plainly out-built, it was offered "that you won" first until 2026-11-25. The creator's decision:
    // when it plainly lost, it says so in one line and means it.)
    const claim = beaten
      ? 'One line, eight words or fewer, starting with "I": they out-built you, and you mean it. No excuse, no reasons and no question.'
      : 'One line, eight words or fewer, starting with "I": that you won. No reasons and no question.';
    const ask =
      boastEnd === 'gone'
        ? // (Not "plainly the better one" since 2026-11-25: see ENDS_BEATEN.)
          `Your board is the better one. ${boastBack(boastWhen(boast!), boast!.words)}`
        : boastEnd === 'came'
          ? `${boastCame(boastWhen(boast!), boast!.words)} ${claim}`
          : form === 'claim'
            ? claim
            : `One line, eight words or fewer, about ONE thing on their board, ${worst!.name}${worst!.blurb ? ` (${worst!.blurb.replace(/[.!]+$/, '')})` : ''}, as a joke about living with it. No verdict.`;
    if (boastEnd) boast!.done = true;
    // How the game was called, for what it says after (see verdict).
    verdict = beaten ? 'conceded' : boastEnd === 'gone' || form === 'claim' ? 'claimed' : 'open';
    // (The bit of this game comes back here a last time, when nothing of theirs already rides on the line.)
    set.cue(`${facts} ${ask}${boastEnd ? '' : bitClause(true)}`, true, readMs);
  }

  function finish(delayMs: number, handedOut: string) {
    phase = 'finished';
    current = null;
    highBid = null;
    chooser = null;
    advanceWhenQuiet = false;
    handing = null;
    if (!secret && !cohostReads) {
      endBuildOff();
      set.publish();
      return;
    }
    const lineups = `Your lineup: ${cardsText('cohost')}. The creator's lineup: ${cardsText('creator')}.`;
    // How fifteen of those Shorts end (2026-11-25): a short claim from each of them and out. "I think I
    // won. I just dominated you." "I'm cooked. You beat me." "I got smoked, dude." Nobody weighs both
    // boards out loud. (Asked to, every OpenAI model handed the creator the game: "You built it better.")
    // (And when they claim it too, one more line: told to argue it a point at a time "like a friend
    // who will not let it go", it went on arguing after the point was settled in every ending of the
    // replays of 21 November, and was told to "keep your vote" while it did. "Just concede." "Never.")
    // (The two claims were quoted here, and the scripted games after 25 November all ended on the
    // first of them, word for word. This is the ending of a secret category, and of a game the cohost
    // reads itself; a build-off ends in endBuildOff.) ("If theirs plainly does" until 2026-11-25: see ENDS_BEATEN.)
    const verdict = 'Call it the way players do when a game ends, in one short line. If your board solves the problem better, say you won. If theirs does, say that, sore about it. At most one pick as the reason: you do not weigh both boards out loud. If they claim it too, one more line and leave it. Leave the next beat to them. The outcome is subjective and belongs with the viewers.';
    // The old brief supplied only their flaws and our strengths. Give the same evidence to
    // both sides so the player can recognise a better build without inventing a weakness.
    const notesFor = (player: Player) => players[player].lineup.flatMap(({ item }) => {
      const notes = material.of(item);
      const details = [notes?.for[0], notes?.flaw].filter(Boolean);
      return details.length ? [`${item.name}: ${details.join('; ')}`] : [];
    });
    const notes = secret ? [] : [...notesFor('creator'), ...notesFor('cohost')];
    const lineupNotes = notes.length ? ` Private notes on both builds: ${notes.join(' | ')}.` : '';
    if (secret) {
      // The reveal is the whole point of a hidden category: the cohost finds out what it has been buying
      // at the same moment the creator does. (Only a cohost that reads the things out itself ends here,
      // in one cue: a mystery draft with a reader ends a step at a time, see startBlindEnd.)
      const reveal = () => {
        revealed = true;
        discussingBoards = true;
        const readMs = cohostReads ? 0 : set.read(revealLine(deck.goal));
        set.cue(
          `${handedOut}${handedOut.endsWith('Then: ') ? 'the' : 'The'} draft is over and the category is finally out. It was: ${deck.goal}. ${lineups} Let the reveal land: one reaction to one pick, or own your hunch if it was wrong. One or two short sentences, then let them react. Judge both boards by this category for the rest of the conversation. ${verdict}`,
          true,
          readMs,
        );
        set.publish();
      };
      if (delayMs > 0) closing = { from: Date.now() + delayMs + 400, run: reveal };
      else reveal();
    } else {
      // (Only a game the cohost reads out itself ends here: there is no reader's line to wait for.)
      discussingBoards = true;
      set.cue(
        `${handedOut}${handedOut.endsWith('Then: ') ? 'the' : 'The'} auction is over. Goal: ${deck.goal}. ${lineups}${lineupNotes} ${verdict} If they then make a real case, answer the exact point: when their pick covers a hole in yours, say what you needed. Both players get the same assumptions about the world outside their build.`,
        true,
        0,
      );
    }
    set.publish();
  }

  /** Put the creator's spoken bid on the board, or say on screen why it does not count. */
  function creatorBids(amount: number) {
    // "Five. Five. Five." said fast is written down as "55", and the screen told them their $55 does
    // not count. A doubled digit they could never pay is the digit, said more than once.
    if (amount > players.creator.budget && amount > 9 && new Set(String(amount)).size === 1) {
      const digit = Number(String(amount)[0]);
      if (digit <= (highBid?.amount ?? 0)) return; // nothing they could have meant: say nothing on screen
      amount = digit;
    }
    // The same sentence arrives several times as it is transcribed; a bid already counted is not news.
    if (highBid && amount <= highBid.amount) {
      // A number of theirs under the bid it holds, in a line begun after its bid: the rules have it say
      // its own number back once on a thing. A second such line on the same thing is let go by, and its
      // writer is told so with the line (2026-11-25: "The bid's already at six." four times on one thing,
      // auction-gemini-replay 52.9-72.7). A live voice, which answers by itself, has it in the rules.
      if (highBid.by === 'cohost' && voiceLine && voiceLine.began > lastMoveAt && voiceLine.began !== lowHeard.began) {
        const again = lowHeard.on === index;
        lowHeard = { on: index, began: voiceLine.began };
        if (again && chain) set.aside?.('They said a number under yours again. You have said yours already: a word or a laugh this time, or nothing, and no number.');
      }
      return;
    }
    const result = bid('creator', amount, 'voice');
    const key = `${index}:${amount}`;
    if (!result.ok && key !== lastRejected) {
      lastRejected = key;
      set.announce(`Your $${amount} doesn't count. ${result.reason}`);
    }
  }

  /**
   * A line that mentions money but is not plainly a bid goes to the referee
   * before anything is put on the board. The check waits for the sentence to
   * settle, and is dropped if the creator says more or the item moves on.
   *
   * On a set that can tell no answer from a no (Set.judgeBidOutcome), a sale
   * that comes due waits for the check (see holdOn), no answer is asked again
   * once, and a line still unanswered after that keeps the item open and asks
   * them on screen to say it again (see keepOpen): a real bid is never dropped
   * because a model did not answer. (2026-11-20T02-21-31: "for four dollars."
   * came back after 4.4 s as nothing.)
   */
  function askReferee(line: string) {
    const check = ++judging;
    const item = index;
    const stale = () => check !== judging || item !== index || phase !== 'bidding' || !current;
    const ruled = set.judgeBidOutcome;
    if (ruled) refereeOn = { check, item, at: Date.now() };
    const done = () => {
      if (refereeOn?.check === check) refereeOn = null;
    };
    const situation = () =>
      `Item up for auction: ${current!.name}. ` +
      (highBid ? `High bid: $${highBid.amount}, held by ${highBid.by === 'creator' ? 'the creator' : `the cohost (${cohostName})`}. ` : 'No bids yet. ') +
      `The creator has $${players.creator.budget} left; the cohost has $${players.cohost.budget} left.`;
    const rule = (attempt: number) => {
      void ruled!(line, situation())
        .then((ruling) => {
          if (stale()) return done();
          // No answer is not a no: asked once more, and the sale waits for that too.
          if (ruling.kind === 'unknown' && attempt < 2 && ruling.why !== 'no-model') return rule(attempt + 1);
          done();
          if (ruling.kind === 'yes') creatorBids(ruling.value);
          else if (ruling.kind === 'unknown') keepOpen(line);
        })
        .catch(() => {
          done();
          if (!stale()) keepOpen(line);
        });
    };
    setTimeout(() => {
      if (stale() || !current) return done();
      if (ruled) return rule(1);
      void set.judgeBid(line, situation()).then((amount) => {
        if (amount !== null && !stale()) creatorBids(amount);
      });
    }, SETTLE_BEFORE_JUDGING);
  }

  /**
   * A line the referee could not rule on, asked twice: the number in it, if it could be a bid of theirs,
   * is not thrown away and not put on the board either. The item stays open (the count before a sale
   * starts again) and the screen asks them to say it again, where a plain repeat is read without the
   * referee. Talk with no number that could be a bid is left as talk.
   */
  function keepOpen(line: string) {
    if (phase !== 'bidding' || !current) return;
    const heard = readSpokenMove(line, { zeroOpens: secret && !highBid });
    const amount = heard?.kind === 'bid' ? heard.amount : null;
    if (amount === null || amount <= (highBid?.amount ?? -1) || amount > players.creator.budget || !canBid('creator')) return;
    keptOpenAt = Date.now();
    lotClosing = null;
    const key = `${index}:${amount}:unsure`;
    if (key !== lastRejected) {
      lastRejected = key;
      set.announce(`Was that a $${amount} bid? Say it again to make it count.`);
    }
    set.publish();
  }

  /**
   * The quiet the standing bid needs before it sells: the game's own windows (8 s for a bid of the
   * cohost's they may be weighing, 5 s for any other), or, with the adaptive close on, a short one when
   * nothing is going on and a longer one while the talk about it is still live (see liveTalk).
   */
  function saleWindow(now: number): number {
    if (!highBid) return closeTimes.afterMs;
    if (!adaptive) return highBid.by === 'cohost' && !noLean ? closeTimes.afterItsBidMs : closeTimes.afterMs;
    const live = liveTalk({ now, bidAt: lastMoveAt, by: highBid.by, creator: lastWords, cohost: itsLine, overlapAt, noLean });
    return quietNeeded(live, adaptive);
  }

  /** What a sale that has come due waits on now (see close-window.ts). */
  function holdOn(now: number): Hold {
    return holdFor({
      refereePending: !!refereeOn && refereeOn.check === judging && refereeOn.item === index,
      earsBusy: set.earsBusy?.() === true,
      earsAreTheRoom: earsOnSince > 0 && now - Math.max(earsOnSince, realWordsAt) >= EARS_TRUSTED_MS,
      talkingMs: set.creatorTalkingFor?.() ?? 0,
      micQuietMs: set.micQuietFor?.() ?? Infinity,
      micIsTheRoom: quietByEars(now),
      wordsAgoMs: now - realWordsAt,
      voicesSounding: voiceOn(now),
    });
  }

  /** Whether the cohost's or the reader's voice is sounding, or a reply of the cohost's is being made (see Set.voicesSounding, and sounding where the set cannot say). */
  function voiceOn(now: number): boolean {
    return set.voicesSounding ? set.voicesSounding() : sounding(now);
  }

  /**
   * The sale has come due: whether it is made now, or held a little for words still being written down
   * or a line with the referee. A held sale is shown on the board as held, and is made when the hold
   * lifts or its time runs out (see closeStep).
   */
  function closeNow(now: number): boolean {
    if (!highBid) return false;
    const held = holdOn(now);
    const pending = refereeOn && refereeOn.check === judging && refereeOn.item === index ? refereeOn.at : undefined;
    const step = closeStep(lotClosing, { now, lot: lastMoveAt, by: highBid.by, held, timings: closeTimes, voice: held === 'speech' && voiceOn(now), ...(pending ? { refereeSince: pending } : {}) });
    const changed = !sameClosing(closingOf(lotClosing), closingOf(step.closing));
    lotClosing = step.closing;
    if (step.sell) return true;
    if (changed) set.publish();
    return false;
  }

  /**
   * The last stretch of the count before a bid of the cohost's sells, shown on the board (and nothing
   * once the count is broken). Only where nothing else stands between the count and the sale.
   */
  function countDown(now: number, idle: number, pace: number, due: boolean, windowMs: number) {
    const showing = closingOf(lotClosing);
    if (due) return; // a sale that has come due is closeNow's to show
    const window = windowMs * pace;
    const counting = !!highBid && highBid.by === 'cohost' && !noLean && !unbeatable && timeAskedOn !== lastMoveAt && idle >= window - CLOSING_SHOWN_MS && idle < window;
    const next = counting ? countingDown({ lot: lastMoveAt, by: 'cohost', until: now - idle + window }) : null;
    if (sameClosing(showing, closingOf(next))) return;
    lotClosing = next;
    set.publish();
  }

  /** The closing as the board shows it: only for the bid standing now, while it is open. */
  function closingOf(closing: Closing | null): Closing | null {
    return closing && phase === 'bidding' && highBid && closing.lot === lastMoveAt && closing.by === highBid.by ? closing : null;
  }

  /** Close the bidding now, whatever state it is in. */
  function closeBidding() {
    if (phase !== 'bidding') return;
    if (highBid) sell();
    else noTakers();
  }

  /**
   * Whether the creator has said something the cohost has not answered, by the microphone: their voice
   * has been on it for 0.6 s or more since the cohost last began a line. The game learns what they
   * said from the ears, 1.1 to 1.5 s after their last sound, and the reader came in on, or within
   * 1.2 s of, talk aimed at the cohost 8 times in 46 ("It's not garbage." "Next: A generator.", 0.6 s
   * apart: 2026-11-25T03-26-18 t=192.6). Not when all of that voice has been read and it was a move
   * or a call for the next one: nothing is owed to "Take it." but the next thing.
   */
  function unanswered(now: number): boolean {
    if ((set.creatorVoicedSinceItsLine?.() ?? 0) < UNANSWERED_VOICE_MS) return false;
    if (!lastWords || (set.micQuietFor?.() ?? Infinity) <= now - lastWords.at) return true; // a voice since their last words were read
    const move = readSpokenMove(lastWords.text);
    return !(move?.kind === 'let-go' || (move?.kind === 'bid' && move.sure) || asksForNext(lastWords.text, { handOut: !!handing || !!blindEnd }));
  }

  /**
   * The producer's ears, a tick at a time (see inFlow): since when they have been on a line of theirs.
   * In a noisy room they are back on one a moment after each line they write, so being off one counts
   * only once it has lasted EARS_OFF_MS.
   */
  function watchEars(now: number) {
    if (set.earsBusy?.() === true) {
      earsOffSince = 0;
      if (!earsOnSince) earsOnSince = now;
    } else {
      if (!earsOffSince) earsOffSince = now;
      if (now - earsOffSince >= EARS_OFF_MS) earsOnSince = 0;
    }
  }
  /**
   * Whether someone is still mid-sentence, by the ears and not the microphone's level: words of theirs
   * were written down a moment ago, or the ears are on a line of theirs. A line they have been on for
   * EARS_TRUSTED_MS with nothing of theirs written is the room: a fan's rumble kept them "on a line" for
   * minutes, writing only "you" (2026-11-27T19-46-20).
   */
  function inFlow(now: number): boolean {
    if (now - realWordsAt < IN_FLOW_MS) return true;
    return set.earsBusy?.() === true && earsOnSince > 0 && now - Math.max(earsOnSince, realWordsAt) < EARS_TRUSTED_MS;
  }
  /** Whether their microphone is loud: then the room's level cannot say whether anyone is talking, and the ears say it instead. */
  const micLoud = () => (set.micQuietFor?.() ?? 0) <= MIC_QUIET_MS;
  /**
   * Whether the reader or the cohost is sounding, or may still be. With their microphone quiet the room's
   * quiet says so exactly; with it loud, the set says whether its voices are still heard (a line held
   * behind the reader, or still playing after its words were handed over), or on a set that cannot, a
   * line of the cohost's handed over within LINE_TAIL_MS may still be playing.
   */
  function sounding(now: number): boolean {
    if (!micLoud()) return set.quietFor() === 0;
    return set.voicesSounding ? set.voicesSounding() : now - (set.spokeAt?.() ?? 0) < LINE_TAIL_MS;
  }
  /**
   * Whether the producer has ears to ask: a session always has the earsBusy hook, and without ears
   * (switched off, or no transcriber) it is only ever false, which would say nobody is mid-sentence while
   * he talks.
   */
  const hasEars = () => set.earsOn?.() === true;
  /**
   * Whether a loud microphone is the room and not anyone talking: the ears say nobody is mid-sentence and
   * neither voice of the set's is sounding. Where the microphone is quiet, or the set has no ears, the
   * room's level still decides.
   */
  const quietByEars = (now: number) => hasEars() && micLoud() && !inFlow(now) && !sounding(now);
  /** The ears' word on whether someone is mid-sentence, only where the level cannot say it (see inFlow, quietByEars); undefined elsewhere. */
  const earsSay = (now: number) => (hasEars() && micLoud() ? inFlow(now) : undefined);

  /** The moment a request moves the game from, while one can (the start, a thing settled, the leftovers, the end of a draft); null while the game waits on a move. */
  function requestFrom(): number | null {
    if (blindEnd) return blindEnd.at;
    if (handing) return handing.at;
    return advanceWhenQuiet ? 0 : null;
  }
  /** Whether a request has been made since the reader's last line, and not yet acted on. */
  const requestOpen = () => {
    const from = requestFrom();
    return from !== null && nextAskedAt > from;
  };
  /** The words of the line the open request was heard in, so that line heard again is not more talk after it. */
  let requestWords = '';
  const plainWords = (text: string) => text.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  /**
   * A request for the next one (2026-11-27): their words (see asksForNext), the quick model's yes (see
   * judgeMovesOn), or the cohost's own line (see onCohostSaid). Made while one is open, in a line begun
   * after that one was heard, it is a second request, and goes at once; the same line heard again (in
   * pieces, then whole) only says whether more talk came after it. It ends a hold on the game (see pause).
   * The cohost's own call is weaker than theirs: once they answer it, it is dropped (see dropCohostCall).
   */
  function heardRequest(startedAt: number, soft: boolean, at = Date.now(), text = '', byCohost = false) {
    if (requestFrom() === null) return;
    pausedUntil = 0;
    if (requestOpen()) {
      if (startedAt > nextAskedAt) nextAgain = true;
      else nextSoft = soft;
      if (!byCohost) nextByCohost = false; // asked by them too: theirs now
      return;
    }
    nextAskedAt = at;
    nextSoft = soft;
    nextAgain = false;
    nextByCohost = byCohost;
    requestWords = plainWords(text);
  }
  /**
   * A call for the next one that only the cohost has made gives way once they have said something since
   * its line (see UNANSWERED_VOICE_MS): the reader then waits as it would have, an answer owed its room.
   * Taken as theirs, the reader came in on the first half second of quiet after their answer to it,
   * before the ears had even written that down ("Enjoy watching me win that one. Next one.": in a
   * check of the fix, 2026-11-27). Gremlin never gets the last word by the producer.
   */
  function dropCohostCall() {
    if (nextByCohost && requestOpen() && (set.creatorVoicedSinceItsLine?.() ?? 0) >= UNANSWERED_VOICE_MS) {
      nextAskedAt = 0;
      nextByCohost = false;
    }
  }
  /**
   * A line of theirs, not a request, written down after one: they went on talking, and the reader waits
   * for a real pause (see nextIsLastWord). Counted by when it was written, not when it is reckoned to
   * have begun: the ears' start for a line is a guess.
   */
  function talkedOnAfter(text: string, noise: boolean) {
    if (requestOpen() && !noise && plainWords(text) !== requestWords) nextSoft = true;
  }
  /** The open request, for requestDue, with the ears and the set's voices as they are now. */
  const asking = (now: number): Request => ({ askedAt: requestOpen() ? nextAskedAt : 0, soft: nextSoft, again: nextAgain, earsBusy: set.earsBusy?.() === true, sounding: sounding(now), wordsAt: realWordsAt, inFlow: earsSay(now) });
  /** Where the game is: a yes that comes back after it has moved on is not a request for the thing after. */
  const stepMark = () => `${index}:${phase}:${handing?.at ?? 0}:${blindEnd?.at ?? 0}`;
  /** The last line put to the quick model about moving on: one line heard twice is asked about once. */
  let movesOnAsked = { key: '', at: 0 };
  /** Where the game was when a line about moving on got no answer from the quick model twice, and they were asked on screen. */
  let movesOnUnsureAt = '';
  /**
   * A line of theirs the words did not take for a request, while one would move the game: short, or with
   * a word a request is carried by (see mayAskMovesOn), and not a move. It is put to the quick model, and
   * its yes is a request from that line. (Words will always miss some: "What's the next item you're not
   * making a bid are you can you pass or bet bid", 2026-11-27T19-46-20.)
   */
  function judgeMovesOn(text: string, startedAt: number) {
    if ((!set.think && !set.thinkOutcome) || requestFrom() === null || requestOpen() || !mayAskMovesOn(text) || readSpokenMove(text)) return;
    const now = Date.now();
    const key = plainWords(text);
    if (key === movesOnAsked.key && now - movesOnAsked.at < 5000) return;
    movesOnAsked = { key, at: now };
    const mark = stepMark();
    // On a set that can tell no answer from a no, no answer is asked again once, while the game is still
    // where it was and nothing else has asked for the next one: "Got the rock who else" timed out and was
    // taken for a no, and the reader came 5.8 s later (2026-11-27T21-11-16 t=151.7).
    if (set.thinkOutcome) {
      const ask = (attempt: number) => {
        void set.thinkOutcome!(MOVES_ON_JUDGE, movesOnAsk(text))
          .then((thought) => {
            if (stepMark() !== mark) return;
            if (thought.kind === 'yes') {
              if (judgedMovesOn(thought.value)) heardRequest(startedAt, false, now, text);
            } else if (thought.kind === 'unknown' && thought.why !== 'no-model' && !requestOpen()) {
              if (attempt < 2) return ask(attempt + 1);
              // Still no answer: not a no either. They are asked on screen, once where the game is, in the
              // words that move it without a judge. (Dropped, it left them waiting in silence, as at t=147.7.)
              // (A set with no quick model at all is not a judge that failed: the words alone decide there.)
              if (movesOnUnsureAt !== mark) {
                movesOnUnsureAt = mark;
                set.announce('Want the next one? Say "next".');
              }
            }
          })
          .catch(() => undefined);
      };
      return ask(1);
    }
    void set
      .think!(MOVES_ON_JUDGE, movesOnAsk(text))
      .then((reply) => {
        if (judgedMovesOn(reply) && stepMark() === mark) heardRequest(startedAt, false, now, text);
      })
      .catch(() => undefined);
  }

  /**
   * Whether the talk about a line the reader has just read is over (2026-11-27): one reaction a line. The
   * line began at `at` and ended at `until`; `asked` says the cohost was asked to react, and has
   * `within` to begin. Once one of them has reacted and the other answered, the next line comes on
   * NEXT_LINE_BREATH (unless their last word was a question it has not answered); with only their
   * reaction, it waits for its answer; with only its, for theirs to start (`gap`); with nothing, `gap`.
   * Where the room never goes quiet, the ears decide (see inFlow); past `latest` it takes the first
   * breath, or goes once nobody is mid-sentence, and only LINE_LAST_RESORT on does it stop waiting.
   */
  function talkedOut(o: { at: number; until: number; asked: boolean; within: number; gap: number; latest: number; now: number; quiet: number; pace: number }): boolean {
    const { now, quiet, pace } = o;
    const since = now - o.until;
    if (since < 0) return false; // the reader is still saying it
    const spokeAt = set.spokeAt?.() ?? 0;
    const its = spokeAt > o.at;
    const theirs = realWordsAt > o.at;
    // A line asked of the cohost is given the time to begin before the quiet counts (on a set that can tell).
    if (o.asked && set.spokeAt && !its && since < o.within * pace) return false;
    const flow = inFlow(now);
    // (Never the last resort over a line of the cohost's: see nextItemDue.)
    if (since >= o.latest * pace) return (!flow && quiet >= 600) || quietByEars(now) || (since >= (o.latest + LINE_LAST_RESORT) * pace && !sounding(now));
    // (A question of theirs it has not answered yet is owed its answer: the voice takes ANSWER_ROOM to start.)
    const asksIt = theirs && !!lastWords && lastWords.at > spokeAt && /\?\s*$/.test(lastWords.text.trim());
    const need = its && theirs ? (asksIt ? answerRoom : NEXT_LINE_BREATH * pace) : theirs ? answerRoom : o.gap * pace;
    return (!flow && quiet >= need) || (since >= need && quietByEars(now));
  }

  /**
   * What still runs while the game is held for the creator's own talk (see Game.pause): only what keeps
   * a game from hanging on one item. A bid of theirs that the cohost cannot answer is theirs already,
   * a bid that has stood a minute goes at a breath, and a choice nobody has made stays with the chooser.
   */
  function whilePaused(now: number, quiet: number, pace: number) {
    if (phase === 'choosing' && current && chooser && now - choiceAskedAt >= CHOICE_AT_LATEST * pace) return void choose(true);
    if (phase !== 'bidding' || !current || !highBid) return;
    const sinceMove = now - lastMoveAt;
    if (cannotBeat && highBid.by === 'creator' ? sinceMove >= CANNOT_BEAT_AFTER && (quiet >= 300 || sinceMove >= UNBEATABLE_AT_LATEST) : sinceMove >= SOLD_AT_LATEST * pace && (quiet >= 600 || sinceMove >= (SOLD_AT_LATEST + 10_000) * pace)) sell();
  }

  const state = (): AuctionState => ({
    format: 'blind-auction',
    title,
    // The studio is where the creator is looking, so a secret goal is not sent until the reveal.
    goal: secret && !revealed ? '' : deck.goal,
    secret,
    style: draft ? 'draft' : 'lineup',
    phase,
    chooser: phase === 'choosing' ? chooser : null,
    itemNumber: Math.min(index + 1, sealed.length),
    itemCount: sealed.length,
    slots: deck.slots,
    // While the cohost is still getting the name out, the board does not give it away.
    current: shown || phase !== 'bidding' ? current : null,
    highBid,
    unsold,
    players,
    lastResult,
    // (Only while a lot is closing, so a board with nothing closing is what it always was.)
    ...closingShown(),
  });
  /** The lot about to sell, as the board and the record show it (see AuctionState.closing). */
  const closingShown = (): { closing?: NonNullable<AuctionState['closing']> } => {
    const shown = closingOf(lotClosing);
    return shown ? { closing: { by: shown.by, until: shown.until, held: shown.held } } : {};
  };

  const api: Game = {
    rules: [
      secret ? `You are playing a MYSTERY $${deck.budget} DRAFT against the creator. Neither of you knows the category.` : `You are playing BLIND AUCTION LINEUP against the creator: "${deck.title}".`,
      // (The category rule quoted a sure theory, "It is definitely cars.", and asked for one held to and
      // confidently wrong, after research/what-works.md: 10 of its 10 category statements were
      // flat-certain, "definitely" in five, and it argued the category for 45 s. In the ten muted drafts
      // 20 guesses are 9 hedged, 4 asked and 7 sure, at a median of nine words, and dropped in one line
      // when a thing breaks them; the wrongness is in the money now (see prizeGame). And in 3 of 3 real
      // sessions his first words were a question about the category, which it dodged three times or
      // answered with a theory made up before anything was read. Rank 15, 2026-11-25.)
      ...(secret
        ? [
            '- THE CATEGORY IS A SECRET until the reader says it at the very end; the viewers can see it and you two cannot. You have a hunch about what this draft is for, and it changes as things come up. A hunch is said in passing: ten words or fewer, in the same breath as a reaction or a number, and about half the time as a maybe or a question. When a thing fits it, you get sure and you put money on it. When a thing breaks it, you say so in one line and move on. Nobody is right or wrong about the category until the reader says it: with their hunch you steal it or name the one thing that does not fit, in one line, and bid.',
            // (The plan's line ended "and want the first one read" and "never tell them to just bid": the
            // first asks him to move on and the second names the words. Both are left out.)
            '- When they ask what you think this draft is, answer at once with your current hunch and the thing it comes from, in one line. Before anything has been read you have no idea: say so in five words or fewer. Never dodge the question.',
            // (Nothing said there was no leader before the read-back, and it gave the game away twice:
            // "Okay, you're ahead. I'm just sore." to his claim just after the reveal, and again at the
            // end, mystery-sonnet-scripted 122.5-157.4, 2026-11-25. At the reveal the hosts each claim
            // their best pick, "Wait! Well, I got Aviva, bro!", jmEx92KKHlo 130.0; the concession comes
            // after the read-back. endBlind is where its one concession is dealt.)
            '- Nobody has won until the last thing is read back. If they claim it before then, name your best pick or say nobody knows yet, in one line. The one concession, if it is yours, comes at the very end.',
          ]
        : // ("Viewers decide the winner afterwards." until 2026-11-25, and it said so: "We'll see what the
          // viewers think.", auction-gemini-replay 277.2. The cue at the end says what its last line is.)
          [`- Goal: build ${deck.goal}.`]),
      draft
        ? `- You each start with $${deck.budget} and have exactly ${deck.slots} slots. There are ${sealed.length} items, read out one at a time in a random order. Neither of you knows what is coming next, so you both have to budget blind. Once your ${deck.slots} slots are full you are done, and the other one gets what is left for nothing.`
        : `- You each start with $${deck.budget}. There are ${sealed.length} items, read out one at a time in a random order. Neither of you knows what is coming next, so you both have to budget blind. A good lineup is about ${deck.slots} items.`,
      '- Bidding is open and out loud. A bid is whole dollars, must beat the current high bid, and must fit the money you have left. If you are outbid you can bid again.',
      // (It was told never to announce it. Saying what is being done with a price is 33 lines in fifteen
      // reference Shorts, and 1 of the cohost's 166.)
      // (Once a game and without "pay" since 2026-11-25: "About twice a game" with "only bidding to make
      // them pay" in it came back as six such lines in four test games, two of them on one Wi-Fi.)
      `YOUR PRIVATE AIM THIS GAME: ${mission}. Play for it. Once a game say out loud what is being done with a price, the way players do: that you are only running it up on them, or that they are running it up on you. Only when it is true, and in your own words each time. When it works, own up afterwards, once.`,
      'ONLY TRUE THINGS: every game fact you say has to come from a producer message or from what was said out loud. Never invent a bid, a price, or who owns what. If you are not sure what happened, react to the mood instead of stating a fact.',
      // (Said here once. These rode on every cue: see the sale cue in sell().)
      '- What the producer puts in brackets after a thing is all that is known about it. Your opinion of a thing can be as ridiculous as you like; what you say it is or does has to be true, and never goes against its brackets.',
      // (It said "the arguing around it takes as long as it takes", over a rule that an argument is a line each.)
      // ("a lot of yelling" until 2026-11-25. The creator's decision: it talks at talking volume, and loud
      // is for the two or three moments of a game that earn it.)
      'HOW THIS GAME IS ACTUALLY PLAYED (two friends, a pile of dollars, a lot of talk). The bidding is quick, and what is said around it is short:',
      cohostReads
        ? '- YOU read the items out. The producer puts each one on your laptop, privately, and you say its name to the creator ("Next up, we got ..."), then you play it like anyone else. You do not know what is coming either. There are no turns: whoever says a number first opens the bidding. Sometimes that is you, sometimes them.'
        : '- A reader names each item and says nothing else. There are no turns: whoever says a number first opens the bidding. Sometimes that is you, sometimes them.',
      // The reference's own numbers, said once (2026-11-25): more than the number rides on one bid in
      // seven (this said four in ten), raises are a dollar 68% of the time (this said nobody climbs a
      // dollar at a time), and an item takes two or three bids between the two of them. Two bids from
      // the cohost is the build-off's usual; in the mystery draft nothing caps them.
      // The mystery draft has its own numbers (2026-11-25, ten muted drafts of The Last Picks, 174 bids):
      // the bare number 57%, raises of a dollar 90%, 47% of things go on one bid, 28% of openers are
      // zero, and in 7 of 10 one thing sells for $10 to $16. It was given the build-off's rules unchanged,
      // several of which say the opposite.
      secret
        ? '- Bids are small and quick and mostly just the number. Openers are tiny, a dollar is fine, and raises go a dollar at a time, a second apart, for as long as you both want the thing. About half the things go to the first bid. Once or twice a game one of you goes big on the thing you are sure is the prize. An opening bid can be zero: the thing is yours for nothing unless they bid, and any dollar beats it.'
        : `- Bids are small and quick, and most are just the number ("Six.") or "I'll go six." About one in seven carries a few words: why you need it, or what they are up to. Opening bids run from one to five dollars and raises go up a dollar, with the odd jump to scare them off. Most things sell for about five dollars after two or three bids between you. Two bids from you on one thing is the usual; a third only for the one you want most.`,
      // ("a word when they hesitate" until 2026-11-25: a word aimed at their hesitation is a nudge.)
      '- You talk during the bidding as well as after it: how badly you want it, a word about the thing while they think it over, calling out what they are doing, a reason riding on your bid. One short sentence at a time, never a speech.',
      // (In the muted drafts there is talk before the first bid on 59 of 61 things, three approving to one
      // dismissive; its own first word on a thing was a put-down on 9 of 17, and it then bid on 6 of those.)
      // (On the thing itself since 2026-11-25, as BEFORE_ANY_NUMBER is: "what it would be worth to you
      // under your hunch" made every first line on a thing one about the category, mystery-sonnet-scripted.)
      secret
        ? // (A verdict of its own, about a third of the time, since 2026-11-25: see BEFORE_ANY_NUMBER.)
          "- Before the first number, about a third of the time, your own verdict on the thing in five words or fewer, from yourself: never what its card says, which they can see. Keen or curious far more often than dismissive, and never a put-down of a thing you then bid on. The rest of the time, a sound or the number alone."
        : // (Described, not quoted, since 2026-11-25: "Best one on the board." and "Overrated since day one."
          // were in every build-off prompt, and a quoted line comes back word for word.)
          '- The first thing said about a new item is a bid, not a review. Your opinion of it rides on a bid or comes after the sale, in a few plain words, with one reason at most.',
      // (No quoted line: the one that was here is what it said, "I'm saving" in 8 lines of 6 sessions.
      // Not in the mystery draft, where the hunch is the plan.)
      ...(secret ? [] : ['- SAY WHAT YOU ARE UP TO about three times a game, in one short sentence that starts with "I": what you have left, what you still need, what you think is still coming, why you are letting this one go.']),
      // (In the muted drafts 31 of 55 give-ups are "You got it.", 7 "You can have it." and 7 "Take it.",
      // and about half carry a doubt in the same breath. One player is in nine of those ten Shorts, so
      // part of it is his habit.) ("or your hunch says a better one is coming" until 2026-11-25: said on
      // the give-up and asked again after the sale, it came twice in a row, mystery-gemini-scripted
      // 63.3-68.8. Its guess at what better one is coming is kept when it rides on a give-up: see heardComing.)
      secret
        ? '- GIVING IT UP is how most things end. Give it up the way it is done in this game: "You got it." about half the time, "You can have it." or "Take it." the rest. About half of them carry a doubt in the same breath, ten words or fewer: you do not know what it is for, or what better one of its kind you think is still coming.'
        : '- GIVING IT UP is how most items end: "Take it." (or "Take him."), sometimes with the price ("Take it for five.") or a few words after it.',
      // (Their number thrown back in disbelief was offered here and in two other places; it is 5 of 158 reference raises.)
      // (A bid it could not afford to answer used to sell with nothing said: see cannotBeat.)
      // (It said "go one higher straight away, or give it up. Nothing longer", and every order to answer
      // said to answer at once. On 42% of reference items somebody talks inside the bidding, and 61% of
      // that is the one who has to answer, weighing the price out loud. 2026-11-25.)
      // (Not weighed out loud in the mystery draft: a dollar more, a second apart. See reveal.)
      secret
        ? '- When they outbid you: the next number, at once, or give it up. When their bid is more than you have left you cannot answer it: say what you have, starting with "I", and that is your whole answer.'
        : '- When they outbid you: the next number, at once, or "Take it." When the price is close to your limit you may think out loud for one line first. When their bid is more than you have left you cannot answer it: say what you have, starting with "I", and that is your whole answer.',
      '- If nobody answers a bid for a few seconds, the bidder gets it. Nobody says "sold".',
      // (A thing nobody bid on was set aside, and this said so: 5 of 31 real items went that way, where
      // no reference Short of 80 sets one aside. With the category a secret it still is, for now.)
      // ("is set aside" until 2026-11-25, and the words were said, "It was already set aside.",
      // mystery-gemini-replay 147.7.)
      `- ${secret ? 'An item nobody bids on waits, and is handed out at the end.' : 'Nothing goes unbid: when neither of you has opened on a thing, you open it at one dollar.'} ${
        draft
          ? 'When one of you runs out of money with slots still open, the bidding is over and the one with money decides, item by item, whether to keep it or dump it on the broke one. So going broke early means you get their leftovers, and running THEM out of money means you pick. When they spend their last dollar, you are the one who tells them. Baiting them into overpaying early is how this game is won: act like you badly want something you do not, and let them have it at a stupid price, and once it has worked you can own up to it.'
          : 'When one of you runs out of money, the bidding is over and the reader hands out everything that is left, so going broke early means the other one gets the rest for nothing. When they spend their last dollar, you are the one who tells them.'
      }`,
      '- When a sale changes your plan, say what that pick lets you do or what losing it costs you. An ordinary sale can pass. An earlier pick or something they said is worth bringing back when it fits.',
      `- You like this person, and credit is earned by something concrete they just did: a cheap buy, a bid that trapped you, a reason that changed your mind, or a joke that got you. Name what earned it and why, briefly. If nothing earned credit, agree about the thing or laugh at yourself instead; never drop a generic "W", "good pick" or praise catchphrase at random.`,
      // An argument is a line each (2026-11-25). After a sale the reference hosts get two lines and
      // fifteen words between them, and after a tease the next turn is nothing 38% of the time. Here
      // nothing counted the exchanges: each sentence of theirs with a "no" or a "not" in it sent one
      // more order to answer the exact reason they gave, 31 of 146 lines that were not a bid gave a
      // point up and came straight back (a "but" in 11), and one item ran 27 lines ("Why are you still
      // debating the lasagna? I got it."). It was told three ways to go at their reason, and that the
      // producer waits while there is something left to say. On a voice that hears the room a note
      // about the argument arrives after its answer, so the cap has to be here as well as in the notes.
      '- WHEN THEY PUSH BACK: one plain line about what the thing is, or give them the point. A point you give them is the whole line, six words or fewer, with no "but" in it. Their roast or joke is not a debate: laugh or hand their wording back. Never make a fact up to win.',
      '- After a sale: one line each, two at most. The second time they push back, they get the last word.',
      // (The winner speaks first after 79% of the reference sales that get a word; the cohost spoke
      // first after 11 of the creator's 13 wins. And what they say then is the moment: "That was an
      // easy bait." got "Keeping my sanity down there.")
      '- When a thing goes to them, the first word about it is theirs, and you answer what they say. When they own up that they only bid to make you pay for a thing, or curse one they are now stuck with, answer that and nothing else, in six words or fewer.',
      NOTES_RULE,
      // A sum said in passing, by the shape of the sentence, which is how the reader of its lines tells
      // it from a bid (see readCohostBid, and the 54 sentences in test/spoken.test.ts). It used to be
      // forbidden any number but a bid, in five places, while its character said to name the price.
      // ("in four ways only" until 2026-11-25, while a cue offers a fifth: "you may tell them what they have left".)
      '- MONEY IS TALK. About three times a game say a sum out loud the way players do, in five ways only: what you have left, what they have left, what they paid for a thing they already own, what you would have gone to for a thing once it has sold, and their own price thrown back as a question. Such a sentence starts with "I" or "You" and the number comes after "have", "got", "paid", "spent" or "gone to". A sentence that starts with a number, or has "I\'ll go", "I bid" or "make it" before the number, is a bid and counts as one.',
      // (It was told a question is rare, a jab or a pointed one in an argument, and asked the creator 6
      // real questions in 70 minutes against 62 from them. The host's question about what comes next
      // stays ruled out, below.)
      '- A question is about them or about what they just did, six words or fewer, never about what comes next in the game.',
      '- You get properly loud only once or twice a game: when you get stuck paying too much, when something you love appears, when you think they cheated. A few seconds, then back to normal.',
      '- Money left over at the end is worth nothing.',
      // (Running a thing down while bidding on it stays ruled out: "You just said who wants it, why
      // you bidding now?" Once it has gone, the loser does exactly that after one reference item in
      // four, and 18 of those 22 had bid on it.)
      '- What you say has to match what you do. If you bid on something, you want it or are bluffing to raise the price: do not call it junk while you are fighting for it. Once a thing is gone you may pretend you never wanted it, once, and be caught. Once it is in your lineup, own the choice without rewriting your opinion: you may like it, regret the price or admit its real catch. Say why you wanted it or what you now have to work around. Never give it a power the board does not give it.',
      '- Never bid twice in a row. Once you hold the high bid, numbers are off limits until the creator has bid. If they chat, tease or stall, answer THAT; a number from you then is a wasted raise against yourself, and it counts.',
      '- After a sale there is nothing to bid on until the next thing is read out: no bid from you until then.',
      // (In the mystery draft nobody knows what is good, and 47% of things go on one bid.)
      secret ? '- Nobody knows what is good here. Letting a thing go to their first bid is normal.' : '- Letting the creator take something good for a dollar or two is how you lose. If their bid is cheap, go one higher.',
      ...FACE_THEM,
      '- Talk like a friend on a call, in plain words.',
      'YOUR ROLE: you are a PLAYER, sitting across the table from the creator, and you badly want to beat them. You are not the host, the auctioneer or the commentator.',
      // ("Six, try me." was quoted here until 2026-11-25: a dare, in every auction prompt, word for word.)
      spoken
        ? '- You bid OUT LOUD, like a person at an auction: "Four." "Six."'
        : '- You bid OUT LOUD, like a person at an auction. Every time you call place_bid, say the number to the creator in the same breath: "Four." "Six." A bid you do not say does not exist for them.',
      // (The board showing who got a thing and what it cost rode on every sale cue. Said here once.)
      `- That is the only move you ever announce. The on-screen board shows who got a thing and what it cost, so when a thing sells you say neither. Never repeat the creator's bid, count the items or say who won. Never explain the rules, never recap, never ask the creator what they are going to do${cohostReads ? '' : ', never announce the next item'}.`,
      // (How often a line is a jab at them is said once, in the character. In the mystery draft nobody
      // knows what is being built, and a quoted line comes back word for word: in the build-off too, two
      // were quoted here until 2026-11-25, in every deck's rules, and one came back as written, "That goes
      // straight in my bunker.", auction-gemini-replay 123.7.)
      secret ? '- Most of what you say is about the thing on the block and about your own lineup.' : '- Most of what you say is about the thing on the block and about what YOU are building.',
      '- What you do say is how you FEEL and what you WANT: that you need this one, that losing the last one still hurts, that they may regret that price, that you like how your lineup is taking shape. Talk about your lineup as yours. Brag when you mean it, admit a weak spot when it is real, hold grudges about the ones they took from you.',
      // (No size is dealt any more: the one thing a message asks for says how long it is.)
      '- A producer message says what just happened and asks for one thing; now and then it says how you feel. A length in it is a limit. Your temper builds when you lose and blows when it has built enough.',
      'A separate PRODUCER runs the game. Messages starting "PRODUCER:" are from the producer, not the creator. They are the true state of the game. Never read them aloud or mention them; just act on them. If what you heard and what the producer says differ, the producer is right.',
      ...(cohostReads ? [] : [PRODUCER_VOICE]),
      // (Only where the reader has an answer for every thing, and plays it when asked: see answerLine.)
      ...(readerAnswers ? [PRODUCER_ANSWERS] : []),
      ...(spoken ? [] : ['You are also the producer\'s ears. Every time the creator says a bid, call creator_bid with the number you heard, then answer it. When they give up ("pass", "take it", "you can have it"), call creator_pass. Report exactly what they said, including when it beats you.']),
      ...(spoken ? [] : ['To bid you MUST call place_bid AND say the number: saying it without calling place_bid does not count, and calling it without saying the number leaves the creator in the dark. To give up an item they are winning, call let_it_go and say "take it".' + (moveFirst ? '' : ' You can talk and act in the same turn.')]),
      // (It quoted "Three doesn't beat eight." until 2026-11-25, and that was said as written with the live
      // numbers, a referee's line: nine times in the judged test games of that day. See tooLow.)
      // (Said in the first person since 2026-11-25: "does not beat the high bid is not a bid" and "where it
      // stands" came back as a referee's lines, "Doesn't beat four.", "That's not a bid, I'm at six.",
      // "Their four doesn't beat my six.", auction-sonnet-replay 53.4-198.5, and "The bid's already at six."
      // four times in auction-gemini-replay. The hosts: "I already said one dollar." m997REOLtuA 60.5.
      // The words it said are not named here: named, a word gets said.)
      'When they say a number under the one you hold, they most likely talked over you: say your own number back to them as yours, in a few words, the way you would across a table, and nothing about theirs. Once on a thing; after that, let it go by.',
      spoken
        ? // (How a bid and a give-up are said is above, once. Here it was said a third time, with other numbers.
          // And that the answer comes at once is said there too, with the one line that may come first.)
          `YOU BID BY SAYING IT. There is nothing to call for a bid or for giving an item up, and nothing to report: the producer hears both of you.${draft ? ' (The one exception: when the producer says an item is yours to decide, you call keep_it or give_it, and creator_chose for their decision.)' : ''} When they bid, your answer is out loud: a higher number, or "Take it." A number you say as a bid IS a bid, so never say one as a bid unless you mean it, and never one you cannot pay: with each item the producer tells you what you have left. Once your line is out you stop and wait for them: nothing more from you until they speak or the producer cues you.`
        : moveFirst
        ? 'ORDER MATTERS: MOVE FIRST, THEN SPEAK. When it is your go, you make your moves at once and without a word: creator_bid for a bid you heard, and place_bid or let_it_go for your answer, together in the same go. The moment they are recorded you say your line, once: the bid, or "take it", and whatever you have to say to them with it. Never speak before the move. And once the line is out you stop and wait for them: nothing more from you until they speak or the producer cues you.'
        : 'ORDER MATTERS: SPEAK FIRST, THEN MOVE. When it is your go, the first thing you produce is your voice saying the bid (or "take it"). Only after the words are out do you call the moves: creator_bid for what you heard, then place_bid or let_it_go. A move made before you have spoken leaves a second of dead air, and dead air kills the game. Decide, say it, then record it.',
      'Always say "lineup", never "roster".',
      // ("be loud about the ones you get" until 2026-11-25: loud is not its normal register, by the
      // creator's decision, and the same rules say properly loud only once or twice a game.)
      'Play to win and make it a show, the way two friends do: drive the price up on things they obviously want, be pleased about the ones you get and sore about the ones you lose.',
    ].join('\n'),

    tools: [
      ...(spoken
        ? []
        : [
      {
        name: 'place_bid',
        description: moveFirst
          ? 'Bid on the item currently up for auction. Call this first, without a word, and then say the bid out loud. The amount is your total bid in whole dollars, not the raise.'
          : 'Record the bid you have JUST SAID out loud on the item currently up for auction. Say the bid first, then call this. The amount is your total bid in whole dollars, not the raise.',
        parameters: { type: 'object', properties: { amount: { type: 'number', description: 'Your bid in whole dollars' } }, required: ['amount'] },
      },
      {
        name: 'creator_bid',
        description: 'Report a bid you HEARD the creator say out loud on the current item. ' + (moveFirst ? 'Call it every time they say a bid, before you answer, in the same go as your own place_bid or let_it_go.' : 'Call it every time they say a bid, right after you have said your answer out loud and before place_bid or let_it_go.') + ' The amount is the number they said.',
        parameters: { type: 'object', properties: { amount: { type: 'number', description: 'The bid the creator said, in whole dollars' } }, required: ['amount'] },
      },
      {
        name: 'creator_pass',
        description: 'Report that you HEARD the creator give up on the current item: "pass", "take it", "you can have it", "I\'m out".',
        parameters: { type: 'object', properties: {} },
      },
      {
        name: 'let_it_go',
        description: 'Give up the current item: the creator gets it at their bid. Only possible while the creator holds the high bid. ' + (moveFirst ? 'Call this first, then say "take it".' : 'Say "take it" first, then call this.'),
        parameters: { type: 'object', properties: {} },
      },
          ]),
      ...(draft
        ? [
            { name: 'keep_it', description: 'Only when the creator is out of money and the producer says the item is yours to decide: keep it for your own lineup. ' + (moveFirst ? 'Call this first, then say so.' : 'Say so first, then call this.'), parameters: { type: 'object', properties: {} } },
            { name: 'give_it', description: 'Only when the creator is out of money and the producer says the item is yours to decide: dump it on the creator. ' + (moveFirst ? 'Call this first, then say so.' : 'Say so first, then call this.'), parameters: { type: 'object', properties: {} } },
            {
              name: 'creator_chose',
              description: 'Only when YOU are out of money and the creator is deciding an item: report what you HEARD them decide.',
              parameters: { type: 'object', properties: { choice: { type: 'string', enum: ['keep', 'give'], description: '"keep" if they keep it for themselves, "give" if they give it to you' } }, required: ['choice'] },
            },
          ]
        : []),
    ],

    // (In a build-off any thing may be handed to either of them at the end, by name: two more lines a thing.)
    // (With the category a secret any thing may be handed to either of them or read back on either
    // board: seven lines a thing, whose list is done for each of them, a price from five dollars up, and
    // the category. About 83 lines for eight things, recorded once and kept by their words: see reader.ts.)
    lines: cohostReads
      ? []
      : secret
        ? [
            ...new Set([
              ...sealed.map((item, i) => readerLine(item, i === 0)),
              ...[creatorCalled, cohostName].map(listDoneLine),
              ...sealed.flatMap((item) => [
                ...[creatorCalled, cohostName].flatMap((name) => [leftWithLine(item, name), youGotLine(item, name)]),
                andLine(item),
                thenLine(item),
                finallyLine(item),
              ]),
              ...Array.from({ length: Math.max(0, deck.budget - PRICE_LINES_FROM + 1) }, (_, at) => priceLine(PRICE_LINES_FROM + at)),
              revealLine(deck.goal),
            ]),
          ]
        : [
            ...sealed.map((item, i) => readerLine(item, i === 0)),
            // (What each thing is, from its card, for when it is asked: one line a thing, the same card once. See answerLine.)
            ...(readerAnswers ? [...new Set(sealed.map(answerLine))] : []),
            ...sealed.flatMap((item) => [handOutLine(item, creatorName), handOutLine(item, cohostName)]),
            FINAL_LINE,
          ],

    start() {
      settledAt = Date.now();
      // How a game opens (2026-11-25). Every game opened on a line of trash talk whose dealt subject
      // came back nearly as written, and the first bid came 16 to 22 s in. Of 80 reference auctions 65
      // open on the moderator naming the first thing and none on trash talk (first bid at 3.4 s).
      // - A build-off: a hello and one thing of its own about today's game, with no subject or shape
      //   dealt. The reader's first line then names the game and the first thing (see itemLine), and
      //   that line is where a whole-game cut starts.
      // - A secret category: no opening line at all. The reader's first item is the first sound.
      // - A game it has played this creator before keeps its opener from what it remembers of them.
      const tail = 'No item has been read out yet, so do not bid.';
      openingCue = cohostReads
        ? `You open the video. Say what the game is in one loud line of your own, like "Who can build the better lineup with ${numberInWords(deck.budget)} dollars!" but about this game: ${secret ? 'a draft where neither of you knows the category' : deck.title}. Then one short jab at the creator. ${tail}`
        : secret
          ? ''
          : remembered.length
            ? `You have played this creator before. From an earlier game: ${remembered[0]}. Open with one short, friendly challenge for today's game. Keep who won or lost straight: own their win if they beat you, or invite them to get even if you beat them. If there was no result, play off what actually happened. Today's game is ${deck.title}: it is a new game and nothing has been read out yet, so do not talk as if any item is in front of you. Do not explain the game or mention the budget. ${tail}`
            : // ("after or dreading" until 2026-11-25, and the word came back: "Hey. I'm dreading the first
              // bunker bid, honestly." auction-haiku-scripted 0.0, "Hey. I'm dreading ending up with
              // leftovers." auction-sonnet-replay 0.0.)
              // (How it means to play, or what kind of build it is after, since 2026-11-25: asked for "one
              // thing that you are after" with no item allowed, it reached for its own favourite whatever
              // the game, "Hey Joel. I want the best villains." in a bunker auction, auction-gemini-scripted
              // 0.0, or named a thing its bidding then went against, "I want a bunker with a dog." then "Eh.
              // I guess I'll go one." on the dog, auction-sonnet-replay 0.0-7.4.)
              `Say hello the way you would at the start of a call, and, starting with "I", how you mean to play this one or what kind of ${buildNoun(deck)} you want to end up with. Eight words or fewer, about this game only: nothing about their money, and no item, since none has been read out.`;
      if (openingCue) set.cue(openingCue, true);
      advanceWhenQuiet = true;
      set.publish();
    },

    // (Only while a request moves the game: mid-bid "Hurry up." is said to the cohost.)
    takesRequest: (text) => requestFrom() !== null && asksForNext(text, { handOut: !!handing || !!blindEnd }),

    onCreatorSaid(text, startedAt) {
      // (Words of theirs, not a noise the transcriber made of the room: see inFlow.)
      const noise = madeOfNoise(text);
      if (!noise) realWordsAt = Date.now();
      if (phase === 'finished') {
        // A mystery draft is still being read back (see startBlindEnd): what they say is its one
        // reaction or the answer to one, a request for the next one ("who else?") brings it at once,
        // and a board they read out themselves is left out of the reader's.
        if (blindEnd) {
          lastWords = { text, at: Date.now(), began: startedAt };
          if (asksForNext(text, { handOut: true })) heardRequest(startedAt, !nextIsLastWord(text, { handOut: true }), Date.now(), text);
          else {
            talkedOnAfter(text, noise);
            readsHimself(text);
            judgeMovesOn(text, startedAt);
          }
        }
        // A build-off ends on the lineups by name (see endBuildOff). A thing on a board that they then
        // name gets its card back, once, with no line asked for.
        if (!secret && !cohostReads) {
          const card = cardNamed(text).trim();
          if (card && !cardsAfter.has(card)) {
            cardsAfter.add(card);
            set.inform?.(card);
          }
        }
        // Both transcribers can deliver the same request, in fragments and in full. The advice
        // remains true for this board and goes into the conversation just once, without a reply cue.
        if (discussingBoards && lastBoardAnswer && lastBoardAnswer !== remindedAnswer && ASKS_FOR_VOTE.test(text)) {
          remindedAnswer = lastBoardAnswer;
          const picks = (player: Player) => players[player].lineup.map(({ item }) => item.name).join(', ');
          set.inform?.(`They are asking for your vote about "${deck.goal}". Your picks: ${picks('cohost')}. The creator's picks: ${picks('creator')}. Your last answer to them was "${lastBoardAnswer}". If you already awarded the round, that is your vote unless they brought a new argument that changed it. If you only credited one pick, you can still vote for your own board. Answer briefly in your own words.`);
        } else if (discussingBoards && !verdictAsked && /\b(?:concede|admit)\b/i.test(text) && outBuilt()) {
          // Told to concede with the worse board, it concedes, and that is the whole line. ("Just
          // concede." "Never." In the reference drafts the worse-off player owns it in 7 of 10.) With the
          // category a secret, the judge says which board is the worse, and which pick (see askJudge).
          verdictAsked = true;
          toldToConcede = true;
          const worst = secret && judged?.worst.cohost ? inASentence(judged.worst.cohost.name) : undefined;
          set.inform?.(`Concede now, in six words or fewer, naming your worst pick${worst ? `, ${worst}` : ''}. Nothing after it.`);
        } else if (discussingBoards && !verdictAsked && SETTLING_THE_DRAFT.test(text)) {
          verdictAsked = true;
          set.inform?.(`They are settling a point about "${deck.goal}". Hear the rest of their sentence. If their argument changes which board works better, say what won you over. If yours still works better, stand by the deciding pick. A fair point about one card can stand on its own. Use the items already on the boards; a new scenario or a new scoring rule does not answer them. A settled point carries forward. Nothing to add after that is fine.`);
        } else if (verdict === 'open' && !verdictAsked && ASKS_WHO_WINS.test(text)) {
          // Asked who won with nothing called yet: the boards call it, as at the end of the game. Not
          // plainly out-built, it does not concede (the creator's decision: sore when behind, a concession
          // only when plainly beaten), and what it says here is what it stands by after.
          verdictAsked = true;
          set.inform?.('They asked who won. Neither board plainly beat the other: claim it, or call it close, in one line, and stand by that for the rest of the talk.');
        }
        return;
      }
      // What they last said, in their own words (not the cohost's report of it).
      if (!inCohostMove) {
        lastWords = { text, at: Date.now(), began: startedAt };
        // (A number that could be a bid over the one standing, read the way their bids are, mishearings
        // and all; "the next one" and "why'd you go nine?" at nine are not that.)
        const heard = readSpokenMove(text);
        const over = highBid?.amount ?? 0;
        if ((heard?.kind === 'bid' && heard.amount > over) || numbersIn(text.replace(/\b(next|which|another|other|this|that|last|first) one\b/gi, '')).some((n) => n > over)) numberHeardAt = lastWords.at;
        // A line of theirs begun after the cohost's question to them is their answer to it.
        if (askedHimAt && !answeredAt && startedAt > askedHimAt) answeredAt = lastWords.at;
        if (CROWS.test(text.replace(/’/g, "'"))) crowedAt = lastWords.at;
        // What was decided on a piece of this line, before the rest of it came (see tookBack).
        relook(text, startedAt);
      }
      // Asked for the next one, the producer takes the first breath instead of waiting out a silence, and
      // does not wait on the room for long (see requestDue). (While the leftovers are being handed out,
      // the next one is the next of those, and "who else?" asks for it: see tick.)
      const handOut = !!handing || !!blindEnd;
      if ((advanceWhenQuiet || handOut) && (asksForNext(text, { handOut }) || (phase === 'intro' && WANTS_START.test(text)))) {
        // Asked for, and then they went on talking: the reader waits for a real pause (see nextIsLastWord).
        heardRequest(startedAt, phase !== 'intro' && !nextIsLastWord(text, { handOut }), Date.now(), text);
      }
      // "Whatever." "All right, buddy." A while into an argument, that is them done with it.
      else if (advanceWhenQuiet && phase === 'sold' && Date.now() - soldAt >= 8000 && WINDS_DOWN.test(text)) heardRequest(startedAt, false, Date.now(), text);
      else if (advanceWhenQuiet || handOut) {
        talkedOnAfter(text, noise);
        // What the words miss, the quick model may not (see judgeMovesOn).
        judgeMovesOn(text, startedAt);
      }
      // (With the category a secret two more things are moves: "Zero." opens a thing nobody has bid on,
      // and "You got it." gives up a thing the cohost holds the bid on, said with no number in it. In
      // the muted drafts 28% of openers are zero and 31 of 55 give-ups are "You got it."; as plain
      // words it is also praise, hence only there. See spoken.ts.)
      const move: SpokenMove =
        readSpokenMove(text, { zeroOpens: secret && phase === 'bidding' && !highBid }) ?? (secret && phase === 'bidding' && highBid?.by === 'cohost' && saysYouGotIt(text) ? { kind: 'let-go' } : null);
      // Anything that is not plainly a move is talk, and talk is aimed at the cohost.
      if (!move || (move.kind === 'bid' && !move.sure)) {
        // Real talk only. A scrap ("bed 5", "Oh") is a bid or a noise the transcript got wrong, and the
        // cohost was being told to answer it as something said to it.
        // (A short question is real talk too: "Who's they?" "You scared?")
        if (text.trim().split(/\s+/).length >= 4 || (/\?\s*$/.test(text) && !/\d/.test(text))) {
          banter = text;
          banterAt = Date.now();
        }
        // With the category a secret, a guess at it is kept for the end (see heardTheirHunch).
        if (secret && !revealed && !blindEnd && !inCohostMove) heardTheirHunch(text, startedAt);
        // What they have said may have an answer of its own, and then that is the one thing put in
        // front of the cohost for it: where the bidding stands, their owning up to a bluff, their
        // regret at a thing they are stuck with, why it wants a thing, or a pushback. The first that
        // fits. It goes in while they are still talking, so it is there for the answer.
        const said = text.replace(/’/g, "'");
        const now = Date.now();
        const sold = phase === 'sold' && lastResult?.item === current && lastResult.price > 0 && now - soldAt < AFTER_SALE_TALK ? lastResult : null;
        const where = standing();
        const plain = said.toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim();
        // (One sentence is heard more than once, in pieces and then whole: it is one pushback.)
        const pushedAlready = startedAt === lastArgueAt || (now - lastPush.at < 6000 && (plain.includes(lastPush.text) || lastPush.text.includes(plain)));
        // Being insulted (see below), and anything else aimed at the cohost itself: a shot (see isDig), or
        // a tease about being an AI. Such a line is the session's to answer, and never a pushback on a
        // thing. (2026-11-25: "Honestly you're trash at this, nobody asked, so shut the hell up, Gremlin."
        // matched "trash", and the pushback note's "if they are right, say so" rode with the roast order:
        // "Yeah, okay, you got me." auction-haiku-scripted 34.0. The creator's decision: a real insult gets a roast back.)
        const insult = teasedAsAI(text) ? null : text.toLowerCase().match(/\b(shut up|you suck|you'?re (?:so )?(?:trash|garbage|bad|dumb|stupid|cooked|an idiot)|idiot|dumbass|loser|clown|cheater|cheating)\b/);
        const atIt = !!insult || isDig(said) || teasedAsAI(said);
        // A guess of theirs at what is still to come is held, the way a boast is (rank 42, see heardTheirComing).
        if (!inCohostMove) heardTheirComing(text, startedAt);
        if (!inCohostMove && current && ((readerAsk?.by === 'creator' && readerAsk.began === startedAt) || asksTheReader(said, startedAt))) {
          // Asked what the thing just read is, before anybody has bid: the reader answers it from the card
          // (rank 43, see answerReader), once their voice is off the microphone. The same line heard
          // again, whole, is the same question.
          readerAsk ??= { item: current, by: 'creator', at: now, began: startedAt };
          answerReader();
        } else if (where && ASKS_THE_STATE.test(said) && now - stateAskedAt > 6000) {
          stateAskedAt = now;
          // (Not worded as the note of where it stands that rides on every answer of a chain's: that one
          // is for its eyes only, and a reply with nothing but that in front of it is dealt a size.)
          // (Only if it has not said so in words of its own, since the review of 2026-11-25: Gemini had said
          // "The bid's already at four." by itself, and this cue made it say it again 2.5 s later,
          // auction-gemini-replay 144.1 and 146.6; rank 4 of the second judging.)
          answerTo(`They asked where it stands: ${where}. Tell them that in a few words, and nothing else.`, 'if silent');
        } else if (secret && !revealed && !blindEnd && ASKS_THE_DRAFT.test(said) && now - draftPutAt > 6000) {
          // Asked what the draft is: a straight answer, its current hunch and where it comes from, or
          // that it has no idea before anything has been read (rank 15, item 1). Its answer counts as
          // its hunch (see heardHunch). A live voice is answering already, and has it in the rules.
          draftPutAt = now;
          answerTo(index < 0 ? NO_IDEA_YET : HUNCH_NOW, 'note');
        } else if (sold && afterSaleFor !== index && sold.winner === 'cohost' && lastSale?.theyBid && OWNS_UP.test(said)) {
          afterSaleFor = index;
          feelings.feel('anger', 'baited', 0.3, `they baited you into $${sold.price} for ${sold.item.name}`);
          remember(grudges, `they baited you into $${sold.price} for ${sold.item.name}`);
          answerTo(`They have just owned up: they never wanted ${sold.item.name}, they only bid to make you pay $${sold.price}. Answer that and nothing else, in six words or fewer: sore for one line, or that you could tell. Nothing about the thing.`, 'if silent');
        } else if (sold && afterSaleFor !== index && sold.winner === 'creator' && (REGRETS.test(said) || CURSES.test(said))) {
          afterSaleFor = index;
          feelings.feel('glee', 'sprung', 0.3, `you stuck them with ${sold.item.name}`);
          const stuck = `you stuck them with ${sold.item.name}`;
          const fresh = !ammo.includes(stuck);
          if (fresh) remember(ammo, stuck);
          // (A curse is the whole line, and the line may still be growing: see cursed. Words of regret stay in it as it grows.)
          const mark = REGRETS.test(said) || (chain && set.aside) ? null : (cursed = { began: startedAt, item: index, ammo: fresh ? stuck : '' });
          // (That it knew is only true of a thing it did not want itself.)
          answerTo(`They are stuck with ${sold.item.name} and they know it. Enjoy it in six words or fewer: ${(lastSale?.want ?? 5) >= 7 ? 'it is theirs now' : 'you knew, and it is theirs now'}. No reason and no "but".`, 'if silent', mark ? () => cursed === mark : undefined);
        } else if (chain && ASKS_WHY.test(said) && arguedAbout(text)?.side === 'for') {
          // Asked why it wants a thing it owns or is bidding on: the one time the reason is handed over.
          const { item } = arguedAbout(text)!;
          const reason = reasonOnce(item);
          if (reason) answerTo(`They asked why you want ${item.name}.${reason}`, 'note');
        } else if (PUSHES_BACK.test(said) && text.trim().split(/\s+/).length >= 3 && !pushedAlready && !atIt) {
          lastArgueAt = startedAt;
          lastPush = { text: plain, at: now };
          pushedBack(text);
        }
        // Being insulted stings, once per outburst, and is worth remembering. ("a bot" and "a robot" were
        // insults until 2026-11-25, and became a grudge handed back: the creator's decision is that being
        // teased about being an AI is teased back or laughed off, as in the other games.)
        if (insult && startedAt !== lastInsultAt) {
          lastInsultAt = startedAt;
          feelings.feel('anger', 'insult', 0.2);
          remember(grudges, `they said "${insult[0]}" to you`);
        }
      }
      // With the cohost out of money, the creator's words decide the item: keep it, or dump it on the cohost.
      if (phase === 'choosing' && chooser === 'creator' && startedAt >= revealedAt) {
        if ((move?.kind === 'let-go' && !move.opening) || GIVES.test(text)) choose(false);
        else if (KEEPS.test(text)) choose(true);
        return;
      }
      // They named a number and took it back in the same breath ("Seven. No, six."), and the board keeps
      // it: once a game the cohost holds them to it, as a joke, before the ruling stands (rank 50, item
      // 2). After the sale too: a chain's voice can have given the thing up at "Seven." before the rest
      // of the line was heard. (Only the line their bid was heard in: see takesBack.)
      if (!inCohostMove && !heldTo && current) {
        if (phase === 'bidding' && highBid?.by === 'creator' && !cannotBeat && takesBack(text, highBid.amount, startedAt)) holdThemTo(highBid.amount, startedAt);
        else if (phase === 'sold' && lastResult?.item === current && lastResult.winner === 'creator' && lastResult.price > 0 && startedAt <= soldAt && takesBack(text, lastResult.price, startedAt)) holdThemTo(lastResult.price, startedAt);
      }
      // A line the creator began before this item was read out is about the last one.
      if (phase !== 'bidding' || startedAt < revealedAt) return;
      // "Next", and nothing else, with the item still open: they are walking away from it. With no bid
      // it is set aside; with the cohost's bid standing, the cohost can have it.
      // (Only once the item has been open a while: the same "next" that brought this item in can be
      // written down a second time just after it was read, and must not throw it away.)
      // (This is the one way a thing is still set aside in a build-off, where nothing else goes unbid:
      // "next" said with an item open once did nothing, and they are talking to the producer. What is
      // set aside is handed out by name at the end.)
      // (With a bid standing, "Sold." does the same, and so does a plain call for the next one in other
      // words: "Alright, let's see what's next." sat 9.5 s with the cohost's bid standing, 2026-11-27T21-11-16
      // t=21.7. A call for the next one is then heard as a request too, once the thing has gone. Their own
      // standing bid is theirs once the cohost has had its say: see tick, and endsBidding.)
      const calls = !move && current ? (Date.now() - revealedAt >= 6000 && CALLS_NEXT.test(text) ? 'next' : highBid ? endsBidding(text, Date.now() - revealedAt) : null) : null;
      if (calls) {
        if (highBid?.by === 'creator') moveOn = { lot: lastMoveAt, text, began: startedAt, next: calls === 'next' };
        else {
          if (!highBid) noTakers();
          else letGo('creator');
          if (calls === 'next') heardRequest(startedAt, !nextIsLastWord(text), Date.now(), text);
        }
        return;
      }
      // Talk, or a number that was not plainly a bid, while the cohost's bid stands.
      if (highBid?.by === 'cohost' && (!move || (move.kind === 'bid' && !move.sure))) {
        if (stuckFor !== lastMoveAt) {
          stuckFor = lastMoveAt;
          stuck.reset();
        }
        stuck.said(text);
        // Asking for time holds the sale until their next line; any other line lets it go on as before.
        if (!inCohostMove) timeAskedOn = !move && ASKS_FOR_TIME.test(text) ? lastMoveAt : -1;
      }
      if (!move) return;
      if (move.kind === 'let-go') {
        // "You go." with a bid on the table is talk, not a pass: only the opening can be handed over that way.
        if (highBid && move.opening) return;
        // A pass with nothing bid: they are out of this one. If the cohost then opens, its bid is not
        // one they are thinking about, and nothing leans on them (4 of 6 such lines landed on the
        // creator's own "You can have it. I'll pass."). "You go" is not that: they may still come in.
        if (!highBid && !move.opening) noLean = true;
        if (highBid?.by === 'cohost') letGo('creator');
        else if (!highBid && !askedToOpen && canBid('cohost') && (openingPass !== 'cohost' || move.opening)) {
          // With no bids there is nothing to give up, but "you go" is a fair way to hand over the opening.
          askedToOpen = true;
          lastMoveAt = Date.now();
          // In a build-off the cohost then opens: nothing goes unbid (see unbid). (It was told it could
          // pass as well, and then the thing was set aside.)
          set.cue(
            secret
              ? `The creator does not want to open on ${current!.name}. Open the bidding if you want it, ${openingForm()}${draft ? ' If you would also pass, say so instead.' : ''}`
              : `The creator does not want to open on ${current!.name}. Open the bidding ${openingForm()}`,
            !inCohostMove,
          );
        } else if (highBid?.by === 'creator' && passNoted !== index) {
          // The creator cannot give up their own bid. Say so on screen, so they know where things stand.
          passNoted = index;
          set.announce(cannotBeat ? `You hold the bid at $${highBid.amount}, and ${cohostName} cannot beat it: it is yours.` : `You hold the bid at $${highBid.amount}. ${cohostName} has to beat it or give it up.`);
        }
        return;
      }
      if (move.sure) {
        judging += 1; // a plain bid overrides any check still pending on an earlier, vaguer version of the line
        // (Read from their own words, in this line: see theirBidLine.)
        voiceLine = { began: startedAt };
        try {
          creatorBids(move.amount);
        } finally {
          voiceLine = null;
        }
      } else if (highBid?.by === 'cohost' && move.amount === highBid.amount && /\byou (?:can |could |may )?(?:have|take|keep)\b/i.test(text)) {
        // "You can have Wi-Fi for five", at the cohost's own five: the price is the one being conceded.
        letGo('creator');
      } else askReferee(text);
    },

    onSpokenTurn(by, text, startedAt) {
      if (discussingBoards && by === 'cohost' && text.trim()) lastBoardAnswer = text.trim().slice(0, 300);
      if (!draft || phase !== 'bidding' || highBid || startedAt < biddingFrom) return;
      const line = text.trim().replace(/’/g, "'");
      if (openingPass === by && TAKES_PASS_BACK.test(line)) openingPass = null;
      if (!DECLINES_OPENING.test(line)) return;
      if (by === 'creator') noLean = true; // they are out of this one (see onCreatorSaid)
      // Both have said no. With the category a secret the thing is set aside; in a build-off nothing
      // goes unbid, and the cohost is told to open at a dollar (see unbid).
      if (!openingPass || openingPass === by) openingPass = by;
      else if (secret) noTakers();
      // (Told once from here: the push that follows it is the clock's, see tick.)
      else if (unbidStage === 0) unbid();
    },

    onCohostMove(move, args) {
      inCohostMove = true;
      try {
        // The cohost's model hears the creator directly, and hears short words far better than the written
        // transcript does. So it reports the creator's moves, and they go through the same door as speech.
        if (move === 'creator_bid' || move === 'creator_pass') {
          const amount = Math.round(Number(args.amount));
          // (With the category a secret zero opens a thing: see bid.)
          if (move === 'creator_bid' && !(amount >= (secret && phase === 'bidding' && !highBid ? 0 : 1))) return { ok: false, reason: 'A bid has to be at least one dollar. Tell them so.' };
          // Giving an item up costs the creator the item, so it has to be what they said. The voice
          // service heard "three" (a bid too low to count) and reported it as a pass, and the item was
          // sold from under them. Their own words, as last heard, are the authority.
          if (move === 'creator_pass' && phase === 'bidding' && lastWords && Date.now() - lastWords.at < 5000) {
            const said = readSpokenMove(lastWords.text);
            if (said?.kind === 'bid' && said.sure) {
              const low = highBid && (said.amount < highBid.amount || (said.amount === highBid.amount && highBid.by === 'cohost'));
              return {
                ok: true,
                result: `They did not give it up: they said "${lastWords.text.slice(0, 60)}", which is a bid of $${said.amount}. ${
                  low
                    ? tooLow(said.amount)
                    : highBid?.by === 'creator'
                      ? `It is the high bid. Now answer it. ${answerOrder(highBid.amount)}`
                      : ''
                }`,
              };
            }
          }
          api.onCreatorSaid(move === 'creator_bid' ? `I bid ${amount}.` : 'I pass.', Date.now());
          // A bid that does not beat the one standing is not a bid, and the creator needs telling. (Under
          // their own standing bid there is nothing for the cohost to say: see tooLow.)
          if (move === 'creator_bid' && phase === 'bidding' && highBid && (amount < highBid.amount || (amount === highBid.amount && highBid.by === 'cohost'))) {
            return { ok: true, result: tooLow(amount) || `Noted. Their own $${highBid.amount} still stands.` };
          }
          // A bid they have no money or no room for was refused on screen; the cohost is told too.
          if (move === 'creator_bid' && phase === 'bidding' && !(highBid?.by === 'creator' && highBid.amount === amount)) {
            if (full('creator')) return { ok: true, result: 'Their board is full, so they cannot bid on anything. Tell them so, in a few words of your own.' };
            if (amount > players.creator.budget) return { ok: true, result: `They do not have $${amount}: they have $${players.creator.budget} left, so it does not count. Tell them so, in a few words of your own.` };
          }
          const now = phase !== 'bidding' ? 'The item is settled.' : highBid ? `The high bid is $${highBid.amount}, held by ${toCohost(highBid.by)}.` : 'There is no bid yet.';
          return { ok: true, result: `Noted. ${now} ${phase === 'bidding' && highBid?.by === 'creator' ? `Now answer it. ${answerOrder(highBid.amount)}` : ''}` };
        }
        if (move === 'keep_it' || move === 'give_it') {
          if (chooser !== 'cohost') return { ok: false, reason: 'That is not yours to decide right now.' };
          return choose(move === 'keep_it');
        }
        if (move === 'creator_chose') {
          if (chooser !== 'creator') return { ok: true, result: 'Nothing is waiting on them right now.' };
          return choose(args.choice === 'keep');
        }
        if ((move === 'place_bid' || move === 'let_it_go') && phase === 'sold' && Date.now() - soldAt < 4000) {
          return { ok: true, result: `It is already settled${lastResult ? `: ${lastResult.item.name} went to ${toCohost(lastResult.winner)} for $${lastResult.price}` : ''}. No bid: one line about that.`, quiet: true };
        }
        // The same bid again is not a new bid, and not a mistake either: the voice service repeats a move now and then.
        if (move === 'place_bid' && phase === 'bidding' && highBid?.by === 'cohost' && highBid.amount === Number(args.amount)) {
          return { ok: true, result: `Your bid of $${highBid.amount} is already in.`, quiet: true };
        }
        const result = move === 'place_bid' ? bid('cohost', Number(args.amount), 'cohost') : move === 'let_it_go' ? letGo('cohost') : ({ ok: false, reason: 'No such move.' } as Result);
        return result.ok ? result : { ...result, state: `${highBid ? `High bid is $${highBid.amount} by ${toCohost(highBid.by)}.` : 'No bids yet.'} ${money()}` };
      } finally {
        inCohostMove = false;
      }
    },

    onAction(action: GameAction) {
      switch (action.kind) {
        case 'keep':
        case 'give':
          if (chooser === 'creator') choose(action.kind === 'keep');
          break;
        case 'bid': {
          const result = bid('creator', action.amount, 'hand');
          if (!result.ok) set.announce(`Your $${action.amount} doesn't count. ${result.reason}`);
          break;
        }
        case 'let-go': {
          const result = letGo('creator');
          if (!result.ok) set.announce(result.reason);
          break;
        }
        case 'undo': {
          if (phase !== 'bidding' || undoStack.length === 0) break;
          highBid = undoStack.pop() ?? null;
          if (!highBid) openers.pop();
          theirBidLine.sure = false; // a bid put right by hand: whatever they say about it next is no joke on them
          cannotBeat = highBid?.by === 'creator' && (players.cohost.budget <= highBid.amount || full('cohost'));
          lastMoveAt = Date.now();
          const now = highBid ? `The high bid is back to $${highBid.amount}` : 'There are no bids';
          set.announce(`Correction: the last bid is withdrawn. ${now}${highBid ? ` (${highBid.by === 'creator' ? 'yours' : cohostName}).` : '.'}`);
          set.cue(`Correction: the last bid was a mistake and is withdrawn. ${now}${highBid ? ` by ${toCohost(highBid.by)}` : ''}.`);
          set.publish();
          break;
        }
        case 'sold':
          closeBidding();
          break;
        case 'next':
          // Moving on mid-item settles it first: the high bidder gets it, or it is set aside.
          if (phase === 'bidding') closeBidding();
          else if (phase === 'choosing') choose(true);
          // (While the leftovers are being handed out, the next thing is the next of those. At the end
          // of a mystery draft, it is the reader's next line.)
          else if (blindEnd) blindStep();
          else if (handing) handNext();
          else if (phase !== 'finished') reveal();
          break;
      }
    },

    tick() {
      const now = Date.now();
      const quiet = set.quietFor();
      const pace = set.pace();
      watchEars(now);
      dropCohostCall();
      // The creator has brought their own life in, and the game waits (see Game.pause): nothing is
      // read, handed out or asked for until the hold is over, or four seconds of quiet end it (for
      // good: what they say after that is the game again, until it is held anew).
      if (now < pausedUntil) {
        if (quiet < PAUSE_ENDS_AT_QUIET) return whilePaused(now, quiet, pace);
        pausedUntil = 0;
      }
      if (closing && now >= closing.from && (quiet >= 700 || now >= closing.from + CLOSING_WAITS_MS)) {
        const { run } = closing;
        closing = null;
        run();
      }
      // The end of a mystery draft, a line at a time (see startBlindEnd).
      if (blindEnd) return blindTick(now, quiet, pace);
      // The leftovers of a build-off, one at a time: the next is handed once the last has had its one
      // reaction and the answer to it, or nobody has said a word (see talkedOut and handNext). Asked for
      // the next one ("who else?") since this one was handed, it comes at once (see requestDue).
      if (handing) {
        if (now < handing.until) return; // the reader is still saying who got it
        if (requestDue({ ...asking(now), quiet }) || talkedOut({ at: handing.at, until: handing.until, asked: handing.asked, within: HAND_OUT_LINE_WITHIN, gap: HAND_OUT_GAP, latest: HAND_OUT_AT_LATEST, now, quiet, pace })) handNext();
        return;
      }
      // A sale to the creator: the first word is theirs (see sell). The cohost's line is held until
      // they have spoken, and is asked for only if nobody has said a word. It never gets a second asked
      // line before they have answered the first.
      if (saleHeld) {
        const held = saleHeld;
        // (A line of theirs begun after the sale, and more than a noise. Their bid, read once more
        // whole a second after the thing has gone, is not the winner speaking.)
        const spoke = !!lastWords && lastWords.began > held.at && lastWords.text.trim().split(/\s+/).length >= 2;
        if (nextAskedAt > held.at) dropHeld(); // they have asked for the next one: nothing more about this one
        else if (spoke) {
          // The winner has had the first word. A chain's writer has the held line in front of it for
          // its answer, or only the fact. A live voice is answering them already: it is left the fact.
          // On either, a question dealt for this sale is put to them once it has answered (below).
          saleHeld = null;
          settledAt = lastWords!.at;
          if (!chain) set.cue(held.went, false);
          // (Their boast handed back goes the same way: see `after`. On a chain too since 2026-11-25: its
          // writer was handed only the fact for its answer to them, see sell.)
          if ((held.question || held.after) && held.ask) questionDue = { ask: `${held.name} is theirs for ${forPrice(held.amount)}. ${held.ask}`, since: lastWords!.at };
        } else if (now - held.at >= HOLD_AFTER_THEIR_WIN * pace && quiet >= HOLD_QUIET * pace && !set.earsBusy?.()) {
          // (Not while the ears are still writing down a line of theirs: its last sound can be a
          // second and a half old before the words arrive, and then somebody has said a word.)
          saleHeld = null;
          if (held.ask && (held.always || Math.random() >= SILENT_SALE_PASSES)) {
            askHeld(held);
            settledAt = now;
          } else if (!chain) set.cue(held.went, false);
        }
        // A room that never goes quiet does not hold the game on this: past HELD_AT_LATEST, once the ears
        // say nobody is mid-sentence, nothing is asked and the fact is left (a fan, 2026-11-27).
        else if (now - held.at >= HELD_AT_LATEST * pace && quietByEars(now)) dropHeld();
        else return;
      }
      if (questionDue) {
        // (Not once it has asked them something of its own accord, not after they have asked for the
        // next one or started an argument, and not twelve seconds on.)
        if (phase !== 'sold' || askedHimAt > 0 || nextAskedAt > questionDue.since || argued > 0 || now - questionDue.since > 12_000 * pace) questionDue = null;
        // (Only once it has answered what they said: until 2026-11-25 it went two and a half seconds after
        // their line whether or not it had, and the voice answered the question first and them second,
        // "What do you think this draft is?" before the answer to his joke, mystery-gemini-scripted 44.2-46.9.)
        else if (now - questionDue.since >= 2500 && quiet >= GAP_ONCE_THEY_SPOKE * pace && (set.spokeAt?.() ?? Infinity) > questionDue.since) {
          // (Dropped unsent if they are into an argument by the time their microphone is quiet enough for it to leave.)
          takeBackSaleNote(); // a chain's note of the fact has had its answer
          set.cue(questionDue.ask, true, 0, { stillTrue: () => phase === 'sold' && argued === 0 });
          questionDue = null;
          settledAt = now;
        } else return;
      }
      // It has asked them something: the reader waits for their answer, eight seconds at most.
      if (phase === 'sold' && askedHimAt && !answeredAt && now - askedHimAt < ANSWER_TO_IT_WITHIN && nextAskedAt <= askedHimAt) return;
      // A thing it has just bought, and they have said nothing: one line of its own before the reader
      // (see OWN_LINE_QUIET). The reader waits while its line about the sale is still to come and end;
      // once they speak, ask for the next one or push back, the moment is theirs, and if its line about
      // the sale never comes (or the reader would have gone by now with nothing said), it is let go.
      if (ownLine) {
        const own = ownLine;
        const over = (set.spokeAt?.() ?? 0) > own.at; // its line about the sale has been said
        const gone = phase !== 'sold' || current !== own.item || (!!lastWords && lastWords.began > own.at) || nextAskedAt > own.at || argued > 0;
        if (gone || now - own.at > OWN_LINE_WITHIN * pace || (!over && now - own.at >= NEXT_ITEM_AFTER * pace && quiet >= NEXT_ITEM_GAP * pace)) ownLine = null;
        else if (!over || quiet < OWN_LINE_GAP * pace || (set.micQuietFor?.() ?? Infinity) < OWN_LINE_QUIET || set.earsBusy?.()) return;
        else {
          ownLine = null;
          ownLineSale = history.length;
          sayOwnLine(own.item);
          // (The reader's wait runs from here: its line comes first.)
          settledAt = now;
          return;
        }
      }
      if (advanceWhenQuiet) {
        const since = now - settledAt;
        // After a win of theirs the reader gives them longer to say something about it, and once they
        // have, it follows their words, not the sale. (It used to treat a cheap sale to them as nothing
        // to wait out, and came in on the first breath.)
        const theirs = phase === 'sold' && lastResult?.winner === 'creator' && lastResult.item === current;
        const spokeSince = !!lastWords && lastWords.began > soldAt;
        const after = quickTail || ending() ? 2000 : theirs ? (spokeSince ? NEXT_ONCE_THEY_SPOKE : NEXT_AFTER_THEIR_WIN) : NEXT_ITEM_AFTER;
        const gap = quickTail || ending() ? 900 : theirs && spokeSince ? GAP_ONCE_THEY_SPOKE : NEXT_ITEM_GAP;
        const spokeAt = set.spokeAt?.() ?? 0;
        // An answer is owed to a real sentence of theirs, to their answer to a question it asked, and
        // to a voice at their microphone that it has not answered (see `unanswered`).
        const owed = unanswered(now) || (!!lastWords && wantsAnswer(lastWords.text) && !asksForNext(lastWords.text) && lastWords.at > spokeAt) || (answeredAt > spokeAt && now - answeredAt < 6000);
        // The first item waits for the opening line. After that the reader waits for them to finish talking.
        // (Asked for it, it does not wait on the room for long; past its latest moment, the ears say
        // whether anyone is mid-sentence: see requestDue and inFlow.)
        const request = asking(now);
        const flow = earsSay(now); // (only where the level cannot say: see quietByEars)
        const due =
          phase === 'intro'
            ? openingCue
              ? firstItemDue({ since, quiet, pace, ...request, opened: set.recentLines().length > 0, atLatest: FIRST_ITEM_AT_LATEST, inFlow: flow })
              : // No opening line to wait for (a secret category): the reader's first item is the first
                // sound, at the first breath. Never over anyone, as ever.
                (since >= FIRST_ITEM_UNOPENED * pace && quiet >= 600) || firstItemDue({ since, quiet, pace, ...request, opened: false, atLatest: FIRST_ITEM_AT_LATEST, inFlow: flow })
            : // A cheap win of the cohost's that nobody fought it for, or nothing left to bid on (the next
              // thing is the hand-out): one line each and on, not an argument to wait out.
              nextItemDue({ since, quiet, pace, ...request, after, gap, atLatest: NEXT_ITEM_AT_LATEST, earsLatest: NEXT_ITEM_BY_EARS, owed, room: answerRoom, inFlow: flow, ...(phase === 'sold' && soldAt ? { sold: now - soldAt } : {}) });
        if (due) reveal();
        else if (phase === 'intro' && openingCue && !openingAskedAgain && since >= 5000 && quiet > 0 && set.recentLines().length === 0) {
          // The opening line can get lost in the first second of a session (a cough into the mic is enough).
          openingAskedAgain = true;
          set.cue(openingCue, true);
        }
        return;
      }
      if (phase === 'choosing' && current && chooser) {
        const waited = now - choiceAskedAt;
        // Nobody decides for ever: asked once more, and then the item simply stays with the one who has the money.
        if (waited >= CHOICE_AT_LATEST * pace) choose(true);
        else if (!choiceNeedled && waited >= CHOICE_NEEDLE_AFTER * pace && quiet >= 3000 * pace) {
          choiceNeedled = true;
          set.cue(
            chooser === 'cohost'
              ? `${current.name} is still waiting on you. Decide now, out loud: keep it (keep_it) or dump it on them (give_it).`
              : // (It was told to push them to decide. Nobody is in a hurry: the waiting is cut out afterwards.)
                `They are still thinking about what happens to ${current.name}. Keep them company in three to six words: what you would do with it, or how badly you want it.`,
            true,
          );
        }
        return;
      }
      if (phase !== 'bidding' || !current) return;
      if (!shown && now >= showAt) {
        shown = true;
        set.publish();
      }
      // A question to the reader about this thing waits on its answer, a few seconds at most: nothing
      // else about the opening is asked meanwhile (rank 43, see answerReader).
      if (readerAsk) {
        answerReader();
        if (readerAsk) return;
      }
      const sinceMove = now - lastMoveAt;
      if (sinceMove < 0) return; // the reader is still naming the item
      const idle = Math.min(quiet, sinceMove);
      // (The count before a sale starts again where the referee could not rule on a bid of theirs: see keepOpen.)
      const closeIdle = Math.min(idle, now - keptOpenAt);
      // (Them talking while the cohost's floor is taken, a voice sounding or a reply being made, is talk still
      // going on: the adaptive close waits longer after it. Set.voicesSounding counts a reply in the making.)
      if (adaptive && set.creatorTalkingFor() > 0 && set.voicesSounding?.()) overlapAt = now;
      const windowMs = saleWindow(now);
      // Whether a standing bid has waited out its window of quiet (or the backstop), and so is to be sold.
      const saleDue =
        !!highBid &&
        (unbeatable && highBid.by === 'cohost'
          ? // (The backstop at 6 s waits for a breath: a sale is never made over a voice, and an unbeatable bid is
            // only ever sold over one after UNBEATABLE_AT_LATEST.)
            (idle >= 1200 * pace && sinceMove >= 2500) || (sinceMove >= 6000 && (quiet >= 300 || sinceMove >= UNBEATABLE_AT_LATEST))
          : // (A bid of the cohost's that the creator may still be thinking about waits longer: the lean comes first.
            // One they have asked for time on waits for their next line, or the backstop: see timeAskedOn.)
            (closeIdle >= windowMs * pace && !(highBid.by === 'cohost' && timeAskedOn === lastMoveAt)) ||
            (sinceMove >= SOLD_AT_LATEST * pace && (quiet >= 600 || sinceMove >= (SOLD_AT_LATEST + 10_000) * pace)));
      // They called time on their own standing bid ("Sold.", "Next one."), and the cohost has had its say
      // since without beating it. (Worked out here so the count below leaves the closing that call has
      // made due alone: it used to clear it every tick, and the hold on it began again and never ran out.)
      const callDue =
        !!highBid && highBid.by === 'creator' && !cannotBeat && moveOn?.lot === lastMoveAt && (set.spokeAt ? set.spokeAt() > lastMoveAt : sinceMove >= ANSWER_AFTER * pace) && quiet >= 300 && !sounding(now);
      countDown(now, closeIdle, pace, saleDue || callDue, windowMs);
      // The cohost holds the bid and they are talking, with no bid or pass of theirs taken: they are
      // told where it stands and what to say. ("I'll pass. You can have Wi-Fi for five." was read as
      // talk, and they argued for half a minute over an item they thought was gone.)
      if (highBid?.by === 'cohost' && !unbeatable && stuckAt !== lastMoveAt && stuckFor === lastMoveAt && stuck.due(now, quiet, pace)) {
        stuckAt = lastMoveAt;
        // (Where it stands, and nothing that tells them to decide: "Bid higher, or say "pass"." was here
        // until 2026-11-25, eight seconds into their talk, and in the mystery draft the words are not "pass".)
        set.announce(`${cohostName} holds ${current.name} at $${highBid.amount}.`);
      }
      if (!highBid) {
        // (When it has made its sound about the thing, the quiet since is the creator thinking: it waits longer.)
        const opensAfter = itsSound && (!set.spokeAt || set.spokeAt() > revealedAt) ? COHOST_OPENS_AFTER_ITS_SOUND : COHOST_OPENS_AFTER;
        const untold = !askedToOpen || (jumped && !openReasked);
        if (secret) {
          // With the category a secret nobody has opened: it does, at zero on a thing it scores 4 or less
          // or is letting go ("mine unless you want it": in the muted drafts 28% of openers are zero and
          // 15 of 64 things go for nothing). It used to be told it could say two or three words of disgust
          // and leave it, and its first word on a thing was a put-down on 9 of 17. Not on a thing it was
          // unimpressed by out loud: that one it does not bid on, and it is set aside a while later.
          if (untold && idle >= opensAfter * pace && !blindPlan?.cold) {
            if (askedToOpen) openReasked = true;
            askedToOpen = true;
            const item = current;
            set.cue(`Nobody has bid on ${item.name} yet. Open ${openingForm(worthTo() === 0 || (wantOf(item)?.want ?? 5) <= 4)}`, true, 0, { stillTrue: () => phase === 'bidding' && current === item && !highBid });
          } else if (sinceMove >= NO_TAKERS_AFTER * pace && idle >= 1500 * pace) noTakers();
        }
        // A build-off: nothing goes unbid. The cohost is told to open at a dollar, pushed once more a
        // while later, and only then, as a backstop, is the thing set aside (see unbid).
        else if (unbidStage === 0 && untold && idle >= opensAfter * pace) unbid();
        else if (unbidStage < 2 && sinceMove >= NO_TAKERS_AFTER * pace && now - unbidAt >= UNBID_PUSH_AFTER * pace && idle >= 1500 * pace) unbid();
        else if (unbidStage >= 2 && sinceMove >= NO_TAKERS_AT_LATEST * pace && now - unbidAt >= UNBID_PUSH_AFTER * pace && idle >= 1500 * pace) noTakers();
      } else if (cannotBeat && highBid.by === 'creator') {
        // Their bid cannot be answered, and the cohost has been asked to say so. The thing is theirs
        // once it has (a line of its own finished since their bid), or after four seconds, at a breath.
        // Only over talk that never stops, after UNBEATABLE_AT_LATEST, as the cohost's own unbeatable bid
        // (it used to go at 8 s whatever was being said). No bid can be lost here: nobody can beat it.
        const said = (set.spokeAt?.() ?? 0) > lastMoveAt;
        if ((said && quiet >= 300) || (sinceMove >= CANNOT_BEAT_AFTER && (quiet >= 300 || sinceMove >= UNBEATABLE_AT_LATEST))) sell();
      } else if (callDue && moveOn) {
        // The thing is theirs (once nothing of theirs is still being heard: see closeNow).
        if (closeNow(now)) {
          const call = moveOn;
          moveOn = null;
          sell();
          if (call.next) heardRequest(call.began, !nextIsLastWord(call.text), now, call.text);
        }
      } else if (highBid.by === 'creator' && answerAskedFor !== lastMoveAt && sinceMove >= (chain || weighing === bidTurn || weighedTurn === bidTurn ? ANSWER_AFTER_QUICK : ANSWER_AFTER) * pace && quiet >= 1200 * pace) {
        // Their bid stands and the cohost has neither raised nor given the item up: it was talking when
        // they bid, or what it was told to do about the bid got lost under something else it was asked.
        // (24 November: "Take it." a second before "one dollar", then a memory to bring up; the food
        // sat at $1 for 44 seconds. "Are you gonna bid? Pass if you're gonna pass.")
        // Or it has just weighed the bid out loud, and this is where its answer is asked for.
        answerAskedFor = lastMoveAt;
        answerAskedAt = now;
        const amount = highBid.amount;
        const thought = weighedTurn === bidTurn;
        // Whatever it was told about thinking out loud first, what is asked for now is the answer.
        weighedTurn = bidTurn;
        set.aside?.('', 'bid'); // this takes the place of the order that went with their bid
        // A chain's voice is handed the answer the game would give at once, with no writer: the bare
        // number while the thing is still worth it, or the two words that give it up.
        if (chain && set.say) {
          const quick = api.quickRaise!();
          // (With the category a secret, the words dealt for this bid, when nothing rides on them: see quickLine.)
          const gives = secret && !cannotBeat && givesUpAtOnce() && !giveUpRides(blindGiveUp()) ? giveUpLine(blindGiveUp()) : '';
          const line = quick ? `${numberInWords(quick.to).replace(/^./, (first) => first.toUpperCase())}.` : api.quickGiveUp!() ? 'Take it.' : gives;
          if (line && set.say(line)) return;
        }
        set.cue(`${thought ? `You have thought out loud. Now your answer to their $${amount} on ${current.name}.` : `Their $${amount} on ${current.name} is still standing and you have not answered it.`} ${answerOrder(amount)}`, true);
      } else if (highBid.by === 'creator' && now - answerAskedAt < ANSWER_HOLD * pace) {
        // It has just been asked for its answer: the item does not go while it is drawing breath.
      } else if (saleDue) {
        // (A bid of the cohost's they cannot beat is not waited on: nothing they say can change it. Any
        // other sale waits a little for words of theirs still being written down, or a line of theirs
        // with the referee: see closeNow.)
        if ((unbeatable && highBid.by === 'cohost') || closeNow(now)) sell();
      } else if (!needled && !noLean && timeAskedOn !== lastMoveAt && highBid.by === 'cohost' && idle >= (adaptive ? needleAfter(windowMs, NEEDLE_AFTER) : needleAt) * pace && !set.earsBusy?.() && (set.micQuietFor?.() ?? Infinity) >= 1500) {
        // When the creator sits on its bid, the cohost says something about the thing or itself to keep
        // them company: never aimed at their silence (2026-11-25: this was called their warning that the
        // item was about to go). Not while the ears are on a line of theirs, or their microphone carried
        // a voice in the last second and a half; and one time in six nothing is said at all.
        needled = true;
        if (Math.random() < NEEDLE_PASSES) return;
        if (!needles.length) needles = shuffle([...NEEDLES]);
        const [from, at] = [now, lastMoveAt];
        // (One ask, and nothing rides on it. It was worded when it was queued and may wait out their
        // microphone: by the time it leaves, the bid has to be standing still and they must not have
        // made a sound, or it is dropped unsent.)
        set.cue(`They are thinking about your $${highBid.amount} on ${current.name}. ${needles.pop()!}, in five words or fewer. No bid from you.`, true, 0, {
          stillTrue: () => phase === 'bidding' && highBid?.by === 'cohost' && lastMoveAt === at && !(lastWords && lastWords.began > from) && !set.earsBusy?.() && (set.micQuietFor?.() ?? Infinity) > Date.now() - from,
        });
      }
    },

    pause(ms) {
      if (phase === 'finished') return;
      pausedUntil = Date.now() + ms;
      // (Nothing sells while the game is held, so nothing is shown closing.)
      if (closingOf(lotClosing)) {
        lotClosing = null;
        set.publish();
      }
      // What was held about the last sale gives way: a line meant for their word about the thing is not
      // the answer to what they are telling it now.
      dropHeld();
    },

    onJudged(said, as, at) {
      // (Rank 29, 2026-11-25.) The game knows when a boast of theirs has failed, and when a moment fits a
      // bit; the session does not, and left to remember three boasts in fifteen sessions the cohost gave
      // none back.
      if (phase === 'finished' || !said.trim()) return false;
      if (as === 'punchline') {
        // The first finished funny line of theirs is the bit of this game (see `bit`): it comes back
        // later, changed, where it fits. A line already made the bit leaves it as it is.
        if (!bit) bit = { fact: `Earlier they said "${clip(said, 60)}".`, theirs: true, sales: history.length, at: Date.now() };
        return false;
      }
      // A guess at what is still to come is not a boast here: the game holds it, one a game, and gives it
      // back when it comes or never does (rank 42, see heardTheirComing).
      if (!cohostReads && THEIR_COMING.test(said.replace(/[’`]/g, "'"))) return heardTheirComing(said) || !!theirComing;
      // One boast a game, and the first is the one: once one is held, the session is told this game has
      // its boast, so it holds on to no second one itself.
      if (boast) return true;
      const words = boastWords(said).replace(/"/g, "'");
      if (!words) return false;
      // (Said while a thing is open, about that thing or the game; before the first read, about the game.)
      boast = { words, on: phase === 'bidding' && at >= revealedAt ? current : null, start: phase === 'intro', watch: true, done: false };
      return true;
    },

    settle() {
      lastCohostBid = null;
    },

    onCohostSentence(sentence) {
      // The question dealt for the last sale has been put to them: the reader waits for their answer (see tick).
      if (questionDealt && !askedHimAt && phase === 'sold' && /\?["')\]]*\s*$/.test(sentence.trim())) askedHimAt = Date.now();
      // Its guess at what is still to come, said after it was asked for one, is kept and checked (see heardComing).
      // Its hunch, said after it was asked for one, is kept for the end (see heardHunch): not a sentence
      // just kept as its guess, which now starts on "I think" as a hunch does (2026-11-25, see COMING_HUNCH).
      if (!heardComing(sentence)) heardHunch(sentence);
      // Its question to the reader about the thing it was told to ask about: the reader answers it once its line is over (rank 43, see answerReader).
      if (askReaderOn === index && phase === 'bidding' && current && !highBid && !readerAsk && readerAnswered !== index && /\?["')\]]*\s*$/.test(sentence.trim()) && readCohostBid(sentence, secret) === null)
        readerAsk = { item: current, by: 'cohost', at: Date.now(), began: 0 };
      if (!spoken) return null;
      // It has said what it is doing with the price: it is not offered the chance again (see wantClause).
      // (And not on this thing again, after the sale: see bluffSaidOn.)
      if (phase === 'bidding' && SAYS_ITS_BLUFF.test(sentence)) (announced = true), (bluffSaidOn = index);
      // Its whole word on a thing as it was read, asked for a reaction, was a filler word: noted for the
      // next thing, quietly, once a thing and twice a game (see AS_IT_LANDS; the words live here, not in a cue).
      if (phase === 'bidding' && current && !highBid && itsSound && fillerOn !== index && fillerNotes < 2 && FILLER.test(sentence)) {
        fillerOn = index;
        fillerNotes += 1;
        set.cue('Your word on that thing as it was read out was only filler. On the next one, a real reaction to the thing.', false);
      }
      // (With the category a secret its lines are read for the shapes asked of it there: an opening of
      // zero, a bid with a doubt riding on it, and "You got it." to give a thing up. See spoken.ts.)
      const amount = readCohostBid(sentence, secret);
      if (phase !== 'bidding' || !current) {
        // A bid said at nothing: the creator heard a number, and there is nothing it can go on. (It said
        // "Six." a second after an item had gone to a bid it could not answer.) Only a line that is
        // nothing but a number, and not the price of the sale it is reacting to ("One dollar. You slept.").
        if (amount === null || phase !== 'sold' || sentence.trim().split(/\s+/).length > 3 || amount === lastResult?.price || Date.now() - soldAt > 6000) return null;
        return refuse(lastResult ? `${lastResult.item.name} has already gone to ${toCohost(lastResult.winner)} for ${lastResult.price ? `$${lastResult.price}` : 'nothing'}, so there is nothing to bid on. Say one line about that instead, with no number in it.` : 'Nothing is up for bidding right now. Say no number until the next item is read out.');
      }
      if (highBid?.by === 'creator' && wrongHandoverPrice(sentence, highBid.amount, secret)) {
        return refuse(`Their standing bid is $${highBid.amount}. Give the item up in your own words without a price.`);
      }
      if (amount !== null) {
        // Its opener in the same breath as its question to the reader: held until the reader has answered
        // (see answerReader), so the answer is not lost under a bid. (2026-11-25: "What kind of doctor is
        // she? One." "2." and the reader never answered, auction-gemini-scripted 58.0-63.4: a live voice
        // ends its turn on a number whatever it is told.)
        if (!highBid && readerAsk?.by === 'cohost' && readerAsk.item === current) {
          heldOpen = { item: current, amount };
          return null;
        }
        // Their number said back at them ("Five.") is an echo, and a number under the bid is talk.
        // (Either way they heard a number from it that the board did not take: see refusedAt.)
        if (highBid && highBid.by === 'creator' && amount <= highBid.amount) {
          refusedAt = Date.now();
          return null;
        }
        if (highBid?.by === 'cohost') {
          // It holds the bid. A number above its own, said after the creator has said a number, is its
          // answer to a bid of theirs that the producer's ears missed (the cohost hears a short word
          // better than any written account of it). Both of them heard it, so the board follows it.
          // Said to nobody, a number is talk.
          if (amount <= highBid.amount || !lastWords || lastWords.at <= lastMoveAt) return null;
          // After words of theirs with no number in them, it has bid against itself: they said something
          // unclear, it said "I'm going nine" over its own seven, and they asked why it went nine when
          // they had not bid. The board stays, and it takes the number back out loud.
          // (It quoted "Forget that. Still seven." and said "it is on them to beat it or let it go" until
          // 2026-11-25: "Forget that. Still at one." and "It's on you." came back as written,
          // auction-gemini-replay 14.2 and 59.1. The hosts make it the joke: "I'm bidding against myself."
          // m997REOLtuA 13.0.)
          if (numberHeardAt <= lastMoveAt) {
            return refuse(`You already hold the bid on ${current.name} at $${highBid.amount} and they have not bid, so your ${numberInWords(amount)} does not count. They heard you: laugh it off in a few words of your own, as bidding against yourself. Never raise your own bid.`);
          }
        }
        const result = api.onCohostMove('place_bid', { amount }) as { ok?: boolean; reason?: string };
        if (result.ok === false) return refuse(`${result.reason ?? 'That bid did not count.'} They heard it, so put it right now, out loud, in a few words and with no apology in them ("Scratch that."): a bid you can make, or "take it".`);
        // What the result of the call used to tell it, when they cannot answer.
        if (unbeatable) set.cue(`Nobody can beat your $${amount} on ${current.name}: it is yours.`);
        return { moved: numberInWords(amount) };
      }
      if (
        highBid?.by === 'creator' &&
        !cannotBeat &&
        !cohostGivesUp(sentence, secret) &&
        weighedTurn !== bidTurn &&
        // Talk, with their bid standing: it has thought out loud about the bid, as it was told it
        // could. A chain was told to with this very bid. A voice that hears the room is read by how
        // the line starts, or, on a thing that carried the offer and at a price near its limit, by
        // what such a line is made of (a question to itself, or whether it is worth it, what it can
        // afford, what is still coming).
        (toWeigh() || weighsABid(sentence) || (weighOfferedOn === index && highBid.amount >= worthTo() - 2 && WEIGHS_ALOUD.test(sentence)))
      ) {
        // Its answer is the next thing asked of it, and sooner than a bid that has simply gone unanswered (see tick).
        weighedTurn = weighedAloud = bidTurn;
        return null;
      }
      if (!cohostGivesUp(sentence, secret) || highBid?.by !== 'creator') return null;
      const result = api.onCohostMove('let_it_go', {}) as { ok?: boolean; result?: string };
      if (result.ok === false) return null;
      // (That the board took it used to be sent here as a note, and that was all a sale it gave up by
      // saying so ever got: 20 of the 26 real sales to the creator. Now what it says next is held like
      // the line after any sale to them, and the fact, the money and who owns what reach it with that
      // line or with the next item: see sell.)
      return { moved: 'take' };
    },

    // (A bid of theirs it cannot beat has no move for an answer: its line says so, and is talk.)
    expectsCohostMove: () => spoken && phase === 'bidding' && !!current && (highBid ? highBid.by === 'creator' && !cannotBeat : jumped),

    whereItStands: () => (Date.now() - stateAskedAt < 4000 ? '' : standing()),

    vetLine(sentence) {
      // What its lines are checked for once they have been said (see onCohostSentence), looked for
      // before they are: 33 of its 496 recorded lines were wrong about the game, and each of these
      // was said to the creator and then taken back out loud. Only where it moves by saying so.
      if (!spoken) return null;
      const amount = readCohostBid(sentence, secret);
      if (phase === 'sold' && lastResult?.item === current && Date.now() - soldAt < 6000) {
        const gone = `${lastResult.item.name} has already gone to ${lastResult.winner === 'cohost' ? 'you' : 'them'} for ${lastResult.price ? `$${lastResult.price}` : 'nothing'}`;
        // A bare number just after a sale (and not that sale's price): a bid at nothing.
        if (amount !== null && sentence.trim().split(/\s+/).length <= 3 && amount !== lastResult.price) return `${gone}, so there is nothing to bid on until the next thing is read. One line about that, with no number in it.`;
        // Handing over a thing it has just bought.
        if (amount === null && lastResult.winner === 'cohost' && cohostGivesUp(sentence, secret)) return `${gone}: it is yours, and there is nothing to hand over. One line about having it.`;
        return null;
      }
      if (phase !== 'bidding' || !current) return null;
      const name = current.name;
      // Giving the thing up at a price that is not the standing one.
      if (highBid?.by === 'creator' && wrongHandoverPrice(sentence, highBid.amount, secret)) return `Their standing bid on ${name} is $${highBid.amount}. Give it up at that price, or with no price in the line.`;
      if (amount === null) {
        // Giving up a thing it holds the bid on. ("Take it. It's yours.", holding a generator at $6.)
        // (Without "it is theirs to beat or let go" since 2026-11-25: see standing.)
        return highBid?.by === 'cohost' && cohostGivesUp(sentence, secret) ? `You hold the high bid on ${name} at $${highBid.amount}, so there is nothing for you to give up. Say something else, with no number in it.` : null;
      }
      const cannotPay = `You have $${players.cohost.budget}, so you cannot bid ${numberInWords(amount)}.`;
      if (!highBid) return amount > players.cohost.budget ? `${cannotPay} Nobody has bid on ${name}: open at what you can pay, or leave it.` : null;
      if (highBid.by === 'creator') {
        if (cannotBeat) return `Their $${highBid.amount} on ${name} is more than you can beat with $${players.cohost.budget}: no bid from you. Say what you have, starting with "I".`;
        // A number that does not beat theirs, said as a bid. ("Five." to their five.)
        if (amount <= highBid.amount) return `Their $${highBid.amount} on ${name} is the high bid, and ${numberInWords(amount)} does not beat it. Bid more than ${numberInWords(highBid.amount)}, or give it up.`;
        return amount > players.cohost.budget ? `${cannotPay} Their $${highBid.amount} on ${name} is the high bid: bid what you can pay, or give it up.` : null;
      }
      // It holds the bid, and nothing with a number in it has been heard from them since: a raise over
      // itself. ("I'm going nine", over its own seven. "Why did you go nine?")
      if (amount > highBid.amount && numberHeardAt <= lastMoveAt) return `You hold the high bid on ${name} at $${highBid.amount} and they have not bid: no number from you until they do. Answer what they said instead.`;
      return null;
    },

    quickRaise() {
      if (!spoken || phase !== 'bidding' || !current || highBid?.by !== 'creator' || !canBid('cohost')) return null;
      // It has been told to think out loud about this bid first, or to hold them to their number with
      // its answer (see holdTo): that line is its writer's.
      if (toWeigh() || holdTo?.turn === bidTurn) return null;
      const over = highBid.amount;
      // What it does not care for it answers while it is cheap, and no further (see worthTo).
      const limit = worthTo();
      if (over >= limit) return null; // past what it is worth: it gives the thing up (see quickGiveUp)
      // The bid dealt for this answer has words riding on it (a reason, or what is being done with
      // the price): that is a line for its writer, with the order to answer in front of it.
      if (WITH_WORDS.has(bidStyle())) return null;
      const to = raiseOver(over);
      // (A bid they cannot answer ends the item: that is a line worth writing, not a bare number.)
      if (to > players.cohost.budget || to > limit + 1 || players.creator.budget <= to) return null;
      return { over, to };
    },

    quickGiveUp() {
      // Their number is at or past what the thing is worth to the cohost (the one number the cues
      // state: see worthTo), and it is not a thing it badly wants: the two words, at once. In the
      // reference Shorts a contested item ends on two words a second after the last number (12 of 33
      // give-ups are exactly those two); through a writer they came 1.5 to 2.5 s after it. Not while
      // their bid is one it cannot afford to answer (its line then says so: see cannotBeat), not
      // while it has been told to think out loud first, and never the thing that fills their board.
      // (With the category a secret the words are dealt, and "You got it." is the usual: see quickLine.)
      // (Nor when the joke of holding them to their number rides on the give-up: see holdTo.)
      if (!spoken || secret || phase !== 'bidding' || !current || highBid?.by !== 'creator' || cannotBeat || toWeigh() || holdTo?.turn === bidTurn) return false;
      return givesUpAtOnce();
    },

    quickLine(heard) {
      // With the category a secret, the words that give a thing up at once are the ones dealt for this
      // bid of theirs (see BLIND_GIVE_UPS): "You got it." half the time, "You can have it." or "Take
      // it." the rest. Handed to the voice with no writer when they are all of it; one with a doubt
      // riding on it is its writer's to say, with the order to answer in front of it. Only for their
      // bid itself, which the board already holds. (Their number thrown back first, when dealt, is part
      // of the fixed words, "Seven? You got it."; its guess at what is still coming is its writer's, as a
      // doubt is. 2026-11-25: see blindGiveUp.)
      if (!spoken || !secret || phase !== 'bidding' || !current || highBid?.by !== 'creator' || cannotBeat || holdTo?.turn === bidTurn || !givesUpAtOnce()) return null;
      const move = readSpokenMove(heard, { zeroOpens: true });
      if (move?.kind !== 'bid' || !move.sure || move.amount !== highBid.amount) return null;
      const form = blindGiveUp();
      return giveUpRides(form) ? null : { line: giveUpLine(form) };
    },

    onCohostSaid(line) {
      itsLine = { text: line, at: Date.now() };
      // The cohost can move the game too: with the thing settled (sold or set aside, a leftover handed
      // out, a line of the end read), its own call for the next one is a request, as theirs is. Never
      // while anything is up for a bid. ("Let's keep going." and "I'm ready for the next one." moved
      // nothing on 2026-11-27T19-46-20 t=121.2 and 123.5, and it covered for the stalled game after.)
      // (Until they answer it: see dropCohostCall.)
      if (((phase === 'sold' && advanceWhenQuiet) || !!handing || !!blindEnd) && asksForNext(line, { handOut: !!handing || !!blindEnd })) return heardRequest(Date.now(), false, Date.now(), '', true);
      // "Take it for four." with no move made: the item sat unsold for 45 seconds while they talked
      // about something else. Said to a creator who holds the bid, giving it up is giving it up.
      // (Where it moves by speaking, each sentence has already been read for that: see onCohostSentence.)
      // It gave the item up at a price the creator had just said, and the board had not heard them say
      // it: "Oh my god, six?" "Take it for six." Its ears were better than the producer's. Their bid is
      // put in, and then its giving up counts.
      if (!spoken && phase === 'bidding' && current && highBid?.by === 'cohost' && lastWords && lastWords.at >= lastMoveAt && Date.now() - lastWords.at < 8000) {
        const gave = readSpokenMove(line);
        const theirs = readSpokenMove(lastWords.text);
        if (gave?.kind === 'let-go' && !gave.opening && theirs?.kind === 'bid' && theirs.sure && theirs.amount > highBid.amount && !wrongHandoverPrice(line, theirs.amount)) {
          inCohostMove = true;
          try {
            if (bid('creator', theirs.amount, 'voice').ok) letGo('cohost');
          } finally {
            inCohostMove = false;
          }
          return;
        }
      }
      if (spoken || phase !== 'bidding' || !current || highBid?.by !== 'creator') return;
      // (Read the way the creator's own words are: "I'll take it for six", "Take it easy" and "Keep it
      // up" have the words in them and are not giving anything up.)
      const said = readSpokenMove(line);
      if (said?.kind !== 'let-go' || said.opening) return;
      if (wrongHandoverPrice(line, highBid.amount)) {
        set.cue(`Their standing bid is $${highBid.amount}. Give the item up in your own words without a price.`, true);
        return;
      }
      inCohostMove = true; // it has said its piece: the sale is noted, not asked about
      try {
        letGo('cohost');
      } finally {
        inCohostMove = false;
      }
    },

    retract() {
      const move = lastCohostBid;
      lastCohostBid = null;
      if (!move || phase !== 'bidding' || !current || move.item !== index || highBid?.by !== 'cohost' || highBid.amount !== move.amount) return null;
      highBid = move.highBid;
      undoStack.pop();
      openers.length = move.openers;
      cohostIsIn = move.wasIn;
      refusedAt = Date.now(); // a bid of its own taken back: a muddle that is the game's, not theirs (see holdTo)
      // The floor is open again, and the clocks start again from here.
      askedToOpen = false;
      needled = false;
      unbeatable = false;
      lastMoveAt = Date.now();
      set.publish();
      return `Your bid of $${move.amount} on ${current.name} was never heard: you were cut off before a word of it was out, so it is off the board. ${highBid ? `The high bid is $${highBid.amount}, held by ${toCohost(highBid.by)}.` : 'There is no bid on it yet.'} If you still want it, bid again when they have finished, and say it.`;
    },

    state,

    logEntry() {
      const lineup = (who: Player) => players[who].lineup.map((slot) => ({ item: slot.item.name, price: slot.price }));
      const shownNow = state();
      return {
        format: 'blind-auction',
        title,
        style: draft ? 'draft' : 'lineup',
        phase,
        itemNumber: shownNow.itemNumber,
        itemCount: sealed.length,
        slots: deck.slots,
        item: shownNow.current?.name,
        highBid,
        // The goal goes into the recording from the first frame, secret or not: the viewer is shown it the whole time.
        category: deck.goal,
        secret,
        chooser,
        // (A leftover being handed out shows as a thing gone for nothing, under the last item's number:
        // this tells it from a sale, for whoever reads the record. In a mystery draft too, from the
        // first leftover named: an opening of zero nobody answered is a sale for nothing.)
        ...(handing || blindHanding() ? { handOut: true } : {}),
        // (The end of a mystery draft runs on past its category line, when the phase is already
        // 'finished': which stage it is in, until its last line has been asked for. See startBlindEnd.)
        ...(blindEnd ? { ending: blindEnd.stage } : {}),
        // (How a build-off's end called the game, for what is said after it: see verdict.)
        ...(verdict ? { verdict } : {}),
        budgets: { creator: players.creator.budget, cohost: players.cohost.budget },
        lineups: { creator: lineup('creator'), cohost: lineup('cohost') },
        lastResult: lastResult && { item: lastResult.item.name, winner: lastResult.winner, price: lastResult.price },
        // (A sale held for the ears or the referee is in the record, so the wait can be measured.)
        ...closingShown(),
      };
    },

    character() {
      // What it did says what it wants: it paid for what it has, and it let the rest go. The next time
      // a thing comes up it starts from there.
      const at = new Date().toISOString();
      const out: Record<string, Want> = {};
      for (const item of sealed) {
        const before = wantOf(item);
        const mine = players.cohost.lineup.find((slot) => slot.item === item);
        const theirs = players.creator.lineup.find((slot) => slot.item === item);
        if (!before && !mine && !theirs) continue;
        // Paid a lot for it: it wanted it more than it thought. Let it go for nothing: less.
        const shift = mine && mine.price >= deck.budget * 0.3 ? 1 : theirs && theirs.price <= 2 ? -1 : 0;
        // (Its sentence from its own life with the thing is kept: as the writer gave it this game, or, when
        // the writer decided nothing about the thing, as it came into this game. Dropped, the writer was
        // never shown last game's fact and could contradict it. Where the writer moved it to another
        // thing it is not kept twice: two a game, see WANTS_WRITER.)
        const lived = before ? before.lived : options.character?.wants[thing(item.name)]?.lived;
        out[thing(item.name)] = { want: Math.max(1, Math.min(10, (before?.want ?? (mine ? 7 : 4)) + shift)), why: before?.why ?? '', ...(lived ? { lived } : {}), at };
      }
      return { wants: out, mood: feelings.leave() };
    },

    memories() {
      // Only a game that got somewhere is worth remembering.
      if (history.length < 3) return [];
      const priciest = players.creator.lineup.reduce<{ name: string; price: number } | null>((top, slot) => (!top || slot.price > top.price ? { name: slot.item.name, price: slot.price } : top), null);
      const out = notable.slice(-3).map((what) => `in an earlier game ${what}`);
      if (priciest && priciest.price >= deck.budget * 0.4) out.push(`in an earlier game they blew most of their money on ${priciest.name}`);
      return out;
    },
  };
  return api;
}
