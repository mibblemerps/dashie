// Parsing for Outage Watch's live feed (https://outage.justlexx.com/api/live), which
// republishes SA Power Networks' outage map data.

/** A current outage as `/api/live` returns it. Fields we don't use are left out. */
export interface RawOutage {
  episode_id?: number;
  is_planned?: number | boolean;
  start_time?: string | null;
  est_restoration?: string | null;
  final_customers?: number | null;
  reason?: string | null;
  suburbs?: string | null;
  centroid_lat?: number | null;
  centroid_lng?: number | null;
  points?: { lat: number; lng: number }[] | null;
}

export interface LiveResponse {
  outages?: RawOutage[];
}

export interface LatLng {
  lat: number;
  lng: number;
}

/** A parsed outage, before it's measured against home. */
export interface Outage {
  id: string;
  suburbs: string;
  customers: number;
  reason: string;
  planned: boolean;
  startTime: number | null;
  etaTime: number | null;
  /** Centroid and polygon points, for measuring distance. */
  shape: LatLng[];
}

export function parseLive(body: LiveResponse): Outage[] {
  const outages: Outage[] = [];
  for (const raw of body.outages ?? []) {
    if (raw.episode_id === undefined || raw.episode_id === null) continue;
    const shape: LatLng[] = [];
    const centroid = toCoord(raw.centroid_lat, raw.centroid_lng);
    if (centroid) shape.push(centroid);
    for (const p of raw.points ?? []) {
      const point = toCoord(p?.lat, p?.lng);
      if (point) shape.push(point);
    }
    outages.push({
      id: String(raw.episode_id),
      suburbs: raw.suburbs?.trim() || 'Unknown area',
      customers: Math.max(0, Number(raw.final_customers) || 0),
      reason: raw.reason?.trim() ?? '',
      planned: Boolean(raw.is_planned),
      startTime: raw.start_time ? parseAdelaideTime(raw.start_time) : null,
      etaTime: raw.est_restoration ? parseAdelaideTime(raw.est_restoration) : null,
      shape,
    });
  }
  return outages;
}

function toCoord(lat: unknown, lng: unknown): LatLng | null {
  return typeof lat === 'number' && typeof lng === 'number' && Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
}

// ---- Time ----

const zoneFormat = new Intl.DateTimeFormat('en-AU', {
  timeZone: 'Australia/Adelaide',
  hourCycle: 'h23',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: 'numeric',
  second: 'numeric',
});

/** Adelaide's offset from UTC at an instant, in ms. */
function zoneOffset(epochMs: number): number {
  const parts: Record<string, number> = {};
  for (const p of zoneFormat.formatToParts(epochMs)) if (p.type !== 'literal') parts[p.type] = Number(p.value);
  const asUtc = Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour!, parts.minute!, parts.second!);
  return asUtc - Math.floor(epochMs / 1000) * 1000;
}

/** "YYYY-MM-DDTHH:MM:SS" (or with a space) in Adelaide local time → epoch ms. */
export function parseAdelaideTime(s: string): number | null {
  const m = /^(\d{4})-(\d\d)-(\d\d)[T ](\d\d):(\d\d)(?::(\d\d))?/.exec(s.trim());
  if (!m) return null;
  const [y, mo, d, h, mi, se] = m.slice(1).map((v) => Number(v ?? 0)) as [number, number, number, number, number, number];
  const wall = Date.UTC(y, mo - 1, d, h, mi, se);
  // Two passes settle the offset correctly either side of a daylight-saving change.
  const first = wall - zoneOffset(wall);
  return wall - zoneOffset(first);
}

// ---- Distance ----

/** Great-circle distance in km. */
export function haversineKm(a: LatLng, b: LatLng): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** Distance from home to the closest point of an outage, or null if it has no location. */
export function distanceKm(home: LatLng, outage: Pick<Outage, 'shape'>): number | null {
  if (outage.shape.length === 0) return null;
  return Math.min(...outage.shape.map((p) => haversineKm(home, p)));
}

// ---- Sorting ----

export type SortOrder = 'nearest' | 'customers';

/** Nearest first (falling back to most customers when distances are unknown), or most customers first. */
export function sortRows<T extends { customers: number; distanceKm: number | null }>(rows: T[], order: SortOrder): T[] {
  const byCustomers = (a: T, b: T) => b.customers - a.customers;
  if (order === 'customers') return [...rows].sort(byCustomers);
  return [...rows].sort((a, b) => {
    const da = a.distanceKm ?? Infinity;
    const db = b.distanceKm ?? Infinity;
    return da === db ? byCustomers(a, b) : da - db;
  });
}
