import { defineClientModule, h, moduleHeader } from '../../client/dashboard/module-api.js';
import type { WaterData, WaterMeter } from './types.js';
import './water.css';

const SVG = 'http://www.w3.org/2000/svg';

export default defineClientModule<WaterData>({
  id: 'water',
  mount(el) {
    /** Redraws the charts for the space they have; rerun on resize. */
    let fit: (() => void) | null = null;
    const resize = new ResizeObserver(() => fit?.());

    return {
      update(data) {
        resize.disconnect();
        fit = null;
        const header = moduleHeader('Water', '💧');
        if (data.status === 'loading') {
          el.replaceChildren(header, h('div', 'module-body module-message muted', 'Loading…'));
          return;
        }
        if (data.status === 'error') {
          el.replaceChildren(header, h('div', 'module-body module-message danger', data.message));
          return;
        }
        if (data.error) {
          const stale = h('span', 'water-stale warn', '⚠');
          stale.title = `Couldn't refresh: ${data.error}`;
          header.append(stale);
        }
        const body = h('div', 'module-body water-body');
        const charts: (() => void)[] = [];
        if (data.meters.length === 0) {
          body.classList.add('module-message', 'muted');
          body.textContent = 'Add water meters in Settings';
        } else {
          for (const m of data.meters) {
            const card = renderMeter(m);
            body.append(card);
            if (m.hourly) {
              const box = h('div', 'water-chart');
              card.append(box);
              const hourly = m.hourly;
              charts.push(() => renderChart(box, hourly, data.currentHour, m.unit));
              resize.observe(box);
            }
          }
        }
        el.replaceChildren(header, body);
        fit = () => charts.forEach((draw) => draw());
        fit();
      },
      destroy() {
        resize.disconnect();
      },
    };
  },
});

function renderMeter(m: WaterMeter): HTMLElement {
  const el = h('div', 'water-meter surface-alt');
  if (m.problem) el.title = m.problem;
  const top = h('div', 'water-top');
  top.append(h('span', 'water-name', m.name));
  if (m.flow !== null) {
    const flow = h('span', `water-flow text-sm ${m.flowing ? 'accent' : 'muted'}`);
    flow.textContent = m.flowing ? `${m.flow} flowing` : 'not flowing';
    top.append(flow);
  }
  el.append(top);
  const today = h('div', 'water-today');
  today.append(h('span', 'water-today-value text-lg', m.today ?? '—'), h('span', 'water-today-label text-sm muted', ' today'));
  el.append(today);
  return el;
}

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>, tip?: string) {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  if (tip) {
    const title = document.createElementNS(SVG, 'title');
    title.textContent = tip;
    el.append(title);
  }
  return el;
}

/** "3 pm", "12 am". */
function hourName(hour: number): string {
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${h12} ${hour < 12 ? 'am' : 'pm'}`;
}

function formatAmount(value: number): string {
  return value.toLocaleString('en-AU', { maximumFractionDigits: value >= 100 ? 0 : 1 });
}

/** 24 hourly bars, midnight to midnight, with the current hour highlighted. */
function renderChart(box: HTMLElement, hourly: number[], currentHour: number, unit: string) {
  const W = box.clientWidth;
  const H = box.clientHeight;
  if (W < 40 || H < 30) {
    box.replaceChildren();
    return;
  }
  const fontPx = parseFloat(getComputedStyle(box).fontSize) || 12;
  const axisH = fontPx * 1.4;
  const chartH = H - axisH;
  const slot = W / 24;
  const barW = Math.max(1, slot * 0.72);
  const max = Math.max(...hourly, 0);

  const root = svg('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}` });
  root.append(svg('line', { class: 'water-axis', x1: 0, x2: W, y1: chartH + 0.5, y2: chartH + 0.5 }));
  hourly.forEach((value, hour) => {
    const x = hour * slot + (slot - barW) / 2;
    const future = hour > currentHour;
    const tip = `${hourName(hour)} – ${hourName((hour + 1) % 24)}: ${future ? 'not yet' : `${formatAmount(value)} ${unit}`}`;
    // A full-height, invisible target so thin or empty hours still show their tooltip.
    const group = svg('g', { class: 'water-hour' }, tip);
    group.append(svg('rect', { class: 'water-hit', x: hour * slot, y: 0, width: slot, height: chartH }));
    if (!future) {
      const barH = max > 0 && value > 0 ? Math.max(2, (value / max) * (chartH - 2)) : 0;
      if (barH > 0) {
        const cls = hour === currentHour ? 'water-bar water-bar--now' : 'water-bar';
        group.append(svg('rect', { class: cls, x, y: chartH - barH, width: barW, height: barH, rx: Math.min(2, barW / 3) }));
      }
    }
    root.append(group);
  });
  for (const hour of [0, 6, 12, 18]) {
    const label = svg('text', { class: 'water-tick', x: hour * slot + 1, y: H - 2 });
    label.textContent = hour === 0 ? '12a' : hour === 12 ? '12p' : `${hour % 12}${hour < 12 ? 'a' : 'p'}`;
    root.append(label);
  }
  box.replaceChildren(root);
}
