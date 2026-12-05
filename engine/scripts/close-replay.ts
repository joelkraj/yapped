/**
 * Replay the bids and the talk of recorded auctions through the close rules, and say for every standing
 * bid when each rule would have sold it and whether that would have cut off talk that was happening.
 *
 *   npx tsx scripts/close-replay.ts [projects dir] [--json out.json] [--rows]
 *
 * Offline: it reads each auction project's events/session.jsonl (the bids, the reader, the sales) and
 * events/words.json (every word of both voices on the session clock). No model, voice or transcription
 * is asked anything, and nothing is written but the optional JSON.
 *
 * The rules, each simulated a tenth of a second at a time on the same timeline:
 * - fixed 8/5: the game's own windows (8 s of quiet after a bid of the cohost's, 5 s after theirs);
 * - fixed 5/5: YAPPED_CLOSE_AFTER_ITS_BID_MS=5000, the switch shipped in 85e976b;
 * - flat 4: 4 s after any bid, the naive short close, to show what adaptive buys;
 * - adaptive: the live default since 2026-12-05, YAPPED_CLOSE_ADAPTIVE blank or on (close-window.ts: liveTalk and quietNeeded, the real functions, fed
 *   as near the live game's inputs as the recording allows: see below).
 *
 * What it models, and how roughly:
 * - Quiet is what Set.quietFor counts: no voice of either (words merged into lines with gaps under
 *   0.5 s), no reader, and no reply of the cohost's being made: a cohost line that began within 4 s of
 *   the end of the voice before it is taken to have been in the making from that end (floorBusy is true
 *   from when the reply is asked for).
 * - The line that keeps him company while he weighs the cohost's bid (the needle) is added where each
 *   rule would ask for it (NEEDLE_AFTER, or needleAfter of the window in force), as 2.5 s of the cohost's
 *   floor (about 1.2 s to make, 1.3 s to say), unless he makes a sound within 0.3 s of it being asked.
 * - His lines reach the game 0.6 s after their last word (the ears' final reading). The cohost's reach
 *   it at their last word, as socket.ts calls onCohostSaid once the line has been heard to its end, and
 *   a line of the cohost's that carried a bid of its own is not passed on at all (socket.ts skips
 *   onCohostSaid for a reply with a move in it): see itsLineAt.
 * - 'overlap' is him talking while the cohost's floor is taken: its voice or the reader's, or a reply
 *   of its being made, as Set.voicesSounding counts it.
 * - A real sale (a call, a pass, the cohost giving it up, or the window of the code of the day) ends the
 *   lot: a rule that has not sold by then is "after the real sale", and the timeline after that is not
 *   the one it would have had.
 * - The referee and ears holds and the pace setting are left out: both rules have them alike.
 */
import fs from 'node:fs';
import path from 'node:path';
import { projectsDir } from '../src/config.js';
import { ADAPTIVE_DEFAULTS, endsBidding, liveTalk, needleAfter, quietNeeded, type AdaptiveClose, type Live, type Said } from '../src/game/close-window.js';
import { asksForNext } from '../src/game/player.js';
import { readSpokenMove } from '../src/game/spoken.js';

interface Word {
  text: string;
  startSec: number;
  endSec: number;
  speaker: 'creator' | 'cohost';
}
interface Line {
  who: 'creator' | 'cohost' | 'reader';
  b: number;
  e: number;
  text: string;
}
interface Bid {
  t: number;
  by: 'creator' | 'cohost';
  amount: number;
}
interface Lot {
  item: string;
  bids: Bid[];
  sold: number | null;
  winner?: string;
}
interface Rule {
  name: string;
  /** The quiet (s) a bid needs now. */
  window: (o: { by: Bid['by']; bidAt: number; now: number; creator: Said | null; cohost: Said | null; overlapAt: number }) => number;
  /** When (s of idle) the needle is asked for, for a window. */
  needle: (window: number) => number;
}

