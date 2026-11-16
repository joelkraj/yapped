/**
 * Paint art for the cohost with Gemini's image model, using its own avatar as the style reference.
 *
 *   pnpm make-art <out.png> "<prompt>" [--ref file.png ...] [--aspect 9:16] [--model gemini-3-pro-image]
 */
import '../src/env.js';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { geminiKey } from '../src/live/gemini-live.js';

const args = process.argv.slice(2);
const flags = (name: string) => args.flatMap((arg, i) => (arg === `--${name}` && args[i + 1] ? [args[i + 1]!] : []));
const [out, prompt] = args;
if (!out || !prompt) {
  console.error('usage: make-art <out.png> "<prompt>" [--ref file.png] [--aspect 9:16] [--model name]');
  process.exit(1);
}
const model = flags('model')[0] ?? 'gemini-3-pro-image';
const refs = await Promise.all(flags('ref').map(async (file) => ({ inlineData: { mimeType: 'image/png', data: (await fsp.readFile(file)).toString('base64') } })));
const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-goog-api-key': geminiKey()! },
  body: JSON.stringify({
    contents: [{ role: 'user', parts: [...refs, { text: prompt }] }],
    generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: flags('aspect')[0] ?? '9:16', ...(flags('size')[0] ? { imageSize: flags('size')[0] } : {}) } },
  }),
  signal: AbortSignal.timeout(180_000),
});
const body = (await res.json()) as { candidates?: { content?: { parts?: { inlineData?: { data?: string } ; text?: string }[] } }[]; error?: { message?: string } };
const image = body.candidates?.[0]?.content?.parts?.find((part) => part.inlineData?.data)?.inlineData?.data;
if (!res.ok || !image) {
  console.error(`no image: ${res.status} ${body.error?.message ?? JSON.stringify(body).slice(0, 300)}`);
  process.exit(1);
}
await fsp.mkdir(path.dirname(path.resolve(out)), { recursive: true });
await fsp.writeFile(out, Buffer.from(image, 'base64'));
console.log(`wrote ${out}`);
