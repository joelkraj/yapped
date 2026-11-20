import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { BuildPicture, GameItem, Player } from '@yapped/shared';
import { paint, painter } from '../cohost/paint.js';
import type { SessionEvent } from './autoedit.js';

/**
 * In a "build a better X" draft, each player's build as a picture that changes as they win things.
 *
 * The channel to beat does this in the edit: the same tank is handed to an image editor again and again,
 * and each thing a player wins is added to their copy of it, so the viewer watches two builds grow apart.
 * It cannot be done live (a picture takes a minute), and does not need to be: it is painted after the
 * session, from the game's own record of who won what and when, and laid into the Short at those moments.
 */

export interface BuildStep {
  player: Player;
  atSec: number;
  item: string;
}

/** Who won what, and when, from the game's record. Null when the session was not a draft. */
export function buildSteps(events: SessionEvent[]): { goal: string; steps: BuildStep[] } | null {
  const game = events.filter((event) => event.type === 'game' && (event.format === 'blind-auction' || event.lineups));
  if (!game.length) return null;
  const steps: BuildStep[] = [];
  const had: Record<Player, number> = { creator: 0, cohost: 0 };
  for (const event of game) {
    for (const player of ['creator', 'cohost'] as Player[]) {
      const lineup = event.lineups?.[player] ?? [];
      // (An undo takes one back off: the step goes with it.)
      while (had[player] > lineup.length) {
        const last = steps.map((step) => step.player).lastIndexOf(player);
        if (last >= 0) steps.splice(last, 1);
        had[player] -= 1;
      }
      for (let i = had[player]; i < lineup.length; i++) steps.push({ player, atSec: event.t, item: lineup[i]!.item });
      had[player] = lineup.length;
    }
  }
  const named = game.find((event) => event.category || event.title);
  return steps.length ? { goal: String(named?.category || named?.title || 'the build'), steps } : null;
}

const BASE = (goal: string, title: string) =>
  `Two players are each about to build their own version of the same thing, by winning parts for it one at a time. The game: "${title}". What each is building: ${goal}. Draw where they both start: the ONE plain object or place that everything will be added to, completely bare. For a lunch that is an empty tray; for a tank, a plain stock tank; for a house, an empty plot with a bare shell; for a team, an empty stage. Nothing has been added yet, and there is plenty of room on it for a lot to be added. It fills the picture, seen whole from one clear angle. A clean, bright, bold cartoon illustration on a simple plain background. No words, letters or numbers anywhere in the picture.`;
const ADD = (goal: string, item: string, blurb: string) =>
  `This is a picture of a build in progress: ${goal}. Add one thing to it: ${item}${blurb ? ` (${blurb})` : ''}. Make it a big, obvious change that reads at a glance on a phone: bolted on, piled on or set down where it would really go, larger than life if it helps, the way a mod on a tank or a dish on a tray is unmissable. Keep everything already in the picture exactly as it is: the same style, the same angle and framing, the same things in the same places. No words, letters or numbers anywhere in the picture.`;

interface Manifest {
  goal: string;
  base: string;
  steps: (BuildStep & { file: string })[];
}

/**
 * Paint what is missing: the bare starting picture, then each player's chain, every picture made from
 * the one before it. The two chains run side by side. Pictures already on disk are kept, so a run that
 * stopped half way carries on from where it was.
 */
