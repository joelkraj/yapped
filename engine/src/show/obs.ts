import { createHash, randomBytes } from 'node:crypto';
import WebSocket from 'ws';
import type { HealthState } from '@yapped/shared';
import { env } from '../env.js';

/**
 * OBS control, over obs-websocket 5 (OBS 28 and later; this PC has OBS 33.0.1 with obs-websocket 5.7.6).
 *
 * OBS does the composing, the encoding, the program recording and any outgoing stream; Yapped only asks
 * it for a few plain things. Every operation says what it wants (this scene, recording on, recording
 * off) and never flips anything, so asking twice cannot undo the first ask.
 *
 * OBS keeps running when this connection drops, and a recording in OBS carries on by itself. So when the
 * connection comes back, the first thing done is to read what OBS is actually doing. Only then is the one
 * latest wish of each kind looked at again: it is carried out if it is still recent, still not true, and
 * nobody changed OBS by hand in the meantime. Nothing older is replayed, there is no queue to replay, and
 * a stream is never started again on its own.
 *
 * It only ever connects to this computer (OBS's websocket also listens on the network here), and the
 * password is never written to a log, an error or the health line.
 */

/** obs-websocket's message kinds. */
const Op = { Hello: 0, Identify: 1, Identified: 2, Event: 5, Request: 6, RequestResponse: 7 } as const;
/** General, Scenes and Outputs events: enough to follow the scene and the recording and stream outputs. */
const EVENTS = 1 | 4 | 64;
/** The close code obs-websocket uses when the password was wrong. */
const AUTH_FAILED = 4009;
/** obs-websocket's status codes for "that output is already running" and "that output is not running". */
const OUTPUT_RUNNING = 500;
const OUTPUT_NOT_RUNNING = 501;

/** What Yapped asks of OBS. If the installed OBS lacks one, that operation is refused and the rest still work. */
export const OBS_REQUESTS = [
  'GetVersion',
  'GetCurrentProgramScene',
  'SetCurrentProgramScene',
  'GetSceneList',
  'StartRecord',
  'StopRecord',
  'GetRecordStatus',
  'GetStreamStatus',
  'GetStats',
  'StartStream',
  'StopStream',
  'GetStreamServiceSettings',
] as const;
export type ObsRequest = (typeof OBS_REQUESTS)[number];

/** What has to be passed to start a stream: a stream goes public, so it is never a side effect of anything. */
export const CONFIRM_STREAM = 'start the public stream now' as const;

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

export interface ObsOptions {
  /** Default ws://127.0.0.1:<OBS_WEBSOCKET_PORT or 4455>. Only this computer is accepted. */
  url?: string;
  /** Default OBS_WEBSOCKET_PASSWORD. */
  password?: string;
  /** How long one request may take before it is given up (ms). */
  requestTimeoutMs?: number;
  /** The waits between attempts to reach OBS again; the last one repeats. */
  reconnectMs?: number[];
  /** How long a wish made while OBS could not be reached stays worth carrying out (ms). */
  intentTtlMs?: number;
  now?: () => number;
  log?: (line: string) => void;
}

export type ObsStatus = 'off' | 'connecting' | 'ready' | 'down' | 'refused';

export interface ObsState {
  status: ObsStatus;
  /** In plain words, for the studio. Never holds the password. */
  detail: string;
  version: { obs: string; websocket: string; rpc: number } | null;
  /** What Yapped asks of OBS that this OBS cannot do. */
  missing: ObsRequest[];
  /** The scene on the program, as last read from OBS (null before the first read). */
  scene: string | null;
  recording: boolean | null;
  streaming: boolean | null;
  /** When the scene and outputs were last read from OBS or reported by it (epoch ms). */
  readAt: number | null;
  /** A wish not yet carried out, made while OBS could not be reached or whose answer was lost. */
  pending: { scene?: string; recording?: boolean };
}

export interface RecordStatus { active: boolean; paused: boolean; timecode: string; bytes: number }
export interface StreamStatus { active: boolean; reconnecting: boolean; timecode: string; skippedFrames: number; totalFrames: number; congestion: number }
export interface ObsStats { cpu: number; memoryMb: number; diskFreeMb: number; fps: number; renderSkipped: number; renderTotal: number; outputSkipped: number; outputTotal: number }

