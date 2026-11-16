import { useEffect, useState } from 'react';
import type { GameItem } from '@yapped/shared';
import { engineFetch } from './engine';

// Images come through the engine, which wants its token with every request, so an <img> cannot load
// them by address. Each is fetched once and kept as a local blob for as long as the page is open.
const cache = new Map<string, Promise<string | null>>();

function load(path: string): Promise<string | null> {
  let url = cache.get(path);
  if (!url) {
    url = engineFetch(path)
      .then(async (res) => (res.ok ? URL.createObjectURL(await res.blob()) : null))
      .catch(() => null);
    cache.set(path, url);
  }
  return url;
}

/** An image from the engine's /api, as a local address, or null until it has arrived (or if it never does). */
export function useEngineImage(path: string | null | undefined): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    setUrl(null);
    if (!path) return;
    let live = true;
    void load(path).then((found) => live && setUrl(found));
    return () => {
      live = false;
    };
  }, [path]);
  return url;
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
