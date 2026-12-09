import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import type { WatchEmbed } from './embed';
import { mountPlayer, type PlayerEvents, type PlayerHandle } from './player';
import { forwardedKey, fromTheOtherEnd, readToWatch, type FromWatch } from './protocol';
import { ARM_LINE, clipKey, emptyWatch, reduceWatch, watchTeller, watchView, type WatchAction, type WatchCard } from './state';

/** The window is drawn at 1344x756, the size of its place in the React scene, and scaled to fit any other size. */
const WIDTH = 1344;
const HEIGHT = 756;
/** How long the player is given to say it paused before a clip that is not moving is taken as paused. */
const PAUSE_WAIT_MS = 1500;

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

/** Set when the window is being closed: the last thing the studio hears is that nothing is up. */
let leaving = false;

/** Tell the studio (the window that opened this one) something. A studio that has gone is not an error. */
function tellStudio(message: FromWatch): void {
  if (leaving) return;
  try {
    const studio = window.opener as Window | null;
    if (studio && !studio.closed) studio.postMessage(message, window.location.origin);
  } catch {
    // The picture stays up without the studio.
  }
}

/** What the studio asks of the player: done now, or kept for a player that is still being put up. */
type Ask = (player: PlayerHandle) => void;

/** What a player reports, with the clip it is the player of: a player being taken down is not listened to. */
interface FromPlayer {
  onState(clip: string, state: Parameters<PlayerEvents['onState']>[0], atSec: number): void;
  onBlocked(clip: string, code?: number): void;
}

/**
 * YouTube's player, filling the window. The box is kept empty for player.ts, which makes the frame.
 * It is given a key by its clip, so another clip is always another player.
 */
function Player({ clip, embed, events, handle, asked }: { clip: string; embed: WatchEmbed; events: FromPlayer; handle: MutableRefObject<PlayerHandle | null>; asked: MutableRefObject<Ask[]> }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const player = mountPlayer(box.current!, embed, window.location.origin, {
      onState: (state, atSec) => events.onState(clip, state, atSec),
      onBlocked: (code) => events.onBlocked(clip, code),
    });
    handle.current = player;
    for (const run of asked.current.splice(0)) run(player);
    return () => {
      if (handle.current === player) handle.current = null;
      player.destroy();
    };
    // (The clip names the video and the part of it: nothing else here changes between renders.)
  }, [clip]);
  return <div className="w-player" ref={box} />;
}

/** A headline, a topic, a post or a screenshot: what viewers see of anything that is not a playing clip. */
function Card({ card, line }: { card: WatchCard; line: string | null }) {
  if (card.picture) {
    return (
      <div className="w-card w-shot">
        <img src={card.picture} alt="" />
        <div className="w-under">
          {card.author && <strong>{card.author}</strong>}
          {card.via && <span>{card.via}</span>}
          {!card.author && !card.via && card.source && <span>{card.source}</span>}
          {line && <em className="w-line">{line}</em>}
        </div>
      </div>
    );
  }
  return (
    <div className={`w-card ${card.size}${card.text ? ' worded' : ''}`}>
      <div className="w-kind">{card.label}</div>
      {(card.author || card.via) && (
        <div className="w-who">
          {card.author && <strong>{card.author}</strong>}
          {card.via && <span>{card.via}</span>}
        </div>
      )}
      {card.title && <h1 className="w-title">{card.title}</h1>}
      {card.text && <p className="w-text">{card.text}</p>}
      <div className="w-foot">
        {card.source && <span className="w-source">{card.source}</span>}
        {line && <em className="w-line">{line}</em>}
      </div>
    </div>
  );
}

/**
 * The watch window: whatever is being reacted to, on a clean page OBS captures by its title. A clip
 * plays in YouTube's own player; a headline, a topic, a post or a screenshot is a card.
 *
 * It does what the studio (the window that opened it) says and nothing else: show this, play, pause,
 * go to a place in the clip. It tells the studio what the clip is doing, whether it has been clicked
 * yet and whether it can be seen, and passes the desk's keys back. It never talks to the engine.
 */