const fixed = (its: number, other: number): Rule['window'] => (o) => (o.by === 'cohost' ? its : other);
const adaptiveRule = (a: AdaptiveClose): Rule['window'] => (o) =>
  quietNeeded(
    liveTalk({ now: o.now * 1000, bidAt: o.bidAt * 1000, by: o.by, creator: o.creator && { text: o.creator.text, at: o.creator.at * 1000 }, cohost: o.cohost && { text: o.cohost.text, at: o.cohost.at * 1000 }, overlapAt: o.overlapAt * 1000 }),
    a,
  ) / 1000;

export const RULES: Rule[] = [
  { name: 'fixed 8/5', window: fixed(8, 5), needle: () => 5 },
  { name: 'fixed 5/5', window: fixed(5, 5), needle: (w) => needleAfter(w * 1000) / 1000 },
  { name: 'flat 4', window: fixed(4, 4), needle: (w) => needleAfter(w * 1000) / 1000 },
  { name: 'adaptive', window: adaptiveRule(ADAPTIVE_DEFAULTS), needle: (w) => needleAfter(w * 1000) / 1000 },
];

let NEEDLE_SPAN = 2.5;
const REPLY_MAKING_WITHIN = 4;
const EARS_FINAL = 0.6;

export function linesOf(words: Word[], readerSpans: [number, number][]): Line[] {
  const lines: Line[] = [];
  const isReader = (w: Word) => w.speaker === 'cohost' && readerSpans.some(([b, e]) => w.startSec >= b - 0.2 && w.startSec <= e + 0.2);
  for (const w of [...words].sort((a, b) => a.startSec - b.startSec)) {
    const who: Line['who'] = w.speaker === 'creator' ? 'creator' : isReader(w) ? 'reader' : 'cohost';
    const last = [...lines].reverse().find((line) => line.who === who);
    if (last && last === lines.at(-1) && w.startSec - last.e <= 0.5) {
      last.e = Math.max(last.e, w.endSec);
      last.text += ` ${w.text}`;
    } else lines.push({ who, b: w.startSec, e: w.endSec, text: w.text });
  }
  return lines;
}

/**
 * The cohost's last line as the game has it at `t`: one heard to its end by then, stamped at that end,
 * and not one that carried a bid of its own (a bid of the cohost's from just before its first word to
 * 1.5 s after its last), which the live game never passes to onCohostSaid.
 */
export function itsLineAt(lines: Line[], bids: Bid[], t: number): Said | null {
  const moved = (line: Line) => bids.some((bid) => bid.by === 'cohost' && bid.t >= line.b - 0.5 && bid.t <= line.e + 1.5);
  const its = lines.filter((line) => line.who === 'cohost' && line.e <= t && !moved(line)).at(-1);
  return its ? { text: its.text, at: its.e } : null;
}

/** Spans when the floor was taken (a voice, or the cohost's reply being made), sorted; `cohostOnly` leaves his voice out. */
function busySpans(lines: Line[], cohostOnly = false): [number, number][] {
  const spans: [number, number][] = lines.filter((line) => !cohostOnly || line.who !== 'creator').map((line) => [line.b, line.e]);
  for (const line of lines) {
    if (line.who !== 'cohost') continue;
    const before = lines.filter((other) => other !== line && other.e <= line.b + 0.05).reduce((latest, other) => Math.max(latest, other.e), -Infinity);
    if (line.b - before > 0 && line.b - before <= REPLY_MAKING_WITHIN) spans.push([before, line.b]);
  }
  return spans.sort((a, b) => a[0] - b[0]);
}

const quietAt = (spans: [number, number][], t: number) => {
  let last = -Infinity;
  for (const [b, e] of spans) {
    if (b > t) break;
    if (e > t) return 0;
    last = Math.max(last, e);
  }
  return t - last;
};

export interface Outcome {
  /** When this rule sold the lot (s on the session clock), or null where the real sale came first. */
  at: number | null;
  /** A later bid of the lot that this rule's sale would have lost. */
  cutBid?: { t: number; by: string; amount: number };
  /** Talk about the lot, before the real sale, that began after this rule's sale. */
  cutTalk?: { t: number; who: string; text: string };
  needles: number;
}

