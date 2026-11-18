/**
 * Has the argument writer write its notes for a few items and prints what is kept of them, to read.
 *
 *   npx tsx scripts/argument-notes-probe.ts
 */
import { ARGUMENT_WRITER, parseMaterial } from '../src/game/arguments.js';
import { think } from '../src/game/think.js';

const game = 'Game: blind ranking. Each player ranks superpowers, 1 is best and 5 is worst. The other player either ranks an item high or ranks it low.';
const items: [string, string][] = [
  ['Time travel', 'Backwards only.'],
  ['Glowing in the dark', 'You cannot turn it off.'],
  ['Shape-shifting', 'Anyone you have met.'],
  ['Reading minds', "Everyone's thoughts, all the time."],
  ['Invisibility', 'Only when nobody is looking.'],
];
for (const [name, blurb] of items) {
  const reply = await think(ARGUMENT_WRITER, `${game}\nItem: ${name}\nDescription: ${blurb}`);
  console.log(`\n${name} (${blurb})`);
  console.log(JSON.stringify(parseMaterial(reply, blurb), null, 1));
}
