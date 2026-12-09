import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { WatchEmbed } from './embed';
import { mountPlayer } from './player';
import { ARM_LINE, CARD_TITLE, CARD_WORDS, emptyWatch, watchPage, watchView, type WatchCard, type WatchPage } from './state';

/** The window is drawn at 1344x756, the size of its place in the React scene, and scaled to fit any other size. */
const WIDTH = 1344;
const HEIGHT = 756;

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
 * YouTube's player, filling the window. The box is kept empty for player.ts, which makes the frame.
 * It is given a key by its name, so another clip, or the same clip put up again, is always another
 * player; what it reports goes to the page under that name.
 */
function Player({ name, embed, page }: { name: string; embed: WatchEmbed; page: WatchPage }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const player = mountPlayer(box.current!, embed, window.location.origin, {
      onState: (state, atSec) => page.fromPlayer(name, state, atSec),
      onBlocked: (code) => page.playerBlocked(name, code),
    });
    page.playerUp(name, player);
    return () => {
      page.playerDown(name);
      player.destroy();
    };
    // (The name stands for the video and the part of it: nothing else here changes between renders.)
  }, [name]);
  return <div className="w-player" ref={box} />;
}

/**
 * Draw the words in `box` in type of this height and, while some of them are cut off, two pixels
 * smaller, down to `least`. Words that do not fit even then are marked as cut, so it shows that there
 * is more of them.
 */
function fitWords(box: HTMLElement, from: number, least: number): void {
  for (let px = from; ; px -= 2) {
    box.style.fontSize = `${px}px`;
    const cut = box.scrollHeight > box.clientHeight + 1;
    if (!cut || px <= least) return void box.classList.toggle('cut', cut);
  }
}

/** A headline, a topic, a post or a screenshot: what viewers see of anything that is not a playing clip. */
function Card({ card, line }: { card: WatchCard; line: string | null }) {
  const title = useRef<HTMLHeadingElement>(null);
  const text = useRef<HTMLParagraphElement>(null);
  // After every drawing, before it is seen: the words are measured and made to fit.
  useLayoutEffect(() => {
    if (text.current) fitWords(text.current, card.type, CARD_WORDS.least);
    else if (title.current) fitWords(title.current, card.type, CARD_TITLE.least);
  });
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
    <div className={`w-card${card.text ? ' worded' : ''}`}>
      <div className="w-kind">{card.label}</div>
      {(card.author || card.via) && (
        <div className="w-who">
          {card.author && <strong>{card.author}</strong>}
          {card.via && <span>{card.via}</span>}
        </div>
      )}
      {/* A title above a post's words is one small line; on its own it is the card, sized to fit (the key keeps the two apart). */}
      {card.title && (card.text ? <h1 key="above" className="w-title">{card.title}</h1> : <h1 key="alone" className="w-title" ref={title}>{card.title}</h1>)}
      {card.text && <p className="w-text" ref={text}>{card.text}</p>}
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
 * What it does is in state.ts (watchPage): this hands it the browser's events (a message from the
 * studio, a click, a key, being hidden, being closed) and draws what it says. It never talks to the
 * engine.
 */
export function Watch() {
  const [state, setState] = useState(() => emptyWatch(document.visibilityState === 'hidden'));
  const [page] = useState(() =>
    watchPage(
      {
        origin: window.location.origin,
        opener: () => window.opener as Window | null,
        draw: setState,
        now: () => Date.now(),
        after: (ms, run) => {
          const timer = setTimeout(run, ms);
          return () => clearTimeout(timer);
        },
      },
      document.visibilityState === 'hidden',
    ),
  );
  const scale = useFit();

  useEffect(() => {
    const heard = (event: MessageEvent) => page.heard(event);
    const seen = () => page.seen(document.visibilityState === 'hidden');
    // A click or a key in this page is what the browser counts before it lets sound start here. Where
    // the browser says whether it has counted one, that is asked just after, not assumed.
    const touched = () =>
      setTimeout(() => {
        if (navigator.userActivation?.hasBeenActive ?? true) page.touched();
      }, 0);
    const pressed = (event: KeyboardEvent) => {
      touched();
      if (page.key(event)) event.preventDefault();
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
    const left = () => page.leave();
    // (A page the browser kept and brought back, by its Back button, speaks again.)
    const back = (event: PageTransitionEvent) => {
      if (event.persisted) page.start();
    };
    const beat = setInterval(() => page.beat(), 1000);

    window.addEventListener('message', heard);
    document.addEventListener('visibilitychange', seen);
    document.addEventListener('click', touched, true);
    window.addEventListener('keydown', pressed);
    window.addEventListener('blur', blurred);
    window.addEventListener('pagehide', left);
    window.addEventListener('pageshow', back);
    page.start();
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
  }, [page]);

  const view = watchView(state);
  return (
    <div className="w-viewport">
      <div className="w-stage" style={{ transform: `translate(-50%, -50%) scale(${scale})` }}>
        {view.screen === 'player' ? (
          <Player key={view.name} name={view.name} embed={view.embed} page={page} />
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
