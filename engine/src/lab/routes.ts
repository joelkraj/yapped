import type http from 'node:http';
import type { LabConfig, LabScoreRequest, LabVariant, Persona } from '@yapped/shared';
import { getPersona, listPersonas, savePersona } from '../cohost/persona.js';
import { readJson, sendJson } from '../http-util.js';
import { getLlm, LAB_MODELS } from '../llm/llm.js';
import { speak, voiceReady } from '../voice/fal-tts.js';
import { leaderboard, listScenarios, runLab, scoreRun } from './lab.js';

/** Handle /api/lab/* requests. Returns false if the path is not one of ours. */
export async function handleLab(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<boolean> {
  const { pathname } = url;
  if (!pathname.startsWith('/api/lab/')) return false;

  if (req.method === 'GET' && pathname === '/api/lab/config') {
    const config: LabConfig = {
      personas: await listPersonas(),
      scenarios: await listScenarios(),
      models: LAB_MODELS,
      llmProvider: getLlm()?.name ?? null,
      voiceReady: voiceReady(),
    };
    sendJson(res, 200, config);
    return true;
  }

  if (req.method === 'PUT' && pathname === '/api/lab/personas') {
    sendJson(res, 200, await savePersona(await readJson<Persona>(req)));
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/lab/runs') {
    const body = await readJson<{ scenarioId: string; variants: LabVariant[] }>(req);
    sendJson(res, 200, await runLab(body.scenarioId, body.variants));
    return true;
  }

  const score = pathname.match(/^\/api\/lab\/runs\/([^/]+)\/score$/);
  if (req.method === 'POST' && score) {
    sendJson(res, 200, await scoreRun(score[1]!, await readJson<LabScoreRequest>(req)));
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/lab/leaderboard') {
    sendJson(res, 200, await leaderboard());
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/lab/speak') {
    const body = await readJson<{ personaId: string; text: string }>(req);
    const text = String(body.text ?? '').slice(0, 1000);
    sendJson(res, 200, await speak(await getPersona(body.personaId), text));
    return true;
  }

  return false;
}
