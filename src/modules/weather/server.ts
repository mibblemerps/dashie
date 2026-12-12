import {
  defineModule,
  type ModuleContext,
  importanceSetting,
  numericState,
} from '../../server/module-api.js';
import { apparentTemperature, convertRainRate, convertSpeed, convertTemperature, type Units } from './station.js';
import type { StationField, StationStatus, WeatherData, WeatherReport } from './types.js';

interface WeatherSettings {
  location: string;
  latitude: number | null;
  longitude: number | null;
  units: string;
  temperatureDecimal: boolean;
  refreshMinutes: number;
  stationTemperature: string;
  stationHumidity: string;
  stationWind: string;
  stationFeelsLike: string;
  stationWindGust: string;
  stationRainRate: string;
  stationUvIndex: string;
  stationRefreshSeconds: number;
  importance: number;
}

const STATION_SETTINGS = {
  temperature: 'stationTemperature',
  humidity: 'stationHumidity',
  windSpeed: 'stationWind',
  feelsLike: 'stationFeelsLike',
  windGust: 'stationWindGust',
  rainRate: 'stationRainRate',
  uvIndex: 'stationUvIndex',
} as const satisfies Record<StationField, keyof WeatherSettings>;

interface OpenMeteoResponse {
  current: {
    temperature_2m: number;
    apparent_temperature: number;
    relative_humidity_2m: number;
    wind_speed_10m: number;
    wind_gusts_10m: number;
    /** Total over the preceding `interval`, not a rate. */
    precipitation: number;
    uv_index: number;
    weather_code: number;
    is_day: number;
    /** Seconds covered by `precipitation`. */
    interval: number;
  };
  daily: {
    time: string[];
    weather_code: number[];
    temperature_2m_max: number[];
    temperature_2m_min: number[];
    precipitation_probability_max: (number | null)[];
  };
}

