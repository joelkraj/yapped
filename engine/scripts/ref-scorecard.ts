/**
 * How close a recorded auction is to the Shorts it is measured against, from its live log: the
 * numbers counted in fifteen Makeshift Project auctions (research/reference-scripts.md), beside this
 * game's.
 *
 *   npx tsx scripts/ref-scorecard.ts <live log .jsonl> [more logs ...] [--json]
 *
 * Their Shorts are edited and these games are not, so the time an item takes flatters them; the rest
 * (how a bid is said, how a thing is given up, who speaks after a sale) the edit does not change.
 */
import { median, readGame, share, wordsIn, type Board, type GameLog, type Line } from './game-log.js';

/** What the reference hosts do: each of two hosts, counted 2026-11-25 over 73 items, 156 bids, 33 give-ups, 41 sales. */
const THEIRS: Record<string, number | string> = {
  'words a line': 5,
  'lines of 3 words or fewer %': 33,
  'bids of 3 words or fewer %': 49,
  'bids said "I\'ll go" %': 39,
  'give-ups that are "take it/him" %': 90,
  'its openers at $1 %': 44,
  'items it speaks on before a bid %': 12,
  'bids an item': 3,
  price: 5,
  'a bid answered in ms': 1000,
  'turns after a sale': 2,
  'words after a sale': 15,
  'winner speaks first after a sale %': 88,
  'its questions a minute': 1.6,
  'its share of the talk %': 50,
  'words in its verdict': 6,
};

