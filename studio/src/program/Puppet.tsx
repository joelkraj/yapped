import { useEffect, useRef } from 'react';
import { BLINKS, POSES, faceOf, useBlink, useTalkingMouth } from '../den-motion';

/**
 * The cohost in its den, as the creator's phone draws it (studio/src/Den.tsx): the same art, the same
 * mouth at a speaking rhythm, the same blinks and hop. Here the art comes from the program's own server
 * with the program key, since this page has no engine token.
 */
export function Puppet({ name, pose, speaking, art }: { name: string; pose: string; speaking: boolean; art: (file: string) => string }) {
  const { mouth, hop } = useTalkingMouth(speaking);
  const blink = useBlink();
  const face = faceOf(pose, mouth, blink);

  // Every picture is asked for up front, so a mouth flap never waits on the network. They are kept
  // alive here: a picture the browser has already decoded swaps in without a blink.
  const kept = useRef<HTMLImageElement[]>([]);
  useEffect(() => {
    kept.current = ['den', ...POSES.flatMap((p) => [`${p}-open`, `${p}-closed`, ...(BLINKS.has(p) ? [`${p}-blink`] : [])])].map((file) => {
      const img = new Image();
      img.src = art(file);
      return img;
    });
  }, [art]);

  return (
    <div className={speaking ? 'p-den talking' : 'p-den'} style={{ backgroundImage: `url(${art('den')})` }} aria-label={name}>
      <img key={`${pose}-${hop}`} className="p-den-body" src={art(`${pose}-${face}`)} alt="" />
    </div>
  );
}
