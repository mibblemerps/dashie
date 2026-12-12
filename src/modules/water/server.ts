import type { SettingDefinition } from '../../shared/types.js';
import { defineModule, importanceSetting, numericState, type HaEntityState } from '../../server/module-api.js';
import type { WaterData, WaterMeter } from './types.js';

interface WaterSettings {
  houseName: string;
  houseFlow: string;
  houseTotal: string;
  yardName: string;
  yardFlow: string;
  yardTotal: string;
  refreshSeconds: number;
  importance: number;
}

const ENTITY_ID = /^[a-z0-9_]+\.[a-z0-9_]+$/;
/** Flow below this is sensor noise, not running water. */
const FLOWING_MIN = 0.01;

/** "1,525" for big numbers, "12.3" for small ones, "0.25" for tiny ones. */
export function formatNumber(value: number): string {
  const abs = Math.abs(value);
  const digits = abs >= 100 ? 0 : abs >= 1 || abs === 0 ? 1 : 2;
  return value.toLocaleString('en-AU', { maximumFractionDigits: digits, minimumFractionDigits: 0 });
}

type Reading = { text: string; value: number } | { problem: string };

function read(states: Map<string, HaEntityState>, entityId: string): Reading {
  const entity = states.get(entityId);
  if (!entity) return { problem: `${entityId} isn’t in Home Assistant` };
  const r = numericState(entity);
  if (!r) return { problem: `${entityId} has no reading right now` };
  return { text: r.unit ? `${formatNumber(r.value)} ${r.unit}` : formatNumber(r.value), value: r.value };
}

/** One meter's card, or null when neither entity is set. */
export function meter(
  name: string,
  flowId: string,
  totalId: string,
  states: Map<string, HaEntityState>,
): WaterMeter | null {
  if (!flowId && !totalId) return null;
  const flow = flowId ? read(states, flowId) : null;
  const total = totalId ? read(states, totalId) : null;
  const problems = [flow, total].flatMap((r) => (r && 'problem' in r ? [r.problem] : []));
  return {
    name,
    flow: flow && 'text' in flow ? flow.text : null,
    flowing: !!flow && 'value' in flow && flow.value > FLOWING_MIN,
    total: total && 'text' in total ? total.text : null,
    ...(problems.length ? { problem: problems.join('; ') } : {}),
  };
}

const entitySetting = (id: keyof WaterSettings, category: string, name: string, def: string): SettingDefinition => ({
  id,
  category,
  name,
  type: 'string',
  default: def,
  placeholder: 'sensor.water_meter',
});

export default defineModule<WaterSettings>({
  id: 'water',
  name: 'Water',
  description: 'Water flowing now and total used, from Home Assistant water meters for the house and the backyard.',
  size: { w: 4, h: 2 },
  defaultImportance: 0.2,
  settings: [
    { id: 'refreshSeconds', name: 'Check every (seconds)', type: 'number', default: 10, min: 5, max: 300 },
    { id: 'houseName', category: 'First meter', name: 'Name', type: 'string', default: 'House' },
    entitySetting('houseFlow', 'First meter', 'Flow now', 'sensor.water_meter_instant_water_consumption'),
    entitySetting('houseTotal', 'First meter', 'Total used', 'sensor.water_meter_total_water_consumption'),
    { id: 'yardName', category: 'Second meter', name: 'Name', type: 'string', default: 'Backyard' },
    entitySetting('yardFlow', 'Second meter', 'Flow now', 'sensor.flowsensor01_water_flow'),
    entitySetting('yardTotal', 'Second meter', 'Total used', 'sensor.flowsensor01_water_volume'),
    { ...importanceSetting('importance', 'Importance', 0.2), category: 'Importance' },
  ],

  validateSettings(settings) {
    for (const key of ['houseFlow', 'houseTotal', 'yardFlow', 'yardTotal'] as const) {
      const id = settings[key].trim();
      if (id && !ENTITY_ID.test(id)) return `"${id}" isn’t an entity ID like sensor.water_meter.`;
    }
    return null;
  },

  start(ctx) {
    const { settings } = ctx;
    const s = (v: string) => v.trim();
    ctx.setImportance(settings.importance);

    let last: WaterMeter[] | null = null;
    ctx.publish({ status: 'loading' } satisfies WaterData);

    const refresh = async () => {
      try {
        // Checked on every refresh: the connection can be set up while the module runs.
        if (!ctx.homeAssistant.configured) {
          ctx.publish({
            status: 'error',
            message: 'Home Assistant isn’t set up. Add its URL and token in Settings → General.',
          } satisfies WaterData);
          return;
        }
        const states = await ctx.homeAssistant.getStates();
        const meters = [
          meter(s(settings.houseName) || 'House', s(settings.houseFlow), s(settings.houseTotal), states),
          meter(s(settings.yardName) || 'Backyard', s(settings.yardFlow), s(settings.yardTotal), states),
        ].filter((m): m is WaterMeter => m !== null);
        last = meters;
        ctx.publish({ status: 'ok', meters } satisfies WaterData);
      } catch (err) {
        if (ctx.signal.aborted) return;
        const message = err instanceof Error ? err.message : String(err);
        ctx.log.warn('refresh failed:', message);
        if (last) ctx.publish({ status: 'ok', meters: last, error: message } satisfies WaterData);
        else ctx.publish({ status: 'error', message } satisfies WaterData);
      }
    };

    ctx.interval(refresh, settings.refreshSeconds * 1000, true);
  },
});
