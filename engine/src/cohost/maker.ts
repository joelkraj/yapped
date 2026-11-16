import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Persona } from '@yapped/shared';
import { repoRoot } from '../config.js';
import { UserError } from '../http-util.js';
import { getLlm } from '../llm/llm.js';
import { paint, painter } from './paint.js';
import { blend, boxOf, changed, cutOut, decode, encode, patch, type Picture } from './pixels.js';
import { getPersona, listPersonas, savePersona } from './persona.js';

/**
 * Making a new cohost from a description: who it is, how it sounds, and what it looks like.
 *
 * Two steps, because the art is the slow and paid part. First the personality is written and one picture
 * of the character is painted, for the creator to look at. Only when they say yes are the poses made:
 * for each mood, the character with its mouth shut, then the same picture with only the mouth opened
 * and with only the eyes closed, so the body does not shift when it talks or blinks. Last, its room.
 */

export const POSES: Record<string, string> = {
  smug: 'smug and pleased with itself: a sly half-smile, one eyebrow up, arms crossed',
  gleeful: 'gleeful and gloating: a huge grin, eyes bright, fists up in triumph',
  outraged: 'outraged: brows slammed down, teeth gritted, both hands thrown up',
  shocked: 'shocked: eyes wide, eyebrows high, hands on the sides of its head',
  suspicious: 'suspicious: eyes narrowed to a squint, leaning in, one hand on its chin',
  deadpan: 'deadpan and unimpressed: flat half-lidded stare, straight mouth, arms hanging',
  wounded: 'hurt and sulking: big sad eyes, lower lip out, shoulders slumped, hand on its chest',
};
/** The poses that get a blink. The rest hold a look the eyes are part of. */
const BLINKS = ['smug', 'gleeful', 'outraged', 'shocked', 'suspicious'];
const SIZE = 1024;

const STYLE =
  'Sticker-style cartoon mascot, head and upper body with both arms, facing the viewer. Thick dark outlines, flat bright colours with simple cel shading, and a clean white sticker border around the whole character. Centred, filling most of the frame, on a completely flat solid dark navy background (#241a3f) with nothing else in the picture: no text, no props floating, no shadow on the background.';

export interface Making {
  id: string;
  name: string;
  /** What the character looks like, as written for the painter. */
  look: string;
  status: 'writing' | 'painting-look' | 'look-ready' | 'painting' | 'done' | 'failed';
  step: string;
  /** Poses that could not be made (the image model refused, or redrew too much). */
  skipped: string[];
  error?: string;
}

const personasDir = path.join(repoRoot, 'personas');
const artDir = (id: string) => path.join(personasDir, `${id}-avatar`);
const stateFile = (id: string) => path.join(artDir(id), 'making.json');

export async function makingOf(id: string): Promise<Making | null> {
  if (!/^[a-z0-9-]{1,40}$/.test(id)) return null;
  try {
    return JSON.parse(await fsp.readFile(stateFile(id), 'utf8')) as Making;
  } catch {
    return null;
  }
}

async function note(making: Making, change: Partial<Making>) {
  Object.assign(making, change);
  await fsp.mkdir(artDir(making.id), { recursive: true });
  await fsp.writeFile(stateFile(making.id), JSON.stringify(making, null, 2));
  if (change.step) console.log(`[maker ${making.id}] ${change.step}`);
}

