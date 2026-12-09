/**
 * Gather a day's free raw material for the stream and for this week's games, and say what each source gave.
 *
 *   pnpm --filter @yapped/engine topics                    # today
 *   pnpm --filter @yapped/engine topics --day 2026-12-10   # for another day (the night before, for tomorrow)
 *   pnpm --filter @yapped/engine topics --dry              # say what would be read; read and write nothing
 *
 * It reads the sources listed in config/stream-sources.json (public feeds, and the YouTube Data API on
 * its free quota when there is a YOUTUBE_API_KEY) and writes projects/_stream/topics/<day>.json. It costs
 * no money, asks no model and posts nothing. A source that is down is a line saying why; the file is
 * written all the same.
 */
import { gather, isDay, loadSources, localDay, topicsFile } from '../src/stream/candidates.js';
import { youtubeKey } from '../src/stream/sources/youtube-api.js';

function arg(name: string): string | undefined {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? process.argv[at + 1] : undefined;
}

const day = arg('day') ?? localDay(Date.now());
// (A day the calendar has: "2026-13-45" is shaped like one and would name a file for a day that never comes.)
if (!isDay(day)) {
  console.error(`"${day}" is not a day. Write it like 2026-12-10.`);
  process.exit(1);
}

const config = await loadSources();
if (config.problem) console.log(config.problem);

if (process.argv.includes('--dry')) {
  const list = (names: string[]) => (names.length ? names.join(', ') : 'none listed');
  console.log(`For ${day}, this would read:`);
  console.log(`  trending searches in ${config.trendsGeo} (Google Trends)`);
  console.log(`  ${config.feeds.length} feeds: ${list(config.feeds.map((feed) => feed.name))}`);
  console.log(`  ${config.youtubeChannels.length} YouTube channels: ${list(config.youtubeChannels.map((channel) => channel.name || channel.id))}`);
  console.log(`  Hacker News: ${config.hackerNews ? 'yes' : 'turned off'}`);
  console.log(`  Bluesky: ${list([...config.bluesky.handles.map((handle) => `@${handle}`), ...config.bluesky.queries.map((query) => `"${query}"`)])}`);
  // (Whether there is a key, never the key.)
  console.log(`  YouTube lengths, embedding and most popular: ${youtubeKey() ? `yes, with the YOUTUBE_API_KEY in .env (quota only${config.youtubeSearch ? ', and a search for the top three topics' : ''})` : 'no, there is no YOUTUBE_API_KEY in .env'}`);
  console.log(`and write ${topicsFile(day)}`);
  console.log('0 sources read (dry run)');
  process.exit(0);
}

const file = await gather(config, { day });
const read = file.sources.filter((source) => source.state !== 'unavailable').length;
console.log(`${read} sources read for ${day}`);
for (const source of file.sources) {
  // (The list itself and the topics on file give no candidates of their own, so they have no count.)
  const count = ['config', 'kept-topics'].includes(source.name) ? '' : String(file.candidates.filter((c) => c.origin.from === source.name).length);
  console.log(`  ${source.name.padEnd(12)} ${source.state.padEnd(11)} ${count.padStart(4)}  ${source.detail}`);
}
console.log(`${file.candidates.length} things to choose from, in ${file.groups.length} topics.`);
for (const group of file.groups.slice(0, 12)) console.log(`  ${group.topic}: ${group.what || '(no headline)'} [${group.ids.length}]`);
console.log(`Written to ${topicsFile(day)}`);
