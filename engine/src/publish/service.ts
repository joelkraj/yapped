import path from 'node:path';
import { listChannels, type Channel } from '../channels.js';
import { projectsDir } from '../config.js';
import { env } from '../env.js';
import { holdForAccount } from './dispatch.js';
import { migrateLegacyPosts } from './legacy.js';
import { Outbox, type OutboxOptions } from './outbox.js';
import { defaultTimezone, Profiles, syncChannels } from './profiles.js';
import { JsonStore } from './store.js';

/**
 * The engine's publishing records, opened once: projects/_publishing/, with the old posts file carried
 * over (once, and never sent again) and the channels' posting settings brought in as profiles.
 *
 * If the old posts file cannot be read, opening fails, and keeps failing until it is fixed: posting with
 * a history this computer cannot read is how a post goes out twice.
 */

export interface Publishing {
  store: JsonStore;
  outbox: Outbox;
  profiles: Profiles;
}

export const publishingDir = () => path.join(projectsDir, '_publishing');
export const legacyPostsFile = () => path.join(projectsDir, '_posting', 'posts.json');

export function openPublishing(root: string, opts: OutboxOptions = {}): Publishing {
  const store = new JsonStore(root);
  return { store, outbox: new Outbox(store, opts), profiles: new Profiles(store, opts.now) };
}

let opened: { root: string; ready: Promise<Publishing> } | undefined;

export async function publishing(): Promise<Publishing> {
  const root = publishingDir();
  if (!opened || opened.root !== root) {
    const ready = (async () => {
      const pub = openPublishing(root);
      await migrateLegacyPosts(pub.outbox, legacyPostsFile(), { timezone: defaultTimezone(env('YAPPED_TIMEZONE')) });
      return pub;
    })();
    opened = { root, ready };
    ready.catch(() => {
      if (opened?.ready === ready) opened = undefined;
    });
  }
  const pub = await opened.ready;
  await bringInChannels(pub);
  return pub;
}

/** Bring the channels' posting settings in, and hold the work bound to any account a channel now names differently. */
export async function bringInChannels(pub: Publishing, channels?: Channel[]): Promise<void> {
  const replaced = await syncChannels(pub.profiles, channels ?? (await listChannels()), env('YAPPED_TIMEZONE'));
  for (const id of replaced) await holdForAccount(pub.outbox, id);
}
