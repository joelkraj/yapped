/**
 * Make the edit's sounds once, with a sound model, and keep them in the repository: a pop as a thing
 * comes up, a cash-register ring on a bid, a whoosh and a thud as it lands, and a light bed of music.
 * Makes real, billed calls. Sounds already made are kept: delete one to have it made again.
 *
 *   pnpm --filter @yapped/engine exec tsx scripts/make-sounds.ts
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { repoRoot } from '../src/config.js';
import { env } from '../src/env.js';

const dir = path.join(repoRoot, 'engine', 'assets', 'sounds');
const headers = { authorization: `Key ${env('FAL_KEY')}`, 'content-type': 'application/json' };
const jobs: { name: string; endpoint: string; body: Record<string, unknown> }[] = [
  { name: 'pop', endpoint: 'fal-ai/elevenlabs/sound-effects/v2', body: { text: 'A single short, bright cartoon pop, like a bubble popping, clean and dry, no reverb', duration_seconds: 0.6, prompt_influence: 0.6 } },
  { name: 'cash', endpoint: 'fal-ai/elevenlabs/sound-effects/v2', body: { text: 'Ka-ching: one bright, ringing metallic bell ding of an old cash register with a short jingle of coins, high pitched and sparkly, clean, no thud, no drawer slam', duration_seconds: 1, prompt_influence: 0.6 } },
  { name: 'whoosh', endpoint: 'fal-ai/elevenlabs/sound-effects/v2', body: { text: 'A fast airy whoosh ending in a soft heavy thud, as something is thrown down onto a tray, short and punchy', duration_seconds: 0.9, prompt_influence: 0.6 } },
  { name: 'music', endpoint: 'fal-ai/elevenlabs/music', body: { prompt: 'Light, upbeat, playful game-show background music for two friends bidding against each other: bouncy bass, plucky marimba and claps, steady mid tempo, cheerful and a little cheeky, no vocals, even level all the way through so it can sit quietly under talking and loop', music_length_ms: 90000, force_instrumental: true } },
];
await fsp.mkdir(dir, { recursive: true });
for (const job of jobs) {
  const out = path.join(dir, `${job.name}.mp3`);
  if (fs.existsSync(out)) continue;
  const res = await fetch(`https://fal.run/${job.endpoint}`, { method: 'POST', headers, body: JSON.stringify(job.body), signal: AbortSignal.timeout(300_000) });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  const url = JSON.stringify(body).match(/https:\/\/[^"]+\.(?:mp3|wav|ogg|m4a)[^"]*/)?.[0];
  if (!res.ok || !url) {
    console.log(`${job.name}: not made (${res.status} ${JSON.stringify(body).slice(0, 240)})`);
    continue;
  }
  await fsp.writeFile(out, Buffer.from(await (await fetch(url)).arrayBuffer()));
  console.log(`${job.name}: saved (${Math.round((await fsp.stat(out)).size / 1024)} KB)`);
}
