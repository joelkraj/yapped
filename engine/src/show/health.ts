import type { HealthState, LiveEvent } from '@yapped/shared';
import type { ChatReaderStatus } from './chat-desk.js';

/**
 * The show's health, one line per thing that can fail on its own: OBS's output, the OBS control
 * connection, the local recording, the disk, the cohost's voice, its listening, the chat, Restream, and
 * each destination.
 *
 * Two rules. What has not been measured is 'unknown', and what was measured a while ago is 'stale':
 * neither is ever shown as fine. And one thing working is never taken as proof of another: a chat feed
 * that is connected says nothing about whether a stream reaches anyone, the OBS control socket being up
 * says nothing about OBS's output, and OBS sending a stream says nothing about any destination being live.
 * Yapped cannot see whether a destination is live, so every destination stays 'unknown' and says so.
 */

/** An observation older than this is stale. */
export const STALE_MS = 120_000;
/** The recording counts as stopped when nothing has been written for this long (the camera sends a piece a second). */
export const RECORDING_STALL_MS = 5000;
/** Below this much free space a recording is in danger; below the lower one it is about to fail. */
const DISK_LOW_BYTES = 25 * 1024 ** 3;
const DISK_CRITICAL_BYTES = 5 * 1024 ** 3;

// ---------- What live sessions show of the voice and the listening ----------

interface Observed {
  /** The latest health the session itself reported, per component. */
  reported: Partial<Record<'voice' | 'listening', HealthState>>;
  /** When the cohost last finished a line, and the creator was last heard. */
  spokeAt: number | null;
  heardAt: number | null;
  openedAt: number;
}

/** What live sessions have shown, by connection. Only open connections are here. */
export function createLiveWatch(now: () => number = () => Date.now()) {
  const open = new Map<string, Observed>();
  return {
    opened(id: string) {
      if (!open.has(id)) open.set(id, { reported: {}, spokeAt: null, heardAt: null, openedAt: now() });
    },
    closed(id: string) {
      open.delete(id);
    },
    event(id: string, event: LiveEvent) {
      const seen = open.get(id);
      if (!seen) return;
      if (event.type === 'health' && (event.health.component === 'voice' || event.health.component === 'listening')) seen.reported[event.health.component] = { ...event.health };
      else if (event.type === 'cohost-done') seen.spokeAt = now();
      else if (event.type === 'you-text') seen.heardAt = now();
    },
    /** The voice and listening lines, from the newest open session. */
    health(at = now()): HealthState[] {
      const newest = [...open.values()].sort((a, b) => b.openedAt - a.openedAt)[0];
      if (!newest) {
        return [
          { component: 'voice', state: 'unknown', detail: 'No live session is open.', at },
          { component: 'listening', state: 'unknown', detail: 'No live session is open.', at },
        ];
      }
      const line = (component: 'voice' | 'listening', activityAt: number | null, did: string, notYet: string): HealthState => {
        const reported = newest.reported[component];
        // A problem the session reported stands until something newer shows otherwise.
        if (reported && (activityAt === null || reported.at >= activityAt)) {
          if (at - reported.at > STALE_MS && reported.state === 'ok') return { component, state: 'stale', detail: `Last reported fine ${Math.round((at - reported.at) / 1000)} s ago.`, at: reported.at };
          return { ...reported, component };
        }
        if (activityAt === null) return { component, state: 'unknown', detail: notYet, at };
        const ago = Math.round((at - activityAt) / 1000);
        if (at - activityAt > STALE_MS) return { component, state: 'stale', detail: `Nothing for ${Math.round(ago / 60)} min: it may only be quiet.`, at: activityAt };
        return { component, state: 'ok', detail: `${did} ${ago} s ago.`, at: activityAt };
      };
      return [
        line('voice', newest.spokeAt, 'The cohost last spoke', 'Connected; the cohost has not spoken yet.'),
        line('listening', newest.heardAt, 'You were last heard', 'Connected; nothing heard from you yet.'),
      ];
    },
    count: () => open.size,
  };
}

export type LiveWatch = ReturnType<typeof createLiveWatch>;
export const liveWatch = createLiveWatch();

// ---------- One line each ----------

export interface RecordingSample {
  sessionId: string;
  /** False when the engine has no open recording by that id. */
  open: boolean;
  bytes: number;
  /** When the byte count was last seen to grow (epoch ms), or null if it never has. */
  grewAt: number | null;
  startedAt: number;
}

export function recordingHealth(sample: RecordingSample | null, at: number): HealthState {
  if (!sample) return { component: 'recording', state: 'unknown', detail: 'The studio is not recording, or did not say which recording.', at };
  if (!sample.open) return { component: 'recording', state: 'down', detail: 'The engine has no open recording by that id: it has ended, or the engine restarted.', at };
  if (sample.grewAt === null) return { component: 'recording', state: 'unknown', detail: 'Open, nothing written yet.', at };
  const quiet = at - sample.grewAt;
  const mb = (sample.bytes / 1024 ** 2).toFixed(0);
  if (quiet > RECORDING_STALL_MS) return { component: 'recording', state: 'down', detail: `Nothing written for ${Math.round(quiet / 1000)} s (${mb} MB so far).`, at: sample.grewAt };
  return { component: 'recording', state: 'ok', detail: `${mb} MB written, the last of it ${Math.round(quiet / 1000)} s ago.`, at: sample.grewAt };
}

