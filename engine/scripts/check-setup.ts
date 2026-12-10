/**
 * What is set up on this computer, as the first-use checklist (docs/studio/first-use-checklist.md) needs
 * it, checked without spending anything or sending anything anywhere.
 *
 *   pnpm --filter @yapped/engine check-setup          # the checklist, in words
 *   pnpm --filter @yapped/engine check-setup --json   # the same, as JSON
 *
 * What it does, and all it does:
 * - says which keys are set, never their values;
 * - runs `ffmpeg -version`;
 * - asks Python whether faster-whisper loads (`whisper-words.py --check`, which transcribes nothing);
 * - looks for the Whisper models in the Hugging Face cache (it never downloads one);
 * - with YAPPED_OBS=on, opens a connection to OBS's WebSocket port on 127.0.0.1 and closes it without a word;
 * - reads the free disk space, how many publishing profiles are kept here, and today's spending
 *   (budget/budget.ts).
 *
 * It writes nothing and makes no network call. Everything that would cost money (a voice, a model, the
 * reader) is listed at the end with what it would cost, for Joel to do by hand: nothing is run.
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { projectsDir, repoRoot } from '../src/config.js';
import { env } from '../src/env.js';
import { run } from '../src/ffmpeg.js';
import { SPEND_KINDS, spendStatus } from '../src/budget/budget.js';
import { COLLECTION_NAME, DEFAULT_COLLECTION, SOURCE_NAMES } from '../src/show/obs-collection.js';
import { OBS_SCENES } from '../src/show/obs-link.js';

export interface SetupDeps {
  env: (key: string) => string | undefined;
  /** Run a program on this computer and give back what it printed. */
  run: (bin: string, args: string[]) => Promise<string>;
  /** Whether something listens on this local port. */
  reachable: (port: number, timeoutMs: number) => Promise<boolean>;
  exists: (file: string) => boolean;
  /** A file's text (the OBS collection), or a throw when it cannot be read. Left out: not read. */
  readText?: (file: string) => string;
  listDir: (dir: string) => string[];
  freeBytes: (dir: string) => Promise<number | null>;
  home: string;
  projects: string;
  repoRoot: string;
}

export type CheckState = 'ok' | 'missing' | 'warn' | 'off';

export interface CheckLine {
  /** The step of docs/studio/first-use-checklist.md it belongs to. */
  step: number;
  label: string;
  state: CheckState;
  detail: string;
  fix?: string;
}

export interface WouldSpend {
  step: number;
  what: string;
  cost: string;
  /** Whether the keys it needs are set. */
  ready: boolean;
}

export interface SetupReport {
  at: string;
  lines: CheckLine[];
  wouldSpend: WouldSpend[];
}

/** The Hugging Face cache, where faster-whisper keeps its models. */
function hubDir(deps: SetupDeps): string {
  return deps.env('HF_HUB_CACHE') ?? path.join(deps.env('HF_HOME') ?? path.join(deps.home, '.cache', 'huggingface'), 'hub');
}

/** faster-whisper's own names for its models, as the cache spells their folders. */
function repoOf(model: string): string {
  if (model.includes('/')) return model;
  if (model === 'large-v3-turbo' || model === 'turbo') return 'mobiuslabsgmbh/faster-whisper-large-v3-turbo';
  return `Systran/faster-whisper-${model}`;
}

function cached(deps: SetupDeps, model: string): boolean {
  const dir = path.join(hubDir(deps), `models--${repoOf(model).replace('/', '--')}`, 'snapshots');
  try {
    return deps.listDir(dir).some((snap) => deps.exists(path.join(dir, snap, 'model.bin')));
  } catch {
    return false;
  }
}