export async function paintBuilds(projectDir: string, events: SessionEvent[], items: GameItem[], title: string, say: (line: string) => void = () => undefined): Promise<Manifest | null> {
  const plan = buildSteps(events);
  if (!plan) return null;
  const dir = path.join(projectDir, 'builds');
  await fsp.mkdir(dir, { recursive: true });
  const blurbOf = (name: string) => items.find((item) => item.name.toLowerCase() === name.toLowerCase())?.blurb ?? '';
  const baseFile = path.join(dir, 'base.png');
  if (!fs.existsSync(baseFile)) {
    say('painting the bare starting picture');
    await fsp.writeFile(baseFile, await paint(BASE(plan.goal, title), [], 'square'));
  }
  const manifest: Manifest = { goal: plan.goal, base: 'builds/base.png', steps: [] };
  const chain = async (player: Player) => {
    let before = await fsp.readFile(baseFile);
    const mine = plan.steps.filter((step) => step.player === player);
    for (const [n, step] of mine.entries()) {
      const file = `builds/${player}-${n + 1}.png`;
      const full = path.join(projectDir, file);
      if (!fs.existsSync(full)) {
        say(`${player}: adding ${step.item}`);
        // The image model's checker turns some things down (a flamethrower, in a bunker for the end of the
        // world). Asked again as a harmless toy in a cartoon it usually passes; if not, the build goes on
        // without that one thing, and the picture before it stands.
        const made = await paint(ADD(plan.goal, step.item, blurbOf(step.item)), [before], 'square')
          .catch(() => paint(ADD('a playful cartoon build for a party game', `a harmless, toy-like cartoon ${step.item.replace(/^an? /i, '')}`, ''), [before], 'square'))
          .catch((err: unknown) => (say(`${player}: ${step.item} could not be painted (${err instanceof Error ? err.message.slice(0, 80) : err}); left out`), null));
        if (!made) continue;
        await fsp.writeFile(full, made);
      }
      before = await fsp.readFile(full);
      manifest.steps.push({ ...step, file });
    }
  };
  await Promise.all([chain('creator'), chain('cohost')]);
  manifest.steps.sort((a, b) => a.atSec - b.atSec);
  await fsp.writeFile(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return manifest;
}

/** The painted builds of a session, as stretches of its clock: each player's picture from one win to the next. */
export async function sessionBuilds(projectDir: string, durationSec: number): Promise<BuildPicture[]> {
  let manifest: Manifest;
  try {
    manifest = JSON.parse(await fsp.readFile(path.join(projectDir, 'builds', 'manifest.json'), 'utf8')) as Manifest;
  } catch {
    return [];
  }
  const out: BuildPicture[] = [];
  for (const player of ['creator', 'cohost'] as Player[]) {
    const mine = manifest.steps.filter((step) => step.player === player && fs.existsSync(path.join(projectDir, step.file)));
    out.push({ player, file: manifest.base, startSec: 0, endSec: mine[0]?.atSec ?? durationSec });
    mine.forEach((step, i) => out.push({ player, file: step.file, startSec: step.atSec, endSec: mine[i + 1]?.atSec ?? durationSec, item: step.item }));
  }
  return out.filter((picture) => picture.endSec > picture.startSec);
}

const painting = new Map<string, Promise<unknown>>();
/**
 * Paint a draft's builds if they have not been painted, once however many Shorts are being cut from the
 * session at the same time. A session that is not a draft, a machine with no image model and a test run
 * all go without, and so does a session whose painting failed: the Short is cut either way.
 */
export async function ensureBuilds(projectDir: string, events: SessionEvent[], items: GameItem[], say: (line: string) => void = (line) => console.log(`[builds] ${line}`)): Promise<void> {
  if (process.env.YAPPED_BUILDS === 'off' || process.env.NODE_TEST_CONTEXT || !painter() || !buildSteps(events)) return;
  if (fs.existsSync(path.join(projectDir, 'builds', 'manifest.json'))) return;
  // (The careful setting takes minutes a picture; these are small on screen.)
  process.env.YAPPED_ART_QUALITY ??= 'medium';
  const title = String(events.find((event) => event.type === 'game' && event.title)?.title ?? 'a build-off');
  const run = painting.get(projectDir) ?? paintBuilds(projectDir, events, items, title, say).catch((err: unknown) => say(`could not be painted: ${err instanceof Error ? err.message : err}`));
  painting.set(projectDir, run);
  await run;
  painting.delete(projectDir);
}
