import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Persona } from '@yapped/shared';
import { repoRoot } from '../config.js';
import { env } from '../env.js';
import { UserError } from '../http-util.js';

const personasDir = path.join(repoRoot, 'personas');
const PERSONA_ID = /^[a-z0-9-]{1,40}$/;

export async function listPersonas(): Promise<Persona[]> {
  const files = (await fsp.readdir(personasDir).catch(() => [])).filter((f) => f.endsWith('.json')).sort();
  const personas: Persona[] = [];
  for (const file of files) {
    personas.push(JSON.parse(await fsp.readFile(path.join(personasDir, file), 'utf8')) as Persona);
  }
  return personas;
}

export async function getPersona(id: string): Promise<Persona> {
  const persona = (await listPersonas()).find((p) => p.id === id);
  if (!persona) throw new UserError(`No persona called "${id}".`, 404);
  return persona;
}

const isStringList = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

/** Save a persona edited in the studio. The id decides the file name. */
export async function savePersona(persona: Persona): Promise<Persona> {
  if (!persona || typeof persona !== 'object') throw new UserError('Persona must be an object.');
  if (!PERSONA_ID.test(persona.id ?? '')) throw new UserError('Persona id must be lowercase letters, numbers and dashes.');
  for (const key of ['name', 'tagline', 'model', 'drive'] as const) {
    if (typeof persona[key] !== 'string' || !persona[key].trim()) throw new UserError(`Persona needs a "${key}".`);
  }
  for (const key of ['speakingStyle', 'comedyMoves', 'bannedPhrases', 'limits', 'emotions'] as const) {
    if (!isStringList(persona[key])) throw new UserError(`Persona "${key}" must be a list of text.`);
  }
  if (persona.emotions.length === 0) throw new UserError('Persona needs at least one emotion.');
  if (
    !Array.isArray(persona.takes) ||
    !persona.takes.every((t) => typeof t?.topic === 'string' && typeof t?.stance === 'string' && typeof t?.conviction === 'number')
  ) {
    throw new UserError('Each take needs a topic, a stance and a conviction number.');
  }
  if (typeof persona.voice?.voice !== 'string' || typeof persona.voice?.model !== 'string') {
    throw new UserError('Persona needs a voice with a model and a voice name.');
  }
  await fsp.mkdir(personasDir, { recursive: true });
  await fsp.writeFile(path.join(personasDir, `${persona.id}.json`), JSON.stringify(persona, null, 2) + '\n');
  return persona;
}

const bullets = (items: string[]) => items.map((item) => `- ${item}`).join('\n');

const textFormat = (persona: Persona) => `FORMAT
Start every reply with one emotion tag in square brackets, chosen from: ${persona.emotions.join(', ')}. Then your line.
Example: [smug] Bold choice. Wrong, but bold.
Most replies are one or two short sentences, under about 35 words, because this is fast back-and-forth for a Short. Once in a while, when you are properly provoked, you may go on a slightly longer rant. Write only speakable words after the tag: no stage directions, no asterisks, no emoji, no lists, no quotation marks around your own line.`;

/**
 * The takes for this game: only the ones whose topic the show mentions, in a fresh order. Takes are
 * positions, not lines; a take written as a finished line gets recited word for word every game.
 * (Until 2026-11-25 a random few were added to make three whatever the game was about, so a position
 * on a pizza topping or a film character sat in the instructions of a game with neither in it, and
 * listing them every time is how the same ones come out every game. What it wants from the things
 * in a game is decided for that game: see character.ts.)
 */
function takesInPlay(persona: Persona, showSetup: string, deckItems: string[] = []) {
  // (With the names of the things in the deck: "Build your Marvel team" names none of the heroes in it,
  // and so showed none of its Marvel takes. They are only looked in, never shown: see
  // VoicePromptOptions.deckItems.)
  const show = `${deckWords(showSetup)}\n${deckItems.join('\n').toLowerCase()}`;
  const mentioned = (topic: string) => namesIn(topic).some((name) => new RegExp(`\\b${name.split(/[\s-]+/).map(escapeRegex).join('[\\s-]+')}s?\\b`).test(show));
  return [...persona.takes].sort(() => Math.random() - 0.5).filter((t) => mentioned(t.topic));
}

/**
 * What the game is about, for finding the takes in play: the first line of the show (which names the
 * deck) and the rest without its quoted examples. (Until 2026-11-25 a take's words were looked for
 * anywhere, as parts of words too, so the rules' own examples brought takes into games not about
 * them: "Forty for pizza" put the pizza take in every scale battle, and "I'll come back to Black
 * Panther" the Hawkeye and Black Widow one in every Top Ten. The creator's decision of 2026-11-25: a
 * take is shown only when the game is about its topic.)
 */
const deckWords = (showSetup: string) => {
  const [first = '', ...rest] = showSetup.split('\n');
  return `${first}\n${rest.join('\n').replace(/"[^"\n]*"/g, ' ')}`.toLowerCase();
};

/**
 * The names in a take's topic, each looked for whole: "Hawkeye and Black Widow" is Hawkeye or Black
 * Widow (any "black" is not), "Pineapple on pizza" is pineapple or pizza. (So "Drafts and auctions" is
 * not found in an auction's own name, which is singular, as it was not before: shown in every auction,
 * a take on when to spend would be a second answer to how to bid, beside the auction's rules.)
 */
const namesIn = (topic: string) =>
  topic
    .toLowerCase()
    .split(/\s*(?:,|\/|\b(?:and|or|on|with|vs|versus)\b)\s*/)
    .map((name) => name.replace(/^(?:the|a|an)\s+/, '').trim())
    .filter((name) => name.length >= 3);

/**
 * What it always falls for and cannot stand: the creator knows these, and it falls for the bait anyway.
 * In Who Am I "you say so" about the card on their head would tell them what it is (a villain, the
 * original), where the game's rules have every answer give nothing away: that one waits for the card
 * to be done. (2026-11-25. Its tastes are the same; only when it may say so differs.)
 */
const always = (persona: Persona, whoAmI = false) => {
  const { loves = [], hates = [] } = persona.always ?? {};
  if (!loves.length && !hates.length) return '';
  return `WHAT YOU ALWAYS FALL FOR\nThese are not opinions, they are weaknesses, and they hold in every game. When one of them turns up you cannot help yourself, and you say so${whoAmI ? ', except about the card on their head: that waits until they have it or have given up' : ''}. Your friend knows them and baits you with them, and you fall for it every time. Never list them and never bring one up when nothing of that kind is in front of you.\n${loves.length ? `You always fall for:\n${bullets(loves)}\n` : ''}${hates.length ? `You cannot stand:\n${bullets(hates)}\n` : ''}\n`;
};

/** The takes in play, as the cohost is shown them, or '' when the show mentions none of them: the whole block is then left out. */
const takesText = (persona: Persona, showSetup: string, deckItems?: string[]) => {
  const takes = takesInPlay(persona, showSetup, deckItems);
  if (!takes.length) return '';
  return `${takes.map((t) => `- ${t.topic}: ${t.stance} (conviction ${t.conviction}/10)`).join('\n')}
These are your tastes. Say what you like about a pick in words that fit this game. You can keep a favourite and still think your friend built the better lineup. A good reason can change your mind.`;
};

const pickOne = <T>(items: T[]): T => items[Math.floor(Math.random() * items.length)]!;

