import { useEffect, useRef, useState } from 'react';
import { engineFetch } from './engine';

/** One finished video, as the engine lists it. The url is a signed link a <video> can load without headers. */
interface ShortVideo {
  sessionId: string;
  id: string;
  title: string;
  kind: 'short' | 'episode' | 'preview';
  layout: string;
  bytes: number;
  madeAt: string;
  url: string;
  channel?: string;
  whole?: boolean;
  /** A game too long for one Short is cut into parts of whole items: this is part `part` of `parts`. */
  part?: number;
  parts?: number;
  /** Which kind of Short it is: a moment, a complete challenge or an extended one. */
  strategy?: 'moment' | 'complete-challenge' | 'extended-challenge';
  why?: string;
  copyOf?: string;
  rank?: number;
  score?: number;
}

/**
 * What a Short is (2026-12-07: the game is the Short): the whole game, a part of it, a whole round, card or
 * list, or a great moment offered beside them with its setup. Nothing below the bar is listed.
 */
const shortLabel = (v: Pick<ShortVideo, 'id' | 'whole' | 'part' | 'parts' | 'rank' | 'layout'>) =>
  v.whole ? (v.part && v.parts ? `Part ${v.part} of ${v.parts} of the game` : v.id.startsWith('whole-game') ? 'The whole game' : 'A whole round') : v.rank ? 'A great moment, with its setup' : v.layout;

type Platform = 'tiktok' | 'youtube' | 'instagram' | 'facebook';
interface Captions {
  caption: string;
  youtubeTitle: string;
  youtubeDescription: string;
}
interface Post {
  key: string;
  status: 'scheduled' | 'posting' | 'posted' | 'failed' | 'skipped';
  platforms: Platform[];
  at?: string;
  results?: Partial<Record<Platform, { ok: boolean; url?: string; error?: string }>>;
  metrics?: Partial<Record<Platform, { views?: number }>>;
  error?: string;
  test?: boolean;
  auto?: boolean;
}
interface Posting {
  problem: string;
  platforms: Platform[];
  nextSlot: string | null;
  posts: Post[];
}
const NAMES: Record<Platform, string> = { tiktok: 'TikTok', youtube: 'YouTube', instagram: 'Instagram', facebook: 'Facebook' };

