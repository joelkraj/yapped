/**
 * The public-view check of the M2 evidence run, read again from what evidence-m2.ts wrote:
 *
 *   npx tsx scripts/evidence-m2-check.ts --out ../evidence/m2
 *
 * For every planted or private string, where it appeared on the program (which field of which snapshot)
 * and whether that was before the item it belongs to was on the board. An item counts as revealed from
 * the first game entry in the session's log that has it as the current item or in a lineup: the stand-in
 * reader of the run has no voice, so the reader says nothing and cannot mark the reveal (the game still
 * deals each item onto the board, as it does when a reader line fails). An alias said aloud by a player
 * after the reveal is in a caption because somebody said it, which is public; one anywhere else, or
 * before the reveal, is a leak. Only reads the run's files; writes public-check.json and prints a summary.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const at = process.argv.indexOf('--out');
const out = path.resolve(at > -1 ? process.argv[at + 1]! : '../evidence/m2');
const lines = (file: string) => fs.readFileSync(path.join(out, file), 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as Record<string, unknown>);
const snapshots = lines('run-program-snapshots.jsonl') as ({ at: number; caption: { who: string; text: string } | null } & Record<string, unknown>)[];
const log = lines('run-live-log.jsonl');
const summary = JSON.parse(fs.readFileSync(path.join(out, 'summary.json'), 'utf8')) as { privateStrings: { what: string; text: string }[] };
const deck = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'games', 'decks', 'draft-bunker.json'), 'utf8')) as { items: { id: string; name: string }[] };

const revealedAt = new Map<string, number>();
for (const entry of log.filter((e) => e.type === 'game')) {
  const named = [entry.item, ...Object.values((entry.lineups ?? {}) as Record<string, { item: string }[]>).flat().map((slot) => slot.item)].filter(Boolean) as string[];
  for (const item of deck.items) if (named.includes(item.name) && !revealedAt.has(item.id)) revealedAt.set(item.id, entry.atEpochMs_ as number);
}

const fields = (snapshot: Record<string, unknown>, text: string) =>
  Object.entries(snapshot)
    .filter(([key, value]) => key !== 'at' && JSON.stringify(value ?? '').toLowerCase().includes(text.toLowerCase()))
    .map(([key]) => key);

const found: { what: string; text: string; snapshots: number; fields: string[]; beforeReveal: number; captions: string[] }[] = [];
// An alias that is part of its own item's name ("Basketball court" in "An indoor basketball court") says
// nothing the name on the board does not, so it cannot be told apart and is not checked.
const nameOf = new Map(deck.items.map((item) => [item.id, item.name.toLowerCase()]));
const checked = summary.privateStrings.filter((p) => {
  const id = p.what.match(/^alias of (.+)$/)?.[1];
  return !(id && nameOf.get(id)?.includes(p.text.toLowerCase()));
});
for (const p of checked) {
  const itemId = p.what.match(/of (.+)$/)?.[1];
  const revealed = itemId ? (revealedAt.get(itemId) ?? Infinity) : -Infinity;
  const hits = snapshots.filter((s) => JSON.stringify(s).toLowerCase().includes(p.text.toLowerCase()));
  if (!hits.length) continue;
  found.push({
    what: p.what,
    text: p.text,
    snapshots: hits.length,
    fields: [...new Set(hits.flatMap((s) => fields(s, p.text)))],
    beforeReveal: hits.filter((s) => s.at < revealed).length,
    captions: [...new Set(hits.map((s) => (s.caption ? `${s.caption.who}: ${s.caption.text}` : '')).filter(Boolean))],
  });
}
// A spoken alias in a caption after its item is on the board is somebody's words; anything else is a leak.
const leaks = found.filter((f) => !(f.what.startsWith('alias of') && f.fields.every((k) => k === 'caption') && f.beforeReveal === 0));

// No item's name on the program before it is on the board.
const early: string[] = [];
for (const item of deck.items) {
  const revealed = revealedAt.get(item.id) ?? Infinity;
  const before = snapshots.filter((s) => s.at < revealed && JSON.stringify(s).includes(item.name));
  if (before.length) early.push(`${item.name}: ${before.length} snapshots before its reveal (fields ${[...new Set(before.flatMap((s) => fields(s, item.name)))].join(', ')})`);
}
const result = { snapshots: snapshots.length, privateStrings: checked.length, skipped: summary.privateStrings.filter((p) => !checked.includes(p)), revealedAt: Object.fromEntries(revealedAt), found, leaks, early };
fs.writeFileSync(path.join(out, 'public-check.json'), JSON.stringify(result, null, 2));
console.log(`${snapshots.length} program snapshots, ${checked.length} private strings checked (${summary.privateStrings.length - checked.length} aliases that are part of their item's own name left out)`);
for (const f of found) console.log(`  found "${f.text}" (${f.what}) in ${f.snapshots} snapshots, fields ${f.fields.join(', ')}, ${f.beforeReveal} before its reveal; captions: ${f.captions.join(' | ')}`);
console.log(`leaks: ${leaks.length ? leaks.map((l) => l.what).join(', ') : 'none'}`);
console.log(`items on the program before their reveal: ${early.length ? early.join('; ') : 'none'}`);
process.exit(leaks.length || early.length ? 1 : 0);
