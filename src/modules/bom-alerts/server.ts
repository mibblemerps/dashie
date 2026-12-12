import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Writable } from 'node:stream';
import { Client } from 'basic-ftp';
import { defineBackgroundModule } from '../../server/module-api.js';
import {
  AREA_LAYERS,
  type Area,
  areasContaining,
  FTP_HOST,
  findPlace,
  type Place,
  PLACES_FILE,
  readPlaces,
  SPATIAL_DIR,
  WARNINGS_DIR,
  warningBody,
  warningIcon,
} from './bom.js';
import { type CapAlert, type CapInfo, matchAlert, parseCap } from './cap.js';

interface BomAlertsSettings {
  location: string;
  latitude: number | null;
  longitude: number | null;
  refreshMinutes: number;
}

/** Re-mark persistent alerts well inside the alert service's 60s lease. */
const LEASE_REFRESH_MS = 30_000;
/** Boundaries and the town list change rarely; re-download them monthly. */
const AREA_CACHE_MS = 30 * 24 * 60 * 60_000;

export interface RemoteFile {
  name: string;
  size: number;
  /** Raw modification time from the listing; only compared for changes. */
  modified: string;
}

/** The parts of BOM's FTP server the module uses. Swapped for a fake in tests. */
export interface BomSource {
  list(dir: string): Promise<RemoteFile[]>;
  get(path: string): Promise<Buffer>;
  close(): void;
}

export type OpenSource = (signal: AbortSignal) => Promise<BomSource>;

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
    list: async (dir) =>
      (await client.list(dir)).map((f) => ({ name: f.name, size: f.size, modified: f.rawModifiedAt })),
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

interface AreaCache {
  key: string;
  computedAt: number;
  location: string;
  areas: Area[];
}

interface ActiveWarning {
  info: CapInfo;
  /** Which of our areas it covers. */
  codes: string[];
  /** Changes when BOM reissues the warning. */
  signature: string;
}

interface PlacesCache {
  fetchedAt: number;
  places: Place[];
}

async function readJson<T>(path: string): Promise<T | null> {
  return readFile(path, 'utf8')
    .then((raw) => JSON.parse(raw) as T)
    .catch(() => null);
}

/** Best effort: a failed cache write only costs a re-download later. */
async function writeJson(path: string, value: unknown, log: { warn(...args: unknown[]): void }): Promise<void> {
  try {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify(value, null, 2));
  } catch (err) {
    log.warn(`couldn't write ${path}:`, err);
  }
}

/**
 * A file from BOM's spatial directory, kept in `<cacheDir>/spatial/` so changing location
 * doesn't re-download ~90 MB. `getSource` is only called if something needs downloading.
 */
