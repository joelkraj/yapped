import fsp from 'node:fs/promises';
import path from 'node:path';
import type { MediaAsset, MetricSnapshot, OutboxItem } from '@yapped/shared';
import { mapLimit, readJsonCached } from '../json-cache.js';
import { CorruptRecord, type JsonStore } from '../publish/store.js';
import type { BriefFact, LearningInputs, SessionFacts, SkipDecision, TasteVerdict } from './model.js';

/**
 * Reading what the learning view needs, and nothing else: the publishing records (profiles, the outbox,
 * the metric snapshots and the media assets), the session folders the published Shorts came from, Joel's
 * taste files, his Skips in the old posts file, and the briefs.
 *
 * Read only. Nothing here writes, migrates or asks a provider anything, so opening the learning view can
 * never change a record or send a request. A record that cannot be read is named in `unreadable` and left
 * out; it is never taken as empty and never stops the rest.
 */

export interface SourceDirs {
  store: JsonStore;
  /** Read each session's edit files (the learning view uses them; Today does not). Default yes. */
  edits?: boolean;
  projectsDir: string;
  /** Where the taste files are (taste.jsonl, taste-<channel>.jsonl). */
  editingDir: string;
  now: number;
}

const SESSION_ID = /^\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}-[0-9a-f]{6}$/;

async function readJsonFile<T>(file: string, unreadable: string[], label: string, as?: string, pick?: (value: unknown) => T): Promise<T | undefined> {
  // Kept between calls and read again only when the file changes (json-cache.ts): Today asks for these on every refresh.
  const r = await readJsonCached<T>(file, as, pick);
  if (r.state === 'ok') return r.value;
  if (r.state !== 'missing') unreadable.push(label);
  return undefined;
}

const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

function editFacts(value: unknown): SessionFacts['edits'][string] {
  const e = (value ?? {}) as Record<string, unknown>;
  const cuts = (Array.isArray(e.cuts) ? (e.cuts as { startSec?: unknown; endSec?: unknown }[]) : []).flatMap((c) =>
    num(c?.startSec) !== undefined && num(c?.endSec) !== undefined ? [{ startSec: num(c.startSec)!, endSec: num(c.endSec)! }] : [],
  );
  const hook = e.hook as { text?: unknown } | undefined;
  return { ...(str(e.title) ? { title: str(e.title)! } : {}), ...(str(e.layout) ? { layout: str(e.layout)! } : {}), cuts, ...(str(hook?.text) ? { hook: str(hook?.text)! } : {}) };
}

/**
 * What one session folder says about how it was made. `edits: false` leaves the edit files unread, for a
 * caller (Today) that does not use them.
 */
