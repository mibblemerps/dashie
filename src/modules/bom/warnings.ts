// BOM weather warnings: which warning areas contain the location, which warnings are
// in force there, and keeping a persistent alert up for each one until it ends.

import { join } from 'node:path';
import type { ModuleContext } from '../../server/module-api.js';
import { AREA_LAYERS, type Area, areasContaining, WARNINGS_DIR, warningBody, warningIcon } from './bom.js';
import { type CapAlert, type CapInfo, matchAlert, parseCap } from './cap.js';
import { CACHE_MS, getSpatialFile, type OpenSource, readJson, withLazySource, writeJson } from './source.js';

/** Re-mark persistent alerts well inside the alert service's 60s lease. */
export const LEASE_REFRESH_MS = 30_000;

export interface Point {
  lat: number;
  lon: number;
  /** For logs and messages, e.g. "Brisbane QLD". */
  label: string;
  /** Identifies the location setting, for caches. */
  key: string;
}

export interface ActiveWarning {
  info: CapInfo;
  /** Which of our areas it covers. */
  codes: string[];
  /** Changes when BOM reissues the warning. */
  signature: string;
}

interface AreaCache {
  key: string;
  computedAt: number;
  location: string;
  areas: Area[];
}

type WarningsContext = Pick<ModuleContext, 'id' | 'cacheDir' | 'signal' | 'alerts' | 'log'>;

export function createWarnings(ctx: WarningsContext, openSource: OpenSource) {
  const cachePath = join(ctx.cacheDir, 'areas.json');

  /** Finds the warning areas containing the point: from the cache, or from BOM's boundaries. */
  const resolveAreas = async (point: Point): Promise<Set<string>> => {
    const cached = await readJson<AreaCache>(cachePath);
    if (cached?.key === point.key && Date.now() - cached.computedAt < CACHE_MS) {
      return new Set(cached.areas.map((a) => a.code));
    }
    const found = await withLazySource(
      openSource,
      ctx.signal,
      async (getSource) => {
        const areas: Area[] = [];
        for (const layer of AREA_LAYERS) {
          const shp = await getSpatialFile(`${layer}.shp`, ctx.cacheDir, getSource, ctx.log);
          const dbf = await getSpatialFile(`${layer}.dbf`, ctx.cacheDir, getSource, ctx.log);
          areas.push(...areasContaining(shp, dbf, point.lon, point.lat));
        }
        return areas;
      },
      () => ctx.log.info("downloading BOM's warning-area boundaries (~90 MB, kept for 30 days)"),
    );
    if (found.length === 0) throw new Error(`${point.label} isn't inside any BOM warning area. Is it in Australia?`);
    ctx.log.info(`watching ${found.map((a) => `${a.name} (${a.code})`).join(', ')}`);
    const cache: AreaCache = { key: point.key, computedAt: Date.now(), location: point.label, areas: found };
    await writeJson(cachePath, cache, ctx.log);
    return new Set(found.map((a) => a.code));
  };

  let areas: { key: string; promise: Promise<Set<string>> } | null = null;
  const loadAreas = (point: Point) => {
    if (areas?.key !== point.key) {
      const promise = resolveAreas(point).catch((err: unknown) => {
        areas = null; // retry next time
        throw err;
      });
      areas = { key: point.key, promise };
    }
    return areas.promise;
  };

  /** Parsed CAP files by name, re-downloaded only when their size or timestamp changes. */
  const files = new Map<string, { stamp: string; alert: CapAlert | null }>();

  const fetchCap = async () => {
    const source = await openSource(ctx.signal);
    try {
      const listing = (await source.list(WARNINGS_DIR)).filter((f) => f.name.endsWith('.cap.xml'));
      const seen = new Set<string>();
      for (const file of listing) {
        seen.add(file.name);
        const stamp = `${file.size}:${file.modified}`;
        if (files.get(file.name)?.stamp === stamp) continue;
        const body = await source.get(`${WARNINGS_DIR}/${file.name}`);
        let alert: CapAlert | null = null;
        try {
          alert = parseCap(body.toString('utf8'));
        } catch (err) {
          ctx.log.warn(`couldn't read ${file.name}:`, err instanceof Error ? err.message : err);
        }
        files.set(file.name, { stamp, alert });
      }
      for (const name of files.keys()) if (!seen.has(name)) files.delete(name);
    } finally {
      source.close();
    }
  };

  /** Warnings we've raised alerts for, by product ID (e.g. IDQ21013). */
  const raised = new Map<string, ActiveWarning>();

  const raise = (id: string, w: ActiveWarning) => {
    ctx.alerts.raise({
      id,
      icon: warningIcon(w.info, w.codes),
      name: w.info.headline || w.info.event || 'Weather warning',
      body: warningBody(w.info, w.codes),
      persistent: true,
    });
  };

  const sync = (ours: Set<string>) => {
    const now = Date.now();
    const active = new Map<string, ActiveWarning>();
    for (const [name, { alert }] of files) {
      const info = alert && matchAlert(alert, ours, now);
      if (!info) continue;
      active.set(name.replace(/\.cap\.xml$/, ''), {
        info,
        codes: info.areaCodes.filter((c) => ours.has(c)),
        signature: `${alert.identifier}|${info.headline}`,
      });
    }
    for (const [id, warning] of active) {
      // Re-raising bumps the alert's time, so only do it when BOM has reissued the warning.
      if (raised.get(id)?.signature === warning.signature && ctx.alerts.markPersistent(id)) continue;
      raise(id, warning);
      raised.set(id, warning);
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

  return {
    /** Checks BOM for warnings and updates the alerts. Existing alerts stay up if this throws. */
    async refresh(point: Point): Promise<void> {
      const ours = await loadAreas(point);
      await fetchCap();
      sync(ours);
    },

    /** Renews the persistent leases and drops warnings past their expiry. Call every LEASE_REFRESH_MS. */
    keepPersistent(): void {
      const now = Date.now();
      for (const [id, warning] of raised) {
        if (warning.info.expires !== null && warning.info.expires <= now) {
          ctx.alerts.clear(id);
          raised.delete(id);
        } else if (!ctx.alerts.markPersistent(id)) {
          raise(id, warning);
        }
      }
    },

    /** Warnings currently in force for the location. */
    active(): ActiveWarning[] {
      return [...raised.values()];
    },

    clearAll(): void {
      for (const alert of ctx.alerts.list()) {
        if (alert.source === ctx.id) ctx.alerts.clear(alert.id.slice(ctx.id.length + 1));
      }
      raised.clear();
    },
  };
}
