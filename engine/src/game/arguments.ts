import type { GameItem } from '@yapped/shared';
import type { Set } from './game.js';

/**
 * Things to argue from.
 *
 * In an argument the cohost made one point and then made it again in new words, and now and then gave
 * an item a power it does not have ("infinite snacks", for a vending machine the board says is stocked
 * once). Being told to bring a new reason each time did not change that: it had no other reasons to
 * hand. And nothing can be put in front of it between its replies, so they cannot be handed over as
 * the argument goes.
 *
 * So they are written before the game, one small private call per item: true things for the item, true
 * things against it, the catch its own description states, and a question for each side. When the game
 * knows which side the cohost is on (it ranked the thing higher, it won the item), that side's notes go
 * along in a message it is getting anyway. They are notes, not lines: what it is handed word for word
 * it says word for word.
 */
export interface Material {
  /** True things in the item's favour: what it does, a moment where it is great, what it spares its owner. */
  for: string[];
  /** True things against it: a moment where it is no use, what its owner still has to sort out. */
  against: string[];
  /** The catch the description itself states, if it has one. */
  flaw: string | null;
  /** A question for the creator when they want the item. */
  askFan: string | null;
  /** And one for when they turned it down. */
  askHater: string | null;
}
export type Side = 'for' | 'against';

/** What the small model is asked for. Tuned on the real decks: nine labelled lines, notes and not sentences. */
export const ARGUMENT_WRITER = `You write private argument notes for one player in a two-player party game. An item is about to come up, the two players will disagree about it, and your player has to argue out loud, for the item or against it. You do not know which side, so you write both. The player says everything in their own words, so you write notes, not lines: the fact and the picture, never the wording.

Write exactly these nine lines, each starting with its label and a colon, and nothing before or after them:

KNOWN: the only facts you may use, as short notes. First what the description says, and what each limit in it means in plain words. Then at most two more that are true of every such thing and that nobody at the table would dispute. For an imaginary thing (a superpower, a made-up character) add nothing at all: it comes with no body changes, no extra powers and no side effects.
FOR USE: the plainest practical thing it does for its owner.
FOR SCENE: one moment where having it is great: a place, and something happening in it.
FOR SPARES: one chore, worry or cost its owner no longer has.
AGAINST LIMIT: the catch in the description, and what it means for its owner. A catch is anything in the description that holds the item back or makes it less than it sounds: once, only, no, short, closed, loud, nobody else, says he does, eats a lot. Write the single word NONE only when the description has no catch in it at all.
AGAINST COST: what having it asks of its owner, or how narrow its use is: room, feeding, upkeep, someone to work it, or how seldom the thing it is for comes up. True of every such thing, or plain from the description. No place, no moment, nothing going wrong. For an imaginary thing, only how seldom it would matter or what it is no help with: never a new limit, flaw or side effect of it.
AGAINST STILL: one thing its owner still has to sort out some other way, even with it.
ASK FAN: what to press the OTHER player on when they want this item: the weak spot in wanting it. A note, not a question.
ASK HATER: what to press the OTHER player on when they turn this item down: what they are left without. A note, not a question.

Rules:
- Each FOR and AGAINST line is a note of four to ten words in words a twelve-year-old uses: no full sentence, no "you", no "I", no "we", no joke, no insult, nothing in the words of an advert.
- FACTS ARE NEVER NEW. Every fact in a note is in your KNOWN line. The item works exactly as described and as well as described, no better and no worse: "very good" is not "never misses", "stocked once" is not "always full". Write "never", "always", "every" or "forever" about it only where the description does. It never goes wrong, hurts anyone, wears out, runs out, takes time or leaves anything behind unless the description says so. A scene adds a place and a moment, never a new fact about the item, and never a power cut, a breakage or a disaster that stops the item working.
- The six notes are six different points. No two rest on the same fact.
- Name no other item, person or brand in a note.
- The two ASK lines are notes like the others, four to ten words with no question mark: the thing to ask about, never the words to ask it in. They are about this item and what the other player did with it, they do not say "you" or "your", and the two are different points.
- Plain nouns and verbs. Never use: ultimate, literally, basically, essential, game changer, arguably, might, maybe, probably, kind of, perfect, amazing.
- No exclamation marks, no quotation marks, no emoji.

Two examples of the form (never reuse their words):

Game: auction. Each player has $20 to buy 4 items and build the camping trip you would actually enjoy. The other player either pays for an item or lets it go.
Item: A canoe
Description: Seats two. One paddle.

KNOWN: seats two; one paddle = only one person can row; floats; no engine
FOR USE: gets two people across water
FOR SCENE: sunrise, flat lake, out in the middle, nobody else can get there
FOR SPARES: no walking the long way round the lake
AGAINST LIMIT: one paddle for two seats, so one rows and one sits
AGAINST COST: has to be hauled to the water and back
AGAINST STILL: still nowhere dry to sleep
ASK FAN: which of the two ends up doing the rowing
ASK HATER: getting to the fish on the far side

Game: blind ranking. Each player ranks things to be able to do, 1 is best and 5 is worst. The other player either ranks an item high or ranks it low.
Item: Breathing underwater
Description: As long as you like.

KNOWN: breathe underwater; as long as you like = no time limit
FOR USE: cannot drown
FOR SCENE: bottom of the deep end, everyone else coming up for air
FOR SPARES: no tank, no counting seconds
AGAINST LIMIT: NONE
AGAINST COST: no use anywhere there is no water
AGAINST STILL: still has to swim to get anywhere
ASK FAN: how often they are under water at all
ASK HATER: what happens to them when the boat goes down`;

