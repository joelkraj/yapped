/**
 * A private engine for walking the studio end to end, offline: its own projects, shows and editing folders,
 * every provider key removed, and Upload-Post replaced by the in-process stand-in (test/fake-upload-post.ts).
 * Any other call that leaves this computer is refused and counted; calls to this computer (127.0.0.1,
 * localhost) go through.
 *
 *   npx tsx scripts/standin-engine.ts --projects <scratch projects> --channels <scratch shows> \
 *     [--editing <scratch editing>] [--port 4797] [--accounts accounts.json] [--state <folder>]
 *
 * The studio it serves is studio/dist (build it first with `pnpm --filter @yapped/studio build`). The program
 * server takes port + 1. A small control server on port + 2 shows what the stand-in received and lets a
 * walkthrough move its clock:
 *
 *   GET  /fake                 every request (no video bytes, only their sha256), every job, the refused count
 *   POST /fake/advance?ms=N    move the stand-in's clock on, then let scheduled jobs whose time came go out
 *   POST /fake/analytics       the body becomes what post-analytics answers
 *
 * --accounts is the stand-in's list of Upload-Post profiles and the accounts behind each, as
 * GET /api/uploadposts/users answers it ([{ username, social_accounts: { youtube: { id, username } } }]).
 * --state writes the same JSON as GET /fake to <folder>/fake-upload-post.json after every request.
 *
 * The key the engine uses for Upload-Post here is a made-up one, set after the engine read any .env, and
 * only the stand-in ever sees it. Nothing is posted, uploaded or broadcast.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { FakeUploadPost } from '../test/fake-upload-post.js';

const arg = (name: string) => {
  const at = process.argv.indexOf(name);
  return at > -1 ? process.argv[at + 1] : undefined;
};
const need = (name: string) => arg(name) ?? (() => { throw new Error(`Give ${name} <folder>.`); })();
const strip = () => {
  for (const name of Object.keys(process.env)) if (/(KEY|TOKEN|SECRET|PASSWORD|BASE_URL)$/i.test(name)) delete process.env[name];
};

strip();
const projects = path.resolve(need('--projects'));
if (path.resolve(projects).replace(/\\/g, '/').toLowerCase() === 'c:/users/yeyian pc/yapped/projects') throw new Error('Not the real projects folder: point --projects at a scratch copy.');
process.env.YAPPED_PROJECTS = projects;
process.env.YAPPED_CHANNELS = path.resolve(need('--channels'));
process.env.YAPPED_EDITING = path.resolve(arg('--editing') ?? path.join(projects, '..', 'editing'));
process.env.YAPPED_PORT = arg('--port') ?? '4797';
process.env.YAPPED_STT = 'local';
process.env.HF_HUB_OFFLINE = '1';
process.env.YAPPED_OBS = 'off';
const stateDir = arg('--state');

let skew = 0;
const fake = new FakeUploadPost(() => Date.now() + skew);
const accountsFile = arg('--accounts');
if (accountsFile) fake.users = JSON.parse(fs.readFileSync(accountsFile, 'utf8'));

let refused: string[] = [];
const realFetch = globalThis.fetch;
const snapshot = () => ({
  refused,
  sent: fake.sent.map((s) => ({ method: s.method, url: s.url, idempotencyKey: s.headers['Idempotency-Key'] ?? s.headers['idempotency-key'], fields: s.fields, videoSha: s.videoSha })),
  jobs: fake.jobs,
  clockSkewMs: skew,
});
const save = () => {
  if (stateDir) fs.writeFileSync(path.join(stateDir, 'fake-upload-post.json'), JSON.stringify(snapshot(), null, 2));
};
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.hostname === 'api.upload-post.com') {
    try {
      return await fake.fetch(input, init);
    } finally {
      save();
    }
  }
  if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') return realFetch(input, init);
  refused.push(`${init?.method ?? 'GET'} ${url.origin}${url.pathname}`);
  save();
  throw new Error(`The stand-in engine does not reach ${url.origin}.`);
}) as typeof fetch;

// The engine reads .env when it is first imported; anything it put back is taken out again.
await import('../src/env.js');
strip();
process.env.UPLOAD_POST_API_KEY = 'stand-in-key';
const { startEngine } = await import('../src/server.js');
const engine = await startEngine(Number(process.env.YAPPED_PORT));
console.log(`[stand-in engine] http://127.0.0.1:${engine.port} projects=${projects}`);

const control = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const reply = (body: unknown) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body, null, 2));
  };
  if (req.method === 'GET' && url.pathname === '/fake') return reply(snapshot());
  if (req.method === 'POST' && url.pathname === '/fake/advance') {
    skew += Number(url.searchParams.get('ms') ?? 0);
    fake.publishDue();
    save();
    return reply(snapshot());
  }
  if (req.method === 'POST' && url.pathname === '/fake/analytics') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      fake.analytics = JSON.parse(body || '{}');
      reply({ ok: true });
    });
    return;
  }
  res.writeHead(404).end();
});
control.listen(engine.port + 2, '127.0.0.1', () => console.log(`[stand-in engine] stand-in control on http://127.0.0.1:${engine.port + 2}/fake`));
