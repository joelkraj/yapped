/**
 * Paint a build-off's two builds, each as a picture that changes with every thing won, for the Short
 * to carry (see src/render/builds.ts). Pictures already made are kept. Makes real, billed calls to the
 * image model: one for the bare start, and one for each thing won.
 *
 *   pnpm --filter @yapped/engine exec tsx scripts/make-builds.ts <project folder>
 */
import '../src/env.js';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Timeline } from '@yapped/shared';
import { sessionItems, type SessionEvent } from '../src/render/autoedit.js';
import { paintBuilds } from '../src/render/builds.js';

const projectArg = process.argv[2];
if (!projectArg) {
  console.error('usage: make-builds <project folder>');
  process.exit(1);
}
// (The careful setting takes minutes a picture; these are small on screen.)
process.env.YAPPED_ART_QUALITY ??= 'medium';
const projectDir = path.resolve(process.env.INIT_CWD ?? process.cwd(), projectArg);
const timeline = JSON.parse(await fsp.readFile(path.join(projectDir, 'timeline.json'), 'utf8')) as Timeline;
const events = (await fsp.readFile(path.join(projectDir, timeline.events ?? 'events/session.jsonl'), 'utf8'))
  .split('\n')
  .filter(Boolean)
  .map((line) => JSON.parse(line) as SessionEvent);
const title = String(events.find((event) => event.type === 'game' && event.title)?.title ?? 'a build-off');
const made = await paintBuilds(projectDir, events, await sessionItems(projectDir), title, (line) => console.log(line));
console.log(made ? `${made.steps.length} pictures after the bare start, in ${path.join(projectDir, 'builds')}` : 'This session was not a draft: nothing to paint.');
