import type { LiveModelInfo, Persona } from '@yapped/shared';
import { env } from '../env.js';
import { UserError } from '../http-util.js';
import { geminiKey, openGeminiCohost } from './gemini-live.js';
import { openLiveCohost, type LiveCohost, type LiveCohostHandlers, type LiveCohostOptions } from './grok-voice.js';

/**
 * The realtime voice models the cohost can run on. They sit behind one
 * interface, so the persona, the producer and the game are the same on all
 * of them and the only thing that changes is how it sounds and behaves.
 */
export function liveModels(): LiveModelInfo[] {
  return [
    { id: 'grok', label: 'Grok Voice 3.0 (xAI, through fal)', ready: !!env('FAL_KEY'), needs: 'FAL_KEY' },
    { id: 'openai', label: 'OpenAI gpt-realtime-2.1', ready: !!env('OPENAI_API_KEY'), needs: 'OPENAI_API_KEY' },
    { id: 'gemini', label: 'Gemini 3.8 Live (Google)', ready: !!geminiKey(), needs: 'GEMINI_API_KEY' },
  ];
}

export function openCohost(model: string, persona: Persona, showSetup: string, handlers: LiveCohostHandlers, options: LiveCohostOptions = {}): LiveCohost {
  const info = liveModels().find((m) => m.id === model);
  if (!info) throw new UserError(`Unknown voice model "${model}".`);
  if (!info.ready) throw new UserError(`${info.label} needs ${info.needs}. Add it to the .env file and restart the engine.`);
  // The voice names belong to each service, so a voice picked for one is not passed to another.
  if (model === 'gemini') return openGeminiCohost(persona, showSetup, handlers, { ...options, voice: undefined });
  if (model === 'openai') return openLiveCohost(persona, showSetup, handlers, { ...options, voice: undefined, provider: 'openai' });
  return openLiveCohost(persona, showSetup, handlers, options);
}
