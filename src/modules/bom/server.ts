import { defineModule, importanceSetting, type ModuleContext } from '../../server/module-api.js';
import { findPlace, warningIcon } from './bom.js';
import {
  frameTime,
  imagePosition,
  LAYERS_ABOVE,
  LAYERS_BELOW,
  LAYERS_DIR,
  productId,
  RADAR_DIR,
  RADAR_SITES_FILE,
  RANGE_DIGITS,
  type RadarSite,
  rainNear,
  readRadarSites,
  sitesByDistance,
} from './radar.js';
import { getSpatialFile, loadPlaces, type OpenSource, openFtp, withLazySource } from './source.js';
import type { BomData, RadarFrame, RadarView } from './types.js';
import { createWarnings, LEASE_REFRESH_MS, type Point } from './warnings.js';

export type { BomSource, OpenSource, RemoteFile } from './source.js';

interface BomSettings {
  location: string;
  latitude: number | null;
  longitude: number | null;
  refreshMinutes: number;
  radarRange: string;
  radarId: number | null;
  frames: number;
  rainRadiusKm: number;
  importanceRain: number;
  importanceClear: number;
}

/** Warnings that count as stormy weather for importance (heatwaves and floods don't). */
const STORMY = /thunderstorm|cyclone|severe weather/i;

type Log = ModuleContext['log'];

async function loadRadarSites(cacheDir: string, openSource: OpenSource, signal: AbortSignal, log: Log) {
  return withLazySource(openSource, signal, async (getSource) =>
    readRadarSites(await getSpatialFile(`${RADAR_SITES_FILE}.dbf`, cacheDir, getSource, log)),
  );
}

