import type { SettingDefinition } from '../../shared/types.js';
import {
  defineModule,
  importanceSetting,
  numericState,
  type HaEntityState,
  type HaHistoryPoint,
} from '../../server/module-api.js';
import type { InternetData, InternetUsage } from './types.js';
import { billingCycle, dailyUsage, recentDayStarts, toBytes, weekday } from './usage.js';

interface InternetSettings {
  dataUsed: string;
  downloaded: string;
  uploaded: string;
  yearly: string;
  daysLeft: string;
  cycleLength: number;
  refreshSeconds: number;
  importance: number;
}

const ENTITY_ID = /^[a-z0-9_]+\.[a-z0-9_]+$/;
const DAYS = 7;
const PREFIX = 'sensor.nbn_14_yarcowie_av_ingle_farm_sa_';

const entitySetting = (id: keyof InternetSettings, name: string, suffix: string): SettingDefinition => ({
  id,
  category: 'Sensors',
  name,
  type: 'string',
  default: PREFIX + suffix,
  placeholder: 'sensor.internet_data_used',
});

type Reading = { value: number; unit: string | null } | { problem: string } | null;

function read(states: Map<string, HaEntityState>, entityId: string): Reading {
  if (!entityId) return null;
  const entity = states.get(entityId);
  if (!entity) return { problem: `${entityId} isn’t in Home Assistant` };
  return numericState(entity) ?? { problem: `${entityId} has no reading right now` };
}

/** The card's numbers from the sensors' states and the cycle total's daily use. */
export function usage(
  ids: Pick<InternetSettings, 'dataUsed' | 'downloaded' | 'uploaded' | 'yearly' | 'daysLeft'>,
  cycleLength: number,
  states: Map<string, HaEntityState>,
  days: InternetUsage['days'] | { problem: string },
): InternetUsage {
  const problems: string[] = [];
  const bytes = (id: string): number | null => {
    const r = read(states, id);
    if (!r) return null;
    if ('problem' in r) {
      problems.push(r.problem);
      return null;
    }
    const b = toBytes(r.value, r.unit);
    if (b === null) problems.push(`${id} is in ${r.unit}, which isn’t a data unit`);
    return b;
  };
  const cycle = bytes(ids.dataUsed);
  const left = read(states, ids.daysLeft);
  if (left && 'problem' in left) problems.push(left.problem);
  if (days && 'problem' in days) problems.push(`Couldn’t work out daily use: ${days.problem}`);
  return {
    cycle,
    downloaded: bytes(ids.downloaded),
    uploaded: bytes(ids.uploaded),
    year: bytes(ids.yearly),
    days: days && !('problem' in days) ? days : null,
    billing: left && 'value' in left ? billingCycle(left.value, cycleLength, cycle) : null,
    ...(problems.length ? { problem: problems.join('; ') } : {}),
  };
}

