/**
 * Replays every recorded auction and blind ranking in a projects folder through the portable core's
 * rules (@yapped/game-core), and says which reproduce the studio's boards move for move and which do
 * not, and why. Reads only: point YAPPED_PROJECTS (or the first argument) at a copy of the recordings.
 *
 *   npx tsx scripts/core-replays.ts <projects copy> [--write <project id>...]
 *
 * With --write, the named projects' decks and game snapshots (no voice, no words, nothing personal) are
 * written to test/fixtures/core-replays/, which test/core-replays.test.ts replays.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AuctionDeck, RankingDeck } from '@yapped/shared';
import { readAuctionRecord, readRankingRecord } from '../src/game/game-record.js';

const args = process.argv.slice(2);
const writeAt = args.indexOf('--write');
const root = (writeAt === 0 ? undefined : args[0]) ?? process.env.YAPPED_PROJECTS;
const toWrite = writeAt >= 0 ? args.slice(writeAt + 1) : [];
if (!root) {
  console.error('Give the projects folder (a copy), or set YAPPED_PROJECTS.');
  process.exit(1);
}
const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'test', 'fixtures', 'core-replays');

const rows: string[] = [];
for (const name of fs.readdirSync(root).sort()) {
  const file = path.join(root, name, 'events', 'session.jsonl');
  if (!fs.existsSync(file)) continue;
  const entries = fs
    .readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as Record<string, unknown>];
      } catch {
        return [];
      }
    });
  const games = entries.filter((entry) => entry.type === 'game');
  const format = games.find((entry) => typeof entry.format === 'string')?.format as string | undefined;
  if (format !== 'blind-auction' && format !== 'blind-ranking') continue;
  const deckDir = path.join(root, name, 'deck');
  const deckFile = fs.existsSync(deckDir) ? fs.readdirSync(deckDir).find((f) => f.endsWith('.json')) : undefined;
  const deck = deckFile ? JSON.parse(fs.readFileSync(path.join(deckDir, deckFile), 'utf8')) : undefined;
  const last = games.at(-1)!;
  const where = `${name} ${format} ${String(last.phase)} (${games.length} snapshots)`;
  try {
    if (format === 'blind-auction') {
      const record = readAuctionRecord(entries, deck as AuctionDeck);
      rows.push(`OK   ${where}: ${record.events.length} events, tries ${record.tries}, settled ${JSON.stringify(record.settled)}, missed bids ${record.missed}, inferred moves ${Object.keys(record.inferred).length}`);
    } else {
      const record = readRankingRecord(entries, deck as RankingDeck);
      rows.push(`OK   ${where}: ${record.events.length} events`);
    }
  } catch (err) {
    rows.push(`FAIL ${where}: ${(err as Error).message}`);
  }
  if (toWrite.includes(name)) {
    fs.mkdirSync(out, { recursive: true });
    // Only what the readers use: the moves and the boards, not the titles, lines or timings around them.
    const keep = ['type', 't', 'format', 'phase', 'itemNumber', 'itemCount', 'item', 'highBid', 'chooser', 'budgets', 'lineups', 'lastResult', 'handOut', 'ending', 'placed', 'boards', 'sealed'];
    const game = games.map((entry) => Object.fromEntries(Object.entries(entry).filter(([key]) => keep.includes(key))));
    const lean = { ...deck, items: (deck.items as Record<string, unknown>[]).map(({ id, name: itemName, aliases }) => ({ id, name: itemName, ...(aliases ? { aliases } : {}) })) };
    const fixture = { source: `projects/${name}: deck/${deckFile} (ids and names) and the game entries of events/session.jsonl (moves and boards), copied read-only`, deck: lean, game };
    fs.writeFileSync(path.join(out, `${name}.json`), JSON.stringify(fixture) + '\n');
  }
}
console.log(rows.join('\n'));
