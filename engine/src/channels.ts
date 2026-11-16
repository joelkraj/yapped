import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { repoRoot } from './config.js';
import { env } from './env.js';

/**
 * A channel is one show: its cohost, its accounts, when it posts, and what it has learned about what
 * gets posted. Every session, Short, post and verdict belongs to one.
 *
 * Channels live in channels/<id>.json. With no files there is one channel, "main", made from the
 * settings in .env, so a single-channel setup needs no extra file.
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
  posting: {
    /** The Upload-Post profile this channel's accounts are connected to. */
    profile?: string;
    platforms: string[];
    /** Times of day, local, like "17:00". */
    times: string[];
    tiktokPrivacy?: string;
  };
}

export const channelsDir = path.join(repoRoot, 'channels');
const ID = /^[a-z0-9-]{1,40}$/;
const list = (value: string | undefined, fallback: string) => (value ?? fallback).split(',').map((s) => s.trim()).filter(Boolean);

function fromEnv(): Channel {
  return {
    id: 'main',
    name: env('YAPPED_CHANNEL_NAME') ?? 'Main',
    persona: env('YAPPED_PERSONA') ?? 'gremlin',
    creator: env('YAPPED_CREATOR') ?? 'Me',
    shortsPerSession: Number(env('YAPPED_SHORTS_PER_SESSION')) || 4,
    posting: {
      profile: env('UPLOAD_POST_PROFILE'),
      platforms: list(env('YAPPED_POST_PLATFORMS'), 'tiktok,youtube,instagram').map((p) => p.toLowerCase()),
      times: list(env('YAPPED_POST_TIMES'), '12:00,17:00,20:00'),
      tiktokPrivacy: env('YAPPED_TIKTOK_PRIVACY'),
    },
  };
}

export async function listChannels(): Promise<Channel[]> {
  const base = fromEnv();
  const files = (await fsp.readdir(channelsDir).catch(() => [])).filter((f) => f.endsWith('.json')).sort();
  const channels: Channel[] = [];
  for (const file of files) {
    const id = file.slice(0, -5);
    if (!ID.test(id)) continue;
    try {
      const raw = JSON.parse(await fsp.readFile(path.join(channelsDir, file), 'utf8')) as Partial<Channel>;
      // Anything a channel file leaves out falls back to the .env settings.
      channels.push({ ...base, ...raw, id, name: raw.name ?? id, posting: { ...base.posting, profile: undefined, ...raw.posting } });
    } catch {
      // A broken channel file is skipped, not fatal.
    }
  }
  return channels.length ? channels : [base];
}

export async function getChannel(id?: string): Promise<Channel> {
  const channels = await listChannels();
  return channels.find((c) => c.id === id) ?? channels[0]!;
}

/** What a session was recorded as. Sessions from before channels existed belong to the first channel. */
export interface SessionInfo {
  channel: string;
  persona?: string;
  creator?: string;
}

export async function sessionInfo(projectDir: string): Promise<SessionInfo> {
  try {
    return JSON.parse(await fsp.readFile(path.join(projectDir, 'session.json'), 'utf8')) as SessionInfo;
  } catch {
    return { channel: (await getChannel()).id };
  }
}

export async function writeSessionInfo(projectDir: string, info: SessionInfo) {
  if (!fs.existsSync(path.join(projectDir, 'session.json'))) await fsp.writeFile(path.join(projectDir, 'session.json'), JSON.stringify(info, null, 2));
}

/** Where a channel's verdicts on past cuts are kept. The first channel keeps the original file. */
export const tasteFileFor = (channelId: string) => path.join(repoRoot, 'editing', channelId === 'main' ? 'taste.jsonl' : `taste-${channelId}.jsonl`);
