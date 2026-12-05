import { env } from '../env.js';
import { UserError } from '../http-util.js';
import { geminiKey } from '../live/gemini-live.js';
import { paid } from '../budget/budget.js';

/**
 * One picture from an image model, from words and reference pictures.
 *
 * Two painters. The default is GPT Image 2.5 Sunburst through fal, which holds a character steadier
 * from one picture to the next; it needs FAL_KEY. Without that key, or with YAPPED_ART_MODEL set to a
 * Gemini model name, Google's image model paints instead.
 */

export type Shape = 'square' | 'tall';

const FAL_MODEL = 'openai/gpt-image-2.5/sunburst';

/** Which painter will be used, for messages and logs. */
export function painter(): { kind: 'fal' | 'gemini'; model: string } | null {
  const chosen = env('YAPPED_ART_MODEL');
  if (chosen?.startsWith('gemini')) return geminiKey() ? { kind: 'gemini', model: chosen } : null;
  if (env('FAL_KEY')) return { kind: 'fal', model: chosen?.startsWith('openai/') ? chosen : FAL_MODEL };
  if (geminiKey()) return { kind: 'gemini', model: 'gemini-3-pro-image' };
  return null;
}

const dataUri = (image: Buffer) => `data:${image[0] === 0xff ? 'image/jpeg' : 'image/png'};base64,${image.toString('base64')}`;

async function falPaint(model: string, prompt: string, refs: Buffer[], shape: Shape): Promise<Buffer> {
  const headers = { authorization: `Key ${env('FAL_KEY')}`, 'content-type': 'application/json' };
  const endpoint = `${model}/${refs.length ? 'edit' : 'text-to-image'}`;
  const submit = await fetch(`https://queue.fal.run/${endpoint}`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      prompt,
      ...(refs.length ? { image_urls: refs.map(dataUri) } : {}),
      image_size: shape === 'tall' ? { width: 1024, height: 1792 } : { width: 1024, height: 1024 },
      quality: env('YAPPED_ART_QUALITY') ?? 'high',
      background: 'opaque',
      output_format: 'png',
      num_images: 1,
    }),
    signal: AbortSignal.timeout(60_000),
  });
  const queued = (await submit.json().catch(() => ({}))) as { status_url?: string; response_url?: string; detail?: unknown };
  if (!submit.ok || !queued.status_url || !queued.response_url) throw new Error(`the image model would not take the job (${submit.status} ${JSON.stringify(queued.detail ?? '').slice(0, 200)})`);
  // Sunburst is the slow, careful one: allow it a few minutes.
  const until = Date.now() + 6 * 60_000;
  for (;;) {
    await new Promise((r) => setTimeout(r, 3000));
    const status = (await (await fetch(queued.status_url, { headers, signal: AbortSignal.timeout(30_000) })).json().catch(() => ({}))) as { status?: string };
    if (status.status === 'COMPLETED') break;
    if (status.status !== 'IN_QUEUE' && status.status !== 'IN_PROGRESS') throw new Error(`the image model stopped (${status.status ?? 'no status'})`);
    if (Date.now() > until) throw new Error('the image model took too long');
  }
  const result = (await (await fetch(queued.response_url, { headers, signal: AbortSignal.timeout(30_000) })).json().catch(() => ({}))) as { images?: { url?: string }[]; detail?: unknown };
  const url = result.images?.[0]?.url;
  if (!url) throw new Error(`the image model gave no picture (${JSON.stringify(result.detail ?? '').slice(0, 200)})`);
  const image = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!image.ok) throw new Error(`the picture could not be downloaded (${image.status})`);
  return Buffer.from(await image.arrayBuffer());
}

async function geminiPaint(model: string, prompt: string, refs: Buffer[], shape: Shape): Promise<Buffer> {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': geminiKey()! },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [...refs.map((data) => ({ inlineData: { mimeType: data[0] === 0xff ? 'image/jpeg' : 'image/png', data: data.toString('base64') } })), { text: prompt }] }],
      generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: shape === 'tall' ? '9:16' : '1:1' } },
    }),
    signal: AbortSignal.timeout(240_000),
  });
  const body = (await res.json().catch(() => ({}))) as { candidates?: { finishReason?: string; content?: { parts?: { inlineData?: { data?: string } }[] } }[]; error?: { message?: string } };
  const image = body.candidates?.[0]?.content?.parts?.find((part) => part.inlineData?.data)?.inlineData?.data;
  if (!res.ok || !image) throw new Error(`the image model gave no picture (${body.error?.message ?? body.candidates?.[0]?.finishReason ?? res.status})`);
  return Buffer.from(image, 'base64');
}

export async function paint(prompt: string, refs: Buffer[] = [], shape: Shape = 'square'): Promise<Buffer> {
  const using = painter();
  if (!using) throw new UserError('Making art needs FAL_KEY (or GEMINI_API_KEY) in the .env file.');
  paid('images', 1, `picture by ${using.model}`); // refused once the image budget is spent (budget/budget.ts)
  return using.kind === 'fal' ? falPaint(using.model, prompt, refs, shape) : geminiPaint(using.model, prompt, refs, shape);
}
