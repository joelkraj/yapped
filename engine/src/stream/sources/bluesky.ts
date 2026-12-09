import { candidate, clean, getJson, type Candidate, type Found, type ReadDeps, type ReadResult } from '../candidates.js';

/**
 * Posts from Bluesky, read through its public view (no sign-in, no key): the newest posts of the
 * handles Joel listed, and the top posts for the searches he listed. Each is the post's own words, who
 * wrote it and how many people liked it.
 *
 * A post by a handle on Joel's list is vetted. A post a search found is a stranger's: it is marked not
 * vetted, so the planner offers it and never plans it by itself. Reposts, replies, posts with no words
 * and posts the service has put a warning label on are left out.
 */

const VIEW = 'https://public.api.bsky.app/xrpc';
const PER_HANDLE = 10;
const PER_SEARCH = 15;

interface Post {
  uri?: string;
  author?: { handle?: string; displayName?: string };
  record?: { text?: string; createdAt?: string; reply?: unknown };
  likeCount?: number;
  indexedAt?: string;
  labels?: unknown[];
}

/** at://did:plc:abc/app.bsky.feed.post/3kxyz as the page a person would open. */
export function postAddress(uri: string, handle: string): string | null {
  const key = /^at:\/\/[^/]+\/app\.bsky\.feed\.post\/([a-z0-9]{6,20})$/i.exec(uri)?.[1];
  return key && /^[a-z0-9][a-z0-9.-]*$/i.test(handle) ? `https://bsky.app/profile/${handle}/post/${key}` : null;
}

function found(post: Post, vetted: boolean, at: string): (Omit<Found, 'rank'> & { likes: number }) | null {
  const handle = clean(post?.author?.handle, 80).toLowerCase();
  const text = clean(post?.record?.text, 600);
  const written = Date.parse(post?.record?.createdAt ?? post?.indexedAt ?? '');
  const url = postAddress(String(post?.uri ?? ''), handle);
  if (!handle || !text || !url || !Number.isFinite(written)) return null;
  if (post.record?.reply || (Array.isArray(post.labels) && post.labels.length)) return null;
  return {
    kind: 'post',
    title: `@${handle} on Bluesky`,
    source: 'Bluesky',
    url,
    embeddable: 'no',
    text,
    author: `@${handle}`,
    via: 'Bluesky',
    publishedAt: new Date(written).toISOString(),
    origin: { from: 'bluesky', at, id: String(post.uri) },
    rights: 'own-words',
    vetted,
    likes: typeof post.likeCount === 'number' ? post.likeCount : 0,
  };
}

/** Read the listed handles and searches. With neither listed, nothing is asked. */
export async function read(config: { handles: string[]; queries: string[] }, deps: ReadDeps = {}): Promise<ReadResult> {
  const now = deps.now ?? Date.now();
  const at = new Date(now).toISOString();
  const handles = config.handles.map((handle) => handle.replace(/^@/, '').toLowerCase());
  if (!handles.length && !config.queries.length) return { candidates: [], problem: 'no handles or searches are listed in config/stream-sources.json' };
  const problems: string[] = [];
  const posts: (Omit<Found, 'rank'> & { likes: number })[] = [];
  await Promise.all([
    ...handles.map(async (handle) => {
      const got = await getJson<{ feed?: { post?: Post; reason?: unknown }[] }>(deps, `${VIEW}/app.bsky.feed.getAuthorFeed?${new URLSearchParams({ actor: handle, limit: String(PER_HANDLE), filter: 'posts_no_replies' })}`);
      if (!got.ok) return void problems.push(`@${handle} (${got.status === 400 ? 'Bluesky has no such handle' : got.why})`);
      // (An entry with a reason is a repost of someone else's post: not this handle's own words.)
      for (const entry of Array.isArray(got.body?.feed) ? got.body.feed : []) {
        const post = entry?.post && !entry.reason ? found(entry.post, true, at) : null;
        if (post && post.author === `@${handle}`) posts.push(post);
      }
    }),
    ...config.queries.map(async (query) => {
      const got = await getJson<{ posts?: Post[] }>(deps, `${VIEW}/app.bsky.feed.searchPosts?${new URLSearchParams({ q: query, limit: String(PER_SEARCH), sort: 'top', lang: 'en' })}`);
      if (!got.ok) return void problems.push(`the search "${query}" (${got.why})`);
      for (const entry of Array.isArray(got.body?.posts) ? got.body.posts : []) {
        const post = found(entry, false, at);
        // A search can find a listed handle's post too: that one is vetted.
        if (post) posts.push(handles.includes(post.author!.slice(1)) ? { ...post, vetted: true } : post);
      }
    }),
  ]);
  // The most liked first: that is this source's own ranking.
  posts.sort((a, b) => b.likes - a.likes || b.publishedAt.localeCompare(a.publishedAt));
  const candidates: Candidate[] = posts.map(({ likes: _likes, ...post }, i) => candidate({ ...post, rank: 1 - i / posts.length }, now));
  return { candidates, ...(problems.length ? { problem: problems.sort().join('; ') } : {}) };
}