export function diskHealth(freeBytes: number | null, at: number, bytesPerSec: number | null = null): HealthState {
  if (freeBytes === null) return { component: 'disk', state: 'unknown', detail: 'The free space could not be read.', at };
  const gb = freeBytes / 1024 ** 3;
  const hours = bytesPerSec && bytesPerSec > 0 ? ` (about ${(freeBytes / bytesPerSec / 3600).toFixed(1)} h at the rate this recording is written)` : '';
  if (freeBytes < DISK_CRITICAL_BYTES) return { component: 'disk', state: 'down', detail: `${gb.toFixed(1)} GB free${hours}: about to run out.`, at };
  if (freeBytes < DISK_LOW_BYTES) return { component: 'disk', state: 'degraded', detail: `${gb.toFixed(1)} GB free${hours}: low.`, at };
  return { component: 'disk', state: 'ok', detail: `${gb.toFixed(0)} GB free${hours}.`, at };
}

export function chatHealth(reader: ChatReaderStatus, liveOpen: number, at: number): HealthState {
  const caveat = 'A chat being read does not show that any stream is live.';
  if (liveOpen === 0) return { component: 'chat', state: 'unknown', detail: 'No live session is open, so no chat is being read.', at };
  if (reader.problem) return { component: 'chat', state: 'down', detail: `Not being read: ${reader.problem}.`, at: reader.at ?? at };
  if (!reader.reading) return { component: 'chat', state: 'unknown', detail: 'The chat is not being read in this session.', at };
  const where = reader.places.length ? ` from ${reader.places.join(', ')}` : '';
  if (reader.lastMessageAt !== null && at - reader.lastMessageAt > 10 * 60_000) return { component: 'chat', state: 'stale', detail: `Reading${where}; nothing written for ${Math.round((at - reader.lastMessageAt) / 60_000)} min. ${caveat}`, at: reader.lastMessageAt };
  return { component: 'chat', state: 'ok', detail: `Reading${where}${reader.lastMessageAt ? `, last message ${Math.round((at - reader.lastMessageAt) / 1000)} s ago` : ''}. ${caveat}`, at: reader.lastMessageAt ?? reader.at ?? at };
}

/** A destination as Restream lists it: whether it is switched on there, never whether it is live. */
export interface Destination {
  id: string;
  name: string;
  platform: string;
  enabled: boolean;
}

export function restreamHealth(status: { configured: boolean; connected: boolean } | null, at: number): HealthState {
  if (!status?.configured) return { component: 'restream', state: 'unknown', detail: 'Restream is not set up in Yapped.', at };
  if (!status.connected) return { component: 'restream', state: 'unknown', detail: 'Not signed in to Restream from Yapped.', at };
  return { component: 'restream', state: 'unknown', detail: "Signed in. Whether Restream's ingest is receiving OBS's stream is not reported to Yapped: check Restream's dashboard.", at };
}

export function destinationHealth(destinations: Destination[] | null, at: number): HealthState[] {
  if (!destinations) return [{ component: 'destination', state: 'unknown', detail: "Yapped cannot list the destinations: sign in to Restream, or check Restream's dashboard.", at }];
  if (!destinations.length) return [{ component: 'destination', state: 'unknown', detail: 'Restream lists no destinations.', at }];
  return destinations.map((d) => ({
    component: 'destination' as const,
    id: d.id,
    state: 'unknown' as const,
    detail: `${d.name} (${d.platform}): ${d.enabled ? 'switched on in Restream' : 'switched off in Restream'}. Whether it is live is not reported to Yapped.`,
    at,
  }));
}

/** OBS's two lines when OBS control is off: nothing is known, and that is said. */
export function obsOffHealth(at: number): HealthState[] {
  return [
    { component: 'obs-control', state: 'unknown', detail: 'OBS control is off (YAPPED_OBS is not on).', at },
    { component: 'obs-output', state: 'unknown', detail: "OBS is not read while its control is off. Look at OBS's own window.", at },
  ];
}

// ---------- Restream's destination list ----------

type Fetch = (url: string, init: { headers: Record<string, string> }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/** Restream's numbers for the places it streams to, as its channel list gives them. */
const PLATFORMS: Record<number, string> = { 1: 'Twitch', 5: 'YouTube', 37: 'Facebook', 38: 'Facebook', 39: 'Facebook', 46: 'LinkedIn', 63: 'Kick', 70: 'X', 77: 'TikTok' };

/**
 * The destinations switched on and off in Restream, read with the creator's Restream sign-in. Only read
 * when asked for by the studio, at most once a minute, and never by a test (which passes its own fetch).
 */
export async function readDestinations(token: string, doFetch: Fetch): Promise<Destination[]> {
  const res = await doFetch('https://api.restream.io/v2/user/channel/all', { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`Restream answered ${res.status}`);
  const body = (await res.json()) as unknown;
  if (!Array.isArray(body)) throw new Error('Restream sent something that is not a list');
  return body.slice(0, 50).map((raw) => {
    const c = (raw ?? {}) as { id?: unknown; displayName?: unknown; streamingPlatformId?: unknown; enabled?: unknown };
    const platform = typeof c.streamingPlatformId === 'number' ? (PLATFORMS[c.streamingPlatformId] ?? `platform ${c.streamingPlatformId}`) : 'unknown platform';
    return { id: String(c.id ?? ''), name: String(c.displayName ?? 'Unnamed').slice(0, 80), platform, enabled: c.enabled === true };
  });
}
