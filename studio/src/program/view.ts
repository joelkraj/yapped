import type { ProgramScene, ProgramSnapshot, PublicItem } from '@yapped/shared';
import type { Link } from './connection';

/**
 * What the program page draws, from the last snapshot and the state of its line to the engine. Plain
 * logic, tested in engine/test/program-view.test.ts.
 *
 * While the line is down the page keeps the picture it had (the board does not vanish from a broadcast
 * because a socket dropped) but takes down whatever was being said and stops the cohost's mouth: those
 * belong to a moment that has passed, and when the line is back the snapshot says what is true now.
 * After LOST_HOLD_MS without the engine it goes to the break card, which is honest about it.
 */
export const LOST_HOLD_MS = 15_000;

export interface ProgramView {
  /** waiting: nothing heard yet; refused: the address has the wrong key; program: a scene. */
  screen: 'waiting' | 'refused' | 'program';
  scene: ProgramScene;
  snapshot: ProgramSnapshot | null;
  caption: ProgramSnapshot['caption'];
  chat: ProgramSnapshot['chat'];
  speaking: boolean;
  /** A small line in a corner: the program is reconnecting, or on a technical hold. */
  badge: string | null;
  /** The words on the break card. */
  breakLine: string;
}

export function programView(snapshot: ProgramSnapshot | null, link: Link, now: number): ProgramView {
  const quiet = { caption: null, chat: null, speaking: false };
  if (link.state === 'refused') return { screen: 'refused', scene: 'break', snapshot: null, ...quiet, badge: null, breakLine: '' };
  if (!snapshot) return { screen: 'waiting', scene: 'break', snapshot: null, ...quiet, badge: link.state === 'lost' ? 'Reconnecting' : null, breakLine: 'Starting soon' };
  if (link.state !== 'open') {
    const long = now - link.since >= LOST_HOLD_MS;
    return { screen: 'program', scene: long ? 'break' : snapshot.scene, snapshot, ...quiet, badge: 'Reconnecting', breakLine: 'Be right back' };
  }
  return {
    screen: 'program',
    scene: snapshot.scene,
    snapshot,
    caption: snapshot.caption,
    chat: snapshot.chat,
    speaking: snapshot.cohost?.speaking === true,
    badge: snapshot.status === 'hold' ? 'Technical hold' : null,
    breakLine: snapshot.status === 'idle' && !snapshot.board ? 'Starting soon' : 'Be right back',
  };
}

/** The lower third in the react scene: what is on, in at most three lines. */
export interface ItemView {
  /** What kind of thing it is, in a word: Clip, Post, Headline or Topic. */
  kind: string;
  /** Its title, as the engine let it go public (two lines at most on the page). */
  title: string;
  /** Where it is from: the source, the author and the platform, each said once, joined by a dot. '' for none. */
  from: string;
}

const KIND_WORDS: Record<PublicItem['kind'], string> = { video: 'Clip', post: 'Post', headline: 'Headline', topic: 'Topic' };

const said = (value: unknown): string => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '');

/**
 * The item named on the page, or null when none is on. Only the item's kind, title, source, author and
 * via are used: its text (a post's own words) is shown large in the watch window, not here, and nothing
 * else of an item ever reaches the program. A snapshot's item is already the public form the engine made
 * (a held item comes as "Headline from Kotaku"); this only tidies it and says each name once.
 */
export function itemView(snapshot: ProgramSnapshot | null): ItemView | null {
  const item = snapshot?.item;
  if (!item) return null;
  const title = said(item.title);
  if (!title) return null;
  const from: string[] = [];
  for (const part of [item.source, item.author, item.via].map(said)) {
    if (part && !from.some((one) => one.toLowerCase() === part.toLowerCase())) from.push(part);
  }
  return { kind: KIND_WORDS[item.kind] ?? 'On now', title, from: from.join(' · ') };
}

/**
 * The pair's one line ("Gremlin leads 4-2"), or null when there is none to draw. The engine sets it only
 * from the pair record, and only while YAPPED_PAIR_ON_SCREEN is not off; an empty line draws nothing.
 */
export function pairView(snapshot: ProgramSnapshot | null): string | null {
  return said(snapshot?.pairLine) || null;
}
