// Locations, warning areas and alert formatting for BOM's official data feeds.

import type { CapInfo } from './cap.js';
import { polygonsContaining, readDbf } from './shapefile.js';

export const FTP_HOST = 'ftp.bom.gov.au';
export const WARNINGS_DIR = '/anon/gen/fwo';
export const SPATIAL_DIR = '/anon/home/adfd/spatial';

/** BOM's forecast locations (~1,500 towns), with coordinates. */
export const PLACES_FILE = 'IDM00013';

/**
 * Boundary layers for every kind of area code BOM's warnings use: public warning
 * districts (PW), metropolitan areas (ME), fire weather districts (FW) and their
 * sub-districts (FS), tsunami zones (TW), coastal waters (MW), river catchments (RC)
 * and flood warning areas (FL). See Bureau_of_Meteorology_spatial_data_user_guide.pdf.
 */
export const AREA_LAYERS = ['IDM00001', 'IDM00014', 'IDM00007', 'IDM00021', 'IDM00016', 'IDM00003', 'IDM00017', 'IDM00020'];

export const STATES = ['ACT', 'NSW', 'NT', 'QLD', 'SA', 'TAS', 'VIC', 'WA'] as const;

const STATE_TIME_ZONES: Record<string, string> = {
  ACT: 'Australia/Sydney',
  NSW: 'Australia/Sydney',
  NT: 'Australia/Darwin',
  QLD: 'Australia/Brisbane',
  SA: 'Australia/Adelaide',
  TAS: 'Australia/Hobart',
  VIC: 'Australia/Melbourne',
  WA: 'Australia/Perth',
};

export interface Area {
  code: string;
  name: string;
}

export interface Place {
  name: string;
  state: string;
  lat: number;
  lon: number;
}

/** Splits "Richmond VIC" into a name and an optional state, so places with the same name can be told apart. */
export function parseLocationQuery(input: string): { name: string; state: string | null } {
  const match = /^(.*?)[\s,]+([A-Za-z]{2,3})$/.exec(input.trim());
  const state = match?.[2]?.toUpperCase();
  if (match && state && (STATES as readonly string[]).includes(state) && match[1]!.trim()) {
    return { name: match[1]!.trim(), state };
  }
  return { name: input.trim(), state: null };
}

export function readPlaces(dbf: Buffer): Place[] {
  return readDbf(dbf).flatMap((row) => {
    const lat = Number(row?.LAT);
    const lon = Number(row?.LON);
    if (!row?.PT_NAME || !Number.isFinite(lat) || !Number.isFinite(lon)) return [];
    return [{ name: row.PT_NAME, state: row.STATE_CODE ?? '', lat, lon }];
  });
}

/** Finds a place by exact name (and state, if given). Throws with suggestions if there's no match. */
export function findPlace(places: Place[], query: string): Place {
  const { name, state } = parseLocationQuery(query);
  const wanted = name.toLowerCase();
  const inState = state ? places.filter((p) => p.state === state) : places;
  const exact = inState.filter((p) => p.name.toLowerCase() === wanted);
  if (exact.length === 1) return exact[0]!;
  if (exact.length > 1) {
    throw new Error(`There's more than one "${name}". Add the state, e.g. "${name} ${exact[0]!.state}".`);
  }
  const similar = inState
    .filter((p) => p.name.toLowerCase().includes(wanted))
    .slice(0, 5)
    .map((p) => `${p.name} ${p.state}`);
  throw new Error(
    `"${query.trim()}" isn't one of BOM's forecast locations.` +
      (similar.length ? ` Did you mean ${similar.join(', ')}?` : ' Try a nearby town, or set latitude and longitude.'),
  );
}

/** The areas in one boundary layer that contain the point. */
export function areasContaining(shp: Buffer, dbf: Buffer, lon: number, lat: number): Area[] {
  const rows = readDbf(dbf);
  return polygonsContaining(shp, lon, lat).flatMap((i) => {
    const row = rows[i];
    if (!row?.AAC) return [];
    return [{ code: row.AAC, name: row.DIST_NAME || row.ATWS_Zones || row.AAC }];
  });
}

export function warningIcon(info: CapInfo, matchedCodes: string[]): string {
  const t = `${info.event} ${info.headline}`.toLowerCase();
  if (t.includes('thunderstorm')) return '⛈️';
  if (t.includes('cyclone')) return '🌀';
  if (t.includes('fire')) return '🔥';
  if (t.includes('tsunami') || t.includes('flood')) return '🌊';
  if (t.includes('heat')) return '🌡️';
  if (t.includes('frost') || t.includes('snow') || t.includes('sheep')) return '❄️';
  if (matchedCodes.some((c) => /_MW\d/.test(c)) || t.includes('marine') || t.includes('surf')) return '⚓';
  if (t.includes('wind')) return '💨';
  if (t.includes('fog')) return '🌫️';
  return '⚠️';
}

const MAX_SUMMARY = 220;

/** First paragraph of the description, then when it expires in local time. */
export function warningBody(info: CapInfo, matchedCodes: string[]): string {
  let summary = info.description.split(/\n\s*\n/)[0]!.replace(/\s+/g, ' ').trim();
  if (summary.length > MAX_SUMMARY) summary = `${summary.slice(0, MAX_SUMMARY - 1).trimEnd()}…`;
  if (info.expires === null) return summary;
  const timeZone = STATE_TIME_ZONES[matchedCodes[0]?.split('_')[0] ?? ''];
  const expires = new Date(info.expires).toLocaleString('en-AU', {
    weekday: 'short',
    hour: 'numeric',
    minute: '2-digit',
    ...(timeZone ? { timeZone } : {}),
  });
  return summary ? `${summary} Expires ${expires}.` : `Expires ${expires}.`;
}
