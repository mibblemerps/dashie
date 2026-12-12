export type RivercamData =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | {
      status: 'ok';
      /** Latest camera frame, absolute URL. */
      imageUrl: string | null;
      /** When the frame was taken, epoch ms. */
      frameTime: number | null;
      /** Latest gauge height in metres, or null with no data. */
      levelM: number | null;
      /** When the gauge was read, epoch ms. */
      levelTime: number | null;
      /** Change in metres per hour; negative is falling. */
      trendPerHourM: number | null;
      /** Above the flood level setting. */
      flooding: boolean;
      floodLevelM: number;
      /** Highest peak of any recorded flood event, or null with none. */
      peakM: number | null;
      eventCount: number;
      /** Last 24 hours as [epoch ms, metres], oldest first. */
      readings: [number, number][];
      error?: string;
    };