async function getSpatialFile(
  name: string,
  cacheDir: string,
  getSource: () => Promise<BomSource>,
  log: { warn(...args: unknown[]): void },
): Promise<Buffer> {
  const path = join(cacheDir, 'spatial', name);
  const info = await stat(path).catch(() => null);
  if (info && Date.now() - info.mtimeMs < AREA_CACHE_MS) return readFile(path);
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

export function createBomAlerts(openSource: OpenSource) {
  /** BOM's forecast locations, from the disk cache or the FTP server. */
  const loadPlaces = async (
    cacheDir: string,
    signal: AbortSignal,
    log: { warn(...args: unknown[]): void },
  ): Promise<Place[]> => {
    const path = join(cacheDir, 'places.json');
    const cached = await readJson<PlacesCache>(path);
    if (cached && Date.now() - cached.fetchedAt < AREA_CACHE_MS) return cached.places;
    const source = await openSource(signal);
    let places: Place[];
    try {
      places = readPlaces(await source.get(`${SPATIAL_DIR}/${PLACES_FILE}.dbf`));
    } finally {
      source.close();
    }
    await writeJson(path, { fetchedAt: Date.now(), places } satisfies PlacesCache, log);
    return places;
  };

  return defineBackgroundModule<BomAlertsSettings>({
    id: 'bom-alerts',
    name: 'BOM weather warnings',
    description:
      "Raises a persistent alert for every Bureau of Meteorology warning that covers your location, until the warning ends. Uses BOM's official public FTP feed. Show the alerts with the Alerts module.",
    settings: [
      {
        id: 'location',
        category: 'Location',
        name: 'Town',
        type: 'string',
        default: '',
        placeholder: 'e.g. Scottsdale TAS',
        hint: "One of BOM's ~1,500 forecast locations. Add the state if the name is ambiguous. For a suburb or an exact spot, set latitude and longitude instead. If both are set, the coordinates are used.",
      },
      {
        id: 'latitude',
        category: 'Location',
        name: 'Latitude',
        type: 'number',
        default: null,
        min: -90,
        max: 90,
        step: 0.0001,
        hint: 'Decimal degrees, negative for south.',
      },
      {
        id: 'longitude',
        category: 'Location',
        name: 'Longitude',
        type: 'number',
        default: null,
        min: -180,
        max: 180,
        step: 0.0001,
        hint: 'Decimal degrees.',
      },
      { id: 'refreshMinutes', name: 'Check every (minutes)', type: 'number', default: 5, min: 1, max: 60 },
    ],
    async validateSettings(settings, { signal, cacheDir, log }) {
      if ((settings.latitude === null) !== (settings.longitude === null)) {
        return 'Set both latitude and longitude, or neither.';
      }
      // A town is checked even when coordinates (which take priority) are set, so it's never silently wrong.
      const query = settings.location.trim();
      if (!query) return settings.latitude === null ? 'Set a town, or a latitude and longitude.' : null;
      const places = await loadPlaces(cacheDir, signal, log); // throws if BOM is unreachable: save anyway
      try {
        findPlace(places, query);
        return null;
      } catch (err) {
        return err instanceof Error ? err.message : String(err);
      }
    },
    start(ctx) {
      const { settings } = ctx;
      const lat = settings.latitude;
      const lon = settings.longitude;
      const coords = lat !== null && lon !== null ? { lat, lon } : null;
      const query = settings.location.trim();

      const clearAll = () => {
        for (const alert of ctx.alerts.list()) {
          if (alert.source === ctx.id) ctx.alerts.clear(alert.id.slice(ctx.id.length + 1));
        }
      };
      if (!coords && !query) {
        clearAll();
        throw new Error('Set a town, or a latitude and longitude.');
      }

      const cacheKey = coords ? `coords:${coords.lat.toFixed(4)},${coords.lon.toFixed(4)}` : `place:${query.toLowerCase()}`;
      const cachePath = join(ctx.cacheDir, 'areas.json');

      /** Finds the warning areas containing the location: from the cache, or by downloading BOM's boundaries. */
      const resolveAreas = async (): Promise<Set<string>> => {
        const cached = await readJson<AreaCache>(cachePath);
        if (cached?.key === cacheKey && Date.now() - cached.computedAt < AREA_CACHE_MS) {
          return new Set(cached.areas.map((a) => a.code));
        }

        let point = coords;
        let location: string;
        if (coords) {
          location = `${coords.lat}, ${coords.lon}`;
        } else {
          const place = findPlace(await loadPlaces(ctx.cacheDir, ctx.signal, ctx.log), query);
          point = { lat: place.lat, lon: place.lon };
          location = `${place.name} ${place.state}`;
        }

        // Only connect if some boundary file isn't cached yet.
        const session: { source?: BomSource } = {};
        const getSource = async () => {
          if (!session.source) {
            ctx.log.info("downloading BOM's warning-area boundaries (~90 MB, kept for 30 days)");
            session.source = await openSource(ctx.signal);
          }
          return session.source;
        };
        const found: Area[] = [];
        try {
          for (const layer of AREA_LAYERS) {
            const shp = await getSpatialFile(`${layer}.shp`, ctx.cacheDir, getSource, ctx.log);
            const dbf = await getSpatialFile(`${layer}.dbf`, ctx.cacheDir, getSource, ctx.log);
            found.push(...areasContaining(shp, dbf, point!.lon, point!.lat));
          }
        } finally {
          session.source?.close();
        }
        if (found.length === 0) throw new Error(`${location} isn't inside any BOM warning area. Is it in Australia?`);
        ctx.log.info(`watching ${found.map((a) => `${a.name} (${a.code})`).join(', ')}`);
        await writeJson(cachePath, { key: cacheKey, computedAt: Date.now(), location, areas: found } satisfies AreaCache, ctx.log);
        return new Set(found.map((a) => a.code));
      };

      let areasPromise: Promise<Set<string>> | null = null;
      const loadAreas = () =>
        (areasPromise ??= resolveAreas().catch((err: unknown) => {
          areasPromise = null; // retry next time
          throw err;
        }));

      /** Parsed CAP files by name, re-downloaded only when their size or timestamp changes. */
      const files = new Map<string, { stamp: string; alert: CapAlert | null }>();

      const fetchWarnings = async () => {
        const source = await openSource(ctx.signal);
        try {
          const listing = (await source.list(WARNINGS_DIR)).filter((f) => f.name.endsWith('.cap.xml'));
          const seen = new Set<string>();
          for (const file of listing) {
            seen.add(file.name);
            const stamp = `${file.size}:${file.modified}`;
            if (files.get(file.name)?.stamp === stamp) continue;
            const body = await source.get(`${WARNINGS_DIR}/${file.name}`);
            let alert: CapAlert | null = null;
            try {
              alert = parseCap(body.toString('utf8'));
            } catch (err) {
              ctx.log.warn(`couldn't read ${file.name}:`, err instanceof Error ? err.message : err);
            }
            files.set(file.name, { stamp, alert });
          }
          for (const name of files.keys()) if (!seen.has(name)) files.delete(name);
        } finally {
          source.close();
        }
      };

      /** Warnings we've raised alerts for, by product ID (e.g. IDQ21013). */
      const raised = new Map<string, ActiveWarning>();

      const raise = (id: string, w: ActiveWarning) => {
        ctx.alerts.raise({
          id,
          icon: warningIcon(w.info, w.codes),
          name: w.info.headline || w.info.event || 'Weather warning',
          body: warningBody(w.info, w.codes),
          persistent: true,
        });
      };

      const sync = (areas: Set<string>) => {
        const now = Date.now();
        const active = new Map<string, ActiveWarning>();
        for (const [name, { alert }] of files) {
          const info = alert && matchAlert(alert, areas, now);
          if (!info) continue;
          active.set(name.replace(/\.cap\.xml$/, ''), {
            info,
            codes: info.areaCodes.filter((c) => areas.has(c)),
            signature: `${alert.identifier}|${info.headline}`,
          });
        }
        for (const [id, warning] of active) {
          // Re-raising bumps the alert's time, so only do it when BOM has reissued the warning.
          if (raised.get(id)?.signature === warning.signature && ctx.alerts.markPersistent(id)) continue;
          raise(id, warning);
          raised.set(id, warning);
        }
        for (const id of raised.keys()) {
          if (!active.has(id)) {
            ctx.alerts.clear(id);
            raised.delete(id);
          }
        }
        // Also clear leftovers from before a restart (e.g. a previous location).
        for (const alert of ctx.alerts.list()) {
          const localId = alert.id.slice(ctx.id.length + 1);
          if (alert.source === ctx.id && !active.has(localId)) ctx.alerts.clear(localId);
        }
      };

      let refreshing = false;
      const refresh = async () => {
        if (refreshing) return; // the first run can take a while (boundary download)
        refreshing = true;
        try {
          const areas = await loadAreas();
          await fetchWarnings();
          ctx.setError(null);
          sync(areas);
        } catch (err) {
          if (ctx.signal.aborted) return;
          const message = err instanceof Error ? err.message : String(err);
          ctx.log.warn('refresh failed:', message);
          // Existing alerts stay up (until they expire) so a network blip doesn't hide a warning.
          ctx.setError(message);
        } finally {
          refreshing = false;
        }
      };

      const keepPersistent = () => {
        const now = Date.now();
        for (const [id, warning] of raised) {
          if (warning.info.expires !== null && warning.info.expires <= now) {
            ctx.alerts.clear(id);
            raised.delete(id);
          } else if (!ctx.alerts.markPersistent(id)) {
            raise(id, warning);
          }
        }
      };

      ctx.interval(refresh, settings.refreshMinutes * 60_000, true);
      ctx.interval(keepPersistent, LEASE_REFRESH_MS);
    },
  });
}

export default createBomAlerts(openFtp);
