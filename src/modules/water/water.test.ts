import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HaEntityState, HaHistoryPoint, ModuleContext } from '../../server/module-api.js';
import { resolveSettings } from '../../server/settings-schema.js';
import water, { formatNumber, meter } from './server.js';
import type { WaterData } from './types.js';
import { hourlyUsage, localHour, startOfDay } from './usage.js';

const TZ = 'Australia/Adelaide';

const ha = (entity_id: string, state: string, unit?: string, last_changed = ''): HaEntityState => ({
  entity_id,
  state,
  attributes: unit ? { unit_of_measurement: unit } : {},
  last_changed,
  last_updated: last_changed,
});
const states = (...list: HaEntityState[]) => new Map(list.map((e) => [e.entity_id, e]));

afterEach(() => vi.useRealTimers());

describe('days and hours', () => {
  it('finds local midnight in HA’s time zone', () => {
    // 6:30 pm on 12 Dec in Adelaide (summer time, UTC+10:30).
    expect(new Date(startOfDay(Date.parse('2026-12-12T08:00:00Z'), TZ)).toISOString()).toBe('2026-12-11T13:30:00.000Z');
    expect(localHour(Date.parse('2026-12-12T08:00:00Z'), TZ)).toBe(18);
  });

  it('handles the day summer time starts', () => {
    // Clocks went forward at 2 am on 4 Oct, so that midnight was still UTC+9:30.
    expect(new Date(startOfDay(Date.parse('2026-10-04T05:00:00Z'), TZ)).toISOString()).toBe('2026-10-03T14:30:00.000Z');
  });
});

describe('hourlyUsage', () => {
  const dayStart = Date.parse('2026-12-11T13:30:00Z'); // midnight, 12 Dec in Adelaide
  const at = (localHourOfDay: number, minute = 0) => dayStart + (localHourOfDay * 60 + minute) * 60_000;
  const p = (state: string, time: number): HaHistoryPoint => ({ state, at: time });

  it('adds rises to the hour they happened in', () => {
    const hours = hourlyUsage([p('100', dayStart), p('110', at(6, 10)), p('125', at(6, 50)), p('130', at(18, 5))], dayStart, TZ);
    expect(hours[6]).toBe(25);
    expect(hours[18]).toBe(5);
    expect(hours.reduce((a, b) => a + b)).toBe(30);
  });

  it('counts from zero again after the sensor resets', () => {
    const hours = hourlyUsage(
      [p('1400', dayStart), p('1410', at(1)), p('unavailable', at(2)), p('0', at(2, 1)), p('5', at(2, 30))],
      dayStart,
      TZ,
    );
    expect(hours[1]).toBe(10);
    expect(hours[2]).toBe(5);
  });

  it('ignores small drops as jitter', () => {
    const hours = hourlyUsage([p('87.25', dayStart), p('87.2', at(3)), p('87.3', at(4))], dayStart, TZ);
    expect(hours.reduce((a, b) => a + b)).toBeCloseTo(0.05);
  });

  it('doesn’t count anything before midnight', () => {
    const hours = hourlyUsage([p('50', dayStart - 3_600_000), p('100', dayStart - 60_000), p('101', at(0, 30))], dayStart, TZ);
    expect(hours.reduce((a, b) => a + b)).toBe(1);
  });
});

describe('meter', () => {
  it('shows today’s use, flow now, and the meter’s unit', () => {
    const hourly = new Array(24).fill(0);
    hourly[6] = 120;
    hourly[7] = 3.5;
    const m = meter('House', 'sensor.f', 'sensor.t', states(ha('sensor.f', '2.5', 'L/min'), ha('sensor.t', '1525', 'L')), { hourly });
    expect(m).toMatchObject({ name: 'House', flow: '2.5 L/min', flowing: true, today: '124 L', unit: 'L', hourly });
  });

  it('treats sensor noise as not flowing', () => {
    // The house meter reports this instead of 0.
    const s = states(ha('sensor.f', '1.40129846432482e-45', 'L/min'));
    expect(meter('House', 'sensor.f', '', s, null)).toMatchObject({ flow: '0 L/min', flowing: false, today: null, hourly: null });
  });

  it('explains when today’s use is unknown, and skips unset meters', () => {
    const m = meter('Backyard', 'sensor.gone', 'sensor.t', states(), { problem: 'HTTP 500' });
    expect(m).toMatchObject({ flow: null, today: null, problem: /isn’t in Home Assistant.*today’s use: HTTP 500/ });
    expect(meter('Backyard', '', '', states(), null)).toBeNull();
  });

  it('formats numbers by size', () => {
    expect([formatNumber(87.2554), formatNumber(0.25), formatNumber(12345)]).toEqual(['87.3', '0.25', '12,345']);
  });
});

