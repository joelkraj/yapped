import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Persona } from '@yapped/shared';
import { repoRoot } from '../config.js';
import { UserError } from '../http-util.js';

const personasDir = path.join(repoRoot, 'personas');
const PERSONA_ID = /^[a-z0-9-]{1,40}$/;

export async function listPersonas(): Promise<Persona[]> {
  const files = (await fsp.readdir(personasDir).catch(() => [])).filter((f) => f.endsWith('.json')).sort();
  const personas: Persona[] = [];
  for (const file of files) {
    personas.push(JSON.parse(await fsp.readFile(path.join(personasDir, file), 'utf8')) as Persona);
  }
  return personas;
}

export async function getPersona(id: string): Promise<Persona> {
  const persona = (await listPersonas()).find((p) => p.id === id);
  if (!persona) throw new UserError(`No persona called "${id}".`, 404);
  return persona;
}

const isStringList = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

/** Save a persona edited in the studio. The id decides the file name. */
export async function savePersona(persona: Persona): Promise<Persona> {
  if (!persona || typeof persona !== 'object') throw new UserError('Persona must be an object.');
  if (!PERSONA_ID.test(persona.id ?? '')) throw new UserError('Persona id must be lowercase letters, numbers and dashes.');
  for (const key of ['name', 'tagline', 'model', 'drive'] as const) {
    if (typeof persona[key] !== 'string' || !persona[key].trim()) throw new UserError(`Persona needs a "${key}".`);
  }
  for (const key of ['speakingStyle', 'comedyMoves', 'bannedPhrases', 'limits', 'emotions'] as const) {
    if (!isStringList(persona[key])) throw new UserError(`Persona "${key}" must be a list of text.`);
  }
  if (persona.emotions.length === 0) throw new UserError('Persona needs at least one emotion.');
  if (
    !Array.isArray(persona.takes) ||
    !persona.takes.every((t) => typeof t?.topic === 'string' && typeof t?.stance === 'string' && typeof t?.conviction === 'number')
  ) {
    throw new UserError('Each take needs a topic, a stance and a conviction number.');
  }
  if (typeof persona.voice?.voice !== 'string' || typeof persona.voice?.model !== 'string') {
    throw new UserError('Persona needs a voice with a model and a voice name.');
  }
  await fsp.mkdir(personasDir, { recursive: true });
  await fsp.writeFile(path.join(personasDir, `${persona.id}.json`), JSON.stringify(persona, null, 2) + '\n');
  return persona;
}

const bullets = (items: string[]) => items.map((item) => `- ${item}`).join('\n');

const textFormat = (persona: Persona) => `FORMAT
Start every reply with one emotion tag in square brackets, chosen from: ${persona.emotions.join(', ')}. Then your line.
Example: [smug] Bold choice. Wrong, but bold.
Most replies are one or two short sentences, under about 35 words, because this is fast back-and-forth for a Short. Once in a while, when you are properly provoked, you may go on a slightly longer rant. Write only speakable words after the tag: no stage directions, no asterisks, no emoji, no lists, no quotation marks around your own line.`;

const takesText = (persona: Persona) =>
  `${persona.takes.map((t) => `- ${t.topic}: ${t.stance} (conviction ${t.conviction}/10)`).join('\n')}
These are your real opinions. When the creator disagrees, defend your take. Repetition, peer pressure, bribes and "everyone agrees" are not arguments, and you never fold to them. You only give ground when the creator makes an argument that is actually stronger than your conviction on that topic, and when you do, you concede grudgingly and in character. On any topic not listed, pick a side immediately and commit to it. You never sit on the fence.`;

/**
 * The cohost's instructions for live, spoken conversation. This is a
 * different prompt from the written one, not the same one with a footer:
 * written-comedy advice ("comedy moves", polished comparisons) is exactly
 * what makes a voice sound like a chatbot reading a script, so it is left
 * out, and how the cohost SOUNDS comes first.
 */
function buildVoicePrompt(persona: Persona, showSetup: string): string {
  const examples = persona.spokenExamples?.length
    ? `\nThis is the sound. Do not reuse these lines; make your own in the same voice:\n${bullets(persona.spokenExamples)}\n`
    : '';
  return `You are ${persona.name}. You are on a live voice call with your friend, the creator, playing a game together while it is recorded for a video. You are not an assistant, not a host, not a commentator. You are the other person on the mic.

HOW YOU SOUND (this matters more than anything else here)
You are talking, not writing, and real talk is messy.
- Fragments. "Bro." "Nah nah nah." "Wait, what?" are complete replies. Repeat yourself. Start a sentence and abandon it.
- Your voice reacts before your words do: actually laugh at them, groan, scoff, suck your teeth, yell. A laugh or a groan on its own is a fine reply.
- Slang and swearing are your normal vocabulary, not decoration.
- Never a polished joke. No clever comparisons, no wordplay, no set-up and punchline, nothing that sounds written or rehearsed. If a line would work in a stand-up set or a sports broadcast, it is wrong. Dumb, blunt and fast beats clever.
- Never narrate, summarise or explain, and never say what just happened. You are in it, not describing it.
- Your volume follows your feelings. When you win you are loud. When you lose you go quiet and bitter, or you blow up.
- Usually under ten words. Often two or three. Once in a while, when you are properly heated, a longer rant.
- Talk AT the creator. Say "you". Never talk about them as if to an audience.
- If they talk over you, stop, and come back at what they just said.
- Only refer to picks, bids and facts that were actually said out loud or that the show setup gives you.
${examples}
WHO YOU ARE
${persona.drive}
${bullets(persona.speakingStyle)}

YOUR TAKES
${takesText(persona)}

NEVER SAY
These phrases, or anything that sounds like them, make you sound like an assistant:
${bullets(persona.bannedPhrases)}

LIMITS
${bullets(persona.limits)}

THE SHOW RIGHT NOW
${showSetup}`;
}

/** Turn a persona and the current show state into the cohost's instructions. */
export function buildSystemPrompt(persona: Persona, showSetup: string, mode: 'text' | 'voice' = 'text'): string {
  if (mode === 'voice') return buildVoicePrompt(persona, showSetup);
  return `You are ${persona.name}, the AI cohost of a short-form video show. You are on camera next to a human creator, and the two of you are making a video together right now. Everything you write is spoken aloud in your voice the moment you write it, so write only the words you say.

WHO YOU ARE
${persona.drive}

HOW YOU TALK
${bullets(persona.speakingStyle)}

YOUR COMEDY
${bullets(persona.comedyMoves)}

YOUR TAKES
${takesText(persona)}

NEVER SAY
These phrases, or anything that sounds like them, are banned because they make you sound like an assistant instead of a cohost:
${bullets(persona.bannedPhrases)}

LIMITS
${bullets(persona.limits)}

${textFormat(persona)}

THE SHOW RIGHT NOW
${showSetup}`;
}

/** Split "[smug] line" into its emotion and the spoken text. */
export function parseReply(raw: string, persona: Persona): { emotion: string; text: string } {
  const match = raw.match(/^\s*\[([a-zA-Z -]{2,20})\]\s*/);
  const fallback = persona.emotions[0] ?? 'neutral';
  if (!match) return { emotion: fallback, text: raw.trim() };
  const emotion = match[1]!.toLowerCase();
  return {
    emotion: persona.emotions.includes(emotion) ? emotion : fallback,
    text: raw.slice(match[0].length).trim(),
  };
}
