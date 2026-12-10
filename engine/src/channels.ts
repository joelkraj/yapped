import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { repoRoot } from './config.js';
import { env } from './env.js';
import { UserError } from './http-util.js';
import type { ContentKind } from '@yapped/shared';

/**
 * A channel is one show: its cohost, its accounts, when it posts, and what it has learned about what
 * gets posted. Every session, Short, post and verdict belongs to one.
 *
 * Channels live in channels/<id>.json. There is always a channel called "main", made from the settings
 * in .env (a channels/main.json changes it), so a single-channel setup needs no file, and sessions
 * recorded before channels existed have somewhere to belong.
 */
export interface Channel {
  id: string;
  name: string;
  /** The cohost's persona id. */
  persona: string;
  /** The creator's name in captions and scripts. */
  creator: string;
  /** How many Shorts to cut from each session. */
  shortsPerSession: number;
  /**
   * Autopilot: post this channel's best Shorts without a tap, up to `perDay` in a day. Off unless the
   * creator switches it on. Shorts the reviewer doubted, and full episodes, always wait for the creator.
   * `kinds` says which Shorts it may post (the game kept whole and its parts, great moments); left out, it
   * covers every Shorts kind that clears the bar (AUTOPILOT_KINDS).
   */
  autopost?: { on: boolean; perDay: number; kinds?: AutopilotKind[] };
  /** The kinds of game this show plays ("who-am-i"). Empty or missing means any. */
  formats?: string[];
  /**
   * How the cohost may talk on this show: "clean" (no swearing at all, not even stand-ins: a family
   * profile) or "soft" (stand-in swears at most). Missing: the persona's own. See cohost/revision.ts.
   */
  language?: 'clean' | 'soft';
  posting: {
    /** The Upload-Post profile this channel's accounts are connected to. */
    profile?: string;
    platforms: string[];
    /** Times of day, local, like "17:00". */
    times: string[];
    tiktokPrivacy?: string;
  };
}

/** The kinds of Short autopilot can post: a game kept whole (and its parts), and a great moment. Never an episode. */
export type AutopilotKind = Extract<ContentKind, 'moment' | 'whole-game'>;
export const AUTOPILOT_KINDS: AutopilotKind[] = ['whole-game', 'moment'];

/** A list of autopilot kinds as sent or stored: undefined when it is not a list, an error when it names anything else. */
export function autopilotKinds(value: unknown): AutopilotKind[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw new UserError('Give the kinds as a list, like ["whole-game", "moment"].');
  const wrong = value.find((k) => !(AUTOPILOT_KINDS as unknown[]).includes(k));
  if (wrong !== undefined) throw new UserError(`Autopilot cannot post "${String(wrong)}": only whole games and great moments. Full episodes always wait for you.`);
  return AUTOPILOT_KINDS.filter((k) => value.includes(k));
}

/** A channel file's autopost as read: anything missing or wrong is the default, never an error. */
function autopostIn(raw: unknown): Channel['autopost'] | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const a = raw as { on?: unknown; perDay?: unknown; kinds?: unknown };
  let kinds: AutopilotKind[] | undefined;
  try {
    kinds = autopilotKinds(a.kinds);
  } catch {
    kinds = undefined;
  }
  return { on: a.on === true, perDay: Math.min(10, Math.max(1, Math.round(Number(a.perDay)) || 3)), ...(kinds ? { kinds } : {}) };
}

export const channelsDir = process.env.YAPPED_CHANNELS ?? path.join(repoRoot, 'channels');
const ID = /^[a-z0-9-]{1,40}$/;
const list = (value: string | undefined, fallback: string) => (value ?? fallback).split(',').map((s) => s.trim()).filter(Boolean);

/** A language as written ("Clean", "soft "), or undefined for anything but clean or soft. */
const languageIn = (value: unknown): 'clean' | 'soft' | undefined => {
  const v = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return v === 'clean' || v === 'soft' ? v : undefined;
};

