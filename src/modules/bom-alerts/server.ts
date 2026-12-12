import { defineBackgroundModule } from '../../server/module-api.js';
import {
  BOM_API,
  type BomWarning,
  encodeGeohash,
  isActive,
  parseLocationQuery,
  parseLocations,
  parseWarnings,
  pickLocation,
  warningBody,
  warningIcon,
} from './bom.js';

interface BomAlertsSettings {
  location: string;
  latitude: number | null;
  longitude: number | null;
  refreshMinutes: number;
}

/** Re-mark persistent alerts well inside the alert service's 60s lease. */
const LEASE_REFRESH_MS = 30_000;

export default defineBackgroundModule<BomAlertsSettings>({
  id: 'bom-alerts',
  name: 'BOM weather warnings',
  description:
    'Raises a persistent alert for every Bureau of Meteorology warning that covers your location, until the warning ends. Show them with the Alerts module.',
  settings: [
    {
      id: 'location',
      category: 'Location',
      name: 'Town, suburb or postcode',
      type: 'string',
      default: '',
      placeholder: 'e.g. Richmond VIC',
      hint: 'Looked up on BOM. Add the state to pick between places with the same name. Ignored if latitude and longitude are set.',
    },
    {
      id: 'latitude',
      category: 'Location',
      name: 'Latitude',
      type: 'number',
      default: null,
      min: -90,
      max: 90,
      step: 0.0001,
      hint: 'Optional. Decimal degrees, negative for south.',
    },
    {
      id: 'longitude',
      category: 'Location',
      name: 'Longitude',
      type: 'number',
      default: null,
      min: -180,
      max: 180,
      step: 0.0001,
      hint: 'Optional. Decimal degrees.',
    },
    { id: 'refreshMinutes', name: 'Check every (minutes)', type: 'number', default: 5, min: 1, max: 60 },
  ],
  start(ctx) {
    const { settings } = ctx;
    const hasCoords = settings.latitude !== null && settings.longitude !== null;
    const query = parseLocationQuery(settings.location);
    if (!hasCoords && query.search.length < 3) {
      clearAll();
      throw new Error('Set a location (at least 3 characters) or a latitude and longitude.');
    }

    let geohash = hasCoords ? encodeGeohash(settings.latitude!, settings.longitude!) : null;
    /** Warnings we've raised alerts for, by BOM warning ID. */
    const raised = new Map<string, { warning: BomWarning; signature: string }>();

    const getJson = async (path: string): Promise<unknown> => {
      const res = await fetch(`${BOM_API}${path}`, {
        signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(20_000)]),
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) throw new Error(`BOM returned HTTP ${res.status}`);
      return res.json();
    };

    const resolveGeohash = async (): Promise<string> => {
      if (geohash) return geohash;
      const results = parseLocations(await getJson(`/locations?search=${encodeURIComponent(query.search)}`));
      const match = pickLocation(results, query.search, query.state);
      if (!match) throw new Error(`BOM couldn't find "${settings.location.trim()}". Try a nearby town or a postcode.`);
      ctx.log.info(`watching warnings for ${match.name} ${match.state} ${match.postcode} (${match.geohash})`);
      geohash = match.geohash.slice(0, 6);
      return geohash;
    };

    const raise = (warning: BomWarning) => {
      ctx.alerts.raise({
        id: warning.id,
        icon: warningIcon(warning.type),
        name: warning.shortTitle,
        body: warningBody(warning),
        persistent: true,
      });
    };

    const refresh = async () => {
      let warnings: BomWarning[];
      try {
        const hash = await resolveGeohash();
        warnings = parseWarnings(await getJson(`/locations/${hash}/warnings`));
      } catch (err) {
        if (ctx.signal.aborted) return;
        const message = err instanceof Error ? err.message : String(err);
        ctx.log.warn('refresh failed:', message);
        // Existing alerts stay up (until their expiry) so a network blip doesn't hide a warning.
        ctx.setError(message);
        return;
      }
      ctx.setError(null);

      const now = Date.now();
      const active = new Map(warnings.filter((w) => isActive(w, now)).map((w) => [w.id, w]));
      for (const [id, warning] of active) {
        const signature = JSON.stringify([warning.title, warning.phase, warning.issueTime, warning.expiryTime]);
        const existing = raised.get(id);
        // Re-raising bumps the alert's time, so only do it when BOM has updated the warning.
        if (existing?.signature === signature && ctx.alerts.markPersistent(id)) continue;
        raise(warning);
        raised.set(id, { warning, signature });
      }
      for (const id of raised.keys()) {
        if (!active.has(id)) {
          ctx.alerts.clear(id);
          raised.delete(id);
        }
      }
      // Also clear leftovers from before a restart (e.g. a previous location).
      for (const alert of ctx.alerts.list()) {
        const localId = alert.id.slice(ctx.id.length + 1);
        if (alert.source === ctx.id && !active.has(localId)) ctx.alerts.clear(localId);
      }
    };

    const keepPersistent = () => {
      const now = Date.now();
      for (const [id, { warning }] of raised) {
        if (!isActive(warning, now)) {
          ctx.alerts.clear(id);
          raised.delete(id);
        } else if (!ctx.alerts.markPersistent(id)) {
          raise(warning);
        }
      }
    };

    ctx.interval(refresh, settings.refreshMinutes * 60_000, true);
    ctx.interval(keepPersistent, LEASE_REFRESH_MS);

    function clearAll() {
      for (const alert of ctx.alerts.list()) {
        if (alert.source === ctx.id) ctx.alerts.clear(alert.id.slice(ctx.id.length + 1));
      }
    }
  },
});