/** An operation OBS did not carry out. `unknown` means the connection went before OBS answered. */
export class ObsError extends Error {
  constructor(
    message: string,
    public readonly reason: 'not-connected' | 'unsupported' | 'refused-by-obs' | 'unknown' | 'not-confirmed',
    public readonly code?: number,
  ) {
    super(message);
  }
}

export interface ObsControl {
  /** Start connecting, and keep reconnecting until close(). */
  start(): void;
  close(): Promise<void>;
  state(): ObsState;
  /** The OBS control connection and OBS's own outputs, as two separate health lines. */
  health(): HealthState[];
  /** Called whenever the state changes. Returns a function that stops it. */
  onChange(listener: (state: ObsState) => void): () => void;
  /** Resolves once OBS is connected and its state has been read (or rejects after `timeoutMs`). */
  ready(timeoutMs?: number): Promise<ObsState>;
  setScene(name: string): Promise<void>;
  startRecord(): Promise<void>;
  stopRecord(): Promise<{ outputPath: string | null }>;
  recordStatus(): Promise<RecordStatus>;
  streamStatus(): Promise<StreamStatus>;
  stats(): Promise<ObsStats>;
  sceneNames(): Promise<string[]>;
  /** Read the scene and outputs from OBS again. */
  refresh(): Promise<ObsState>;
  /** Only with CONFIRM_STREAM, passed by a person's deliberate action. Never called by a test or a script. */
  startStream(confirm: typeof CONFIRM_STREAM): Promise<void>;
  stopStream(): Promise<void>;
  /** Whether OBS has somewhere to stream to. The key itself is never handed out, logged or kept. */
  streamService(): Promise<StreamService>;
}

export interface StreamService { configured: boolean; type: string; server: string | null }

/** obs-websocket's authentication string: base64(sha256(base64(sha256(password + salt)) + challenge)). */
export function obsAuth(password: string, salt: string, challenge: string): string {
  const secret = createHash('sha256').update(password + salt).digest('base64');
  return createHash('sha256').update(secret + challenge).digest('base64');
}

function obsUrl(given?: string): string {
  const port = env('OBS_WEBSOCKET_PORT');
  const url = given ?? `ws://127.0.0.1:${port && /^\d{1,5}$/.test(port) ? port : 4455}`;
  const parsed = new URL(url);
  if (parsed.protocol !== 'ws:' || !LOCAL_HOSTS.has(parsed.hostname)) throw new Error('OBS control only connects to OBS on this computer (ws://127.0.0.1).');
  return url;
}

