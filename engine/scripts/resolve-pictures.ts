// Give every deck item a picture to show, on this computer: `npx tsx scripts/resolve-pictures.ts` reports
// what it would do for every deck in games/decks and changes nothing. Name decks to look at only those.
//
//   --apply   do it: point decks at picture files already here (step 1) and make fallback name cards in
//             games/decks/pictures/<deck>/_fallback/ (step 2). Free; nothing leaves the computer.
//   --json    print the plan as JSON.
//
// Step 3 (an image model, or a web search and download) runs only when switched on in the environment:
// YAPPED_PICTURES_GENERATE=on (paid images) or YAPPED_PICTURE_DOWNLOAD=licensed (openly licensed downloads,
// with each picture's licence and credit kept in <deck>/provenance.json).
// Both are off by default. See engine/src/assets/providers.ts for what each costs.
import '../src/env.js';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { decksDir } from '../src/game/decks.js';
import { applyPlan, listPictureFiles, planFromDisk, readRejected } from '../src/assets/resolve.js';
import { providerSwitches, switchedOnProviders } from '../src/assets/providers.js';
import type { Deck } from '@yapped/shared';

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const json = args.includes('--json');
let ids = args.filter((arg) => !arg.startsWith('--'));
if (!ids.length) ids = (await fsp.readdir(decksDir)).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();

const switches = providerSwitches();
const providers = switchedOnProviders();
const files = await listPictureFiles();
const rejected = await readRejected();

const plans = [];
let linkCount = 0;
let cardCount = 0;
for (const id of ids) {
  const file = path.join(decksDir, `${id}.json`);
  // The deck as written, not as getDeck shows it: a fallback card a loaded deck shows is not a real picture.
  const deck = JSON.parse(await fsp.readFile(file, 'utf8')) as Deck;
  const plan = await planFromDisk(deck, { providers, files, rejected: new Set(rejected.keys()) });
  plans.push(plan);
  if (json) continue;
  if (!plan.pictured) {
    console.log(`${id}: shows no pictures (${deck.format})`);
    continue;
  }
  const head = `${id}: ${plan.real.now}/${plan.total} real pictures${plan.real.after !== plan.real.now ? `, ${plan.real.after} after step 1` : ''}`;
  console.log(plan.items.length ? head : `${head}, nothing to do`);
  for (const step of plan.items) {
    if (step.link) console.log(`  1 link   ${step.name} -> ${step.link.rel}${step.link.own ? '' : ' (from another deck)'}`);
    if (step.card) console.log(`  2 card   ${step.name} ${step.card.icon} -> ${step.card.rel}${step.card.remake ? ' (made again: name or look changed)' : ''}`);
    else if (!step.link) console.log(`  2 card   ${step.name}: already made`);
    if (step.providers?.length) console.log(`  3 ask    ${step.name}: ${step.providers.join(', ')}`);
  }
  linkCount += plan.items.filter((step) => step.link).length;
  cardCount += plan.items.filter((step) => step.card).length;
  for (const [rel, why] of rejected) if (rel.startsWith(`${id}/`)) console.log(`  rejected ${rel}: ${why}`);
  if (apply && plan.items.length) {
    const done = await applyPlan(plan, deck, { deckFile: file, providers, log: console.log });
    for (const fail of done.failed) console.log(`  FAILED   ${fail.itemId}: ${fail.why}`);
  }
}
if (json) console.log(JSON.stringify(plans, null, 2));
else {
  console.log(`\n${apply ? 'Done' : 'Would do'}: ${linkCount} links to pictures already here, ${cardCount} fallback cards.`);
  console.log(`Step 3: image model ${switches.generate ? 'ON' : 'off'} (YAPPED_PICTURES_GENERATE), licensed downloads ${switches.web ? 'ON' : 'off'} (YAPPED_PICTURE_DOWNLOAD=licensed).`);
  if (!apply) console.log('Nothing was changed. Add --apply to do it.');
}
