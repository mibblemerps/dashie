// Unit handling for readings from a personal weather station (via Home Assistant).

export type Units = 'metric' | 'imperial';

const TEMPERATURE_TO_C: Record<string, (v: number) => number> = {
  '°C': (v) => v,
  '°F': (v) => ((v - 32) * 5) / 9,
  K: (v) => v - 273.15,
};

const SPEED_TO_KMH: Record<string, number> = {
  'km/h': 1,
  'm/s': 3.6,
  mph: 1.609344,
  kn: 1.852,
  'ft/s': 1.09728,
};

/** Converts a temperature to the display units. A missing unit is assumed to already match. */
export function convertTemperature(value: number, unit: string | null, to: Units): number {
  if (unit === null) return value;
  const toC = TEMPERATURE_TO_C[unit];
  if (!toC) throw new Error(`Unsupported temperature unit "${unit}"`);
  const c = toC(value);
  return to === 'imperial' ? (c * 9) / 5 + 32 : c;
}

/** Converts a wind speed to km/h (metric) or mph (imperial). A missing unit is assumed to already match. */
export function convertSpeed(value: number, unit: string | null, to: Units): number {
  if (unit === null) return value;
  const factor = SPEED_TO_KMH[unit];
  if (factor === undefined) throw new Error(`Unsupported wind speed unit "${unit}"`);
  const kmh = value * factor;
  return to === 'imperial' ? kmh / SPEED_TO_KMH.mph! : kmh;
}

const RAIN_RATE_TO_MMH: Record<string, number> = {
  'mm/h': 1,
  'in/h': 25.4,
  'mm/d': 1 / 24,
  'in/d': 25.4 / 24,
};

/** Converts a rain rate to mm/h (metric) or in/h (imperial). A missing unit is assumed to already match. */
export function convertRainRate(value: number, unit: string | null, to: Units): number {
  if (unit === null) return value;
  const factor = RAIN_RATE_TO_MMH[unit];
  if (factor === undefined) throw new Error(`Unsupported rain rate unit "${unit}"`);
  const mmh = value * factor;
  return to === 'imperial' ? mmh / 25.4 : mmh;
}

/**
 * Apparent temperature (Australian Bureau of Meteorology formula), in the
 * given units. Takes temperature and wind in the display units.
 * https://www.bom.gov.au/info/thermal_stress/
 */
export function apparentTemperature(temperature: number, humidity: number, windSpeed: number, units: Units): number {
  const ta = units === 'imperial' ? ((temperature - 32) * 5) / 9 : temperature;
  const ws = (units === 'imperial' ? windSpeed * SPEED_TO_KMH.mph! : windSpeed) / 3.6;
  const e = (humidity / 100) * 6.105 * Math.exp((17.27 * ta) / (237.7 + ta));
  const at = ta + 0.33 * e - 0.7 * ws - 4.0;
  return units === 'imperial' ? (at * 9) / 5 + 32 : at;
}
