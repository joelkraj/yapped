/**
 * Seeded randomness. The rules never call Math.random: a game's luck comes from its seed, so the same
 * seed and the same moves give the same game, on any machine and in any language that copies these few
 * lines. The numbers a seed gives are pinned by a test. Changing them would change every recorded game
 * that is replayed from its seed, so they do not change.
 */

export interface Rng {
  /** 0 <= x < 1. */
  next(): number;
  /** A whole number from 0 to below - 1. */
  int(below: number): number;
}

/** cyrb128: four 32-bit words from a string, so that seeds that differ by one letter start far apart. */
function words(seed: string): [number, number, number, number] {
  let h1 = 1779033703;
  let h2 = 3144134277;
  let h3 = 1013904242;
  let h4 = 2773480762;
  for (let i = 0; i < seed.length; i++) {
    const k = seed.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  h1 ^= h2 ^ h3 ^ h4;
  h2 ^= h1;
  h3 ^= h1;
  h4 ^= h1;
  return [h1 >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0];
}

/** sfc32 over a seed. Integer arithmetic only, so it gives the same numbers everywhere. */
export function createRng(seed: string): Rng {
  let [a, b, c, d] = words(seed);
  const next = () => {
    a |= 0;
    b |= 0;
    c |= 0;
    d |= 0;
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };
  // The first few numbers of a fresh state are poorly mixed.
  for (let i = 0; i < 12; i++) next();
  return {
    next,
    int: (below) => Math.floor(next() * below),
  };
}
