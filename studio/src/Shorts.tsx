import { useEffect, useRef, useState } from 'react';
import { engineFetch } from './engine';

/** One finished video, as the engine lists it. The url is a signed link a <video> can load without headers. */
interface ShortVideo {
  sessionId: string;
  id: string;
  title: string;
  kind: 'short' | 'preview';
  layout: string;
  bytes: number;
  madeAt: string;
  url: string;
}

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/**
 * The finished Shorts, the way a viewer meets them: full screen, one at a time, swipe up for the next.
 * The one on screen plays from the start and loops; the rest are paused. Tap to pause, tap the speaker for sound.
 */
export function ShortsFeed({ close }: { close(): void }) {
  const [videos, setVideos] = useState<ShortVideo[] | null>(null);
  const [problem, setProblem] = useState('');
  const [showPreviews, setShowPreviews] = useState(false);
  const [muted, setMuted] = useState(false);
  const [paused, setPaused] = useState(false);
  const [current, setCurrent] = useState(0);
  const feed = useRef<HTMLDivElement>(null);

  useEffect(() => {
    engineFetch('/api/shorts')
      .then(async (res) => {
        const body = (await res.json()) as ShortVideo[] | { error?: string };
        if (!res.ok || !Array.isArray(body)) throw new Error(('error' in body && body.error) || 'The engine would not list the videos.');
        setVideos(body);
      })
      .catch((err: unknown) => setProblem(err instanceof Error ? err.message : String(err)));
  }, []);

  const shown = (videos ?? []).filter((v) => showPreviews || v.kind === 'short');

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
  }, [shown.length, showPreviews]);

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
        <span className="pill">{videos ? `${shown.length ? current + 1 : 0} of ${shown.length}` : 'Loading…'}</span>
        <span className="phone-bar-right">
          <button className={showPreviews ? 'pill on' : 'pill'} onClick={() => setShowPreviews(!showPreviews)}>
            Full sessions
          </button>
          <button className="round" onClick={toggleSound} aria-label={muted ? 'Turn the sound on' : 'Mute'}>
            {muted ? '🔇' : '🔊'}
          </button>
        </span>
      </div>

      {problem && <p className="shorts-empty">{problem}</p>}
      {videos && !shown.length && !problem && <p className="shorts-empty">No finished Shorts yet. Make one from a recorded session and it shows up here.</p>}

      <div className="shorts-feed" ref={feed}>
        {shown.map((v, i) => (
          <section key={`${v.sessionId}/${v.id}`} className="short" data-index={i} onClick={togglePlay}>
            <video src={`${v.url}#t=0.1`} playsInline loop preload={Math.abs(i - current) <= 1 ? 'auto' : 'metadata'} />
            {paused && i === current && <div className="short-paused">▶</div>}
            <div className="short-info">
              <strong>{v.title}</strong>
              <span>
                {v.kind === 'preview' ? 'Full session preview' : v.layout} · {when(v.madeAt)} · {(v.bytes / 1e6).toFixed(1)} MB
              </span>
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
