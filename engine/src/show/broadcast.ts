import type { HealthState, PreflightItem, PreflightReport } from '@yapped/shared';
import type { Destination } from './health.js';
import type { ObsState } from './obs.js';
import type { ShowRecord } from './shows.js';

/**
 * The broadcast preflight: everything that has to be true before a stream is started, said plainly,
 * with the destinations it would go to. Starting a broadcast is one deliberate action after reading this;
 * a show is in rehearsal (recording only) until Joel turns that off, and nothing starts a stream for him.
 */

export interface PreflightInputs {
  at: number;
  show: ShowRecord | null;
  health: HealthState[];
  /** OBS control's state, or null when OBS control is off. */
  obs: ObsState | null;
  /** OBS's stream settings, or null when they could not be read. Never holds the stream key. */
  stream: { configured: boolean; type: string; server: string | null } | null;
  /** The program page's address for OBS, or null when it is not being served. */
  program: { url: string } | null;
  /** What Restream lists, or null when it cannot be read. */
  destinations: Destination[] | null;
}

export interface Preflight extends PreflightReport {
  /** Whether the Start broadcast button may be pressed (it still needs a deliberate confirm). */
  canStart: boolean;
  /** What stands in the way, in plain words. */
  blockers: string[];
  destinations: Destination[] | null;
}

export function preflight(input: PreflightInputs): Preflight {
  const items: PreflightItem[] = [];
  const healthOf = (component: string) => input.health.find((h) => h.component === component);

  const obsReady = input.obs?.status === 'ready';
  items.push(
    obsReady
      ? { id: 'obs-control', label: 'OBS control', state: 'ok', detail: input.obs!.detail }
      : { id: 'obs-control', label: 'OBS control', state: 'fail', detail: input.obs ? input.obs.detail : 'OBS control is off.', fix: input.obs ? 'Open OBS, with its WebSocket server on.' : 'Set YAPPED_OBS=on and OBS_WEBSOCKET_PASSWORD, then restart the engine.' },
  );

  if (!input.stream) items.push({ id: 'stream-settings', label: 'Stream settings in OBS', state: 'unknown', detail: 'They could not be read.', fix: 'Connect OBS control, then check again.' });
  else if (!input.stream.configured) items.push({ id: 'stream-settings', label: 'Stream settings in OBS', state: 'fail', detail: 'OBS has no stream server and key set.', fix: "In OBS: Settings, Stream: choose Restream and paste Restream's stream key." });
  else items.push({ id: 'stream-settings', label: 'Stream settings in OBS', state: 'ok', detail: `Set (${input.stream.type}${input.stream.server ? `, ${input.stream.server}` : ''}).` });

  if (input.obs?.streaming) items.push({ id: 'already-streaming', label: 'Stream', state: 'warn', detail: 'OBS says it is already streaming.' });

  if (!input.show) items.push({ id: 'rehearsal', label: 'Show', state: 'fail', detail: 'No show is armed.', fix: 'Choose a show in the Show panel.' });
  else if (input.show.rehearsal) items.push({ id: 'rehearsal', label: 'Rehearsal', state: 'fail', detail: 'Rehearsal is on: the program is recorded, never streamed.', fix: 'Turn rehearsal off when you mean to go live.' });
  else items.push({ id: 'rehearsal', label: 'Rehearsal', state: 'ok', detail: 'Off: this show may be streamed.' });

  items.push(input.program ? { id: 'program', label: 'Program page', state: 'ok', detail: 'Served for OBS.' } : { id: 'program', label: 'Program page', state: 'warn', detail: 'The program page is not being served.', fix: 'Leave YAPPED_PROGRAM_PORT unset (or set a port) and restart the engine.' });

  const recording = healthOf('recording');
  items.push({ id: 'recording', label: 'Local recording', state: recording?.state === 'ok' ? 'ok' : 'warn', detail: recording?.detail ?? 'Not known.', ...(recording?.state === 'ok' ? {} : { fix: 'Start recording in the studio first, so the originals are kept.' }) });
  items.push({ id: 'obs-recording', label: 'OBS program recording', state: input.obs?.recording ? 'ok' : input.obs ? 'warn' : 'unknown', detail: input.obs ? (input.obs.recording ? 'OBS is recording the program.' : 'OBS is not recording the program.') : 'Not known: OBS control is off.' });

  const disk = healthOf('disk');
  items.push({ id: 'disk', label: 'Disk', state: disk?.state === 'ok' ? 'ok' : disk?.state === 'down' ? 'fail' : disk ? 'warn' : 'unknown', detail: disk?.detail ?? 'Not known.' });

  const on = input.destinations?.filter((d) => d.enabled) ?? null;
  if (!on) items.push({ id: 'destinations', label: 'Destinations', state: 'unknown', detail: "Yapped cannot list them. The stream goes wherever Restream has switched on: check Restream's dashboard." });
  else if (!on.length) items.push({ id: 'destinations', label: 'Destinations', state: 'warn', detail: 'Restream has no destination switched on: the stream would go nowhere.', fix: 'Switch on the destinations in Restream.' });
  else items.push({ id: 'destinations', label: 'Destinations', state: 'ok', detail: `Restream sends to: ${on.map((d) => `${d.name} (${d.platform})`).join(', ')}. Whether each goes live can only be seen there.` });

  const blockers = items.filter((item) => item.state === 'fail' || item.id === 'already-streaming').map((item) => `${item.label}: ${item.detail}`);
  if (input.stream === null) blockers.push('Stream settings in OBS: they could not be read.');
  return { at: new Date(input.at).toISOString(), items, canStart: blockers.length === 0, blockers, destinations: input.destinations };
}
