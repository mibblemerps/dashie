// Distances, directions and the Web Mercator maths for placing tiles and strikes on the map.

export interface LatLon {
  lat: number;
  lon: number;
}

const EARTH_RADIUS_KM = 6371.0088;
const EARTH_CIRCUMFERENCE_KM = 40075.016686;
export const TILE_SIZE = 256;

const rad = (deg: number) => (deg * Math.PI) / 180;

/** Great-circle distance in km. */
export function distanceKm(a: LatLon, b: LatLon): number {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial bearing from `a` to `b`, in degrees clockwise from north (0-360). */
export function bearing(a: LatLon, b: LatLon): number {
  const dLon = rad(b.lon - a.lon);
  const y = Math.sin(dLon) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(dLon);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];

/** e.g. 315 → "NW". */
export function compass(degrees: number): string {
  return COMPASS[Math.round(degrees / 22.5) % 16]!;
}

/** Position in Web Mercator pixels at `zoom` (the whole world is 256 × 2^zoom pixels square). */
export function worldPixel(p: LatLon, zoom: number): { x: number; y: number } {
  const size = TILE_SIZE * 2 ** zoom;
  const lat = Math.max(-85.05112878, Math.min(85.05112878, p.lat));
  const sin = Math.sin(rad(lat));
  return {
    x: ((p.lon + 180) / 360) * size,
    y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * size,
  };
}

/** Kilometres per Mercator pixel at a latitude and zoom. */
export function kmPerPixel(lat: number, zoom: number): number {
  return (EARTH_CIRCUMFERENCE_KM * Math.cos(rad(lat))) / (TILE_SIZE * 2 ** zoom);
}

/** The view square is this many units across (the SVG viewBox the client draws in). */
export const VIEW_UNITS = 1000;

/** A square map view of `radiusKm` around a centre, as Mercator pixels at a fixed zoom. */
export interface MapView {
  centre: LatLon;
  zoom: number;
  /** Centre in world pixels. */
  cx: number;
  cy: number;
  /** View units per world pixel. */
  scale: number;
  /** View units per km at the centre. */
  unitsPerKm: number;
}

/**
 * Picks the zoom where the view square (2 × radius across) is 512-1024 tile pixels wide,
 * so tiles are drawn near their natural size on a typical cell.
 */
export function mapView(centre: LatLon, radiusKm: number): MapView {
  const kmPerPx0 = kmPerPixel(centre.lat, 0);
  const zoom = Math.max(2, Math.min(16, Math.floor(Math.log2((1024 * kmPerPx0) / (2 * radiusKm)))));
  const { x, y } = worldPixel(centre, zoom);
  const spanPx = (2 * radiusKm) / kmPerPixel(centre.lat, zoom);
  const scale = VIEW_UNITS / spanPx;
  return { centre, zoom, cx: x, cy: y, scale, unitsPerKm: scale / kmPerPixel(centre.lat, zoom) };
}

/** Where a point falls in the view (0-VIEW_UNITS when it's inside the square). */
export function toView(view: MapView, p: LatLon): { x: number; y: number } {
  const w = worldPixel(p, view.zoom);
  return { x: (w.x - view.cx) * view.scale + VIEW_UNITS / 2, y: (w.y - view.cy) * view.scale + VIEW_UNITS / 2 };
}

export interface TileRef {
  z: number;
  /** Wrapped into range, for the URL. */
  x: number;
  y: number;
  /** Top-left corner and size in view units. */
  left: number;
  top: number;
  size: number;
}

/**
 * Tiles covering twice the view square in each direction, so a cell up to 2:1
 * (either way) is filled edge to edge while the whole radius stays visible.
 */
export function tilesFor(view: MapView): TileRef[] {
  const spanPx = VIEW_UNITS / view.scale;
  const count = 2 ** view.zoom;
  const first = (v: number) => Math.floor((v - spanPx) / TILE_SIZE);
  const last = (v: number) => Math.floor((v + spanPx) / TILE_SIZE);
  const tiles: TileRef[] = [];
  for (let ty = Math.max(0, first(view.cy)); ty <= Math.min(count - 1, last(view.cy)); ty++) {
    for (let tx = first(view.cx); tx <= last(view.cx); tx++) {
      tiles.push({
        z: view.zoom,
        x: ((tx % count) + count) % count,
        y: ty,
        left: (tx * TILE_SIZE - view.cx) * view.scale + VIEW_UNITS / 2,
        top: (ty * TILE_SIZE - view.cy) * view.scale + VIEW_UNITS / 2,
        size: TILE_SIZE * view.scale,
      });
    }
  }
  return tiles;
}
