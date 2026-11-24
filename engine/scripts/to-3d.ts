/**
 * One picture in, a 3D model out, from an image-to-3D model on fal: a trial of whether the cohost's
 * flat art can become a model that could sit in a 3D studio. Makes one real, billed call.
 *
 *   pnpm --filter @yapped/engine exec tsx scripts/to-3d.ts <picture> <out.glb> [endpoint]
 */
import fsp from 'node:fs/promises';
import { env } from '../src/env.js';

const [picture, out, endpoint = 'fal-ai/trellis-2'] = process.argv.slice(2);
if (!picture || !out) {
  console.error('usage: to-3d <picture> <out.glb> [endpoint]');
  process.exit(1);
}
const headers = { authorization: `Key ${env('FAL_KEY')}`, 'content-type': 'application/json' };
const image = await fsp.readFile(picture);
const uri = `data:image/png;base64,${image.toString('base64')}`;
const submit = await fetch(`https://queue.fal.run/${endpoint}`, { method: 'POST', headers, body: JSON.stringify({ image_url: uri, input_image_url: uri }) });
const queued = (await submit.json().catch(() => ({}))) as { status_url?: string; response_url?: string; detail?: unknown };
if (!submit.ok || !queued.status_url || !queued.response_url) throw new Error(`not taken (${submit.status} ${JSON.stringify(queued.detail ?? queued).slice(0, 300)})`);
for (let waited = 0; ; waited += 4) {
  await new Promise((r) => setTimeout(r, 4000));
  const status = (await (await fetch(queued.status_url, { headers })).json().catch(() => ({}))) as { status?: string };
  if (status.status === 'COMPLETED') break;
  if (status.status !== 'IN_QUEUE' && status.status !== 'IN_PROGRESS') throw new Error(`stopped (${status.status})`);
  if (waited > 480) throw new Error('took too long');
}
const result = (await (await fetch(queued.response_url, { headers })).json()) as Record<string, unknown>;
const urls = JSON.stringify(result).match(/https:\/\/[^"]+\.(?:glb|obj|zip)[^"]*/g) ?? [];
console.log('result keys:', Object.keys(result).join(', '), '| files:', urls.length);
const glb = urls.find((url) => /\.glb/.test(url)) ?? urls[0];
if (!glb) throw new Error(`no model in the result: ${JSON.stringify(result).slice(0, 400)}`);
await fsp.writeFile(out, Buffer.from(await (await fetch(glb)).arrayBuffer()));
console.log(`saved ${out} (${Math.round((await fsp.stat(out)).size / 1024)} KB)`);
