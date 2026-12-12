/** Colour of a row's value or its dot. */
export type Tone = 'good' | 'warn' | 'danger' | 'accent' | 'muted';

/** One label/value line on a card, e.g. "Plug   93 W". */
export interface RoomRow {
  label: string;
  /** null when Home Assistant has no reading; shown as a dash. */
  value: string | null;
  tone?: Tone;
  /** A small coloured dot before the value (lights, CO₂). */
  dot?: Tone;
  /** Plain text after the value, e.g. a light's brightness. */
  detail?: string;
  /** Draw the value as a pill (air con mode). */
  pill?: boolean;
  /** Epoch ms of the last change, shown as "· 26 min ago" (motion). */
  since?: number;
  /** Why the value is missing, shown on hover. */
  problem?: string;
}

export interface RoomCard {
  name: string;
  /** Headline temperature, e.g. "24.5°", or null for none. */
  temperature: string | null;
  rows: RoomRow[];
}

export type RoomsData =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | {
      status: 'ok';
      cards: RoomCard[];
      /** Set when the last refresh failed and this is older data. */
      error?: string;
    };