describe('module', () => {
  const HOUSE_TOTAL = 'sensor.water_meter_total_water_consumption';
  const YARD_TOTAL = 'sensor.flowsensor01_water_volume';
  const NOW = Date.parse('2026-12-12T08:00:00Z'); // 6:30 pm in Adelaide
  const MIDNIGHT = Date.parse('2026-12-11T13:30:00Z');

  async function run(
    ha: Partial<ModuleContext['homeAssistant']> & Pick<ModuleContext['homeAssistant'], 'getStates'>,
    configured = true,
  ) {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    const published: WaterData[] = [];
    const ctx = {
      id: 'water',
      settings: resolveSettings(water.settings, {}) as never,
      signal: new AbortController().signal,
      cacheDir: '',
      publish: (d: unknown) => published.push(structuredClone(d) as WaterData),
      setImportance: () => {},
      assets: { put: () => '', delete() {} },
      interval: (fn: () => void | Promise<void>, _ms: number, immediate?: boolean) => {
        if (immediate) void fn();
      },
      alerts: {} as ModuleContext['alerts'],
      homeAssistant: {
        configured,
        getState: async () => {
          throw new Error('unused');
        },
        getTimeZone: async () => TZ,
        getHistory: async () => new Map(),
        ...ha,
      },
      log: { info() {}, warn() {}, error() {} },
    } satisfies ModuleContext<any>;
    await water.start(ctx);
    await vi.waitFor(() => expect(published.at(-1)?.status).not.toBe('loading'));
    return published.at(-1)!;
  }

  it('explains when Home Assistant isn’t set up', async () => {
    expect(await run({ getStates: async () => states() }, false)).toMatchObject({ status: 'error', message: /isn’t set up/ });
  });

  it('works out today’s use from history plus the live reading', async () => {
    const getHistory = vi.fn(async () =>
      new Map([
        [HOUSE_TOTAL, [{ state: '1400', at: MIDNIGHT }, { state: '1500', at: MIDNIGHT + 7 * 3_600_000 }]],
        [YARD_TOTAL, [{ state: '80', at: MIDNIGHT }]],
      ]),
    );
    const data = await run({
      getHistory,
      getStates: async () =>
        states(
          ha(HOUSE_TOTAL, '1545', 'L', new Date(NOW - 60_000).toISOString()),
          ha(YARD_TOTAL, '87.25', 'L', new Date(NOW - 3_600_000 * 2).toISOString()),
          ha('sensor.flowsensor01_water_flow', '0.0', 'L/s'),
        ),
    });
    expect(getHistory).toHaveBeenCalledWith([HOUSE_TOTAL, YARD_TOTAL], new Date(MIDNIGHT));
    expect(data).toMatchObject({
      status: 'ok',
      currentHour: 18,
      meters: [
        { name: 'House', today: '145 L' },
        { name: 'Backyard', today: '7.3 L', flow: '0 L/s', flowing: false },
      ],
    });
    if (data.status !== 'ok') return;
    expect(data.meters[0]!.hourly![7]).toBe(100);
    expect(data.meters[0]!.hourly![18]).toBe(45);
    expect(data.meters[1]!.hourly![16]).toBeCloseTo(7.25);
  });

  it('still shows flow when history can’t be loaded', async () => {
    const data = await run({
      getHistory: async () => {
        throw new Error('Home Assistant returned HTTP 500');
      },
      getStates: async () => states(ha('sensor.flowsensor01_water_flow', '0.5', 'L/s')),
    });
    expect(data).toMatchObject({
      status: 'ok',
      meters: [
        { name: 'House', today: null, problem: /HTTP 500/ },
        { name: 'Backyard', today: null, flow: '0.5 L/s', flowing: true },
      ],
    });
  });

  it('rejects a bad entity ID', () => {
    const settings = { ...(resolveSettings(water.settings, {}) as Record<string, unknown>), houseFlow: 'water meter' };
    expect(water.validateSettings!(settings as never, {} as never)).toMatch(/isn’t an entity ID/);
  });
});