export async function sessionFacts(projectsDir: string, sessionId: string, unreadable: string[], opts: { edits?: boolean } = {}): Promise<SessionFacts | undefined> {
  const dir = path.join(projectsDir, sessionId);
  if (!(await fsp.stat(dir).then((s) => s.isDirectory(), () => false))) return undefined;
  const at = (rel: string) => readJsonFile<Record<string, unknown>>(path.join(dir, rel), unreadable, `${sessionId}/${rel}`);
  const [info, production, produce, report, timeline] = await Promise.all([at('session.json'), at('production.json'), at('produce.json'), at('capture-report.json'), at('timeline.json')]);

  const deckFiles = (await fsp.readdir(path.join(dir, 'deck')).catch(() => [] as string[])).filter((f) => f.endsWith('.json')).sort();
  const deckIds = deckFiles.map((f) => f.slice(0, -5));
  const chosen = str(production?.deckId) ?? (deckIds.length === 1 ? deckIds[0] : undefined);
  let deck: SessionFacts['deck'];
  if (chosen) {
    const d = await at(`deck/${chosen}.json`);
    deck = { id: chosen, ...(str(d?.title) ? { title: str(d?.title)! } : {}), ...(str(d?.format) ? { format: str(d?.format)! } : {}), ...(str(d?.goal) ? { goal: str(d?.goal)! } : {}) };
  }

  const policy = (production?.policy ?? {}) as { performance?: unknown; participation?: unknown; knowledge?: { creator?: unknown; cohost?: unknown } };
  const brief = (production?.brief ?? {}) as { promise?: unknown; opening?: unknown };
  const prod: SessionFacts['production'] = production
    ? {
        ...(str(production.preset) ? { preset: str(production.preset)! } : {}),
        ...(str(policy.performance) ? { performance: str(policy.performance)! } : {}),
        ...(str(policy.participation) ? { participation: str(policy.participation)! } : {}),
        ...(policy.knowledge ? { knowledge: { ...(str(policy.knowledge.creator) ? { creator: str(policy.knowledge.creator)! } : {}), ...(str(policy.knowledge.cohost) ? { cohost: str(policy.knowledge.cohost)! } : {}) } } : {}),
        ...(str(production.briefId) ? { briefId: str(production.briefId)! } : {}),
        ...(str(brief.promise) ? { promise: str(brief.promise)! } : {}),
        ...(str(brief.opening) ? { opening: str(brief.opening)! } : {}),
      }
    : undefined;

  const reportSec = num(report?.wallDurationSec);
  const timelineSec = num(timeline?.durationSec);

  const shorts = (Array.isArray(produce?.shorts) ? (produce.shorts as Record<string, unknown>[]) : []).flatMap((s) =>
    str(s.id)
      ? [{ id: str(s.id)!, ...(str(s.title) ? { title: str(s.title)! } : {}), rendered: s.rendered === true, belowBar: s.belowBar === true, whole: s.whole === true, ...(str(s.layout) ? { layout: str(s.layout)! } : {}) }]
      : [],
  );

  // Only what is used of an edit is kept: its file also holds the words, and can be large.
  const edits: SessionFacts['edits'] = {};
  const editFiles = opts.edits === false ? [] : (await fsp.readdir(path.join(dir, 'edits')).catch(() => [] as string[])).filter((f) => f.endsWith('.json'));
  const read = await Promise.all(editFiles.map((f) => readJsonFile(path.join(dir, 'edits', f), unreadable, `${sessionId}/edits/${f}`, 'learning-edit', editFacts)));
  editFiles.forEach((f, i) => {
    if (read[i]) edits[f.slice(0, -5)] = read[i]!;
  });

  return {
    sessionId,
    ...(str(info?.channel) ? { channel: str(info?.channel)! } : {}),
    ...(str(info?.persona) ? { cohost: str(info?.persona)! } : {}),
    ...(deck ? { deck } : {}),
    deckIds,
    ...(prod ? { production: prod } : {}),
    ...(reportSec !== undefined ? { recordedSec: reportSec, recordedFrom: 'capture-report' as const } : timelineSec !== undefined ? { recordedSec: timelineSec, recordedFrom: 'timeline' as const } : {}),
    shorts,
    edits,
  };
}

/** Joel's Post and Skip verdicts from every taste file. A line that cannot be read is named, and the rest kept. */
export async function readVerdicts(editingDir: string, unreadable: string[]): Promise<TasteVerdict[]> {
  const files = (await fsp.readdir(editingDir).catch(() => [] as string[])).filter((f) => /^taste(-[a-z0-9-]+)?\.jsonl$/.test(f)).sort();
  const out: TasteVerdict[] = [];
  for (const f of files) {
    const channel = f === 'taste.jsonl' ? 'main' : f.slice('taste-'.length, -'.jsonl'.length);
    const text = await fsp.readFile(path.join(editingDir, f), 'utf8').catch(() => null);
    if (text === null) {
      unreadable.push(`editing/${f}`);
      continue;
    }
    text.split(/\r?\n/).forEach((line, i) => {
      if (!line.trim()) return;
      try {
        const v = JSON.parse(line) as { good?: unknown; why?: unknown; title?: unknown };
        if (typeof v.good !== 'boolean' || typeof v.title !== 'string') throw new Error('not a verdict');
        out.push({ channel, good: v.good, why: typeof v.why === 'string' ? v.why : '', title: v.title, line: i + 1 });
      } catch {
        unreadable.push(`editing/${f}:${i + 1}`);
      }
    });
  }
  return out;
}