async function call<T>(path: string, body?: unknown): Promise<T> {
  const res = await engineFetch(path, body === undefined ? undefined : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const got = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(got.error || `The engine said ${res.status}.`);
  return got;
}

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/**
 * The finished Shorts, the way a viewer meets them: full screen, one at a time, swipe up for the next.
 * The one on screen plays from the start and loops; the rest are paused. Tap to pause, tap the speaker for sound.
 */
export function ShortsFeed({ close, channel }: { close(): void; channel?: string }) {
  const [videos, setVideos] = useState<ShortVideo[] | null>(null);
  const [problem, setProblem] = useState('');
  const [showPreviews, setShowPreviews] = useState(false);
  // Start on the Shorts still waiting for a yes or no; the rest are a tap away.
  const [showAll, setShowAll] = useState(false);
  const [muted, setMuted] = useState(false);
  const [paused, setPaused] = useState(false);
  const [current, setCurrent] = useState(0);
  const feed = useRef<HTMLDivElement>(null);
  const [posting, setPosting] = useState<Posting | null>(null);
  const [sheet, setSheet] = useState<{ kind: 'post' | 'skip'; video: ShortVideo } | null>(null);

  const loadPosts = () =>
    call<Posting>('/api/posts')
      .then(setPosting)
      .catch(() => undefined);
  useEffect(() => {
    void loadPosts();
    // Scheduled posts go out while the feed is open; look again now and then.
    const timer = setInterval(() => void loadPosts(), 60_000);
    return () => clearInterval(timer);
  }, []);
  const postOf = (v: ShortVideo) => posting?.posts.find((p) => p.key === `${v.sessionId}/${v.id}`);
  // What was on screen when a decision was made stays put until the feed is reopened, so the list does not jump.
  const [settled, setSettled] = useState<Set<string> | null>(null);
  useEffect(() => {
    if (posting && !settled) setSettled(new Set(posting.posts.map((p) => p.key)));
  }, [posting, settled]);
  const shown = (videos ?? [])
    .filter((v) => (!channel || (v.channel ?? 'main') === channel) && (showPreviews || v.kind !== 'preview') && (showAll || v.kind === 'preview' || (!v.copyOf && !settled?.has(`${v.sessionId}/${v.id}`))))
    // Newest session first; inside it, the picker's best first.
    .sort((a, b) => (showAll ? 0 : b.sessionId.localeCompare(a.sessionId) || (a.rank ?? 99) - (b.rank ?? 99)));
  const closeSheet = () => {
    setSheet(null);
    void loadPosts();
  };

  useEffect(() => {
    engineFetch('/api/shorts')
      .then(async (res) => {
        const body = (await res.json()) as ShortVideo[] | { error?: string };
        if (!res.ok || !Array.isArray(body)) throw new Error(('error' in body && body.error) || 'The engine would not list the videos.');
        setVideos(body);
      })
      .catch((err: unknown) => setProblem(err instanceof Error ? err.message : String(err)));
  }, []);


  // Play whichever video fills the screen and pause the rest.
  useEffect(() => {
    const root = feed.current;
    if (!root) return;
    const seen = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && entry.intersectionRatio > 0.6) setCurrent(Number((entry.target as HTMLElement).dataset.index));
        }
      },
      { root, threshold: [0.6] },
    );
    root.querySelectorAll('.short').forEach((el) => seen.observe(el));
    return () => seen.disconnect();
  }, [shown.length, showPreviews, showAll]);

  useEffect(() => {
    const root = feed.current;
    if (!root) return;
    setPaused(false);
    root.querySelectorAll('video').forEach((video, i) => {
      if (i === current) {
        video.currentTime = 0;
        video.muted = muted;
        // Safari only plays sound after a tap. If it says no, start silent and offer the sound button.
        video.play().catch(() => {
          video.muted = true;
          setMuted(true);
          void video.play().catch(() => setPaused(true));
        });
      } else {
        video.pause();
      }
    });
    // Only a change of video restarts playback; the sound button is handled on its own.
  }, [current, shown.length]);

  const active = () => feed.current?.querySelectorAll('video')[current];

  const togglePlay = () => {
    const video = active();
    if (!video) return;
    if (video.paused) {
      void video.play();
      setPaused(false);
    } else {
      video.pause();
      setPaused(true);
    }
  };

  const toggleSound = () => {
    const video = active();
    const next = !muted;
    setMuted(next);
    if (video) {
      video.muted = next;
      if (video.paused) void video.play().then(() => setPaused(false));
    }
  };

  return (
    <div className="shorts">
      <div className="shorts-bar">
        <button className="round" onClick={close} aria-label="Back to the camera">
          ✕
        </button>
        <span className="pill">{videos ? `${shown.length ? current + 1 : 0}/${shown.length}` : 'Loading…'}</span>
        <span className="phone-bar-right">
          <button className={showAll ? 'pill on' : 'pill'} onClick={() => setShowAll(!showAll)}>
            All
          </button>
          <button className={showPreviews ? 'pill on' : 'pill'} onClick={() => setShowPreviews(!showPreviews)}>
            Full
          </button>
          <button className="round" onClick={toggleSound} aria-label={muted ? 'Turn the sound on' : 'Mute'}>
            {muted ? '🔇' : '🔊'}
          </button>
        </span>
      </div>

      {problem && <p className="shorts-empty">{problem}</p>}
      {videos && !shown.length && !problem && <p className="shorts-empty">{showAll ? 'No finished Shorts yet. Record a session and they show up here.' : 'Nothing waiting. Tap All to see the ones you posted or skipped, and near-copies.'}</p>}

      <div className="shorts-feed" ref={feed}>
        {shown.map((v, i) => (
          <section key={`${v.sessionId}/${v.id}`} className="short" data-index={i} onClick={togglePlay}>
            <video src={`${v.url}#t=0.1`} playsInline loop preload={Math.abs(i - current) <= 1 ? 'auto' : 'metadata'} />
            {paused && i === current && <div className="short-paused">▶</div>}
            {v.kind !== 'preview' && <PostActions post={postOf(v)} canSkip={v.kind === 'short'} open={(kind) => setSheet({ kind, video: v })} />}
            <div className="short-info">
              <strong>{v.title}</strong>
              <span>
                {v.kind === 'preview' ? 'Full session preview' : v.kind === 'episode' ? 'Full episode for YouTube' : shortLabel(v)} · {when(v.madeAt)} · {(v.bytes / 1e6).toFixed(1)} MB
              </span>
            </div>
          </section>
        ))}
      </div>

      {sheet?.kind === 'post' && posting && sheet.video.kind === 'episode' && <EpisodeSheet video={sheet.video} posting={posting} done={closeSheet} />}
      {sheet?.kind === 'post' && posting && sheet.video.kind === 'short' && <PostSheet video={sheet.video} posting={posting} done={closeSheet} />}
      {sheet?.kind === 'skip' && <SkipSheet video={sheet.video} done={closeSheet} />}
    </div>
  );
}

