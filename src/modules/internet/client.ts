import { defineClientModule, h, moduleHeader } from '../../client/dashboard/module-api.js';
import type { InternetData, InternetDay, InternetUsage } from './types.js';
import { formatBytes } from './format.js';
import './internet.css';

const SVG = 'http://www.w3.org/2000/svg';

export default defineClientModule<InternetData>({
  id: 'internet',
  mount(el) {
    /** Redraws the chart for the space it has; rerun on resize. */
    let fit: (() => void) | null = null;
    const resize = new ResizeObserver(() => fit?.());

    return {
      update(data) {
        resize.disconnect();
        fit = null;
        const header = moduleHeader('Internet', '🌐');
        if (data.status === 'loading') {
          el.replaceChildren(header, h('div', 'module-body module-message muted', 'Loading…'));
          return;
        }
        if (data.status === 'error') {
          el.replaceChildren(header, h('div', 'module-body module-message danger', data.message));
          return;
        }
        if (data.error || data.problem) {
          const stale = h('span', 'internet-stale warn', '⚠');
          stale.title = [data.error && `Couldn't refresh: ${data.error}`, data.problem].filter(Boolean).join('\n');
          header.append(stale);
        }
        const body = h('div', 'module-body internet-body');
        body.append(renderStats(data));
        if (data.days) {
          const days = data.days;
          const box = h('div', 'internet-chart');
          const total = days.reduce((sum, d) => sum + d.bytes, 0);
          body.append(section('internet-week', 'Last 7 days · usage per day', `${formatBytes(total)} in total`, box));
          fit = () => renderChart(box, days);
          resize.observe(box);
        }
        const split = renderSplit(data);
        if (split) body.append(split);
        const billing = renderBilling(data);
        if (billing) body.append(billing);
        el.replaceChildren(header, body);
        fit?.();
      },
      destroy() {
        resize.disconnect();
      },
    };
  },
});

const amount = (bytes: number | null) => (bytes === null ? '—' : formatBytes(bytes));

function stat(value: string, label: string): HTMLElement {
  const el = h('div', 'internet-stat');
  el.append(h('div', 'internet-stat-value text-lg', value), h('div', 'internet-stat-label text-sm muted', label));
  return el;
}

function renderStats(data: InternetUsage): HTMLElement {
  const row = h('div', 'internet-stats');
  const today = data.days?.at(-1)?.bytes ?? null;
  const yesterday = data.days?.at(-2)?.bytes ?? null;
  row.append(
    stat(amount(data.cycle), 'used this cycle'),
    stat(amount(today), yesterday === null ? 'today' : `today · ${formatBytes(yesterday)} yesterday`),
    stat(amount(data.year), 'this year'),
  );
  return row;
}

/** A captioned block: title on the left, a note on the right, then its content. */
function section(cls: string, title: string, note: string, ...content: HTMLElement[]): HTMLElement {
  const el = h('div', `internet-section ${cls}`);
  const caption = h('div', 'internet-caption text-sm muted');
  caption.append(h('span', 'internet-caption-title', title), h('span', 'internet-caption-note', note));
  el.append(caption, ...content);
  return el;
}

function renderSplit(data: InternetUsage): HTMLElement | null {
  if (data.downloaded === null || data.uploaded === null) return null;
  const total = data.downloaded + data.uploaded;
  const downShare = total > 0 ? data.downloaded / total : 0.5;
  const pct = (share: number) => `${Math.round(share * 100)}%`;

  const bar = h('div', 'internet-split text-sm');
  const down = h('div', 'internet-split-down', 'Down');
  const up = h('div', 'internet-split-up', 'Up');
  down.style.flexGrow = String(downShare);
  up.style.flexGrow = String(1 - downShare);
  bar.append(down, up);

  const legend = h('div', 'internet-legend');
  const item = (cls: string, name: string, bytes: number, share: number) => {
    const el = h('div', 'internet-legend-item');
    el.append(
      h('span', `internet-swatch ${cls}`),
      h('span', 'internet-legend-name', name),
      h('span', 'internet-legend-value', formatBytes(bytes)),
      h('span', 'internet-legend-pct muted', pct(share)),
    );
    return el;
  };
  legend.append(
    item('internet-swatch--down', 'Downloaded', data.downloaded, downShare),
    item('internet-swatch--up', 'Uploaded', data.uploaded, 1 - downShare),
  );
  const el = section('internet-updown', 'Download / upload · this cycle', '', bar, legend);
  return el;
}

