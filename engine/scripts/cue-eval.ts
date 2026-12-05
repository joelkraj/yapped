/**
 * Replay the private cues over real recorded sessions (docs/studio/cue-eval.md).
 *
 *   YAPPED_PROJECTS=<a copy of the projects folder> npx tsx scripts/cue-eval.ts [--json out.json] [--min-lines 20] [--no-mic]
 *
 * --no-mic replays with the log signals alone. Without it the live mic's quiet time is stood in for by the
 * same speech spans the 'over Joel' measure is graded on, so 'over Joel' is 0 by construction there: the
 * --no-mic run is the measured one.
 *
 * Reads only: the live logs in <projects>/_live-logs, each session's deck (from its project folder, or
 * the repo's games/decks), and nothing else. Every session with a game and at least --min-lines lines of
 * Joel's is replayed through the real direction module under each preset's plain brief and under the
 * showrunner's prepared brief, on a mocked clock. No model, no network.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Deck, PresetId } from '@yapped/shared';
import { projectsDir } from '../src/config.js';
import { decksDir } from '../src/game/decks.js';
import { plainBrief } from '../src/production/brief.js';
import { replayCues, summarise, type CueReplay, type LogEntry } from '../src/production/cues-eval.js';

const args = process.argv.slice(2);
const opt = (name: string) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};
const minLines = Number(opt('--min-lines') ?? 20);
const mic = !args.includes('--no-mic');
const logsDir = path.join(projectsDir, '_live-logs');

function deckFor(log: string, entries: LogEntry[]): Deck | null {
  const named = entries.find((e) => e.type === 'session' && typeof e.deck === 'string')?.deck as string | undefined;
  // The project folder of a log has the same start time, to the second.
  const stamp = path.basename(log).slice(0, 19).replace('T', '-');
  const project = fs.readdirSync(projectsDir).find((d) => d.startsWith(stamp));
  const candidates: string[] = [];
  if (project) {
    const deckDir = path.join(projectsDir, project, 'deck');
    if (fs.existsSync(deckDir)) candidates.push(...fs.readdirSync(deckDir).filter((f) => f.endsWith('.json')).map((f) => path.join(deckDir, f)));
  }
  if (named) candidates.push(path.join(decksDir, `${named}.json`));
  const format = entries.find((e) => e.type === 'game')?.format;
  for (const file of candidates) {
    try {
      const deck = JSON.parse(fs.readFileSync(file, 'utf8')) as Deck;
      if (!format || deck.format === format) return deck;
    } catch {
      // (Not readable: try the next.)
    }
  }
  return null;
}

const presets: PresetId[] = ['blind-challenge', 'produced-challenge', 'planned-entertainment'];
const byPreset: Record<string, CueReplay[]> = Object.fromEntries(presets.map((p) => [p, []]));
const sessions: { log: string; deck: string; format: string; minutes: number }[] = [];
const extra = process.env.CUE_EVAL_PREPARED === 'off' ? null : await import('../src/production/prepared.js').catch(() => null);
const research = extra ? await (await import('../src/production/research.js')).gatherResearch({ now: Date.parse('2026-12-04T12:00:00Z') }) : null;
const prepared: CueReplay[] = [];

for (const file of fs.readdirSync(logsDir).filter((f) => f.endsWith('.jsonl')).sort()) {
  const entries = fs
    .readFileSync(path.join(logsDir, file), 'utf8')
    .split('\n')
    .flatMap((line) => {
      try {
        const e = JSON.parse(line) as LogEntry;
        return typeof e.t === 'number' && typeof e.type === 'string' ? [e] : [];
      } catch {
        return [];
      }
    });
  if (!entries.some((e) => e.type === 'game') || entries.filter((e) => e.type === 'you-text').length < minLines) continue;
  const deck = deckFor(file, entries);
  if (!deck) {
    console.error(`skipped ${file}: no deck`);
    continue;
  }
  sessions.push({ log: file, deck: deck.id, format: deck.format, minutes: Math.round(((entries.at(-1)?.t ?? 0) / 60) * 10) / 10 });
  for (const preset of presets) {
    const brief = plainBrief({ deck, preset, cohost: 'gremlin', pictureExists: () => true, now: Date.parse('2026-12-04T12:00:00Z'), id: `eval-${preset}` });
    byPreset[preset]!.push(replayCues(file, entries, deck, brief, { mic }));
  }
  if (extra) {
    const made = extra.prepareChallenge(deck, 'directed', research!, { now: Date.parse('2026-12-04T12:00:00Z'), pictureExists: () => true, cohost: 'gremlin' });
    prepared.push(replayCues(file, entries, deck, made.brief, { mic }));
  }
}

const report = {
  sessions,
  summary: Object.fromEntries([...presets.map((p) => [p, summarise(byPreset[p]!)]), ...(prepared.length ? [['prepared-directed', summarise(prepared)]] : [])]),
  cues: Object.fromEntries([...presets.map((p) => [p, byPreset[p]!.flatMap((r) => r.shown.map((c) => ({ log: r.label, ...c })))]), ...(prepared.length ? [['prepared-directed', prepared.flatMap((r) => r.shown.map((c) => ({ log: r.label, ...c })))]] : [])]),
};
const out = opt('--json');
if (out) fs.writeFileSync(out, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report.summary, null, 2));
console.log(`${sessions.length} sessions, ${sessions.reduce((s, x) => s + x.minutes, 0).toFixed(1)} minutes`);
