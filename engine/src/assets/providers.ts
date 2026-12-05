import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Deck, GameItem } from '@yapped/shared';
import { pictureFile } from './paths.js';
import { DOWNLOAD_SWITCH, pictureDownloadMode } from './licensed.js';

/**
 * Step three of resolving a picture: services off this computer. Both are behind a switch that is OFF by
 * default, are never called by a test (tests hand in fakes), and are only tried for an item that has no
 * real picture after steps one and two. Each costs something:
 *
 * - `YAPPED_PICTURES_GENERATE=on`: paint the item with the image model the cohost's art already uses
 *   (cohost/paint.ts: GPT Image 2.5 Sunburst through fal at quality "high", 1024 x 1024, with FAL_KEY; or
 *   gemini-3-pro-image with only a Gemini key). One paid image per item. The repo does not record that
 *   model's price: check the provider's price page before switching it on. At most
 *   YAPPED_PICTURES_GENERATE_MAX pictures a run (10 when unset or blank).
 * - `YAPPED_PICTURE_DOWNLOAD=licensed`: download openly licensed pictures (CC0, public domain, CC BY,
 *   CC BY-SA) from Wikimedia Commons and Openverse through their APIs, with each picture's provenance kept
 *   beside it, then have a Gemini vision model pick one (assets/licensed.ts, game/pictures.ts findPicture):
 *   free downloads plus one small vision call per item, counted under the model budget. The same switch
 *   governs the deck writer's picture search; nothing else downloads pictures. (YAPPED_PICTURES_WEB, which
 *   allowed Fandom and Wikipedia pictures without a licence check, no longer turns anything on.)
 */

export interface PictureProvider {
  id: 'generate' | 'web';
  /** The environment switch that turns it on (it is on only when set to "on"). */
  switchName: string;
  /** What one picture costs, in words, for the report. */
  cost: string;
  /** Find or make a picture for the item and save it under `<deck>/` (never over a file already there); its path, or null. */
  find(item: GameItem, deck: Deck): Promise<string | null>;
}

export const PROVIDER_SWITCHES = { generate: 'YAPPED_PICTURES_GENERATE', web: DOWNLOAD_SWITCH } as const;
export const GENERATE_COST = 'one paid image from the cohost art painter (cohost/paint.ts: fal GPT Image 2.5 Sunburst, quality high, 1024x1024; price not recorded in the repo)';
export const WEB_COST = 'free downloads of openly licensed pictures (Wikimedia Commons, Openverse) plus one Gemini vision call (gemini-3.8-flash, cost unknown) per item; only with YAPPED_PICTURE_DOWNLOAD=licensed';

const on = (env: NodeJS.ProcessEnv, name: string) => env[name]?.trim().toLowerCase() === 'on';

/** Which providers are switched on: generation only with "on", downloads only with YAPPED_PICTURE_DOWNLOAD=licensed. */
export function providerSwitches(env: NodeJS.ProcessEnv = process.env): { generate: boolean; web: boolean } {
  return { generate: on(env, PROVIDER_SWITCHES.generate), web: pictureDownloadMode(env) === 'licensed' };
}

/** What to say when asking an image model for a card picture. No words in it: the board writes the name. */
export function generatePrompt(item: GameItem, deck: Deck): string {
  const kind = 'noun' in deck && deck.noun ? ` (a ${deck.noun})` : '';
  return `One clear, instantly recognisable picture of ${item.name}${kind}${item.blurb ? `: ${item.blurb}` : ''}. The subject fills most of a square frame, seen whole from one clear angle, on a plain light background. Bright, simple and bold, readable at a glance on a phone. No words, letters, logos or numbers anywhere in the picture.`;
}

/** How many pictures one run may paint: YAPPED_PICTURES_GENERATE_MAX, or 10 when it is unset or blank. */
export function generateLimit(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.YAPPED_PICTURES_GENERATE_MAX?.trim();
  if (!raw) return 10;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 10;
}

/**
 * Where a painted picture for the item goes: `<deck>/<item>.jpg`, or `<deck>/<item>-2.jpg` and so on when
 * a file is already there (one step one left unused, say because it is listed in rejected.json), so a file
 * on disk is never painted over. Null when no free name is found.
 */
export function freePicturePath(deckId: string, itemId: string, taken: (rel: string) => boolean = (rel) => fs.existsSync(pictureFile(rel) ?? '')): string | null {
  for (let n = 1; n <= 20; n++) {
    const rel = `${deckId}/${n === 1 ? itemId : `${itemId}-${n}`}.jpg`;
    if (!pictureFile(rel)) return null;
    if (!taken(rel)) return rel;
  }
  return null;
}

/**
 * The real providers that are switched on, in the order they are tried (the free one first). The paid
 * modules are only imported when a provider is actually used, so nothing about them loads in tests.
 */
export function switchedOnProviders(env: NodeJS.ProcessEnv = process.env): PictureProvider[] {
  const switches = providerSwitches(env);
  const out: PictureProvider[] = [];
  if (switches.web) {
    out.push({
      id: 'web',
      switchName: PROVIDER_SWITCHES.web,
      cost: WEB_COST,
      async find(item, deck) {
        const { findPicture } = await import('../game/pictures.js');
        return findPicture(item, deck);
      },
    });
  }
  if (switches.generate) {
    let left = generateLimit(env);
    out.push({
      id: 'generate',
      switchName: PROVIDER_SWITCHES.generate,
      cost: GENERATE_COST,
      async find(item, deck) {
        if (left <= 0) return null;
        left--;
        const [{ paint }, { ffmpeg }] = await Promise.all([import('../cohost/paint.js'), import('../ffmpeg.js')]);
        const rel = freePicturePath(deck.id, item.id);
        const out = rel && pictureFile(rel);
        if (!rel || !out) return null;
        const image = await paint(generatePrompt(item, deck), [], 'square');
        const src = path.join(os.tmpdir(), `yapped-painted-${process.pid}-${item.id}.png`);
        await fsp.writeFile(src, image);
        try {
          await fsp.mkdir(path.dirname(out), { recursive: true });
          await ffmpeg(['-i', src, '-vf', 'scale=512:512:force_original_aspect_ratio=increase,crop=512:512', '-frames:v', '1', '-update', '1', '-q:v', '3', out]);
        } finally {
          await fsp.rm(src, { force: true });
        }
        return rel;
      },
    });
  }
  return out;
}