export default defineModule<WeatherSettings>({
  id: 'weather',
  name: 'Weather',
  description:
    'Current conditions and a short forecast from Open-Meteo (no API key needed). Current readings can come from your own weather station in Home Assistant.',
  size: { w: 4, h: 3 },
  minSize: { w: 2, h: 2 },
  defaultImportance: 0.3,
  settings: [
    {
      id: 'location',
      category: 'Location',
      name: 'Location name',
      type: 'string',
      default: '',
      hint: 'Shown as the module title.',
    },
    {
      id: 'latitude',
      category: 'Location',
      name: 'Latitude',
      type: 'number',
      default: null,
      min: -90,
      max: 90,
      step: 0.0001,
      hint: 'Decimal degrees, negative for south.',
    },
    {
      id: 'longitude',
      category: 'Location',
      name: 'Longitude',
      type: 'number',
      default: null,
      min: -180,
      max: 180,
      step: 0.0001,
      hint: 'Decimal degrees, negative for west.',
    },
    {
      id: 'units',
      category: 'Forecast',
      name: 'Units',
      type: 'enum',
      default: 'metric',
      options: [
        { value: 'metric', label: 'Metric (°C, km/h)' },
        { value: 'imperial', label: 'Imperial (°F, mph)' },
      ],
    },
    {
      id: 'temperatureDecimal',
      category: 'Forecast',
      name: 'Show temperature to one decimal place',
      type: 'bool',
      default: false,
      hint: 'Applies to the current and feels-like temperatures. Forecast highs and lows stay whole numbers.',
    },
    {
      id: 'refreshMinutes',
      category: 'Forecast',
      name: 'Refresh every (minutes)',
      type: 'number',
      default: 15,
      min: 5,
      max: 180,
    },
    {
      id: 'stationTemperature',
      category: 'Weather station',
      name: 'Station temperature sensor',
      type: 'string',
      default: '',
      placeholder: 'sensor.backyard_temperature',
      hint: 'Optional Home Assistant entity IDs for your weather station (set up the connection in General). Blank fields use Open-Meteo. The forecast and condition icon always come from Open-Meteo.',
    },
    {
      id: 'stationHumidity',
      category: 'Weather station',
      name: 'Station humidity sensor',
      type: 'string',
      default: '',
      placeholder: 'sensor.backyard_humidity',
    },
    {
      id: 'stationWind',
      category: 'Weather station',
      name: 'Station wind speed sensor',
      type: 'string',
      default: '',
      placeholder: 'sensor.backyard_wind_speed',
    },
    {
      id: 'stationFeelsLike',
      category: 'Weather station',
      name: 'Station feels-like sensor',
      type: 'string',
      default: '',
      placeholder: 'sensor.backyard_feels_like',
      hint: 'If blank, feels-like is calculated from the station’s temperature, humidity and wind.',
    },
    {
      id: 'stationWindGust',
      category: 'Weather station',
      name: 'Station wind gust sensor',
      type: 'string',
      default: '',
      placeholder: 'sensor.backyard_wind_gust',
    },
    {
      id: 'stationRainRate',
      category: 'Weather station',
      name: 'Station rain rate sensor',
      type: 'string',
      default: '',
      placeholder: 'sensor.backyard_rain_rate',
      hint: 'A rate (mm/h or in/h), not a daily total.',
    },
    {
      id: 'stationUvIndex',
      category: 'Weather station',
      name: 'Station UV index sensor',
      type: 'string',
      default: '',
      placeholder: 'sensor.backyard_uv_index',
    },
    {
      id: 'stationRefreshSeconds',
      category: 'Weather station',
      name: 'Read station every (seconds)',
      type: 'number',
      default: 60,
      min: 10,
      max: 3600,
    },
    importanceSetting('importance', 'Importance', 0.3),
  ],
  start(ctx) {
    const { settings } = ctx;
    if (settings.latitude === null || settings.longitude === null) {
      ctx.publish({ status: 'unconfigured' } satisfies WeatherData);
      ctx.setImportance(settings.importance);
      return;
    }

    const location = settings.location.trim() || 'Weather';
    const units = settings.units === 'imperial' ? 'imperial' : 'metric';
    const url = new URL('https://api.open-meteo.com/v1/forecast');
    url.search = new URLSearchParams({
      latitude: String(settings.latitude),
      longitude: String(settings.longitude),
      current:
        'temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,wind_gusts_10m,precipitation,uv_index,weather_code,is_day',
      daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
      timezone: 'auto',
      forecast_days: '4',
      ...(units === 'imperial'
        ? { temperature_unit: 'fahrenheit', wind_speed_unit: 'mph', precipitation_unit: 'inch' }
        : {}),
    }).toString();

    let last: WeatherReport | null = null;
    let lastError: string | undefined;
    const station = createStation(ctx, units);

    ctx.publish({ status: 'loading', location } satisfies WeatherData);
    ctx.setImportance(settings.importance);

    // Open-Meteo and the station refresh on separate timers; either one updating re-publishes the merged view.
    const publish = () => {
      if (last) ctx.publish({ status: 'ok', ...station.apply(last), error: lastError } satisfies WeatherData);
      else if (lastError) ctx.publish({ status: 'error', message: lastError } satisfies WeatherData);
    };

    const refresh = async () => {
      try {
        const res = await fetch(url, { signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(20_000)]) });
        if (!res.ok) throw new Error(`Open-Meteo returned HTTP ${res.status}`);
        const body = (await res.json()) as OpenMeteoResponse;
        last = toReport(body, location, units, settings.temperatureDecimal);
        lastError = undefined;
      } catch (err) {
        if (ctx.signal.aborted) return;
        lastError = err instanceof Error ? err.message : String(err);
        ctx.log.warn('refresh failed:', lastError);
        // Keep showing the last good report, flagged as stale.
      }
      publish();
    };

    ctx.interval(refresh, settings.refreshMinutes * 60_000, true);
    if (station.enabled) {
      ctx.interval(
        async () => {
          await station.refresh();
          if (!ctx.signal.aborted) publish();
        },
        settings.stationRefreshSeconds * 1000,
        true,
      );
    }
  },
});

/**
 * Reads the configured station sensors from Home Assistant and overlays them
 * on an Open-Meteo report, field by field.
 */
