export interface ClockData {
  use24Hour: boolean;
  showSeconds: boolean;
  showDate: boolean;
  /** IANA timezone: the module's own, or the general one from Settings. */
  timezone: string;
}