/** One rule over one lot: the first standing bid it would have sold, and what that sale would have cut off. */
export function playLot(rule: Rule, lot: Lot, lines: Line[], end: number): Outcome {
  const spans = busySpans(lines);
  const itsFloor = busySpans(lines, true);
  let needles = 0;
  for (let i = 0; i < lot.bids.length; i++) {
    const bid = lot.bids[i]!;
    const next = lot.bids[i + 1];
    const until = next ? next.t : (lot.sold ?? end);
    const extra: [number, number][] = [];
    let needled = false;
    let overlapAt = 0;
    for (let t = bid.t + 0.1; t < until; t = Math.round((t + 0.1) * 10) / 10) {
      const all = extra.length ? [...spans, ...extra].sort((a, b) => a[0] - b[0]) : spans;
      const quiet = quietAt(all, t);
      const idle = Math.min(quiet, t - bid.t);
      const heard = lines.filter((line) => line.who === 'creator' && line.e + EARS_FINAL <= t).at(-1);
      const creator = heard ? { text: heard.text, at: heard.e + EARS_FINAL } : null;
      const cohost = itsLineAt(lines, lot.bids, t);
      if (lines.some((a) => a.who === 'creator' && a.b <= t && a.e >= t) && (quietAt(itsFloor, t) === 0 || extra.some(([b, e]) => b <= t && e > t))) overlapAt = t;
      const window = rule.window({ by: bid.by, bidAt: bid.t, now: t, creator, cohost, overlapAt });
      if (idle >= window) {
        const out: Outcome = { at: t, needles };
        if (next) out.cutBid = { t: next.t, by: next.by, amount: next.amount };
        else {
          const talk = lines.find((line) => line.who !== 'reader' && line.b > t && line.b < until);
          if (talk) out.cutTalk = { t: talk.b, who: talk.who, text: talk.text.slice(0, 60) };
        }
        return out;
      }
      const creatorQuiet = t - Math.max(-Infinity, ...lines.filter((line) => line.who === 'creator' && line.b <= t).map((line) => Math.min(line.e, t)));
      if (NEEDLE_SPAN > 0 && !needled && bid.by === 'cohost' && idle >= rule.needle(window) && creatorQuiet >= 1.5) {
        needled = true;
        // (Dropped unsent when he makes a sound before it leaves.)
        if (!lines.some((line) => line.who === 'creator' && line.b > t && line.b < t + 0.3)) {
          extra.push([t, t + NEEDLE_SPAN]);
          needles++;
        }
      }
    }
  }
  return { at: null, needles };
}

/**
 * Every silence of 2.5 s or more under a standing bid that more talk about the lot came after (before the
 * next bid or the real sale), with no needle added: how long it ran, who spoke next, whether what came
 * next was a bid, and why the adaptive close would have called the talk live when it began. A rule whose
 * window is shorter than such a silence would have sold over that talk.
 */
export interface Silence {
  from: number;
  ms: number;
  by: Bid['by'];
  next: { who: string; text: string; bid: boolean };
  live: string | null;
}
export function silencesOf(lot: Lot, lines: Line[], end: number): Silence[] {
  const spans = busySpans(lines);
  const itsFloor = busySpans(lines, true);
  const out: Silence[] = [];
  lot.bids.forEach((bid, i) => {
    const next = lot.bids[i + 1];
    const until = next ? next.t : (lot.sold ?? end);
    let from = -1;
    for (let t = bid.t + 0.1; t < until; t = Math.round((t + 0.1) * 10) / 10) {
      const quiet = Math.min(quietAt(spans, t), t - bid.t);
      if (quiet > 0 && from < 0) from = t - quiet;
      if (quiet === 0 && from >= 0) {
        const len = t - from;
        const talk = lines.find((line) => line.who !== 'reader' && line.b >= t - 0.15 && line.b <= t + 0.15) ?? lines.find((line) => line.who !== 'reader' && line.b >= t - 0.15);
        if (len >= 2.5 && talk && talk.b < until) {
          const heard = lines.filter((line) => line.who === 'creator' && line.e + EARS_FINAL <= from + 0.1).at(-1);
          const its = itsLineAt(lines, lot.bids, from + 0.1);
          // (The last moment since the bid he talked while the cohost's floor was taken, as playLot reckons it.)
          let overlapAt = 0;
          for (const his of lines.filter((line) => line.who === 'creator' && line.e > bid.t && line.b < from))
            for (const [fb, fe] of itsFloor) if (fb < Math.min(his.e, from) && fe > Math.max(his.b, bid.t)) overlapAt = Math.max(overlapAt, Math.min(his.e, fe, from));
          const live = liveTalk({ now: (from + 0.1) * 1000, bidAt: bid.t * 1000, by: bid.by, creator: heard ? { text: heard.text, at: (heard.e + EARS_FINAL) * 1000 } : null, cohost: its ? { text: its.text, at: its.at * 1000 } : null, overlapAt: overlapAt * 1000 });
          out.push({ from, ms: Math.round(len * 1000), by: bid.by, next: { who: talk.who, text: talk.text.slice(0, 50), bid: !!next && next.t - talk.b < 3 && next.t >= talk.b - 0.5 }, live });
        }
        from = -1;
      }
    }
  });
  return out;
}

