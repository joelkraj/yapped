import type { DuelDeck, DuelState, GameAction, GameItem, Player } from '@yapped/shared';
import { createFeelings } from '../cohost/feelings.js';
import type { Game, GameOptions, Set } from './game.js';
import { ANCHOR, PLAYER_LAYER } from './player.js';
import { numberInWords, numbersIn, spokenValue } from './spoken.js';
import { firstAsked, namesCard } from './who-am-i.js';

// Pacing at normal speed, in ms. The creator's pace setting scales all of it. As in Who Am I, the
// producer waits: someone working out what to try next is the game, not a stall.
/** The first secrets wait for the cohost's opening line to be said, or this long if it never comes. */
const FIRST_ROUND_AT_LATEST = 12_000;
/** After a round is won, the next one waits at least this long... */
const NEXT_ROUND_AFTER = 5000;
/** ...and then for this much unbroken silence, so they can go at each other about it first. */
const NEXT_ROUND_GAP = 5000;
/** A backstop only. */
const NEXT_ROUND_AT_LATEST = 120_000;
/** The creator has said something and the cohost has not answered. */
const COHOST_OWES_AFTER = 4000;
/** The cohost is waiting on the creator. After this long it needles them, once. */
const NEEDLE_AFTER = 16_000;
/** Nobody is trying anything. */
const NOBODY_AFTER = 8000;
/** The cohost has made its try. The creator gets this long to answer it before the producer steps in. */
const TRY_ANSWER_AFTER = 7000;
/** A try is settled after this long whatever is being said. Only a backstop. */
const TRY_AT_LATEST = 20_000;
/** A round that has run this long gets pushed towards an ending, and again this often. */
const PUSH_AFTER = 100_000;

