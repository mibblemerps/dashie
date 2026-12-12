export interface WaterMeter {
  name: string;
  /** Flow right now, e.g. "1.2 L/min", or null with no reading. */
  flow: string | null;
  /** Water is running (flow above zero). */
  flowing: boolean;
  /** Running total, e.g. "1,525 L", or null with no reading. */
  total: string | null;
  /** Why a reading is missing, shown on hover. */
  problem?: string;
}

export type WaterData =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | {
      status: 'ok';
      meters: WaterMeter[];
      /** Set when the last refresh failed and this is older data. */
      error?: string;
    };