interface Waiting {
  resolve: (data: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

interface Intent<T> {
  want: T;
  /** What OBS was doing, as far as was known, when the wish was made. */
  from: T | null;
  at: number;
}

export function createObsControl(options: ObsOptions = {}): ObsControl {
  const url = obsUrl(options.url);
  const password = options.password ?? env('OBS_WEBSOCKET_PASSWORD');
  const requestTimeoutMs = options.requestTimeoutMs ?? 5000;
  const reconnectMs = options.reconnectMs?.length ? options.reconnectMs : [1000, 2000, 5000, 10_000];
  const intentTtlMs = options.intentTtlMs ?? 15_000;
  const now = options.now ?? Date.now;
  const log = options.log ?? ((line: string) => console.log(`[obs] ${line}`));

  const current: ObsState = { status: 'off', detail: 'OBS control has not started.', version: null, missing: [], scene: null, recording: null, streaming: null, readAt: null, pending: {} };
  const listeners = new Set<(state: ObsState) => void>();
  const waiting = new Map<string, Waiting>();
  const idPrefix = randomBytes(4).toString('hex');
  let nextId = 0;
  let socket: WebSocket | null = null;
  let closed = false;
  let attempt = 0;
  let retry: NodeJS.Timeout | null = null;
  let sceneIntent: Intent<string> | null = null;
  let recordIntent: Intent<boolean> | null = null;

  const snapshot = (): ObsState => ({
    ...current,
    missing: [...current.missing],
    pending: { ...(sceneIntent ? { scene: sceneIntent.want } : {}), ...(recordIntent ? { recording: recordIntent.want } : {}) },
  });
  const changed = () => {
    const state = snapshot();
    for (const listener of listeners) {
      try {
        listener(state);
      } catch (err) {
        log(`a listener failed: ${err instanceof Error ? err.message : err}`);
      }
    }
  };
  const onChange = (listener: (state: ObsState) => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  };
  const setStatus = (status: ObsStatus, detail: string) => {
    current.status = status;
    current.detail = detail;
    changed();
  };

  const failAll = (why: string) => {
    for (const [id, wait] of waiting) {
      clearTimeout(wait.timer);
      wait.reject(new ObsError(why, 'unknown'));
      waiting.delete(id);
    }
  };

  /** Send one request on the open connection; no gate, so the handshake can use it as well. */
  const call = (type: ObsRequest, data?: Record<string, unknown>): Promise<Record<string, unknown>> =>
    new Promise((resolve, reject) => {
      const open = socket;
      if (!open || open.readyState !== WebSocket.OPEN) return reject(new ObsError('OBS is not connected.', 'not-connected'));
      const requestId = `${idPrefix}-${++nextId}`;
      const timer = setTimeout(() => {
        waiting.delete(requestId);
        reject(new ObsError(`OBS did not answer ${type} in time; whether it happened is not known.`, 'unknown'));
      }, requestTimeoutMs);
      waiting.set(requestId, { resolve, reject, timer });
      open.send(JSON.stringify({ op: Op.Request, d: { requestType: type, requestId, ...(data ? { requestData: data } : {}) } }));
    });

  /** A request from outside: only once OBS is connected, and only if this OBS has it. */
  const ask = (type: ObsRequest, data?: Record<string, unknown>) => {
    if (current.status !== 'ready') return Promise.reject(new ObsError(`OBS is not connected. ${current.detail}`, 'not-connected'));
    if (current.missing.includes(type)) return Promise.reject(new ObsError(`This OBS cannot do ${type}.`, 'unsupported'));
    return call(type, data);
  };

  const readState = async () => {
    const scene = await call('GetCurrentProgramScene');
    // obs-websocket 5.5 added sceneName; older ones only send currentProgramSceneName.
    const name = (scene.sceneName ?? scene.currentProgramSceneName) as unknown;
    current.scene = typeof name === 'string' ? name : null;
    const record = await call('GetRecordStatus');
    current.recording = record.outputActive === true;
    if (!current.missing.includes('GetStreamStatus')) {
      const stream = await call('GetStreamStatus');
      current.streaming = stream.outputActive === true;
    }
    current.readAt = now();
  };

  /**
   * After OBS's state has been read: carry out the latest wish of each kind if it is still recent, not
   * already true, and nobody changed OBS by hand since (a change made in OBS wins). Each is tried once.
   */
  const reconcile = async () => {
    const at = now();
    const scene = sceneIntent;
    sceneIntent = null;
    if (scene) {
      if (current.scene === scene.want) log(`the program is already on "${scene.want}"`);
      else if (at - scene.at > intentTtlMs) log(`not switching to "${scene.want}": that was asked ${Math.round((at - scene.at) / 1000)} s ago, too long to still be wanted`);
      else if (scene.from !== null && current.scene !== scene.from) log(`not switching to "${scene.want}": OBS was changed to "${current.scene}" in the meantime, and that wins`);
      else {
        try {
          await call('SetCurrentProgramScene', { sceneName: scene.want });
          current.scene = scene.want;
          log(`switched to "${scene.want}" once OBS was back`);
        } catch (err) {
          log(`could not switch to "${scene.want}" once OBS was back: ${err instanceof Error ? err.message : err}`);
        }
      }
    }
    const record = recordIntent;
    recordIntent = null;
    if (record) {
      const doing = record.want ? 'start' : 'stop';
      if (current.recording === record.want) log(`OBS is already ${record.want ? 'recording' : 'not recording'}`);
      else if (at - record.at > intentTtlMs) log(`not going to ${doing} the recording: that was asked too long ago`);
      else if (record.from !== null && current.recording !== record.from) log('not changing the recording: it was changed in OBS in the meantime');
      else {
        try {
          await call(record.want ? 'StartRecord' : 'StopRecord');
          current.recording = record.want;
          log(`${doing === 'start' ? 'started' : 'stopped'} the recording once OBS was back`);
        } catch (err) {
          log(`could not ${doing} the recording once OBS was back: ${err instanceof Error ? err.message : err}`);
        }
      }
    }
  };

  const onEvent = (type: string, data: Record<string, unknown>) => {
    if (type === 'CurrentProgramSceneChanged' && typeof data.sceneName === 'string') current.scene = data.sceneName;
    else if (type === 'RecordStateChanged' && typeof data.outputActive === 'boolean') current.recording = data.outputActive;
    else if (type === 'StreamStateChanged' && typeof data.outputActive === 'boolean') current.streaming = data.outputActive;
    else if (type === 'ExitStarted') return void setStatus('down', 'OBS is closing.');
    else return;
    current.readAt = now();
    changed();
  };

  const scheduleRetry = () => {
    if (closed || retry) return;
    const wait = reconnectMs[Math.min(attempt, reconnectMs.length - 1)];
    attempt++;
    retry = setTimeout(() => {
      retry = null;
      connect();
    }, wait);
  };

  const connect = () => {
    if (closed) return;
    setStatus('connecting', 'Reaching OBS.');
    const ws = new WebSocket(url, 'obswebsocket.json', { handshakeTimeout: requestTimeoutMs });
    socket = ws;
    let noPassword = false;
    let wasReady = false;

    ws.on('message', (raw) => {
      let message: { op?: number; d?: Record<string, unknown> };
      try {
        message = JSON.parse(String(raw));
      } catch {
        return;
      }
      const d = message.d ?? {};
      if (message.op === Op.Hello) {
        const auth = d.authentication as { challenge?: string; salt?: string } | undefined;
        if (auth && !password) {
          noPassword = true;
          setStatus('refused', 'OBS asks for a password and OBS_WEBSOCKET_PASSWORD is not set. It is in OBS under Tools, WebSocket Server Settings, Show Connect Info.');
          return void ws.close();
        }
        const identify: Record<string, unknown> = { rpcVersion: 1, eventSubscriptions: EVENTS };
        if (auth && password) identify.authentication = obsAuth(password, String(auth.salt ?? ''), String(auth.challenge ?? ''));
        ws.send(JSON.stringify({ op: Op.Identify, d: identify }));
      } else if (message.op === Op.Identified) {
        void (async () => {
          try {
            const version = await call('GetVersion');
            const available = new Set(Array.isArray(version.availableRequests) ? (version.availableRequests as string[]) : []);
            current.version = { obs: String(version.obsVersion ?? '?'), websocket: String(version.obsWebSocketVersion ?? '?'), rpc: Number(version.rpcVersion ?? 0) };
            current.missing = OBS_REQUESTS.filter((name) => !available.has(name));
            // What OBS is actually doing first; only then anything still wished for.
            await readState();
            await reconcile();
            attempt = 0;
            wasReady = true;
            const lacking = current.missing.length ? ` It cannot do ${current.missing.join(', ')}.` : '';
            setStatus('ready', `Connected to OBS ${current.version.obs}.${lacking}`);
          } catch (err) {
            setStatus('down', `OBS answered but its state could not be read: ${err instanceof Error ? err.message : err}`);
            ws.terminate();
          }
        })();
      } else if (message.op === Op.Event) {
        onEvent(String(d.eventType ?? ''), (d.eventData as Record<string, unknown>) ?? {});
      } else if (message.op === Op.RequestResponse) {
        const id = String(d.requestId ?? '');
        const wait = waiting.get(id);
        if (!wait) return;
        waiting.delete(id);
        clearTimeout(wait.timer);
        const status = (d.requestStatus ?? {}) as { result?: boolean; code?: number; comment?: string };
        if (status.result) wait.resolve((d.responseData as Record<string, unknown>) ?? {});
        else wait.reject(new ObsError(`OBS refused ${String(d.requestType)}: ${status.comment ?? `code ${status.code}`}`, 'refused-by-obs', status.code));
      }
    });

    ws.on('close', (code) => {
      if (socket === ws) socket = null;
      failAll('The connection to OBS went before it answered; whether it happened is not known.');
      if (closed || noPassword) return;
      if (code === AUTH_FAILED) {
        // The same password cannot work the next time either, so it is not tried again.
        return void setStatus('refused', 'OBS refused the password (OBS_WEBSOCKET_PASSWORD). OBS itself carries on.');
      }
      setStatus('down', wasReady ? 'Lost OBS control. OBS keeps recording on its own; reconnecting.' : 'OBS is not answering (is it open, with its WebSocket server on?). Trying again.');
      scheduleRetry();
    });
    ws.on('error', () => {
      // 'close' follows and says what happened.
    });
  };

  /** A wish that changes OBS: carried out now if OBS is there, else kept (the latest one only) for when it is back. */
  async function change<T>(kind: 'scene' | 'record', want: T, run: () => Promise<Record<string, unknown> | void>, already?: number) {
    const from = (kind === 'scene' ? current.scene : current.recording) as T | null;
    const intent: Intent<T> = { want, from, at: now() };
    if (kind === 'scene') sceneIntent = intent as unknown as Intent<string>;
    else recordIntent = intent as unknown as Intent<boolean>;
    const drop = () => {
      if (sceneIntent === (intent as unknown)) sceneIntent = null;
      if (recordIntent === (intent as unknown)) recordIntent = null;
    };
    if (current.status !== 'ready') {
      changed();
      throw new ObsError(`OBS is not connected. ${current.detail} It will be done when OBS is back if that is within ${Math.round(intentTtlMs / 1000)} s and nobody changes OBS by hand first.`, 'not-connected');
    }
    try {
      const result = await run();
      drop();
      return result ?? undefined;
    } catch (err) {
      // An answer lost with the connection leaves the wish in place, to be checked against what OBS says
      // once it is back. Anything OBS itself refused is dropped: asking again would be refused again.
      if (err instanceof ObsError && err.reason === 'unknown') throw err;
      drop();
      if (err instanceof ObsError && already !== undefined && err.code === already) return undefined;
      throw err;
    } finally {
      changed();
    }
  }

  const unsupported = (type: ObsRequest) => current.status === 'ready' && current.missing.includes(type);

  return {
    start() {
      if (closed || socket || retry) return;
      connect();
    },
    async close() {
      closed = true;
      if (retry) clearTimeout(retry);
      retry = null;
      failAll('OBS control was closed.');
      const open = socket;
      socket = null;
      if (open && open.readyState !== WebSocket.CLOSED) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            open.terminate();
            resolve();
          }, 1000);
          open.once('close', () => {
            clearTimeout(timer);
            resolve();
          });
          open.close();
        });
      }
      current.status = 'off';
      current.detail = 'OBS control is off.';
    },
    state: snapshot,
    health() {
      const at = now();
      const control: HealthState = {
        component: 'obs-control',
        at,
        state: current.status === 'ready' ? (current.missing.length ? 'degraded' : 'ok') : current.status === 'connecting' || current.status === 'off' ? 'unknown' : 'down',
        detail: current.detail,
      };
      let output: HealthState;
      if (current.readAt === null) output = { component: 'obs-output', at, state: 'unknown', detail: 'OBS has not been read yet.' };
      else if (current.status !== 'ready') {
        const ago = Math.round((at - current.readAt) / 1000);
        output = { component: 'obs-output', at: current.readAt, state: 'stale', detail: `Last read ${ago} s ago, before OBS control was lost: OBS was ${current.recording ? 'recording' : 'not recording'}. It carries on by itself.` };
      } else {
        const stream = current.streaming ? 'sending a stream (that alone does not show a destination is live)' : 'not streaming';
        output = { component: 'obs-output', at: current.readAt, state: 'ok', detail: `OBS is ${current.recording ? 'recording' : 'not recording'} and ${stream}, on "${current.scene ?? '?'}".` };
      }
      return [control, output];
    },
    onChange,
    ready(timeoutMs = 10_000) {
      if (current.status === 'ready') return Promise.resolve(snapshot());
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          stop();
          reject(new ObsError(`OBS is not ready. ${current.detail}`, 'not-connected'));
        }, timeoutMs);
        const stop = onChange((state) => {
          if (state.status !== 'ready' && state.status !== 'refused') return;
          clearTimeout(timer);
          stop();
          if (state.status === 'ready') resolve(state);
          else reject(new ObsError(state.detail, 'not-connected'));
        });
      });
    },
    async setScene(name) {
      if (!name.trim()) throw new ObsError('Which scene?', 'refused-by-obs');
      if (unsupported('SetCurrentProgramScene')) throw new ObsError('This OBS cannot set the scene.', 'unsupported');
      await change('scene', name, async () => {
        await call('SetCurrentProgramScene', { sceneName: name });
        current.scene = name;
        current.readAt = now();
      });
    },
    async startRecord() {
      if (unsupported('StartRecord')) throw new ObsError('This OBS cannot start a recording.', 'unsupported');
      await change('record', true, () => call('StartRecord'), OUTPUT_RUNNING);
      current.recording = true;
    },
    async stopRecord() {
      if (unsupported('StopRecord')) throw new ObsError('This OBS cannot stop a recording.', 'unsupported');
      const result = await change('record', false, () => call('StopRecord'), OUTPUT_NOT_RUNNING);
      current.recording = false;
      return { outputPath: typeof result?.outputPath === 'string' ? result.outputPath : null };
    },
    async recordStatus() {
      const d = await ask('GetRecordStatus');
      return { active: d.outputActive === true, paused: d.outputPaused === true, timecode: String(d.outputTimecode ?? ''), bytes: Number(d.outputBytes ?? 0) };
    },
    async streamStatus() {
      const d = await ask('GetStreamStatus');
      return {
        active: d.outputActive === true,
        reconnecting: d.outputReconnecting === true,
        timecode: String(d.outputTimecode ?? ''),
        skippedFrames: Number(d.outputSkippedFrames ?? 0),
        totalFrames: Number(d.outputTotalFrames ?? 0),
        congestion: Number(d.outputCongestion ?? 0),
      };
    },
    async stats() {
      const d = await ask('GetStats');
      return {
        cpu: Number(d.cpuUsage ?? 0),
        memoryMb: Number(d.memoryUsage ?? 0),
        diskFreeMb: Number(d.availableDiskSpace ?? 0),
        fps: Number(d.activeFps ?? 0),
        renderSkipped: Number(d.renderSkippedFrames ?? 0),
        renderTotal: Number(d.renderTotalFrames ?? 0),
        outputSkipped: Number(d.outputSkippedFrames ?? 0),
        outputTotal: Number(d.outputTotalFrames ?? 0),
      };
    },
    async sceneNames() {
      const d = await ask('GetSceneList');
      return Array.isArray(d.scenes) ? (d.scenes as { sceneName?: unknown }[]).map((scene) => String(scene.sceneName ?? '')).filter(Boolean) : [];
    },
    async refresh() {
      if (current.status !== 'ready') throw new ObsError(`OBS is not connected. ${current.detail}`, 'not-connected');
      await readState();
      changed();
      return snapshot();
    },
    async startStream(confirm) {
      if (confirm !== CONFIRM_STREAM) throw new ObsError('A stream is only started by a deliberate, confirmed action.', 'not-confirmed');
      // Never kept as a wish: if OBS is not there now, nothing starts a stream later.
      await ask('StartStream').catch((err) => {
        if (!(err instanceof ObsError && err.code === OUTPUT_RUNNING)) throw err;
      });
      current.streaming = true;
      changed();
    },
    async streamService() {
      const d = await ask('GetStreamServiceSettings');
      const settings = (d.streamServiceSettings ?? {}) as Record<string, unknown>;
      const filled = (value: unknown) => typeof value === 'string' && value.trim().length > 0;
      // A custom server needs its address and a key; a listed service (rtmp_common) needs a key and a service.
      const server = filled(settings.server) ? String(settings.server) : filled(settings.service) ? String(settings.service) : null;
      // An address may carry a key in its path or query: only its scheme and host are shown.
      const shown = server && /^[a-z]+:\/\//i.test(server) ? server.replace(/^([a-z]+:\/\/[^/?#]+).*$/i, '$1') : server;
      return { configured: !!server && filled(settings.key), type: String(d.streamServiceType ?? 'unknown'), server: shown };
    },
    async stopStream() {
      await ask('StopStream').catch((err) => {
        if (!(err instanceof ObsError && err.code === OUTPUT_NOT_RUNNING)) throw err;
      });
      current.streaming = false;
      changed();
    },
  };
}
