import { createHash } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { ContentKind } from '@yapped/shared';

/**
 * Where each piece of a session's edit has got to, kept so that a restart picks up the work that is left
 * instead of choosing, building and rendering every Short again.
 *
 * The record is one file per session, `production/stages.json` inside the project folder, written whole
 * and renamed into place so a crash leaves the old record or the new one, never half of one. (It is kept
 * out of `edits/` because everything there that ends in .json is read as an edit.)
 *
 * A stage is one step for one thing: choosing the candidates for the session (`select`), building one
 * candidate's edit decision (`edit:<candidate>`), rendering it (`render:<candidate>`), and the full
 * episode (`episode`). Each says what it was made from, as hashes of its inputs and the version of the
 * code, model and settings that made it. A stage whose inputs, versions and outputs are all as they were
 * is done and is not done again. A stage whose inputs changed is done again as a new revision.
 */

export type StageKind = 'select' | 'edit' | 'render' | 'episode';
export type StageStatus = 'running' | 'done' | 'failed' | 'held';

export interface StageOutput {
  /** Inside the project folder, with forward slashes. */
  path: string;
  sha256?: string;
  bytes?: number;
}

export interface StageRecord {
  id: string;
  kind: StageKind;
  /** The candidate a per-Short stage works for: the picker's id for it, which stays the same across revisions. */
  candidate?: string;
  /** The edit the stage made or rendered. A new revision that must not overwrite one a post names gets an id of its own. */
  editId?: string;
  /** What the finished video is, for the publishing policy (autopilot leaves whole games alone unless a policy allows them). */
  contentKind?: ContentKind;
  /** 1 for the first; one more each time the stage's inputs changed and it was made again. */
  revision: number;
  /** The edit id this revision replaced, when it is not the same one (see `editId`). */
  previous?: string;
  /** Hashes of what the stage read: the transcript, the event log, the edit decision, the source media. */
  inputs: Record<string, string>;
  /** The code, model, prompt and settings it was made with. A change to any is a change of input. */
  config: Record<string, string | number | boolean>;
  /** One hash of all of the above: equal keys mean the same work. */
  key: string;
  status: StageStatus;
  outputs: StageOutput[];
  /** Why it failed, or why it is held, in plain words. */
  error?: string;
  /** Something that went wrong without failing the stage, like the picker having no model. */
  notes?: string[];
  /** What the stage found out that is not a file, like the layout a Short was rendered in. */
  result?: Record<string, string>;
  attempts: number;
  startedAt: string;
  finishedAt?: string;
}

export interface StageBook {
  v: 1;
  sessionId: string;
  updatedAt: string;
  stages: Record<string, StageRecord>;
}

export const STAGES_FILE = path.join('production', 'stages.json');

export const sha256 = (text: string | Buffer) => createHash('sha256').update(text).digest('hex');

/** The hash of a file's bytes, or 'missing'. */
export async function hashFile(file: string): Promise<string> {
  const hash = createHash('sha256');
  try {
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk as Buffer);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
    throw err;
  }
  return hash.digest('hex');
}

/**
 * Who a big media file is, without reading all of it: its name, size and when it was written. A camera
 * file is gigabytes, and the recorder never rewrites a finished original in place, so a change of size or
 * time is a different original.
 */
export async function mediaIdentity(file: string): Promise<string> {
  try {
    const s = await fsp.stat(file);
    return sha256(`${path.basename(file)}|${s.size}|${Math.round(s.mtimeMs)}`);
  } catch {
    return 'missing';
  }
}

/** One key for a stage's inputs and settings, independent of the order they were written in. */
export function stageKey(inputs: Record<string, string>, config: Record<string, string | number | boolean>): string {
  const sorted = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
  return sha256(JSON.stringify({ inputs: sorted(inputs), config: sorted(config) })).slice(0, 32);
}

const rel = (projectDir: string, file: string) => path.relative(projectDir, file).split(path.sep).join('/');

/** Describe a written output: where it is, and its hash and size (so a file changed or cut short since is noticed). */
export async function outputOf(projectDir: string, file: string): Promise<StageOutput> {
  const s = await fsp.stat(file);
  return { path: rel(projectDir, file), sha256: await hashFile(file), bytes: s.size };
}

/**
 * The stage record of one session. Every change is written straight away: the point of it is to survive
 * the process being killed between any two lines.
 */
export class Stages {
  readonly file: string;
  private book: StageBook;

  private constructor(
    readonly projectDir: string,
    book: StageBook,
    private now: () => Date,
  ) {
    this.file = path.join(projectDir, STAGES_FILE);
    this.book = book;
  }

