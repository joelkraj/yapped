import fsp from 'node:fs/promises';
import path from 'node:path';
import type { SegmentKind } from '@yapped/shared';
import { channelProblems, listChannels } from '../channels.js';
import { listPersonas } from '../cohost/persona.js';
import { deckChecks, decksDir, getDeck, hasPicture, redactChecks, showsPictures, summarise } from '../game/decks.js';
import { readProfiles } from '../learning/first-use.js';
import { readLearningInputs } from '../learning/sources.js';
import { liveModels } from '../live/cohost.js';
import { ideas, type Idea } from '../plan.js';
import { openPublishing } from '../publish/service.js';
import { voiceReady } from '../voice/fal-tts.js';
import type { HqDeckInput, HqInputs, HqSessionInput, LegacyPost, ShowInput } from './headquarters.js';

/**
 * Reading what the Today headquarters is built from. Every read here is a read: no folder is made, no
 * record migrated or synced, no provider asked. The publishing records are opened with openPublishing
 * (store, outbox and profiles, as plain readers), never with publishing(), which carries the old posts
 * file over and brings the channels in as profiles: both write.
 */

export interface HqDirs {
  now: number;
  timezone: string;
  projectsDir: string;
  publishingDir: string;
  editingDir: string;
}

/** What the headquarters reads besides the records, replaceable in a test. */
export interface HqSources {
  channels: () => Promise<{ id: string; name: string; uploadPostProfile?: string; problems: string[] }[]>;
  models: () => HqInputs['models'];
  readerReady: () => boolean;
  decks: () => Promise<HqDeckInput[]>;
  planned: () => Promise<Idea[]>;
}

export const hqSources: HqSources = {
  async channels() {
    const [channels, personas] = await Promise.all([listChannels(), listPersonas()]);
    const ids = personas.map((p) => p.id);
    return channels.map((c) => ({ id: c.id, name: c.name, ...(c.posting.profile ? { uploadPostProfile: c.posting.profile } : {}), problems: channelProblems(c, ids) }));
  },
  models: () => liveModels().map((m) => ({ id: m.id, label: m.label, ready: m.ready })),
  readerReady: voiceReady,
  async decks() {
    const files = (await fsp.readdir(decksDir).catch(() => [] as string[])).filter((f) => f.endsWith('.json'));
    const out: HqDeckInput[] = [];
    for (const f of files) {
      const deck = await getDeck(f.slice(0, -5)).catch(() => null);
      if (!deck) continue;
      const writtenAt = (await fsp.stat(path.join(decksDir, f)).catch(() => null))?.mtimeMs;
      const ready = showsPictures(deck) ? deck.items.filter((item) => hasPicture(item)).length : null;
      out.push({
        id: deck.id,
        title: summarise(deck).title,
        format: deck.format,
        // Counts only: the creator may be about to play this deck blind.
        pictures: ready === null ? null : { ready, missing: deck.items.length - ready },
        checks: redactChecks(deckChecks(deck, { writtenAt })),
      });
    }
    return out;
  },
  planned: ideas,
};

const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

async function readJson(file: string, unreadable: string[], label: string): Promise<Record<string, unknown> | undefined> {
  let text: string;
  try {
    text = await fsp.readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') unreadable.push(label);
    return undefined;
  }
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    unreadable.push(label);
    return undefined;
  }
}

/** Whether a session is a live one, how its edit stands (produce.json), and its long-show review queue. */
export async function sessionMore(projectsDir: string, sessionId: string, unreadable: string[]): Promise<HqSessionInput> {
  const dir = path.join(projectsDir, sessionId);
  const live = await fsp.stat(path.join(dir, 'session.json')).then(
    () => true,
    () => false,
  );
  const produce = await readJson(path.join(dir, 'produce.json'), unreadable, `${sessionId}/produce.json`);
  const long = produce?.long as { queue?: unknown } | undefined;
  let queue: HqSessionInput['queue'] = null;
  if (long) {
    const rel = str(long.queue) ?? 'production/long/queue.json';
    const q = await readJson(path.join(dir, ...rel.split('/')), unreadable, `${sessionId}/${rel}`);
    if (q) {
      const entries = Array.isArray(q.entries) ? (q.entries as { status?: unknown }[]) : [];
      const n = (status: string) => entries.filter((e) => e.status === status).length;
      queue = { proposed: n('proposed'), alternatives: n('alternative'), belowBar: n('below-bar'), ...(str(q.nothing) ? { nothing: str(q.nothing)! } : {}) };
    }
  }
  const episode = await fsp.stat(path.join(dir, 'episode', 'episode.mp4')).then(
    () => true,
    () => false,
  );
  return {
    live,
    produce: produce ? { ...(str(produce.status) ? { status: str(produce.status)! } : {}), ...(str(produce.step) ? { step: str(produce.step)! } : {}), ...(str(produce.error) ? { error: str(produce.error)! } : {}), episode: episode || !!produce.episode, long: !!long } : null,
    queue,
  };
}