export function lotsOf(events: Record<string, unknown>[]): Lot[] {
  const lots: Lot[] = [];
  let lot: Lot | null = null;
  for (const e of events) {
    if (e.type !== 'game' || e.format !== 'blind-auction') continue;
    const t = e.t as number;
    const high = e.highBid as { by: Bid['by']; amount: number } | null;
    if (e.phase === 'bidding' && e.item && (!lot || lot.item !== e.item || lot.sold !== null)) {
      if (!lot || lot.item !== e.item) {
        lot = { item: e.item as string, bids: [], sold: null };
        lots.push(lot);
      }
    }
    if (!lot) continue;
    if (e.phase === 'bidding' && high && e.item === lot.item) {
      const last = lot.bids.at(-1);
      if (!last || last.by !== high.by || last.amount !== high.amount) lot.bids.push({ t, by: high.by, amount: high.amount });
    } else if (e.phase === 'sold' && lot.sold === null) {
      lot.sold = t;
      const result = e.lastResult as { winner?: string } | null;
      if (result?.winner) lot.winner = result.winner;
    }
  }
  return lots.filter((one) => one.bids.length > 0);
}

/**
 * What ended the lot in the session: his word (a pass, "sold", a call for the next one), the cohost's
 * (giving it up), a bid nobody could answer (sold at once), or the clock.
 */
const CONCEDES = /\b(?:damn(?: it)?|dammit|god ?-?dang|dang it|fine|whatever|i pass|pass)\b/i;

