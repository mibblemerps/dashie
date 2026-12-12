import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { defineModule, importanceSetting, type ModuleContext } from '../../server/module-api.js';
import { openBlitzortung, type OpenFeed, type Strike } from './feed.js';
import { bearing, compass, distanceKm, type LatLon, mapView, tilesFor, toView, VIEW_UNITS } from './geo.js';
import { type FetchTile, fetchTile, loadTiles, TILE_ATTRIBUTION } from './tiles.js';
import type { LightningData, LightningMap } from './types.js';

interface LightningSettings {
  latitude: number;
  longitude: number;
  mapRadiusKm: number;
  mapStyle: string;
  historyMinutes: number;
  alertEnabled: boolean;
  alertRadiusKm: number;
  alertCooldownMinutes: number;
  nearbyRadiusKm: number;
  importanceNearby: number;
  importanceClear: number;
}

/** Changes are sent to the dashboard at most this often. */
const PUBLISH_MS = 5_000;
/** Old strikes are dropped this often. */
const PRUNE_MS = 30_000;
/** Missing map tiles are retried this often. */
const TILE_RETRY_MS = 10 * 60_000;
/** Strikes older than this when they arrive don't raise an alert. */
const ALERT_MAX_AGE_MS = 10 * 60_000;
/** The alert stays up for at least this long. */
const ALERT_MIN_TTL_MS = 60 * 60_000;
/** Cap on stored strikes, for very busy storms. */
const MAX_STRIKES = 5_000;
const ALERT_STATE_FILE = 'alert.json';

interface KeptStrike extends Strike {
  km: number;
}

