/**
 * Paint a cohost's poses again from its first picture, with whichever image model is set now.
 *
 *   pnpm repaint-cohost <persona id> [pose ...] [--into <folder>] [--recut]
 *
 * The new art goes into personas/<id>-avatar-next (or the folder named), beside the art in use, so the
 * two can be compared before anything is replaced. The character reference is raw/base.png in the
 * cohost's avatar folder. --recut paints nothing: it builds the finished art again from the model's
 * pictures already in the folder's raw/, for when the cutting-out has improved.
 */
import '../src/env.js';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { repoRoot } from '../src/config.js';
import { POSES, cutPose, paintPose } from '../src/cohost/maker.js';
import { painter } from '../src/cohost/paint.js';

const recut = process.argv.includes('--recut');
const args = process.argv.slice(2).filter((arg) => arg !== '--recut');
const into = args.indexOf('--into');
const [id, ...wanted] = args.filter((_, i) => into < 0 || (i !== into && i !== into + 1));
if (!id) {
  console.error('usage: repaint-cohost <persona id> [pose ...] [--into <folder>]');
  process.exit(1);
}
const from = path.join(repoRoot, 'personas', `${id}-avatar`);
const basePath = path.join(from, 'raw', 'base.png');
if (!fs.existsSync(basePath)) {
  console.error(`no first picture at ${basePath}`);
  process.exit(1);
}
const out = into >= 0 ? path.resolve(args[into + 1]!) : path.join(repoRoot, 'personas', `${id}-avatar-next`);
await fsp.mkdir(path.join(out, 'raw'), { recursive: true });
if (path.resolve(out) !== path.resolve(from)) await fsp.copyFile(basePath, path.join(out, 'raw', 'base.png'));
const base = await fsp.readFile(basePath);
const poses = wanted.length ? wanted.filter((pose) => pose in POSES) : Object.keys(POSES);
if (recut) {
  for (const pose of poses) {
    await cutPose(out, pose).then(
      () => console.log(`  ${pose}: cut again`),
      (err: unknown) => console.log(`  ${pose}: ${err instanceof Error ? err.message : err}`),
    );
  }
  process.exit(0);
}
console.log(`Painting ${poses.join(', ')} for ${id} with ${painter()?.model ?? 'no painter'} into ${out}`);

// A few at a time: each pose is three pictures, one after another.
const waiting = [...poses];
const failed: string[] = [];
await Promise.all(
  Array.from({ length: 3 }, async () => {
    for (let pose = waiting.shift(); pose; pose = waiting.shift()) {
      const began = Date.now();
      let done = false;
      for (let attempt = 0; attempt < 2 && !done; attempt++) {
        try {
          await paintPose(out, pose, base);
          done = true;
        } catch (err) {
          console.log(`  ${pose}: ${err instanceof Error ? err.message : err}`);
        }
      }
      if (!done) failed.push(pose);
      console.log(`  ${pose}: ${done ? 'painted' : 'FAILED'} in ${Math.round((Date.now() - began) / 1000)} s`);
    }
  }),
);
console.log(failed.length ? `Done, without ${failed.join(', ')}.` : 'Done.');
