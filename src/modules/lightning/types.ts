/**
 * Everything is in view units: the map's view square is 0-1000 across in both
 * directions, centred on the location. Tiles and strikes can fall outside it,
 * which is drawn when the cell isn't square.
 */
export interface LightningMap {
  tiles: { url: string; left: number; top: number; size: number }[];
  /** Draw the (light) tiles inverted. */
  dark: boolean;
  attribution: string;
}

export interface LightningStrikeView {
  x: number;
  y: number;
  /** Epoch ms. */
  time: number;
}

export type LightningData =
  | { status: 'loading' }
  | {
      status: 'ok';
      /** Null until the tiles have loaded. */
      map: LightningMap | null;
      /** Connected to Blitzortung's live feed. */
      connected: boolean;
      /** Radii around the centre, in view units. */
      nearbyRadius: number;
      alertRadius: number;
      nearbyKm: number;
      /** Strikes are shown for this long. */
      historyMinutes: number;
      /** Oldest first. */
      strikes: LightningStrikeView[];
      /** Strikes within the nearby radius, in the last `historyMinutes`. */
      nearbyCount: number;
      /** The closest strike in the last `historyMinutes`, within about 3 map radii. */
      nearest: { km: number; direction: string; time: number } | null;
      /** A problem loading the map; what's shown may be incomplete. */
      error?: string;
    };
