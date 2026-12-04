import { useEffect, useRef } from 'react';
import type { GameState } from '@yapped/shared';
import { preloadEngineImages, useEngineImage } from './Picture';
import { BLINKS, POSES, faceOf, useBlink, useTalkingMouth } from './den-motion';

/**
 * The cohost's mood, from what the game says just happened: pleased with itself when it took the round,
 * furious when it lost one, smug the rest of the time. (The program for OBS works its pose out in the
 * engine by the same rule, poseOf in engine/src/show/program.ts: the two are kept the same.)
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
  const { mouth, hop } = useTalkingMouth(talking);
  const blink = useBlink();

  // Every picture is fetched up front, so a mouth flap never waits on the network.
  useEffect(() => {
    preloadEngineImages([`${base}/den.png`, ...POSES.flatMap((p) => [`${base}/${p}-open.png`, `${base}/${p}-closed.png`, ...(BLINKS.has(p) ? [`${base}/${p}-blink.png`] : [])])]);
  }, [base]);

  const face = faceOf(pose, mouth, blink);
  const den = useEngineImage(`${base}/den.png`);
  const wanted = useEngineImage(`${base}/${pose}-${face}.png`);
  // A picture that has not arrived yet does not empty the window: the last one drawn stays up until it
  // does. And the window keeps its place from the first moment, so nothing beside it is ever pushed
  // around. (It used to vanish whenever a picture was missing, and the subtitle slid into its place.)
  const shown = useRef<string | null>(null);
  if (wanted) shown.current = wanted;
  const body = wanted ?? shown.current;
  return (
    <div className={talking ? 'den talking' : 'den'} style={den ? { backgroundImage: `url(${den})` } : undefined}>
      {body && <img key={`${pose}-${hop}`} className="den-body" src={body} alt="" />}
    </div>
  );
}
