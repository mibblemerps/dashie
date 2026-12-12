/** One plug or estimated load, drawing power right now. */
export interface PowerDevice {
  name: string;
  room: string;
  w: number;
  /** An estimate (e.g. "House meter minus plugs") rather than a real plug. */
  untracked: boolean;
}

/** A billing group from the tracker, e.g. "Housemates". */
export interface PowerGroup {
  name: string;
  color: string;
  w: number;
  devices: PowerDevice[];
}

export interface PowerSource {
  name: string;
  color: string;
  w: number;
}

export interface PowerReading {
  /** Epoch ms of the reading. */
  at: number;
  /** Total house use, in watts. */
  house: number;
  /** Negative when solar export earns more than the house costs. */
  costPerHour: number;
  tariffName: string;
  /** Share of house use covered by solar, 0-1, or null with no solar source. */
  solarShare: number | null;
  sources: PowerSource[];
  /** Exported to the grid, in watts. */
  exportW: number;
  exportColor: string;
  groups: PowerGroup[];
}

export type PowerView = 'sankey' | 'list';

export type PowerData =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | (PowerReading & {
      status: 'ok';
      view: PowerView;
      /** Rows shown in the list view. */
      maxShown: number;
      /** Set when the last refresh failed and this is older data. */
      error?: string;
    });
