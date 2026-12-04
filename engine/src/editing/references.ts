import fsp from 'node:fs/promises';
import path from 'node:path';

/**
 * Which of a session's edits the publishing records name, so a new revision of one is written beside it
 * and never over it.
 *
 * A post names its file by path and content hash (see publish/assets.ts): a render redone in place would
 * be held at sending as "changed since it was approved", and a post already made would lose the record of
 * what it showed. So an edit named by any outbox item, any asset record, or the old posts file is treated
 * as kept, whatever state its post is in.
 *
 * This only reads the publishing folder. It never opens the outbox through the publishing service, which
 * would carry the old posts over and bring channels in: an edit must not change the publishing records.
 */

export interface References {
  /** Edit ids of the session named by a plan, an asset or an old post. `episode` stands for the full episode. */
  edits: Set<string>;
}

/**
 * Every record in a publishing folder. A folder that is not there holds none. A folder that cannot be
 * listed, or a record that cannot be read, is an error, never "names nothing": the caller then treats
 * every edit as named, so a half-written or damaged record can never let a posted video be made over.
 * (The publishing store keeps the same rule for the same reason.)
 */
async function jsonFiles(dir: string): Promise<unknown[]> {
  let names: string[];
  try {
    names = (await fsp.readdir(dir)).filter((name) => name.endsWith('.json'));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  const out: unknown[] = [];
  for (const name of names) {
    const file = path.join(dir, name);
    let text: string;
    try {
      text = await fsp.readFile(file, 'utf8');
    } catch (err) {
      // Gone between listing and reading (the store renames records into place): it names nothing now.
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw err;
    }
    try {
      out.push(JSON.parse(text));
    } catch {
      throw new Error(`the publishing record ${file} cannot be read`);
    }
  }
  return out;
}

/** The edit id in a path inside the projects folder: `<session>/edits/<edit>/<file>` or `<session>/episode/...`. */
function editInPath(sessionId: string, rel: string | undefined): string | null {
  if (!rel) return null;
  const parts = rel.split(/[\\/]/);
  if (parts[0] !== sessionId) return null;
  if (parts[1] === 'edits' && parts[2]) return parts[2].replace(/\.json$/, '');
  if (parts[1] === 'episode') return 'episode';
  return null;
}

export async function referencedEdits(projectsDir: string, sessionId: string): Promise<References> {
  const edits = new Set<string>();
  const root = path.join(projectsDir, '_publishing');
  const byKey = (key: unknown) => {
    if (typeof key !== 'string') return;
    const [session, edit] = key.split('/');
    if (session === sessionId && edit) edits.add(edit);
  };
  for (const item of (await jsonFiles(path.join(root, 'outbox'))) as { plan?: { key?: string; asset?: { path?: string } } }[]) {
    byKey(item.plan?.key);
    const named = editInPath(sessionId, item.plan?.asset?.path);
    if (named) edits.add(named);
  }
  for (const asset of (await jsonFiles(path.join(root, 'assets'))) as { source?: { sessionId?: string; editId?: string }; revision?: { path?: string } }[]) {
    if (asset.source?.sessionId === sessionId && asset.source.editId) edits.add(asset.source.editId);
    const named = editInPath(sessionId, asset.revision?.path);
    if (named) edits.add(named);
  }
  // The posts made before the outbox, keyed `<session>/<edit>`. A Short the creator skipped was never sent.
  let text: string | null = null;
  try {
    text = await fsp.readFile(path.join(projectsDir, '_posting', 'posts.json'), 'utf8');
  } catch (err) {
    // No old posts.
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  if (text !== null) {
    let posts: Record<string, { status?: string }>;
    try {
      posts = JSON.parse(text) as typeof posts;
    } catch {
      throw new Error('the old posts file cannot be read');
    }
    for (const [key, post] of Object.entries(posts ?? {})) if (post?.status !== 'skipped') byKey(key);
  }
  return { edits };
}