const LINE = /^[\s*#>\-\d.)]*\**\s*([A-Z][A-Z ]+?)\s*\**\s*[:\-]\s*\**\s*(.+?)\s*$/;
const ABSOLUTE = /\b(never|always|every|forever|infinite|unlimited|endless|limitless|bottomless)\b/gi;
const BREAKS = /\b(power (?:cut|surge|outage|failure)|blackout|broken|breaks|snapped|not working|stops? working)\b/i;
const MONEY = /\$|\d|\bdollars?\b/i;

/**
 * Read the writer's reply. A note is thrown away when it brings in something the description does not
 * say: a number (digits are ranks and bids in these games), an "always" or "infinite" the description
 * does not have, or the item breaking down. Returns null when too little is left to argue either way.
 */
/** Notes to argue from, on the side with fewer. */
const sides = (m: Material) => [m.for.length, m.against.length + (m.flaw ? 1 : 0)];
/** Fewer than two notes on a side. */
export const isThin = (m: Material) => Math.min(...sides(m)) < 2;
const weight = (m: Material) => Math.min(...sides(m)) * 10 + sides(m)[0]! + sides(m)[1]! + (m.askFan ? 1 : 0) + (m.askHater ? 1 : 0);

/** How a scene is marked in the notes the cohost is given. */
export const WHAT_IF = 'a what-if to paint once, not a fact: ';

export function parseMaterial(reply: string | null, blurb = ''): Material | null {
  if (!reply) return null;
  const lines = new Map<string, string>();
  for (const raw of reply.split(/\r?\n/)) {
    const match = LINE.exec(raw);
    if (!match) continue;
    const label = match[1]!.trim().replace(/\s+/g, ' ');
    if (!lines.has(label)) lines.set(label, match[2]!.replace(/^["'\u201c]+|["'\u201d]+$/g, '').replace(/[.!]+$/, '').trim());
  }
  /** An "always" or "infinite" that the description does not have, as a word of its own. */
  const inflated = (text: string) => (text.match(ABSOLUTE) ?? []).some((word) => !new RegExp(`\\b${word}\\b`, 'i').test(blurb));
  const note = (label: string): string | null => {
    let text = lines.get(label);
    // ("None, it works as described" and "N/A" are no catch either.)
    // The catch written the writer's short way, "all the time = cannot turn off", is kept as its gloss:
    // dropped, the one real argument of a game ran on a single note.
    if (text && label === 'AGAINST LIMIT' && text.split('=').length === 2 && text.split('=')[1]!.trim().split(/\s+/).length >= 2 && !inflated(text.split('=')[1]!)) text = text.split('=')[1]!.trim();
    if (!text || /^(none|n\/?a|nothing|no (catch|limit))\b/i.test(text) || text.includes('=') || text.split(/\s+/).length > 14 || MONEY.test(text)) return null;
    // The catch is tied to the description, and is often put as "never refills": it keeps its absolutes.
    if (label !== 'AGAINST LIMIT' && inflated(text)) return null;
    if (label === 'AGAINST COST' && BREAKS.test(text)) return null;
    return text;
  };
  // What to press them on: a note of what to ask about. (It used to be a finished question, and a
  // finished question is said as written: "How much space do those cans take in your bag?", with the
  // writer's own slip in it.) A whole question from an older writer is kept as its gist.
  const question = (label: string): string | null => {
    const text = lines.get(label)?.replace(/\?+$/, '').trim();
    // (Four words at least: "What do you", from a reply cut off in the middle, is not about anything.)
    if (!text || text.split(/\s+/).length < 4 || text.split(/\s+/).length > 14 || MONEY.test(text) || inflated(text)) return null;
    return text;
  };
  const material: Material = {
    // A scene is a picture, and under "true things" it was said as a fact about the game: "He'll disarm
    // them in those narrow hallways", three times, to "What hallways?". It is marked as a what-if. There
    // used to be a scene against as well, an invented trouble by design (a stuck door, an earthquake),
    // and it came out as something happening. In its place the writer gives what the thing costs its
    // owner, which is true of it, so the side against has a second point to argue from.
    for: ['FOR USE', 'FOR SCENE', 'FOR SPARES'].map((label) => { const text = note(label); return text && label === 'FOR SCENE' ? `${WHAT_IF}${text}` : text; }).filter((text): text is string => !!text),
    against: ['AGAINST COST', 'AGAINST STILL'].map(note).filter((text): text is string => !!text),
    flaw: note('AGAINST LIMIT'),
    askFan: question('ASK FAN'),
    askHater: question('ASK HATER'),
  };
  return material.for.length && (material.flaw || material.against.length) ? material : null;
}

/**
 * Have the notes written for every item, in the order they will come up, three at a time (the key is
 * the voice's own, and it has been told to slow down before). Nothing waits for them: an item whose
 * notes are not in when it is needed is argued the way it always was.
 */
export function prepareArguments(set: Set, items: GameItem[], game: string): { of(item: GameItem | null | undefined): Material | null } {
  const notes = new Map<string, Material>();
  const think = set.think?.bind(set);
  if (think) {
    const write = async (item: GameItem) => {
      // (Facts looked up when the deck was written, for a thing newer than the writer knows.)
      const user = `${game}\nItem: ${item.name}\nDescription: ${item.blurb?.trim() || '(none: go on what everybody knows about it)'}${item.facts?.length ? `\nLooked up on the web, and true, even where it is newer than what you remember: ${item.facts.join('; ')}` : ''}`;
      let material = parseMaterial(await think(ARGUMENT_WRITER, user).catch(() => null), item.blurb ?? '');
      // One note on a side is one point made twice: the only real argument of a game ran on "still
      // cannot change what people think", said at 90 s and again at 116 s. A thin side is asked for
      // once more, and the fuller of the two is kept.
      if (material && isThin(material)) {
        const again = parseMaterial(await think(ARGUMENT_WRITER, user).catch(() => null), item.blurb ?? '');
        if (again && weight(again) > weight(material)) material = again;
      }
      if (material) notes.set(item.id, material);
    };
    const queue = [...items];
    const worker = async () => {
      for (let item = queue.shift(); item; item = queue.shift()) await write(item);
    };
    void Promise.all([worker(), worker(), worker()])
      .then(async () => {
        // One more go, one at a time, at whatever did not come back.
        for (const item of items) if (!notes.has(item.id)) await write(item);
      })
      .catch(() => undefined);
  }
  return { of: (item) => (item ? (notes.get(item.id) ?? null) : null) };
}

/**
 * (Handed some notes, it worked one into an answer about something else: "smarter than Skynet and
 * dispenses snacks". So the notes say what they are for, by name and with no pronouns.)
 */
// (And said as written they were: "Driving stolen cars in streets." "It plays through a detailed crime drama.")
const onlyFor = (name: string) => ` These notes are only for an argument about ${name}: in any other talk, leave the notes out. Make up nothing about ${name}. A note is a fact on a card, and said as it is written it sounds read out: never say one in its own words. Say what a person would, starting from yourself or from them: what you did with it, how it felt, what they are missing.`;

/**
 * The notes for the side the cohost is on, worded for a cue. Empty when there are none.
 *
 * `brief` is for a message that also asks for one line and says the next item is coming (a cheap sale,
 * the last rank, its own "take it"): the notes, in case they come back at it, without the orders about
 * conceding and asking that only make sense once there is an argument.
 */
export interface ArgueFromOptions {
  /** In this format a point may be conceded cleanly, without the usual competitive counter. */
  letPointLand?: boolean;
}

export function argueFrom(m: Material | null, name: string, side: Side, brief = false, options: ArgueFromOptions = {}): string {
  if (!m) return '';
  const notes = side === 'for' ? m.for : [m.flaw, ...m.against].filter((text): text is string => !!text);
  if (!notes.length) return '';
  if (brief) return ` If they argue about ${name}, true things ${side === 'for' ? 'in its favour' : 'against it'}, for your eyes only and in your own words: ${notes.join(' | ')}.${onlyFor(name)}`;
  const ask = side === 'for' ? m.askHater : m.askFan;
  // ("admit that exact point plainly" until 2026-11-25: the persona's word for a game it has lost is
  // not put in a cue, where it came out as its own, "Yeah, I plainly lost this round.", mystery-gemini-replay 199.1.)
  const concede = (when: string) =>
    options.letPointLand
      ? ` ${when}, admit that exact point in a few words of your own. It may be your whole reply; no comeback is required.`
      : ` ${when}, admit it in a word and come straight back with one of these: handing over one point is not going along.`;
  return (
    ` True things ${side === 'for' ? 'about' : 'against'} ${name}, for your eyes only, to argue from in your own words: ${notes.join(' | ')}.` +
    (side === 'for'
      ? m.flaw
        ? ` The real catch with ${name}: ${m.flaw}.` + concede('When they bring that up')
        : ''
      : m.for[0]
        ? ` What is true on their side: ${m.for[0]}.` + concede('When they say so')
        : '') +
    (ask ? ` One thing to press them on when they push back, as a question of your own: ${ask}.` : '') +
    onlyFor(name)
  );
}

/**
 * What `onlyFor` says with every set of notes, said once: for a game's rules. (2026-11-25, over 210
 * scripted auctions: a sale cue was 555 words to get one short reaction, and 68% of it was the same
 * in every sale cue. This paragraph was part of that.)
 */
export const NOTES_RULE =
  '- A note the producer hands you for when they push back about a thing is a fact on a card, and it is only for an argument about that thing. Said as it is written it sounds read out: put it your own way, starting from yourself or from them, and make up nothing about the thing.';

/**
 * The one note a sale cue carries, for the side the cohost is now on, where the game's rules already
 * hold NOTES_RULE. The rest of the notes are for the first time they push back. A plain fact comes
 * before a scene: a scene is a what-if, and one note alone should be something true.
 */
export function firstNote(m: Material | null, side: Side): string {
  if (!m) return '';
  const notes = side === 'for' ? m.for : [m.flaw, ...m.against].filter((text): text is string => !!text);
  const note = notes.find((text) => !text.startsWith(WHAT_IF)) ?? notes[0];
  return note ? ` If they push back: ${note}.` : '';
}

/**
 * Every note for the side the cohost is on, for the moment they do push back, where the game's rules
 * already hold NOTES_RULE. This is where the notes go on a voice that can be handed something with
 * the creator's sentence: in front of it for the one answer they are for, and not in the sale cue,
 * where they sat through a line about the price first. (No order to admit a catch and come straight
 * back, and nothing to press them on: what it does with a point is said where the pushback is put to
 * it, and an argument after a sale is a line each. 2026-11-25.)
 */
export function notesFor(m: Material | null, side: Side): string {
  if (!m) return '';
  const notes = side === 'for' ? m.for : [m.flaw, ...m.against].filter((text): text is string => !!text);
  return notes.length ? ` True things ${side === 'for' ? 'in its favour' : 'against it'}, to put your own way: ${notes.join(' | ')}.` : '';
}

/** The notes for a cohost that has committed before the creator, and does not yet know which side it will be on. */
export function argueAhead(m: Material | null, name: string, lower: boolean, higher: boolean): string {
  if (!m || (!lower && !higher)) return '';
  const notes = [m.flaw, ...m.against].filter((text): text is string => !!text);
  const inFavour = lower && m.for.length ? ` if they put ${name} lower than you, true things in its favour: ${m.for.join(' | ')}.` : '';
  const against = higher && notes.length ? ` ${inFavour ? 'If' : 'if'} they put ${name} higher than you, true things against it: ${notes.join(' | ')}.` : '';
  if (!inFavour && !against) return '';
  return ` For when they have placed theirs and come at you, for your eyes only and in your own words:${inFavour}${against}${onlyFor(name)}`;
}
