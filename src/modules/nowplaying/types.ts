export interface NowPlayingTrack {
  /** Name of the device it's playing on, e.g. "PC". */
  device: string;
  title: string;
  artist: string;
  album: string;
  /** Absolute URL of the cover art, or empty if there is none. */
  artworkUrl: string;
  /** 0 when unknown. */
  durationMs: number;
  /** Position at `updatedAt`. */
  positionMs: number;
  playing: boolean;
  /** When the position was reported (ms since epoch). */
  updatedAt: number;
}

export type NowPlayingData =
  | { status: 'loading' }
  | { status: 'unconfigured' }
  | { status: 'error'; message: string }
  | {
      status: 'ok';
      /** Playing tracks first; empty when nothing is playing. */
      tracks: NowPlayingTrack[];
    };