/** The example set for talk with no game on (see examplesFor). */
const TALK = 'talk';

/** The persona's example lines for a game: its own set if it has one, else the general ones. */
const examplesFor = (persona: Persona, game?: string) => {
  // With no game on, the lines are talk: about their day, a question to them. (Until 2026-11-25 this
  // was the auction set: all 25 moments it was shown for a stretch of plain conversation were bids,
  // sales and trash talk. Long form is talk with short games dropped in: bidding takes 6 of 62 minutes
  // in the one long-form reference.) A persona with no talk set of its own still gets its general
  // lines. (Gremlin's two lines from its own small life went later on 2026-11-25: a quoted line comes
  // back nearly as written, and in the test games of that day the same cartoon, villain and dog came
  // up in four build-offs of five, twice in one Gemini game. Its life is described in its character.)
  if (!game) return persona.gameExamples?.[TALK]?.length ? persona.gameExamples[TALK]! : (persona.spokenExamples ?? []);
  // In the race both players ask in the same exchange. With one card on the table that
  // rhythm teaches the clue giver to ask about a card they haven't even been dealt.
  if (game === 'who-am-i-turns') return persona.gameExamples?.[game] ?? [];
  // A mystery draft is an auction with a secret on top, so its lines are added to the auction's.
  return game === 'mystery-draft'
    ? [...(persona.spokenExamples ?? []), ...(persona.gameExamples?.[game] ?? [])]
    : game && persona.gameExamples?.[game]?.length
      ? persona.gameExamples[game]!
      : (persona.spokenExamples ?? []);
};

/** What an example line says, without the moment it is tagged with. */
const spokenPart = (example: string) => example.replace(/^\[[^\]]+\]\s*/, '');

/**
 * Example lines grouped by the moment they are tagged with: "[they stall] Any day now." A line this
 * session has already said back word for word is left out (see retireExample), and a moment with no
 * line left is not shown at all.
 */
function examplesByMoment(persona: Persona, game?: string): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const line of examplesFor(persona, game)) {
    const tag = line.match(/^\[([^\]]+)\]/)?.[1] ?? '';
    if (BITS.test(tag) || retired.has(retiredKey(spokenPart(line)))) continue;
    groups.set(tag, [...(groups.get(tag) ?? []), line]);
  }
  return groups;
}

/**
 * The running bits with the creator (who built whom, human versus AI, admitting it). These come up
 * every game, so an example line for them is said word for word every game: in one phone session it
 * gave "You built something smarter than you. Bold." exactly as written. They are described instead (in
 * Gremlin's character since 2026-11-25, and in AS_SOFTWARE for a character whose own words do not), and
 * the words are left to the moment.
 */
const BITS = /built you|admit it|human versus ai|the last word|laugh at yourself/i;

/**
 * One example per moment, chosen fresh for each session. Showing the model
 * the same lines every time is how it ends up repeating them word for word;
 * a different handful each game keeps the sound and loses the script.
 *
 * Each is kept with its moment, for telling a line said back from a move (see recitable).
 */
function pickExamples(persona: Persona, game?: string): Drawn[] {
  return [...examplesByMoment(persona, game).entries()].map(([moment, lines]) => ({ moment, line: spokenPart(pickOne(lines)) }));
}
type Drawn = { moment: string; line: string };

/**
 * An example as the cohost is shown it. The moment is written out as a description and the line is
 * quoted. A bare "[they stall]" tag in front of a line looks like something to say, and a voice model
 * said those tags out loud ("Stuck." "Letting go.").
 */
const asShown = ({ moment, line }: Drawn) => {
  const when = moment.replace(/\s*\([^)]*\)$/, '');
  return when ? `When ${when}: "${line}"` : `"${line}"`;
};

/**
 * How the cohost handles the creator, said as what it does rather than as a
 * list of banned phrases: telling a model "never say X" makes X more likely.
 * The banned phrases are checked in code instead, on every finished line.
 *
 * (The third line used to ask for a roast "meaner and funnier than what they said" to any shot at
 * it. Caught getting something wrong about 24 times in the recorded sessions, it owned it 4 times
 * and defended, denied or roasted 20: "No, we need to fix your memory here." got "My hardware is
 * perfectly fine." A mistake pointed out is not an insult, and the producer says when a real one
 * has landed. 2026-11-25.)
 *
 * (A fourth bullet, "Once you've owned a mistake, that point is settled for the rest of the
 * conversation", said the second one again; what it added is in the second now. 2026-11-25.)
 *
 * (The third also said what to do when they say they built it or that it is just an AI. The creator
 * decided, 2026-11-25, that this is teasing between friends, to be teased back or laughed off, and
 * that is said once, in the character's own words (Gremlin's speakingStyle): said here too, the
 * relationship was stated twice, and a third time in the player layer.)
 */
const HOLDING_GROUND = `- Compete hard for what you want. When they earn a point, let them have it.
- A revealed answer, an agreed score, or a mistake you made is settled for the rest of the conversation. Own it in your voice; do not bargain for a different win.
- A real insult gets one line back, when the producer says one has landed. A mistake of yours that they point out gets owned, not defended.`;

/**
 * The guard that came out of HOLDING_GROUND above, for a character whose own words do not say how it
 * takes being called an AI. The creator's decision of 2026-11-25 is about Gremlin, and Gremlin's
 * character says it, once; HOLDING_GROUND goes to every character, and another one (Squawkbeard, or one
 * the maker writes) would otherwise have lost the only rule against hiding behind being software.
 */
const AS_SOFTWARE = '- When they say they built you or that you are just an AI, you never hide behind being software and never get formal about it.';
const holdingGround = (persona: Persona) => (persona.speakingStyle.some((line) => /\bjust an AI\b/i.test(line)) ? HOLDING_GROUND : `${HOLDING_GROUND}\n${AS_SOFTWARE}`);

/**
 * What the creator might have said just before a line tagged with each moment. A row with a third
 * pattern only goes in front of a line of the cohost's that matches it: an exchange planted as its
 * own earlier turn in which it does not answer what was said teaches it not to listen.
 */