const WRITE = `You invent an AI cohost for a short-form comedy show. A creator plays party games (guessing games, drafts, rankings) against the cohost on camera, and the fun is the two of them arguing. The cohost must be a strong, specific character with something it WANTS, real opinions it will fight for, and flaws that make it funny. Never a polite assistant, never a narrator, never balanced.

From the creator's description, write the character. Reply with JSON only:
{
 "name": "one short, distinctive name",
 "tagline": "one sentence: who it is at a glance",
 "drive": "4 to 6 sentences in second person ('You want...'): what it wants, how it behaves when it wins and when it loses, its flaw, and what it secretly feels about the creator",
 "speakingStyle": ["6 to 8 rules, second person, about HOW it talks: pace, sentence shape, what it does before explaining, its running bit with the creator, how it takes a hit"],
 "comedyMoves": ["6 to 8 named moves, each 'Name: what it does', fitted to this character"],
 "spokenExamples": ["6 lines it might actually say mid-game, each under 20 words, each starting with one tag from [smug] [gleeful] [outraged] [shocked] [suspicious] [deadpan] [wounded]"],
 "takes": [{"topic":"an everyday thing people argue about","stance":"its side, with the reason","conviction":1-10}, "... 6 of these, varied topics, mostly conviction 7 or more"],
 "look": "what it looks like, for an illustrator: what kind of creature or person, its colours, face, what it wears, one signature accessory. 2 or 3 sentences. No scenery.",
 "den": "the room it lives in, for an illustrator: 1 or 2 sentences",
 "liveVoice": "one of: rex (deep, cocky man), leo (warm, steady man), sal (smooth, neutral), ara (bright, upbeat woman), eve (rich, expressive woman)",
 "voice": "one of: Charlie, Brian, George, Callum, Liam, Will, Eric, Chris, Daniel, Bill, Sarah, Laura, Charlotte, Alice, Matilda, Jessica, Lily, Aria"
}
Write in plain words. The character must be clearly different from a smug green goblin in a hoodie called Gremlin.`;

interface Written {
  name?: string;
  tagline?: string;
  drive?: string;
  speakingStyle?: string[];
  comedyMoves?: string[];
  spokenExamples?: string[];
  takes?: { topic: string; stance: string; conviction: number }[];
  look?: string;
  den?: string;
  liveVoice?: string;
  voice?: string;
}

const strings = (value: unknown, max: number) => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && !!v.trim()).slice(0, max) : []);

/** Build a persona from what the model wrote, borrowing the house rules (limits, banned phrases, models) from an existing one. */
export function personaFrom(written: Written, id: string, house: Persona): Persona & { look: string; den: string } {
  const takes = (Array.isArray(written.takes) ? written.takes : [])
    .filter((t) => typeof t?.topic === 'string' && typeof t?.stance === 'string')
    .slice(0, 8)
    .map((t) => ({ topic: t.topic, stance: t.stance, conviction: Math.min(10, Math.max(1, Math.round(Number(t.conviction) || 7))) }));
  return {
    id,
    name: String(written.name ?? '').trim().slice(0, 24) || id,
    tagline: String(written.tagline ?? '').trim(),
    model: house.model,
    voice: { ...house.voice, voice: /^[A-Z][a-z]+$/.test(written.voice ?? '') ? written.voice! : house.voice.voice },
    liveVoice: ['rex', 'leo', 'sal', 'ara', 'eve'].includes(written.liveVoice ?? '') ? written.liveVoice : house.liveVoice,
    spokenExamples: strings(written.spokenExamples, 8),
    drive: String(written.drive ?? '').trim(),
    speakingStyle: strings(written.speakingStyle, 10),
    comedyMoves: strings(written.comedyMoves, 10),
    bannedPhrases: house.bannedPhrases,
    // The house limits, minus anything about one creator's own products.
    limits: house.limits.filter((limit) => !/LimeFire/i.test(limit)),
    takes,
    emotions: house.emotions,
    look: String(written.look ?? '').trim(),
    den: String(written.den ?? '').trim(),
  };
}

const slug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30);

/** Step one: write the character and paint one picture of it. Returns at once; makingOf() says how it is going. */
export async function startMaking(description: string): Promise<Making> {
  const wanted = description.trim().slice(0, 1200);
  if (wanted.length < 8) throw new UserError('Say a little more about the cohost you want.');
  const llm = getLlm();
  if (!llm) throw new UserError('Making a cohost needs a language-model key (FAL_KEY or OPENROUTER_API_KEY) in the .env file.');
  if (!painter()) throw new UserError('Making a cohost needs FAL_KEY (or GEMINI_API_KEY) in the .env file, for the art.');
  const existing = await listPersonas();
  const house = existing.find((p) => p.id === 'gremlin') ?? existing[0];
  if (!house) throw new UserError('There is no cohost to take the house rules from.');

  const reply = await llm.complete(house.model, [
    { role: 'system', content: WRITE },
    { role: 'user', content: wanted },
  ]);
  let written: Written;
  try {
    written = JSON.parse(reply.text.match(/\{[\s\S]*\}/)?.[0] ?? '') as Written;
  } catch {
    throw new UserError('The writer did not come back with a character. Try again.', 502);
  }
  let id = slug(written.name ?? '') || 'cohost';
  for (let n = 2; existing.some((p) => p.id === id) || fs.existsSync(artDir(id)); n++) id = `${slug(written.name ?? '') || 'cohost'}-${n}`;
  const persona = personaFrom(written, id, house);
  if (!persona.look) throw new UserError('The writer left out what the character looks like. Try again.', 502);
  await savePersona(persona);

  const making: Making = { id, name: persona.name, look: persona.look, status: 'painting-look', step: 'Painting what it looks like', skipped: [] };
  await note(making, {});
  void paintLook(making);
  return making;
}

