import type { SettingDefinition } from '../../shared/types.js';
import {
  defineModule,
  importanceSetting,
  numericState,
  type HaEntityState,
  type HaHistoryPoint,
} from '../../server/module-api.js';
import type { WaterData, WaterMeter } from './types.js';
import { hourlyUsage, localHour, startOfDay } from './usage.js';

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

/** Today's use for a meter: hourly amounts, or why there are none. */
export type Usage = { hourly: number[] } | { problem: string };

/** One meter's card, or null when neither entity is set. */
export function meter(
  name: string,
  flowId: string,
  totalId: string,
  states: Map<string, HaEntityState>,
  usage: Usage | null,
): WaterMeter | null {
  if (!flowId && !totalId) return null;
  const flow = flowId ? read(states, flowId) : null;
  const problems = flow && 'problem' in flow ? [flow.problem] : [];
  let hourly: number[] | null = null;
  if (totalId && usage) {
    if ('problem' in usage) problems.push(`Couldn’t work out today’s use: ${usage.problem}`);
    else hourly = usage.hourly;
  }
  const unitAttr = totalId ? states.get(totalId)?.attributes.unit_of_measurement : undefined;
  const unit = typeof unitAttr === 'string' && unitAttr ? unitAttr : 'L';
  return {
    name,
    flow: flow && 'text' in flow ? flow.text : null,
    flowing: !!flow && 'value' in flow && flow.value > FLOWING_MIN,
    today: hourly ? `${formatNumber(hourly.reduce((a, b) => a + b, 0))} ${unit}` : null,
    hourly,
    unit,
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
  description: 'Water used today, with an hourly graph, and water flowing now, from Home Assistant water meters.',
  size: { w: 4, h: 3 },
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
    const meters = [
      { name: s(settings.houseName) || 'House', flowId: s(settings.houseFlow), totalId: s(settings.houseTotal) },
      { name: s(settings.yardName) || 'Backyard', flowId: s(settings.yardFlow), totalId: s(settings.yardTotal) },
    ];
    const totalIds = meters.map((m) => m.totalId).filter(Boolean);
    ctx.setImportance(settings.importance);

    /** Today's state changes for each total sensor, fetched at start and again after midnight. */
    let day: { start: number; timeZone: string; points: Map<string, HaHistoryPoint[]> } | null = null;
    let historyError = 'not loaded yet';
    let last: Extract<WaterData, { status: 'ok' }> | null = null;
    ctx.publish({ status: 'loading' } satisfies WaterData);

    /** Makes sure `day` covers today, fetching history after a restart or midnight. */
    const loadDay = async (now: number) => {
      if (totalIds.length === 0) return;
      try {
        const timeZone = day?.timeZone ?? (await ctx.homeAssistant.getTimeZone());
        const start = startOfDay(now, timeZone);
        if (day?.start === start) return;
        day = null;
        const points = await ctx.homeAssistant.getHistory(totalIds, new Date(start));
        day = { start, timeZone, points };
      } catch (err) {
        if (ctx.signal.aborted) return;
        historyError = err instanceof Error ? err.message : String(err);
        ctx.log.warn('history failed:', historyError);
      }
    };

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
        const now = Date.now();
        await loadDay(now);
        const states = await ctx.homeAssistant.getStates();
        if (ctx.signal.aborted) return;
        const today = day;
        if (today) {
          // Extend today's history with the live reading rather than fetching it again.
          for (const id of totalIds) {
            const entity = states.get(id);
            const points = today.points.get(id);
            if (!entity || !points) continue;
            const lastPoint = points.at(-1);
            if (lastPoint?.state === entity.state) continue;
            const changed = Date.parse(entity.last_changed);
            const at = Math.max(Number.isFinite(changed) ? changed : now, lastPoint?.at ?? 0);
            points.push({ state: entity.state, at });
          }
        }
        const usageFor = (totalId: string): Usage | null => {
          if (!totalId) return null;
          if (!today) return { problem: historyError };
          return { hourly: hourlyUsage(today.points.get(totalId) ?? [], today.start, today.timeZone) };
        };
        last = {
          status: 'ok',
          meters: meters
            .map((m) => meter(m.name, m.flowId, m.totalId, states, usageFor(m.totalId)))
            .filter((m): m is WaterMeter => m !== null),
          currentHour: today ? localHour(now, today.timeZone) : new Date(now).getHours(),
        };
        ctx.publish(last satisfies WaterData);
      } catch (err) {
        if (ctx.signal.aborted) return;
        const message = err instanceof Error ? err.message : String(err);
        ctx.log.warn('refresh failed:', message);
        if (last) ctx.publish({ ...last, error: message } satisfies WaterData);
        else ctx.publish({ status: 'error', message } satisfies WaterData);
      }
    };

    ctx.interval(refresh, settings.refreshSeconds * 1000, true);
  },
});
