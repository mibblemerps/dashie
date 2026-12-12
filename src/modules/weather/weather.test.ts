import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HaEntityState, ModuleContext } from '../../server/module-api.js';
import weather from './server.js';
import { apparentTemperature, convertRainRate, convertSpeed, convertTemperature } from './station.js';
import type { WeatherData } from './types.js';

describe('unit conversion', () => {
  it('converts temperatures', () => {
    expect(convertTemperature(68, '°F', 'metric')).toBeCloseTo(20);
    expect(convertTemperature(20, '°C', 'imperial')).toBeCloseTo(68);
    expect(convertTemperature(293.15, 'K', 'metric')).toBeCloseTo(20);
    expect(convertTemperature(20, null, 'metric')).toBe(20);
    expect(() => convertTemperature(20, 'furlongs', 'metric')).toThrow(/Unsupported/);
  });

  it('converts wind speeds', () => {
    expect(convertSpeed(10, 'm/s', 'metric')).toBeCloseTo(36);
    expect(convertSpeed(10, 'kn', 'metric')).toBeCloseTo(18.52);
    expect(convertSpeed(16.09344, 'km/h', 'imperial')).toBeCloseTo(10);
    expect(convertSpeed(10, 'mph', 'imperial')).toBeCloseTo(10);
  });

  it('converts rain rates', () => {
    expect(convertRainRate(0.1, 'in/h', 'metric')).toBeCloseTo(2.54);
    expect(convertRainRate(24, 'mm/d', 'metric')).toBeCloseTo(1);
    expect(convertRainRate(25.4, 'mm/h', 'imperial')).toBeCloseTo(1);
    expect(() => convertRainRate(1, 'mm', 'metric')).toThrow(/Unsupported/);
  });

  it('calculates apparent temperature the same in either unit system', () => {
    // BoM: 30°C, 50% RH, still air: e ≈ 21.14 hPa, so AT ≈ 30 + 0.33 × 21.14 − 4 ≈ 33.0°C
    expect(apparentTemperature(30, 50, 0, 'metric')).toBeCloseTo(33.0, 1);
    expect(apparentTemperature(86, 50, 0, 'imperial')).toBeCloseTo((33.0 * 9) / 5 + 32, 0);
  });
});

const openMeteo = {
  current: {
    temperature_2m: 18,
    apparent_temperature: 17,
    relative_humidity_2m: 55,
    wind_speed_10m: 12,
    wind_gusts_10m: 30,
    precipitation: 0.5,
    uv_index: 7.2,
    weather_code: 1,
    is_day: 1,
    interval: 900,
  },
  daily: {
    time: ['2026-12-12'],
    weather_code: [1],
    temperature_2m_max: [25],
    temperature_2m_min: [12],
    precipitation_probability_max: [10],
  },
};

const sensor = (state: string, unit: string): HaEntityState => ({
  entity_id: 'sensor.x',
  state,
  attributes: { unit_of_measurement: unit },
  last_changed: '',
  last_updated: '',
});

/** Starts the module with fake intervals; returns the published values and a way to run the timers. */
async function startWeather(settings: Record<string, unknown>, states: Record<string, HaEntityState | Error>) {
  const published: WeatherData[] = [];
  const timers: (() => void | Promise<void>)[] = [];
  const ctx = {
    id: 'weather',
    settings: {
      location: 'Home',
      latitude: -34.9,
      longitude: 138.6,
      units: 'metric',
      temperatureDecimal: false,
      refreshMinutes: 15,
      stationTemperature: '',
      stationHumidity: '',
      stationWind: '',
      stationFeelsLike: '',
      stationWindGust: '',
      stationRainRate: '',
      stationUvIndex: '',
      stationRefreshSeconds: 60,
      importance: 0.3,
      ...settings,
    },
    signal: new AbortController().signal,
    publish: (data: unknown) => published.push(data as WeatherData),
    setImportance: () => {},
    interval: (fn: () => void | Promise<void>, _ms: number, immediate?: boolean) => {
      timers.push(fn);
      if (immediate) void fn();
    },
    alerts: {} as ModuleContext['alerts'],
    homeAssistant: {
      configured: true,
      getState: async (id: string) => {
        const state = states[id];
        if (!state) throw new Error(`Entity "${id}" not found in Home Assistant`);
        if (state instanceof Error) throw state;
        return state;
      },
    },
    log: { info: () => {}, warn: () => {}, error: () => {} },
  };
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(openMeteo)));
  await weather.start(ctx as any);
  await vi.waitFor(() => expect(published.at(-1)?.status).toBe('ok'));
  // Let both immediate refreshes settle.
  await new Promise((resolve) => setTimeout(resolve, 0));
  const last = () => published.at(-1) as Extract<WeatherData, { status: 'ok' }>;
  return { ctx, last, runTimers: () => Promise.all(timers.map((fn) => fn())) };
}

