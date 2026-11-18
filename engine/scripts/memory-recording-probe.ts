/**
 * Writes a session's memories again from its recording's transcript, into a scratch memory table, and
 * prints what was taken out and what was written. Never touches the real table: YAPPED_PROJECTS must
 * point at a scratch folder (put a copy of the table to try it on at `_memory/<persona>.table.jsonl`).
 *
 *   YAPPED_PROJECTS=<scratch> npx tsx scripts/memory-recording-probe.ts <session folder> <persona> <creator's name> <cohost's name>
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { linesFromWords, loadMemories, rememberRecording, type SaidWord } from '../src/cohost/memory.js';

if (!process.env.YAPPED_PROJECTS) throw new Error('Set YAPPED_PROJECTS to a scratch folder first.');
const [dir, persona, creator, cohost] = process.argv.slice(2);
if (!dir || !persona || !creator || !cohost) throw new Error('Usage: memory-recording-probe.ts <session folder> <persona> <creator> <cohost>');

const words = JSON.parse(await fsp.readFile(path.join(dir, 'events', 'words.json'), 'utf8')) as SaidWord[];
const read: { startSec: number; endSec: number }[] = [];
for (const line of (await fsp.readFile(path.join(dir, 'events', 'session.jsonl'), 'utf8')).split(/\r?\n/)) {
  if (!line.includes('"reader"')) continue;
  const event = JSON.parse(line) as { type?: string; t?: number; ms?: number };
  if (event.type === 'reader' && typeof event.t === 'number') read.push({ startSec: event.t, endSec: event.t + (event.ms ?? 1500) / 1000 + 0.3 });
}
const names = { creator, cohost };
const lines = linesFromWords(words, names, read);
console.log(`${lines.length} lines from the recording. The first few:`);
for (const line of lines.slice(0, 14)) console.log(`  ${line.slice(0, 120)}`);
const before = await loadMemories(persona);
const result = await rememberRecording(persona, words, names, path.basename(dir), {}, read);
console.log(`\n${before.length} rows before, ${(await loadMemories(persona)).length} after.`);
console.log('\nTaken out:');
for (const row of result?.removed ?? []) console.log(`  - [${row.kind}] ${row.text}`);
console.log('\nWritten:');
for (const row of result?.written ?? []) console.log(`  + [${row.kind}] ${row.text}`);