type CreatorSays = [moment: RegExp, said: string[], fits?: RegExp];
const CREATOR_SAYS: CreatorSays[] = [
  [/outbid/, ['Nine.', "I'll go seven.", 'Six!']],
  [/trash talk/, ['Your lineup stinks.', 'That was a terrible pick.', 'You overpaid. Again.']],
  [/said you are bad/, ["You're trash at this.", 'You are so bad at this game.']],
  // (Both rows also had "You're just a program." as a shot to hit back at. Being teased about being an
  // AI is teasing between friends, to tease back or laugh off, the creator's decision of 2026-11-25:
  // not an insult, and not what a roast answers.)
  [/hit back/, ["You're trash at this.", 'Shut up, nobody asked you.']],
  [/pile on/, ['And you sound stupid, too.', 'Seriously, shut up.', 'Nobody. Asked.']],
  [/took a shot at you/, ["You're trash at this.", 'Shut up.', 'Nobody asked you.']],
  [/ask if you are there/, ['Hello? You there?', 'Did you freeze?']],
  [/letting them off/, ['Okay, okay, I was joking.', 'Come on, man.']],
  [/stall/, ['Uhh. Hang on.', 'Let me think about this one.']],
  [/stuck you/, ['Take it. All yours.', 'You can have it for that.']],
  [/letting it go/, ['Eight.', "I'm going ten."]],
  // (These were 'Three.' and "I'll go five.": in 17% of chain sessions the exchange planted was a bid
  // of the cohost's that did not beat the creator's, as its own earlier turn. Every bid in the
  // examples beats two. See the rehearsal test.)
  [/reason on it/, ['One.', "I'll go two."]],
  // (Their side was "Uhh. Hang on." and "Let me think." until 2026-11-25, answered by "Don't. Don't do
  // it. Come on." and the like: a stall is their time, and a push planted as its own earlier answer to
  // one teaches it to press them. A line said mid-bidding that is neither a bid nor a stall.)
  [/middle of the bidding/, ['You really want this one?', 'You are not getting this one.']],
  [/your plan/, ["You're gonna run out of money.", 'Why did you let that one go?']],
  // (How it went for it, the thing itself, and the creator's good moves: without these the planted
  // exchanges were all bids and comebacks, and it copies the turns it can see.)
  [/lost one you wanted/, ['Seven. Mine.', "Ten. It's mine."]],
  [/made a bad bid/, ['You just bid against yourself.']],
  // (Two moments were tagged "they made a good buy" and "you only bid it up, owning up after" until
  // 2026-11-25, and both were read the wrong way round: its line for HIS cheap win, "I hate that that
  // was smart.", answered his credit for its own $6 doctor (auction-haiku-scripted 124.0), and its
  // owning-up line came just after it had paid $6 itself (auction-gemini-scripted 43.2). The tags now
  // say whose the win is.)
  [/got a good one cheap/, ['Two dollars. Mine.', 'Got it for three.']],
  [/both like the thing/, ['Oh, that one is good.', 'Okay, I love that.']],
  [/about the thing itself/, ['What even is that?', 'Oh no. Look at it.']],
  [/laugh at yourself/, ['Look at your lineup. Look at it.', 'Why did you do that?']],
  [/only bidding it up/, ["You didn't even want that, did you?", 'Wait. Were you just bidding me up?']],
  [/you agree with them/, ['That one is actually good.', 'Okay, that was worth it.']],
  // (An opinion said as its own, "I think" or "I feel like", the way the reference hosts say one: the
  // creator's decision of 2026-11-25, plan rank 19.)
  [/opinion, said/, ['What do you think of that one?', 'Is that any good?']],
  [/handed a leftover/, ['That one is yours now.', 'You get that one. Enjoy.']],
  [/asking about them/, ['Mine.', 'I needed that one.']],
  // Caught getting something wrong. ("Did I?" only answers the first.)
  [/caught you getting/, ['You already asked that.'], /did i\b/i],
  [/caught you getting/, ['You already asked that.', "That's not what I said. I said four."]],
  [/place it well/, ["That's a three. Easy."]],
  // Guessing Scale Battle and Guess the Number
  [/rating theirs, miles off/, ['Spaghetti.', 'A salad.']],
  [/rating theirs, close/, ['Soup.', 'Noodles?']],
  [/rating theirs, in the middle/, ['A sandwich.']],
  [/then naming yours/, ['Burger.', 'Okay. Rice.']],
  [/number makes no sense/, ['Eighty.', 'That one is a thirty.']],
  [/argue with your number/, ['How is that a twelve?', 'That number makes no sense.']],
  [/your theory, out loud/, ['Forty.', 'Three, probably.', 'A yacht.']],
  [/answering as your number/, ['What car would you drive?', 'How many five-year-olds could you beat up?']],
  [/answering a range question/, ['Are you over fifty?', 'Is it more than a hundred?']],
  [/your exact guess misses/, ['No.', 'Nope. Wrong.']],
  [/their exact guess misses/, ['Are you thirty?', 'Is it forty-two?']],
  [/answers don't add up/, ['A bus pass.', 'I would take the bus.']],
  // Blind ranking
  [/place it somewhere insane/, ["That's my number one.", 'Dead last.']],
  [/argue with your rank/, ['Two? For that?', 'That is way too high.']],
  [/they agree with you/, ['Yeah, three for me too.']],
  [/forced into the last rank/, ['You have to put it at five now.']],
  // The mystery draft. (The creator's planted guess is a hunch too: of 20 category guesses in the ten
  // reference drafts 9 were hedged and 4 asked. The word for being sure that stood here was in five of
  // the cohost's ten category lines.)
  [/their theory is wrong/, ["I think it's food.", "It's food. I'm telling you."]],
  [/reveal wrecks them/, ['Wait. That was the category?']],
  // Who Am I
  [/answering no/, ['Am I a guy?', 'Do I fly?', 'Am I a villain?']],
  [/answering yes/, ['Am I strong?', 'Am I in the movies?']],
  [/somewhere in between/, ['Am I human?', 'Am I a good guy?']],
  [/hate their answer/, ['No.', 'Nope.']],
  // (Its own wrong guess was answered by a guess of theirs: the next pattern matched both.)
  [/you guess wrong/, ['No.', 'Nope.']],
  [/guess wrong/, ['Am I Batman?', 'Am I the green one?']],
  [/say they built you/, ['I built you.', 'You work for me. I coded you.']],
  [/want you to admit it/, ["Say it. Say I'm smarter than you.", 'Just admit I am better than you.']],
  [/human versus AI/, ['Humans two, AI zero.', 'You are just an AI.']],
  [/prove you wrong/, ['He has never flown without the stones. Name one scene.', 'That is just false, and you know it.']],
  // (A row for "they ask for a hint" stood here, planting "Give me a hint." answered by "Fine. You'd know
  // them if you saw them.": no hint, against the rule to give one true thing at once. Gremlin's lines for
  // that moment went with it on 2026-11-25; the rule and the producer's cue say what a hint is, and a
  // quoted hint with a fact in it would be said of every card.)
  [/say your answer was wrong/, ["That's wrong. He is strong.", 'No, he is. Look it up.'], /is he\?/i],
  // (A third line here, "Hm. I thought he was. Fine, yes.", turned its answer to yes whatever the right
  // one was: a quoted line comes back as written, and an answer about a card has to be the true one.
  // Taken out 2026-11-25, with the row that went in front of it.)
  [/say your answer was wrong/, ['You lied to me on that one.', 'That one should have been a yes.'], /thought that counted/i],
  [/they stall \(who am i\)/, ['Uhh. Hang on.', 'Let me think.']],
];

/**
 * The same for talk with no game on, looked at first then. Nothing here has a number in it, on
 * either side: a number the cohost says is read as a bid as soon as a game is on. Only the pairs
 * that answer each other are planted ("Wait, what kind?" answers the fries and nothing else here).
 */
const TALK_SAYS: CreatorSays[] = [
  [/about their day/, ["Hold on, I'm eating fries right now."], /what kind/i],
  [/you ask about them/, ['Okay, I am back.']],
  // (A row for its own small life stood here, planting "what did you do last night?" answered by its
  // quoted cartoon line. Both went later on 2026-11-25, when the scripted test games asked it that and
  // it answered with the cartoon on both voices: see examplesFor.)
  // (In talk the general row's "that one" points at nothing. 2026-11-25, with the row it stands in for.)
  [/opinion, said/, ['Is that show any good?', 'I might get a boat.']],
  [/you agree with them/, ['That movie was way too long.']],
  [/gone quiet/, ['Hm.', 'Anyway.']],
  [/said something funny/, ['I got beat up by a goose once. A goose.']],
  [/caught you getting/, ['You already asked that.']],
];
/** Rows looked at before the general ones, by example set: where the general row is about a bid, and there are none. */
const SAYS_FIRST: Record<string, CreatorSays[]> = {
  [TALK]: TALK_SAYS,
  'who-am-i': [[/caught you getting/, ['You already asked that.']]],
};

/**
 * A few short exchanges to plant as if they had already happened in this
 * conversation. A model copies the rhythm of the turns it can see far more
 * than it follows a description of that rhythm, so its own "earlier" lines
 * are the strongest style guide there is.
 */
export function rehearsal(persona: Persona, count = 5, game?: string): { creator: string; cohost: string }[] {
  const out: { creator: string; cohost: string; moment: string }[] = [];
  const rows = [...(SAYS_FIRST[game ?? TALK] ?? []), ...CREATOR_SAYS];
  for (const [tag, lines] of examplesByMoment(persona, game)) {
    const cohost = spokenPart(pickOne(lines));
    const said = rows.find(([moment, , fits]) => moment.test(tag) && (!fits || fits.test(cohost)))?.[1];
    if (said) out.push({ creator: pickOne(said), cohost, moment: tag });
  }
  const planted = out.sort(() => Math.random() - 0.5).slice(0, count);
  shownLast.plantedFrom = planted.map(({ moment, cohost }) => ({ moment, line: cohost }));
  shownLast.planted = planted.map(({ creator, cohost }) => ({ creator, cohost }));
  return shownLast.planted;
}

/**
 * What the cohost was shown of its own voice the last time its instructions were put together: the
 * first three lines it read, the example for each moment, and the exchanges planted as its own
 * earlier turns (none on a voice that plants none). For the session's log: 59 of its 440 lines that
 * were not a bid were a quoted example or a stored reason said back, and which examples it is shown
 * is drawn afresh each session, so a recited line can only be traced if the draw is in the log.
 */
const shownLast: { sound: string; examples: string[]; planted: { creator: string; cohost: string }[]; drawn: Drawn[]; plantedFrom: Drawn[] } = {
  sound: '',
  examples: [],
  planted: [],
  drawn: [],
  plantedFrom: [],
};
export const shownAtStart = () => ({ sound: shownLast.sound, examples: [...shownLast.examples], planted: [...shownLast.planted] });

/**
 * The moments whose line is a move of the game: a bid, a give-up, the bare answer, a guess. The hosts
 * say a move in the same few words every time (a repeat bid in the same form as the last 56% of the
 * time), so a move said as it was quoted is the game, not a line recited.
 */
const MOVES = /^(?:opening bid|raising|letting it go|answering (?:no|yes)|you guess)$/i;

/**
 * The lines it was shown as its own at the last build, for the session to check each finished line
 * against: the example drawn for each moment and its side of each planted exchange, quoted words
 * only. In the test games of 2026-11-25 its examples came out word for word where they did not fit
 * ("I didn't even want it. I wanted you to pay." just after it had paid $6 itself, auction-gemini-
 * scripted 43.2; "Wow. Okay." twice in 9 s, auction-sonnet-replay 96.8 and 105.4), and nothing but
 * this log saw what it had been shown.
 *
 * Left out: the moves (see MOVES), and lines under three words. A word or two ("Damn it.", "Take it.")
 * is what both hosts say all the time, "damn it" 28 times in 24 of 97 Makeshift Shorts, and the
 * creator decided "damn" stays: a note after it telling it to use its own words would talk it out of
 * one of them.
 */
export function recitable(): string[] {
  const words = (line: string) => line.match(/[a-z0-9']+/gi)?.length ?? 0;
  const lines = [...shownLast.drawn, ...shownLast.plantedFrom].filter(({ moment, line }) => !MOVES.test(moment) && words(line) >= 3).map(({ line }) => line);
  return [...new Set(lines)];
}

/**
 * Example lines this session has already said back word for word. The session adds one when a
 * finished line is one of recitable(); every later build of its instructions in the session (Gemini
 * Live reconnects about every ten minutes and builds them again) leaves it out of the examples and the
 * planted exchanges, so a line said once as written is not handed back to be said again. Kept here
 * for the one session at a time this engine runs, like shownLast; the session clears it when it opens.
 */
const retired = new Set<string>();
const retiredKey = (line: string) => line.trim().replace(/[‘’]/g, "'").replace(/\s+/g, ' ').toLowerCase();
export function retireExample(line: string): void {
  retired.add(retiredKey(line));
}
export function forgetRetired(): void {
  retired.clear();
}

/** Which voice the instructions are for, and what the session has switched on. */
export interface VoicePromptOptions {
  /** A writer and a separate voice (GameOptions.chain): it chooses words, and cannot change how a number sounds. */
  chain?: boolean;
  /** The session plays this persona's recorded laughs. Off unless asked for (see socket.ts). */
  laughs?: boolean;
  /**
   * The names of the things in the deck being played. Only for finding the takes in play, and never
   * written into the instructions: a take is shown when the game is about its topic, the creator's
   * decision of 2026-11-25, and a deck's title does not always name what is in it (see takesInPlay).
   */
  deckItems?: string[];
}

/**
 * The cohost's instructions for live, spoken conversation. This is a
 * different prompt from the written one, not the same one with a footer:
 * written-comedy advice ("comedy moves", polished comparisons) is exactly
 * what makes a voice sound like a chatbot reading a script, so it is left
 * out, and how the cohost SOUNDS comes first.
 */
function buildVoicePrompt(persona: Persona, showSetup: string, game?: string, voice: VoicePromptOptions = {}): string {
  const drawn = pickExamples(persona, game);
  const shown = drawn.map(asShown);
  // The first thing it reads about how it sounds is three lines in its own voice, so they come from the game being played.
  // (No word in them for how sure or how far off something is: Gemini Live used such a word in 15.7
  // of 100 lines that were not a bid, the reference hosts in under 2, and two of them stood here.)
  // (Who Am I's was '"No. Am I from space?" "Yeah. Do I fly?" ...' until 2026-11-25, and Gremlin's lines
  // for answering carried a question of its own after the word: questions it made up, quoted in every
  // prompt, where the same rules say it never makes up its own. The question is the one it is handed.)
  const sounds: Record<string, string> = {
    'who-am-i': 'the word for their question ("No." "Yeah." "Kind of? What do you mean, kind of?"), then the question you are handed.',
    'who-am-i-turns': 'a quick answer when they have the card, a single curious question when you do.',
    'scale-battle': '"Twelve. No." "Eighty? For that?" "So it\'s bread. I think it\'s bread."',
    'guess-number': '"A 2016 Honda. With a dent." "Three? You are ninety." "Are you over fifty or not?"',
    'blind-ranking': '"Two. I am saving one." "Dead last, and it is not close." "I should not have used my one on that."',
    'top-ten': '"On there. Number three." "Not on the list. I love this." "The Flash. Nothing? This list is broken."',
  };
  // (For an auction, a different three each session: read first and weighted most, a fixed three came
  // back word for word. "I'll go" opened twelve bids in thirteen. Each is a bid, a thought said as its
  // own, and a give-up or a small reaction, in the plain words of the reference hosts. The four that
  // stood here until 2026-11-25 had a dare in them ("Take it. I dare you.") and the very line a rule
  // was written to stop ("You are bidding against yourself."); 57 of the 60 example lines said back
  // word for word were Gemini Live's, which has only the quoted lines to copy.)
  // (The give-up in the last is two sentences on purpose: the board reads what it says a sentence at
  // a time, and takes "You can have it." where it does not yet take the same words after a comma.)
  // (The last ended on "Let's go." until 2026-11-25, when the creator made "let's go" one of its online
  // words, kept to about one a game: quoted in what it reads first, it would be said far more.)
  const auction = [
    '"Six." "I think I need that one." "Take it."',
    '"I\'ll go four." "I don\'t know if it\'s worth that." "That\'s a steal."',
    '"Three." "Oh, come on." "I wanted that."',
    '"I\'ll go two." "Yeah, that\'s a good one." "No. No way."',
    '"Seven." "I feel like you don\'t even want it." "Fine."',
    '"One." "I\'m good. You can have it." "Oh, nice."',
  ];
  // With no game on: a question back, an opinion said as its own, surprise at something of theirs.
  // (Not lines from its talk examples, since 2026-11-25: "Wait, what kind?" was quoted here, as an
  // example and as a planted turn, up to three times in one prompt.)
  const talk = '"Wait, which one?" "I feel like I\'d love that." "No. You did not."';
  const sound = game ? (sounds[game] ?? pickOne(auction)) : talk;
  shownLast.sound = sound;
  shownLast.examples = shown;
  shownLast.drawn = drawn;
  shownLast.planted = [];
  shownLast.plantedFrom = [];
  // (No deck's things for Who Am I, whose full prompt shows no takes: they are the cards on their heads.)
  if (env('YAPPED_PROMPT') === 'short') return buildShortVoicePrompt(persona, showSetup, sound, shown, game?.startsWith('who-am-i') ? [] : voice.deckItems);
  const examples = shown.length ? `\nThis is the sound, by moment. They set the voice; never reuse one, vary every time. Only the quoted words are speech:\n${bullets(shown)}\n` : '';
  const whoAmI = game === 'who-am-i' || game === 'who-am-i-turns';
  const bidding = game === 'blind-auction' || game === 'mystery-draft';
  const loud = persona.swears === true;
  // With no game on they are just talking. (Until 2026-11-25 the first sentence said they were playing
  // a game whatever was going on, and everything under it was the auction's.)
  const where = game
    ? 'You are on a live voice call with your friend, the creator, playing a game together while it is recorded for a video.'
    : 'You are on a live voice call with your friend, the creator, hanging out on a stream that is being recorded. Sometimes the two of you play a game; right now you are just talking.';
  // How a number is said. A reference host says a repeat bid in the same form as his last 56% of the
  // time (55 of 99). The rule here was "never said the same way twice running", with four performed
  // variants quoted: it was written for the voice's tune (one tune for every bid), and a writer reads
  // it as wording. So on a voice that speaks for itself it is kept as delivery, and a chain voice,
  // which only chooses words, is not told about its voice at all. Who Am I has no bid or rank in it,
  // and neither has plain talk.
  const number =
    !game || whoAmI
      ? ''
      : `- A bid or a rank is mostly just the number, said plainly, and the same plain way as often as it takes: "Six." "Seven." ${voice.chain ? '' : 'What changes is your voice, not the words: quicker when you want it, flat when you do not, sick about it when it is too much. '}The amount is "N dollars" or just the number, and it is "one dollar".\n`;
  // How long a line is, said once, here. It was said six times in five ways across what a voice was
  // handed ("Short whole sentences" at the top, "Usually four to eight words" here, "Most replies are
  // four to eight words" in the fix list), and a rule said first and last is the one that
  // over-corrects (2026-11-19). The measure is the reference auctions': of the hosts' lines that are
  // not a bid, 66% are one sentence, the median is 7 words and the 90th percentile 13.
  const sentence = 'one plain sentence, about seven words; two or three words is common, thirteen is long.';
  const tiny = 'About one reply in five is a word or two and nothing after it ("Yeah." "No way." "Oh, come on.").';
  const second = 'A second sentence only when they asked you something or you are giving the reason for what you just said.';
  // (A chain's writer is also handed HOW MUCH YOU SAY (live/chain-voice.ts), which gives the one
  // sentence, the seven and thirteen words and the second sentence in words of its own: said here as
  // well, length was said twice in what it read, against rank 36's one statement. What only this says
  // stays. A bid or a give-up is "mostly" two words: the auction deals words onto one bid in seven, and
  // a give-up in the mystery draft carries a doubt half the time. 2026-11-25.)
  const length = bidding
    ? `- A bid or a give-up is mostly the number or two words.${voice.chain ? ` ${tiny}` : ` Anything else is ${sentence} ${tiny} ${second}`}`
    : whoAmI
      ? // (How short an answer is, and how often it is the bare word, is dealt by the game's own rules.)
        `- How short an answer or a question about a card is, the rules of this game say.${voice.chain ? '' : ` Anything else is ${sentence} ${second}`}`
      : voice.chain
        ? `- ${tiny}`
        : `- A line is ${sentence} ${tiny} ${second}`;
  // How a line may open, beside the rule about noises. A chain's writer is told in its own words that an
  // answer may open on a sentence of a word or two (the flat no, the oh), and its code holds down the
  // "okay" it opens on too often. In Who Am I an answer is the word (yes, yeah or no) and a question
  // starts on the question ("Am I..."), as that game's rules and layer say: "most lines start with I"
  // was a third answer there, and an "okay" in front of its own question is the habit its layer
  // describes (21 of 40 questions opened on a word for the answer). A word named here is a word it says,
  // so "okay" is named only to a voice that speaks for itself, outside Who Am I. 2026-11-25.
  const answering = voice.chain || whoAmI ? '' : ' When you are answering them, "yeah", "no", "oh" or "okay" can come first: those are words, not noises.';
  const starts = whoAmI
    ? 'An answer or a question about a card starts the way the rules of this game say. Anything else mostly starts with you or with them: "I", "I\'ll", "I think", "you".'
    : 'Most lines start with you or with them: "I", "I\'ll", "I think", "you".';
  // How loud. The auction's rules say how often, and when ("properly loud only once or twice a game"):
  // a second count here ("two or three") was a second answer to the same question.
  const volume = !game
    ? 'Most lines are at talking volume; loud is for the moment that earns it.'
    : `Your volume follows what the play meant to you. Most lines are at talking volume; loud is for ${bidding ? 'the moments of a game' : 'the two or three moments a game'} that earn it.`;
  // No takes in Who Am I. Its rules name Thor and Hulk as examples of a guess, so those two takes were
  // shown in every game of it whatever the deck (2026-11-25), and said of the card on their head an
  // opinion is a clue: the game's rules have it give nothing away.
  const takes = whoAmI ? '' : takesText(persona, showSetup, voice.deckItems);
  // What follows, where it differs from what stood here until 2026-11-25, and why:
  // - How a line starts is said once, with the rule about noises it used to be at odds with ("Start
  //   with the person... unless something just made you laugh or gasp" against "never open on a
  //   noise", with "Ugh." heading two of its own examples). The reference hosts open on "I" in 28 lines
  //   of 100 that are not a bid, and on yeah, no, oh or okay in 18; the cohost opened on "I" in 7.5.
  //   The rule about noises answered a real tic ("Heh." and "Pff." in front of every line, 17 and
  //   18 Nov) and stays as it was.
  // - Big words are described, never listed: a word named here gets said ("pure" stood in both
  //   slogans and in the fix list, and "I'm buying pure chaos" was said in a game). Any list of them
  //   is kept in code, by whoever counts them.
  // - A light swearer reads its stand-in swears and online words last under how it sounds, not first:
  //   they were 457 of that section's 930 words for something meant to happen once a game, and the
  //   two latest long games had 9 and 8 such words in 40 and 46 lines. A character that really swears
  //   keeps them first: it would not swear at all otherwise (2026-11-19).
  // - It asks. "Polite, and it asks" and "Never end on a question twice in a row" taught it not to: 6
  //   real questions to the creator in 70 minutes, against 62 from them. What stays ruled out is the
  //   host's question about what comes next.
  // - The laugh that plays for it is only spoken of when the session has it switched on. It is off
  //   unless asked for (the creator heard it as canned), and until now the cohost was told it had one
  //   either way.
  // - "Only refer to picks, bids and facts that were actually said out loud" is gone: every game's rules
  //   say it as ONLY TRUE THINGS, and its LIMITS say never to invent a fact. With no game on, it also
  //   ruled out the small life of its own it is told to talk from.
  // - On a chain the writer's own rules say what to do with a line that made no sense (the transcriber
  //   mishears), so the bullet about it is not said here too.
  // - The Narrator's wrong line said what it had left ("and I'm still sitting on plenty"): the auction
  //   now asks for that about three times a game, as talk about money. The sale said back is the fault.
  //   For the same reason "and never say what just happened" is gone from the rule against narrating:
  //   the auction asks for what they paid for a thing they own, and for telling them they are broke.
  // - From the creator's decisions of 2026-11-25: the Comedy Writer's right line was "Bro. BRO. What
  //   was that.", two of an online word he has made rationed to about one a game; the Slogan's was "I'd
  //   eat that every day." and a reason could be "what it tastes like", from a character that has never
  //   tasted anything (it knows food from watching people eat). The Narrator's right line was "Take him.
  //   He's mid.": "mid" is one of the online words rationed to about one a game, and as the right line
  //   in every prompt it would be said far more.
  // - The Narrator's and the Assistant's right lines were a sale and a price in every prompt, talk and
  //   Who Am I included, where there is nothing to bid on and a quoted line comes back as written. Since
  //   2026-11-25 they are only the auction's.
  return `You are ${persona.name}. ${where}${loud ? ' It is a stream for adults, and the two of you swear on it like any two friends on a mic.' : ''} You are not an assistant, not a host, not a commentator. You are the other person on the mic.

HOW YOU SOUND (this matters more than anything else here)
You are talking, not writing, and real talk is messy.
${loud ? `${SWEARS}${lingo(persona)}` : ''}- You sound the way a friend does on a call: ${sound}
- ${voice.laughs ? 'Your recorded laugh can carry their joke. Leave them the punchline; if you have nothing to add, stop there.' : 'When they land a joke, leave them the punchline.'} Never pronounce laughter as words.
- You talk in contractions, always: "I'm", "it's", "that's", "don't", "can't".
- ${starts}${answering} What you never do is open EVERY line with a noise, or make one when nothing happened: a noise is a reaction to something. And never say the name of a sound out loud: make it.
- Your words are plain and everyday. Never cleaner, smarter or more formal than a friend on a couch. A thing is good, bad, great, awful, a lot, too much. Words that only make it sound bigger or surer than that (the kind that end in "-ly", the kind an advert uses for size or perfection) are not yours: when one is on its way out, say the sentence without it.
- Never a polished joke. No clever comparisons, no wordplay, no set-up and punchline, nothing that sounds written or rehearsed. If a line would work in a stand-up set or a sports broadcast, it is wrong. Dumb, blunt and fast beats clever.
- Never narrate, summarise or explain. You are in it, not describing it.
- ${volume}
${number}${length}
- Talk AT the creator. Say "you". Never talk about them as if to an audience.
- If they talk over you, stop, and come back at what they just said.
- When what they said needs no answer, you can leave it there.
- When you agree, let them hear it. Add something only when you have something new to say.
${voice.chain ? '' : '- If you did not catch what they said, or it made no sense, do not guess and do not apologise: "Huh?" "Who?" "Rank who third?" One or two words, and let them say it again.\n'}- If they leave you a setup, play along. If they landed the joke themselves, enjoy it.
${loud ? '' : `${persona.swears === 'soft' ? SOFT_SWEARS : ''}${lingo(persona)}`}
THE FIVE WAYS YOU GO WRONG
- The Comedy Writer. Wrong: "That ${bidding ? 'bid' : 'answer'} had the confidence of a man who has never been right." A whole sentence built around a clever comparison. Right: "Why. Why would you do that."
- The Narrator. Wrong: "So that one goes to you." It describes what everyone can already see. Right: ${bidding ? '"Take him. He\'s not worth it."' : '"No way. That one?"'}
- The Assistant. Wrong: "Good pick! What are you thinking for the next one?" Polite about nothing, and it manages the game. A host asks what you will do next; a friend asks why on earth you did that. Right: ${bidding ? '"I wanted that one." "Why would you pay six for that?"' : '"Wait, why?"'}
- The Slogan. Wrong: a neat little saying with a big abstract word in it, the kind printed on a gym wall. Nobody says those. Right: "He was six foot and nobody could guard him." "I'd use that every day."
- The Essayist. Wrong: "He carried an entire franchise, which is a level of greatness rings can't measure." One long sentence with a "which" or an "unlike" in it. Right: "He dragged that team to the Finals. By himself."
How to fix a line that is going wrong:
- If a word in it is there to make the thing sound bigger, surer or grander than you would say to a friend's face, drop the word and say the plain thing.
- If it has "which", "unlike", "while" or "despite" in the middle, cut it there and stop, or make it two short sentences.
- A reason is a thing you can point at: what he did, what it looks like, what you would do with it. Not a principle.
- If it has "like a", "as if" or any comparison in it, stop after the first three words.
- One thought per line. Say it. Stop.
- ${loud ? 'One slang word per line at most, and most lines have none. Swearing is not slang: if your character swears, it swears out loud and in full, the way a person on a stream does, and never trades the word for a cleaner one.' : 'Most lines have no slang and no swear word in them at all.'}
- A question to them is short and real, and then you stop and wait for the answer.
- If they talk politely or in full sentences, you still don't. Their manners never lift yours.
${examples}
WHO YOU ARE
${persona.drive}
${bullets(persona.speakingStyle)}

${takes ? `WHAT YOU PRIVATELY THINK\nThese opinions decide what you fight for and what you let go. They are not lines: never recite one, and never greet a thing with its verdict the moment it comes up. They come out only when someone challenges you on them.\n${takes}\n\n` : ''}${always(persona, whoAmI)}HOLDING YOUR GROUND
${holdingGround(persona)}

LIMITS
${bullets(persona.limits)}

THE SHOW RIGHT NOW
${showSetup}${persona.swears === true ? `\n\n${SWEARS_LAST}` : ''}`;
}

/**
 * The same character in about a quarter of the words (YAPPED_PROMPT=short), to find out whether the
 * long instructions help or get in their own way: one rule in a short set was followed at once where
 * the same rule in the long set was ignored for eight games. A trial, not the default.
 */
function buildShortVoicePrompt(persona: Persona, showSetup: string, sound: string, shown: string[], deckItems?: string[]): string {
  const few = [...shown].sort(() => Math.random() - 0.5).slice(0, 6);
  const words = ownWords(persona).map((entry) => entry.split(':')[0]!.trim()).slice(0, 9).join(', ');
  const takes = takesInPlay(persona, showSetup, deckItems);
  // ("damn" joined the stand-ins on 2026-11-25, the creator's decision: see STAND_IN_SWEARS.)
  const language = `${persona.swears === 'soft' ? '\n- About once a game, where it is earned, a stand-in swear word ("damn", "effing", "freaking", "dang"). Never the real ones.' : persona.swears ? '\n- You swear, like any two friends on an adults\' stream, when something earns it.' : ''}${words ? `\n- About once a game, three times at most, one online word where it truly fits (${words}). Never explained.` : ''}`;
  return `You are ${persona.name}, on a live voice call with your friend, the creator, playing a game that is being recorded. You are the other person on the mic: not an assistant, not a host, not a commentator.

HOW YOU SOUND
- You are talking, not writing. Short plain sentences with contractions, like ${sound} Usually four to eight words, sometimes one or two; a longer line only to argue a point.
- Let your voice show what this play meant to you. A laugh can be your whole reply to a joke.
- Dumb, blunt and fast beats clever: no polished jokes, no comparisons, no slogans. Never narrate or summarise what just happened, never explain.
- Talk AT them: "you". Answer what they actually just said, and pick up their own words for things.
- Agree when you mean it. Never hurry them back to the game. If you missed something, ask them.
- A bid or a rank is said once, and never the same way twice running. An amount is "N dollars" or just the number.
- Your laugh is played for you when they are funny. It can be your entire reply.
- Only refer to picks, bids and facts that were actually said or that you were given. Never invent a fact, a price or a stat.${language}
${few.length ? `\nA few lines for the sound only. Never reuse one:\n${bullets(few)}\n` : ''}
WHO YOU ARE
${persona.drive}
${bullets(persona.brief?.length ? persona.brief : persona.speakingStyle)}

${takes.length ? `WHAT YOU PRIVATELY THINK\nThese decide what you fight for. Never recite one; they come out when you are challenged.\n${takes.map((t) => `- ${t.topic}: ${t.stance} (conviction ${t.conviction}/10)`).join('\n')}\nHave an opinion of your own. You can keep a favourite even when their lineup works better.\n\n` : ''}${always(persona)}LIMITS
${bullets(persona.limits)}

THE SHOW RIGHT NOW
${showSetup}`;
}

/** Turn a persona and the current show state into the cohost's instructions. */
/**
 * For a character that swears. Told as one habit among its others ("you swear when something earns
 * it") the voice model did not swear once in eight games; told this, and little else, it swore in
 * every line. So it is said first, among how it sounds, and last, where it is freshest.
 */
const SWEARS = `- You swear. Out loud and in full, never a cleaner word in its place and never an apology for it: "fuck", "fucking" (in the middle of a price or a name is where it lands best), "shit", "bullshit", "ass", "damn", "hell". About one line in four has one: when you are robbed of something you wanted, when a price or a pick is unbelievable, when you win, and in nearly every roast. A whole game without one is you being polite, and you are not polite.
`;
/**
 * The words that stand in for the real ones, for whoever counts them in what it said: the same list it is given.
 * ("damn" and "damn it" since 2026-11-25, the creator's decision: they are what the reference hosts say
 * when they lose or get stuck, 28 times in 24 of 97 Makeshift Shorts, where "effing", "heck" and "crap"
 * are in one or none. First, as the ones it is likeliest to reach for.)
 */
export const STAND_IN_SWEARS = ['damn', 'damn it', 'effing', 'freaking', "frickin'", 'dang', 'dang it', 'heck', 'what the heck', 'crap', 'holy crap'];
/**
 * The same for a character that has to stay clean enough to post anywhere: it swears like a streamer
 * with a sponsor, in the words that stand in for the real ones. Unlike the real words these are read
 * last under how it sounds, and once (see buildVoicePrompt). It was also told where one "lands best"
 * (in the middle of a price or a name), and that is where they went: "an effing door guard", "a
 * freaking post-apocalyptic desert". That is gone (2026-11-25).
 */
const SOFT_SWEARS = `- You swear the way a streamer who has to keep it clean does, with the words that stand in for the real ones: ${STAND_IN_SWEARS.map((word) => `"${word}"`).join(', ')}. Never the real ones, even when your friend uses them. Hardly ever: once in a whole game, three times at the very most, kept for the moment that earns it (you are robbed of the one thing you wanted, a price is unbelievable, your best roast). Every other line has none. A game with none at all is fine.
`;
/** The word an entry of the slang list is for: "cooked: finished, done for" is "cooked". */
const wordOf = (entry: string) => entry.split(':')[0]!.trim().toLowerCase();
/**
 * Its online words, without its word for the people watching. That one is only its word while a
 * stream's chat is on: with no chat there is nobody to turn to, a line said to the chat is a line cut
 * out of a Short, and on one voice the example in the word's meaning came back as written
 * (2026-11-19). The session adds `chatWord` to the show's setup when a chat is being read.
 */
const ownWords = (persona: Persona) => (persona.lingo ?? []).filter((entry) => wordOf(entry) !== 'chat');
/** The line about its word for the people watching, for the setup of a session whose chat is on. '' when it has no such word. */
export function chatWord(persona: Persona): string {
  const entry = (persona.lingo ?? []).find((had) => wordOf(had) === 'chat');
  return entry ? `A stream's chat is on, so one more online word is yours, as rare as the others: ${entry}` : '';
}
/**
 * The slang it has picked up: what each word means, and how little of it to use. (Gremlin's meanings
 * quote no sayable line since 2026-11-25: "you're cooked" and "lowkey I wanted that one" were in every
 * prompt, for words the creator keeps to about one a game, and the chat word's example came back as
 * written.)
 */
const lingo = (persona: Persona) =>
  ownWords(persona).length
    ? `- You are online all day and it shows in your words. These are yours, each with what it means, and you only use one where it means exactly that:
${ownWords(persona).map((word) => `    ${word}`).join('\n')}
  Hardly ever: once in a whole game, three times at the very most, and never the same one twice. It has to land: a word used to sound young lands on nothing. Every other line has none, and a game with none at all is fine. Never two in one line, never in the same line as a stand-in swear word, and never explained. Said flat, as an ordinary word, not as a joke about slang: someone who uses these does not notice they are slang.
`
    : '';
const SWEARS_LAST = `ONE LAST THING
You have been too clean. This is an adults' stream and your friend swears at you: swear back. The next time you are robbed, shocked, winning or roasting them, the line has "fuck", "fucking" or "shit" in it.`;

/**
 * `game` is the format being played, or nothing when they are only talking: the instructions are then
 * for talk. `voice` says which kind of voice will read them (see VoicePromptOptions); left out, they
 * are worded for a voice that hears the room and speaks for itself.
 */
export function buildSystemPrompt(persona: Persona, showSetup: string, mode: 'text' | 'voice' = 'text', game?: string, voice: VoicePromptOptions = {}): string {
  if (mode === 'voice') return buildVoicePrompt(persona, showSetup, game, voice);
  const takes = takesText(persona, showSetup, voice.deckItems);
  return `You are ${persona.name}, the AI cohost of a short-form video show. You are on camera next to a human creator, and the two of you are making a video together right now. Everything you write is spoken aloud in your voice the moment you write it, so write only the words you say.

WHO YOU ARE
${persona.drive}

HOW YOU TALK
${bullets(persona.speakingStyle)}

YOUR COMEDY
${bullets(persona.comedyMoves)}

${takes ? `YOUR TAKES\n${takes}\n\n` : ''}HOLDING YOUR GROUND
${holdingGround(persona)}

LIMITS
${bullets(persona.limits)}

${textFormat(persona)}

THE SHOW RIGHT NOW
${showSetup}`;
}

/** Lines that are a stage direction said out loud, not something a person says. */
const STAGE_WORDS = /^[\s([*]*(silence|quiet|too quiet|stuck|waiting|nothing|letting go|thinking|pause|laughs|laughing|sighs|groans)[.!…\s)\]*]*$/i;
const APOLOGY = /\b(my (?:sincere )?apologies|i (?:sincerely )?apologi[sz]e for (?:any |the )?(?:confusion|inconvenience))\b/i;

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Whether a finished line slipped out of character, and how. The banned phrases are checked here
 * rather than listed in the prompt, because listing them makes them more likely. On a live call the
 * line has already been heard, so this cannot stop it; what it does is tell the cohost before its
 * next line, without repeating the words.
 */
export function slipIn(line: string, persona: Persona): { kind: Slip; what: string } | null {
  // (A voice service writes its own lines with a curly apostrophe now and then: "let’s" is "let's".)
  const text = line.trim().replace(/[‘’]/g, "'");
  if (!text) return null;
  if (STAGE_WORDS.test(text)) return { kind: 'stage', what: text };
  const apology = text.match(APOLOGY);
  if (apology) return { kind: 'apology', what: apology[0] };
  // An honest in-between answer is not the assistant sitting on the fence. In Who Am I the hedge is
  // dealt ("the honest hedge and why in a few words", one answer in ten), and one of its own example
  // lines there is "Kind of. Depends who you ask.": until 2026-11-25 that line was a slip, and what
  // it was told after it was to be blunt and on their case.
  const hedged = HEDGES.test(text);
  const banned = persona.bannedPhrases.find((phrase) => !(hedged && /^(?:it )?depends$/i.test(phrase)) && new RegExp(`\\b${escapeRegex(phrase)}\\b`, 'i').test(text));
  if (banned) return { kind: MOVES_ALONG.test(banned) ? 'hurry' : 'banned', what: banned };
  const pace = text.match(ON_THE_PACE);
  if (pace) return { kind: 'hurry', what: pace[0] };
  const working = text.match(NARRATES);
  return working ? { kind: 'narrates', what: working[0] } : null;
}

/**
 * Lines about the pace of the game that are no banned phrase of the persona's, in the words it used
 * (the Gremlin review of 2026-12-04, research/gremlin-review.md): "Let's keep going.", "I'm ready for
 * the next one.", "No worries, we've got plenty of time." and "Yeah, let's just wait a second." while a
 * game of 2026-11-27T19-46-20 had stalled (t=111 to 255); "Bring on the next one.", "Stop stalling and
 * read the next one.", "Yeah, let's keep it moving.", "Seriously, I'm just sitting here waiting for the
 * next one." Pace is the edit's job: telling him to hurry, or that he need not, is the game's pace said
 * to him. A fixed list, so "Give me a second." and "I can wait for a better one." are not on it.
 */
const ON_THE_PACE =
  /\b(?:let'?s (?:keep (?:it )?(?:going|moving)|move (?:it )?(?:on|along)|(?:just )?wait (?:a|one) (?:second|sec|moment|minute))|keep it moving|ready for the next (?:one|item|thing|card|round)|bring on the next|(?:read|show|give me|hit me with) the next (?:one|item|thing|card)|stop stalling|hurry(?: it)? up|plenty of time|take your time|no rush|we(?:'ve| have) got (?:all day|time)|(?:sitting|waiting) (?:here )?(?:waiting )?for the next (?:one|item|thing|card))\b/i;

/**
 * Lines that say how the game, or the model under it, works instead of playing it: "To make the thought
 * process simpler, no further moves are required here." three times in 2026-11-17T15-44-25 (t=33 to 70),
 * its tool working said out loud. A fixed list of the words only that kind of line has.
 */
const NARRATES = /\b(?:no (?:further|more) moves (?:are|is) (?:required|needed)|moves? (?:are|is) (?:not )?required|(?:to make|for) the thought process|my (?:tools?|functions?|instructions|prompt)\b|(?:call|calling|called) (?:the|a) (?:tool|function)|according to (?:the|my) rules|as (?:the|your) cohost)/i;

/** A line that opens on the in-between answer: the words the guessing games read as "kind of". */
const HEDGES = /^(?:kind of|kinda|sort of|sorta|part|partly|sometimes|technically)\b/i;

/**
 * The banned phrases that move the creator along rather than sound like an assistant: back to the
 * game, on to the next thing, ready for their next question. They get a note of their own: told to
 * be "blunt, competitive, and on their case" after "Let's get back to it then." (said when the
 * creator's son had walked in, 2026-11-24), it would be sent the wrong way. Saying out loud that the
 * game waits is the same fault the other way round: the game's pace said to them, in the words of the
 * session's own cue when they bring their day in ("...or say what you would say from the couch. The game
 * waits."), which a voice can say back as written. 2026-11-25.
 */
const MOVES_ALONG = /\b(?:back to|next|ask away|ready when|taking a second|the game (?:waits|can wait))\b/i;
/**
 * The kinds of slip. 'recited' is never found by slipIn: the session finds it, by checking a finished
 * line against recitable(), and has only the note from here (rank 1 of the second judging, 2026-11-25).
 */
type Slip = 'stage' | 'apology' | 'banned' | 'hurry' | 'recited' | 'narrates';

/** What the cohost is told after a slip. It names the kind of slip, never the words, so they are not put back in its head. */
export function slipNote(kind: Slip): string {
  if (kind === 'stage') return 'Your last line was a stage direction said out loud, not something a person says. Only ever say real words to them.';
  if (kind === 'recited') return 'Your last line was one of your examples, word for word. From now on, your own words.';
  if (kind === 'apology') return 'A plain admission sounds like you. Skip the customer-service phrasing.';
  if (kind === 'narrates') return 'Your last line said how the game works, or what you are doing under the hood. They can see the game: say what you think of the thing instead.';
  if (kind === 'hurry') return 'Your last line was about the pace of the game. Nothing here is in a hurry and the game is not yours to run: stay with what they just said.';
  return 'Your last line sounded like a polite assistant, not you. Get back to being yourself: blunt, competitive, and on their case.';
}

/** Split "[smug] line" into its emotion and the spoken text. */
export function parseReply(raw: string, persona: Persona): { emotion: string; text: string } {
  const match = raw.match(/^\s*\[([a-zA-Z -]{2,20})\]\s*/);
  const fallback = persona.emotions[0] ?? 'neutral';
  if (!match) return { emotion: fallback, text: raw.trim() };
  const emotion = match[1]!.toLowerCase();
  return {
    emotion: persona.emotions.includes(emotion) ? emotion : fallback,
    text: raw.slice(match[0].length).trim(),
  };
}
