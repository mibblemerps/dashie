import { defineModule, importanceSetting, type ModuleContext } from '../../server/module-api.js';
import { distanceKm, type LatLng, type LiveResponse, type Outage, parseLive, type SortOrder, sortRows } from './feed.js';
import type { OutageRow, OutagesData } from './types.js';

interface OutageSettings {
  latitude: number | null;
  longitude: number | null;
  radiusKm: number;
  sortOrder: string;
  includePlanned: boolean;
  maxShown: number;
  refreshSeconds: number;
  nearHighlights: boolean;
  nearRaisesImportance: boolean;
  nearRaisesAlert: boolean;
  importanceNear: number;
  importanceActive: number;
  importanceIdle: number;
}

export const FEED_URL = 'https://outage.justlexx.com/api/live';

type Fetch = typeof fetch;

export function createOutagesModule(fetchImpl: Fetch = (...args) => fetch(...args)) {
  return defineModule<OutageSettings>({
    id: 'outages',
    name: 'Power outages',
    description:
      'Current SA Power Networks outages from Outage Watch, nearest to home first. Can raise importance or an alert when one is close by.',
    size: { w: 4, h: 3 },
    defaultImportance: 0.25,
    settings: [
      {
        id: 'latitude',
        category: 'Home',
        name: 'Latitude',
        type: 'number',
        default: null,
        min: -90,
        max: 90,
        step: 0.0001,
        hint: 'Decimal degrees, negative for south. Leave both blank to skip distances.',
      },
      {
        id: 'longitude',
        category: 'Home',
        name: 'Longitude',
        type: 'number',
        default: null,
        min: -180,
        max: 180,
        step: 0.0001,
        hint: 'Decimal degrees.',
      },
      {
        id: 'radiusKm',
        category: 'Home',
        name: 'Home radius (km)',
        type: 'number',
        default: 5,
        min: 0.5,
        max: 100,
        step: 0.5,
        hint: 'Outages closer than this count as near home.',
      },
      {
        id: 'sortOrder',
        name: 'Order',
        type: 'enum',
        default: 'nearest',
        options: [
          { value: 'nearest', label: 'Nearest first' },
          { value: 'customers', label: 'Most customers first' },
        ],
      },
      { id: 'includePlanned', name: 'Include planned outages', type: 'bool', default: false },
      { id: 'maxShown', name: 'Maximum rows shown', type: 'number', default: 5, min: 1, max: 30 },
      {
        id: 'refreshSeconds',
        name: 'Check every (seconds)',
        type: 'number',
        default: 60,
        min: 30,
        max: 900,
        hint: 'Outage Watch updates about once a minute.',
      },
      { id: 'nearHighlights', category: 'Near home', name: 'Highlight outages near home', type: 'bool', default: true },
      {
        id: 'nearRaisesImportance',
        category: 'Near home',
        name: 'Raise importance for outages near home',
        type: 'bool',
        default: true,
      },
      {
        id: 'nearRaisesAlert',
        category: 'Near home',
        name: 'Raise an alert for outages near home',
        type: 'bool',
        default: false,
        hint: 'Shown in the Alerts module until the power is back on.',
      },
      { ...importanceSetting('importanceNear', 'Importance with an outage near home', 0.7), category: 'Importance' },
      { ...importanceSetting('importanceActive', 'Importance with outages elsewhere', 0.25), category: 'Importance' },
      {
        ...importanceSetting('importanceIdle', 'Importance with no outages', 0.1, '0 hides the module when there are no outages (unless pinned).'),
        category: 'Importance',
      },
    ],

    validateSettings(settings) {
      if ((settings.latitude === null) !== (settings.longitude === null)) {
        return 'Set both latitude and longitude, or leave both blank.';
      }
      return null;
    },

    start(ctx) {
      const { settings } = ctx;
      const home: LatLng | null =
        settings.latitude !== null && settings.longitude !== null ? { lat: settings.latitude, lng: settings.longitude } : null;
      const order: SortOrder = settings.sortOrder === 'customers' ? 'customers' : 'nearest';
      const alerts = createAlerts(ctx, settings.nearRaisesAlert && home !== null);

      let importance: number | null = null;
      const setImportance = (next: number) => {
        if (next === importance) return;
        importance = next;
        ctx.setImportance(next);
      };

      let last: Outage[] | null = null;
      ctx.publish({ status: 'loading' } satisfies OutagesData);

      const show = (outages: Outage[], error?: string) => {
        const rows: OutageRow[] = outages
          .filter((o) => settings.includePlanned || !o.planned)
          .map(({ shape, ...o }) => {
            const distance = home ? distanceKm(home, { shape }) : null;
            return { ...o, distanceKm: distance, near: distance !== null && distance <= settings.radiusKm };
          });
        const sorted = sortRows(rows, order);
        const near = sorted.filter((r) => r.near);
        const distances = rows.map((r) => r.distanceKm).filter((d): d is number => d !== null);
        ctx.publish({
          status: 'ok',
          count: rows.length,
          customers: rows.reduce((sum, r) => sum + r.customers, 0),
          nearestKm: distances.length ? Math.min(...distances) : null,
          nearCount: near.length,
          radiusKm: settings.radiusKm,
          hasHome: home !== null,
          items: sorted.slice(0, settings.maxShown).map((r) => ({ ...r, near: r.near && settings.nearHighlights })),
          ...(error ? { error } : {}),
        } satisfies OutagesData);
        alerts.sync(near);
        setImportance(
          near.length > 0 && settings.nearRaisesImportance
            ? settings.importanceNear
            : rows.length > 0
              ? settings.importanceActive
              : settings.importanceIdle,
        );
      };

      const refresh = async () => {
        try {
          const res = await fetchImpl(FEED_URL, {
            signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(20_000)]),
            headers: { 'User-Agent': 'Dashie dashboard', Accept: 'application/json' },
          });
          if (!res.ok) throw new Error(`Outage Watch returned HTTP ${res.status}`);
          last = parseLive((await res.json()) as LiveResponse);
          show(last);
        } catch (err) {
          if (ctx.signal.aborted) return;
          const message = err instanceof Error ? err.message : String(err);
          ctx.log.warn('refresh failed:', message);
          // Keep showing what we have, flagged as stale.
          if (last) show(last, message);
          else ctx.publish({ status: 'error', message: `Couldn’t reach Outage Watch: ${message}` } satisfies OutagesData);
        }
      };

      ctx.interval(refresh, settings.refreshSeconds * 1000, true);
    },
  });
}