async function paintLook(making: Making) {
  try {
    const base = await paint(`${STYLE}\n\nThe character: ${making.look}\nExpression: confident, a small closed-mouth smile.`, []);
    await fsp.mkdir(path.join(artDir(making.id), 'raw'), { recursive: true });
    await fsp.writeFile(path.join(artDir(making.id), 'raw', 'base.png'), base);
    // A plain PNG of it for the studio to show.
    await encode(await decode(base, 512), path.join(artDir(making.id), 'look.png'));
    await note(making, { status: 'look-ready', step: 'Ready for you to look at' });
  } catch (err) {
    await note(making, { status: 'failed', step: 'The picture could not be painted', error: err instanceof Error ? err.message : String(err) });
  }
}

/** Paint the first picture again: the creator did not like the look. */
export async function repaintLook(id: string): Promise<Making> {
  const making = await makingOf(id);
  if (!making) throw new UserError('No cohost is being made under that name.', 404);
  if (making.status === 'painting' || making.status === 'painting-look') throw new UserError('It is being painted right now.');
  await note(making, { status: 'painting-look', step: 'Painting another look', error: undefined });
  void paintLook(making);
  return making;
}

const rawFile = (dir: string, pose: string, name: string) => path.join(dir, 'raw', `${pose}-${name}.png`);

/**
 * Build a pose's finished art from the model's own pictures in raw/: the character cut out of its
 * background, then the same with only the mouth taken from the "open" edit and only the eyes from the
 * "eyes shut" edit. Run again any time the cutting improves, without paying to repaint.
 */
export async function cutPose(dir: string, pose: string): Promise<void> {
  const shut = await decode(await fsp.readFile(rawFile(dir, pose, 'closed')), SIZE);
  const alpha = cutOut(shut);
  const solid = alpha.reduce((n, v) => n + (v > 0 ? 1 : 0), 0) / alpha.length;
  if (solid < 0.08 || solid > 0.92) throw new Error('the character could not be cut out of its background');
  await encode(blend(shut, shut, new Uint8Array(alpha.length), alpha), path.join(dir, `${pose}-closed.png`));
  const lay = async (name: string, out: string) => {
    const edited: Picture = await decode(await fsp.readFile(rawFile(dir, pose, name)), SIZE);
    const mask = patch(changed(shut, edited), SIZE, SIZE);
    const box = boxOf(mask, SIZE, SIZE);
    if (!box || box.w * box.h > SIZE * SIZE * 0.25) throw new Error(`the ${name} edit changed too much, or nothing`);
    await encode(blend(shut, edited, mask, alpha), path.join(dir, out));
  };
  await lay('open', `${pose}-open.png`);
  // A blink that fails is no loss: the pose simply does not blink.
  if (fs.existsSync(rawFile(dir, pose, 'eyes-shut'))) await lay('eyes-shut', `${pose}-blink.png`).catch(() => fsp.rm(path.join(dir, `${pose}-blink.png`), { force: true }));
}