export function createLightningModule(openFeed: OpenFeed, downloadTile: FetchTile) {
  return defineModule<LightningSettings>({
    id: 'lightning',
    name: 'Lightning map',
    description:
      "Live lightning strikes from Blitzortung.org's community detector network (the data behind lightningmaps.org) on a map around your location. Raises an alert when lightning is detected within a set distance, then waits a cooldown before alerting again. Alerts show in the Alerts module.",
    size: { w: 4, h: 4 },
    defaultImportance: 0.1,
    settings: [
      {
        id: 'latitude',
        category: 'Location',
        name: 'Latitude',
        type: 'number',
        default: -34.9285,
        min: -85,
        max: 85,
        step: 0.0001,
        hint: 'Decimal degrees, negative for south. The default is Adelaide.',
      },
      { id: 'longitude', category: 'Location', name: 'Longitude', type: 'number', default: 138.6007, min: -180, max: 180, step: 0.0001, hint: 'Decimal degrees.' },
      {
        id: 'mapRadiusKm',
        category: 'Map',
        name: 'Map radius (km)',
        type: 'number',
        default: 100,
        min: 10,
        max: 1000,
        hint: 'At least this far from your location is always visible. Wider or taller cells show more.',
      },
      {
        id: 'mapStyle',
        category: 'Map',
        name: 'Map style',
        type: 'enum',
        default: 'dark',
        options: [
          { value: 'dark', label: 'Dark' },
          { value: 'light', label: 'Light' },
        ],
        hint: 'Dark is the standard OpenStreetMap map with its colours inverted.',
      },
      { id: 'historyMinutes', category: 'Map', name: 'Show strikes from the last (minutes)', type: 'number', default: 30, min: 5, max: 120 },
      { id: 'alertEnabled', category: 'Alert', name: 'Raise an alert for nearby lightning', type: 'bool', default: true },
      { id: 'alertRadiusKm', category: 'Alert', name: 'Alert within (km)', type: 'number', default: 20, min: 1, max: 500 },
      {
        id: 'alertCooldownMinutes',
        category: 'Alert',
        name: 'Cooldown (minutes)',
        type: 'number',
        default: 30,
        min: 1,
        max: 1440,
        hint: "After an alert, another isn't raised until this long has passed.",
      },
      {
        id: 'nearbyRadiusKm',
        category: 'Importance',
        name: 'Lightning counts as nearby within (km)',
        type: 'number',
        default: 50,
        min: 1,
        max: 1000,
        hint: 'Separate from the alert distance. Strikes count for as long as they are shown on the map.',
      },
      importanceSetting('importanceNearby', 'Importance with lightning nearby', 0.8),
      importanceSetting('importanceClear', 'Importance without lightning nearby', 0.1, '0 hides the map when there is no lightning nearby (unless pinned).'),
    ],

    async start(ctx) {
      const { settings } = ctx;
      const home: LatLon = { lat: settings.latitude, lon: settings.longitude };
      const view = mapView(home, settings.mapRadiusKm);
      const historyMs = settings.historyMinutes * 60_000;
      const cooldownMs = settings.alertCooldownMinutes * 60_000;
      // Far enough for the corners of the tiled area, and both radii.
      const keepKm = Math.max(settings.mapRadiusKm * 2 * Math.SQRT2, settings.nearbyRadiusKm, settings.alertRadiusKm);

      let strikes: KeptStrike[] = [];
      let connected = false;
      let map: LightningMap | null = null;
      let mapError: string | null = null;
      let dirty = true;

      // ---- Importance ----
      let importance: number | null = null;
      const updateImportance = () => {
        const nearby = strikes.some((s) => s.km <= settings.nearbyRadiusKm);
        const next = nearby ? settings.importanceNearby : settings.importanceClear;
        if (next === importance) return;
        importance = next;
        ctx.setImportance(next);
      };
      updateImportance();

      // ---- Alert, with its cooldown kept across restarts ----
      const alerts = createAlerter(ctx, cooldownMs);
      await alerts.load();

      // ---- Publishing ----
      const publish = () => {
        dirty = false;
        let nearest: KeptStrike | null = null;
        let nearbyCount = 0;
        const shown = [];
        for (const s of strikes) {
          if (!nearest || s.km < nearest.km) nearest = s;
          if (s.km <= settings.nearbyRadiusKm) nearbyCount++;
          const { x, y } = toView(view, s);
          if (x < -VIEW_UNITS / 2 || x > VIEW_UNITS * 1.5 || y < -VIEW_UNITS / 2 || y > VIEW_UNITS * 1.5) continue;
          shown.push({ x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, time: s.time });
        }
        const data: LightningData = {
          status: 'ok',
          map,
          connected,
          nearbyRadius: settings.nearbyRadiusKm * view.unitsPerKm,
          alertRadius: settings.alertEnabled ? settings.alertRadiusKm * view.unitsPerKm : 0,
          nearbyKm: settings.nearbyRadiusKm,
          historyMinutes: settings.historyMinutes,
          strikes: shown,
          nearbyCount,
          nearest: nearest && {
            km: Math.round(nearest.km),
            direction: compass(bearing(home, nearest)),
            time: nearest.time,
          },
          ...(mapError ? { error: mapError } : {}),
        };
        ctx.publish(data);
      };
      ctx.publish({ status: 'loading' } satisfies LightningData);
      ctx.interval(() => {
        if (dirty) publish();
      }, PUBLISH_MS);

      const prune = () => {
        const cutoff = Date.now() - historyMs;
        const kept = strikes.filter((s) => s.time >= cutoff);
        if (kept.length === strikes.length) return;
        strikes = kept;
        dirty = true;
        updateImportance();
      };
      ctx.interval(prune, PRUNE_MS);

      // ---- Map tiles ----
      const tileRefs = tilesFor(view);
      const tileUrls = new Map<string, LightningMap['tiles'][number]>();
      const refreshTiles = async () => {
        if (tileUrls.size === tileRefs.length) return;
        const missing = tileRefs.filter((t) => !tileUrls.has(`${t.x}-${t.y}`));
        let result;
        try {
          result = await loadTiles(missing, ctx.cacheDir, ctx.signal, downloadTile);
        } catch (err) {
          if (ctx.signal.aborted) return;
          result = { tiles: [], error: err instanceof Error ? err.message : String(err) };
        }
        for (const { ref, data } of result.tiles) {
          const url = ctx.assets.put(`tile-${ref.z}-${ref.x}-${ref.y}.png`, data, 'image/png');
          tileUrls.set(`${ref.x}-${ref.y}`, { url, left: ref.left, top: ref.top, size: ref.size });
        }
        if (result.error) ctx.log.warn('map tiles:', result.error);
        mapError = result.error;
        // Keep the request order so tiles are drawn in rows.
        const tiles = tileRefs.flatMap((t) => tileUrls.get(`${t.x}-${t.y}`) ?? []);
        map = { tiles, dark: settings.mapStyle !== 'light', attribution: `${TILE_ATTRIBUTION} · Blitzortung.org` };
        publish();
      };
      ctx.interval(refreshTiles, TILE_RETRY_MS, true);

      // ---- Live strikes ----
      const onStrike = (strike: Strike) => {
        const km = distanceKm(home, strike);
        if (km > keepKm || strike.time < Date.now() - historyMs) return;
        strikes.push({ ...strike, km });
        if (strikes.length > MAX_STRIKES) strikes.splice(0, strikes.length - MAX_STRIKES);
        dirty = true;
        if (km <= settings.nearbyRadiusKm) updateImportance();
        if (settings.alertEnabled && km <= settings.alertRadiusKm && strike.time >= Date.now() - ALERT_MAX_AGE_MS) {
          alerts.strike(km, compass(bearing(home, strike)));
        }
      };
      const stopFeed = openFeed({
        onStrike,
        onConnected: (value) => {
          connected = value;
          dirty = true;
        },
        log: ctx.log,
      });
      return stopFeed;
    },
  });
}

/** Raises the nearby-lightning alert, at most once per cooldown. The last alert time is saved to disk. */
function createAlerter(ctx: ModuleContext<LightningSettings>, cooldownMs: number) {
  const file = join(ctx.cacheDir, ALERT_STATE_FILE);
  let lastAlert = 0;
  return {
    async load() {
      try {
        const saved = JSON.parse(await readFile(file, 'utf8')) as { lastAlert?: unknown };
        if (typeof saved.lastAlert === 'number') lastAlert = saved.lastAlert;
      } catch {
        // first run, or unreadable: no cooldown in progress
      }
    },
    strike(km: number, direction: string) {
      const now = Date.now();
      if (now - lastAlert < cooldownMs) return;
      lastAlert = now;
      const where = km < 1 ? 'less than 1 km away' : `${Math.round(km)} km ${direction} of your location`;
      ctx.alerts.raise({
        id: 'nearby',
        icon: '⚡',
        name: 'Lightning nearby',
        body: `Lightning was detected ${where}.`,
        ttlMs: Math.max(cooldownMs, ALERT_MIN_TTL_MS),
      });
      ctx.log.info(`alert: strike ${km.toFixed(1)} km ${direction}`);
      void mkdir(ctx.cacheDir, { recursive: true })
        .then(() => writeFile(file, JSON.stringify({ lastAlert })))
        .catch((err: unknown) => ctx.log.warn('could not save alert time:', err instanceof Error ? err.message : err));
    },
  };
}

export default createLightningModule(openBlitzortung, fetchTile);
