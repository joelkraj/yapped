/**
 * Write one game by hand: `write-deck.ts <format> "<theme>" [--trend "<topic words>"] [--secret]`.
 * With --trend the writer is told about that topic of this week, as the planner would tell it.
 */
import type { GameFormat } from '@yapped/shared';
import { writeDeck } from '../src/game/deck-writer.js';
import { currentTrends, trendFor, trendNotes } from '../src/trends.js';

const [format, theme, ...rest] = process.argv.slice(2);
if (!format || !theme) throw new Error('usage: write-deck.ts <format> "<theme>" [--trend "<topic>"] [--secret]');
const named = rest.includes('--trend') ? rest[rest.indexOf('--trend') + 1] : undefined;
const trend = named ? trendFor((await currentTrends()).trends, named) : undefined;
if (named && !trend) throw new Error(`no topic on file like "${named}"`);
const deck = await writeDeck({ format: format as GameFormat, theme, secret: rest.includes('--secret'), notes: trend ? trendNotes(trend) : undefined });
console.log(`${deck.id}: ${deck.title}${trend ? ` (rides: ${trend.topic})` : ''}`);
