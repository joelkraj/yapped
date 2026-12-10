import { useCallback, useEffect, useState } from 'react';
import type { ProgramSnapshot } from '@yapped/shared';
import { Board, Current } from './Board';
import { connectProgram, type Link, type SocketLike } from './connection';
import { Puppet } from './Puppet';
import { itemView, pairView, programView } from './view';

/** The program is drawn at 1920x1080, OBS's canvas. In any other window it is scaled to fit. */
const WIDTH = 1920;
const HEIGHT = 1080;

function useFit(): number {
  const fit = () => Math.min(window.innerWidth / WIDTH, window.innerHeight / HEIGHT) || 1;
  const [scale, setScale] = useState(fit);
  useEffect(() => {
    const resized = () => setScale(fit());
    window.addEventListener('resize', resized);
    return () => window.removeEventListener('resize', resized);
  }, []);
  return scale;
}

/**
 * The public program, for an OBS Browser Source at 1920x1080. It draws what the engine sends and
 * nothing else, and it makes no sound: the cohost's and the reader's voices are played once, by the
 * studio, and reach the stream from there.
 *
 * Where the creator's camera goes (in the challenge, conversation, chat, react and ending scenes) the page
 * is clear, so OBS can put the camera under it there. In the react scene a second, large clear place is
 * left for the studio's watch window, and a lower third names what is on. With ?transparent=1 the whole
 * background is clear instead, for a layout made in OBS.
 */
export function Program() {
  const params = new URLSearchParams(window.location.search);
  const key = params.get('key') ?? '';
  const transparent = params.get('transparent') === '1';
  const [snapshot, setSnapshot] = useState<ProgramSnapshot | null>(null);
  const [link, setLink] = useState<Link>({ state: 'connecting', since: Date.now() });
  const [now, setNow] = useState(Date.now());
  const scale = useFit();

  useEffect(() => {
    const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const connection = connectProgram({
      url: `${scheme}://${window.location.host}/ws/program?key=${encodeURIComponent(key)}`,
      open: (url) => new WebSocket(url) as unknown as SocketLike,
      check: async () => {
        try {
          const res = await fetch(`/program/ping?key=${encodeURIComponent(key)}`, { cache: 'no-store' });
          return res.status === 204 ? 'ok' : res.status === 403 ? 'refused' : 'down';
        } catch {
          return 'down';
        }
      },
      onSnapshot: setSnapshot,
      onLink: setLink,
    });
    return () => connection.stop();
  }, [key]);

  // While the line is down the clock is what moves the page on to the break card.
  useEffect(() => {
    if (link.state === 'open') return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [link.state]);

  useEffect(() => {
    document.body.classList.toggle('clear', transparent);
  }, [transparent]);

  const media = useCallback((path: string) => `${path}?key=${encodeURIComponent(key)}`, [key]);
  const cohostName = snapshot?.cohost?.name ?? '';
  // (The cohost's name rides along so a different cohost's art is never taken from the cache.)
  const art = useCallback((file: string) => `/program/art/${file}.png?key=${encodeURIComponent(key)}&who=${encodeURIComponent(cohostName)}`, [key, cohostName]);

  const view = programView(snapshot, link, link.state === 'open' ? Date.now() : now);
  const board = view.snapshot?.board ?? null;
  const cohost = view.snapshot?.cohost ?? null;
  const scene = view.screen === 'program' ? view.scene : 'break';
  const item = scene === 'react' ? itemView(view.snapshot) : null;
  const pair = view.screen === 'program' ? pairView(view.snapshot) : null;

  return (
    <div className="p-viewport">
      <div className={`p-stage scene-${scene}`} style={{ transform: `scale(${scale})` }}>
        {view.screen === 'refused' ? (
          <div className="p-card">
            <h1>This program link has the wrong key</h1>
            <p>Copy the program link from the studio again and paste it into the Browser Source.</p>
          </div>
        ) : scene === 'break' ? (
          <div className="p-card">
            {cohost && <Puppet name={cohost.name} pose={cohost.pose} speaking={false} art={art} />}
            <div>
              <h1>{view.breakLine}</h1>
              {view.snapshot?.title && <p>{view.snapshot.title}</p>}
            </div>
          </div>
        ) : (
          <>
            <div className="p-cam" />
            {scene === 'react' && <div className="p-watch" />}
            {cohost && (
              <div className="p-cohost">
                <Puppet name={cohost.name} pose={cohost.pose} speaking={view.speaking} art={art} />
                <span className="p-name">{cohost.name}</span>
              </div>
            )}
            {scene === 'challenge' && <Current board={board} media={media} />}
            {(scene === 'challenge' || scene === 'ending') && board && <Board board={board} media={media} final={scene === 'ending'} />}
            {scene === 'ending' && <h1 className="p-thanks">Thanks for watching</h1>}
            {scene === 'conversation' && view.snapshot?.title && <div className="p-title">{view.snapshot.title}</div>}
            {item && (
              <div className="p-item">
                <span className="p-item-kind">{item.kind}</span>
                <p className="p-item-title">{item.title}</p>
                {item.from && <span className="p-item-from">{item.from}</span>}
              </div>
            )}
            {view.chat && (
              <div className="p-chat">
                <strong>{view.chat.who}</strong>
                <p>{view.chat.text}</p>
              </div>
            )}
            {view.caption && (
              <div className={`p-caption ${view.caption.who}`}>
                {view.caption.who === 'cohost' && cohost && <span>{cohost.name}</span>}
                <p>{view.caption.text}</p>
              </div>
            )}
          </>
        )}
        {pair && <div className="p-pair">{pair}</div>}
        {view.badge && <div className="p-badge">{view.badge}</div>}
      </div>
    </div>
  );
}
