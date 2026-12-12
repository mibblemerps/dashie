/** Parsers for the Katherine River Cam API (rivercam.justlexx.com). Times there are unix seconds. */

export const BASE_URL = 'https://rivercam.justlexx.com';

export interface RawStatus {
  frame?: { ts?: number; url?: string } | null;
  level?: { ts?: number | null; metres?: number | null; trend_per_hour?: number | null } | null;
}

export interface RawLevels {
  readings?: unknown;
}

export interface RawEvent {
  peak?: number | null;
}

export interface Status {
  imageUrl: string | null;
  frameTime: number | null;
  levelM: number | null;
  levelTime: number | null;
  trendPerHourM: number | null;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const ms = (seconds: unknown): number | null => {
  const s = num(seconds);
  return s === null ? null : s * 1000;
};

export function parseStatus(raw: RawStatus): Status {
  const url = raw.frame?.url;
  return {
    imageUrl: typeof url === 'string' && url ? new URL(url, BASE_URL).href : null,
    frameTime: ms(raw.frame?.ts),
    levelM: num(raw.level?.metres),
    levelTime: ms(raw.level?.ts),
    trendPerHourM: num(raw.level?.trend_per_hour),
  };
}

/** [epoch ms, metres], oldest first, skipping anything malformed. */
export function parseLevels(raw: RawLevels): [number, number][] {
  if (!Array.isArray(raw.readings)) return [];
  const out: [number, number][] = [];
  for (const r of raw.readings) {
    if (!Array.isArray(r)) continue;
    const t = ms(r[0]);
    const m = num(r[1]);
    if (t !== null && m !== null) out.push([t, m]);
  }
  return out.sort((a, b) => a[0] - b[0]);
}

export function parseEvents(raw: unknown): { peakM: number | null; eventCount: number } {
  if (!Array.isArray(raw)) return { peakM: null, eventCount: 0 };
  const peaks = (raw as RawEvent[]).map((e) => num(e?.peak)).filter((p): p is number => p !== null);
  return { peakM: peaks.length ? Math.max(...peaks) : null, eventCount: raw.length };
}

export function isFlooding(levelM: number | null, floodLevelM: number): boolean {
  return levelM !== null && levelM > floodLevelM;
}
