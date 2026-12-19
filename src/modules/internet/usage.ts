// Byte maths for the internet module. Pure, so it's easy to test.
import type { HaHistoryPoint } from '../../server/module-api.js';
import { startOfDay } from '../water/usage.js';

const UNITS: Record<string, number> = {
  b: 1,
  kb: 1e3,
  mb: 1e6,
  gb: 1e9,
  tb: 1e12,
  pb: 1e15,
  kib: 2 ** 10,
  mib: 2 ** 20,
  gib: 2 ** 30,
  tib: 2 ** 40,
  pib: 2 ** 50,
};

/** Bytes in `value` of `unit` (e.g. "GB", "MiB"). Assumes MB when there's no unit; null for an unknown one. */
export function toBytes(value: number, unit: string | null): number | null {
  const key = (unit ?? 'MB').trim().toLowerCase().replace(/ytes?$/, '');
  const scale = UNITS[key] ?? (key === 'byte' ? 1 : undefined);
  return scale === undefined ? null : value * scale;
}

export { formatBytes } from './format.js';

/** The starts of the last `count` local days, oldest first, ending with today's. */
export function recentDayStarts(now: number, timeZone: string, count: number): number[] {
  const starts = [startOfDay(now, timeZone)];
  while (starts.length < count) starts.unshift(startOfDay(starts[0]! - 1, timeZone));
  return starts;
}

const weekdayFormats = new Map<string, Intl.DateTimeFormat>();

/** "Mon" for the local day starting at `dayStart`. */
export function weekday(dayStart: number, timeZone: string): string {
  let fmt = weekdayFormats.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-AU', { timeZone, weekday: 'short' });
    weekdayFormats.set(timeZone, fmt);
  }
  // Midday, so a summer-time change can't push it into the day before.
  return fmt.format(dayStart + 12 * 3600_000);
}

/**
 * Usage on each day from a running cycle total's state changes in time order.
 * `dayStarts` are ascending; each day runs until the next one starts (the last until now).
 * Values are in the sensor's own unit.
 *
 * The total only goes up, except when a new billing cycle starts and it counts from 0
 * again: a drop to under half is a reset, so the new value counts as use. Smaller drops
 * are jitter and ignored. Readings that aren't numbers are skipped.
 */
export function dailyUsage(points: HaHistoryPoint[], dayStarts: number[]): number[] {
  const days = new Array<number>(dayStarts.length).fill(0);
  let prev: number | null = null;
  for (const p of points) {
    const value = Number(p.state);
    if (p.state.trim() === '' || !Number.isFinite(value)) continue;
    let used = 0;
    if (prev === null || value >= prev) {
      if (prev !== null) used = value - prev;
      prev = value;
    } else if (value < prev / 2) {
      used = value;
      prev = value;
    }
    if (used <= 0) continue;
    for (let i = dayStarts.length - 1; i >= 0; i--) {
      if (p.at >= dayStarts[i]!) {
        days[i]! += used;
        break;
      }
    }
  }
  return days;
}

/** Where we are in the billing cycle, from the days left and its length. */
export function billingCycle(daysLeft: number, length: number, used: number | null) {
  const left = Math.max(0, Math.round(daysLeft));
  const len = Math.max(length, left + 1);
  const day = Math.min(len, Math.max(1, len - left));
  const perDay = used === null ? null : used / day;
  return { day, length: len, daysLeft: left, perDay, projected: perDay === null ? null : perDay * len };
}