/** Whether the made collection has the React scene with the watch window in it. */
function reactSceneLine(deps: SetupDeps, file: string): CheckLine {
  const label = 'OBS React scene';
  const scene = OBS_SCENES.react;
  if (!deps.readText) return { step: 6, label, state: 'warn', detail: `config/obs/Yapped-2.json was not read here: whether it has "${scene}" is not known.` };
  let parsed: { sources?: { name?: unknown; settings?: { items?: { name?: unknown }[] } }[] };
  try {
    parsed = JSON.parse(deps.readText(file)) as typeof parsed;
  } catch (err) {
    return { step: 6, label, state: 'missing', detail: `config/obs/Yapped-2.json could not be read: ${err instanceof Error ? err.message : String(err)}.`, fix: 'Make it again: pnpm --filter @yapped/engine obs-collection.' };
  }
  const sources = Array.isArray(parsed.sources) ? parsed.sources : [];
  const react = sources.find((one) => one.name === scene);
  const watch = !!react && (react.settings?.items ?? []).some((one) => one.name === SOURCE_NAMES.watch);
  if (react && watch) return { step: 6, label, state: 'ok', detail: `"${scene}" is there with "${SOURCE_NAMES.watch}" in it.` };
  return { step: 6, label, state: 'missing', detail: react ? `"${scene}" is there without "${SOURCE_NAMES.watch}".` : `There is no "${scene}" scene: this collection was made before the react scene.`, fix: 'Make it again (pnpm --filter @yapped/engine obs-collection) and import it in OBS again.' };
}

