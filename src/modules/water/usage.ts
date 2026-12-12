// Water used today from a meter's running total. Pure, so it's easy to test.
import type { HaHistoryPoint } from '../../server/module-api.js';

const formatters = new Map<string, Intl.DateTimeFormat>();

function partsIn(at: number, timeZone: string) {
  let fmt = formatters.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-AU', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formatters.set(timeZone, fmt);
  }
  const parts = Object.fromEntries(fmt.formatToParts(at).map((p) => [p.type, Number(p.value)]));
  return parts as Record<'year' | 'month' | 'day' | 'hour' | 'minute' | 'second', number>;
}

/** How far `timeZone` is ahead of UTC at `at`, in ms. */
function offset(at: number, timeZone: string): number {
  const p = partsIn(at, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(at / 1000) * 1000;
}

/** The instant of local midnight at the start of `now`'s day in `timeZone`. */
export function startOfDay(now: number, timeZone: string): number {
  const p = partsIn(now, timeZone);
  const midnightAsUtc = Date.UTC(p.year, p.month - 1, p.day);
  // Guess with today's offset, then correct once in case it changed overnight.
  const guess = midnightAsUtc - offset(now, timeZone);
  return midnightAsUtc - offset(guess, timeZone);
}

/** The local hour (0-23) of `at` in `timeZone`. */
export function localHour(at: number, timeZone: string): number {
  return partsIn(at, timeZone).hour;
}

/**
 * Litres (or whatever the meter counts) used in each local hour since `dayStart`,
 * from a running total's state changes in time order.
 *
 * The total only goes up, except when the sensor restarts and counts from 0 again:
 * a drop to under half is treated as a reset, so the new value counts as use. Smaller
 * drops are sensor jitter and ignored. Readings that aren't numbers (`unavailable`,
 * `unknown`) are skipped.
 */
export function hourlyUsage(points: HaHistoryPoint[], dayStart: number, timeZone: string): number[] {
  const hours = new Array<number>(24).fill(0);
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
    if (used > 0 && p.at >= dayStart) hours[localHour(p.at, timeZone)]! += used;
  }
  return hours;
}
