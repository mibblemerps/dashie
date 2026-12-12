export interface ClockData {
  use24Hour: boolean;
  showSeconds: boolean;
  showDate: boolean;
  /** IANA timezone, or null for the browser's own timezone. */
  timezone: string | null;
}
