/** `air` is an aircraft dispatch that matched no incident, or an air ops notice. */
export type PagerKind = 'fire' | 'air' | 'ses' | 'saas' | 'info';

/** One incident (or message), merged from every page about it. */
export interface PagerItem {
  id: string;
  kind: PagerKind;
  /** MFS/CFS alarm level. */
  level: number | null;
  /** SAAS or SES priority (1 is most urgent). */
  priority: number | null;
  /** Incident type, e.g. "STRUCTURE FIRE", or the whole text of an info page. */
  title: string;
  location: string;
  detail: string;
  /** "Additional info" pages for the incident. */
  notes: string[];
  /** Brigades, stations and groups that were paged. */
  sources: string[];
  /** Appliance codes named in the pages, e.g. "SAL321", "SLSB34P_R". */
  vehicles: string[];
  /** Aircraft sent, e.g. "Bomber 580", "Helitak 516". */
  aircraft: string[];
  /** Inside the Adelaide street directory area. */
  adelaide: boolean;
  /** Latest page, epoch ms. */
  time: number;
  /** First page, epoch ms. */
  firstTime: number;
  /** MFS/CFS or SES incident number ("127", "S23"), for incidents. */
  inc: string | null;
}

/** An MFS/CFS incident's state in the CFS public incidents feed. */
export interface IncidentStatus {
  /** "Going", "Contained", "Controlled" or "Safe". */
  status: string;
  /** Ground resources committed right now. */
  ground: number;
  aircraft: number;
  /** Titles of any public warnings issued for it. */
  warnings: string[];
}

export interface PagerRow extends PagerItem {
  /** At or above the "big incident" level, with highlighting on. */
  highlight: boolean;
  /** From the CFS incidents feed, when it's turned on and lists this incident. */
  incident: IncidentStatus | null;
}

export type PagerData =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | {
      status: 'ok';
      items: PagerRow[];
      showVehicles: boolean;
      showAircraft: boolean;
      /** Show the brigades and stations each incident was paged to. */
      showPaged: boolean;
      /** Matching items, including any not shown. */
      total: number;
      /** e.g. "Last 60 min · Adelaide · biggest first". */
      summary: string;
      error?: string;
    };
