import { describe, expect, it } from 'vitest';
import type { HaEntityState, HaHistoryPoint } from '../../server/module-api.js';
import { usage } from './server.js';
import { billingCycle, dailyUsage, formatBytes, recentDayStarts, toBytes, weekday } from './usage.js';

const TZ = 'Australia/Adelaide';

const ha = (entity_id: string, state: string, unit?: string): HaEntityState => ({
  entity_id,
  state,
  attributes: unit ? { unit_of_measurement: unit } : {},
  last_changed: '',
  last_updated: '',
});
const states = (...list: HaEntityState[]) => new Map(list.map((e) => [e.entity_id, e]));

describe('bytes', () => {
  it('converts units', () => {
    expect(toBytes(2, 'GB')).toBe(2e9);
    expect(toBytes(1, 'kB')).toBe(1000);
    expect(toBytes(1, 'MiB')).toBe(2 ** 20);
    expect(toBytes(5, null)).toBe(5e6);
    expect(toBytes(1, 'Mbit/s')).toBeNull();
  });

  it('formats like the card', () => {
    expect(formatBytes(3.52e12)).toBe('3.52 TB');
    expect(formatBytes(67.6e9)).toBe('67.6 GB');
    expect(formatBytes(130e9)).toBe('130 GB');
    expect(formatBytes(512)).toBe('512 B');
  });
});

describe('days', () => {
  it('lists the last week of local midnights', () => {
    const starts = recentDayStarts(Date.parse('2026-12-16T08:00:00Z'), TZ, 7);
    expect(starts).toHaveLength(7);
    expect(new Date(starts[6]!).toISOString()).toBe('2026-12-15T13:30:00.000Z');
    expect(new Date(starts[0]!).toISOString()).toBe('2026-12-09T13:30:00.000Z');
    expect(weekday(starts[6]!, TZ)).toBe('Wed');
  });
});

describe('dailyUsage', () => {
  const starts = [0, 100, 200];
  const p = (state: string, at: number): HaHistoryPoint => ({ state, at });

  it('adds rises to the day they happened on', () => {
    expect(dailyUsage([p('10', -5), p('15', 50), p('20', 150), p('22', 160), p('30', 250)], starts)).toEqual([5, 7, 8]);
  });

  it('counts a new cycle’s total after a reset', () => {
    expect(dailyUsage([p('1000', 0), p('1100', 120), p('20', 150), p('50', 210)], starts)).toEqual([0, 120, 30]);
  });

  it('skips unavailable readings and ignores jitter', () => {
    expect(dailyUsage([p('10', 0), p('unavailable', 50), p('9', 60), p('12', 110)], starts)).toEqual([0, 2, 0]);
  });
});

describe('billing cycle', () => {
  it('works out the day and pace', () => {
    const b = billingCycle(12, 30, 3.51e12);
    expect(b).toMatchObject({ day: 18, length: 30, daysLeft: 12 });
    expect(b.perDay).toBeCloseTo(195e9);
    expect(b.projected).toBeCloseTo(5.85e12);
  });

  it('copes with more days left than the cycle length', () => {
    expect(billingCycle(31, 30, null)).toMatchObject({ day: 1, length: 32, perDay: null });
  });
});

describe('usage', () => {
  const ids = { dataUsed: 'sensor.used', downloaded: 'sensor.down', uploaded: 'sensor.up', yearly: 'sensor.year', daysLeft: 'sensor.left' };

  it('reads every sensor in bytes', () => {
    const u = usage(
      ids,
      30,
      states(
        ha('sensor.used', '3520000', 'MB'),
        ha('sensor.down', '1550', 'GB'),
        ha('sensor.up', '1.97', 'TB'),
        ha('sensor.year', '44.5', 'TB'),
        ha('sensor.left', '12', 'd'),
      ),
      null,
    );
    expect(u).toMatchObject({ cycle: 3.52e12, downloaded: 1.55e12, uploaded: 1.97e12, year: 44.5e12 });
    expect(u.billing?.day).toBe(18);
    expect(u.problem).toBeUndefined();
  });

  it('explains missing sensors without failing', () => {
    const u = usage(ids, 30, states(ha('sensor.used', 'unavailable')), { problem: 'offline' });
    expect(u.cycle).toBeNull();
    expect(u.billing).toBeNull();
    expect(u.problem).toContain('sensor.used has no reading');
    expect(u.problem).toContain('sensor.down isn’t in Home Assistant');
    expect(u.problem).toContain('offline');
  });
});
