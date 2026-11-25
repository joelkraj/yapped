/**
 * Time the chain cohost (Claude writes, ElevenLabs speaks) on a few turns, with nobody at the microphone.
 *
 *   npx tsx --env-file=<the .env with the keys> scripts/chain-probe.ts [sonnet|haiku] [out.pcm]
 *
 * With YAPPED_CHAIN_VOICE=silent nothing is asked of ElevenLabs: each line is silence of the length
 * its words would take, so only the writer is paid for and the times are the writer's.
 */
import fs from 'node:fs';
import { getPersona } from '../src/cohost/persona.js';
import { openChainCohost, type ChainWriter } from '../src/live/chain-voice.js';

const writer = (['haiku', 'sol'].includes(process.argv[2] ?? '') ? process.argv[2] : 'sonnet') as ChainWriter;
const out = process.argv[3];
const persona = await getPersona('gremlin');
const setup = 'Tonight: Build your doomsday bunker. Each of you has $20 to buy 4 things. You bid by saying a number, and give a thing up by saying so.';
const sound: Buffer[] = [];
let askedAt = 0;
let text = '';
let done: (() => void) | null = null;
const rows: { said: string; firstSoundMs: number; reply: string; usd: number }[] = [];
let row: (typeof rows)[number] | null = null;
let usd = 0;
const cohost = openChainCohost(writer, persona, setup, {
  onEvent: (event) => {
    if (event.type === 'cohost-start' && row) row.firstSoundMs = Date.now() - askedAt;
    else if (event.type === 'cohost-text') text += event.delta;
    else if (event.type === 'cohost-done') done?.();
    else if (event.type === 'error') {
      console.log('ERROR', event.message);
      done?.();
    }
  },
  onAudio: (pcm) => sound.push(pcm),
  onTrace: (what) => console.log('  trace:', what),
  onUsage: (usage) => {
    const chain = usage.chain as { usd?: number; chars?: number; cache_read_input_tokens?: number; input_tokens?: number; cache_creation_input_tokens?: number } | undefined;
    if (chain?.usd) usd += chain.usd;
    if (chain?.chars) usd += (chain.chars * 40) / 1e6;
    if (chain?.usd !== undefined) console.log(`  read ${chain.input_tokens} new, ${chain.cache_creation_input_tokens ?? 0} written to the cache, ${chain.cache_read_input_tokens ?? 0} from it`);
  },
}, { instantPlayback: true, game: 'blind-auction', ...(process.env.PROBE_TOOLS === '1' ? { tools: [{ name: 'keep_it', description: 'Keep the item that is yours to decide.', parameters: { type: 'object', properties: {}, additionalProperties: false } }, { name: 'give_it', description: 'Give the item that is yours to decide to the creator.', parameters: { type: 'object', properties: {}, additionalProperties: false } }] } : {}) });

const turn = (said: string, act: () => void) =>
  new Promise<void>((resolve) => {
    row = { said, firstSoundMs: 0, reply: '', usd: 0 };
    text = '';
    const before = usd;
    askedAt = Date.now();
    done = () => {
      row!.reply = text.trim();
      row!.usd = Math.round((usd - before) * 100000) / 100000;
      rows.push(row!);
      done = null;
      setTimeout(resolve, 300);
    };
    act();
  });

await new Promise((resolve) => setTimeout(resolve, 50));
await turn('(cue) open with trash talk', () => cohost.note('Open with one short line of trash talk aimed at the creator, eight words or fewer, about how easy this is going to be for you. Size: three to six words.', true));
await turn('(cue) a generator is up', () => cohost.note('The reader just put the next item on the block: A generator (Power, as long as the fuel lasts.). For your eyes only: you have $20 left. You want this one badly. Get in first. Open at $3: say the number and, in the same breath, why you want it, in six words or fewer.', true));
await turn('Why do you want this?', () => cohost.heard!('Why do you want this?'));
await turn('Six dollars.', () => {
  cohost.note("The creator's bid of $6 on A generator is now the high bid. For your eyes only: you have $20 left. Answer at once, one of two ways. Go to $7: the bare number. Or give it up in a few words of your own.", false, 0, 'bid');
  cohost.heard!('Oh yeah, you run on power. You are a machine, so I guess you would need it. Six dollars.');
});
await turn("Oh my god, I don't know why I took Wi-Fi instead of water. I'm such an idiot.", () => cohost.heard!("Oh my god, I don't know why I took Wi-Fi instead of water. I'm such an idiot."));
await turn('No, that is my son in the background.', () => cohost.heard!('No, that is my son in the background. He wants to know who you are.'));
cohost.close();
console.table(rows.map((r) => ({ said: r.said.slice(0, 40), firstSoundMs: r.firstSoundMs, reply: r.reply.slice(0, 90), usd: r.usd })));
const ms = rows.map((r) => r.firstSoundMs).filter(Boolean).sort((a, b) => a - b);
console.log(writer, 'first sound: median', ms[ms.length >> 1], 'min', ms[0], 'max', ms.at(-1), '| total $', usd.toFixed(4));
if (out) fs.writeFileSync(out, Buffer.concat(sound));
process.exit(0);