/** Outages near home can last days, so alerts live until the outage ends rather than timing out. */
const ALERT_TTL_MS = 7 * 24 * 60 * 60_000;

/** Keeps one alert per outage near home, raised again only when it changes. */
function createAlerts(ctx: ModuleContext<OutageSettings>, enabled: boolean) {
  const raised = new Map<string, string>();
  return {
    sync(near: OutageRow[]) {
      const active = new Map<string, OutageRow>(enabled ? near.map((r) => [r.id, r]) : []);
      for (const [id, r] of active) {
        const signature = `${r.customers}|${r.etaTime}|${r.reason}|${r.suburbs}`;
        if (raised.get(id) === signature) continue;
        ctx.alerts.raise({
          id,
          icon: '🔌',
          name: `Power outage · ${r.suburbs}`,
          body: [
            `${r.customers} ${r.customers === 1 ? 'customer' : 'customers'} off`,
            r.distanceKm !== null ? `${formatKm(r.distanceKm)} from home` : '',
            r.etaTime !== null ? `estimated back on ${formatTime(r.etaTime)}` : '',
            r.reason,
          ]
            .filter(Boolean)
            .join('. '),
          ttlMs: ALERT_TTL_MS,
        });
        raised.set(id, signature);
      }
      for (const id of raised.keys()) {
        if (!active.has(id)) {
          ctx.alerts.clear(id);
          raised.delete(id);
        }
      }
      // Also clear leftovers from before a restart (e.g. alerts were just turned off).
      for (const alert of ctx.alerts.list()) {
        const localId = alert.id.slice(ctx.id.length + 1);
        if (alert.source === ctx.id && !active.has(localId)) ctx.alerts.clear(localId);
      }
    },
  };
}

function formatKm(km: number): string {
  return km < 10 ? `${km.toFixed(1)} km` : `${Math.round(km)} km`;
}

function formatTime(epochMs: number): string {
  return new Date(epochMs).toLocaleString('en-AU', {
    timeZone: 'Australia/Adelaide',
    hour: 'numeric',
    minute: '2-digit',
    weekday: 'short',
  });
}

export default createOutagesModule();