function renderBilling(data: InternetUsage): HTMLElement | null {
  const b = data.billing;
  if (!b) return null;
  const meter = h('div', 'meter internet-meter');
  const fill = h('div', 'meter-fill internet-meter-fill');
  fill.style.width = `${(b.day / b.length) * 100}%`;
  meter.append(fill);
  const left = `${b.daysLeft} ${b.daysLeft === 1 ? 'day' : 'days'} left`;
  const content: HTMLElement[] = [meter];
  if (b.perDay !== null && b.projected !== null) {
    content.push(
      h(
        'div',
        'internet-pace text-sm muted',
        `Averaging ${formatBytes(b.perDay)}/day · on track for ${formatBytes(b.projected)} this cycle`,
      ),
    );
  }
  return section('internet-billing', 'Billing cycle', `day ${b.day} of ${b.length} · ${left}`, ...content);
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

/** A round step (1, 2, 2.5 or 5 × 10ⁿ) that splits `max` into about two gridlines. */
function niceStep(max: number): number {
  const rough = max / 2;
  const pow = 10 ** Math.floor(Math.log10(rough));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * pow >= rough) return m * pow;
  return 10 * pow;
}

/** Gridline labels all in one unit, so they line up: "0 GB", "500 GB", "1,000 GB". */
function tickLabel(bytes: number, step: number): string {
  const units: [number, string][] = [
    [1e12, 'TB'],
    [1e9, 'GB'],
    [1e6, 'MB'],
    [1e3, 'KB'],
  ];
  const [scale, unit] = units.find(([s]) => step >= s) ?? [1, 'B'];
  return `${(bytes / scale).toLocaleString('en-AU', { maximumFractionDigits: 1 })} ${unit}`;
}

/** Seven daily bars with round gridlines; today's bar is brightest. */
function renderChart(box: HTMLElement, days: InternetDay[]) {
  const W = box.clientWidth;
  const H = box.clientHeight;
  if (W < 60 || H < 40) {
    box.replaceChildren();
    return;
  }
  const fontPx = parseFloat(getComputedStyle(box).fontSize) || 12;
  const max = Math.max(...days.map((d) => d.bytes), 0);
  const step = max > 0 ? niceStep(max) : 1e9;
  const top = Math.max(step, Math.ceil(max / step) * step);
  const ticks: number[] = [];
  for (let v = 0; v <= top + step / 2; v += step) ticks.push(v);

  const labels = ticks.map((t) => tickLabel(t, step));
  const axisW = Math.max(...labels.map((l) => l.length)) * fontPx * 0.58 + fontPx * 0.5;
  const axisH = fontPx * 1.5;
  const padTop = fontPx * 0.6;
  const chartH = H - axisH - padTop;
  const chartW = W - axisW;
  const y = (v: number) => padTop + chartH - (v / top) * chartH;

  const root = svg('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}` });
  ticks.forEach((t, i) => {
    const ty = Math.round(y(t)) + 0.5;
    root.append(svg('line', { class: 'internet-grid', x1: axisW, x2: W, y1: ty, y2: ty }));
    const label = svg('text', { class: 'internet-tick', x: axisW - fontPx * 0.4, y: ty, 'text-anchor': 'end', 'dominant-baseline': 'middle' });
    label.textContent = labels[i]!;
    root.append(label);
  });

  const slot = chartW / days.length;
  const barW = Math.min(slot * 0.62, fontPx * 3.2);
  days.forEach((d, i) => {
    const x = axisW + i * slot;
    const group = svg('g', { class: 'internet-day' }, `${d.label}: ${formatBytes(d.bytes)}`);
    group.append(svg('rect', { class: 'internet-hit', x, y: padTop, width: slot, height: chartH }));
    const barH = top > 0 && d.bytes > 0 ? Math.max(2, (d.bytes / top) * chartH) : 0;
    if (barH > 0) {
      const cls = i === days.length - 1 ? 'internet-bar internet-bar--today' : 'internet-bar';
      group.append(
        svg('rect', { class: cls, x: x + (slot - barW) / 2, y: y(0) - barH, width: barW, height: barH, rx: Math.min(3, barW / 4) }),
      );
    }
    const label = svg('text', { class: 'internet-tick', x: x + slot / 2, y: H - fontPx * 0.3, 'text-anchor': 'middle' });
    label.textContent = d.label;
    group.append(label);
    root.append(group);
  });
  box.replaceChildren(root);
}
