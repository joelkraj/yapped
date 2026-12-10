/**
 * Seed Joel's interest memory from the profile he wrote (projects/_memory/creator.profile.md), and give
 * Gremlin the few facts a friend would know: his favourites and what he has watched and plays. Safe to
 * run again: an existing memory is kept (pass --again to seed it afresh), and Gremlin's table does not
 * take a fact it already has.
 *   pnpm --filter @yapped/engine exec tsx scripts/seed-interests.ts [--again]
 */
import fsp from 'node:fs/promises';
import { rememberFacts } from '../src/cohost/memory.js';
import { loadInterests, profileFile, readInterests, saveInterests, seedFromProfile } from '../src/creator/interests.js';

const again = process.argv.includes('--again');
const kept = await readInterests();
const file = kept && !again ? kept : seedFromProfile(await fsp.readFile(profileFile(), 'utf8'));
if (!kept || again) await saveInterests(file);
await loadInterests();
const by = (kind: string, conf: number) => file.interests.filter((r) => r.kind === kind && r.confidence >= conf && r.source === 'profile');
const list = (rows: { topic: string; note?: string }[]) => rows.map((r) => (r.note ? `${r.topic} (${r.note})` : r.topic)).join(', ');
const fav = by('confirmed', 0.9);
const sure = by('confirmed', 0.8).filter((r) => r.confidence < 0.9);
const groups = new Map<string, typeof sure>();
for (const r of sure) groups.set(r.category, [...(groups.get(r.category) ?? []), r]);
const facts = [
  fav.length ? `Joel's favourites: ${list(fav)}.` : '',
  ...[...groups].filter(([category]) => !/streamers/i.test(category)).map(([category, rows]) => `In ${category.toLowerCase()}, Joel is into ${list(rows)}.`),
  'Joel loves the reaction and commentary style of Joe Bartolozzi, Ludwig and Asmongold.',
  'AI is one of Joel\'s biggest interests: he builds his own apps and games with it every day.',
  'Basketball is one of Joel\'s things, but you do not know his team or favourite player yet: ask, never assume.',
].filter(Boolean);
const added = await rememberFacts('gremlin', facts.map((text) => ({ kind: 'about-creator', text })));
console.log(`${file.interests.length} interests on file (${Object.keys(file.rules).length} categories with care notes). Gremlin took ${added.length} new fact${added.length === 1 ? '' : 's'}:`);
for (const row of added) console.log(`- ${row.text}`);