export default defineModule<InternetSettings>({
  id: 'internet',
  name: 'Internet',
  description: 'Internet data used this billing cycle, today and this year, with a 7-day graph, from Home Assistant.',
  size: { w: 4, h: 3 },
  defaultImportance: 0.2,
  settings: [
    { id: 'refreshSeconds', name: 'Check every (seconds)', type: 'number', default: 60, min: 10, max: 3600 },
    entitySetting('dataUsed', 'Data used this cycle', 'data_used'),
    entitySetting('downloaded', 'Downloaded this cycle', 'downloaded'),
    entitySetting('uploaded', 'Uploaded this cycle', 'uploaded'),
    entitySetting('yearly', 'Used this year', 'network_data_usage_yearly'),
    entitySetting('daysLeft', 'Days left in billing cycle', 'billing_cycle_remaining'),
    {
      id: 'cycleLength',
      category: 'Sensors',
      name: 'Billing cycle length (days)',
      type: 'number',
      default: 30,
      min: 1,
      max: 366,
    },
    { ...importanceSetting('importance', 'Importance', 0.2), category: 'Importance' },
  ],

  validateSettings(settings) {
    for (const key of ['dataUsed', 'downloaded', 'uploaded', 'yearly', 'daysLeft'] as const) {
      const id = settings[key].trim();
      if (id && !ENTITY_ID.test(id)) return `"${id}" isn’t an entity ID like sensor.internet_data_used.`;
    }
    return null;
  },

  start(ctx) {
    const { settings } = ctx;
    const ids = {
      dataUsed: settings.dataUsed.trim(),
      downloaded: settings.downloaded.trim(),
      uploaded: settings.uploaded.trim(),
      yearly: settings.yearly.trim(),
      daysLeft: settings.daysLeft.trim(),
    };
    ctx.setImportance(settings.importance);

    /** The cycle total's changes over the last week, fetched at start and again after midnight. */
    let week: { today: number; starts: number[]; timeZone: string; points: HaHistoryPoint[] } | null = null;
    let historyError = 'not loaded yet';
    let last: Extract<InternetData, { status: 'ok' }> | null = null;
    ctx.publish({ status: 'loading' } satisfies InternetData);

    const loadWeek = async (now: number) => {
      if (!ids.dataUsed) return;
      try {
        const timeZone = week?.timeZone ?? (await ctx.homeAssistant.getTimeZone());
        const starts = recentDayStarts(now, timeZone, DAYS);
        if (week?.today === starts.at(-1)) return;
        week = null;
        // From the day before, so the first day has a baseline to count from.
        const from = recentDayStarts(starts[0]! - 1, timeZone, 1)[0]!;
        const history = await ctx.homeAssistant.getHistory([ids.dataUsed], new Date(from));
        week = { today: starts.at(-1)!, starts, timeZone, points: history.get(ids.dataUsed) ?? [] };
      } catch (err) {
        if (ctx.signal.aborted) return;
        historyError = err instanceof Error ? err.message : String(err);
        ctx.log.warn('history failed:', historyError);
      }
    };

    const refresh = async () => {
      try {
        if (!ctx.homeAssistant.configured) {
          ctx.publish({
            status: 'error',
            message: 'Home Assistant isn’t set up. Add its URL and token in Settings → General.',
          } satisfies InternetData);
          return;
        }
        const now = Date.now();
        await loadWeek(now);
        const states = await ctx.homeAssistant.getStates();
        if (ctx.signal.aborted) return;
        const w = week;
        let days: InternetUsage['days'] | { problem: string } = null;
        if (ids.dataUsed) {
          if (!w) days = { problem: historyError };
          else {
            // Extend the history with the live reading rather than fetching it again.
            const entity = states.get(ids.dataUsed);
            const lastPoint = w.points.at(-1);
            if (entity && lastPoint?.state !== entity.state) {
              const changed = Date.parse(entity.last_changed);
              w.points.push({ state: entity.state, at: Math.max(Number.isFinite(changed) ? changed : now, lastPoint?.at ?? 0) });
            }
            const unitAttr = entity?.attributes.unit_of_measurement;
            const scale = toBytes(1, typeof unitAttr === 'string' && unitAttr ? unitAttr : null) ?? 1;
            days = dailyUsage(w.points, w.starts).map((amount, i) => ({
              label: weekday(w.starts[i]!, w.timeZone),
              bytes: amount * scale,
            }));
          }
        }
        last = { status: 'ok', ...usage(ids, settings.cycleLength, states, days) };
        ctx.publish(last satisfies InternetData);
      } catch (err) {
        if (ctx.signal.aborted) return;
        const message = err instanceof Error ? err.message : String(err);
        ctx.log.warn('refresh failed:', message);
        if (last) ctx.publish({ ...last, error: message } satisfies InternetData);
        else ctx.publish({ status: 'error', message } satisfies InternetData);
      }
    };

    ctx.interval(refresh, settings.refreshSeconds * 1000, true);
  },
});
