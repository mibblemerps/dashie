// WMO weather interpretation codes, as used by Open-Meteo.

const CODES: Record<number, { label: string; day: string; night?: string }> = {
  0: { label: 'Clear', day: '☀️', night: '🌙' },
  1: { label: 'Mostly clear', day: '🌤️', night: '🌙' },
  2: { label: 'Partly cloudy', day: '⛅', night: '☁️' },
  3: { label: 'Overcast', day: '☁️' },
  45: { label: 'Fog', day: '🌫️' },
  48: { label: 'Freezing fog', day: '🌫️' },
  51: { label: 'Light drizzle', day: '🌦️', night: '🌧️' },
  53: { label: 'Drizzle', day: '🌦️', night: '🌧️' },
  55: { label: 'Heavy drizzle', day: '🌧️' },
  56: { label: 'Freezing drizzle', day: '🌧️' },
  57: { label: 'Freezing drizzle', day: '🌧️' },
  61: { label: 'Light rain', day: '🌦️', night: '🌧️' },
  63: { label: 'Rain', day: '🌧️' },
  65: { label: 'Heavy rain', day: '🌧️' },
  66: { label: 'Freezing rain', day: '🌧️' },
  67: { label: 'Freezing rain', day: '🌧️' },
  71: { label: 'Light snow', day: '🌨️' },
  73: { label: 'Snow', day: '🌨️' },
  75: { label: 'Heavy snow', day: '❄️' },
  77: { label: 'Snow grains', day: '🌨️' },
  80: { label: 'Showers', day: '🌦️', night: '🌧️' },
  81: { label: 'Showers', day: '🌧️' },
  82: { label: 'Violent showers', day: '⛈️' },
  85: { label: 'Snow showers', day: '🌨️' },
  86: { label: 'Snow showers', day: '🌨️' },
  95: { label: 'Thunderstorm', day: '⛈️' },
  96: { label: 'Thunderstorm, hail', day: '⛈️' },
  99: { label: 'Thunderstorm, heavy hail', day: '⛈️' },
};

export function describeWeather(code: number, isDay = true): { label: string; icon: string } {
  const entry = CODES[code];
  if (!entry) return { label: 'Unknown', icon: '❔' };
  return { label: entry.label, icon: (!isDay && entry.night) || entry.day };
}
