// Every call to the engine goes through here, so each one carries the
// engine's token. The engine makes a new token each time it starts and only
// hands it to the studio's own page; without it the engine refuses to do
// anything, which is what stops other web pages from using it.

let token: Promise<string> | null = null;

function getToken(): Promise<string> {
  token ??= fetch('/api/token')
    .then((res) => {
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
  const send = async () => fetch(path, { ...init, headers: { ...init.headers, 'x-yapped-token': await getToken() } });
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
  return `${scheme}://${location.host}${path}?${new URLSearchParams({ ...params, token: await getToken() })}`;
}