function fromEnv(): Channel {
  return {
    id: 'main',
    name: env('YAPPED_CHANNEL_NAME') ?? 'Main',
    persona: env('YAPPED_PERSONA') ?? 'gremlin',
    creator: env('YAPPED_CREATOR') ?? 'Me',
    shortsPerSession: Number(env('YAPPED_SHORTS_PER_SESSION')) || 4,
    ...(languageIn(env('YAPPED_LANGUAGE')) ? { language: languageIn(env('YAPPED_LANGUAGE'))! } : {}),
    posting: {
      profile: env('UPLOAD_POST_PROFILE'),
      platforms: list(env('YAPPED_POST_PLATFORMS'), 'tiktok,youtube,instagram,facebook').map((p) => p.toLowerCase()),
      times: list(env('YAPPED_POST_TIMES'), '12:00,17:00,20:00'),
      tiktokPrivacy: env('YAPPED_TIKTOK_PRIVACY'),
    },
  };
}

export async function listChannels(): Promise<Channel[]> {
  const base = fromEnv();
  const files = (await fsp.readdir(channelsDir).catch(() => [])).filter((f) => f.endsWith('.json')).sort();
  const channels: Channel[] = [base];
  for (const file of files) {
    const id = file.slice(0, -5);
    if (!ID.test(id)) continue;
    try {
      const raw = JSON.parse(await fsp.readFile(path.join(channelsDir, file), 'utf8')) as Partial<Channel>;
      const autopost = autopostIn(raw.autopost);
      if (autopost) raw.autopost = autopost;
      else delete raw.autopost;
      // Anything a channel file leaves out falls back to the .env settings.
      if (id === 'main') channels[0] = { ...base, ...raw, id, posting: { ...base.posting, ...raw.posting } };
      // Another channel never borrows main's accounts: with no profile of its own it cannot post.
      else channels.push({ ...base, ...raw, id, name: raw.name ?? id, posting: { ...base.posting, profile: undefined, ...raw.posting } });
    } catch {
      // A broken channel file is skipped, not fatal.
    }
  }
  return channels;
}

const TIME = /^([01]?\d|2[0-3]):[0-5]\d$/;
const clean = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

/** The language a channel is saved with: what was sent, else what it had. Anything but "clean" or "soft" is none. */
const languageSet = (input: Partial<Channel>, existing?: Channel) => {
  const value = 'language' in input ? input.language : existing?.language;
  return value === 'clean' || value === 'soft' ? value : undefined;
};

/** The autopilot kinds a channel is saved with: what was sent, else what it had; none means the default. */
const kindsSet = (input: Partial<Channel>, existing?: Channel) => (input.autopost && 'kinds' in input.autopost ? autopilotKinds(input.autopost.kinds) : existing?.autopost?.kinds);

/**
 * Set only which kinds a channel's autopilot may post, in its file: nothing else in it changes, and
 * autopilot is never switched on or off by this. Main with no file gets one holding just this, so its
 * settings still come from .env.
 */
export async function setAutopostKinds(id: string, kinds: unknown): Promise<AutopilotKind[]> {
  if (!ID.test(id)) throw new UserError('That is not a channel.');
  const list = autopilotKinds(kinds);
  if (!list) throw new UserError('Give the kinds as a list, like ["whole-game", "moment"].');
  const file = path.join(channelsDir, `${id}.json`);
  let raw: Record<string, unknown> = {};
  try {
    raw = JSON.parse(await fsp.readFile(file, 'utf8')) as Record<string, unknown>;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw new UserError(`The channel file for "${id}" cannot be read, so it is left as it is.`);
    if (id !== 'main') throw new UserError(`There is no channel called "${id}".`, 404);
  }
  const was = raw.autopost && typeof raw.autopost === 'object' ? (raw.autopost as Record<string, unknown>) : {};
  raw.autopost = { ...was, kinds: list };
  await fsp.mkdir(channelsDir, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(raw, null, 2));
  await fsp.rename(tmp, file);
  return list;
}