export function causeOf(lot: Lot, lines: Line[]): 'his word' | 'its word' | 'at once' | 'clock' | 'unsold' {
  if (lot.sold === null) return 'unsold';
  const sold = lot.sold;
  const last = lot.bids.at(-1)!;
  const lets = (text: string) => readSpokenMove(text)?.kind === 'let-go' || /\b(?:take it|it'?s yours|all yours|have it|you can have)\b/i.test(text);
  if (lines.some((line) => line.who === 'creator' && line.e >= sold - 3 && line.b <= sold + 0.3 && (lets(line.text) || CONCEDES.test(line.text) || !!endsBidding(line.text, 10_000) || asksForNext(line.text, { plain: true })))) return 'his word';
  if (lines.some((line) => line.who === 'cohost' && line.b >= sold - 3 && line.b <= sold + 1 && lets(line.text))) return 'its word';
  if (sold - last.t < 1) return 'at once';
  return 'clock';
}

/**
 * The same rule over the same lot with nobody ending it: the talk after the real sale is left out and the
 * room stays quiet from there, so the rule sells at its own window. What that window costs in dead air
 * where nothing ends a lot but the clock, and so what one rule saves on another (the last line of the output).
 */
export function playOpen(rule: Rule, lot: Lot, lines: Line[]): Outcome | null {
  if (lot.sold === null) return null;
  const sold = lot.sold;
  return playLot(rule, { ...lot, sold: null }, lines.filter((line) => line.b < sold), sold + 40);
}

export function replayProject(dir: string) {
  const events = fs
    .readFileSync(path.join(dir, 'events', 'session.jsonl'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  const words = JSON.parse(fs.readFileSync(path.join(dir, 'events', 'words.json'), 'utf8')) as Word[];
  const readerSpans = events.filter((e) => e.type === 'reader-line').map((e) => [e.t as number, (e.t as number) + ((e.durationSec as number) ?? 2)] as [number, number]);
  const lines = linesOf(words, readerSpans);
  const end = Math.max(...events.map((e) => (e.t as number) ?? 0));
  return lotsOf(events).map((lot) => ({
    lot,
    cause: causeOf(lot, lines),
    silences: silencesOf(lot, lines, end),
    outcomes: Object.fromEntries(RULES.map((rule) => [rule.name, playLot(rule, lot, lines, end)])) as Record<string, Outcome>,
    open: Object.fromEntries(RULES.map((rule) => [rule.name, playOpen(rule, lot, lines)])) as Record<string, Outcome | null>,
  }));
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--no-needle')) NEEDLE_SPAN = 0;
  const flag = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const root = args.find((one, i) => !one.startsWith('--') && !(i > 0 && args[i - 1]!.startsWith('--'))) ?? projectsDir;
  const projects = fs
    .readdirSync(root)
    .filter((name) => /^\d{4}-\d\d-\d\d-/.test(name))
    .map((name) => path.join(root, name))
    .filter((dir) => fs.existsSync(path.join(dir, 'events', 'session.jsonl')) && fs.existsSync(path.join(dir, 'events', 'words.json')))
    .filter((dir) => fs.readFileSync(path.join(dir, 'events', 'session.jsonl'), 'utf8').includes('"format":"blind-auction"'));
  const rows: Record<string, unknown>[] = [];
  const causes: Record<string, number> = {};
  const allSilences: (Silence & { project: string; item: string })[] = [];
  const totals = Object.fromEntries(RULES.map((rule) => [rule.name, { lots: 0, soldBeforeReal: 0, cutBid: 0, cutTalk: 0, clean: 0, soonerBy: [] as number[], needles: 0 }]));
  /** Per lot nobody ends: seconds the adaptive close sells before fixed 8/5, where neither cuts a bid or talk. */
  const saved: { s: number; by: Bid['by']; cause: string }[] = [];
  let openCut = 0;
  /** The lots the adaptive close cut, played open, and what it cut: named, not only counted. */
  const openCuts: string[] = [];
  for (const dir of projects) {
    for (const { lot, cause, silences, outcomes, open } of replayProject(dir)) {
      const [was, now] = [open['fixed 8/5'], open.adaptive];
      if (was && now) {
        if (now.cutBid || now.cutTalk) {
          openCut++;
          const what = now.cutBid ? `bid ${now.cutBid.by} $${now.cutBid.amount} @${now.cutBid.t.toFixed(1)}` : `talk ${now.cutTalk!.who} "${now.cutTalk!.text}" @${now.cutTalk!.t.toFixed(1)}`;
          openCuts.push(`${path.basename(dir)} / ${lot.item}: sold @${now.at?.toFixed(1)}, cut ${what}; fixed 8/5 ${was.at === null ? 'after it' : `@${was.at.toFixed(1)}${was.cutBid || was.cutTalk ? ', cut too' : ''}`}`);
        }
        else if (was.at !== null && now.at !== null && !was.cutBid && !was.cutTalk) saved.push({ s: Math.round((was.at - now.at) * 10) / 10, by: lot.bids.at(-1)!.by, cause });
      }
      for (const one of silences) allSilences.push({ project: path.basename(dir), item: lot.item, ...one });
      const last = lot.bids.at(-1)!;
      causes[cause] = (causes[cause] ?? 0) + 1;
      const row: Record<string, unknown> = { project: path.basename(dir), item: lot.item, cause, bids: lot.bids.length, last: `${last.by} $${last.amount}`, lastBidAt: last.t, realSold: lot.sold };
      for (const rule of RULES) {
        const out = outcomes[rule.name]!;
        const total = totals[rule.name]!;
        total.lots++;
        total.needles += out.needles;
        row[rule.name] = out.at === null ? 'after real' : out.cutBid ? `CUT BID ${out.cutBid.by} $${out.cutBid.amount} @${out.cutBid.t.toFixed(1)} (sold @${out.at.toFixed(1)})` : out.cutTalk ? `cut talk @${out.at.toFixed(1)}: ${out.cutTalk.who} "${out.cutTalk.text}" @${out.cutTalk.t.toFixed(1)}` : `clean @${out.at.toFixed(1)}`;
        if (out.at !== null) {
          total.soldBeforeReal++;
          if (out.cutBid) total.cutBid++;
          else if (out.cutTalk) total.cutTalk++;
          else {
            total.clean++;
            if (lot.sold !== null) total.soonerBy.push(lot.sold - out.at);
          }
        }
      }
      rows.push(row);
    }
  }
  if (args.includes('--rows')) for (const row of rows) console.log(JSON.stringify(row));
  console.log(`${projects.length} auction projects, ${rows.length} lots; ended by ${JSON.stringify(causes)}${NEEDLE_SPAN ? '' : '; no needle added'}`);
  for (const rule of RULES) {
    const total = totals[rule.name]!;
    const sooner = total.soonerBy.sort((a, b) => a - b);
    const median = sooner.length ? sooner[Math.floor(sooner.length / 2)]!.toFixed(1) : '-';
    console.log(
      `${rule.name.padEnd(10)} sold before the real sale ${total.soldBeforeReal}/${total.lots}: lost a later bid ${total.cutBid}, cut talk ${total.cutTalk}, clean ${total.clean} (median ${median} s sooner than real); needles asked ${total.needles}`,
    );
  }
  // The silences, uncensored by the real sales: how many each rule's window was shorter than.
  console.log(`${allSilences.length} silences of 2.5 s or more under a standing bid that more talk came after (${allSilences.filter((one) => one.next.bid).length} ended in a bid)`);
  for (const rule of RULES) {
    const over = allSilences.filter((one) => (rule.name === 'adaptive' ? one.ms >= quietNeeded(one.live as Live, ADAPTIVE_DEFAULTS) : one.ms / 1000 >= rule.window({ by: one.by, bidAt: 0, now: 0, creator: null, cohost: null, overlapAt: 0 })));
    console.log(`${rule.name.padEnd(10)} window shorter than ${over.length} of them (${over.filter((one) => one.next.bid).length} before a bid)`);
  }
  // Time saved: each lot played again with nobody ending it (the talk after its real sale left out).
  const sum = (list: { s: number }[]) => list.reduce((total, one) => total + one.s, 0);
  const med = (list: { s: number }[]) => (list.length ? [...list].sort((a, b) => a.s - b.s)[Math.floor(list.length / 2)]!.s.toFixed(1) : '-');
  const clock = saved.filter((one) => one.cause === 'clock');
  console.log(
    `adaptive against fixed 8/5 with nobody ending the lot: ${saved.length} lots comparable, adaptive cut a bid or talk in ${openCut}; sooner by ${sum(saved).toFixed(1)} s in all (median ${med(saved)} s; ` +
      `${med(saved.filter((one) => one.by === 'cohost'))} s on the cohost's bid, ${med(saved.filter((one) => one.by === 'creator'))} s on his); in the ${clock.length} lots the clock ended: ${sum(clock).toFixed(1)} s (median ${med(clock)} s)`,
  );
  for (const cut of openCuts) console.log(`  adaptive cut, played open: ${cut}`);
  if (args.includes('--silences')) for (const one of allSilences.sort((a, b) => b.ms - a.ms)) console.log(JSON.stringify(one));
  const json = flag('--json');
  if (json) fs.writeFileSync(json, JSON.stringify({ totals, rows, silences: allSilences }, null, 1));
}

if (process.argv[1] && path.resolve(process.argv[1]).endsWith('close-replay.ts')) main();