  static async open(projectDir: string, now: () => Date = () => new Date()): Promise<Stages> {
    const file = path.join(projectDir, STAGES_FILE);
    let book: StageBook = { v: 1, sessionId: path.basename(projectDir), updatedAt: now().toISOString(), stages: {} };
    try {
      const read = JSON.parse(await fsp.readFile(file, 'utf8')) as StageBook;
      if (read && read.v === 1 && read.stages) book = read;
    } catch (err) {
      // No record yet is a first run. A record that cannot be read is put aside, not trusted and not lost:
      // the work is done again, which is slow but never wrong.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') await fsp.rename(file, `${file}.unreadable-${Date.now()}`).catch(() => undefined);
    }
    return new Stages(projectDir, book, now);
  }

  get(id: string): StageRecord | undefined {
    return this.book.stages[id];
  }

  all(): StageRecord[] {
    return Object.values(this.book.stages);
  }

  /**
   * Whether a stage's last result can be used as it is: it finished, from the same inputs and settings,
   * and every file it wrote is still there with the size it had. (The size, not the hash, so a resume
   * does not read every rendered video again; a hand-edited edit decision is caught by its own hash.)
   */
  usable(id: string, key: string): StageRecord | null {
    const was = this.book.stages[id];
    if (!was || was.status !== 'done' || was.key !== key) return null;
    for (const out of was.outputs) {
      try {
        const s = fs.statSync(path.join(this.projectDir, out.path));
        if (out.bytes !== undefined && s.size !== out.bytes) return null;
      } catch {
        return null;
      }
    }
    return was;
  }

  /** Mark a stage as being worked on. A changed key makes it the next revision. */
  async begin(id: string, fields: Pick<StageRecord, 'kind' | 'inputs' | 'config'> & Partial<Pick<StageRecord, 'candidate' | 'editId' | 'contentKind' | 'previous'>>): Promise<StageRecord> {
    const was = this.book.stages[id];
    const key = stageKey(fields.inputs, fields.config);
    const changed = !!was && was.key !== key && was.status === 'done';
    const record: StageRecord = {
      id,
      kind: fields.kind,
      ...(fields.candidate ? { candidate: fields.candidate } : {}),
      ...(fields.editId ?? was?.editId ? { editId: fields.editId ?? was?.editId } : {}),
      ...(fields.contentKind ?? was?.contentKind ? { contentKind: fields.contentKind ?? was?.contentKind } : {}),
      revision: was ? was.revision + (changed ? 1 : 0) : 1,
      ...(fields.previous ? { previous: fields.previous } : was?.previous ? { previous: was.previous } : {}),
      inputs: fields.inputs,
      config: fields.config,
      key,
      status: 'running',
      outputs: [],
      attempts: (was && was.key === key ? was.attempts : 0) + 1,
      startedAt: this.now().toISOString(),
    };
    this.book.stages[id] = record;
    await this.save();
    return record;
  }

  /**
   * The stage finished. Inputs that could only be known once it ran (the transcript, made by the stage
   * that needed it) are given here, and the key is made again from them, so the next run compares like
   * with like.
   */
  async done(id: string, outputs: StageOutput[], patch: Partial<StageRecord> = {}): Promise<StageRecord> {
    const record = this.must(id);
    Object.assign(record, patch, { status: 'done' as const, outputs, finishedAt: this.now().toISOString() });
    if (patch.inputs) record.key = stageKey(record.inputs, record.config);
    delete record.error;
    await this.save();
    return record;
  }

  async failed(id: string, err: unknown, status: 'failed' | 'held' = 'failed'): Promise<StageRecord> {
    const record = this.must(id);
    record.status = status;
    record.error = (err instanceof Error ? err.message : String(err)).slice(0, 2000);
    record.finishedAt = this.now().toISOString();
    await this.save();
    return record;
  }

  /** Change a record without running it again: a hand edit taken in as a new revision, a new edit id. */
  async patch(id: string, patch: Partial<StageRecord>): Promise<StageRecord> {
    const record = this.must(id);
    Object.assign(record, patch);
    await this.save();
    return record;
  }

  private must(id: string): StageRecord {
    const record = this.book.stages[id];
    if (!record) throw new Error(`no stage ${id}`);
    return record;
  }

  private async save() {
    this.book.updatedAt = this.now().toISOString();
    await fsp.mkdir(path.dirname(this.file), { recursive: true });
    const temp = `${this.file}.${process.pid}.tmp`;
    await fsp.writeFile(temp, JSON.stringify(this.book, null, 2));
    await fsp.rename(temp, this.file);
  }
}
