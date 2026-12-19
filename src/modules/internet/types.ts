/** One day on the 7-day chart. */
export interface InternetDay {
  /** Short weekday, e.g. "Mon". */
  label: string;
  /** Bytes used that local day. */
  bytes: number;
}

/** Every amount is in bytes; null means that sensor has no reading. */
export interface InternetUsage {
  cycle: number | null;
  downloaded: number | null;
  uploaded: number | null;
  year: number | null;
  /** Oldest first, today last. Null without history. */
  days: InternetDay[] | null;
  /** Billing cycle progress, or null without a days-left reading. */
  billing: {
    /** Day of the cycle we're on, 1-based. */
    day: number;
    length: number;
    daysLeft: number;
    /** Average bytes per day so far this cycle, or null without a cycle total. */
    perDay: number | null;
    /** Bytes the cycle will end on at this rate, or null without a cycle total. */
    projected: number | null;
  } | null;
  /** Why something is missing, shown on hover. */
  problem?: string;
}

export type InternetData =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | (InternetUsage & {
      status: 'ok';
      /** Set when the last refresh failed and this is older data. */
      error?: string;
    });