/** The old posts file (projects/_posting/posts.json), for its schedule and its decisions. */
export async function readLegacyPosts(projectsDir: string, unreadable: string[]): Promise<LegacyPost[]> {
  const posts = await readJson(path.join(projectsDir, '_posting', 'posts.json'), unreadable, '_posting/posts.json');
  return Object.values(posts ?? {}).flatMap((p) => {
    const post = p as Record<string, unknown> | null;
    const key = str(post?.key);
    return key ? [{ key, title: str(post?.title) ?? key, status: str(post?.status) ?? 'unknown', ...(str(post?.at) ? { at: str(post?.at)! } : {}) }] : [];
  });
}

const KINDS = new Set<SegmentKind>(['challenge', 'conversation', 'chat', 'break']);

/** Every show's rundown and whether it has run, from projects/_shows/<id>/show.json. */
export async function readShowRundowns(projectsDir: string, unreadable: string[]): Promise<ShowInput[]> {
  const root = path.join(projectsDir, '_shows');
  const out: ShowInput[] = [];
  for (const id of (await fsp.readdir(root).catch(() => [] as string[])).sort()) {
    const s = await readJson(path.join(root, id, 'show.json'), unreadable, `_shows/${id}/show.json`);
    if (!s) continue;
    const rundown = (s.rundown ?? {}) as { title?: unknown; segments?: unknown };
    const segments = (Array.isArray(rundown.segments) ? (rundown.segments as Record<string, unknown>[]) : []).flatMap((g) =>
      str(g.id) && KINDS.has(g.kind as SegmentKind)
        ? [{ id: str(g.id)!, kind: g.kind as SegmentKind, title: str(g.title) ?? str(g.id)!, ...(str(g.deckId) ? { deckId: str(g.deckId)! } : {}), ...(num(g.budgetSec) ? { budgetSec: num(g.budgetSec)! } : {}) }]
        : [],
    );
    out.push({
      id,
      title: str(rundown.title) ?? id,
      // An old record without the flag was not a rehearsal anyone chose.
      rehearsal: s.rehearsal === true,
      createdAt: num(s.createdAt) ?? null,
      begunAt: num(s.begunAt) ?? null,
      endedAt: num(s.endedAt) ?? null,
      segments,
    });
  }
  return out;
}

export async function readHqInputs(dirs: HqDirs, sources: HqSources = hqSources): Promise<HqInputs> {
  const pub = openPublishing(dirs.publishingDir);
  const learning = await readLearningInputs({ store: pub.store, projectsDir: dirs.projectsDir, editingDir: dirs.editingDir, now: dirs.now });
  const unreadable = [...learning.unreadable];
  const [{ profiles, destinations }, control, legacy, shows, channels, decks, planned] = await Promise.all([
    readProfiles(pub.store, unreadable),
    pub.outbox.control().catch(() => {
      unreadable.push('_publishing/control.json');
      return null;
    }),
    readLegacyPosts(dirs.projectsDir, unreadable),
    readShowRundowns(dirs.projectsDir, unreadable),
    sources.channels(),
    sources.decks(),
    sources.planned().catch(() => [] as Idea[]),
  ]);
  const more: Record<string, HqSessionInput> = {};
  for (const id of Object.keys(learning.sessions)) more[id] = await sessionMore(dirs.projectsDir, id, unreadable);
  return {
    now: dirs.now,
    timezone: dirs.timezone,
    decks,
    models: sources.models(),
    readerReady: sources.readerReady(),
    planned,
    channels,
    sessions: learning.sessions,
    more,
    items: learning.items,
    summary: { paused: !!control?.paused, ...(control?.authBlocked ? { authBlocked: { at: control.authBlocked.at, detail: control.authBlocked.detail } } : {}) },
    skips: learning.skips,
    legacy,
    migrated: Object.keys(control?.migrations ?? {}).some((k) => k.startsWith('legacy-posts-')),
    profiles,
    destinations,
    shows,
    unreadable: [...new Set(unreadable)],
  };
}
