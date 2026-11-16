import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Caption, Cut, Deck, EditDecision, GameItem, Label, PicturePop, PoseChange, Shot, SoundCue, Stamp, Timeline, TrackRef } from '@yapped/shared';
import { getDeck } from '../game/decks.js';
import { think } from '../game/think.js';
import { loudness, posesIn } from './avatar.js';
import { sessionWords, type Word } from './words.js';

// The numbers here come from measuring seventeen game Shorts with between 5 and 52 million views
// (2026-11-15). Nobody leaves thinking time in: the longest silence is under a second and a new
// speaker starts a fifth of a second after the last one. Shots average one and a half to two seconds.
// Captions are two to four words. What follows turns a stretch of a session into an edit like that.

/** Louder than this, as a share of full scale, is someone talking. */
const TALKING = 0.015;
const WINDOW = 0.01;
/** Air left before the first word and after the last, so nothing is clipped. */
const LEAD = 0.08;
const TAIL = 0.14;
/** A silence longer than this is cut out. */
const LONGEST_GAP = 0.35;
/** The last frame is held this long, so the ending lands. */
const FINAL_HOLD = 0.35;
/** A shot of the cohost longer than this gets a look at the creator's face in the middle of it. */
const REACTION_AFTER = 3.5;
const REACTION_SEC = 0.9;
/** A shot of the creator longer than this punches in part of the way through. */
const ZOOM_AFTER = 3;
const WORDS_PER_CARD = 4;
const YES = /^(yes|yeah|yep|yup)[.,!?]*$/i;
const NO = /^(no|nope|nah)[.,!?]*$/i;

type Speaker = 'creator' | 'cohost';
interface Span {
  startSec: number;
  endSec: number;
}
interface Turn extends Span {
  speaker: Speaker;
}

/** When someone is talking on a track, on the session clock. */
async function talking(projectDir: string, track: TrackRef): Promise<Span[]> {
  const loud = await loudness(path.join(projectDir, track.file), WINDOW);
  const spans: Span[] = [];
  let from = -1;
  for (let i = 0; i <= loud.length; i++) {
    const on = i < loud.length && loud[i]! >= TALKING;
    if (on && from < 0) from = i;
    if (!on && from >= 0) {
      spans.push({ startSec: track.offsetSec + from * WINDOW, endSec: track.offsetSec + i * WINDOW });
      from = -1;
    }
  }
  // A breath between two words is not a pause, and a click is not a word.
  const merged: Span[] = [];
  for (const span of spans) {
    const last = merged.at(-1);
    if (last && span.startSec - last.endSec < 0.25) last.endSec = span.endSec;
    else merged.push({ ...span });
  }
  return merged.filter((span) => span.endSec - span.startSec >= 0.1);
}

const clip = (span: Span, to: Span): Span | null => {
  const startSec = Math.max(span.startSec, to.startSec);
  const endSec = Math.min(span.endSec, to.endSec);
  return endSec - startSec > 0.05 ? { startSec, endSec } : null;
};

export interface SessionEvent {
  t: number;
  type: string;
  phase?: string;
  round?: number;
  cards?: Record<Speaker, string | null> | null;
  score?: Record<Speaker, number> | null;
  name?: string;
  text?: string;
  durationSec?: number;
}

export interface BuildOptions {
  projectDir: string;
  timeline: Timeline;
  id: string;
  title: string;
  /** The stretches of the session the Short is made from, in order. Silence inside them is removed. */
  beats: Cut[];
  hook?: EditDecision['hook'];
  names: { creator: string; cohost: string };
  /** Folder of avatar art, to know which poses exist. */
  avatarDir: string;
}