/** The Skips the old posts file keeps. Its posted records are in the outbox now and read from there. */
export async function readSkips(projectsDir: string, unreadable: string[]): Promise<SkipDecision[]> {
  const posts = await readJsonFile<Record<string, Record<string, unknown>>>(path.join(projectsDir, '_posting', 'posts.json'), unreadable, '_posting/posts.json');
  return Object.values(posts ?? {}).flatMap((p) =>
    p?.status === 'skipped' && str(p.key)
      ? [{ key: str(p.key)!, ...(str(p.channel) ? { channel: str(p.channel)! } : {}), title: str(p.title) ?? '', duplicate: p.duplicate === true, at: str(p.updatedAt) ?? '' }]
      : [],
  );
}

export async function readBriefs(projectsDir: string, unreadable: string[]): Promise<BriefFact[]> {
  const dir = path.join(projectsDir, '_briefs');
  const files = (await fsp.readdir(dir).catch(() => [] as string[])).filter((f) => f.endsWith('.json')).sort();
  const out: BriefFact[] = [];
  for (const f of files) {
    const b = await readJsonFile<Record<string, unknown>>(path.join(dir, f), unreadable, `_briefs/${f}`);
    if (b && str(b.id) && str(b.createdAt)) out.push({ id: str(b.id)!, createdAt: str(b.createdAt)!, ...(str(b.profileId) ? { profileId: str(b.profileId)! } : {}) });
  }
  return out;
}

/** Everything the snapshot is built from. */
export async function readLearningInputs(dirs: SourceDirs): Promise<LearningInputs> {
  const unreadable: string[] = [];
  const { store } = dirs;
  const [profiles, outbox, assetList] = await Promise.all([
    store.list<{ id: string; name: string; channels?: string[] }>('profiles'),
    store.list<OutboxItem>('outbox'),
    store.list<MediaAsset>('assets'),
  ]);
  unreadable.push(...profiles.corrupt, ...outbox.corrupt, ...assetList.corrupt);

  const snapshots: Record<string, MetricSnapshot[]> = {};
  for (const item of outbox.records) {
    try {
      snapshots[item.plan.id] = (await store.read<{ snapshots: MetricSnapshot[] }>(`metrics/${item.plan.id}.json`))?.snapshots ?? [];
    } catch (err) {
      // A broken metrics file is a read that failed, not a post with no numbers: name it.
      if (err instanceof CorruptRecord) unreadable.push(err.file);
      else throw err;
    }
  }

  // The sessions the published work came from, and every session the editor made Shorts from (for the per-hour yield).
  const fromOutbox = outbox.records.map((i) => i.plan.key.split('/')[0]!).filter(Boolean);
  const onDisk = (await fsp.readdir(dirs.projectsDir).catch(() => [] as string[])).filter((n) => SESSION_ID.test(n));
  const sessions: Record<string, SessionFacts> = {};
  const ids = [...new Set([...fromOutbox, ...onDisk])].sort();
  // A few folders at a time: one by one, each small read waits its turn behind a busy disk.
  const facts = await mapLimit(ids, 8, (id) => sessionFacts(dirs.projectsDir, id, unreadable, { edits: dirs.edits !== false }));
  ids.forEach((id, i) => {
    if (facts[i]) sessions[id] = facts[i]!;
  });

  const [verdicts, skips, briefs] = await Promise.all([readVerdicts(dirs.editingDir, unreadable), readSkips(dirs.projectsDir, unreadable), readBriefs(dirs.projectsDir, unreadable)]);
  return {
    now: dirs.now,
    profiles: profiles.records.map((p) => ({ id: p.id, name: p.name, channels: p.channels ?? [] })),
    items: outbox.records,
    snapshots,
    assets: Object.fromEntries(assetList.records.map((a) => [a.id, a])),
    sessions,
    verdicts,
    skips,
    briefs,
    unreadable,
  };
}