/** Create a channel or change one. The id is made from the name the first time and never changes after. */
export async function saveChannel(input: Partial<Channel> & { posting?: Partial<Channel['posting']> }, personas: string[]): Promise<Channel> {
  const name = clean(input.name, 40);
  if (!name) throw new UserError('A channel needs a name.');
  const id = clean(input.id, 40) || name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (!ID.test(id)) throw new UserError('That name cannot be used for a channel. Use letters and numbers.');
  const existing = (await listChannels()).find((c) => c.id === id);
  if (!input.id && existing) throw new UserError(`There is already a channel called "${existing.name}".`);
  const persona = clean(input.persona, 40) || existing?.persona || '';
  if (!personas.includes(persona)) throw new UserError('Pick a cohost for this channel.');
  const times = (input.posting?.times ?? existing?.posting.times ?? []).map((t) => String(t).trim()).filter(Boolean);
  const wrong = times.find((t) => !TIME.test(t));
  if (wrong) throw new UserError(`"${wrong}" is not a time of day. Use the 24-hour form, like 17:00.`);
  const platforms = (input.posting?.platforms ?? existing?.posting.platforms ?? []).map((p) => String(p).toLowerCase()).filter((p) => ['tiktok', 'youtube', 'instagram', 'facebook'].includes(p));
  const channel: Channel = {
    id,
    name,
    persona,
    creator: clean(input.creator, 24) || existing?.creator || 'Me',
    shortsPerSession: Math.min(8, Math.max(1, Math.round(Number(input.shortsPerSession) || existing?.shortsPerSession || 4))),
    autopost: {
      on: (input.autopost?.on ?? existing?.autopost?.on) === true,
      perDay: Math.min(10, Math.max(1, Math.round(Number(input.autopost?.perDay ?? existing?.autopost?.perDay) || 3))),
      ...(kindsSet(input, existing) ? { kinds: kindsSet(input, existing)! } : {}),
    },
    formats: (input.formats ?? existing?.formats ?? []).map((f) => clean(f, 40)).filter(Boolean),
    // (Sent empty, it goes back to the persona's own.)
    ...(languageSet(input, existing) ? { language: languageSet(input, existing)! } : {}),
    posting: {
      profile: clean(input.posting?.profile, 80) || undefined,
      platforms,
      times: [...new Set(times)].sort(),
      tiktokPrivacy: clean(input.posting?.tiktokPrivacy, 40) || existing?.posting.tiktokPrivacy,
    },
  };
  await fsp.mkdir(channelsDir, { recursive: true });
  await fsp.writeFile(path.join(channelsDir, `${id}.json`), JSON.stringify(channel, null, 2));
  return channel;
}

/** What stops a channel from working end to end, in plain words. Empty when nothing does. */
export function channelProblems(channel: Channel, personas: string[]): string[] {
  const problems: string[] = [];
  if (!personas.includes(channel.persona)) problems.push(`Its cohost, "${channel.persona}", does not exist.`);
  else if (!fs.existsSync(path.join(repoRoot, 'personas', `${channel.persona}-avatar`))) problems.push('Its cohost has no art yet, so its Shorts cannot be made.');
  if (!channel.posting.profile) problems.push('It has no Upload-Post profile, so it cannot post.');
  return problems;
}

/**
 * A channel, falling back to the first (main) for an unknown id. Kept for reading old sessions and their
 * settings; publishing never uses it, because an unknown show must not be posted as main.
 */
export async function getChannel(id?: string): Promise<Channel> {
  const channels = await listChannels();
  return channels.find((c) => c.id === id) ?? channels[0]!;
}

/** The channel with exactly this id, or undefined. Publishing and autopilot use this one. */
export async function findChannel(id?: string): Promise<Channel | undefined> {
  if (!id) return undefined;
  return (await listChannels()).find((c) => c.id === id);
}

/** What a session was recorded as. Sessions from before channels existed belong to the first channel. */
export interface SessionInfo {
  channel: string;
  /** Recorded by an automated test, not by the creator: never cut by itself, and never posted by autopilot. */
  test?: boolean;
  persona?: string;
  /** Which version of the persona it ran ("v1", "v2"): see cohost/revision.ts. Missing on sessions from before 2026-12-05 (v1). */
  personaVersion?: string;
  creator?: string;
}

export async function sessionInfo(projectDir: string): Promise<SessionInfo> {
  try {
    return JSON.parse(await fsp.readFile(path.join(projectDir, 'session.json'), 'utf8')) as SessionInfo;
  } catch {
    return { channel: 'main' };
  }
}

export async function writeSessionInfo(projectDir: string, info: SessionInfo) {
  if (!fs.existsSync(path.join(projectDir, 'session.json'))) await fsp.writeFile(path.join(projectDir, 'session.json'), JSON.stringify(info, null, 2));
}

/** Where a channel's verdicts on past cuts are kept. The first channel keeps the original file. */
export const tasteFileFor = (channelId: string) => path.join(process.env.YAPPED_EDITING ?? path.join(repoRoot, 'editing'), channelId === 'main' ? 'taste.jsonl' : `taste-${channelId}.jsonl`);
