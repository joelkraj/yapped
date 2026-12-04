import { useEffect, useState } from 'react';

/**
 * How the cohost moves in its den: shared by the creator's phone (Den.tsx) and the program page for OBS
 * (program/Puppet.tsx), so the two always move the same way. Nothing here reaches the engine.
 */

export const POSES = ['smug', 'gleeful', 'outraged', 'shocked', 'suspicious', 'deadpan', 'wounded'];
/** Poses with blink art. A pose without it simply does not blink. */
export const BLINKS = new Set(['smug', 'gleeful', 'outraged', 'shocked', 'suspicious']);

/**
 * Talking: the mouth opens and shuts at a speaking rhythm (the phone does not get the voice's loudness).
 * `hop` counts the lines begun, so the body can hop as each one starts.
 */
export function useTalkingMouth(talking: boolean): { mouth: 'open' | 'closed'; hop: number } {
  const [mouth, setMouth] = useState<'open' | 'closed'>('closed');
  const [hop, setHop] = useState(0);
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
  return { mouth, hop };
}

/** Blinks every two to five and a half seconds, for a tenth of a second. */
export function useBlink(): boolean {
  const [blink, setBlink] = useState(false);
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
  return blink;
}

/** Which picture of a pose to draw: a blink only with the mouth shut, and only for a pose that has one. */
export const faceOf = (pose: string, mouth: 'open' | 'closed', blink: boolean) => (mouth === 'closed' && blink && BLINKS.has(pose) ? 'blink' : mouth);
