export interface ClockData {
  use24Hour: boolean;
  showSeconds: boolean;
  showDate: boolean;
  /** IANA timezone: the module's own, or the general one from Settings. */
  timezone: string;
  /** Where to show the sun for; both null when the sun arc is off or no location is set. */
  latitude: number | null;
  longitude: number | null;
}
