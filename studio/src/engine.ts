// Every call to the engine goes through here, so each one carries the
// engine's token. The engine makes a new token each time it starts and only
// hands it to the studio's own page; without it the engine refuses to do
// anything, which is what stops other web pages from using it.

let token: Promise<string> | null = null;

// A phone reaches the engine from outside the machine it runs on, so it is paired once and then
// shows a secret of its own with everything it asks for. On the engine's own machine there is none.
const DEVICE_KEY = 'yapped-device';
const device = () => {
  try {
    return localStorage.getItem(DEVICE_KEY) ?? '';
  } catch {
    return '';
  }
};
const deviceHeader = (): Record<string, string> => (device() ? { 'x-yapped-device': device() } : {});

/** Thrown when the engine wants this device paired first. */
export class PairingNeeded extends Error {
  constructor() {
    super('This device is not paired with the engine.');
  }
}

/** Whether the engine will talk to this page: yes, not until it is paired, or not at all. */
export async function engineAccess(): Promise<'ok' | 'pair' | 'unreachable'> {
  try {
    await getToken();
    return 'ok';
  } catch (err) {
    return err instanceof PairingNeeded ? 'pair' : 'unreachable';
  }
}

/** Pair this device with the code the engine printed. Returns what went wrong, or null. */
export async function pairDevice(code: string): Promise<string | null> {
  const res = await fetch('/api/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) }).catch(() => null);
  if (!res) return 'Could not reach the engine.';
  const body = (await res.json().catch(() => ({}))) as { device?: string; error?: string };
  if (!res.ok || !body.device) return body.error ?? 'The engine refused that code.';
  localStorage.setItem(DEVICE_KEY, body.device);
  token = null;
  return null;
}

function getToken(): Promise<string> {
  token ??= fetch('/api/token', { headers: deviceHeader() })
    .then((res) => {
      if (res.status === 401) throw new PairingNeeded();
      if (!res.ok) throw new Error('The engine refused this page. Open the studio from its own address.');
      return res.json() as Promise<{ token: string }>;
    })
    .then((body) => body.token)
    .catch((err) => {
      token = null; // try again next time rather than remembering the failure
      throw err instanceof TypeError ? new Error('Could not reach the engine. Is `pnpm dev` running?') : err;
    });
  return token;
}

/** fetch() for the engine's /api routes. */
export async function engineFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const send = async () => fetch(path, { ...init, headers: { ...init.headers, ...deviceHeader(), 'x-yapped-token': await getToken() } });
  const res = await send();
  if (res.status !== 403) return res;
  // The engine was restarted and has a new token: fetch it and try once more.
  token = null;
  return send();
}

/** The address of one of the engine's /ws sockets, with the token attached. */
export async function engineSocketUrl(path: string, params: Record<string, string>): Promise<string> {
  token = null; // a socket cannot retry on a stale token, so always ask afresh
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${scheme}://${location.host}${path}?${new URLSearchParams({ ...params, ...(device() ? { device: device() } : {}), token: await getToken() })}`;
}