function createStation(ctx: ModuleContext<WeatherSettings>, units: Units) {
  const entities = new Map<StationField, string>();
  for (const [field, settingId] of Object.entries(STATION_SETTINGS) as [StationField, keyof WeatherSettings][]) {
    const entityId = String(ctx.settings[settingId]).trim();
    if (entityId) entities.set(field, entityId);
  }

  // A reading survives failed refreshes for a while, then falls back to Open-Meteo.
  const maxAgeMs = Math.max(3 * ctx.settings.stationRefreshSeconds * 1000, 10 * 60_000);
  const readings = new Map<StationField, { value: number; at: number }>();
  let updatedAt: number | null = null;
  let error: string | undefined;

  const convert = (field: StationField, value: number, unit: string | null): number => {
    switch (field) {
      case 'temperature':
      case 'feelsLike':
        return convertTemperature(value, unit, units);
      case 'windSpeed':
      case 'windGust':
        return convertSpeed(value, unit, units);
      case 'rainRate':
        return convertRainRate(value, unit, units);
      case 'uvIndex':
        return value; // unitless; HA reports it as "UV index" or nothing
      case 'humidity':
        if (unit !== null && unit !== '%') throw new Error(`Unsupported humidity unit "${unit}"`);
        return value;
    }
  };

  return {
    enabled: entities.size > 0,

    async refresh(): Promise<void> {
      if (!ctx.homeAssistant.configured) {
        // Checked on every refresh: the connection can be set up while the module runs.
        error = 'Home Assistant isn’t set up. Add its URL and token in Settings → General.';
      } else {
        const now = Date.now();
        const results = await Promise.all(
          [...entities].map(async ([field, entityId]) => {
            try {
              const reading = numericState(await ctx.homeAssistant.getState(entityId));
              if (!reading) throw new Error(`${entityId} has no reading right now`);
              readings.set(field, { value: convert(field, reading.value, reading.unit), at: now });
              return null;
            } catch (err) {
              return err instanceof Error ? err.message : String(err);
            }
          }),
        );
        if (ctx.signal.aborted) return;
        const failures = [...new Set(results.filter((r): r is string => r !== null))];
        if (failures.length < entities.size) updatedAt = now;
        error = failures.length ? failures.join('; ') : undefined;
      }
      if (error) ctx.log.warn('station read failed:', error);
      for (const [field, reading] of readings) {
        if (Date.now() - reading.at > maxAgeMs) readings.delete(field);
      }
    },

    apply(report: WeatherReport): WeatherReport {
      if (!this.enabled) return report;
      const current = { ...report.current };
      const fields: StationField[] = [];
      for (const [field, { value }] of readings) {
        current[field] = value;
        fields.push(field);
      }
      // Model feels-like next to a measured temperature can disagree, so derive it from the station.
      if (readings.has('temperature') && !readings.has('feelsLike')) {
        current.feelsLike = apparentTemperature(current.temperature, current.humidity, current.windSpeed, units);
        fields.push('feelsLike');
      }
      const status: StationStatus = { fields, updatedAt, ...(error ? { error } : {}) };
      return { ...report, current, station: status };
    },
  };
}

function toReport(
  body: OpenMeteoResponse,
  location: string,
  units: 'metric' | 'imperial',
  temperatureDecimal: boolean,
): WeatherReport {
  const { current, daily } = body;
  return {
    location,
    units,
    temperatureDecimal,
    current: {
      temperature: current.temperature_2m,
      feelsLike: current.apparent_temperature,
      humidity: current.relative_humidity_2m,
      windSpeed: current.wind_speed_10m,
      windGust: current.wind_gusts_10m,
      rainRate: current.interval > 0 ? (current.precipitation * 3600) / current.interval : 0,
      uvIndex: current.uv_index,
      code: current.weather_code,
      isDay: current.is_day === 1,
    },
    daily: daily.time.map((date, i) => ({
      date,
      code: daily.weather_code[i] ?? 0,
      max: daily.temperature_2m_max[i] ?? NaN,
      min: daily.temperature_2m_min[i] ?? NaN,
      rainChance: daily.precipitation_probability_max[i] ?? null,
    })),
    updatedAt: Date.now(),
  };
}