export function createBomModule(openSource: OpenSource) {
  return defineModule<BomSettings>({
    id: 'bom',
    name: 'BOM',
    description:
      "Bureau of Meteorology radar loop for your location, and a persistent alert for every BOM warning that covers it until the warning ends. Uses BOM's official public FTP feed. Warnings show in the Alerts module.",
    size: { w: 4, h: 4 },
    minSize: { w: 2, h: 2 },
    defaultImportance: 0.2,
    settings: [
      { id: 'refreshMinutes', name: 'Check every (minutes)', type: 'number', default: 5, min: 1, max: 60 },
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
      {
        id: 'radarRange',
        category: 'Radar',
        name: 'Range',
        type: 'enum',
        default: '128',
        options: [
          { value: '64', label: '64 km' },
          { value: '128', label: '128 km' },
          { value: '256', label: '256 km' },
          { value: '512', label: '512 km' },
        ],
      },
      {
        id: 'radarId',
        category: 'Radar',
        name: 'Radar number',
        type: 'number',
        default: null,
        min: 1,
        max: 99,
        hint: 'Leave empty for the nearest radar with this range. Otherwise the first two digits from the radar\'s BOM page, e.g. 66 for IDR663 (Brisbane, Mt Stapylton).',
      },
      { id: 'frames', category: 'Radar', name: 'Frames in the loop', type: 'number', default: 6, min: 2, max: 18, hint: 'About 5–10 minutes apart. BOM keeps around 2 hours.' },
      {
        id: 'rainRadiusKm',
        category: 'Importance',
        name: 'Rain counts within (km)',
        type: 'number',
        default: 20,
        min: 1,
        max: 200,
        hint: 'It counts as rainy when the latest radar frame shows rain this close to your location.',
      },
      importanceSetting(
        'importanceRain',
        'Importance with rain or storms',
        0.7,
        'Used when the radar shows rain nearby, or a thunderstorm, cyclone or severe weather warning is in force.',
      ),
      importanceSetting('importanceClear', 'Importance in clear weather', 0.2, '0 hides the radar when it is clear (unless pinned). Warnings still raise alerts.'),
    ],

    async validateSettings(settings, { signal, cacheDir, log }) {
      if ((settings.latitude === null) !== (settings.longitude === null)) {
        return 'Set both latitude and longitude, or neither.';
      }
      // A town is checked even when coordinates (which take priority) are set, so it's never silently wrong.
      const query = settings.location.trim();
      if (!query && settings.latitude === null) return 'Set a town, or a latitude and longitude.';
      // The loads below throw if BOM is unreachable, which means "couldn't check": the save goes ahead.
      if (query) {
        const places = await loadPlaces(cacheDir, openSource, signal, log);
        try {
          findPlace(places, query);
        } catch (err) {
          return err instanceof Error ? err.message : String(err);
        }
      }
      if (settings.radarId !== null) {
        const sites = await loadRadarSites(cacheDir, openSource, signal, log);
        if (!sites.some((s) => s.id === settings.radarId)) {
          return `There's no public BOM radar number ${settings.radarId}. Leave it empty to use the nearest radar.`;
        }
      }
      return null;
    },

    start(ctx) {
      const { settings } = ctx;
      const lat = settings.latitude;
      const lon = settings.longitude;
      const coords = lat !== null && lon !== null ? { lat, lon } : null;
      const query = settings.location.trim();
      const warnings = createWarnings(ctx, openSource);

      if (!coords && !query) {
        warnings.clearAll();
        throw new Error('Set a town, or a latitude and longitude, in Settings.');
      }

      let point: Point | null = null;
      const loadPoint = async (): Promise<Point> => {
        if (point) return point;
        if (coords) {
          point = { ...coords, label: `${coords.lat}, ${coords.lon}`, key: `coords:${coords.lat.toFixed(4)},${coords.lon.toFixed(4)}` };
        } else {
          const place = findPlace(await loadPlaces(ctx.cacheDir, openSource, ctx.signal, ctx.log), query);
          point = { lat: place.lat, lon: place.lon, label: `${place.name} ${place.state}`, key: `place:${query.toLowerCase()}` };
        }
        return point;
      };

      const radar = createRadar(ctx, openSource, settings);

      let importance: number | null = null;
      const updateImportance = (raining: boolean) => {
        const stormy = warnings.active().some((w) => STORMY.test(`${w.info.event} ${w.info.headline}`));
        const next = raining || stormy ? settings.importanceRain : settings.importanceClear;
        if (next === importance) return;
        importance = next;
        ctx.setImportance(next);
      };
      updateImportance(false);

      let lastData: BomData = { status: 'loading' };
      const publish = (data: BomData) => {
        lastData = data;
        ctx.publish(data);
      };
      publish(lastData);

      let refreshing = false;
      const refresh = async () => {
        if (refreshing) return; // the first run can take a while (boundary download)
        refreshing = true;
        const problems: string[] = [];
        const note = (what: string, err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          ctx.log.warn(`${what} failed:`, message);
          problems.push(message);
        };
        const show = () => {
          const view = radar.view();
          if (!view && problems.length && lastData.status !== 'ok') {
            publish({ status: 'error', message: problems.join(' ') });
            return;
          }
          publish({
            status: 'ok',
            radar: view,
            raining: radar.raining(),
            warnings: warnings.active().map((w) => ({ icon: warningIcon(w.info, w.codes), name: w.info.headline || w.info.event })),
            ...(problems.length ? { error: problems.join(' ') } : {}),
          });
        };
        try {
          let where: Point;
          try {
            where = await loadPoint();
          } catch (err) {
            if (ctx.signal.aborted) return;
            note('location lookup', err);
            show();
            return;
          }
          // Radar first: it's quick, while warnings may need a one-off ~90 MB boundary download.
          try {
            await radar.refresh(where);
          } catch (err) {
            if (ctx.signal.aborted) return;
            note('radar refresh', err);
          }
          show();
          try {
            await warnings.refresh(where);
          } catch (err) {
            if (ctx.signal.aborted) return;
            note('warnings refresh', err); // existing alerts stay up until they expire
          }
          updateImportance(radar.raining());
          show();
        } finally {
          refreshing = false;
        }
      };

      ctx.interval(refresh, settings.refreshMinutes * 60_000, true);
      ctx.interval(() => {
        warnings.keepPersistent();
        updateImportance(radar.raining());
      }, LEASE_REFRESH_MS);
    },
  });
}

