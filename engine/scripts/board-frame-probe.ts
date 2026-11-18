/**
 * Draws one frame of the game board as the cut video shows it, to look at: a blind ranking with the
 * cohost's rank sealed. Writes the subtitle file it is drawn from to the folder given.
 *
 *   npx tsx scripts/board-frame-probe.ts <folder>
 *   ffmpeg -f lavfi -i color=c=0x202020:s=1080x1920:d=1 -vf subtitles=speaker.ass -frames:v 1 frame.png   (in that folder)
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { EditDecision } from '@yapped/shared';
import { gameBoardsFor, type SessionEvent } from '../src/render/autoedit.js';
import { buildAss } from '../src/render/speaker.js';

const out = process.argv[2];
if (!out) throw new Error('Give a folder to write speaker.ass into.');

const event = (entry: Omit<SessionEvent, 'type'>): SessionEvent => ({ type: 'game', ...entry });
const boards = gameBoardsFor(
  [
    event({ t: 0, format: 'blind-ranking', phase: 'placing', topic: 'superpowers, best to worst', item: 'Shape-shifting', itemNumber: 3, itemCount: 5, sealed: true, boards: { creator: ['Time travel', null, null, null, 'Glowing in the dark'], cohost: [null, 'Time travel', null, null, 'Glowing in the dark'] } }),
  ],
  [],
  { creator: 'Joel', cohost: 'Gremlin' },
  2,
);
const edit = { id: 'probe', title: 'probe', layout: 'speaker', cuts: [{ startSec: 0, endSec: 2 }], captions: [], boards } as unknown as EditDecision;
await fsp.mkdir(out, { recursive: true });
await fsp.writeFile(path.join(out, 'speaker.ass'), buildAss(edit, []));
console.log(JSON.stringify(boards[0], null, 1).slice(0, 400));