const WANTS_NEXT = /\b(next round|next one|round (?:two|three|four|five|2|3|4|5)|go again|let'?s go again|run it back|new ones?)\b/i;
// ("a bot" and "a robot" were in it until 2026-11-25: the creator's decision is that being teased about
// being an AI is teased back or laughed off, so it builds no anger.)
const INSULT = /\b(shut up|you suck|you'?re (?:so )?(?:trash|garbage|bad|dumb|stupid|cooked|an idiot)|idiot|dumbass|loser|clown|cheater|cheating|liar|lying)\b/i;

/** A question about a range, which mentions a number without guessing it. */
const RANGE = /\b(over|under|above|below|between|more|less|older|younger|higher|lower|bigger|smaller|than|at least|at most|around|about|close to|near|or so|ish)\b/i;
/** The words in front of an exact guess: "Are you forty-two?" "Is it 150k?" "I'm going with twelve." */
const EXACT = /(?:^|\b)(?:are you|is it|you(?:'re| are)|it(?:'s| is)|is that|i(?:'m| am) (?:guessing|going with|saying)|my guess is|i guess|i say|final answer|so)\s+(?:exactly\s+|like\s+|just\s+)?(.+)$/i;

/** What the guess-picker is told. It plays the guesser and knows neither secret. */
const PICKER = (noun: string) =>
  [
    `You are the guesser in a guessing game. The other player has a secret ${noun}. Each time you name a ${noun}, they give it a number from 0 to 100 for how close it is to their secret: 100 means that is it exactly, 0 means nothing like it. You are given what has been named so far and the numbers it got. You name the next one to try.`,
    `- Name one specific, common, everyday ${noun} that anyone would think of, in one to three words, the way a person says it out loud.`,
    '- Early on, jump between very different kinds to find the neighbourhood. Once something scores 60 or more, stay close to it. When two things score high, name what they have in common. Stay away from anything like the things that scored under 20.',
    '- Never name something that has already been named.',
    'Reply with JSON and nothing else: {"name": "..."}',
  ].join('\n');

function shuffle<T>(items: T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** The exact number the creator is guessing in this line, if they are guessing one. A range question is not a guess. */
export function exactGuess(text: string): number | null {
  for (const sentence of text.split(/(?<=[.!?])\s+/).reverse()) {
    const said = sentence.trim();
    if (!said || RANGE.test(said)) continue;
    const bare = spokenValue(said);
    if (bare !== null && said.endsWith('?')) return bare;
    const lead = EXACT.exec(said);
    const value = lead ? spokenValue(lead[1]!) : null;
    if (value !== null) return value;
  }
  return null;
}

/**
 * A duel of secrets, played the two ways it is played on camera.
 *
 * Guessing Scale Battle: each player has a secret thing. You name things, and the other rates each one
 * from 0 to 100 for how close it is to their secret. The first to name the other's secret wins the round.
 *
 * Guess the Number: each player has a secret number (an age, a salary). You ask the other what life is
 * like at their number, close in with range questions, and the first to say the other's exact number wins.
 *
 * In both, a player knows their own secret and not the other's, which is the reverse of Who Am I. So the
 * cohost's model is told its own secret and never the creator's, the studio shows the creator their own
 * and never the cohost's, and the recording keeps both for the viewer.
 */
export function createDuel(deck: DuelDeck, set: Set, remembered: string[] = [], options: GameOptions = {}): Game {
  const scale = deck.format === 'scale-battle';
  const gameName = scale ? 'Guessing Scale Battle' : 'Guess the Number';
  const rounds = Math.max(1, Math.min(deck.rounds ?? 2, Math.floor(deck.items.length / 2)));
  const sealed = firstAsked(shuffle(deck.items), options.order).slice(0, rounds * 2);
  let phase: DuelState['phase'] = 'intro';
  let round = 0;
  let secrets: Record<Player, GameItem> | null = null;
  let tries: DuelState['tries'] = { creator: [], cohost: [] };
  const score: Record<Player, number> = { creator: 0, cohost: 0 };
  let lastResult: DuelState['lastResult'] = null;
  const history: { winner: Player | null; secrets: Record<Player, GameItem>; tries: Record<Player, number> }[] = [];

  let settledAt = Date.now();
  let advanceWhenQuiet = false;
  let dealtAt = 0;
  let openingCue = '';
  let openingAskedAgain = false;
  let pushAt = 0;
  let lastLineSeen = '';
  const stung = new Set<number>();
  const feelings = createFeelings();
  // It walks in the way its last game left it (see cohost/character.ts).
  if (options.character?.mood) feelings.seed(options.character.mood);
  /** Whose move it is, from who spoke last. The producer waits a long time for the creator and hardly at all for the cohost. */
  let last: { by: Player | 'nobody'; text: string } = { by: 'nobody', text: '' };
  let prodded = 0;
  /** The cohost's try at the creator's secret, waiting for the creator to answer it. */
  let pending: { text: string; right: boolean; at: number; asked: boolean } | null = null;
  /** The creator got it and the cohost has yet to be told what that means. */
  let unconfirmed: string | null = null;
  const excuses = shuffle([
    'their answers were all over the place, so you were working from garbage',
    'they got lucky with one wild guess, and luck is not skill',
    'yours was the hard one and theirs was obvious',
    'they took so long that it should not count',
    'you were about to get it on your very next go',
  ]);
  const VERDICT = 'End the game with ONE biased verdict on the whole thing, eight words or fewer. No summary, no thanks, no sign-off.';

  // The guess-picker (scale battle only).
  //
  // Left to itself the cohost's model names things that are near its OWN secret, because that is the one
  // thing in front of it: holding "a hot dog" it tried sausage, bratwurst, a sub and a corn dog, which
  // tells the creator exactly where to look. So, as in Who Am I, its guesses are not its own. A second,
  // small model that has never seen either secret is given the numbers so far and names the next thing
  // to try. The cohost collects it on its turn and says it in its own voice.
  let nextGuess: string | null = null;
  let planNumber = 0;
  function plan() {
    nextGuess = null;
    const mine = ++planNumber;
    if (!scale || !set.think || !secrets) return;
    const dealt = secrets;
    const rated = tries.cohost.filter((t) => t.score !== null);
    void set
      .think(PICKER(deck.noun), `Named so far, with the number each got:\n${rated.map((t) => `- ${t.text}: ${t.score}`).join('\n') || '(nothing yet)'}\nAlready named, do not repeat: ${tries.cohost.map((t) => t.text).join(', ') || 'none'}.`)
      .then((reply) => {
        const json = reply?.match(/\{[\s\S]*\}/)?.[0];
        if (mine !== planNumber || !json) return;
        const name = String((JSON.parse(json) as { name?: unknown }).name ?? '').trim().slice(0, 40);
        // If it happens to land on the cohost's own secret, that is dropped: the cohost may never say it.
        if (name && !namesCard(name, dealt.cohost) && !tries.cohost.some((t) => t.text.toLowerCase() === name.toLowerCase())) nextGuess = name;
      })
      .catch(() => undefined);
  }
  /**
   * Whose go it is to NAME something (scale battle). A turn each: one names, the other rates. Left to
   * itself the cohost named again every time the creator gave it a number, and the creator never got a go.
   */
  let owesName: Player = 'creator';
  /** The producer has asked the cohost to take a go out of turn, because nobody was doing anything. */
  let outOfTurn = false;
  /**
   * The thing the cohost names next, recorded as its try the moment it is handed over.
   *
   * It used to say its line first and make its moves after, and the name came back with the move: so it
   * had already named something of its own ("Seventy. Okay, pretzels."), then said the one it was handed
   * as a second line ("Beef jerky."), every turn, and once the thing it made up was its own secret. Now
   * the move comes first, in silence, and the name it hands back is the only one there is to say.
   */
  function hand(): string | null {
    if (!secrets) return null;
    const dealt = secrets;
    const tried = (name: string) => tries.cohost.some((t) => t.text.toLowerCase() === name.toLowerCase());
    // Nothing prepared in time: anything from the deck that is neither secret gives nothing away.
    // (Never the thing they have just named themselves: it was once handed "Doritos" to answer "How about Doritos?")
    const theirs = (name: string) => tries.creator.some((t) => t.text.toLowerCase().includes(name.toLowerCase()) || name.toLowerCase().includes(t.text.toLowerCase()));
    const name = nextGuess && !tried(nextGuess) && !theirs(nextGuess) ? nextGuess : (shuffle(deck.items).find((item) => item !== dealt.cohost && item !== dealt.creator && !tried(item.name) && !theirs(item.name))?.name ?? null);
    if (!name) return null;
    nextGuess = null;
    tries.cohost.push({ text: name, score: null });
    pending = { text: name, right: is(name, dealt.creator), at: Date.now(), asked: false };
    owesName = 'creator';
    outOfTurn = false;
    set.publish();
    return name;
  }
  const nameWords = (name: string) => name.toLowerCase().match(/[a-z0-9]+/g)?.filter((word) => word.length > 2) ?? [];
  /** How the cohost says its turn. Left alone it says a bare number and a bare name every time. */
  function turnStyle(): string {
    const lastTry = tries.cohost.filter((t) => t.score !== null).at(-1);
    const roll = Math.random();
    if (lastTry && lastTry.score! >= 60 && roll < 0.7) return `They gave your ${lastTry.text} a ${lastTry.score}: you are close and you know it. Say so, smug, in a few words before you name the next one.`;
    if (lastTry && lastTry.score! <= 10 && roll < 0.5) return `They gave your ${lastTry.text} a ${lastTry.score}. Take that personally for a few words before you name the next one.`;
    if (roll < 0.3) return 'Say it the short way this time: your number, then the name.';
    if (roll < 0.65) return 'After your number, a few words on how far off they are. Then the name.';
    // ("wrong and certain" until 2026-11-25. The creator's decision: a theory is an opinion, so it is said
    // the way the hosts say one, as the hunch it is. A bid or a fact is still said straight.)
    return 'Before the name, say your theory about THEIR secret out loud in one short sentence, as a hunch, from the numbers they have given you.';
  }
  /** The cohost's go: the name it is handed, and how to say it. */
  function yourGo(): { result: string; mustSay?: string[]; sayIt?: string } {
    const style = turnStyle();
    const name = hand();
    if (!name) return { result: `Nothing is left to hand you: name ONE ${deck.noun} that is NOTHING like your own secret, and stop.` };
    return {
      result: `Name this one for them to rate, word for word: "${name}". ${style} Then stop: not another word until they give you a number. It is recorded already: call nothing more.`,
      mustSay: nameWords(name),
      sayIt: `It is your go and you have not named anything. Name this one for them to rate, word for word: "${name}". Then stop and wait for their number.`,
    };
  }

  const is = (said: string | number, secret: GameItem) => (typeof said === 'number' ? secret.value === said : scale ? namesCard(said, secret) : spokenValue(said) === secret.value);
  const scoreline = () => `You have won ${score.cohost}, they have won ${score.creator}.`;
  const ahead = () => score.cohost >= score.creator;
  const readerLine = (n: number) => (n === 1 ? `Guess their ${deck.noun}.` : `Round ${numberInWords(n)}.`);

  function deal() {
    advanceWhenQuiet = false;
    if (round >= rounds) return;
    round += 1;
    secrets = { creator: sealed[(round - 1) * 2]!, cohost: sealed[(round - 1) * 2 + 1]! };
    tries = { creator: [], cohost: [] };
    pending = null;
    unconfirmed = null;
    last = { by: 'nobody', text: '' };
    prodded = 0;
    owesName = round % 2 === 0 ? 'cohost' : 'creator';
    outOfTurn = false;
    phase = 'guessing';
    feelings.beat();
    const readMs = set.read(readerLine(round));
    dealtAt = Date.now() + readMs;
    pushAt = dealtAt + PUSH_AFTER * set.pace();
    const cohostFirst = round % 2 === 0;
    const mine = secrets.cohost;
    set.cue(
      `${round === 1 ? 'The secrets are dealt.' : 'New round, new secrets. Forget the last round: nothing you worked out about their old one applies.'} YOUR secret ${deck.noun} this round is: ${mine.name}${mine.blurb ? ` (${mine.blurb})` : ''}. They cannot see it. Never say it, never say any word in it, and never describe it. ` +
        `Their secret is a different ${deck.noun} and nobody will tell you what it is: you have to get it out of them. ` +
        (scale
          ? cohostFirst
            ? `You go first this round. You do not pick what you name: call my_next_guess now, before you say a word, and then name what it gives you.`
            : `They go first this round. Tell them so in two or three words ("You first." "Go on, name one.") and stop.`
          : cohostFirst
            ? 'You go first this round: ask them ONE question about what life is like at their number, and stop.'
            : 'They go first this round. Tell them so in two or three words ("You first." "Go on, ask.") and stop.') +
        ` ${ANCHOR}`,
      true,
      readMs + Math.random() * 300,
    );
    plan();
    set.publish();
  }

  /** The round is over. Returns what the cohost is to be told. */
  function settle(by: Player | null): string {
    if (phase !== 'guessing' || !secrets) return '';
    const dealt = secrets;
    if (by) score[by] += 1;
    lastResult = { winner: by, secrets: dealt };
    history.push({ winner: by, secrets: dealt, tries: { creator: tries.creator.length, cohost: tries.cohost.length } });
    const lastRound = round >= rounds;
    phase = lastRound ? 'finished' : 'solved';
    settledAt = Date.now();
    advanceWhenQuiet = !lastRound;
    pending = null;

    const quick = by ? tries[by].length <= 3 : false;
    // It is over and it plainly lost. Until 2026-11-25 it was still handed an excuse and then asked for a
    // biased verdict on the whole game. The creator's decision: then it says so in one line and means it.
    // Behind with a round still to play, it stays sore and keeps its excuse.
    const conceding = lastRound && score.creator > score.cohost;
    let beat: string;
    if (by === 'cohost') {
      feelings.feel('glee', 'won', quick ? 0.5 : 0.35);
      // (A round won while the game is lost is not one to rub in: the concession follows it.)
      beat = conceding
        ? `You got it: their secret was ${dealt.creator.name}. You win the round, but not the game. They never got yours: it was ${dealt.cohost.name}.`
        : `You got it: their secret was ${dealt.creator.name}. You win the round. Rub it in, to their face, in one line${quick ? ', and make sure they know how few goes it took you' : ''}. They never got yours: you can tell them it was ${dealt.cohost.name}, and how obvious that was.`;
    } else if (by === 'creator') {
      feelings.feel('anger', 'lost', quick ? 0.5 : 0.35);
      beat = conceding
        ? `They got it: your secret was ${dealt.cohost.name}, and they said it. They win the round. ${scale ? 'Give them the hundred through your teeth' : 'Tell them yes in one word'}. Their secret was ${dealt.creator.name}, and you never got it.`
        : `They got it: your secret was ${dealt.cohost.name}, and they said it. They win the round. ${scale ? 'Give them the hundred through your teeth' : 'Tell them yes in one word'}, then ONE sore line in your own words. Your excuse this time, and not one you have used before: ${excuses[(history.length - 1) % excuses.length]}. Their secret was ${dealt.creator.name}, and you never got it.${score.creator >= 2 && score.cohost === 0 ? ' You have not won a round yet and it is eating you.' : ''}`;
    } else {
      beat = `The round was skipped. Theirs was ${dealt.creator.name} and yours was ${dealt.cohost.name}.${conceding ? '' : ' One short line about it: you were about to get it.'}`;
    }
    const feeling = feelings.direction(ahead());
    const conceded = by === 'creator' ? `after ${scale ? 'giving them the hundred' : 'your yes'}, ` : by === 'cohost' ? 'after your reaction, ' : '';
    const ending = lastRound
      ? conceding
        ? `That was the last round. ${scoreline()} It is over and you plainly lost: ${conceded}say so in one line, eight words or fewer, and mean it. No excuse in it, no summary, no sign-off.`
        : `That was the last round. ${scoreline()} After your reaction, ${VERDICT.charAt(0).toLowerCase()}${VERDICT.slice(1)}`
      : `${scoreline()} They can see the score, so do not say it. New secrets are coming, but not while you two are still talking: if they want to argue about that round, argue it properly, with your real reasons${scale ? ', and defend every number you gave' : ''}. Both secrets are out now, so you can say them. Nobody presses anything: the next round comes when either of you says "next round", or when you both go quiet. Never tell THEM to deal or to press a button.`;
    set.sound(by ? 'win' : 'reveal');
    set.publish();
    // (The blow-up is still used up when it concedes, so it does not come out on a later line; only its
    // words are left out. Review of 2026-11-25: a scale battle lost 0-2 sent "say so in one line, and mean
    // it" followed by "you are furious and you are losing".)
    return `${beat} ${ending} ${feeling.text && !conceding ? `${feeling.text} ` : ''}${ANCHOR}`;
  }

  /** The creator said the cohost's secret. */
  function creatorGotIt(toldInMove: boolean): string {
    const told = settle('creator');
    if (!toldInMove) unconfirmed = told;
    return told;
  }

  /** The cohost's try has been answered, by the creator or by nobody. */
  function settleTry(answer: string | null) {
    if (!pending || phase !== 'guessing' || !secrets) return;
    const { text, right } = pending;
    if (right) {
      // Whatever they say to it, the producer knows it was right.
      const told = settle('cohost');
      set.cue(answer === null ? `They are not saying it, but that was exactly it. ${told}` : `That was exactly it, whatever they just said. ${told}`, true);
      return;
    }
    if (answer === null) {
      // Asked once for an answer; after that the try is dropped and the game moves on.
      if (pending.asked) {
        pending = null;
        plan();
        return;
      }
      pending.asked = true;
      pending.at = Date.now();
      set.cue(scale ? `They have not rated "${text}". Ask them for the number in three or four words. Do not name anything new. ${ANCHOR}` : `They are not answering, so the producer will: their number is not ${text}. React in a few words, and leave it there: the next question is theirs. ${ANCHOR}`, true);
      if (!scale) pending = null;
      return;
    }
    if (scale) {
      // Their number for it is the last one they said from 0 to 100.
      const given = numbersIn(answer).filter((n) => n <= 100).at(-1);
      const entry = tries.cohost.at(-1);
      if (given === undefined) return; // they are still talking their way to a number
      if (entry && entry.score === null) entry.score = given;
      plan();
      set.publish();
    }
    pending = null;
    prodded = 0;
  }

  /** The creator giving a number to one of the cohost's tries by name. True when the line did that. */
  function rerate(text: string): boolean {
    let any = false;
    for (const sentence of text.toLowerCase().split(/(?<=[.!?])\s+/)) {
      const named = tries.cohost.filter((t) => nameWords(t.text).length && nameWords(t.text).every((word) => sentence.includes(word)));
      if (named.length !== 1) continue;
      const entry = named[0]!;
      const at = sentence.indexOf(nameWords(entry.text)[0]!);
      // The number said next after the name; failing that, the last one before it.
      const given = numbersIn(sentence.slice(at)).filter((n) => n <= 100)[0] ?? numbersIn(sentence.slice(0, at)).filter((n) => n <= 100).at(-1);
      if (given === undefined) continue;
      entry.score = given;
      any = true;
      if (pending && pending.text === entry.text && !pending.right) {
        pending = null;
        prodded = 0;
      }
    }
    if (any) {
      plan();
      set.publish();
    }
    return any;
  }

  const state = (): DuelState => ({
    format: deck.format,
    title: deck.title,
    noun: deck.noun,
    phase,
    round,
    rounds,
    // The creator has to answer for their own secret, so they see it. The cohost's stays hidden until the round is over.
    secrets: { creator: secrets?.creator ?? null, cohost: secrets && phase !== 'guessing' ? secrets.cohost : null },
    tries: { creator: [...tries.creator], cohost: [...tries.cohost] },
    score: { ...score },
    lastResult,
  });

  const asked = deck.questions?.length ? shuffle(deck.questions).slice(0, 6) : [];
  const scaleRules = [
    `You are playing the GUESSING SCALE BATTLE against the creator: "${deck.title}".`,
    `- You each have a secret ${deck.noun}. You know yours and they know theirs. Neither of you knows the other's.`,
    `- A turn: one of you names a ${deck.noun}, and the other gives it a number from 0 to 100 for how close it is to their OWN secret. 100 means "that is it exactly". 0 means nothing like it. Then you swap.`,
    `- The first to name the other's secret exactly wins the round. The game is ${numberInWords(rounds)} round${rounds === 1 ? '' : 's'}, with new secrets each round.`,
    'THE RHYTHM. Nobody is in a hurry: this is recorded and cut down afterwards, and the arguing about the numbers is what people watch. Never tell them to hurry, to pick up the pace or to stop stalling. A turn is a number and then a name:',
    `- They name something. You give your number first, in a word or two, then a few words on it if you like ("Twelve. Not even close." "Seventy. I hate that."). Then, in the same breath, you name the ONE ${deck.noun} you were handed for them to rate, and STOP. They are thinking. Do not fill the silence and do not name a second one.`,
    'YOUR NUMBERS:',
    '- Honest, and consistent with each other: a thing closer to your secret always gets a higher number than a thing further from it. Judge on what the thing IS (what kind it is, where it is from, what it is like), not on how it is spelled.',
    '- The number is the only clue you give. Never say why it got that number, never say what your secret is like, never say any word in it.',
    '- Your nerves are yours to show, though. When they are miles off, enjoy it out loud. When a number comes out high, sound sick about it, or try to throw them off ("Eighty, but not how you think.").',
    '- When they say your number makes no sense, stand by it and argue: your real reason, without giving the secret away. If they catch two of your numbers contradicting each other, fix one, and hate doing it.',
    '- HOW THEIR LINES ARE BUILT: they usually say two things in one breath, a number and then a name ("Thirty-five. Rice."). The number is THEIR rating of the thing YOU named last. The name is the new thing for you to rate. Your number for it is your own judgement of how close it is to your secret, and has nothing to do with the number they just said. Never hand their number back to them.',
    'YOUR GUESSES:',
    '- YOU DO NOT PICK WHAT YOU NAME. Your own secret is the one thing in front of you, so anything you think of drifts towards it, and that tells them exactly where to look. The thing to name is handed to you: it comes with the result of rate_theirs, or from my_next_guess. Name it word for word, and name nothing else.',
    // (The theories here and below were "wrong and certain", with the examples said certain, until
    // 2026-11-25. The creator's decision: a theory is an opinion and is said as the hunch it is. The guess
    // itself is a move, and stays sure.)
    '- What you say around it is yours. Use their numbers out loud: a high one means you are close, a low one means you are miles off. Say your theory about their secret in a few words, as a hunch, and play on it ("Forty for pizza. I think it is bread.").',
    '- Accuse them when their numbers do not add up ("Rice got eighty and sushi got thirty? You are lying to me.").',
    '- Never say your own secret.',
    'THE MOVES. ORDER MATTERS: MOVE FIRST, IN SILENCE, THEN SPEAK ONCE.',
    `- When they name a ${deck.noun}: decide your number, and at once, without a word, call rate_theirs with the thing they named and your number. Its result hands you the thing to name next. THEN say your line, once: your number, a few words if you like, and the name you were handed. Then stop.`,
    '- Never say a name before rate_theirs has handed you one: a name you say first is one you made up, and the one you are handed then comes out as a second name nobody asked for.',
    `- A TURN EACH. They name, you rate; you name, they rate. When they give your thing a number and name nothing, it is still THEIR go to name one: say a few words about their number (your theory, as a hunch) and wait. Do not name another. Only when you are told it is your go with nothing to rate do you call my_next_guess, silently, and then name what it gives you.`,
    '- When they give you 100, you got it; the producer will tell you so.',
    '- If they correct a number ("no, that one was a zero"), take the correction and carry on. The board is fixed for you.',
  ];
  const numberRules = [
    `You are playing GUESS THE NUMBER against the creator: "${deck.title}".`,
    `- You each have a secret ${deck.noun}: a number. You know yours and they know theirs. Neither of you knows the other's, and it could be anything, from tiny to ridiculous.`,
    `- You take turns asking ONE question. Early on the questions are about what life is like at that number, never the number itself${asked.length ? `: ${asked.map((q) => `"${q}"`).join(' ')}` : ''}. The other answers honestly AS that ${deck.noun}.`,
    '- After a few of those you close in with yes-or-no questions about the range ("Are you over fifty?"), and then an exact guess ("Are you forty-two?").',
    `- The first to say the other's exact number wins the round. A wrong guess costs you nothing but the turn. The game is ${numberInWords(rounds)} round${rounds === 1 ? '' : 's'}, with new numbers each round.`,
    'THE RHYTHM. Nobody is in a hurry: this is recorded and cut down afterwards, and what people watch is the answers and the bad theories. A turn is an answer and then a question:',
    '- They ask. You answer theirs first, in a short sentence, then ask ONE question of your own in the same breath, and STOP. They are thinking. Do not fill the silence and do not ask a second one.',
    'YOUR ANSWERS:',
    `- True for your number, and given as if you WERE that ${deck.noun}: specific, deadpan and a little too honest ("A 2016 Honda. With a dent."). One short sentence.`,
    '- Never say your number, and never say anything that pins it down to a narrow range. A range question gets a truthful yes or no and nothing more.',
    '- If your number is absurd (tiny, or enormous), play it completely straight. That is the joke, and you never point at it.',
    'YOUR QUESTIONS AND GUESSES:',
    '- Ask the kind of question that makes them say something stupid: what they would drive, who would date them, what they could afford, who they could beat in a fight.',
    // (Said "wrong and certain" until 2026-11-25: see the scale battle's theory above.)
    '- Say your theory out loud after their answer, as a hunch ("Three five-year-olds? I think you are ninety.").',
    '- Three or four life questions, then range questions that cut what is left in half, then guess. Do not ask for ever: a confident wrong guess is fine.',
    '- Accuse them of lying when their answers do not fit together.',
    'THE MOVES (say it first, then call the move):',
    '- An exact guess is said as a question ("Are you forty-two?"), then you call guess_their_number with it, then you STOP. They tell you, out loud, whether you are right. Never answer your own guess.',
    '- You are also the producer\'s ears. When they guess an exact number for YOUR secret, call creator_guessed with the number they said, right or wrong. Not for range questions.',
  ];

  const api: Game = {
    rules: [
      ...(scale ? scaleRules : numberRules),
      PLAYER_LAYER,
      'ONLY TRUE THINGS: never invent what they said, what the score is or what a secret is. If you are not sure what happened, react to the mood instead of stating a fact.',
      'A separate PRODUCER runs the game. Messages starting "PRODUCER:" are from the producer, not the creator. They are the true state of the game. Never read them aloud or mention them; just act on them. If what you heard and what the producer says differ, the producer is right.',
    ].join('\n'),

    tools: scale
      ? [
          {
            name: 'rate_theirs',
            description: `Record your number for the ${deck.noun} the creator has just named, and get the one you name next. Call it FIRST, without a word, the moment they have named something. Then say your number and the name it hands you.`,
            parameters: {
              type: 'object',
              properties: { thing: { type: 'string', description: 'What the creator named' }, score: { type: 'number', description: 'The number from 0 to 100 you gave it' } },
              required: ['thing', 'score'],
            },
          },
          {
            name: 'my_next_guess',
            description: `Get the ${deck.noun} you name next, when it is your go and they have named nothing for you to rate. Call it BEFORE you say a word.`,
            parameters: { type: 'object', properties: {} },
          },
        ]
      : [
          {
            name: 'guess_their_number',
            description: 'Record an EXACT guess you have JUST SAID out loud at the creator\'s secret number ("Are you forty-two?"). Say it first, then call this, then stop talking. Not for range questions.',
            parameters: { type: 'object', properties: { number: { type: 'number', description: 'The exact number you guessed, as a plain number (42000, not "42k")' } }, required: ['number'] },
          },
          {
            name: 'creator_guessed',
            description: 'Report an EXACT number you HEARD the creator guess for YOUR secret ("Are you a hundred and fifty thousand?"), right or wrong. Not for range questions.',
            parameters: { type: 'object', properties: { number: { type: 'number', description: 'The exact number the creator said, as a plain number' } }, required: ['number'] },
          },
        ],

    lines: Array.from({ length: rounds }, (_, i) => readerLine(i + 1)),

    start() {
      settledAt = Date.now();
      openingCue =
        (remembered.length
          ? `You have played this creator before. One thing you remember from an EARLIER game, not this one: ${remembered[0]}. Open by needling them about it as something from last time ("last time you..."), in your own words, in one short line. `
          : 'Open with one short line of trash talk aimed at the creator, eight words or fewer: you are going to get theirs before they get yours. This is your first game against them, so do not mention past games. ') +
        'Do not explain the game. The secrets are not dealt yet, so do not ask or name anything.';
      set.cue(openingCue, true);
      advanceWhenQuiet = true;
      set.publish();
    },

    onCreatorSaid(text, startedAt) {
      if (INSULT.test(text) && !stung.has(startedAt)) {
        stung.add(startedAt);
        feelings.feel('anger', 'insult', 0.2);
      }
      if (phase === 'solved' && advanceWhenQuiet && WANTS_NEXT.test(text)) return deal();
      // A line the creator began before these secrets were dealt is about the last round.
      if (phase !== 'guessing' || !secrets || startedAt < dealtAt - 500) return;
      last = { by: 'creator', text };
      prodded = 0;
      // Saying the cohost's secret wins the round, however it is said.
      const got = scale ? namesCard(text, secrets.cohost) : exactGuess(text) === secrets.cohost.value;
      if (got) {
        creatorGotIt(false);
        return;
      }
      // A number given to something by name is for that thing, whenever it is said: "60, wait, beef
      // jerky is like a zero, not a 60. Pretzels was 60." used to put 60 on the jerky and leave the
      // pretzels with no number for the rest of the round.
      if (scale && rerate(text)) return;
      // Whatever they say once the cohost's try is out is their answer to it.
      if (pending && startedAt >= pending.at - 700) settleTry(text);
    },

    onCohostMove(move, args) {
      if (!['rate_theirs', 'i_named', 'my_next_guess', 'guess_their_number', 'creator_guessed'].includes(move)) return { ok: false, reason: 'No such move.' };
      if (phase !== 'guessing' || !secrets) {
        if (lastResult?.winner === 'creator' && unconfirmed) {
          const told = unconfirmed;
          unconfirmed = null;
          return { ok: true, result: `The producer heard it too. ${told}` };
        }
        return { ok: true, result: lastResult?.winner ? `That round is already over: ${lastResult.winner === 'cohost' ? 'you' : 'they'} got it. New secrets are coming; do not try anything yet.` : 'No round is on right now. Wait for the secrets.' };
      }
      const dealt = secrets;
      if (move === 'my_next_guess') {
        if (pending) return { ok: true, result: `You named "${pending.text}" and they have not given it a number yet. Ask them for the number; do not name anything new.` };
        if (owesName === 'creator' && !outOfTurn) {
          return { ok: true, result: `It is THEIR go to name one, not yours. If they have just named a ${deck.noun}, call rate_theirs with it and your number. If they only gave you a number, say a few words about it, your theory about their secret, and wait for them to name one.` };
        }
        return { ok: true, ...yourGo() };
      }

      // The creator's try at the cohost's secret, as the cohost heard it.
      if (move === 'rate_theirs' || move === 'creator_guessed') {
        const said = scale ? String(args.thing ?? '').trim().slice(0, 60) : Number(args.number);
        if (scale ? !said : !Number.isFinite(said)) return { ok: false, reason: scale ? 'Say what they named.' : 'A guess needs a number.' };
        if (is(said, dealt.cohost)) return { ok: true, result: `That is your secret, exactly. ${creatorGotIt(true)}` };
        // The cohost's model sometimes reports its own guess as theirs, or a range question as an exact guess.
        // (Not when the creator has just said it: they may well try the thing the cohost tried on them.)
        const theySaidIt = last.by === 'creator' && nameWords(String(said)).length > 0 && nameWords(String(said)).every((word) => last.text.toLowerCase().includes(word));
        if (scale && !theySaidIt && tries.cohost.some((t) => t.text.toLowerCase() === String(said).toLowerCase())) {
          return { ok: true, result: `"${said}" is one YOU named, not one of theirs, so it is not recorded. Only report what THEY name. A number they say after your name is THEIR number for your thing: say a few words about it and wait for them to name one.` };
        }
        if (scale && tries.creator.some((t) => t.text.toLowerCase() === String(said).toLowerCase())) {
          return { ok: true, result: `"${said}" is already on the board with your number. Call nothing more for it.` };
        }
        if (!scale && last.by === 'creator' && RANGE.test(last.text) && exactGuess(last.text) === null) {
          return { ok: true, result: 'That was a question about the range, not an exact guess, so it is not recorded. Answer it with a truthful yes or no, then ask your own.' };
        }
        const given = scale ? Math.max(0, Math.min(100, Math.round(Number(args.score)))) : null;
        tries.creator.push({ text: String(said), score: Number.isFinite(given) ? given : null });
        set.publish();
        if (!scale) return { ok: true, result: `That is not your number: the answer is no. Tell them so in a word or two and enjoy it, with no hint about which way they are off. Then ask your own question.` };
        const number = numberInWords(given ?? 0);
        // Its last name is still waiting for their number: it rates theirs and names nothing new.
        if (pending) {
          return { ok: true, result: `Noted: ${said} got ${given}. Say your number to them now, once ("${number}"), with a few words on it. You named "${pending.text}" and they have not given it a number: ask for it, and name nothing new.` };
        }
        const tried = tries.cohost.length ? ` What you have tried so far and what it got: ${tries.cohost.map((t) => `${t.text} ${t.score ?? '?'}`).join(', ')}.` : '';
        const go = yourGo();
        return {
          ok: true,
          result: `Noted: ${said} got ${given}. Now say your line to them, once, and your number comes first ("${number}"). Then, in the same breath: ${go.result}${tried}`,
          ...(go.mustSay ? { mustSay: go.mustSay, sayIt: `You rated ${said} and named nothing back. Tell them your number for it (${number}), then name this one for them to rate, word for word: "${tries.cohost.at(-1)!.text}". Then stop and wait for their number.` } : {}),
        };
      }

      // The cohost's try at the creator's secret.
      const tried = scale ? String(args.thing ?? '').trim().slice(0, 60) : Number(args.number);
      if (scale ? !tried : !Number.isFinite(tried)) return { ok: false, reason: scale ? 'Say what you named.' : 'A guess needs a number.' };
      const shown = String(tried);
      if (is(tried, dealt.cohost)) return { ok: false, reason: `STOP. That is YOUR secret. Never say it. ${scale ? `Name a different ${deck.noun}.` : 'Guess a different number.'}` };
      if (pending && pending.text.toLowerCase() === shown.toLowerCase()) return { ok: true, result: 'That one is already in. Not another word until they answer it.' };
      if (tries.cohost.some((t) => t.text.toLowerCase() === shown.toLowerCase())) {
        return { ok: true, result: `You already tried ${shown} this round${scale ? ` and it got ${tries.cohost.find((t) => t.text.toLowerCase() === shown.toLowerCase())?.score ?? 'no number'}` : ' and it was wrong'}. Say so in a word and try something new.` };
      }
      tries.cohost.push({ text: shown, score: null });
      pending = { text: shown, right: is(tried, dealt.creator), at: Date.now(), asked: false };
      set.publish();
      const words = shown.toLowerCase().match(/[a-z0-9]+/g)?.filter((word) => word.length > 2) ?? [];
      return {
        ok: true,
        result: scale
          ? `It is in. If you have not said "${shown}" out loud yet, say it now. Then stop: not another word until they give you a number.`
          : `Your guess is in. If you have not said it out loud yet, say it now, as a question. Then stop: not another word after it. They will tell you out loud whether you are right. Do not answer it yourself.`,
        ...(scale ? { mustSay: words, sayIt: `You recorded "${shown}" but did not say it, so they do not know. Say it to them now, as the thing you want rated, then stop and wait for their number.` } : {}),
      };
    },

    onAction(action: GameAction) {
      switch (action.kind) {
        case 'got-it':
          if (phase === 'guessing') set.cue(settle(action.by), true);
          break;
        case 'next':
          // Mid-round this skips it: both secrets are shown and nobody scores.
          if (phase === 'guessing') set.cue(settle(null), true);
          else if (phase === 'intro' || phase === 'solved') deal();
          break;
      }
    },

    tick() {
      const now = Date.now();
      const quiet = set.quietFor();
      const pace = set.pace();
      const line = set.recentLines().at(-1) ?? '';
      const fresh = line !== lastLineSeen;
      if (fresh) lastLineSeen = line;

      // The creator got it, and the cohost has not been told through a move: tell it once it has had a moment.
      if (unconfirmed && (fresh || (now - settledAt >= 2500 * pace && quiet >= 1500))) {
        const told = unconfirmed;
        unconfirmed = null;
        set.cue(`They said your secret. ${told}`, true);
      }
      if (advanceWhenQuiet) {
        const since = now - settledAt;
        if (phase === 'solved' && fresh && WANTS_NEXT.test(line) && since >= 2000) return deal();
        const due = phase === 'intro' ? (set.recentLines().length > 0 && quiet >= 1500 * pace) || since >= FIRST_ROUND_AT_LATEST * pace : (since >= NEXT_ROUND_AFTER * pace && quiet >= NEXT_ROUND_GAP * pace) || since >= NEXT_ROUND_AT_LATEST * pace;
        if (due) deal();
        else if (phase === 'intro' && !openingAskedAgain && since >= 5000 && quiet > 0 && set.recentLines().length === 0) {
          openingAskedAgain = true;
          set.cue(openingCue, true);
        }
        return;
      }
      if (phase !== 'guessing' || !secrets || now < dealtAt) return;

      if (fresh) {
        last = { by: 'cohost', text: line };
        prodded = 0;
        // A try it said without making the move still counts when it lands.
        if (!pending && scale && namesCard(line, secrets.creator)) {
          tries.cohost.push({ text: secrets.creator.name, score: null });
          pending = { text: secrets.creator.name, right: true, at: now, asked: false };
        }
        // The same for an exact number it asked about without recording it ("Are you seventy?").
        const asked = !pending && !scale ? exactGuess(line) : null;
        if (asked !== null && asked !== secrets.cohost.value && !tries.cohost.some((t) => t.text === String(asked))) {
          tries.cohost.push({ text: String(asked), score: null });
          pending = { text: String(asked), right: asked === secrets.creator.value, at: now, asked: false };
          set.publish();
        }
      }

      // A try waits for the creator's answer. If none comes, the producer steps in.
      if (pending) {
        if (quiet >= TRY_ANSWER_AFTER * pace || now - pending.at >= TRY_AT_LATEST * pace) settleTry(null);
        return;
      }

      if (quiet < 1000) {
        // Someone is talking, or only just stopped.
      } else if (last.by === 'creator') {
        if (prodded === 0 && quiet >= COHOST_OWES_AFTER * pace) {
          prodded = 1;
          set.cue(
            scale
              ? `They said: "${last.text.slice(0, 140)}" and you have not answered. If they named a ${deck.noun} in that, call rate_theirs with it and your number now, without a word, and then say what it tells you. If they only gave you a number or talked, answer that in a few words and name nothing. ${ANCHOR}`
              : `They said: "${last.text.slice(0, 140)}" and you have not answered. Answer it now, then take your own go. ${ANCHOR}`,
            true,
          );
        }
      } else if (last.by === 'cohost') {
        if (prodded === 0 && quiet >= NEEDLE_AFTER * pace) {
          prodded = 1;
          // (Nobody is in a hurry: the waiting is cut out afterwards. It keeps them company; it does not rush them.)
          set.cue(`They have been thinking for a while. Say one easy line to keep them company: a guess at what they are stuck on, or your theory about their secret. No hurry in it, and nothing about how long they are taking. Do not ${scale ? 'name anything new' : 'ask a new question'}. ${ANCHOR}`, true);
        }
      } else if (prodded === 0 && quiet >= NOBODY_AFTER * pace) {
        prodded = 1;
        outOfTurn = true;
        set.cue(`Nobody is doing anything. Take your go now: ${scale ? 'call my_next_guess, without a word, and then name what it gives you' : 'ask them ONE question about life at their number'}. ${ANCHOR}`, true);
      }

      // (A round used to be pushed along after a hundred seconds: "This round is dragging." The creator
      // asked for that to stop. The game is cut down afterwards, and live it only made the cohost nag.
      // In Guess the Number it is still told, once, that it has asked enough: that is a move, not a pace.)
      if (!scale && now >= pushAt) {
        pushAt = Infinity;
        set.cue(`You have asked enough: on your next go, guess an exact number, and sound sure of it.${tries.cohost.length ? ` You have already tried: ${tries.cohost.map((t) => t.text).join(', ')}.` : ''}`);
      }
    },

    state,

    logEntry() {
      // The recording keeps both secrets, so the edit can put on screen what each player cannot see.
      return {
        format: deck.format,
        title: deck.title,
        noun: deck.noun,
        phase,
        round,
        rounds,
        secrets: secrets && { creator: secrets.creator.name, cohost: secrets.cohost.name },
        tries: { creator: [...tries.creator], cohost: [...tries.cohost] },
        score: { ...score },
        lastResult: lastResult && { winner: lastResult.winner, creator: lastResult.secrets.creator.name, cohost: lastResult.secrets.cohost.name },
      };
    },

    character() {
      // Nothing in this game is wanted or not (there is nothing to buy or to rank), but how it went is
      // how the cohost walks into its next game.
      return { wants: {}, mood: feelings.leave() };
    },

    memories() {
      if (history.length < 2) return [];
      const out: string[] = [];
      const missed = history.filter((h) => h.winner === 'cohost').at(-1);
      if (missed) out.push(`in an earlier game of ${gameName} they could not get your ${deck.noun}, ${missed.secrets.cohost.name}`);
      const slow = history.filter((h) => h.winner === 'creator' && h.tries.creator >= 8).at(-1);
      if (slow) out.push(`in an earlier game of ${gameName} it took them ${numberInWords(slow.tries.creator)} goes to get ${slow.secrets.cohost.name}`);
      if (phase === 'finished' && score.cohost !== score.creator) {
        out.push(score.cohost > score.creator ? `you beat them ${numberInWords(score.cohost)} to ${numberInWords(score.creator)} at ${gameName}` : `they beat you ${numberInWords(score.creator)} to ${numberInWords(score.cohost)} at ${gameName}, and you want it back`);
      }
      return out.slice(-3);
    },
  };
  return api;
}