/** What has happened to a Short, or the buttons to decide. */
function PostActions({ post, open, canSkip }: { post?: Post; canSkip: boolean; open(kind: 'post' | 'skip'): void }) {
  const stop = (e: React.MouseEvent) => e.stopPropagation();
  // A private test of a full episode can be followed by the real thing.
  const again = post?.test && post.status === 'posted' && !canSkip;
  if (post && post.status !== 'failed' && post.status !== 'skipped') {
    const label = (post.auto ? 'Autopilot · ' : '') + (post.status === 'scheduled' && post.at ? `Posts ${when(post.at)}` : post.status === 'posting' ? 'Posting…' : post.test ? 'Private test' : 'Posted');
    return (
      <div className="short-post" onClick={stop}>
        <span className="pill on">{label}</span>
        {post.platforms.map((p) => {
          const r = post.results?.[p];
          if (r?.url)
            return (
              <a key={p} className="pill" href={r.url} target="_blank" rel="noreferrer">
                {NAMES[p]}
                {post.metrics?.[p]?.views !== undefined ? ` · ${post.metrics[p]!.views!.toLocaleString()} views` : ''} ↗
              </a>
            );
          if (r && !r.ok)
            return (
              <span key={p} className="pill bad" title={r.error}>
                {NAMES[p]} failed
              </span>
            );
          return null;
        })}
        {again && (
          <button className="pill on" onClick={() => open('post')}>
            Post for real
          </button>
        )}
      </div>
    );
  }
  return (
    <div className="short-post" onClick={stop}>
      {post?.status === 'failed' && <span className="pill bad">{post.error ?? 'Failed'}</span>}
      {post?.status === 'skipped' && <span className="pill">Skipped</span>}
      <button className="pill on" onClick={() => open('post')}>
        {post?.status === 'failed' ? 'Try again' : 'Post'}
      </button>
      {!post && canSkip && (
        <button className="pill" onClick={() => open('skip')}>
          Skip
        </button>
      )}
    </div>
  );
}

