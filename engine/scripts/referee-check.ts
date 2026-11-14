// Tries the referee on a few unclear lines. Makes real, billed calls (a fraction of a cent).
import { judgeBid } from '../src/game/referee.js';
const situation = 'Item up for auction: Thor. High bid: $12, held by the cohost (Gremlin). The creator has $70 left; the cohost has $55 left.';
const lines: [string, number | null][] = [
  ['Twenty bucks, final offer.', 20],
  ["I'd pay like thirty for him honestly, put me down for thirty.", 30],
  ['You only have fifty five dollars left, idiot.', null],
  ["He's not worth fifteen bucks.", null],
  ['Why would you pay twelve for a guy with a hammer?', null],
  ['Okay I want him, give me him for 18.', 18],
];
let wrong = 0;
for (const [line, expected] of lines) {
  const t = Date.now();
  const got = await judgeBid(line, situation);
  if (got !== expected) wrong += 1;
  console.log(`${got === expected ? 'PASS' : 'FAIL'}  ${String(got).padEnd(5)} ${Date.now() - t} ms  ${line}`);
}
process.exit(wrong ? 1 : 0);
