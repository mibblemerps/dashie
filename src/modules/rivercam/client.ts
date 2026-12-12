import { defineClientModule, h, moduleHeader } from '../../client/dashboard/module-api.js';
import type { RivercamData } from './types.js';
import './rivercam.css';

type OkData = Extract<RivercamData, { status: 'ok' }>;

const SVG_NS = 'http://www.w3.org/2000/svg';

export default defineClientModule<RivercamData>({
  id: 'rivercam',
  mount(el) {
    const header = moduleHeader('Katherine River Cam', '≋');
    const stale = h('span', 'rivercam-stale warn', '⚠');
    stale.hidden = true;
    header.append(stale);

    const message = h('div', 'module-body module-message muted', 'Loading…');

    // Built once so the camera image isn't reloaded (and doesn't flash) on every update.
    const body = h('div', 'module-body rivercam-body');
    const cam = h('div', 'rivercam-cam');
    const img = h('img', 'rivercam-img');
    img.alt = 'Katherine River from the railway bridge';
    const frameAge = h('span', 'rivercam-frame-age text-sm');
    cam.append(img, frameAge);
    const stats = h('div', 'rivercam-stats');
    const chart = h('div', 'rivercam-chart');
    const chartHead = h('div', 'rivercam-chart-head text-sm muted');
    const readingAge = h('span', 'rivercam-reading-age');
    chartHead.append(h('span', undefined, 'Height · 24 h'), readingAge);
    const plot = h('div', 'rivercam-plot');
    chart.append(chartHead, plot);
    body.append(cam, stats, chart);

    el.replaceChildren(header, message);

    let current: OkData | null = null;
    let wantedSrc = '';

    const renderAges = () => {
      if (!current) return;
      frameAge.textContent = current.frameTime !== null ? `Frame ${ago(current.frameTime)}` : '';
      frameAge.hidden = current.frameTime === null;
      readingAge.textContent = current.levelTime !== null ? `reading ${ago(current.levelTime)}` : '';
    };
    const timer = setInterval(renderAges, 1000);

    return {
      update(data) {
        if (data.status !== 'ok') {
          current = null;
          message.className = `module-body module-message ${data.status === 'error' ? 'danger' : 'muted'}`;
          message.textContent = data.status === 'error' ? data.message : 'Loading…';
          el.replaceChildren(header, message);
          return;
        }
        current = data;
        if (!body.isConnected) el.replaceChildren(header, body);

        stale.hidden = !data.error;
        stale.title = data.error ? `Couldn't refresh: ${data.error}` : '';

        // Preload the new frame, then swap it in.
        if (data.imageUrl && data.imageUrl !== wantedSrc) {
          wantedSrc = data.imageUrl;
          const next = new Image();
          next.onload = () => {
            if (wantedSrc === next.src) img.src = next.src;
          };
          next.src = data.imageUrl;
          if (!img.src) img.src = data.imageUrl;
        }
        cam.hidden = !data.imageUrl;

        stats.replaceChildren(...renderStats(data));
        plot.replaceChildren(...renderChart(data));
        chart.hidden = data.readings.length < 2;
        renderAges();
      },
      destroy() {
        clearInterval(timer);
      },
    };
  },
});

function renderStats(data: OkData): HTMLElement[] {
  const out = [stat(data.levelM !== null ? data.levelM.toFixed(2) : '–', 'river height', data.levelM !== null ? 'm' : undefined)];

  if (data.trendPerHourM !== null) {
    const cm = data.trendPerHourM * 100;
    const arrow = Math.abs(cm) < 0.5 ? '→' : cm > 0 ? '▲' : '▼';
    out.push(stat(`${arrow} ${Math.abs(cm).toFixed(1)}`, 'change per hour', 'cm'));
  }

  const status = h('div', 'rivercam-stat');
  status.append(
    h('div', `rivercam-badge${data.flooding ? ' rivercam-badge--flood' : ''}`, data.flooding ? 'FLOODING' : 'NORMAL'),
    h('div', 'rivercam-stat-label text-sm muted', `event above ${formatM(data.floodLevelM)} m`),
  );
  out.push(status);

  if (data.peakM !== null) {
    const events = `${data.eventCount} ${data.eventCount === 1 ? 'event' : 'events'}`;
    out.push(stat(data.peakM.toFixed(2), `highest peak · ${events}`, 'm'));
  }
  return out;
}

function stat(value: string, label: string, unit?: string): HTMLElement {
  const el = h('div', 'rivercam-stat');
  const num = h('div', 'rivercam-stat-value text-lg', value);
  if (unit) num.append(h('span', 'rivercam-stat-unit muted', unit));
  el.append(num, h('div', 'rivercam-stat-label text-sm muted', label));
  return el;
}

/** Y labels, the plot and X labels. The SVG stretches to fit; labels are HTML so they don't. */
function renderChart(data: OkData): HTMLElement[] {
  const pts = data.readings;
  if (pts.length < 2) return [];

  const values = pts.map((p) => p[1]);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const pad = Math.max((max - min) * 0.15, 0.02);
  let lo = Math.max(0, min - pad);
  let hi = max + pad;
  // Keep the flood line in view once the river gets near it.
  if (data.floodLevelM <= hi * 1.25) hi = Math.max(hi, data.floodLevelM + pad);
  lo = Math.floor(lo * 100) / 100;
  hi = Math.ceil(hi * 100) / 100;

  const t0 = pts[0]![0];
  const t1 = pts.at(-1)![0];
  const W = 1000;
  const H = 300;
  const x = (t: number) => ((t - t0) / Math.max(1, t1 - t0)) * W;
  const y = (v: number) => H - ((v - lo) / Math.max(0.001, hi - lo)) * H;

  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.classList.add('rivercam-svg');

  for (const v of [lo, (lo + hi) / 2, hi]) {
    svg.append(svgEl('line', { x1: 0, x2: W, y1: y(v), y2: y(v), class: 'rivercam-grid' }));
  }
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p[0]).toFixed(1)} ${y(p[1]).toFixed(1)}`).join(' ');
  svg.append(svgEl('path', { d: `${line} L${W} ${H} L0 ${H} Z`, class: 'rivercam-area' }));
  svg.append(svgEl('path', { d: line, class: 'rivercam-line' }));
  if (data.floodLevelM >= lo && data.floodLevelM <= hi) {
    const fy = y(data.floodLevelM);
    svg.append(svgEl('line', { x1: 0, x2: W, y1: fy, y2: fy, class: 'rivercam-flood-line' }));
  }

  const yAxis = h('div', 'rivercam-y text-sm muted');
  yAxis.append(...[hi, (lo + hi) / 2, lo].map((v) => h('span', undefined, v.toFixed(2))));

  const area = h('div', 'rivercam-plot-area');
  area.append(svg);

  const xAxis = h('div', 'rivercam-x text-sm muted');
  xAxis.append(...[0, 1 / 3, 2 / 3, 1].map((f) => h('span', undefined, formatTime(t0 + (t1 - t0) * f))));

  return [yAxis, area, h('span'), xAxis];
}

function svgEl(tag: string, attrs: Record<string, string | number>): SVGElement {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

function ago(time: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - time) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const hrs = Math.round(m / 60);
  if (hrs < 48) return `${hrs} h ago`;
  return `${Math.round(hrs / 24)} days ago`;
}

function formatTime(t: number): string {
  return new Date(t).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

function formatM(m: number): string {
  return Number.isInteger(m * 10) ? m.toFixed(1) : m.toFixed(2);
}