const NUMBER = /\b(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\b/i;
const near = (lines: Line[], who: Line['who'], t: number, within = 4) =>
  lines.filter((line) => line.who === who && Math.abs(line.t - t) <= within).sort((a, b) => Math.abs(a.t - t) - Math.abs(b.t - t))[0];

function score(game: GameLog): Record<string, number | string> {
  const cohost = game.lines.filter((line) => line.who === 'cohost');
  const creator = game.lines.filter((line) => line.who === 'creator');
  const counts = cohost.map((line) => wordsIn(line.text));
  // One entry per item: its boards from the reveal to the next reveal.
  const items = new Map<number, Board[]>();
  for (const board of game.boards) if (board.itemNumber) items.set(board.itemNumber, [...(items.get(board.itemNumber) ?? []), board]);
  const bidLines: Line[] = [];
  const giveUps: Line[] = [];
  const openers: number[] = [];
  const bidsAnItem: number[] = [];
  const prices: number[] = [];
  const answers: number[] = [];
  let spokeBefore = 0;
  let letThemOpen = 0;
  const afterTurns: number[] = [];
  const afterWords: number[] = [];
  let winnerFirst = 0;
  let salesWithTalk = 0;
  const numbers = [...items.keys()].sort((a, b) => a - b);
  for (const number of numbers) {
    const boards = items.get(number)!;
    const from = boards[0]!.t;
    const next = items.get(number + 1)?.[0]?.t ?? game.boards.find((board) => board.phase === 'finished')?.t ?? game.seconds;
    let last = '';
    let bids = 0;
    let theirs: number | null = null;
    let firstBidAt: number | null = null;
    let firstBy: string | null = null;
    for (const board of boards) {
      const bid = board.highBid ? `${board.highBid.by}${board.highBid.amount}` : '';
      if (bid && bid !== last) {
        bids += 1;
        last = bid;
        firstBidAt ??= board.t;
        firstBy ??= board.highBid!.by;
        if (board.highBid!.by === 'cohost') {
          const said = near(game.lines, 'cohost', board.t);
          if (said && NUMBER.test(said.text)) bidLines.push(said);
          if (bids === 1) openers.push(board.highBid!.amount);
          if (theirs !== null) answers.push(Math.round((board.t - theirs) * 1000));
          theirs = null;
        } else theirs = board.t;
      }
    }
    const sold = boards.find((board) => board.phase === 'sold' && board.lastResult);
    if (sold?.lastResult?.price) {
      // (A bid that ended the item at once, because the other could not answer it, is on the board only as the sale.)
      bidsAnItem.push(Math.max(1, bids));
      prices.push(sold.lastResult.price);
      // It gave the thing up: the line it said as the item went to the creator.
      if (sold.lastResult.winner === 'creator') {
        const said = game.lines.filter((line) => line.who === 'cohost' && line.t >= sold.t - 5 && line.t <= sold.t + 1.5).pop();
        if (said && !NUMBER.test(said.text.replace(/\bone\b/i, ''))) giveUps.push(said);
      }
      // What is said between the sale and the next thing being read.
      const tail = game.lines.filter((line) => line.who !== 'reader' && line.t > sold.t + 0.2 && line.t < next);
      const turns = tail.filter((line, i) => i === 0 || tail[i - 1]!.who !== line.who);
      afterTurns.push(turns.length);
      afterWords.push(tail.reduce((sum, line) => sum + wordsIn(line.text), 0));
      if (turns.length) {
        salesWithTalk += 1;
        if (turns[0]!.who === sold.lastResult.winner) winnerFirst += 1;
      }
    }
    if (firstBy === 'creator' && firstBidAt !== null) {
      letThemOpen += 1;
      if (game.lines.some((line) => line.who === 'cohost' && line.t >= from && line.t < firstBidAt! - 0.3)) spokeBefore += 1;
    }
  }
  const finished = game.boards.find((board) => board.phase === 'finished');
  const verdict = finished ? cohost.find((line) => line.t > finished.t) : undefined;
  const theirWords = creator.reduce((sum, line) => sum + wordsIn(line.text), 0);
  const itsWords = counts.reduce((sum, count) => sum + count, 0);
  const one = (value: number) => Math.round(value * 10) / 10;
  return {
    game: `${game.model}${game.real ? '' : ' (scripted)'}`,
    'words a line': median(counts),
    'lines of 3 words or fewer %': share(counts.filter((count) => count <= 3).length, counts.length),
    'bids of 3 words or fewer %': share(bidLines.filter((line) => wordsIn(line.text) <= 3).length, bidLines.length),
    'bids said "I\'ll go" %': share(bidLines.filter((line) => /\bi'?ll (?:go|bid)\b/i.test(line.text)).length, bidLines.length),
    'give-ups that are "take it/him" %': share(giveUps.filter((line) => /\b(?:take|have|keep) (?:it|him|her|them|that)\b/i.test(line.text)).length, giveUps.length),
    'its openers at $1 %': share(openers.filter((amount) => amount === 1).length, openers.length),
    'items it speaks on before a bid %': share(spokeBefore, letThemOpen),
    'bids an item': median(bidsAnItem),
    price: median(prices),
    'a bid answered in ms': median(answers),
    'turns after a sale': median(afterTurns),
    'words after a sale': median(afterWords),
    'winner speaks first after a sale %': share(winnerFirst, salesWithTalk),
    'its questions a minute': one(cohost.filter((line) => /\?/.test(line.text)).length / Math.max(0.1, game.seconds / 60)),
    'its share of the talk %': share(itsWords, itsWords + theirWords),
    'words in its verdict': verdict ? wordsIn(verdict.text) : '',
    '$ an hour': game.usage ? Math.round((game.usage.cost.usd / game.usage.sessionSec) * 3600 * 100) / 100 : '',
  };
}

const files = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));
const rows = [{ game: 'the reference Shorts', ...THEIRS, '$ an hour': '' }, ...files.map((file) => score(readGame(file)))];
if (process.argv.includes('--json')) console.log(JSON.stringify(rows, null, 1));
else {
  // One measure a row, one game a column: there are too many measures to read across.
  const table: Record<string, Record<string, number | string>> = {};
  for (const measure of Object.keys(rows[1] ?? rows[0]!).filter((key) => key !== 'game')) table[measure] = Object.fromEntries(rows.map((row, i) => [`${i ? i + '. ' : ''}${row.game}`, (row as Record<string, number | string>)[measure] ?? '']));
  console.table(table);
}
