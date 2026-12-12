/** One current outage from Outage Watch. */
export interface OutageRow {
  /** Outage Watch episode ID. */
  id: string;
  /** e.g. "Prospect", or a list of suburbs. */
  suburbs: string;
  customers: number;
  /** e.g. "To be investigated". */
  reason: string;
  planned: boolean;
  /** Epoch ms, or null if unknown. */
  startTime: number | null;
  /** Estimated restoration, epoch ms, or null if none given. */
  etaTime: number | null;
  /** Distance from home to the nearest edge of the outage, or null with no home set. */
  distanceKm: number | null;
  /** Within the home radius (and highlighted, if that's on). */
  near: boolean;
}

export type OutagesData =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | {
      status: 'ok';
      /** Outages shown by the settings (e.g. excluding planned ones), including any cut off the list. */
      count: number;
      customers: number;
      /** Nearest outage, or null with no home set or no outages. */
      nearestKm: number | null;
      /** Outages within the home radius. */
      nearCount: number;
      radiusKm: number;
      hasHome: boolean;
      items: OutageRow[];
      error?: string;
    };
