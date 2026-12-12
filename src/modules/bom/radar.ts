// BOM weather radar: picking a radar, reading its image files, and spotting rain.
// Images come from ftp://ftp.bom.gov.au/anon/gen/radar/ (frames) and
// /anon/gen/radar_transparencies/ (map layers).

import { decodePng } from './png.js';
import { readDbf } from './shapefile.js';

export const RADAR_DIR = '/anon/gen/radar';
export const LAYERS_DIR = '/anon/gen/radar_transparencies';
/** BOM's radar sites, with coordinates (in the spatial directory). */
export const RADAR_SITES_FILE = 'IDR00006';

/** Product ID suffix per range: IDR663 is Brisbane's 128 km view. */
export const RANGE_DIGITS: Record<string, string> = { '512': '1', '256': '2', '128': '3', '64': '4' };

/** Layers drawn under the rain, then over it, in BOM's own order. */
export const LAYERS_BELOW = ['background', 'topography'];
export const LAYERS_ABOVE = ['range', 'locations'];

/** Frames are 512×512 with the radar at the centre, so each pixel covers range / 256 km. */
const IMAGE_SIZE = 512;

export interface RadarSite {
  id: number;
  name: string;
  state: string;
  lat: number;
  lon: number;
}

export function readRadarSites(dbf: Buffer): RadarSite[] {
  return readDbf(dbf).flatMap((row) => {
    const id = Number(row?.RADAR_ID);
    const lat = Number(row?.LATITUDE);
    const lon = Number(row?.LONGITUDE);
    if (!row || row.STATUS !== 'Public' || !Number.isInteger(id) || !Number.isFinite(lat) || !Number.isFinite(lon)) {
      return [];
    }
    return [{ id, name: row.FULL_NAME || row.Name || `Radar ${id}`, state: row.STATE ?? '', lat, lon }];
  });
}

export function productId(radarId: number, rangeKm: string): string {
  return `IDR${String(radarId).padStart(2, '0')}${RANGE_DIGITS[rangeKm] ?? '3'}`;
}

/** Kilometres east and north of `from` (good enough at radar distances). */
export function offsetKm(from: { lat: number; lon: number }, to: { lat: number; lon: number }): { east: number; north: number } {
  const lat = (((from.lat + to.lat) / 2) * Math.PI) / 180;
  return { east: (to.lon - from.lon) * 111.32 * Math.cos(lat), north: (to.lat - from.lat) * 110.57 };
}

/** Radar sites nearest first. */
export function sitesByDistance(sites: RadarSite[], point: { lat: number; lon: number }): RadarSite[] {
  const distance = (s: RadarSite) => Math.hypot(...Object.values(offsetKm(point, s)));
  return [...sites].sort((a, b) => distance(a) - distance(b));
}

/** Where `point` falls on a radar image, as fractions of its width and height (0-1 if it's on the image). */
export function imagePosition(site: RadarSite, rangeKm: number, point: { lat: number; lon: number }): { x: number; y: number } {
  const { east, north } = offsetKm(site, point);
  return { x: 0.5 + east / (2 * rangeKm), y: 0.5 - north / (2 * rangeKm) };
}

/** e.g. "IDR663.T.202612120429.png" → that time (UTC) in epoch ms. */
export function frameTime(name: string): number | null {
  const m = /\.T\.(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})\.png$/.exec(name);
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
}

/**
 * BOM's rain colours from about 0.5 mm/h upwards. The faintest level (245, 245, 255)
 * is left out because it's mostly drizzle and ground clutter.
 */
const RAIN_COLOURS = new Set(
  [
    [180, 180, 255],
    [120, 120, 255],
    [20, 20, 255],
    [0, 216, 195],
    [0, 150, 144],
    [0, 102, 102],
    [255, 255, 0],
    [255, 200, 0],
    [255, 150, 0],
    [255, 100, 0],
    [255, 0, 0],
    [200, 0, 0],
    [120, 0, 0],
    [40, 0, 0],
  ].map(([r, g, b]) => (r! << 16) | (g! << 8) | b!),
);

/** How much of the circle must show rain to count, so a stray pixel doesn't. */
const RAIN_MIN_FRACTION = 0.01;

/**
 * Whether a radar frame shows rain within `radiusKm` of a point on it
 * (given as fractions of the image, from imagePosition).
 */
export function rainNear(frame: Buffer, position: { x: number; y: number }, radiusKm: number, rangeKm: number): boolean {
  const { width, height, rgba } = decodePng(frame);
  const scale = width / IMAGE_SIZE; // pixels per "512-grid" pixel, in case BOM changes size
  const radius = (radiusKm / (rangeKm / 256)) * scale;
  const cx = position.x * width;
  const cy = position.y * height;
  let total = 0;
  let rain = 0;
  for (let y = Math.max(0, Math.floor(cy - radius)); y <= Math.min(height - 1, Math.ceil(cy + radius)); y++) {
    for (let x = Math.max(0, Math.floor(cx - radius)); x <= Math.min(width - 1, Math.ceil(cx + radius)); x++) {
      if ((x - cx) ** 2 + (y - cy) ** 2 > radius ** 2) continue;
      total++;
      const i = (y * width + x) * 4;
      if (rgba[i + 3] === 0) continue;
      if (RAIN_COLOURS.has((rgba[i]! << 16) | (rgba[i + 1]! << 8) | rgba[i + 2]!)) rain++;
    }
  }
  return total > 0 && rain >= Math.max(1, total * RAIN_MIN_FRACTION);
}
