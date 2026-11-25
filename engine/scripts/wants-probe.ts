/**
 * Asks the wants writer what a cohost wants of the things in two games, twice, and prints the answers:
 * to read whether they sound like the character, and whether the second asking (given the first as
 * "decided before") stays where the first was.
 *
 *   npx tsx scripts/wants-probe.ts [persona]
 */
import { characterOf, readWants, thing, wantsAsk, WANTS_WRITER } from '../src/cohost/character.js';
import { getPersona } from '../src/cohost/persona.js';
import { thinkWell as think } from '../src/game/think.js';

const persona = await getPersona(process.argv[2] ?? 'gremlin');
const games: [string, { name: string; blurb?: string }[]][] = [
  [
    'The game: an auction. Each player has $20 to buy 4 things and build the bunker you would actually survive the end of the world in.',
    [['A doctor', 'A real one, with a full kit.'], ['A guy who knows karate', 'Says he does, anyway.'], ['A hot tub', 'Uses most of the water.'], ['Wi-Fi', 'Nobody else is online.'], ['A ten-year food supply', 'Canned.'], ['An indoor basketball court', 'No ball.'], ['A golden retriever', 'Loyal. Eats a lot.'], ['A generator', 'Runs until the fuel is gone.']].map(([name, blurb]) => ({ name: name!, blurb })),
  ],
  [
    'The game: each player ranks superpowers, best to worst, 1 is best and 5 is worst.',
    [['Time travel', 'Backwards only.'], ['Glowing in the dark', 'You cannot turn it off.'], ['Shape-shifting', 'Anyone you have met.'], ['Reading minds', "Everyone's thoughts, all the time."], ['Invisibility', 'Only when nobody is looking.']].map(([name, blurb]) => ({ name: name!, blurb })),
  ],
];
for (const [game, items] of games) {
  const first = readWants(await think(WANTS_WRITER, wantsAsk(characterOf(persona), game, items, {})), items.map((item) => item.name));
  const second = first && readWants(await think(WANTS_WRITER, wantsAsk(characterOf(persona), game, [...items].reverse(), first)), items.map((item) => item.name));
  console.log(`\n${game}`);
  for (const item of items) {
    const a = first?.[thing(item.name)];
    const b = second?.[thing(item.name)];
    // (A sentence from its own small life comes with two things a game at most: see Want.lived.)
    console.log(`  ${item.name.padEnd(28)} ${a ? `${String(a.want).padStart(2)}  ${a.why}${a.lived ? `  [life: ${a.lived}]` : ''}` : '(no answer)'}${b ? `   | asked again: ${b.want}  ${b.why}${b.lived ? `  [life: ${b.lived}]` : ''}` : ''}`);
  }
}
