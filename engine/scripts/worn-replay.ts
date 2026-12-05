/**
 * Replays the worn-line memory over recorded sessions, offline: for each session, what the memory would
 * have known as it started (v1: runs said in two or more earlier sessions on the same deck; v2 adds runs
 * said in two or more of its latest sessions on any deck), and how many of its lines in that session
 * leaned on one. Reads only the live logs; asks nothing of any model or service.
 *
 *   npx tsx scripts/worn-replay.ts <projects copy> [--persona gremlin]
 *
 * Point it at a copy of the recordings, never at the real folder. The deck's own item names are not in
 * the logs, so only the deck's title counts as plain here: the live session also leaves out its items'
 * names, so it finds a little less than this.
 */
import fs from 'node:fs';
import path from 'node:path';
import { plainOnDeck, RECENT_SESSIONS, runsOfThree, wornAcross, wornIn } from '../src/cohost/worn.js';

const args = process.argv.slice(2);
const root = args.find((a, i) => !a.startsWith('--') && !(i && args[i - 1]!.startsWith('--'))) ?? process.env.YAPPED_PROJECTS;
const persona = args.includes('--persona') ? args[args.indexOf('--persona') + 1]! : 'gremlin';
if (!root) {
  console.error('Give the projects folder (a copy), or set YAPPED_PROJECTS.');
  process.exit(1);
}
const dir = path.join(root, '_live-logs');
type Session = { file: string; title: string; whoAmI: boolean; whose: string; lines: string[] };
const sessions: Session[] = [];
for (const file of fs.readdirSync(dir).filter((f) => /^\d{4}-\d\d-\d\dT.*\.jsonl$/.test(f)).sort()) {
  const session: Session = { file, title: '', whoAmI: false, whose: '', lines: [] };
  for (const row of fs.readFileSync(path.join(dir, file), 'utf8').split('\n')) {
    try {
      const entry = JSON.parse(row) as { type?: string; title?: string; format?: string; text?: string; persona?: string };
      if (entry.type === 'game' && entry.title && !session.title) {
        session.title = entry.title;
        session.whoAmI = (entry.format ?? '').startsWith('who-am-i');
      } else if (entry.type === 'session' && entry.persona) session.whose = entry.persona;
      else if (entry.type === 'cohost-said' && entry.text?.trim()) session.lines.push(entry.text.trim());
    } catch {
      // a line cut short
    }
  }
  if (session.lines.length && (!session.whose || session.whose === persona)) sessions.push(session);
}

let linesAll = 0;
let hitV1 = 0;
let hitV2 = 0;
const rested = new Map<string, number>();
const onlyV2: string[] = [];
for (const [i, session] of sessions.entries()) {
  if (session.whoAmI || !session.title) continue;
  const before = sessions.slice(0, i);
  const plain = plainOnDeck([session.title]);
  const onDeck = wornIn(before.slice(-40).filter((s) => s.title === session.title).map((s) => s.lines), plain);
  const recent = before.filter((s) => !s.whoAmI).slice(-RECENT_SESSIONS).map((s) => s.lines);
  const lately = new Set([...wornAcross(recent, plain)].filter((run) => !onDeck.has(run)));
  for (const line of session.lines) {
    linesAll += 1;
    const runs = [...runsOfThree(line)];
    if (runs.some((run) => onDeck.has(run))) hitV1 += 1;
    const v2 = runs.filter((run) => onDeck.has(run) || lately.has(run));
    if (v2.length) hitV2 += 1;
    if (v2.length && !runs.some((run) => onDeck.has(run))) onlyV2.push(`${session.file.slice(0, 16)} [${v2.join(', ')}] ${line}`);
    for (const run of v2) rested.set(run, (rested.get(run) ?? 0) + 1);
  }
}
const pct = (n: number) => `${((100 * n) / Math.max(1, linesAll)).toFixed(1)}%`;
console.log(`${sessions.length} sessions of ${persona} with lines; ${linesAll} lines outside Who Am I.`);
console.log(`Lines leaning on a run the memory knew as the session started: v1 (this deck) ${hitV1} (${pct(hitV1)}), v2 (any deck, latest ${RECENT_SESSIONS}) ${hitV2} (${pct(hitV2)}).`);
console.log('Runs v2 would have rested most often, with how many lines leaned on them:');
for (const [run, n] of [...rested].sort((a, b) => b[1] - a[1]).slice(0, 30)) console.log(`  ${n}  ${run}`);
console.log(`Lines only v2 knew (a run from another deck), ${onlyV2.length}:`);
for (const line of onlyV2) console.log(`  ${line}`);
