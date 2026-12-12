import { defineClientModule, h, moduleHeader } from '../../client/dashboard/module-api.js';
import { describeWeather } from './codes.js';
import type { WeatherData } from './types.js';
import './weather.css';

export default defineClientModule<WeatherData>({
  id: 'weather',
  mount(el) {
    return {
      update(data) {
        el.replaceChildren(...render(data));
      },
    };
  },
});

function render(data: WeatherData): HTMLElement[] {
  switch (data.status) {
    case 'unconfigured':
      return [
        moduleHeader('Weather', '🌤️'),
        h('div', 'module-body module-message muted', 'Set a latitude and longitude in Settings.'),
      ];
    case 'loading':
      return [moduleHeader(data.location, '🌤️'), h('div', 'module-body module-message muted', 'Loading…')];
    case 'error':
      return [moduleHeader('Weather', '⚠️'), h('div', 'module-body module-message danger', data.message)];
  }

  const tempUnit = data.units === 'imperial' ? '°F' : '°C';
  const windUnit = data.units === 'imperial' ? 'mph' : 'km/h';
  const c = data.current;
  const temp = (t: number) => (data.temperatureDecimal ? t.toFixed(1) : String(Math.round(t)));
  const now = describeWeather(c.code, c.isDay);

  const header = moduleHeader(data.location, now.icon);
  const flags = h('span', 'weather-flags');
  if (data.station && data.station.fields.length > 0) {
    const live = h('span', 'weather-station muted', '📡');
    const at = data.station.updatedAt;
    live.title = `From your weather station${at ? `, read at ${new Date(at).toLocaleTimeString()}` : ''}`;
    flags.append(live);
  }
  const problems = [
    data.error && `Couldn't refresh the forecast: ${data.error}`,
    data.station?.error && `Weather station: ${data.station.error}`,
  ].filter(Boolean);
  if (problems.length) {
    const stale = h('span', 'weather-stale warn', '⚠');
    stale.title = problems.join('\n');
    flags.append(stale);
  }
  if (flags.childElementCount) header.append(flags);

  const current = h('div', 'weather-current');
  current.append(
    bigTemp(c.temperature, data.temperatureDecimal),
    detailList([
      now.label,
      `Feels ${temp(c.feelsLike)}${tempUnit} · ${Math.round(c.humidity)}% humidity`,
      windText(c.windSpeed, c.windGust, windUnit),
      // UV and rain share a line, which is left out at night when it's dry.
      joinParts([uvParts(c.uvIndex, c.isDay), rainText(c.rainRate, data.units)]),
    ]),
  );

  const forecast = h('div', 'weather-forecast');
  for (const [i, day] of data.daily.entries()) {
    const info = describeWeather(day.code);
    const cell = h('div', 'weather-day surface-alt');
    cell.title = info.label;
    cell.append(
      h('div', 'weather-day-name muted', i === 0 ? 'Today' : weekday(day.date)),
      h('div', 'weather-day-icon', info.icon),
      h('div', 'weather-day-temps', `${Math.round(day.max)}° / ${Math.round(day.min)}°`),
      h('div', 'weather-day-rain accent', day.rainChance !== null ? `${day.rainChance}%` : ''),
    );
    forecast.append(cell);
  }

  const body = h('div', 'module-body weather-body');
  body.append(current, forecast);
  return [header, body];
}

/** The large current temperature, with any decimal part drawn smaller. */
function bigTemp(t: number, decimal: boolean): HTMLElement {
  const el = h('div', 'weather-temp text-xl');
  if (!decimal) {
    el.textContent = `${Math.round(t)}°`;
    return el;
  }
  const [whole, frac] = t.toFixed(1).split('.');
  el.append(whole!, h('span', 'weather-temp-decimal', `.${frac}`), '°');
  return el;
}

function windText(speed: number, gust: number, unit: string): string {
  const s = Math.round(speed);
  const g = Math.round(gust);
  return g > s ? `Wind ${s}, gusts ${g} ${unit}` : `Wind ${s} ${unit}`;
}

type Line = string | Node[] | null;

function uvParts(uv: number, isDay: boolean): Node[] | null {
  const rounded = Math.round(uv);
  if (!isDay && rounded === 0) return null;
  const level = uvLevel(rounded);
  return [document.createTextNode(`UV ${rounded} `), h('span', `weather-uv weather-uv--${level.id}`, `(${level.label})`)];
}

/** WHO UV index categories; each has a colour in weather.css. */
function uvLevel(uv: number): { id: string; label: string } {
  if (uv <= 2) return { id: 'low', label: 'low' };
  if (uv <= 5) return { id: 'moderate', label: 'moderate' };
  if (uv <= 7) return { id: 'high', label: 'high' };
  if (uv <= 10) return { id: 'very-high', label: 'very high' };
  return { id: 'extreme', label: 'extreme' };
}

/** Joins the non-empty parts of a line with " · ". Null if they're all empty. */
function joinParts(parts: Line[]): Node[] | null {
  const nodes: Node[] = [];
  for (const part of parts) {
    if (!part) continue;
    if (nodes.length) nodes.push(document.createTextNode(' · '));
    if (typeof part === 'string') nodes.push(document.createTextNode(part));
    else nodes.push(...part);
  }
  return nodes.length ? nodes : null;
}

function rainText(rate: number, units: 'metric' | 'imperial'): string | null {
  const shown = units === 'imperial' ? rate.toFixed(2) : rate.toFixed(1);
  // Hide rates that would display as zero.
  if (Number(shown) === 0) return null;
  return `Raining ${shown} ${units === 'imperial' ? 'in/h' : 'mm/h'}`;
}

function detailList(lines: Line[]): HTMLElement {
  const box = h('div', 'weather-details');
  for (const line of lines) {
    if (!line || line.length === 0) continue;
    const el = h('div', box.childElementCount === 0 ? 'text-md' : 'text-sm muted');
    el.append(...(typeof line === 'string' ? [line] : line));
    box.append(el);
  }
  return box;
}

function weekday(isoDate: string): string {
  // Parse as a local calendar date (not UTC midnight) so the weekday is right.
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(y!, m! - 1, d!).toLocaleDateString(undefined, { weekday: 'short' });
}
