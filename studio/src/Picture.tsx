import { useEffect, useState } from 'react';
import type { GameItem } from '@yapped/shared';
import { engineFetch } from './engine';

// Images come through the engine, which wants its token with every request, so an <img> cannot load
// them by address. Each is fetched once and kept as a local blob for as long as the page is open.
const cache = new Map<string, Promise<string | null>>();
/** The ones that have arrived (or failed, as null), so a picture already in hand is there on the first render. */
const arrived = new Map<string, string | null>();

function load(path: string): Promise<string | null> {
  let url = cache.get(path);
  if (!url) {
    url = engineFetch(path)
      .then(async (res) => (res.ok ? URL.createObjectURL(await res.blob()) : null))
      .catch(() => null)
      .then((found) => {
        arrived.set(path, found);
        return found;
      });
    cache.set(path, url);
  }
  return url;
}

/**
 * An image from the engine's /api, as a local address, or null until it has arrived (or if it never does).
 *
 * A picture that is already here is returned at once. It used to come back null for a moment every time
 * the path changed, even when it was in hand: a mouth that flaps nine times a second swaps pictures
 * nine times a second, and anything drawn only "when the picture is there" blinked out with each swap.
 */
export function useEngineImage(path: string | null | undefined): string | null {
  const [, arrivedNow] = useState(0);
  useEffect(() => {
    if (!path || arrived.has(path)) return;
    let live = true;
    void load(path).then(() => live && arrivedNow((n) => n + 1));
    return () => {
      live = false;
    };
  }, [path]);
  return path ? (arrived.get(path) ?? null) : null;
}

/** Start fetching images before they are needed, so swapping between them never flickers. */
export function preloadEngineImages(paths: string[]) {
  for (const path of paths) void load(path);
}

/** The picture of a game item, popping in when it arrives. Nothing at all when the item has none. */
export function Picture({ item, small }: { item: GameItem | null | undefined; small?: boolean }) {
  const url = useEngineImage(item?.picture ? `/api/pictures/${item.picture}` : null);
  if (!url) return null;
  return <img key={url} className={small ? 'pic small' : 'pic'} src={url} alt={item?.name ?? ''} />;
}
