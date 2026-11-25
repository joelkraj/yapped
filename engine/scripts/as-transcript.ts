/**
 * A game as plain dialogue, in one shape whether it is one of ours (a live log) or one of the Shorts
 * it is measured against (a transcript labelled turn by turn), so the two can be read side by side
 * and judged blind.
 *
 *   npx tsx scripts/as-transcript.ts <live log .jsonl | labelled .json> [--blind X] [--from s] [--to s]
 *
 * With --blind, the names are taken out and one player is marked X and the other Y: for a log, X is
 * the cohost; for a labelled Short, X is the player named after --blind (PLAYER_A or PLAYER_B).
 */
import fs from 'node:fs';
import { readGame } from './game-log.js';

const args = process.argv.slice(2);
const file = args.find((arg) => !arg.startsWith('--') && !/^(?:PLAYER_[AB]|\d+(?:\.\d+)?)$/.test(arg));
if (!file) throw new Error('Which game? as-transcript.ts <live log .jsonl | labelled .json>');
const option = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at > -1 ? args[at + 1] : undefined;
};
const blind = option('blind');
const from = Number(option('from') ?? 0);
const to = Number(option('to') ?? 1e9);

interface Turn {
  t: number;
  who: string;
  text: string;
}
let turns: Turn[];
let names: string[] = [];
if (file.endsWith('.jsonl')) {
  const game = readGame(file);
  turns = game.lines.map((line) => ({ t: line.t, who: line.who === 'cohost' ? (blind ? 'X' : 'GREMLIN') : line.who === 'creator' ? (blind ? 'Y' : 'CREATOR') : 'READER', text: line.text }));
  // (The names the session played under, where its log says them: the reader now says both.)
  names = [game.cohostName ?? 'Gremlin', game.creatorName ?? 'Joel'];
} else {
  const data = (JSON.parse(fs.readFileSync(file, 'utf8')) as { data: { people?: { role: string; name?: string }[]; turns: { start: number; speaker?: string; text?: string; delivery?: string }[] } }).data;
  const marked = blind && /^PLAYER_[AB]$/.test(blind) ? blind : 'PLAYER_A';
  turns = data.turns
    .filter((turn) => turn.speaker && turn.text)
    .map((turn) => ({
      t: turn.start,
      who: turn.speaker!.startsWith('PLAYER') ? (blind ? (turn.speaker === marked ? 'X' : 'Y') : turn.speaker!.replace('PLAYER_', 'HOST ')) : 'READER',
      // (How a line was delivered is left out: our own logs have no such note, and it would give the game away.)
      text: turn.text!,
    }));
  names = (data.people ?? []).flatMap((person) => (person.name ? [person.name] : []));
}
// A name is matched as it is written, with no letter or digit either side of it: the creator's is the
// channel's own and may be anything ("Joel :)" threw, and "J.R.", with no word edge after its last
// mark, stayed in a transcript meant to be blind). (2026-11-25)
const asWritten = (name: string) => new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'giu');
const scrub = (text: string) => (blind ? names.reduce((line, name) => line.replace(asWritten(name), '[name]'), text) : text);
const base = turns.find((turn) => turn.t >= from)?.t ?? 0;
for (const turn of turns.filter((one) => one.t >= from && one.t <= to)) console.log(`${(turn.t - base).toFixed(1).padStart(6)}  ${turn.who.padEnd(8)} ${scrub(turn.text)}`);
