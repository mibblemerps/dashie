import { defineModule, importanceSetting, type ModuleContext } from '../../server/module-api.js';
import { filterItems, mergePages, parseRows, type RawPage, type SortOrder, sortItems } from './feed.js';
import { type FeedIncident, findIncident, INCIDENTS_URL, isActive, parseIncidents } from './incidents.js';
import type { PagerData, PagerItem, PagerKind, PagerRow } from './types.js';

interface PagerSettings {
  sortOrder: string;
  adelaideOnly: boolean;
  includeSes: boolean;
  includeSaas: boolean;
  includeInfo: boolean;
  includeAircraft: boolean;
  showVehicles: boolean;
  showAircraft: boolean;
  showPaged: boolean;
  incidentStatus: boolean;
  keepActive: boolean;
  windowMinutes: number;
  maxShown: number;
  refreshSeconds: number;
  bigLevel: number;
  bigHighlights: boolean;
  bigRaisesImportance: boolean;
  bigRaisesAlert: boolean;
  importanceBig: number;
  importanceActive: number;
  importanceIdle: number;
}

export const FEED_URL = 'https://paging1.sacfs.org/live/ajax/update.php';

/** What `update.php?f=<unix seconds>` returns: every page since then, as HTML table rows. */
interface UpdateResponse {
  timestamp?: string | number;
  data?: string;
}

type Fetch = typeof fetch;

/** How often to check the CFS incidents feed. It changes every few minutes at most. */
const INCIDENTS_REFRESH_MS = 60_000;

/** How far back pages are kept (and first fetched) so long-running incidents can stay shown. */
const KEEP_ACTIVE_MS = 12 * 3_600_000;

