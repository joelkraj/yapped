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
AGAINST SCENE: one moment where it is no use, because the trouble there is not the kind it deals with: a place, and something happening in it. The item is working fine in that moment. It is simply the wrong tool.
AGAINST STILL: one thing its owner still has to sort out some other way, even with it.
ASK FAN: a question to put to the OTHER player when they want this item. It puts them on the spot about their choice.
ASK HATER: a question to put to the OTHER player when they turn this item down. It puts them on the spot about their choice.

Rules:
- Each FOR and AGAINST line is a note of four to ten words in words a twelve-year-old uses: no full sentence, no "you", no "I", no "we", no joke, no insult, nothing in the words of an advert.
- FACTS ARE NEVER NEW. Every fact in a note is in your KNOWN line. The item works exactly as described and as well as described, no better and no worse: "very good" is not "never misses", "stocked once" is not "always full". Write "never", "always", "every" or "forever" about it only where the description does. It never goes wrong, hurts anyone, wears out, runs out, takes time or leaves anything behind unless the description says so. A scene adds a place and a moment, never a new fact about the item, and never a power cut, a breakage or a disaster that stops the item working.
- The six notes are six different points. No two rest on the same fact.
- Name no other item, person or brand in a note.
- The two questions are whole spoken questions of at most twelve words, end with a question mark, can be answered in a few words, do not start with "why", and are about this item and what the other player did with it. The two are built differently from each other.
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
AGAINST SCENE: rain all weekend, canoe upside down on the grass
AGAINST STILL: still nowhere dry to sleep
ASK FAN: Two seats and one paddle, so which of you is rowing?
ASK HATER: What's your plan when the fish are on the far side?

Game: blind ranking. Each player ranks things to be able to do, 1 is best and 5 is worst. The other player either ranks an item high or ranks it low.
Item: Breathing underwater
Description: As long as you like.

KNOWN: breathe underwater; as long as you like = no time limit
FOR USE: cannot drown
FOR SCENE: bottom of the deep end, everyone else coming up for air
FOR SPARES: no tank, no counting seconds
AGAINST LIMIT: NONE
AGAINST SCENE: Monday morning, tenth floor office, nearest water is the cooler
AGAINST STILL: still has to swim to get anywhere
ASK FAN: When were you last underwater for more than a minute?
ASK HATER: So the boat goes down, and then what do you do?`;

const LINE = /^[\s*#>\-\d.)]*\**\s*([A-Z][A-Z ]+?)\s*\**\s*[:\-]\s*\**\s*(.+?)\s*$/;
const ABSOLUTE = /\b(never|always|every|forever|infinite|unlimited|endless|limitless|bottomless)\b/gi;
const BREAKS = /\b(power (?:cut|surge|outage|failure)|blackout|broken|breaks|snapped|not working|stops? working)\b/i;
const MONEY = /\$|\d|\bdollars?\b/i;

/**
 * Read the writer's reply. A note is thrown away when it brings in something the description does not
 * say: a number (digits are ranks and bids in these games), an "always" or "infinite" the description
 * does not have, or the item breaking down. Returns null when too little is left to argue either way.
 */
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
    if (label === 'AGAINST SCENE' && BREAKS.test(text)) return null;
    return text;
  };
  const question = (label: string): string | null => {
    const text = lines.get(label);
    if (!text || !text.endsWith('?') || /^why\b/i.test(text) || text.split(/\s+/).length > 16 || MONEY.test(text) || inflated(text)) return null;
    return text;
  };
  const material: Material = {
    // A scene is a picture, and under "true things" it was said as a fact about the game: "He'll disarm
    // them in those narrow hallways", three times, to "What hallways?". It is marked as a what-if. The
    // scene against is an invented trouble by design (a stuck door, an earthquake), and came out as
    // something happening: it is no longer sent.
    for: ['FOR USE', 'FOR SCENE', 'FOR SPARES'].map((label) => { const text = note(label); return text && label === 'FOR SCENE' ? `${WHAT_IF}${text}` : text; }).filter((text): text is string => !!text),
    against: ['AGAINST STILL'].map(note).filter((text): text is string => !!text),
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
      const user = `${game}\nItem: ${item.name}\nDescription: ${item.blurb?.trim() || '(none: go on what everybody knows about it)'}`;
      const material = parseMaterial(await think(ARGUMENT_WRITER, user).catch(() => null), item.blurb ?? '');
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
const onlyFor = (name: string) => ` These notes are only for an argument about ${name}: in any other talk, leave the notes out. Make up nothing about ${name}.`;

/**
 * The notes for the side the cohost is on, worded for a cue. Empty when there are none.
 *
 * `brief` is for a message that also asks for one line and says the next item is coming (a cheap sale,
 * the last rank, its own "take it"): the notes, in case they come back at it, without the orders about
 * conceding and asking that only make sense once there is an argument.
 */
export function argueFrom(m: Material | null, name: string, side: Side, brief = false): string {
  if (!m) return '';
  const notes = side === 'for' ? m.for : [m.flaw, ...m.against].filter((text): text is string => !!text);
  if (!notes.length) return '';
  if (brief) return ` If they argue about ${name}, true things ${side === 'for' ? 'in its favour' : 'against it'}, for your eyes only and in your own words: ${notes.join(' | ')}.${onlyFor(name)}`;
  const ask = side === 'for' ? m.askHater : m.askFan;
  return (
    ` True things ${side === 'for' ? 'about' : 'against'} ${name}, for your eyes only, to argue from in your own words: ${notes.join(' | ')}.` +
    (side === 'for'
      ? m.flaw
        ? ` The real catch with ${name}: ${m.flaw}. When they bring that up, admit it in a word and come straight back with one of these: handing over one point is not going along.`
        : ''
      : m.for[0]
        ? ` What is true on their side: ${m.for[0]}. When they say so, admit it in a word and come straight back with one of these: handing over one point is not going along.`
        : '') +
    (ask ? ` One question to put to them when they push back, in your own words: ${ask}` : '') +
    onlyFor(name)
  );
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