/** Check the words, pick where, and send it. */
function PostSheet({ video, posting, done }: { video: ShortVideo; posting: Posting; done(): void }) {
  const [captions, setCaptions] = useState<Captions | null>(null);
  const [platforms, setPlatforms] = useState<Platform[]>(posting.platforms);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(posting.problem);

  useEffect(() => {
    call<Captions>('/api/posts/draft', { sessionId: video.sessionId, editId: video.id })
      .then(setCaptions)
      .catch((err: unknown) => {
        setProblem(err instanceof Error ? err.message : String(err));
        setCaptions({ caption: video.title, youtubeTitle: video.title, youtubeDescription: video.title });
      });
  }, [video]);

  const send = async (now: boolean) => {
    if (!captions) return;
    setBusy(true);
    setProblem('');
    try {
      const post = await call<Post>('/api/posts', { sessionId: video.sessionId, editId: video.id, captions, platforms, now });
      if (post.status === 'failed') setProblem(post.error ?? 'It did not go through.');
      else done();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const edit = (field: keyof Captions) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const value = e.target.value;
    setCaptions((c) => (c ? { ...c, [field]: value } : c));
  };
  const blocked = busy || !captions || !platforms.length || !!posting.problem;
  return (
    <div className="post-sheet" onClick={(e) => e.target === e.currentTarget && !busy && done()}>
      <div className="post-panel">
        <strong>Post “{video.title}”</strong>
        {!captions ? (
          <p className="post-note">Writing captions…</p>
        ) : (
          <>
            <label>
              Caption (TikTok, Instagram, Facebook)
              <textarea rows={3} value={captions.caption} onChange={edit('caption')} />
            </label>
            {(platforms.includes('youtube') || platforms.includes('facebook')) && (
              <label>
                Title (YouTube, Facebook)
                <input value={captions.youtubeTitle} maxLength={100} onChange={edit('youtubeTitle')} />
              </label>
            )}
          </>
        )}
        <div className="post-row">
          {posting.platforms.map((p) => (
            <button key={p} className={platforms.includes(p) ? 'pill on' : 'pill'} onClick={() => setPlatforms((all) => (all.includes(p) ? all.filter((x) => x !== p) : [...all, p]))}>
              {NAMES[p]}
            </button>
          ))}
        </div>
        {problem && <p className="post-note bad">{problem}</p>}
        <div className="post-row">
          <button className="pill" disabled={busy} onClick={done}>
            Cancel
          </button>
          <button className="pill" disabled={blocked} onClick={() => void send(true)}>
            Post now
          </button>
          <button className="pill on" disabled={blocked || !posting.nextSlot} onClick={() => void send(false)}>
            {busy ? 'Sending…' : posting.nextSlot ? `Post ${when(posting.nextSlot)}` : 'No free time'}
          </button>
        </div>
      </div>
    </div>
  );
}

/** A full episode goes to YouTube only: check its title and description, then send it, privately first if wanted. */
function EpisodeSheet({ video, posting, done }: { video: ShortVideo; posting: Posting; done(): void }) {
  const [title, setTitle] = useState(video.title);
  const [description, setDescription] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(posting.problem);

  useEffect(() => {
    call<{ title?: string; description?: string }>(`/api/sessions/${video.sessionId}/episode`)
      .then((episode) => {
        if (episode.title) setTitle(episode.title);
        setDescription(episode.description ?? '');
      })
      .catch(() => setDescription(''));
  }, [video]);

  const send = async (how: { now?: boolean; test?: boolean }) => {
    setBusy(true);
    setProblem('');
    try {
      const post = await call<Post>('/api/posts/episode', { sessionId: video.sessionId, title, description: description ?? '', ...how });
      if (post.status === 'failed') setProblem(post.error ?? 'It did not go through.');
      else done();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  const blocked = busy || description === null || !title.trim() || !!posting.problem;
  return (
    <div className="post-sheet" onClick={(e) => e.target === e.currentTarget && !busy && done()}>
      <div className="post-panel">
        <strong>Post the full episode to YouTube</strong>
        <label>
          Title
          <input value={title} maxLength={100} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label>
          Description (the chapters are added underneath)
          <textarea rows={4} value={description ?? ''} onChange={(e) => setDescription(e.target.value)} />
        </label>
        {problem && <p className="post-note bad">{problem}</p>}
        <div className="post-row">
          <button className="pill" disabled={busy} onClick={done}>
            Cancel
          </button>
          <button className="pill" disabled={blocked} onClick={() => void send({ test: true })}>
            Private first
          </button>
          <button className="pill" disabled={blocked} onClick={() => void send({ now: true })}>
            Post now
          </button>
          <button className="pill on" disabled={blocked || !posting.nextSlot} onClick={() => void send({})}>
            {busy ? 'Sending…' : posting.nextSlot ? `Post ${when(posting.nextSlot)}` : 'No free time'}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Pass on a Short, and say why so the picker learns. A duplicate teaches it nothing. */
function SkipSheet({ video, done }: { video: ShortVideo; done(): void }) {
  const [problem, setProblem] = useState('');
  const skip = (why: string, duplicate = false) =>
    call('/api/posts/skip', { sessionId: video.sessionId, editId: video.id, why, duplicate })
      .then(done)
      .catch((err: unknown) => setProblem(err instanceof Error ? err.message : String(err)));
  return (
    <div className="post-sheet" onClick={(e) => e.target === e.currentTarget && done()}>
      <div className="post-panel">
        <strong>Skip “{video.title}”?</strong>
        <div className="post-row">
          <button className="pill" onClick={() => void skip('not funny')}>
            Not funny
          </button>
          <button className="pill" onClick={() => void skip('the cut is off: it starts or ends in the wrong place')}>
            Cut is off
          </button>
          <button className="pill" onClick={() => void skip('', true)}>
            Duplicate
          </button>
        </div>
        {problem && <p className="post-note bad">{problem}</p>}
        <button className="pill" onClick={done}>
          Cancel
        </button>
      </div>
    </div>
  );
}
