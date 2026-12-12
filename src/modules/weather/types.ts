export interface WeatherReport {
  location: string;
  units: 'metric' | 'imperial';
  /** Show current temperatures to one decimal place instead of rounding. */
  temperatureDecimal: boolean;
  current: {
    temperature: number;
    feelsLike: number;
    humidity: number;
    windSpeed: number;
    windGust: number;
    /** mm/h (metric) or in/h (imperial). */
    rainRate: number;
    uvIndex: number;
    code: number;
    isDay: boolean;
  };
  daily: {
    /** YYYY-MM-DD in the location's timezone. */
    date: string;
    code: number;
    max: number;
    min: number;
    /** Max precipitation probability, percent. */
    rainChance: number | null;
  }[];
  updatedAt: number;
  /** Present when weather station sensors are configured. */
  station?: StationStatus;
}

export type StationField =
  | 'temperature'
  | 'feelsLike'
  | 'humidity'
  | 'windSpeed'
  | 'windGust'
  | 'rainRate'
  | 'uvIndex';

export interface StationStatus {
  /** Which `current` fields come from the station rather than Open-Meteo. */
  fields: StationField[];
  /** When the station was last read successfully, or null if never. */
  updatedAt: number | null;
  error?: string;
}

export type WeatherData =
  | { status: 'unconfigured' }
  | { status: 'loading'; location: string }
  | { status: 'error'; message: string }
  | ({ status: 'ok'; error?: string } & WeatherReport);
