import { describe, expect, it } from 'vitest';
import type { HaEntityState, ModuleContext } from '../../server/module-api.js';
import { resolveSettings } from '../../server/settings-schema.js';
import water, { formatNumber, meter } from './server.js';
import type { WaterData } from './types.js';

const ha = (entity_id: string, state: string, unit?: string): HaEntityState => ({
  entity_id,
  state,
  attributes: unit ? { unit_of_measurement: unit } : {},
  last_changed: '',
  last_updated: '',
});
const states = (...list: HaEntityState[]) => new Map(list.map((e) => [e.entity_id, e]));

describe('meter', () => {
  it('shows flow and total, and whether water is running', () => {
    const s = states(ha('sensor.f', '2.5', 'L/min'), ha('sensor.t', '1525.0', 'L'));
    expect(meter('House', 'sensor.f', 'sensor.t', s)).toEqual({
      name: 'House',
      flow: '2.5 L/min',
      flowing: true,
      total: '1,525 L',
    });
  });

  it('treats sensor noise as not flowing', () => {
    // The house meter reports this instead of 0.
    const s = states(ha('sensor.f', '1.40129846432482e-45', 'L/min'));
    expect(meter('House', 'sensor.f', '', s)).toMatchObject({ flow: '0 L/min', flowing: false, total: null });
  });

  it('explains missing readings and skips unset meters', () => {
    const m = meter('Backyard', 'sensor.gone', 'sensor.t', states(ha('sensor.t', 'unavailable')));
    expect(m).toMatchObject({ flow: null, total: null, problem: /isn’t in Home Assistant.*no reading/ });
    expect(meter('Backyard', '', '', states())).toBeNull();
  });

  it('formats numbers by size', () => {
    expect([formatNumber(87.2554), formatNumber(0.25), formatNumber(12345)]).toEqual(['87.3', '0.25', '12,345']);
  });
});

describe('module', () => {
  async function run(configured: boolean, getStates: () => Promise<Map<string, HaEntityState>>) {
    const published: WaterData[] = [];
    const ctx = {
      id: 'water',
      settings: resolveSettings(water.settings, {}) as never,
      signal: new AbortController().signal,
      cacheDir: '',
      publish: (d: unknown) => published.push(d as WaterData),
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
        getStates,
      },
      log: { info() {}, warn() {}, error() {} },
    } satisfies ModuleContext<any>;
    await water.start(ctx);
    await new Promise((r) => setTimeout(r, 0));
    return published.at(-1)!;
  }

  it('explains when Home Assistant isn’t set up', async () => {
    expect(await run(false, async () => states())).toMatchObject({ status: 'error', message: /isn’t set up/ });
  });

  it('publishes both default meters', async () => {
    const data = await run(true, async () =>
      states(ha('sensor.flowsensor01_water_flow', '0.0', 'L/s'), ha('sensor.water_meter_total_water_consumption', '1525', 'L')),
    );
    expect(data).toMatchObject({
      status: 'ok',
      meters: [
        { name: 'House', total: '1,525 L' },
        { name: 'Backyard', flow: '0 L/s', flowing: false },
      ],
    });
  });

  it('rejects a bad entity ID', () => {
    const settings = { ...(resolveSettings(water.settings, {}) as never as Record<string, unknown>), houseFlow: 'water meter' };
    expect(water.validateSettings!(settings as never, {} as never)).toMatch(/isn’t an entity ID/);
  });
});
