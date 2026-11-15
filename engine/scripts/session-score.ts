// Scores how much the cohost sounded like a chatbot in a session, from the
// session log. Plain counting, no model calls, so two versions of the persona
// can be compared on the same numbers.
//
//   pnpm --filter @yapped/engine session-score            (the latest session)
//   pnpm --filter @yapped/engine session-score 3          (the latest three, side by side)
//   pnpm --filter @yapped/engine session-score <file>...  (specific log files)
import fs from 'node:fs';
import path from 'node:path';
import { projectsDir } from '../src/config.js';

const logsDir = path.join(projectsDir, '_live-logs');
const args = process.argv.slice(2);
const count = /^\d+$/.test(args[0] ?? '') ? Number(args[0]) : 1;
const files = args.length && !/^\d+$/.test(args[0]!) ? args : fs.readdirSync(logsDir).filter((f) => f.endsWith('.jsonl')).sort().slice(-count).map((f) => path.join(logsDir, f));

const words = (s: string) => s.toLowerCase().match(/[a-z0-9']+/g) ?? [];
const share = (n: number, of: number) => (of ? n / of : 0);
const pct = (x: number) => `${Math.round(x * 100)}%`;

// What a chatbot does, and what a person on a mic does. Each row says which way is good.
const NARRATION = /^(so|okay so|alright|looks like|it seems|you just|that was|that's \w+ (for|to)|let's see|and (now|that))\b|\b(goes to|is sold|sold (to|for)|slots? (left|filled)|(dollars|bucks) left|budget|the (next )?item)\b/i;
const SIMILE = /\b(like a|like an|as if|as though|the confidence of|energy of|equivalent of)\b/i;
const POLITE = /\b(great|nice|good) (pick|point|choice|question|one)\b|\b(i understand|to be fair|fair enough|you're right|i appreciate|well played|good luck|what (do|will|are) you)\b/i;
const JOINED = /\b(because|which|while|although|whereas)\b|,\s*(and|but|so)\s/i;
const NOISE = /^(ha+h*a*|heh|pff+t*|ugh+|oh+|ah+|bro+|nah+|no+|what|wow|yo+|dude|man|damn|shit|fuck|jesus|god|ooh+|mm+|tch|wait|hey|yeah+|nope|lol|bruh|oof|whoa|come on|let's go|are you kidding)\b/i;
const HEAT = /[A-Z]{3,}|!|\b(fuck\w*|shit\w*|damn|goddamn\w*|hell|ass\w*|bullshit|bitch\w*|crap)\b/g;

function score(file: string) {
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, any>);
  const said = lines.filter((l) => l.type === 'cohost-said' && typeof l.text === 'string' && l.text.trim()).map((l) => l.text.trim() as string);
  const n = said.length;
  const lengths = said.map((s) => words(s).length);
  const mean = lengths.reduce((a, b) => a + b, 0) / (n || 1);
  const sd = Math.sqrt(lengths.reduce((a, b) => a + (b - mean) ** 2, 0) / (n || 1));
  const heat = said.map((s) => Math.min(3, (s.match(HEAT) ?? []).length));
  const heatMean = heat.reduce((a, b) => a + b, 0) / (n || 1);
  const heatSd = Math.sqrt(heat.reduce((a, b) => a + (b - heatMean) ** 2, 0) / (n || 1));

  // How much of each line was already said in the eight lines before it.
  let repeated = 0;
  let grams = 0;
  said.forEach((line, i) => {
    const earlier = new Set(said.slice(Math.max(0, i - 8), i).flatMap((s) => trigrams(words(s))));
    for (const g of trigrams(words(line))) {
      grams += 1;
      if (earlier.has(g)) repeated += 1;
    }
  });
  const openers = new Set(said.map((s) => words(s).slice(0, 2).join(' ')));
  const cues = lines.filter((l) => l.type === 'trace' && l.what === '> response.create').length;

  return {
    file: path.basename(file).slice(0, 19),
    rows: [
      ['Replies', String(n), ''],
      ['Words per reply (average)', mean.toFixed(1), 'lower'],
      ['Length variety (spread ÷ average)', (sd / (mean || 1)).toFixed(2), 'higher'],
      ['Replies of 3 words or fewer', pct(share(lengths.filter((l) => l <= 3).length, n)), 'higher'],
      ['Replies over 12 words', pct(share(lengths.filter((l) => l > 12).length, n)), 'lower'],
      ['Open with a sound or one-word reaction', pct(share(said.filter((s) => NOISE.test(s)).length, n)), 'higher'],
      ['Narrate or recap the game', pct(share(said.filter((s) => NARRATION.test(s)).length, n)), 'lower'],
      ['Clever comparisons ("like a…")', pct(share(said.filter((s) => SIMILE.test(s)).length, n)), 'lower'],
      ['Joined clauses (because, which, ", and")', pct(share(said.filter((s) => JOINED.test(s)).length, n)), 'lower'],
      ['Polite or assistant phrasing', pct(share(said.filter((s) => POLITE.test(s)).length, n)), 'lower'],
      ['End on a question', pct(share(said.filter((s) => /\?\s*$/.test(s)).length, n)), 'lower'],
      ['Repeated three-word phrases', pct(share(repeated, grams)), 'lower'],
      ['Different openers', pct(share(openers.size, n)), 'higher'],
      ['Heat swings (spread of intensity)', heatSd.toFixed(2), 'higher'],
      ['Cues that got no spoken reply', cues ? pct(Math.max(0, 1 - n / cues)) : 'n/a', ''],
    ] as [string, string, string][],
  };
}
const trigrams = (w: string[]) => w.slice(0, -2).map((_, i) => w.slice(i, i + 3).join(' '));

const results = files.map(score);
const label = 36;
console.log(`${''.padEnd(label)}${results.map((r) => r.file.padStart(21)).join('')}   better is`);
results[0]!.rows.forEach(([name, , better], i) => {
  console.log(`${name.padEnd(label)}${results.map((r) => r.rows[i]![1].padStart(21)).join('')}   ${better}`);
});