export async function checkSetup(deps: SetupDeps): Promise<SetupReport> {
  const lines: CheckLine[] = [];
  const set = (key: string) => !!deps.env(key);
  const add = (line: CheckLine) => lines.push(line);
  const said = (keys: string[]) => keys.map((k) => `${k} ${set(k) ? 'set' : 'not set'}`).join(', ');

  // 2. ffmpeg.
  const ffmpeg = await deps.run('ffmpeg', ['-version']).catch(() => null);
  const version = ffmpeg?.match(/ffmpeg version (\S+)/)?.[1];
  add(ffmpeg ? { step: 2, label: 'ffmpeg', state: 'ok', detail: `ffmpeg ${version ?? '(version not read)'}.` } : { step: 2, label: 'ffmpeg', state: 'missing', detail: 'ffmpeg could not be run.', fix: 'Install ffmpeg 8 and put it on the PATH, then open a new terminal.' });

  // 3. Local transcription.
  const python = deps.env('YAPPED_PYTHON') ?? 'python';
  const loads = await deps
    .run(python, [path.join(deps.repoRoot, 'engine', 'scripts', 'whisper-words.py'), '--check'])
    .then((out) => (JSON.parse(out.trim().split(/\r?\n/).at(-1) ?? '{}') as { ok?: boolean }).ok === true)
    .catch(() => false);
  add(
    loads
      ? { step: 3, label: 'faster-whisper', state: 'ok', detail: `faster-whisper loads (${python}).` }
      : { step: 3, label: 'faster-whisper', state: 'missing', detail: `faster-whisper does not load with ${python}.`, fix: 'pip install faster-whisper (and the NVIDIA libraries for the graphics card), or set YAPPED_PYTHON. Until then set YAPPED_STT=local so nothing goes to the paid transcriber.' },
  );
  const main = deps.env('YAPPED_WHISPER_MODEL') ?? 'medium';
  const fast = deps.env('YAPPED_EARS_FAST') ?? 'small.en';
  const wanted = [main, ...(fast === 'off' ? [] : [fast])];
  const absent = wanted.filter((m) => !cached(deps, m));
  add({
    step: 3,
    label: 'Whisper models',
    state: absent.length ? 'warn' : 'ok',
    detail: absent.length ? `Not on this computer yet: ${absent.join(', ')}. Present: ${wanted.filter((m) => !absent.includes(m)).join(', ') || 'none'}.` : `On this computer: ${wanted.join(', ')}${cached(deps, 'base') ? ', base' : ''}.`,
    ...(absent.length ? { fix: `Transcribe one short session on this computer while not live: faster-whisper fetches ${absent.join(' and ')} once (a free download from Hugging Face). The ears' quick model is never fetched by itself.` } : {}),
  });
  const stt = deps.env('YAPPED_STT');
  if (stt === 'fal') add({ step: 3, label: 'Transcriber', state: 'warn', detail: 'YAPPED_STT=fal: every edit is transcribed by the paid service.', fix: 'Leave YAPPED_STT blank (or set it to local) to transcribe on this computer for free.' });

  // 4. Disk.
  const free = await deps.freeBytes(deps.exists(deps.projects) ? deps.projects : deps.repoRoot).catch(() => null);
  const mbPerMin = Number(deps.env('YAPPED_DISK_MB_PER_MINUTE')) || 115;
  if (free === null) add({ step: 4, label: 'Disk', state: 'warn', detail: 'The free space could not be read.' });
  else {
    const hours = free / (mbPerMin * 1024 ** 2) / 60;
    add({ step: 4, label: 'Disk', state: hours < 2 ? 'warn' : 'ok', detail: `${(free / 1024 ** 3).toFixed(0)} GB free where recordings go: about ${hours.toFixed(1)} hours of recording at ${mbPerMin} MB a minute.`, ...(hours < 2 ? { fix: 'Move old previews and renders to another drive. Nothing is deleted for you.' } : {}) });
  }

  // 6. OBS.
  const collectionFile = path.join(deps.repoRoot, 'config', 'obs', 'Yapped-2.json');
  const collection = deps.exists(collectionFile);
  add({ step: 6, label: 'OBS scene collection', state: collection ? 'ok' : 'missing', detail: collection ? `config/obs/Yapped-2.json is made (the "${COLLECTION_NAME}" collection).` : `config/obs/Yapped-2.json is not made yet (the "${COLLECTION_NAME}" collection).`, ...(collection ? {} : { fix: 'pnpm --filter @yapped/engine obs-collection, then import it in OBS (docs/studio/sources.md).' }) });
  if (collection) add(reactSceneLine(deps, collectionFile));
  const watchPage = deps.exists(path.join(deps.repoRoot, 'studio', 'dist', 'watch.html'));
  add({ step: 6, label: 'Watch page', state: watchPage ? 'ok' : 'missing', detail: watchPage ? 'studio/dist/watch.html is built.' : 'studio/dist/watch.html is not built.', ...(watchPage ? {} : { fix: 'pnpm build (pnpm start builds it too).' }) });
  add({ step: 6, label: 'Window titles OBS looks for', state: 'ok', detail: `"${DEFAULT_COLLECTION.cameraWindow.title}" and "${DEFAULT_COLLECTION.watchWindow.title}". Keep both windows open, never minimised or covered.` });
  if (deps.env('YAPPED_OBS') !== 'on') add({ step: 6, label: 'OBS control', state: 'off', detail: 'YAPPED_OBS is not on: the studio does not switch OBS scenes or start its recording.', fix: 'Set YAPPED_OBS=on and OBS_WEBSOCKET_PASSWORD to use it.' });
  else {
    const port = Number(deps.env('OBS_WEBSOCKET_PORT')) || 4455;
    const up = await deps.reachable(port, 1500).catch(() => false);
    const password = set('OBS_WEBSOCKET_PASSWORD');
    add({
      step: 6,
      label: 'OBS control',
      state: up && password ? 'ok' : 'missing',
      detail: `${up ? `OBS WebSocket reachable on 127.0.0.1:${port}` : `Nothing answers on 127.0.0.1:${port}`}; OBS_WEBSOCKET_PASSWORD ${password ? 'set' : 'not set'}. (Whether the password is right is only known when the engine signs in.)`,
      ...(up && password ? {} : { fix: up ? 'Add OBS_WEBSOCKET_PASSWORD from OBS, Tools, WebSocket Server Settings, Show Connect Info.' : 'Open OBS and switch its WebSocket server on (Tools, WebSocket Server Settings), or set OBS_WEBSOCKET_PORT.' }),
    });
  }

  // 7. Budgets: today's spending, read from this computer's own records.
  for (const kind of SPEND_KINDS) {
    const s = spendStatus(kind);
    add({ step: 7, label: `Budget: ${s.label}`, state: s.level === 'ok' ? 'ok' : 'warn', detail: s.detail.replace(`${s.label}: `, ''), ...(s.level === 'ok' ? {} : { fix: s.level === 'over' ? `Spent: ${s.whenSpent}.` : 'Near its budget.' }) });
  }

  // 8. Upload-Post.
  const profilesDir = path.join(deps.projects, '_publishing', 'profiles');
  let profiles = 0;
  try {
    profiles = deps.listDir(profilesDir).filter((n) => n.endsWith('.json')).length;
  } catch {
    profiles = 0;
  }
  add({ step: 8, label: 'Upload-Post', state: set('UPLOAD_POST_API_KEY') ? 'ok' : 'missing', detail: `UPLOAD_POST_API_KEY ${set('UPLOAD_POST_API_KEY') ? 'set' : 'not set'}; ${profiles} publishing profile${profiles === 1 ? '' : 's'} kept here (five expected).`, fix: 'Run `cd engine && pnpm publish-discover` (read only: one look at Upload-Post, nothing posted), then check each profile in the Publish tab.' });

  // 9. Restream.
  const restreamKeys = set('RESTREAM_CLIENT_ID') && set('RESTREAM_CLIENT_SECRET');
  const signedIn = deps.exists(path.join(deps.projects, '_secrets', 'restream.json'));
  add({ step: 9, label: 'Restream', state: restreamKeys && signedIn ? 'ok' : restreamKeys ? 'warn' : 'missing', detail: `${said(['RESTREAM_CLIENT_ID', 'RESTREAM_CLIENT_SECRET'])}; ${signedIn ? 'a sign-in is saved (not read here)' : 'no sign-in saved'}.`, ...(restreamKeys && signedIn ? {} : { fix: restreamKeys ? 'Press "Sign in to Restream" in the studio\'s chat source.' : 'Add the Restream app keys to .env.' }) });

  // 10-14. Keys for what costs money.
  const anthropic = set('ANTHROPIC_API_KEY') || set('ANTHROPIC_AUTH_TOKEN') || deps.exists(path.join(deps.home, '.config', 'anthropic'));
  const router = set('OPENROUTER_API_KEY') || set('FAL_KEY');
  add({ step: 10, label: 'Model keys', state: anthropic || router ? 'ok' : 'missing', detail: `Anthropic ${anthropic ? 'set (a key, a token or a sign-in)' : 'not set'}; ${said(['OPENROUTER_API_KEY', 'FAL_KEY'])}.`, ...(anthropic || router ? {} : { fix: 'Add ANTHROPIC_API_KEY (or OPENROUTER_API_KEY or FAL_KEY). Without one, briefs are written by plain rules and nothing is edited by a model.' }) });
  add({ step: 11, label: 'Reader voice', state: set('FAL_KEY') ? 'ok' : 'missing', detail: `FAL_KEY ${set('FAL_KEY') ? 'set' : 'not set'}; voice ${deps.env('YAPPED_READER_VOICE') ?? 'Brian'}.`, ...(set('FAL_KEY') ? {} : { fix: 'Add FAL_KEY, or items are shown instead of spoken.' }) });
  const gemini = set('GEMINI_API_KEY') || set('GOOGLE_API_KEY');
  add({ step: 12, label: 'Gemini realtime', state: gemini ? 'ok' : 'missing', detail: `GEMINI_API_KEY ${gemini ? 'set' : 'not set'}.` });
  add({ step: 13, label: 'Chain voice (ElevenLabs)', state: set('ELEVENLABS_API_KEY') && anthropic ? 'ok' : 'missing', detail: `ELEVENLABS_API_KEY ${set('ELEVENLABS_API_KEY') ? 'set' : 'not set'}; ELEVENLABS_VOICE ${set('ELEVENLABS_VOICE') ? 'set' : 'not set (the default, Andrew)'}; the writer needs Anthropic (${anthropic ? 'set' : 'not set'}).` });
  add({ step: 14, label: 'Other voices (optional)', state: set('OPENAI_API_KEY') ? 'ok' : 'off', detail: `${said(['OPENAI_API_KEY'])}; Grok uses FAL_KEY (${set('FAL_KEY') ? 'set' : 'not set'}).` });

  const wouldSpend: WouldSpend[] = [
    { step: 10, what: 'Write one brief with a model', cost: 'about $0.01-0.05', ready: anthropic || router },
    { step: 11, what: 'Make a new deck\'s reader lines (kept afterwards)', cost: 'about $0.10 per 1,000 characters; a whole deck about $0.25, once', ready: set('FAL_KEY') },
    { step: 12, what: 'Two minutes with Gemini Live', cost: 'about $0.20', ready: gemini },
    { step: 13, what: 'Two minutes with the chain, once per voice', cost: 'about $0.20-0.50 each (estimated), plus ElevenLabs characters from your plan', ready: set('ELEVENLABS_API_KEY') && anthropic },
    { step: 14, what: 'Two minutes with Grok Voice or OpenAI realtime (optional)', cost: 'about $0.16 (Grok) or $0.10-0.20 (OpenAI)', ready: set('FAL_KEY') || set('OPENAI_API_KEY') },
    { step: 15, what: 'The first produced recording and its edit', cost: 'about $0.50-1 for 5-10 minutes', ready: gemini || (set('ELEVENLABS_API_KEY') && anthropic) },
  ];
  return { at: new Date().toISOString(), lines, wouldSpend };
}