/** One mood: mouth shut, then only the mouth opened, then only the eyes closed. */
export async function paintPose(dir: string, pose: string, base: Buffer): Promise<void> {
  await fsp.mkdir(path.join(dir, 'raw'), { recursive: true });
  const shutImage = await paint(
    `This is the character. Draw the SAME character again: the same art style, colours, outfit, proportions, framing and size, with its white sticker border, on the same completely flat dark navy background. Change only its expression and body language to: ${POSES[pose]}. Its mouth is CLOSED. It has exactly two arms, and both are doing what the pose says: if the character was holding something, leave that thing out of this picture rather than give it another hand to hold it.`,
    [base],
  );
  await fsp.writeFile(rawFile(dir, pose, 'closed'), shutImage);
  const edit = async (what: string, name: string) => {
    const image = await paint(`Edit this image. Keep EVERYTHING exactly the same, pixel for pixel: the same pose, size, position, outlines, colours and background. Change only ${what} Do not move or redraw anything else.`, [shutImage]);
    await fsp.writeFile(rawFile(dir, pose, name), image);
  };
  await edit('the mouth: open it wide, as if caught mid-word while talking, keeping the same expression.', 'open');
  await fsp.rm(rawFile(dir, pose, 'eyes-shut'), { force: true });
  if (BLINKS.includes(pose)) await edit('the eyes: draw them fully closed, as a mid-blink, the eyelids shut as a curved line with the skin colour filling where the eye was.', 'eyes-shut').catch(() => undefined);
  await cutPose(dir, pose);
}

const making = new Set<string>();

/** Step two: the creator liked the look. Paint every pose and the room. Returns at once. */
export async function startArt(id: string): Promise<Making> {
  const state = await makingOf(id);
  if (!state) throw new UserError('No cohost is being made under that name.', 404);
  if (making.has(id)) throw new UserError('Its art is already being painted.');
  if (state.status !== 'look-ready' && state.status !== 'failed' && state.status !== 'painting') throw new UserError(state.status === 'done' ? 'Its art is already made.' : 'Its first picture is not ready yet.');
  const dir = artDir(id);
  const basePath = path.join(dir, 'raw', 'base.png');
  if (!fs.existsSync(basePath)) throw new UserError('Its first picture is missing. Paint the look again.');
  making.add(id);
  await note(state, { status: 'painting', step: 'Starting on the poses', skipped: [], error: undefined });

  void (async () => {
    try {
      const base = await fsp.readFile(basePath);
      const poses = Object.keys(POSES);
      for (const [i, pose] of poses.entries()) {
        // A pose already painted is kept, so a second try only fills the gaps.
        if (fs.existsSync(path.join(dir, `${pose}-open.png`)) && fs.existsSync(path.join(dir, `${pose}-closed.png`))) continue;
        await note(state, { step: `Painting pose ${i + 1} of ${poses.length}: ${pose}` });
        let done = false;
        for (let attempt = 0; attempt < 2 && !done; attempt++) {
          try {
            await paintPose(dir, pose, base);
            done = true;
          } catch (err) {
            console.log(`[maker ${id}] ${pose}: ${err instanceof Error ? err.message : err}`);
            await fsp.rm(path.join(dir, `${pose}-closed.png`), { force: true });
          }
        }
        if (!done) state.skipped.push(pose);
      }
      if (!fs.existsSync(path.join(dir, 'smug-open.png'))) throw new Error('the main pose could not be painted');

      const denDir = path.join(personasDir, `${id}-den`);
      if (!fs.existsSync(path.join(denDir, 'den.png'))) {
        await note(state, { step: 'Painting its room' });
        const persona = (await getPersona(id)) as Persona & { den?: string };
        const layout = path.join(personasDir, 'gremlin-den', 'den.png');
        const refs = fs.existsSync(layout) ? [await fsp.readFile(layout), base] : [base];
        const room = await paint(
          `${refs.length > 1 ? 'The first picture is a LAYOUT reference: a cartoon room seen straight on, tall, with one big empty chalkboard on the back wall in the upper middle, and a desk and chair along the bottom. The second picture is a character. ' : ''}Paint a NEW room in the same flat cartoon style for this character to live in: ${persona.den || state.look}. Keep the same layout and camera angle, with the chalkboard in exactly the same place and the same size, completely empty. Change the walls, colours, furniture and decorations to suit the character. No characters or people in the room, and no writing, letters, logos or signs anywhere.`,
          refs,
          'tall',
        ).catch(() => null);
        // A cohost works without a room: it gets the plain background.
        if (room) await encode(await decode(room, 1080, 1920), path.join(denDir, 'den.png'));
      }
      await note(state, { status: 'done', step: state.skipped.length ? `Done, without ${state.skipped.join(', ')}` : 'Done' });
    } catch (err) {
      await note(state, { status: 'failed', step: 'The art could not be finished', error: err instanceof Error ? err.message : String(err) });
    } finally {
      making.delete(id);
    }
  })();
  return state;
}
