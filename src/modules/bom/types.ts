export interface RadarFrame {
  url: string;
  /** Epoch ms (the frame's scan time). */
  time: number;
}

export interface RadarView {
  /** e.g. "Brisbane (Mt Stapylton)". */
  name: string;
  rangeKm: number;
  /** Map layers under and over the rain, as image URLs. */
  layersBelow: string[];
  layersAbove: string[];
  /** Oldest first. */
  frames: RadarFrame[];
  /** The location on the image (fractions of width and height), or null if it's off the image. */
  marker: { x: number; y: number } | null;
}

export type BomData =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | {
      status: 'ok';
      radar: RadarView | null;
      /** Rain near the location on the latest frame. */
      raining: boolean;
      /** Warnings in force for the location. */
      warnings: { icon: string; name: string }[];
      /** A problem with the latest refresh; what's shown may be stale. */
      error?: string;
    };
