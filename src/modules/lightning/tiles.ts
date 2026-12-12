// Map tiles, fetched once and kept on disk so the dashboard doesn't hammer the tile servers.

import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { TileRef } from './geo.js';

/** OpenStreetMap's own tiles. Their policy asks for an identifying User-Agent and local caching. */
const tileUrl = (t: { z: number; x: number; y: number }) => `https://tile.openstreetmap.org/${t.z}/${t.x}/${t.y}.png`;
export const TILE_ATTRIBUTION = '© OpenStreetMap contributors';

/** Tiles are re-downloaded after this long (OSM asks for at least 7 days). Map data barely changes at these zooms. */
const MAX_AGE_MS = 30 * 24 * 60 * 60_000;
const USER_AGENT = 'dashie/0.1 (home dashboard)';
const CONCURRENCY = 4;

export type FetchTile = (url: string, signal: AbortSignal) => Promise<Buffer>;

export const fetchTile: FetchTile = async (url, signal) => {
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) });
  if (!res.ok) throw new Error(`Map tile download failed (HTTP ${res.status}).`);
  return Buffer.from(await res.arrayBuffer());
};

/**
 * Loads each tile from the disk cache, downloading it if it's missing or old.
 * A stale tile is still used if the download fails. Tiles that can't be had at all are
 * left out of the result, with the first error.
 */
export async function loadTiles(
  tiles: TileRef[],
  cacheDir: string,
  signal: AbortSignal,
  download: FetchTile = fetchTile,
): Promise<{ tiles: { ref: TileRef; data: Buffer }[]; error: string | null }> {
  const dir = join(cacheDir, 'tiles');
  await mkdir(dir, { recursive: true });
  const loaded: { ref: TileRef; data: Buffer }[] = [];
  let error: string | null = null;

  const loadOne = async (ref: TileRef) => {
    const file = join(dir, `${ref.z}-${ref.x}-${ref.y}.png`);
    let cached: Buffer | null = null;
    try {
      const info = await stat(file);
      cached = await readFile(file);
      if (Date.now() - info.mtimeMs < MAX_AGE_MS) return cached;
    } catch {
      // not cached yet
    }
    try {
      const data = await download(tileUrl(ref), signal);
      await writeFile(file, data);
      return data;
    } catch (err) {
      if (signal.aborted) throw err;
      error ??= err instanceof Error ? err.message : String(err);
      return cached;
    }
  };

  const queue = [...tiles];
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      for (let ref = queue.shift(); ref; ref = queue.shift()) {
        const data = await loadOne(ref);
        if (data) loaded.push({ ref, data });
      }
    }),
  );
  return { tiles: loaded, error };
}
