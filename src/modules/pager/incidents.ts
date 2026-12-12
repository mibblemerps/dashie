// Parsing for the CFS public incidents feed (what the CFS website's incident map uses). Pure functions, no I/O.
import type { IncidentStatus, PagerItem } from './types.js';

export const INCIDENTS_URL = 'https://data.eso.sa.gov.au/feeds/prod/cfs_current_incidents.json';

/** One entry in the feed, as far as we use it. */
interface RawIncident {
  /** "F2612120127": F, then the yymmdd it was reported, then the incident number. */
  id?: string;
  location?: { name?: string };
  incident?: { status?: string };
  resources?: { ground?: number | string; aircraft?: number | string };
  messages?: { title?: string; is_warning?: boolean }[];
}

export interface FeedIncident {
  /** Incident number without leading zeros, as in the pages. */
  inc: string;
  /** Upper case, e.g. "WINGFIELD". */
  suburb: string;
  status: IncidentStatus;
}

/** Reads the feed. Entries that don't look like an incident are skipped. */
export function parseIncidents(json: unknown): FeedIncident[] {
  if (!Array.isArray(json)) return [];
  const out: FeedIncident[] = [];
  for (const raw of json as RawIncident[]) {
    const m = /^F\d{6}0*(\d+)$/.exec(raw?.id ?? '');
    const status = raw?.incident?.status?.trim();
    const suburb = raw?.location?.name?.trim().toUpperCase().replace(/\s+/g, ' ');
    if (!m || !status || !suburb) continue;
    out.push({
      inc: m[1]!,
      suburb,
      status: {
        status,
        ground: count(raw.resources?.ground),
        aircraft: count(raw.resources?.aircraft),
        warnings: (raw.messages ?? []).filter((msg) => msg?.is_warning && msg.title).map((msg) => msg.title!.trim()),
      },
    });
  }
  return out;
}

/**
 * The feed entry for an MFS/CFS incident. Matched on incident number and suburb rather than date:
 * numbers restart daily, and a re-page of yesterday's incident carries today's date.
 */
export function findIncident(feed: FeedIncident[], item: PagerItem): IncidentStatus | null {
  if (item.kind !== 'fire' || !item.inc) return null;
  const location = ` ${item.location.toUpperCase().replace(/\s+/g, ' ')} `;
  return feed.find((f) => f.inc === item.inc && location.includes(` ${f.suburb} `))?.status ?? null;
}

/**
 * Still being fought: Going or Contained, with resources still on it. Controlled and Safe incidents
 * are winding down, and an incident is often left Going after its last crew has left.
 */
export function isActive(status: IncidentStatus): boolean {
  return /^(going|contained)$/i.test(status.status) && status.ground + status.aircraft > 0;
}

function count(v: number | string | undefined): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}
