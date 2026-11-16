import { useEffect, useState } from 'react';
import type { GameState } from '@yapped/shared';
import { preloadEngineImages, useEngineImage } from './Picture';

const POSES = ['smug', 'gleeful', 'outraged', 'shocked', 'suspicious', 'deadpan', 'wounded'];
/** Poses with blink art. A pose without it simply does not blink. */
const BLINKS = new Set(['smug', 'gleeful', 'outraged', 'shocked', 'suspicious']);

/**
 * The cohost's mood, from what the game says just happened: pleased with itself when it took the round,
 * furious when it lost one, smug the rest of the time.
 */
function poseFor(game: GameState | null): string {
  if (!game) return 'smug';
  const result = 'lastResult' in game ? game.lastResult : null;
  const just = game.phase === 'solved' || game.phase === 'sold' || game.phase === 'finished';
  const winner = result && 'winner' in result ? result.winner : null;
  if (just && winner === 'cohost') return 'gleeful';
  if (just && winner === 'creator') return 'outraged';
  if (game.format === 'who-am-i' && game.phase === 'asking' && game.questions.cohost >= 6) return 'suspicious';
  return 'smug';
}

/**
 * The cohost in its den, small, in the corner of the phone: the same room, chair and art as in the
 * finished Shorts, so what you see while playing is what the viewer will see. The mouth flaps while it
 * talks, it hops when it starts, and it blinks every few seconds.
 */
export function DenWindow({ personaId, talking, game }: { personaId: string; talking: boolean; game: GameState | null }) {
  const base = `/api/art/${personaId}`;
  const pose = poseFor(game);
  const [mouth, setMouth] = useState<'open' | 'closed'>('closed');
  const [blink, setBlink] = useState(false);
  const [hop, setHop] = useState(0);

  // Every picture is fetched up front, so a mouth flap never waits on the network.
  useEffect(() => {
    preloadEngineImages([`${base}/den.png`, ...POSES.flatMap((p) => [`${base}/${p}-open.png`, `${base}/${p}-closed.png`, ...(BLINKS.has(p) ? [`${base}/${p}-blink.png`] : [])])]);
  }, [base]);

  // Talking: the mouth opens and shuts at a speaking rhythm (the phone does not get the voice's loudness).
  useEffect(() => {
    if (!talking) return setMouth('closed');
    setHop((n) => n + 1);
    let open = true;
    setMouth('open');
    const timer = setInterval(() => {
      open = !open && Math.random() > 0.2;
      setMouth(open ? 'open' : 'closed');
    }, 110);
    return () => clearInterval(timer);
  }, [talking]);

  // Blinks every two to five and a half seconds, for a tenth of a second.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const next = () => {
      timer = setTimeout(() => {
        setBlink(true);
        timer = setTimeout(() => {
          setBlink(false);
          next();
        }, 100);
      }, 2200 + Math.random() * 3300);
    };
    next();
    return () => clearTimeout(timer);
  }, []);

  const face = mouth === 'closed' && blink && BLINKS.has(pose) ? 'blink' : mouth;
  const den = useEngineImage(`${base}/den.png`);
  const body = useEngineImage(`${base}/${pose}-${face}.png`);
  if (!den || !body) return null;
  return (
    <div className={talking ? 'den talking' : 'den'} style={{ backgroundImage: `url(${den})` }}>
      <img key={`${pose}-${hop}`} className="den-body" src={body} alt="" />
    </div>
  );
}