const MARK: Record<CheckState, string> = { ok: 'ok  ', missing: 'MISS', warn: 'warn', off: 'off ' };

/** The report in words, in the checklist's order. */
export function describe(report: SetupReport): string[] {
  const out = ['Yapped setup check. Read only: nothing was sent anywhere, nothing was written, and no key is shown.', ''];
  const parts: [string, (step: number) => boolean][] = [
    ['Part A: free, on this computer', (s) => s <= 7],
    ['Part B: free, reaches a service read only (run these yourself)', (s) => s === 8 || s === 9],
    ['Part C: keys for what costs money', (s) => s >= 10],
  ];
  for (const [title, inPart] of parts) {
    out.push(title);
    for (const line of report.lines.filter((l) => inPart(l.step))) {
      out.push(`  [${MARK[line.state]}] step ${String(line.step).padStart(2)}  ${line.label}: ${line.detail}`);
      if (line.fix && line.state !== 'ok') out.push(`                     ${line.fix}`);
    }
    out.push('');
  }
  out.push('Would spend money, not run (do these by hand, one at a time, and watch Spending):');
  for (const w of report.wouldSpend) out.push(`  step ${String(w.step).padStart(2)}  ${w.what}: ${w.cost}${w.ready ? '' : ' (its keys are not set yet)'}`);
  out.push('', 'The steps are in docs/studio/first-use-checklist.md.');
  return out;
}

/** The real computer. */
export function realDeps(): SetupDeps {
  return {
    env,
    run: async (bin, args) => (await run(bin, args)).stdout.toString(),
    reachable: (port, timeoutMs) =>
      new Promise((resolve) => {
        const socket = net.connect({ host: '127.0.0.1', port });
        const done = (up: boolean) => {
          socket.destroy();
          resolve(up);
        };
        socket.setTimeout(timeoutMs, () => done(false));
        socket.once('connect', () => done(true));
        socket.once('error', () => done(false));
      }),
    exists: (file) => fs.existsSync(file),
    readText: (file) => fs.readFileSync(file, 'utf8'),
    listDir: (dir) => fs.readdirSync(dir),
    freeBytes: async (dir) => {
      const stats = await fs.promises.statfs(dir);
      return Number(stats.bavail) * Number(stats.bsize);
    },
    home: os.homedir(),
    projects: projectsDir,
    repoRoot,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  checkSetup(realDeps())
    .then((report) => {
      console.log(process.argv.includes('--json') ? JSON.stringify(report, null, 2) : describe(report).join('\n'));
    })
    .catch((err: unknown) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}

