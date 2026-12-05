import type { Persona } from '@yapped/shared';
import { env } from '../env.js';
import { UserError } from '../http-util.js';
import { paid } from '../budget/budget.js';

export const voiceReady = () => !!env('FAL_KEY');

/**
 * Speak one line in the persona's voice through ElevenLabs on fal.
 * Returns the address of the generated audio file.
 *
 * First run against the live service on 2026-11-13: one 95-character line took
 * 6.7 s end to end, which is fine for the lab but too slow for live conversation.
 */
export async function speak(persona: Persona, text: string): Promise<{ url: string }> {
  const key = env('FAL_KEY');
  if (!key) throw new UserError('Voice needs a FAL_KEY. Add it to the .env file and restart the engine.', 400);
  if (!/^[a-z0-9-]+(\/[a-z0-9.-]+)+$/.test(persona.voice.model)) throw new UserError('Persona voice model is not a valid fal model id.');

  paid('reader', text.length, `voice line, ${text.length} characters`); // refused once the reader budget is spent (budget/budget.ts)
  const body: Record<string, unknown> = { text, voice: persona.voice.voice };
  if (persona.voice.stability !== undefined) body.stability = persona.voice.stability;
  // Only the turbo model documents a speed setting.
  if (persona.voice.speed !== undefined && persona.voice.model.includes('turbo')) body.speed = persona.voice.speed;

  const res = await fetch(`https://fal.run/${persona.voice.model}`, {
    method: 'POST',
    headers: { authorization: `Key ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 300);
    throw new UserError(`fal rejected the voice request (${res.status}). ${detail}`, 502);
  }
  const json = (await res.json()) as { audio?: { url?: string } };
  if (!json.audio?.url) throw new UserError('fal returned no audio.', 502);
  return { url: json.audio.url };
}