export function createPagerModule(fetchImpl: Fetch = (...args) => fetch(...args)) {
  return defineModule<PagerSettings>({
    id: 'pager',
    name: 'Pager',
    description:
      'Live SA emergency pager messages (MFS/CFS, and optionally SES and SAAS) from the public SAGRN paging feed. Repeat pages for the same incident are merged into one row.',
    size: { w: 4, h: 5 },
    defaultImportance: 0.4,
    settings: [
      {
        id: 'sortOrder',
        name: 'Order',
        type: 'enum',
        default: 'level',
        options: [
          { value: 'level', label: 'Biggest first (alarm level)' },
          { value: 'latest', label: 'Latest first' },
        ],
      },
      {
        id: 'adelaideOnly',
        name: 'Only incidents inside Adelaide',
        type: 'bool',
        default: false,
        hint: 'Uses the Adelaide street directory map reference in each page. Pages without one (like info messages) are hidden.',
      },
      { id: 'windowMinutes', name: 'Show pages from the last (minutes)', type: 'number', default: 60, min: 10, max: 1440 },
      { id: 'maxShown', name: 'Maximum rows shown', type: 'number', default: 10, min: 1, max: 50 },
      { id: 'refreshSeconds', name: 'Check every (seconds)', type: 'number', default: 30, min: 15, max: 600 },
      {
        id: 'showVehicles',
        category: 'Pages',
        name: 'Show vehicles sent',
        type: 'bool',
        default: true,
        hint: 'The appliance codes in each page, e.g. SAL321 or SLSB34P_R.',
      },
      {
        id: 'showAircraft',
        category: 'Pages',
        name: 'Show aircraft sent',
        type: 'bool',
        default: true,
        hint: 'Bombers, Helitaks and other aircraft sent to a fire, matched to the incident by its suburb.',
      },
      {
        id: 'showPaged',
        category: 'Pages',
        name: 'Show who was paged',
        type: 'bool',
        default: false,
        hint: 'The brigades, stations and groups each page went to.',
      },
      {
        id: 'includeAircraft',
        category: 'Pages',
        name: 'Include other aircraft pages',
        type: 'bool',
        default: false,
        hint: 'Aircraft sent to a fire that isn’t in the list, and air ops notices (stand downs, relocations).',
      },
      { id: 'includeSes', category: 'Pages', name: 'Include SES incidents', type: 'bool', default: false },
      { id: 'includeSaas', category: 'Pages', name: 'Include SAAS ambulance pages', type: 'bool', default: false },
      {
        id: 'includeInfo',
        category: 'Pages',
        name: 'Include info and text pages',
        type: 'bool',
        default: false,
        hint: 'Messages that aren’t an incident, like “please acknowledge” or air ops notices.',
      },
      {
        id: 'incidentStatus',
        category: 'CFS incidents',
        name: 'Show live status from the CFS incidents feed',
        type: 'bool',
        default: true,
        hint: 'Going, Contained, Controlled or Safe, and how many resources are on scene now. MFS/CFS incidents only.',
      },
      {
        id: 'keepActive',
        category: 'CFS incidents',
        name: 'Keep incidents shown while they’re still going',
        type: 'bool',
        default: true,
        hint: 'Going or Contained incidents with resources still on scene stay in the list after their last page is older than the time window (up to 12 hours).',
      },
      {
        id: 'bigLevel',
        category: 'Big incidents',
        name: 'Big incident is alarm level',
        type: 'number',
        default: 2,
        min: 1,
        max: 5,
        hint: 'MFS/CFS incidents at this alarm level or higher count as big.',
      },
      { id: 'bigHighlights', category: 'Big incidents', name: 'Highlight big incidents', type: 'bool', default: true },
      {
        id: 'bigRaisesImportance',
        category: 'Big incidents',
        name: 'Raise importance for big incidents',
        type: 'bool',
        default: true,
      },
      {
        id: 'bigRaisesAlert',
        category: 'Big incidents',
        name: 'Raise an alert for big incidents',
        type: 'bool',
        default: false,
        hint: 'Shown in the Alerts module until the incident is older than the time window.',
      },
      { ...importanceSetting('importanceBig', 'Importance with a big incident', 0.7), category: 'Importance' },
      { ...importanceSetting('importanceActive', 'Importance with incidents', 0.4), category: 'Importance' },
      {
        ...importanceSetting('importanceIdle', 'Importance with nothing to show', 0.1, '0 hides the module when there’s nothing to show (unless pinned).'),
        category: 'Importance',
      },
    ],

    start(ctx) {
      const { settings } = ctx;
      const windowMs = settings.windowMinutes * 60_000;
      const order: SortOrder = settings.sortOrder === 'latest' ? 'latest' : 'level';
      const kinds = new Set<PagerKind>(['fire']);
      if (settings.includeSes) kinds.add('ses');
      if (settings.includeSaas) kinds.add('saas');
      if (settings.includeInfo) kinds.add('info');
      if (settings.includeAircraft) kinds.add('air');
      const isBig = (it: PagerItem) => it.kind === 'fire' && (it.level ?? 0) >= settings.bigLevel;

      const summary = [
        `Last ${formatWindow(settings.windowMinutes)}`,
        settings.adelaideOnly ? 'Adelaide' : 'SA',
        order === 'level' ? 'biggest first' : 'latest first',
      ].join(' · ');

      const keepActive = settings.incidentStatus && settings.keepActive;
      /** Pages are kept this long, so an incident that's still going has its pages when its last one ages out. */
      const keepMs = keepActive ? Math.max(windowMs, KEEP_ACTIVE_MS) : windowMs;

      const pages = new Map<string, RawPage>();
      /** Unix seconds to ask the feed for pages since. */
      let since = Math.floor((Date.now() - keepMs) / 1000);
      let loaded = false;
      let pagerError: string | undefined;
      /** The CFS incidents feed, as last read. */
      let incidents: FeedIncident[] = [];
      const alerts = createAlerts(ctx, settings.bigRaisesAlert, windowMs);

      let importance: number | null = null;
      const setImportance = (next: number) => {
        if (next === importance) return;
        importance = next;
        ctx.setImportance(next);
      };

      ctx.publish({ status: 'loading' } satisfies PagerData);

      const show = () => {
        const now = Date.now();
        for (const [key, page] of pages) if (now - page.time > keepMs) pages.delete(key);
        const statusOf = (it: PagerItem) => (settings.incidentStatus ? findIncident(incidents, it) : null);
        const visible = (it: PagerItem) => {
          if (now - it.time <= windowMs) return true;
          const status = keepActive ? statusOf(it) : null;
          return status !== null && isActive(status);
        };
        const merged = mergePages([...pages.values()]).filter(visible);
        const items = sortItems(filterItems(merged, { adelaideOnly: settings.adelaideOnly, kinds }), order);
        const big = items.filter(isBig);
        const rows: PagerRow[] = items
          .slice(0, settings.maxShown)
          .map((it) => ({ ...it, highlight: settings.bigHighlights && isBig(it), incident: statusOf(it) }));
        const error = pagerError;
        ctx.publish({
          status: 'ok',
          items: rows,
          total: items.length,
          summary,
          showVehicles: settings.showVehicles,
          showAircraft: settings.showAircraft,
          showPaged: settings.showPaged,
          ...(error ? { error } : {}),
        } satisfies PagerData);
        alerts.sync(big);
        setImportance(
          big.length > 0 && settings.bigRaisesImportance
            ? settings.importanceBig
            : items.length > 0
              ? settings.importanceActive
              : settings.importanceIdle,
        );
      };

      const refresh = async () => {
        try {
          const url = `${FEED_URL}?f=${since}`;
          const res = await fetchImpl(url, {
            signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(20_000)]),
            headers: { 'User-Agent': 'Dashie dashboard' },
          });
          if (!res.ok) throw new Error(`The paging feed returned HTTP ${res.status}`);
          const body = (await res.json()) as UpdateResponse;
          for (const page of parseRows(body.data ?? '')) pages.set(`${page.time}|${page.source}|${page.text}`, page);
          const next = Number(body.timestamp);
          if (Number.isFinite(next) && next > 0) since = next;
          loaded = true;
          pagerError = undefined;
          show();
        } catch (err) {
          if (ctx.signal.aborted) return;
          const message = err instanceof Error ? err.message : String(err);
          ctx.log.warn('refresh failed:', message);
          // Keep showing what we have, flagged as stale.
          pagerError = message;
          if (loaded) show();
          else ctx.publish({ status: 'error', message: `Couldn’t reach the paging feed: ${message}` } satisfies PagerData);
        }
      };

      // A failure here keeps the last statuses: the pages still work without them.
      const refreshIncidents = async () => {
        try {
          const res = await fetchImpl(INCIDENTS_URL, {
            signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(20_000)]),
            headers: { 'User-Agent': 'Dashie dashboard' },
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          // When the file is briefly unavailable the server answers 200 with an HTML page.
          const text = await res.text();
          let json: unknown;
          try {
            json = JSON.parse(text);
          } catch {
            throw new Error('the feed returned something other than JSON');
          }
          incidents = parseIncidents(json);
          if (loaded) show();
        } catch (err) {
          if (ctx.signal.aborted) return;
          ctx.log.warn('CFS incidents refresh failed:', err instanceof Error ? err.message : String(err));
        }
      };

      if (settings.incidentStatus) ctx.interval(refreshIncidents, INCIDENTS_REFRESH_MS, true);
      ctx.interval(refresh, settings.refreshSeconds * 1000, true);
    },
  });
}

/** Keeps one alert per big incident, raised again only when it changes. */
function createAlerts(ctx: ModuleContext<PagerSettings>, enabled: boolean, ttlMs: number) {
  const raised = new Map<string, string>();
  return {
    sync(big: PagerItem[]) {
      const active = new Map<string, PagerItem>(enabled ? big.map((it) => [it.id, it]) : []);
      for (const [id, it] of active) {
        const signature = `${it.level}|${it.title}|${it.location}|${it.detail}|${it.notes.join('|')}|${it.aircraft.join(',')}`;
        if (raised.get(id) === signature) continue;
        ctx.alerts.raise({
          id,
          icon: '🔥',
          name: [it.title, it.location].filter(Boolean).join(' · '),
          body: [
            `Alarm level ${it.level}`,
            it.detail,
            ...it.notes,
            it.aircraft.length ? `Aircraft: ${it.aircraft.join(', ')}` : '',
          ]
            .filter(Boolean)
            .join('. '),
          ttlMs,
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

function formatWindow(minutes: number): string {
  if (minutes % 60 === 0) return minutes === 60 ? 'hour' : `${minutes / 60} hours`;
  return `${minutes} min`;
}

export default createPagerModule();
