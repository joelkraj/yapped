import type { ProgramScene, ProgramSnapshot } from '@yapped/shared';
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
