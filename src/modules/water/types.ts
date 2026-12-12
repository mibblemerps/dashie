export interface WaterMeter {
  name: string;
  /** Flow right now, e.g. "1.2 L/min", or null with no reading. */
  flow: string | null;
  /** Water is running (flow above zero). */
  flowing: boolean;
  /** Used since local midnight, e.g. "123 L", or null when it can't be worked out. */
  today: string | null;
  /** Amount used in each local hour today (24 entries), or null without a total sensor or history. */
  hourly: number[] | null;
  /** The meter's unit, e.g. "L", for the chart's tooltips. */
  unit: string;
  /** Why a reading is missing, shown on hover. */
  problem?: string;
}

export type WaterData =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | {
      status: 'ok';
      meters: WaterMeter[];
      /** The local hour now (0-23), highlighted on the chart; later hours haven't happened yet. */
      currentHour: number;
      /** Set when the last refresh failed and this is older data. */
      error?: string;
    };
