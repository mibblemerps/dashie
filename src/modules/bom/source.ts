// Access to BOM's anonymous FTP server, plus the on-disk caches built from it.

import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Writable } from 'node:stream';
import { Client } from 'basic-ftp';
import { FTP_HOST, type Place, PLACES_FILE, readPlaces, SPATIAL_DIR } from './bom.js';

/** Boundaries, radar sites and the town list change rarely; re-download them monthly. */
export const CACHE_MS = 30 * 24 * 60 * 60_000;

export interface RemoteFile {
  name: string;
  size: number;
  /** Raw modification time from the listing; only compared for changes. */
  modified: string;
}

/** The parts of BOM's FTP server the module uses. Swapped for a fake in tests. */
export interface BomSource {
  /** Lists a directory, or the files matching a glob like `/dir/IDR663.T.*`. */
  list(path: string): Promise<RemoteFile[]>;
  get(path: string): Promise<Buffer>;
  close(): void;
}

export type OpenSource = (signal: AbortSignal) => Promise<BomSource>;

type Log = { info(...args: unknown[]): void; warn(...args: unknown[]): void };

/** Anonymous FTP session to ftp.bom.gov.au, closed early if `signal` aborts. */
export const openFtp: OpenSource = async (signal) => {
  const client = new Client(30_000);
  const onAbort = () => client.close();
  signal.addEventListener('abort', onAbort, { once: true });
  const close = () => {
    signal.removeEventListener('abort', onAbort);
    client.close();
  };
  try {
    await client.access({ host: FTP_HOST });
  } catch (err) {
    close();
    throw err;
  }
  return {
    list: async (path) =>
      (await client.list(path)).map((f) => ({ name: f.name, size: f.size, modified: f.rawModifiedAt })),
    get: async (path) => {
      const chunks: Buffer[] = [];
      const sink = new Writable({
        write(chunk: Buffer, _encoding, callback) {
          chunks.push(chunk);
          callback();
        },
      });
      await client.downloadTo(sink, path);
      return Buffer.concat(chunks);
    },
    close,
  };
};

/** Opens a session the first time it's needed, and closes it (if it was opened) afterwards. */
export async function withLazySource<T>(
  openSource: OpenSource,
  signal: AbortSignal,
  fn: (getSource: () => Promise<BomSource>) => Promise<T>,
  onOpen?: () => void,
): Promise<T> {
  let source: Promise<BomSource> | undefined;
  try {
    return await fn(() => {
      if (!source) onOpen?.();
      return (source ??= openSource(signal));
    });
  } finally {
    source?.then((s) => s.close()).catch(() => {});
  }
}

export async function readJson<T>(path: string): Promise<T | null> {
  return readFile(path, 'utf8')
    .then((raw) => JSON.parse(raw) as T)
    .catch(() => null);
}

/** Best effort: a failed cache write only costs a re-download later. */
export async function writeJson(path: string, value: unknown, log: Log): Promise<void> {
  try {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify(value, null, 2));
  } catch (err) {
    log.warn(`couldn't write ${path}:`, err);
  }
}

/**
 * A file from BOM's spatial directory, kept in `<cacheDir>/spatial/` so it's only
 * downloaded monthly. `getSource` is only called if it needs downloading.
 */
export async function getSpatialFile(
  name: string,
  cacheDir: string,
  getSource: () => Promise<BomSource>,
  log: Log,
): Promise<Buffer> {
  const path = join(cacheDir, 'spatial', name);
  const info = await stat(path).catch(() => null);
  if (info && Date.now() - info.mtimeMs < CACHE_MS) return readFile(path);
  const data = await (await getSource()).get(`${SPATIAL_DIR}/${name}`);
  try {
    await mkdir(dirname(path), { recursive: true });
    // Write then rename, so an interrupted write never leaves a truncated file behind.
    await writeFile(`${path}.tmp`, data);
    await rename(`${path}.tmp`, path);
  } catch (err) {
    log.warn(`couldn't cache ${name}:`, err);
  }
  return data;
}

interface PlacesCache {
  fetchedAt: number;
  places: Place[];
}

/** BOM's forecast locations, from the disk cache or the FTP server. */
export async function loadPlaces(cacheDir: string, openSource: OpenSource, signal: AbortSignal, log: Log): Promise<Place[]> {
  const path = join(cacheDir, 'places.json');
  const cached = await readJson<PlacesCache>(path);
  if (cached && Date.now() - cached.fetchedAt < CACHE_MS) return cached.places;
  const source = await openSource(signal);
  let places: Place[];
  try {
    places = readPlaces(await source.get(`${SPATIAL_DIR}/${PLACES_FILE}.dbf`));
  } finally {
    source.close();
  }
  await writeJson(path, { fetchedAt: Date.now(), places } satisfies PlacesCache, log);
  return places;
}
