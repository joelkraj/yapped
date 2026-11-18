/**
 * What kinds of things do two players say to each other in a game? Labels every line of a set of
 * transcripts with one rubric, so a competitor's hosts and the cohost can be compared like for like.
 *
 *   npx tsx scripts/line-kinds.ts <lines.json> <out.json>
 *
 * `lines.json` is an array of { who, text, before } (the line, who said it, and the line before it).
 * The labels are made by the small model, forty lines at a time, and written beside each line.
 */
import fs from 'node:fs';
import { think } from '../src/game/think.js';

const RUBRIC = `You label lines from a two-player party game (an auction or a ranking played out loud by two people on camera). For each numbered line you are given who said it, the line, and the line said just before it by anyone. Give each line exactly ONE label:

MOVE     nothing but a bid, a pass or a rank ("Six dollars." "Take it." "Two.")
THING    about the item itself: what it is like, why it is good, bad, scary, useful ("Hippos are scary." "It uses all the water.")
SELF     the speaker's own feeling or wish, said plainly: frustration, joy, wanting, regret ("Damn it." "I wanted that hippo." "Let's go!")
JAB      aimed at the other player: mocking them, their pick, their money, their judgement ("You're bidding yourself up!" "Enjoy being broke.")
WARM     with the other player, not against them: agreeing, a compliment (even a grudging one), laughing along, conceding ("That's a great pickup for you." "Okay, fair.")
ECHO     the other player's words or number said back as a reaction ("Eight?" "Anaconda squeeze.")
GAME     about the game being played: a plan, the budget, what is left, what just happened in it ("I'm saving for the last one." "You have one dollar left.")
ARGUE    a reason given in a disagreement, answering what the other just claimed ("It says still warm." "A sword is for combat, not comfort.")
OTHER    anything else (a host introducing an item, talk unrelated to the game)

If a line does two things, label what most of it does. Reply with one line per input line and nothing else, in the form:
number LABEL`;

const LABELS = ['MOVE', 'THING', 'SELF', 'JAB', 'WARM', 'ECHO', 'GAME', 'ARGUE', 'OTHER'];
const [input, output] = process.argv.slice(2);
if (!input || !output) throw new Error('Usage: line-kinds.ts <lines.json> <out.json>');
const lines = JSON.parse(fs.readFileSync(input, 'utf8')) as { who: string; text: string; before: string; kind?: string }[];

for (let from = 0; from < lines.length; from += 40) {
  const batch = lines.slice(from, from + 40);
  const ask = batch.map((line, i) => `${i + 1}. [${line.who}] "${line.text}"   (before it: "${line.before.slice(0, 120)}")`).join('\n');
  for (let attempt = 0; attempt < 3; attempt++) {
    const reply = await think(RUBRIC, ask, 40_000).catch(() => null);
    const got = new Map<number, string>();
    for (const raw of (reply ?? '').split(/\r?\n/)) {
      const match = /^\s*(\d+)[.):\s]+([A-Z]+)/.exec(raw);
      if (match && LABELS.includes(match[2]!)) got.set(Number(match[1]), match[2]!);
    }
    if (got.size >= batch.length * 0.9) {
      batch.forEach((line, i) => (line.kind = got.get(i + 1) ?? 'OTHER'));
      break;
    }
  }
  process.stdout.write(`\r${Math.min(lines.length, from + 40)} / ${lines.length}`);
}
fs.writeFileSync(output, JSON.stringify(lines, null, 1));
console.log(`\nwrote ${output}`);
