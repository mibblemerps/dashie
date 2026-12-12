// Parsing for the CFS public incidents feed (what the CFS website's incident map uses). Pure functions, no I/O.
import type { IncidentStatus } from './types.js';

export const INCIDENTS_URL = 'https://data.eso.sa.gov.au/feeds/prod/cfs_current_incidents.json';

/** One entry in the feed, as far as we use it. */
interface RawIncident {
  /** "F2612120127": F, then yymmdd, then the incident number. */
  id?: string;
  incident?: { status?: string };
  resources?: { ground?: number | string; aircraft?: number | string };
  messages?: { title?: string; is_warning?: boolean }[];
}

/**
 * Turns the feed into a map from pager item id ("fire-127-12/12/26") to the incident's status.
 * Entries that don't look like an incident are skipped.
 */
export function parseIncidents(json: unknown): Map<string, IncidentStatus> {
  const out = new Map<string, IncidentStatus>();
  if (!Array.isArray(json)) return out;
  for (const raw of json as RawIncident[]) {
    const m = /^F(\d\d)(\d\d)(\d\d)0*(\d+)$/.exec(raw?.id ?? '');
    const status = raw?.incident?.status?.trim();
    if (!m || !status) continue;
    const [, yy, mm, dd, inc] = m;
    out.set(fireItemId(inc!, `${dd}/${mm}/${yy}`), {
      status,
      ground: count(raw.resources?.ground),
      aircraft: count(raw.resources?.aircraft),
      warnings: (raw.messages ?? []).filter((msg) => msg?.is_warning && msg.title).map((msg) => msg.title!.trim()),
    });
  }
  return out;
}

/** The id mergePages gives an MFS/CFS incident. */
export function fireItemId(inc: string, date: string): string {
  return `fire-${inc}-${date}`;
}

/** Still being fought: Going or Contained. Controlled and Safe incidents are winding down. */
export function isActive(status: IncidentStatus): boolean {
  return /^(going|contained)$/i.test(status.status);
}

function count(v: number | string | undefined): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}
