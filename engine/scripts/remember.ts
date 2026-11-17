/**
 * Write a recorded session into the cohost's memory table, as happens by itself when a live session ends.
 * For sessions recorded before the cohost had a memory table.
 *
 *   pnpm remember <session id> [persona]
 *   pnpm remember --ask "something the creator might say" [persona]
 */
import '../src/env.js';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { projectsDir } from '../src/config.js';
import { loadMemories, recall, rememberSession, whisper } from '../src/cohost/memory.js';
import { getChannel, sessionInfo } from '../src/channels.js';

const args = process.argv.slice(2);
if (args[0] === '--ask') {
  const persona = args[2] ?? 'gremlin';
  const found = recall(args[1] ?? '', await loadMemories(persona));
  console.log(found ? whisper(found) : '(nothing comes to mind)');
  process.exit(0);
}
const sessionId = args[0];
if (!sessionId) {
  console.error('usage: remember <session id> [persona]   |   remember --ask "words" [persona]');
  process.exit(1);
}
const dir = path.join(projectsDir, sessionId);
const info = await sessionInfo(dir);
const persona = args[1] ?? info.persona ?? 'gremlin';
const names = { creator: info.creator ?? (await getChannel(info.channel)).creator, cohost: persona[0]!.toUpperCase() + persona.slice(1) };
const events = (await fsp.readFile(path.join(dir, 'events', 'session.jsonl'), 'utf8'))
  .split(/\r?\n/)
  .filter(Boolean)
  .map((line) => JSON.parse(line) as { type: string; text?: string });
const lines = events.flatMap((e) => (e.type === 'you-text' && e.text ? [`${names.creator.toUpperCase()}: ${e.text}`] : e.type === 'cohost-reply' && e.text ? [`${names.cohost.toUpperCase()}: ${e.text}`] : []));
// The session's own date, from its id.
const at = `${sessionId.slice(0, 10)}T${sessionId.slice(11, 19).replace(/-/g, ':')}Z`;
const added = await rememberSession(persona, lines, sessionId, at);
console.log(`${lines.length} lines; ${added.length} new memories for ${names.cohost}:`);
for (const row of added) console.log(`  [${row.kind}] ${row.text}`);
