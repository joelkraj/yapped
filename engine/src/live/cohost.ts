import type { LiveModelInfo, Persona } from '@yapped/shared';
import { env } from '../env.js';
import { UserError } from '../http-util.js';
import { chainReady, openChainCohost } from './chain-voice.js';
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
    // Not one voice model but three in a row: this computer's ears, Claude for the words, ElevenLabs for the voice.
    { id: 'chain-sonnet', label: 'Claude Sonnet 5.5 + ElevenLabs v4 Turbo', ready: chainReady('sonnet'), needs: 'ELEVENLABS_API_KEY and ANTHROPIC_API_KEY' },
    { id: 'chain-haiku', label: 'Claude Haiku 5.5 + ElevenLabs v4 Turbo', ready: chainReady('haiku'), needs: 'ELEVENLABS_API_KEY and ANTHROPIC_API_KEY' },
    { id: 'chain-sol', label: 'GPT-6.2 Sol + ElevenLabs v4 Turbo', ready: chainReady('sol'), needs: 'ELEVENLABS_API_KEY and OPENAI_API_KEY' },
  ];
}

/** A cohost made of a writer and a voice (see chain-voice.ts), which plays as the Gemini one does: it moves by saying so. */
export const isChain = (model: string) => model.startsWith('chain-');

export function openCohost(model: string, persona: Persona, showSetup: string, handlers: LiveCohostHandlers, options: LiveCohostOptions = {}): LiveCohost {
  const info = liveModels().find((m) => m.id === model);
  if (!info) throw new UserError(`Unknown voice model "${model}".`);
  const writer = model === 'chain-haiku' ? 'haiku' : model === 'chain-sol' ? 'sol' : 'sonnet';
  // (A chain asked for its silent voice, for a test game, needs no key for a voice: see chain-voice.ts.)
  const ready = isChain(model) ? chainReady(writer, options) : info.ready;
  if (!ready) throw new UserError(`${info.label} needs ${info.needs}. Add it to the .env file and restart the engine.`);
  // The voice names belong to each service, so a voice picked for one is not passed to another.
  if (isChain(model)) return openChainCohost(writer, persona, showSetup, handlers, { ...options, voice: undefined });
  if (model === 'gemini') return openGeminiCohost(persona, showSetup, handlers, { ...options, voice: undefined });
  if (model === 'openai') return openLiveCohost(persona, showSetup, handlers, { ...options, voice: undefined, provider: 'openai' });
  return openLiveCohost(persona, showSetup, handlers, options);
}
