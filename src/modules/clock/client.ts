import { defineClientModule, h } from '../../client/dashboard/module-api.js';
import './clock.css';
import { crossings, dayCurve, HORIZON, localDayStart, sunElevation, type SunSample } from './sun.js';
import type { ClockData } from './types.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const W = 100;
const H = 50;
const PAD = 5; // room for the sun's disc at the top and bottom
const SUN_R = 3.5;
const DAY_MS = 86_400_000;

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

let clipCount = 0;

export default defineClientModule<ClockData>({
  id: 'clock',
  mount(el) {
    const time = h('div', 'clock-time text-xl');
    const date = h('div', 'clock-date text-md muted');
    const main = h('div', 'clock-main');
    main.append(time, date);

    // Sun arc: today's elevation curve against the horizon, with the sun on it.
    const clipId = `clock-sun-day-${++clipCount}`;
    const clipRect = svg('rect', { x: 0, y: 0, width: W });
    const clip = svg('clipPath', { id: clipId });
    clip.append(clipRect);
    const daylight = svg('path', { class: 'clock-sun-daylight', 'clip-path': `url(#${clipId})` });
    const curve = svg('path', { class: 'clock-sun-curve' });
    const dayCurvePath = svg('path', { class: 'clock-sun-curve-day', 'clip-path': `url(#${clipId})` });
    const horizon = svg('line', { class: 'clock-sun-horizon', x1: 0, x2: W });
    const sun = svg('circle', { class: 'clock-sun-disc', r: SUN_R });
    const sky = svg('svg', { class: 'clock-sun-sky', viewBox: `0 0 ${W} ${H}` });
    const defs = svg('defs');
    defs.append(clip);
    sky.append(defs, daylight, curve, dayCurvePath, horizon, sun);
    const times = h('div', 'clock-sun-times text-sm muted');
    const sunPanel = h('div', 'clock-sun');
    sunPanel.append(sky, times);

    const body = h('div', 'module-body clock-body');
    body.append(main, sunPanel);
    el.append(body);

    let options: ClockData | null = null;
    let timeFormat: Intl.DateTimeFormat | null = null;
    let dateFormat: Intl.DateTimeFormat | null = null;
    let shortTimeFormat: Intl.DateTimeFormat | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;

    // The curve for the current local day, rebuilt when the day or the settings change.
    let day: { start: number; toY: (elevation: number) => number } | null = null;

    const buildDay = (start: number, data: ClockData & { latitude: number; longitude: number }) => {
      const samples = dayCurve(start, data.latitude, data.longitude);
      const elevations = samples.map((s) => s.elevation);
      const hi = Math.max(...elevations, 5);
      // Keep the night dip compact so the daytime arc gets most of the height.
      const lo = Math.max(Math.min(...elevations), -Math.max(hi * 0.5, 10));
      const toY = (e: number) => PAD + ((hi - Math.max(e, lo)) / (hi - lo)) * (H - 2 * PAD);
      const toX = (s: SunSample) => ((s.time - start) / DAY_MS) * W;

      const line = samples.map((s, i) => `${i ? 'L' : 'M'}${toX(s).toFixed(2)},${toY(s.elevation).toFixed(2)}`).join('');
      const horizonY = toY(HORIZON);
      curve.setAttribute('d', line);
      dayCurvePath.setAttribute('d', line);
      daylight.setAttribute('d', `${line}L${W},${horizonY}L0,${horizonY}Z`);
      clipRect.setAttribute('height', String(horizonY));
      horizon.setAttribute('y1', String(horizonY));
      horizon.setAttribute('y2', String(horizonY));

      const { rise, set } = crossings(samples);
      const fmt = (t: number) => shortTimeFormat!.format(t);
      if (rise !== null || set !== null) {
        times.textContent = [rise !== null && `↑ ${fmt(rise)}`, set !== null && `↓ ${fmt(set)}`].filter(Boolean).join('  ');
      } else {
        times.textContent = elevations[0]! >= HORIZON ? 'Sun up all day' : 'Sun down all day';
      }
      day = { start, toY };
    };

    const renderSun = (now: number) => {
      const data = options!;
      if (data.latitude === null || data.longitude === null) return;
      const start = localDayStart(now, data.timezone);
      if (day?.start !== start) buildDay(start, data as ClockData & { latitude: number; longitude: number });
      const elevation = sunElevation(now, data.latitude, data.longitude);
      sun.setAttribute('cx', String(((now - start) / DAY_MS) * W));
      sun.setAttribute('cy', String(day!.toY(elevation)));
      sun.classList.toggle('clock-sun-disc--night', elevation < HORIZON);
    };

    const render = () => {
      if (!options || !timeFormat || !dateFormat) return;
      const now = new Date();
      time.textContent = timeFormat.format(now);
      date.textContent = dateFormat.format(now);
      date.hidden = !options.showDate;
      renderSun(now.getTime());
    };

    // Re-align to the next second/minute boundary each tick so it never drifts.
    const schedule = () => {
      const now = Date.now();
      const step = options?.showSeconds ? 1000 : 60_000;
      timer = setTimeout(() => {
        render();
        schedule();
      }, step - (now % step) + 5);
    };

    return {
      update(data) {
        options = data;
        const timeZone = data.timezone;
        timeFormat = new Intl.DateTimeFormat(undefined, {
          hour: 'numeric',
          minute: '2-digit',
          ...(data.showSeconds ? { second: '2-digit' } : {}),
          hour12: !data.use24Hour,
          timeZone,
        });
        shortTimeFormat = new Intl.DateTimeFormat(undefined, {
          hour: 'numeric',
          minute: '2-digit',
          hour12: !data.use24Hour,
          timeZone,
        });
        dateFormat = new Intl.DateTimeFormat(undefined, {
          weekday: 'long',
          day: 'numeric',
          month: 'long',
          timeZone,
        });
        day = null;
        sunPanel.hidden = data.latitude === null || data.longitude === null;
        clearTimeout(timer);
        render();
        schedule();
      },
      destroy() {
        clearTimeout(timer);
      },
    };
  },
});