/** Keeps the latest radar frames for the location, served to the dashboard as module assets. */
function createRadar(ctx: ModuleContext<BomSettings>, openSource: OpenSource, settings: BomSettings) {
  const rangeKm = Number(settings.radarRange) || 128;
  let chosen: { site: RadarSite; product: string; layersBelow: string[]; layersAbove: string[] } | null = null;
  let marker: { x: number; y: number } | null = null;
  const frames = new Map<string, RadarFrame & { data: Buffer }>();
  let raining = false;
  let rainCheckedFor: string | null = null;

  /** Picks the radar (the chosen one, or the nearest with this range) and loads its map layers. */
  const choose = async (point: Point, source: Awaited<ReturnType<OpenSource>>) => {
    const sites = readRadarSites(await getSpatialFile(`${RADAR_SITES_FILE}.dbf`, ctx.cacheDir, async () => source, ctx.log));
    const digit = RANGE_DIGITS[settings.radarRange] ?? '3';
    const available = new Set(
      (await source.list(`${LAYERS_DIR}/IDR*${digit}.background.png`)).map((f) => f.name.split('.')[0]!),
    );
    const candidates = settings.radarId !== null ? sites.filter((s) => s.id === settings.radarId) : sitesByDistance(sites, point);
    const site = candidates.find((s) => available.has(productId(s.id, settings.radarRange)));
    if (!site) {
      throw new Error(
        settings.radarId !== null
          ? `Radar ${settings.radarId} has no ${rangeKm} km images. Try another range.`
          : `No BOM radar has ${rangeKm} km images.`,
      );
    }
    const product = productId(site.id, settings.radarRange);
    const layerFiles = new Set((await source.list(`${LAYERS_DIR}/${product}.*`)).map((f) => f.name));
    const load = async (names: string[]) => {
      const urls: string[] = [];
      for (const name of names) {
        const file = `${product}.${name}.png`;
        if (!layerFiles.has(file)) continue;
        urls.push(ctx.assets.put(file, await source.get(`${LAYERS_DIR}/${file}`), 'image/png'));
      }
      return urls;
    };
    const layersBelow = await load(LAYERS_BELOW);
    const layersAbove = await load(LAYERS_ABOVE);
    const position = imagePosition(site, rangeKm, point);
    const onImage = position.x >= 0 && position.x <= 1 && position.y >= 0 && position.y <= 1;
    marker = onImage ? position : null;
    if (!onImage) ctx.log.warn(`${point.label} is outside ${site.name}'s ${rangeKm} km view; try a larger range`);
    ctx.log.info(`showing radar ${product}, ${site.name}`);
    chosen = { site, product, layersBelow, layersAbove };
    return chosen;
  };

  return {
    async refresh(point: Point): Promise<void> {
      const source = await openSource(ctx.signal);
      try {
        const { product } = chosen ?? (await choose(point, source));
        const latest = (await source.list(`${RADAR_DIR}/${product}.T.*.png`))
          .map((f) => f.name)
          .filter((name) => frameTime(name) !== null)
          .sort()
          .slice(-settings.frames);
        if (latest.length === 0) throw new Error(`BOM has no recent images from radar ${product}.`);
        for (const name of latest) {
          if (frames.has(name)) continue;
          const data = await source.get(`${RADAR_DIR}/${name}`);
          frames.set(name, { url: ctx.assets.put(name, data, 'image/png'), time: frameTime(name)!, data });
        }
        for (const name of frames.keys()) {
          if (!latest.includes(name)) {
            ctx.assets.delete(name);
            frames.delete(name);
          }
        }
        const newest = latest.at(-1)!;
        if (rainCheckedFor !== newest) {
          raining = marker !== null && rainNear(frames.get(newest)!.data, marker, settings.rainRadiusKm, rangeKm);
          rainCheckedFor = newest;
        }
      } finally {
        source.close();
      }
    },

    view(): RadarView | null {
      if (!chosen || frames.size === 0) return null;
      return {
        name: chosen.site.name,
        rangeKm,
        layersBelow: chosen.layersBelow,
        layersAbove: chosen.layersAbove,
        frames: [...frames.values()].sort((a, b) => a.time - b.time).map(({ url, time }) => ({ url, time })),
        marker,
      };
    },

    raining: () => raining,
  };
}

export default createBomModule(openFtp);
