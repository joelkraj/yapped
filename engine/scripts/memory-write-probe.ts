/**
 * Runs the memory writer on a short made-up stream with chat in it and prints what it would keep.
 * Point YAPPED_PROJECTS at a scratch folder: this writes to that folder's memory table, never the real one.
 *
 *   YAPPED_PROJECTS=/tmp/somewhere npx tsx scripts/memory-write-probe.ts
 */
import { loadMemories, rememberSession } from '../src/cohost/memory.js';

if (!process.env.YAPPED_PROJECTS) throw new Error('Set YAPPED_PROJECTS to a scratch folder first.');

const lines = [
  'JOEL: All right, we are live. What are we watching tonight?',
  'GREMLIN: Whatever it is, you will talk over the good part.',
  'CHAT leetgamer5: yo, first stream I have caught in weeks',
  'JOEL: Leetgamer, welcome in. Where have you been?',
  'CHAT leetgamer5: uni exams all this week, maths on friday and I am cooked',
  'GREMLIN: Maths on Friday and you are here. Bold.',
  'CHAT pixelnana: hello from Lisbon, it is 2am here',
  'JOEL: Two in the morning, that is commitment.',
  'DONATION from bigdonor ($10): play the bunker game again, Gremlin got robbed last time',
  'GREMLIN: Finally, someone with eyes. I did get robbed.',
  'JOEL: You lost fair and square, you paid nine dollars for a karate guy.',
  'GREMLIN: He was an investment in security.',
  'CHAT leetgamer5: gremlin is right though the karate guy is underrated',
  'JOEL: Do not encourage him.',
  'CHAT pixelnana: my cat just knocked my tea over watching this',
  'GREMLIN: Your cat has better taste than Joel.',
  'JOEL: Okay, video time. This one is about deep sea fish.',
  'GREMLIN: I am not looking at an anglerfish before bed.',
  'JOEL: You do not sleep.',
  'GREMLIN: And now I never will.',
];

const added = await rememberSession('probe', lines, 'probe-session', new Date().toISOString(), {});
console.log(JSON.stringify(added, null, 1));
console.log(`${(await loadMemories('probe')).length} rows in the scratch table`);