/** Turn chosen stretches of a session into a finished edit: cuts, shots, captions, graphics, sounds and poses. */
export async function buildEdit(opts: BuildOptions): Promise<EditDecision> {
  const { projectDir, timeline } = opts;
  const mic = timeline.tracks.find((track) => track.id === 'creator-mic');
  const voice = timeline.tracks.find((track) => track.id === 'cohost-voice');
  if (!mic || !voice) throw new Error('an edit needs the creator mic and the cohost voice');
  const spoke: Record<Speaker, Span[]> = { creator: await talking(projectDir, mic), cohost: await talking(projectDir, voice) };

  // Cuts: everything said inside each beat, with the silences taken out.
  const cuts: Cut[] = [];
  for (const beat of opts.beats) {
    const said = [...spoke.creator, ...spoke.cohost]
      .map((span) => clip({ startSec: span.startSec - LEAD, endSec: span.endSec + TAIL }, beat))
      .filter((span): span is Span => !!span)
      .sort((a, b) => a.startSec - b.startSec);
    let open: Cut | null = null;
    for (const span of said) {
      if (open && span.startSec - open.endSec <= LONGEST_GAP) open.endSec = Math.max(open.endSec, span.endSec);
      else {
        open = { ...span };
        cuts.push(open);
      }
    }
  }
  if (!cuts.length) throw new Error('nobody says anything in those beats');
  // The hold must not run into whatever was said next.
  const lastCut = cuts.at(-1)!;
  const nextWord = Math.min(timeline.durationSec, ...[...spoke.creator, ...spoke.cohost].map((span) => span.startSec).filter((start) => start > lastCut.endSec - TAIL + 0.02));
  lastCut.endSec = Math.max(lastCut.endSec, Math.min(lastCut.endSec + FINAL_HOLD, nextWord - 0.04));
  const kept = (at: number) => cuts.some((cut) => at >= cut.startSec && at < cut.endSec);

  // Turns: who is talking, inside the cuts.
  const turns: Turn[] = [];
  for (const speaker of ['creator', 'cohost'] as Speaker[]) {
    for (const span of spoke[speaker]) {
      for (const cut of cuts) {
        const part = clip(span, cut);
        if (!part) continue;
        const last = turns.filter((turn) => turn.speaker === speaker).at(-1);
        if (last && part.startSec - last.endSec < 0.6) last.endSec = part.endSec;
        else turns.push({ ...part, speaker });
      }
    }
  }
  turns.sort((a, b) => a.startSec - b.startSec);

  // Shots: the frame goes to whoever started talking most recently, and a moment before they do.
  const shots: Shot[] = [];
  const STEP = 0.05;
  for (const cut of cuts) {
    for (let t = cut.startSec; t < cut.endSec; t += STEP) {
      const active = turns.filter((turn) => t >= turn.startSec - LEAD && t < turn.endSec).at(-1);
      const on: Speaker = active?.speaker ?? turns.find((turn) => turn.startSec >= t)?.speaker ?? shots.at(-1)?.on ?? 'creator';
      const last = shots.at(-1);
      const end = Math.min(cut.endSec, t + STEP);
      if (last && last.on === on && Math.abs(last.endSec - t) < 0.001) last.endSec = end;
      else shots.push({ startSec: t, endSec: end, on });
    }
  }
  // Nothing shorter than a blink: a sliver joins the shot before it.
  for (let i = shots.length - 1; i > 0; i--) {
    const shot = shots[i]!;
    const before = shots[i - 1]!;
    if (shot.endSec - shot.startSec < 0.4 && Math.abs(before.endSec - shot.startSec) < 0.001) {
      before.endSec = shot.endSec;
      shots.splice(i, 1);
    }
  }
  // A long line from the cohost gets a look at how the creator is taking it.
  const withReactions: Shot[] = [];
  for (const shot of shots) {
    const length = shot.endSec - shot.startSec;
    if (shot.on === 'cohost' && length > REACTION_AFTER) {
      const at = shot.startSec + length * 0.5;
      withReactions.push({ ...shot, endSec: at }, { startSec: at, endSec: at + REACTION_SEC, on: 'creator' }, { ...shot, startSec: at + REACTION_SEC });
    } else withReactions.push(shot);
  }

  // The game's own record: what was on the cards, and when a round was won.
  const events = (await fsp.readFile(path.join(projectDir, timeline.events ?? 'events/session.jsonl'), 'utf8'))
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as SessionEvent);
  const game = events.filter((event) => event.type === 'game');
  const wins = events.filter((event) => event.type === 'sound' && event.name === 'sale').map((event) => event.t);
  const playing = (at: number) => {
    const state = game.filter((event) => event.t <= at).at(-1);
    return state?.phase === 'asking' || wins.some((won) => at >= won - 0.5 && at - won < 6);
  };
  const items = await sessionItems(projectDir);
  const pictureOf = (name: string) => items.find((item) => formsOf(item).includes(norm(name)))?.picture || undefined;
  const labels: Label[] = [];
  for (const event of game) {
    if (!event.cards?.creator || !event.cards.cohost) continue;
    const last = labels.at(-1);
    const creator = `${opts.names.creator.toUpperCase()}'S CARD\n${event.cards.creator.toUpperCase()}`;
    const cohost = `${opts.names.cohost.toUpperCase()}'S CARD\n${event.cards.cohost.toUpperCase()}`;
    const score = event.score ? { creator: event.score.creator ?? 0, cohost: event.score.cohost ?? 0 } : undefined;
    if (last && last.creator === creator && last.cohost === cohost && last.score?.creator === score?.creator && last.score?.cohost === score?.cohost) continue;
    if (last) last.endSec = event.t;
    labels.push({ startSec: event.t, endSec: timeline.durationSec, creator, cohost, creatorPicture: pictureOf(event.cards.creator), cohostPicture: pictureOf(event.cards.cohost), score });
  }
  // The viewer is shown the cards from the first frame, even if the Short opens before they were dealt.
  if (labels[0] && cuts[0]!.startSec < labels[0].startSec) labels[0].startSec = 0;

  // Captions: a few words at a time, each card on screen from its first word to the next card.
  const words = withCohostLines(await sessionWords(projectDir, timeline), events).filter((word) => kept(word.startSec) && !word.text.endsWith('-'));
  const captions: Caption[] = [];
  for (const speaker of ['creator', 'cohost'] as Speaker[]) {
    let card: Word[] = [];
    const flush = () => {
      if (card.length) captions.push({ startSec: card[0]!.startSec, endSec: card.at(-1)!.endSec + 0.12, text: card.map((word) => word.text).join(' '), speaker });
      card = [];
    };
    for (const word of words.filter((each) => each.speaker === speaker)) {
      const last = card.at(-1);
      if (last && (word.startSec - last.endSec > 0.8 || card.length >= WORDS_PER_CARD || /[.?!]["']?$/.test(last.text))) flush();
      card.push(word);
    }
    flush();
  }
  captions.sort((a, b) => a.startSec - b.startSec);
  // A card stays up until the same speaker's next one, if that comes straight away.
  for (const speaker of ['creator', 'cohost'] as Speaker[]) {
    const mine = captions.filter((cap) => cap.speaker === speaker);
    mine.forEach((cap, i) => {
      const next = mine[i + 1];
      if (next && next.startSec - cap.endSec < 0.4) cap.endSec = next.startSec;
    });
  }

  // A tick or a cross, and its sound, when a turn opens with a yes or a no while the game is on.
  const stamps: Stamp[] = [];
  const sounds: SoundCue[] = opts.hook ? [{ atSec: cuts[0]!.startSec + 0.03, name: 'pop' }] : [];
  for (const turn of turns) {
    const first = words.find((word) => word.speaker === turn.speaker && word.startSec >= turn.startSec - 0.2 && word.startSec < turn.endSec);
    if (!first || !playing(first.startSec)) continue;
    // An answer only means something if the viewer heard the question.
    const asked = turns.some((other) => other.speaker !== turn.speaker && other.endSec <= first.startSec + 0.3 && first.startSec - other.endSec < 12 && turns.indexOf(other) === turns.indexOf(turn) - 1);
    if (!asked) continue;
    const kind = YES.test(first.text) ? 'yes' : NO.test(first.text) ? 'no' : null;
    if (!kind) continue;
    stamps.push({ atSec: first.startSec, kind });
    const won = kind === 'yes' && wins.some((at) => first.startSec >= at - 0.5 && first.startSec - at < 6);
    sounds.push({ atSec: first.startSec, name: won ? 'win' : kind === 'yes' ? 'ding' : 'buzzer' });
  }

  // Say a thing's name and its picture is on screen a moment later.
  const pops = findPops(words, items);
  for (const pop of pops) sounds.push({ atSec: pop.atSec, name: 'pop' });

  // Punch in on the creator: on the guess that wins, and part of the way through anything long.
  const zooms: Cut[] = [];
  for (const shot of withReactions.filter((each) => each.on === 'creator')) {
    const length = shot.endSec - shot.startSec;
    const winning = wins.some((at) => at >= shot.startSec - 0.5 && at <= shot.endSec + 2.5);
    if (winning) zooms.push({ startSec: shot.startSec, endSec: shot.endSec });
    else if (length > ZOOM_AFTER) zooms.push({ startSec: shot.startSec + length * 0.45, endSec: shot.endSec });
  }

  const poses = await choosePoses(turns, words, posesIn(opts.avatarDir), opts.names);

  return { id: opts.id, title: opts.title, layout: 'speaker', cuts, captions, labels, poses, shots: withReactions, zooms, stamps, pops, sounds, hook: opts.hook, names: opts.names };
}

/**
 * The cohost's words, corrected against what it is known to have said.
 *
 * Its lines are in the session's record word for word, which a transcription of the audio is not: it
 * drops a quiet opening and misspells names. Where the record and the transcription agree on how many
 * words a line has, the record's spelling is used with the transcription's timing. Where they do not,
 * the record's words are spread across the time the line took.
 */
export function withCohostLines(words: Word[], events: SessionEvent[]): Word[] {
  const out = words.filter((word) => word.speaker === 'creator');
  const heard = words.filter((word) => word.speaker === 'cohost');
  const used = new Set<Word>();
  for (const line of events.filter((event) => event.type === 'cohost-reply' && event.text && event.durationSec)) {
    const said = line.text!.split(/\s+/).filter(Boolean);
    const mine = heard.filter((word) => word.startSec >= line.t - 0.3 && word.startSec < line.t + line.durationSec! + 0.3);
    mine.forEach((word) => used.add(word));
    if (mine.length === said.length) mine.forEach((word, i) => out.push({ ...word, text: said[i]! }));
    else {
      const total = said.reduce((sum, word) => sum + word.length + 1, 0);
      let at = line.t + 0.05;
      const span = line.durationSec! - 0.1;
      for (const word of said) {
        const length = (span * (word.length + 1)) / total;
        out.push({ text: word, startSec: at, endSec: at + length * 0.9, speaker: 'cohost' });
        at += length;
      }
    }
  }
  // Anything it said that the record has no line for (the reader's voice shares its track) is kept as heard.
  for (const word of heard) if (!used.has(word)) out.push(word);
  return out.sort((a, b) => a.startSec - b.startSec);
}

/**
 * The avatar's face for every turn: how the cohost looks while it says its own lines, and how it
 * looks while it listens to the creator's. A small model reads the exchange and picks; if it cannot be
 * reached, the cohost is smug when it talks and suspicious when it listens.
 */
async function choosePoses(turns: Turn[], words: Word[], known: string[], names: { creator: string; cohost: string }): Promise<PoseChange[]> {
  const said = turns.map((turn) => words.filter((word) => word.speaker === turn.speaker && word.startSec >= turn.startSec - 0.2 && word.startSec < turn.endSec).map((word) => word.text).join(' '));
  const fallback = (turn: Turn) => (turn.speaker === 'cohost' ? 'smug' : 'suspicious');
  const picked: (string | undefined)[] = [];
  const BATCH = 10;
  for (let from = 0; from < turns.length; from += BATCH) {
    const lines = turns.slice(from, from + BATCH).map((turn, i) => `${from + i}. ${turn.speaker === 'cohost' ? names.cohost : names.creator}: ${said[from + i] || '(inaudible)'}`);
    const reply = await think(
      `${names.cohost} is a cocky, petty, competitive cartoon character playing a game against ${names.creator} and arguing with them. For each numbered line, choose the face ${names.cohost} is pulling: while saying its own lines, and while LISTENING to ${names.creator}'s lines. The faces: ${known.join(', ')}. Use a range of them; the same face three lines running is dull. Reply with JSON only: an object mapping each line number to one face, like {"0":"smug","1":"shocked"}.`,
      lines.join('\n'),
      8000,
    );
    const json = reply?.match(/\{[\s\S]*\}/)?.[0];
    try {
      const parsed = json ? (JSON.parse(json) as Record<string, string>) : {};
      for (const [index, pose] of Object.entries(parsed)) if (known.includes(pose)) picked[Number(index)] = pose;
    } catch {
      // The fallback covers it.
    }
  }
  return turns.map((turn, i) => ({ atSec: Math.max(0, turn.startSec - LEAD), pose: picked[i] ?? fallback(turn) }));
}

/** A name as it is matched against what was said: lower case, letters and digits only. "Spider-Man!" is "spiderman". */
const norm = (text: string) => text.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '');

/** Every way an item's name can be heard, normalised. */
function formsOf(item: GameItem): string[] {
  const names = [item.name, ...(item.aliases ?? [])];
  return [...new Set(names.flatMap((name) => [norm(name), norm(name.replace(/^the\s+/i, ''))]))].filter((form) => form.length >= 3);
}

/**
 * The items of the deck this session played that have pictures. The deck is read as it is now, not as
 * it was saved with the session, so pictures found after the game still count.
 */
export async function sessionItems(projectDir: string): Promise<GameItem[]> {
  const files = await fsp.readdir(path.join(projectDir, 'deck')).catch(() => [] as string[]);
  const items: GameItem[] = [];
  for (const file of files.filter((name) => name.endsWith('.json'))) {
    const deck = await getDeck(file.slice(0, -5)).catch(async () => JSON.parse(await fsp.readFile(path.join(projectDir, 'deck', file), 'utf8')) as Deck);
    items.push(...deck.items.filter((item) => item.picture));
  }
  return items;
}

/** How long a picture pop is on screen, and how close two can come. */
export const POP_SEC = 1.3;
const POP_GAP = 1.0;
/** The same thing named again this soon does not pop again. */
const POP_AGAIN_AFTER = 8;

/** A picture for every item named in these words, at the moment its name starts. */
export function findPops(words: Word[], items: GameItem[]): PicturePop[] {
  const forms = items.flatMap((item) => formsOf(item).map((form) => ({ form, item })));
  const pops: PicturePop[] = [];
  const sorted = [...words].sort((a, b) => a.startSec - b.startSec);
  for (let i = 0; i < sorted.length; i++) {
    // The longest run of up to four words that is a name: "Captain America" before "Captain".
    let match: { item: GameItem; length: number } | null = null;
    let joined = '';
    for (let n = 1; n <= 4 && i + n <= sorted.length; n++) {
      const next = sorted[i + n - 1]!;
      if (next.speaker !== sorted[i]!.speaker) break;
      joined += norm(next.text);
      const hit = forms.find((entry) => entry.form === joined);
      if (hit) match = { item: hit.item, length: n };
    }
    if (!match) continue;
    const at = sorted[i]!.startSec;
    const found = match.item;
    const last = pops.at(-1);
    const sameRecently = pops.some((pop) => pop.picture === found.picture && at - pop.atSec < POP_AGAIN_AFTER);
    if ((!last || at - last.atSec >= POP_GAP) && !sameRecently) pops.push({ atSec: at, picture: found.picture!, name: found.name });
    i += match.length - 1;
  }
  return pops;
}
