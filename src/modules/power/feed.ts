import type { PowerGroup, PowerReading, PowerSource } from './types.js';

/** The parts of the Power Cost Tracker's `GET /api/power` response we use. */
export interface RawPower {
  at?: number;
  sources?: { name?: string; color?: string; w?: number }[];
  house?: number;
  groups?: {
    name?: string;
    color?: string;
    w?: number;
    children?: { name?: string; room?: string; w?: number; available?: boolean; untracked?: boolean }[];
  }[];
  export?: { w?: number; color?: string } | null;
  tariff?: { name?: string } | null;
  costPerHour?: number;
}

const FALLBACK_COLOR = '#8a93a6';

/** Only plain hex colours get through, since they end up in SVG attributes. */
function color(c: unknown): string {
  return typeof c === 'string' && /^#[0-9a-f]{3,8}$/i.test(c) ? c : FALLBACK_COLOR;
}

function watts(w: unknown): number {
  return typeof w === 'number' && Number.isFinite(w) ? Math.max(0, w) : 0;
}

/**
 * Trims the tracker's response to what the card needs. Offline plugs are dropped,
 * and so are estimated loads unless `showUntracked` is set.
 */
export function parsePower(raw: RawPower, showUntracked = true): PowerReading {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.groups)) {
    throw new Error('Unexpected response from the power tracker');
  }
  const sources: PowerSource[] = (raw.sources ?? []).map((s) => ({
    name: String(s.name ?? ''),
    color: color(s.color),
    w: watts(s.w),
  }));
  const groups: PowerGroup[] = raw.groups.map((g) => {
    const devices = (g.children ?? [])
      .filter((c) => c.available !== false && (showUntracked || !c.untracked))
      .map((c) => ({ name: String(c.name ?? ''), room: String(c.room ?? ''), w: watts(c.w), untracked: !!c.untracked }));
    return {
      name: String(g.name ?? ''),
      color: color(g.color),
      // Without estimates the group is just the sum of its plugs.
      w: showUntracked ? watts(g.w) : devices.reduce((sum, d) => sum + d.w, 0),
      devices,
    };
  });

  const house = watts(raw.house);
  const exportW = watts(raw.export?.w);
  const solar = sources.find((s) => /solar/i.test(s.name));
  const solarShare = solar && house > 0 ? Math.min(1, Math.max(0, solar.w - exportW) / house) : solar ? 0 : null;

  return {
    at: typeof raw.at === 'number' ? raw.at : Date.now(),
    house,
    costPerHour: typeof raw.costPerHour === 'number' && Number.isFinite(raw.costPerHour) ? raw.costPerHour : 0,
    tariffName: String(raw.tariff?.name ?? ''),
    solarShare,
    sources,
    exportW,
    exportColor: color(raw.export?.color),
    groups,
  };
}

/** "850 W", "3.52 kW". */
export function formatWatts(w: number): string {
  if (w >= 1000) return `${(w / 1000).toFixed(w >= 10_000 ? 1 : 2)} kW`;
  return `${Math.round(w)} W`;
}