export function Watch() {
  const [state, setState] = useState(() => emptyWatch(document.visibilityState === 'hidden'));
  const live = useRef(state);
  const player = useRef<PlayerHandle | null>(null);
  const asked = useRef<Ask[]>([]);
  /** The studio asked to play before the window had been clicked, when the browser will not start a clip. */
  const playOnClick = useRef(false);
  const teller = useRef(watchTeller(tellStudio)).current;
  const scale = useFit();

  /** Take a change in, draw it, and tell the studio: 'always', or only if something it is told changed. */
  const apply = useCallback(
    (action: WatchAction, tell: 'changed' | 'always' = 'changed') => {
      const next = reduceWatch(live.current, action);
      live.current = next;
      setState(next);
      if (tell === 'always') teller.told(next);
      else teller.changed(next);
    },
    [teller],
  );

  const events = useRef<FromPlayer>({
    // Each thing the player itself does is told, changed or not: a jump inside a playing clip moves the position.
    onState: (clip, play, atSec) => {
      if (clip === clipKey(live.current.item)) apply({ type: 'player', state: play, atSec }, play === 'idle' ? 'changed' : 'always');
    },
    onBlocked: (clip, code) => {
      if (clip === clipKey(live.current.item)) apply({ type: 'blocked', code });
    },
  }).current;

  useEffect(() => {
    /** Play, pause or go to a place: now, or as soon as the clip's player is up. Nothing for a card. */
    const ask = (run: Ask) => {
      if (player.current) run(player.current);
      else if (live.current.item?.embed && live.current.play !== 'blocked' && asked.current.length < 8) asked.current.push(run);
    };
    const heard = (event: MessageEvent) => {
      if (!fromTheOtherEnd(event, { origin: window.location.origin, other: window.opener })) return;
      const message = readToWatch(event.data);
      if (!message) return;
      if (message.type === 'show') {
        const before = clipKey(live.current.item);
        apply({ type: 'show', item: message.item }, 'always');
        if (clipKey(live.current.item) !== before) {
          // Another clip, or none: what was asked of the last one is not passed on to the next.
          player.current = null;
          asked.current.length = 0;
          playOnClick.current = false;
        }
      } else if (message.type === 'report') teller.told(live.current);
      else if (message.type === 'cue') ask((to) => to.seek(message.atSec));
      else if (message.type === 'play') {
        // Play on a clip that would not play means "try it again": its player is put up afresh.
        if (live.current.play === 'blocked') apply({ type: 'retry' });
        playOnClick.current = !live.current.armed;
        ask((to) => to.play());
      } else {
        playOnClick.current = false;
        ask((to) => to.pause());
        // A clip that had stopped to load does not always say it was paused. If, a moment later, it still
        // counts as playing and has not moved, the pause is taken as done: the studio must never be left
        // believing a frozen clip is playing.
        const clip = clipKey(live.current.item);
        const at = player.current?.atSec() ?? 0;
        setTimeout(() => {
          if (clipKey(live.current.item) !== clip || live.current.play !== 'playing') return;
          const now = player.current?.atSec() ?? at;
          if (Math.abs(now - at) < 0.3) apply({ type: 'player', state: 'paused', atSec: now }, 'always');
        }, PAUSE_WAIT_MS);
      }
    };
    const seen = () => apply({ type: 'hidden', hidden: document.visibilityState === 'hidden' });
    // A click or a key in this page is what the browser counts before it lets sound start here. Where
    // the browser says whether it has counted one, that is asked just after, not assumed.
    const touched = () =>
      setTimeout(() => {
        if (live.current.armed || !(navigator.userActivation?.hasBeenActive ?? true)) return;
        apply({ type: 'armed' });
        // The clip that was asked for before the click starts now, without being asked twice.
        if (playOnClick.current && live.current.play !== 'playing') ask((to) => to.play());
        playOnClick.current = false;
      }, 0);
    const pressed = (event: KeyboardEvent) => {
      touched();
      const key = forwardedKey(event);
      if (!key) return;
      event.preventDefault();
      tellStudio({ yapped: 'watch', type: 'key', key });
    };
    // A click inside the player moves the keyboard into YouTube's frame, where the desk's keys would mean
    // something else. Shortly after, the keyboard is taken back; the click itself has already landed.
    let refocus: ReturnType<typeof setTimeout> | null = null;
    const blurred = () => {
      if (refocus) clearTimeout(refocus);
      refocus = setTimeout(() => {
        const inside = document.activeElement;
        if (inside instanceof HTMLIFrameElement) {
          inside.blur();
          window.focus();
        }
      }, 250);
    };
    // Closing the window stops the clip without the player saying so: the studio is told nothing is up,
    // and nothing after that (the browser still reports the closing window as hidden, which would
    // otherwise be the last word, with the clip still "playing" in it).
    const left = () => {
      teller.told(emptyWatch(true));
      leaving = true;
    };
    // (A page the browser kept and brought back, by its Back button, speaks again.)
    const back = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      leaving = false;
      tellStudio({ yapped: 'watch', type: 'ready' });
      teller.told(live.current);
    };
    const beat = setInterval(() => {
      if (teller.due(live.current)) apply({ type: 'at', atSec: player.current?.atSec() ?? live.current.atSec }, 'always');
    }, 1000);

    window.addEventListener('message', heard);
    document.addEventListener('visibilitychange', seen);
    document.addEventListener('click', touched, true);
    window.addEventListener('keydown', pressed);
    window.addEventListener('blur', blurred);
    window.addEventListener('pagehide', left);
    window.addEventListener('pageshow', back);
    tellStudio({ yapped: 'watch', type: 'ready' });
    teller.told(live.current);
    return () => {
      clearInterval(beat);
      if (refocus) clearTimeout(refocus);
      window.removeEventListener('message', heard);
      document.removeEventListener('visibilitychange', seen);
      document.removeEventListener('click', touched, true);
      window.removeEventListener('keydown', pressed);
      window.removeEventListener('blur', blurred);
      window.removeEventListener('pagehide', left);
      window.removeEventListener('pageshow', back);
    };
  }, [apply, teller]);

  const view = watchView(state);
  return (
    <div className="w-viewport">
      <div className="w-stage" style={{ transform: `translate(-50%, -50%) scale(${scale})` }}>
        {view.screen === 'player' ? (
          <Player key={view.clip} clip={view.clip} embed={view.embed} events={events} handle={player} asked={asked} />
        ) : view.screen === 'card' ? (
          <Card card={view.card} line={view.line} />
        ) : (
          <div className="w-slate" />
        )}
        {/* Over everything until the first click, so that click lands on this page and not inside the player. */}
        {view.arm && (
          <div className={`w-arm${view.screen === 'slate' ? '' : ' over'}`}>
            <span>{ARM_LINE}</span>
          </div>
        )}
      </div>
    </div>
  );
}
