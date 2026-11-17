import { createECDH, createPrivateKey, createSign } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { projectsDir } from './config.js';
import { env } from './env.js';
import { UserError } from './http-util.js';

/**
 * Telling the creator's phone that something is ready, with a notification.
 *
 * This is the web's own push: the studio, added to the phone's home screen, asks the phone for an
 * address to be woken at, and gives it to the engine. To notify, the engine sends that address an
 * empty message signed with its own key (VAPID). Nothing about the session travels: the message has no
 * body, and the words of the notification are the studio's own.
 */

interface Keys {
  /** The public key as browsers want it: the raw point, base64url. */
  publicKey: string;
  /** The private key as a JWK `d` value. */
  privateKey: string;
}

interface Subscription {
  endpoint: string;
  addedAt: string;
}

const dir = path.join(projectsDir, '_push');
const keysFile = path.join(dir, 'vapid.json');
const subsFile = path.join(dir, 'subscriptions.json');
const b64 = (data: Buffer | string) => Buffer.from(data).toString('base64url');

/** The engine's signing keys, made the first time they are asked for. */
export async function pushKeys(): Promise<Keys> {
  try {
    return JSON.parse(await fsp.readFile(keysFile, 'utf8')) as Keys;
  } catch {
    const ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
    const keys: Keys = { publicKey: b64(ecdh.getPublicKey()), privateKey: b64(ecdh.getPrivateKey()) };
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(keysFile, JSON.stringify(keys, null, 2));
    return keys;
  }
}

async function subscriptions(): Promise<Subscription[]> {
  try {
    return JSON.parse(await fsp.readFile(subsFile, 'utf8')) as Subscription[];
  } catch {
    return [];
  }
}

/** Only the push services phones and browsers really use: an address is where the engine will send requests. */
const KNOWN = /^https:\/\/([a-z0-9-]+\.)*(push\.apple\.com|googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)\//;

export async function subscribe(endpoint: unknown): Promise<void> {
  if (typeof endpoint !== 'string' || endpoint.length > 1000 || !KNOWN.test(endpoint)) throw new UserError('That is not a push address this engine will send to.');
  const all = (await subscriptions()).filter((s) => s.endpoint !== endpoint);
  all.push({ endpoint, addedAt: new Date().toISOString() });
  await fsp.mkdir(dir, { recursive: true });
  // A handful of devices at most: the oldest fall off.
  await fsp.writeFile(subsFile, JSON.stringify(all.slice(-10), null, 2));
}

/** The signed pass a push service wants: who is sending, to which service, good for a few hours. */
export function vapidHeader(endpoint: string, keys: Keys, now = Date.now()): string {
  const header = b64(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = b64(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 6 * 3600, sub: env('YAPPED_PUSH_CONTACT') ?? 'mailto:push@yapped.invalid' }));
  const point = Buffer.from(keys.publicKey, 'base64url');
  const key = createPrivateKey({
    key: { kty: 'EC', crv: 'P-256', d: keys.privateKey, x: b64(point.subarray(1, 33)), y: b64(point.subarray(33, 65)) },
    format: 'jwk',
  });
  const signature = createSign('SHA256').update(`${header}.${claims}`).sign({ key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${header}.${claims}.${b64(signature)}, k=${keys.publicKey}`;
}

/** Wake every subscribed device. Returns how many were reached. Addresses the service says are gone are forgotten. */
export async function notify(doFetch: typeof fetch = fetch): Promise<number> {
  const all = await subscriptions();
  if (!all.length) return 0;
  const keys = await pushKeys();
  let reached = 0;
  const gone = new Set<string>();
  await Promise.all(
    all.map(async ({ endpoint }) => {
      try {
        const res = await doFetch(endpoint, { method: 'POST', headers: { authorization: vapidHeader(endpoint, keys), ttl: '86400', urgency: 'normal', 'content-length': '0' }, signal: AbortSignal.timeout(15_000) });
        if (res.ok) reached += 1;
        else if (res.status === 404 || res.status === 410) gone.add(endpoint);
        else console.log(`[push] ${new URL(endpoint).host} said ${res.status}`);
      } catch {
        // Offline, or the service is down: the Shorts are still in Today.
      }
    }),
  );
  if (gone.size) await fsp.writeFile(subsFile, JSON.stringify(all.filter((s) => !gone.has(s.endpoint)), null, 2));
  return reached;
}
