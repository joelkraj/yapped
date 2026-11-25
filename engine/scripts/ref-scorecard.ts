/**
 * How close a recorded auction is to the Shorts it is measured against, from its live log: the same
 * few numbers taken from fifteen Makeshift Project auctions (research/live-conversation.md and
 * research/chemistry.md), side by side with this game's.
 *
 *   npx tsx scripts/ref-scorecard.ts <live log .jsonl> [more logs ...]
 *
 * Their Shorts are edited and these games are not, so the time an item takes flatters them; the rest
 * (how long a line is, how a bid is answered, who is talking) the edit does not change.
 */
import fs from 'node:fs';

/** What the reference hosts do. Words and bids from their labelled transcripts; questions from the chemistry study. */
const THEIRS = { words: 5, tiny: 33, bidsAnItem: 2, price: 5, bidAnswerMs: 700, questionsAMin: 3.3, share: 50 };

const median = (list: number[]) => [...list].sort((a, b) => a - b)[list.length >> 1] ?? 0;
type Event = Record<string, any>;

const rows: Record<string, string | number>[] = [];
for (const file of process.argv.slice(2)) {
  const events = fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .flatMap((line): Event[] => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });
  const model = events.find((event) => event.type === 'model')?.model ?? '?';
  const said = events.filter((event) => event.type === 'cohost-said').map((event) => String(event.text));
  const words = said.map((line) => line.split(/\s+/).filter(Boolean).length);
  const seconds = events.at(-1)?.t ?? 1;
  const usage = events.filter((event) => event.type === 'usage').pop();
  // Each item: how many bids it took and what it went for.
  const items = new Map<number, { bids: number; last: string; price: number | null }>();
  for (const event of events.filter((one) => one.type === 'game' && one.itemNumber)) {
    const item = items.get(event.itemNumber) ?? { bids: 0, last: '', price: null };
    const bid = event.highBid ? `${event.highBid.by}${event.highBid.amount}` : '';
    if (bid && bid !== item.last) {
      item.bids += 1;
      item.last = bid;
    }
    if (event.phase === 'sold' && event.lastResult && item.price === null) item.price = event.lastResult.price;
    items.set(event.itemNumber, item);
  }
  const fought = [...items.values()].filter((item) => item.price);
  // How long the cohost took to answer a bid of the creator's with a bid of its own: the board going
  // from their number to a higher one of its.
  const answers: number[] = [];
  let theirs: { t: number } | null = null;
  for (const event of events.filter((one) => one.type === 'game')) {
    if (event.highBid?.by === 'creator') theirs ??= { t: event.t };
    else if (event.highBid?.by === 'cohost' && theirs) {
      answers.push(Math.round((event.t - theirs.t) * 1000));
      theirs = null;
    } else if (!event.highBid) theirs = null;
  }
  const quick = events.filter((event) => event.type === 'trace' && /at once with/.test(event.what)).length;
  rows.push({
    game: model,
    'words a line': median(words),
    '3 words or fewer %': Math.round((words.filter((count) => count <= 3).length / Math.max(1, words.length)) * 100),
    'bids an item': Math.round((fought.reduce((sum, item) => sum + item.bids, 0) / Math.max(1, fought.length)) * 10) / 10,
    price: median(fought.map((item) => item.price ?? 0)),
    'bid answered in ms': median(answers),
    'answered with no writer': quick,
    'questions a min': Math.round((said.filter((line) => /\?/.test(line)).length / (seconds / 60)) * 10) / 10,
    'talking %': usage ? Math.round((usage.spokeSec / usage.sessionSec) * 100) : '',
    '$ an hour': usage ? Math.round((usage.cost.usd / usage.sessionSec) * 3600 * 100) / 100 : '',
  });
}
rows.unshift({ game: 'the reference Shorts', 'words a line': THEIRS.words, '3 words or fewer %': THEIRS.tiny, 'bids an item': THEIRS.bidsAnItem, price: THEIRS.price, 'bid answered in ms': THEIRS.bidAnswerMs, 'answered with no writer': '', 'questions a min': THEIRS.questionsAMin, 'talking %': THEIRS.share, '$ an hour': '' });
console.table(rows);
