// Talking to the Bureau of Meteorology's JSON API (the one behind weather.bom.gov.au).
// It's unofficial and undocumented; see https://trickypr.github.io/bom-weather-docs/.

export const BOM_API = 'https://api.weather.bom.gov.au/v1';

export interface BomLocation {
  geohash: string;
  name: string;
  state: string;
  postcode: string;
}

export interface BomWarning {
  id: string;
  type: string;
  title: string;
  shortTitle: string;
  state: string;
  phase: string;
  /** Epoch ms, or null if missing. */
  issueTime: number | null;
  expiryTime: number | null;
}

/** Phases that mean the warning is over even though BOM still lists it. */
const ENDED_PHASES = new Set(['cancelled', 'final']);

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

const GEOHASH_ALPHABET = '0123456789bcdefghjkmnpqrstuvwxyz';

/** Standard geohash encoding. BOM's warnings endpoint takes a 6-character one. */
export function encodeGeohash(latitude: number, longitude: number, length = 6): string {
  const lat = [-90, 90];
  const lon = [-180, 180];
  let hash = '';
  let bits = 0;
  let value = 0;
  let even = true;
  while (hash.length < length) {
    const range = even ? lon : lat;
    const coord = even ? longitude : latitude;
    const mid = (range[0]! + range[1]!) / 2;
    value <<= 1;
    if (coord >= mid) {
      value |= 1;
      range[0] = mid;
    } else {
      range[1] = mid;
    }
    even = !even;
    if (++bits === 5) {
      hash += GEOHASH_ALPHABET[value];
      bits = 0;
      value = 0;
    }
  }
  return hash;
}

/**
 * Splits "Richmond VIC" into a search term and an optional state, so places
 * with the same name can be told apart.
 */
export function parseLocationQuery(input: string): { search: string; state: string | null } {
  const match = /^(.*?)[\s,]+([A-Za-z]{2,3})$/.exec(input.trim());
  const state = match?.[2]?.toUpperCase();
  if (match && state && (STATES as readonly string[]).includes(state) && match[1]!.trim()) {
    return { search: match[1]!.trim(), state };
  }
  return { search: input.trim(), state: null };
}

/** Picks the best search result: right state, then an exact name or postcode match, then BOM's first result. */
export function pickLocation(results: BomLocation[], search: string, state: string | null): BomLocation | null {
  const candidates = state ? results.filter((r) => r.state.toUpperCase() === state) : results;
  const wanted = search.toLowerCase();
  return (
    candidates.find((r) => r.name.toLowerCase() === wanted || r.postcode === search) ?? candidates[0] ?? null
  );
}

export function parseLocations(body: unknown): BomLocation[] {
  return dataArray(body).flatMap((item) => {
    const geohash = str(item.geohash);
    if (!geohash) return [];
    return [{ geohash, name: str(item.name) ?? geohash, state: str(item.state) ?? '', postcode: str(item.postcode) ?? '' }];
  });
}

export function parseWarnings(body: unknown): BomWarning[] {
  return dataArray(body).flatMap((item) => {
    const id = str(item.id);
    if (!id) return [];
    const title = str(item.title) ?? str(item.short_title) ?? 'Weather warning';
    return [
      {
        id,
        type: str(item.type) ?? '',
        title,
        shortTitle: str(item.short_title) ?? title,
        state: str(item.state) ?? '',
        phase: (str(item.phase) ?? '').toLowerCase(),
        issueTime: time(item.issue_time),
        expiryTime: time(item.expiry_time),
      },
    ];
  });
}

/** Whether a warning is still in force: not cancelled or final, and not past its expiry. */
export function isActive(warning: BomWarning, now: number): boolean {
  if (ENDED_PHASES.has(warning.phase)) return false;
  return warning.expiryTime === null || warning.expiryTime > now;
}

export function warningIcon(type: string): string {
  const t = type.toLowerCase();
  if (t.includes('thunderstorm')) return '⛈️';
  if (t.includes('cyclone')) return '🌀';
  if (t.includes('fire')) return '🔥';
  if (t.includes('tsunami') || t.includes('flood')) return '🌊';
  if (t.includes('heat')) return '🌡️';
  if (t.includes('frost') || t.includes('snow') || t.includes('sheep')) return '❄️';
  if (t.includes('marine') || t.includes('surf') || t.includes('coastal')) return '⚓';
  if (t.includes('wind')) return '💨';
  if (t.includes('fog')) return '🌫️';
  return '⚠️';
}

/** e.g. "Severe Thunderstorm Warning for Brisbane. Issued 3:05 pm, expires 11:05 pm." */
export function warningBody(warning: BomWarning): string {
  const timeZone = STATE_TIME_ZONES[warning.state.toUpperCase()];
  const fmt = (t: number) =>
    new Date(t).toLocaleString('en-AU', {
      hour: 'numeric',
      minute: '2-digit',
      weekday: 'short',
      ...(timeZone ? { timeZone } : {}),
    });
  const times = [
    warning.issueTime !== null ? `Issued ${fmt(warning.issueTime)}` : null,
    warning.expiryTime !== null ? `expires ${fmt(warning.expiryTime)}` : null,
  ].filter((t) => t !== null);
  if (times.length === 0) return warning.title;
  const sentence = times.join(', ');
  return `${warning.title}. ${sentence[0]!.toUpperCase()}${sentence.slice(1)}.`;
}

function dataArray(body: unknown): Record<string, unknown>[] {
  const data = (body as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) throw new Error('Unexpected response from BOM');
  return data.filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null);
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function time(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}