afterEach(() => vi.unstubAllGlobals());

describe('weather station overlay', () => {
  it('uses Open-Meteo alone when no station sensors are set', async () => {
    const { last } = await startWeather({}, {});
    expect(last().current.temperature).toBe(18);
    expect(last().current).toMatchObject({ windGust: 30, rainRate: 2, uvIndex: 7.2 }); // 0.5 mm per 15 min = 2 mm/h
    expect(last().station).toBeUndefined();
  });

  it('reads gusts, rain rate and UV from the station', async () => {
    const { last } = await startWeather(
      { stationWindGust: 'sensor.g', stationRainRate: 'sensor.r', stationUvIndex: 'sensor.uv' },
      { 'sensor.g': sensor('10', 'm/s'), 'sensor.r': sensor('0.2', 'in/h'), 'sensor.uv': sensor('3', 'UV index') },
    );
    expect(last().current.windGust).toBeCloseTo(36);
    expect(last().current.rainRate).toBeCloseTo(5.08);
    expect(last().current.uvIndex).toBe(3);
    expect(last().current.temperature).toBe(18); // untouched
    expect(last().station?.fields.sort()).toEqual(['rainRate', 'uvIndex', 'windGust']);
  });

  it('overrides configured fields, converts units and derives feels-like', async () => {
    const { last } = await startWeather(
      { stationTemperature: 'sensor.t', stationWind: 'sensor.w' },
      { 'sensor.t': sensor('70', '°F'), 'sensor.w': sensor('5', 'm/s') },
    );
    const { current, station } = last();
    expect(current.temperature).toBeCloseTo(21.11, 1);
    expect(current.windSpeed).toBeCloseTo(18);
    expect(current.humidity).toBe(55); // from Open-Meteo
    expect(current.feelsLike).toBeCloseTo(apparentTemperature(current.temperature, 55, 18, 'metric'));
    expect(station?.fields.sort()).toEqual(['feelsLike', 'temperature', 'windSpeed']);
    expect(station?.error).toBeUndefined();
  });

  it('falls back per field and reports the problem', async () => {
    const { last } = await startWeather(
      { stationTemperature: 'sensor.t', stationHumidity: 'sensor.h' },
      { 'sensor.t': sensor('22', '°C'), 'sensor.h': sensor('unavailable', '%') },
    );
    expect(last().current.temperature).toBe(22);
    expect(last().current.humidity).toBe(55);
    expect(last().station?.error).toMatch(/sensor.h has no reading/);
  });

  it('keeps the last station reading through a brief outage', async () => {
    const states: Record<string, HaEntityState | Error> = { 'sensor.t': sensor('22', '°C') };
    const { last, runTimers } = await startWeather({ stationTemperature: 'sensor.t' }, states);
    states['sensor.t'] = new Error('Couldn’t reach Home Assistant');
    await runTimers();
    expect(last().current.temperature).toBe(22);
    expect(last().station?.error).toMatch(/Couldn’t reach/);
  });

  it('says so when Home Assistant isn’t configured', async () => {
    const { ctx, last, runTimers } = await startWeather({ stationTemperature: 'sensor.t' }, {});
    ctx.homeAssistant.configured = false;
    await runTimers();
    expect(last().current.temperature).toBe(18);
    expect(last().station?.error).toMatch(/isn’t set up/);
  });
});
