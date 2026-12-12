import { defineModule, importanceSetting } from '../../server/module-api.js';
import { parsePower, type RawPower } from './feed.js';
import type { PowerData, PowerReading, PowerView } from './types.js';

interface PowerSettings {
  url: string;
  view: string;
  maxShown: number;
  showUntracked: boolean;
  refreshSeconds: number;
  importance: number;
}

export const DEFAULT_URL = 'http://10.1.32.135:8080';

type Fetch = typeof fetch;

export function createPowerModule(fetchImpl: Fetch = (...args) => fetch(...args)) {
  return defineModule<PowerSettings>({
    id: 'power',
    name: 'Power usage',
    description:
      'Live house power use from the Power Cost Tracker, as a flow chart from grid and solar to each device, or a list of the biggest users.',
    size: { w: 4, h: 3 },
    defaultImportance: 0.3,
    settings: [
      {
        id: 'view',
        name: 'Show as',
        type: 'enum',
        default: 'sankey',
        options: [
          { value: 'sankey', label: 'Flow chart (sankey)' },
          { value: 'list', label: 'List, biggest users first' },
        ],
      },
      { id: 'maxShown', name: 'Maximum devices in the list', type: 'number', default: 8, min: 1, max: 30 },
      {
        id: 'showUntracked',
        name: 'Include estimated loads',
        type: 'bool',
        default: true,
        hint: 'Power the tracker works out from the house meter rather than a plug, e.g. "Untracked" and the evap estimate.',
      },
      {
        id: 'url',
        category: 'Source',
        name: 'Power Cost Tracker address',
        type: 'string',
        default: DEFAULT_URL,
        placeholder: DEFAULT_URL,
      },
      {
        id: 'refreshSeconds',
        category: 'Source',
        name: 'Check every (seconds)',
        type: 'number',
        default: 10,
        min: 5,
        max: 300,
      },
      { ...importanceSetting('importance', 'Importance', 0.3), category: 'Importance' },
    ],

    validateSettings(settings) {
      try {
        const u = new URL(settings.url);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'The address must start with http:// or https://.';
      } catch {
        return 'Enter the tracker address, e.g. ' + DEFAULT_URL;
      }
      return null;
    },

    start(ctx) {
      const { settings } = ctx;
      const view: PowerView = settings.view === 'list' ? 'list' : 'sankey';
      const endpoint = new URL('api/power', settings.url.replace(/\/*$/, '/')).toString();
      ctx.setImportance(settings.importance);

      let last: PowerReading | null = null;
      ctx.publish({ status: 'loading' } satisfies PowerData);

      const show = (reading: PowerReading, error?: string) =>
        ctx.publish({
          status: 'ok',
          ...reading,
          view,
          maxShown: settings.maxShown,
          ...(error ? { error } : {}),
        } satisfies PowerData);

      const refresh = async () => {
        try {
          const res = await fetchImpl(endpoint, {
            signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(10_000)]),
            headers: { Accept: 'application/json' },
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          last = parsePower((await res.json()) as RawPower, settings.showUntracked);
          show(last);
        } catch (err) {
          if (ctx.signal.aborted) return;
          const message = err instanceof Error ? err.message : String(err);
          ctx.log.warn('refresh failed:', message);
          if (last) show(last, message);
          else ctx.publish({ status: 'error', message: `Couldn’t reach the power tracker: ${message}` } satisfies PowerData);
        }
      };

      ctx.interval(refresh, settings.refreshSeconds * 1000, true);
    },
  });
}

export default createPowerModule();
