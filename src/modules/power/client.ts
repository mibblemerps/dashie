import { defineClientModule, h, moduleHeader } from '../../client/dashboard/module-api.js';
import { formatWatts } from './feed.js';
import type { PowerData, PowerReading } from './types.js';
import './power.css';

type OkData = Extract<PowerData, { status: 'ok' }>;

const HOUSE_COLOR = '#8a93a6';
const UNTRACKED_COLOR = '#5b6475';
/** Below this a flow isn't worth a line in the chart or the list. */
const MIN_W = 1;

let instances = 0;

export default defineClientModule<PowerData>({
  id: 'power',
  mount(el) {
    // Gradient IDs are document-wide, so keep each card's apart.
    const idPrefix = `power${++instances}-`;
    /** Lays out the chart or list for the space it has; rerun on resize. */
    let fit: (() => void) | null = null;
    const resize = new ResizeObserver(() => fit?.());

    return {
      update(data) {
        resize.disconnect();
        fit = null;
        const header = moduleHeader('Power', '⚡');
        if (data.status === 'loading') {
          el.replaceChildren(header, h('div', 'module-body module-message muted', 'Loading…'));
          return;
        }
        if (data.status === 'error') {
          el.replaceChildren(header, h('div', 'module-body module-message danger', data.message));
          return;
        }
        if (data.error) {
          const stale = h('span', 'power-stale warn', '⚠');
          stale.title = `Couldn't refresh: ${data.error}`;
          header.append(stale);
        }
        const body = h('div', 'module-body power-body');
        body.append(renderStats(data));
        let box: HTMLElement;
        if (data.view === 'list') {
          box = renderList(data);
          fit = () => fitList(box);
        } else {
          box = h('div', 'power-chart');
          fit = () => renderSankey(box, data, idPrefix);
        }
        body.append(box);
        el.replaceChildren(header, body);
        resize.observe(box);
        fit();
      },
      destroy() {
        resize.disconnect();
      },
    };
  },
});

function renderStats(d: OkData): HTMLElement {
  const stats = h('div', 'power-stats');
  stats.append(stat(formatWatts(d.house), 'using now'));
  const cost = `$${Math.abs(d.costPerHour).toFixed(2)}`;
  stats.append(stat(cost, d.costPerHour < 0 ? 'per hour earned' : d.tariffName ? `per hour · ${d.tariffName.toLowerCase()}` : 'per hour'));
  if (d.solarShare !== null) stats.append(stat(`${Math.round(d.solarShare * 100)}%`, 'from solar'));
  return stats;
}

function stat(value: string, label: string): HTMLElement {
  const el = h('div', 'power-stat');
  el.append(h('div', 'power-stat-value text-lg', value), h('div', 'power-stat-label text-sm muted', label));
  return el;
}

// ---------- list ----------

function renderList(d: OkData): HTMLElement {
  const devices = d.groups
    .flatMap((g) => g.devices.map((dev) => ({ ...dev, group: g.name, color: g.color })))
    .filter((dev) => dev.w >= MIN_W)
    .sort((a, b) => b.w - a.w);
  if (devices.length === 0) return h('div', 'module-message muted', 'Nothing drawing power');

  const top = devices[0]!.w;
  const list = h('ul', 'list power-list');
  for (const dev of devices.slice(0, d.maxShown)) {
    const item = h('li', `list-item power-item${dev.untracked ? ' power-item--untracked' : ''}`);
    item.title = `${dev.name}${dev.room ? ` (${dev.room})` : ''} · ${dev.group} · ${share(dev.w, d.house)} of house`;
    const dot = h('span', 'power-dot');
    dot.style.background = dev.untracked ? UNTRACKED_COLOR : dev.color;
    const name = h('span', 'power-name');
    name.append(h('span', 'power-device', dev.name));
    if (dev.room) name.append(h('span', 'power-room muted', ` · ${dev.room}`));
    const value = h('span', 'power-value', formatWatts(dev.w));
    const bar = h('span', 'power-bar');
    const fill = h('span', 'power-bar-fill');
    fill.style.width = `${(dev.w / top) * 100}%`;
    fill.style.background = dev.untracked ? UNTRACKED_COLOR : dev.color;
    bar.append(fill);
    item.append(dot, name, value, bar);
    list.append(item);
  }
  const wrap = h('div', 'power-list-wrap');
  wrap.dataset.total = String(devices.length);
  wrap.append(list, h('div', 'power-more text-sm muted'));
  return wrap;
}

/** Hides rows that don't fit whole, and says how many devices aren't shown. */
function fitList(wrap: HTMLElement) {
  const items = [...wrap.querySelectorAll<HTMLElement>('.power-item')];
  const more = wrap.querySelector<HTMLElement>('.power-more');
  if (!more) return;
  const total = Number(wrap.dataset.total);
  const update = (shown: number) => {
    more.textContent = total > shown ? `+${total - shown} more` : '';
  };
  for (const it of items) it.hidden = false;
  update(items.length);
  let shown = items.length;
  // Drop rows from the bottom until the list (and its "+N more" line) fits.
  while (shown > 1 && wrap.scrollHeight > wrap.clientHeight + 1) {
    items[--shown]!.hidden = true;
    update(shown);
  }
}

function share(w: number, house: number): string {
  return house > 0 ? `${Math.round((w / house) * 100)}%` : '0%';
}

// ---------- sankey ----------

interface Node {
  name: string;
  room?: string;
  w: number;
  color: string;
  parent?: Node;
  faded?: boolean;
  x: number;
  y: number;
  h: number;
  /** Next free y for outgoing and incoming links. */
  out: number;
  in: number;
}

const SVG = 'http://www.w3.org/2000/svg';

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

/**
 * Grid and solar → house → groups → devices, after the tracker's own "Live power" chart.
 * The device column is left out when the cell is too small to label it.
 */
function renderSankey(box: HTMLElement, d: PowerReading, idPrefix: string) {
  const W = box.clientWidth;
  const H = box.clientHeight;
  if (W < 50 || H < 30) {
    box.replaceChildren();
    return;
  }
  const fontPx = parseFloat(getComputedStyle(box).fontSize) || 14;
  const rowPx = fontPx * 1.15;
  const node = (n: Omit<Node, 'x' | 'y' | 'h' | 'out' | 'in'>): Node => ({ ...n, x: 0, y: 0, h: 0, out: 0, in: 0 });

  const sources = d.sources.filter((s) => s.w >= MIN_W).map((s) => node({ name: s.name, w: s.w, color: s.color }));
  const house = node({ name: 'House', w: d.house + d.exportW, color: HOUSE_COLOR });
  const groups: Node[] = [];
  const devices: Node[] = [];
  if (d.exportW >= MIN_W) groups.push(node({ name: 'Exported', w: d.exportW, color: d.exportColor, parent: house }));
  for (const g of d.groups) {
    if (g.w < MIN_W) continue;
    const gn = node({ name: g.name, w: g.w, color: g.color, parent: house });
    groups.push(gn);
    const kids = g.devices
      .filter((c) => c.w >= MIN_W)
      .sort((a, b) => Number(a.untracked) - Number(b.untracked) || b.w - a.w);
    for (const c of kids) {
      devices.push(node({ name: c.name, room: c.room, w: c.w, color: c.untracked ? UNTRACKED_COLOR : g.color, parent: gn, faded: c.untracked }));
    }
  }
  if (house.w < MIN_W) {
    box.replaceChildren(h('div', 'module-message muted', 'Nothing drawing power'));
    return;
  }

  const showDevices = devices.length > 0 && W >= fontPx * 26 && devices.length * rowPx <= H;
  const cols = [sources, [house], groups, showDevices ? devices : []].filter((c) => c.length > 0);
  // Room for the last column's labels, which hang off the right edge of their nodes.
  const measure = textMeasurer(box);
  const labelW = Math.min(W * 0.5, Math.max(...cols.at(-1)!.map((n) => measure(`${n.name} ${formatWatts(n.w)}`))) + 8);

  const nodeW = Math.max(6, fontPx * 0.6);
  const gap = Math.max(3, Math.min(8, (H * 0.25) / Math.max(...cols.map((c) => c.length))));
  const span = Math.max(1, W - labelW - nodeW);
  const xs = cols.map((_, i) => (cols.length > 1 ? (span * i) / (cols.length - 1) : 0));
  const k = Math.min(
    ...cols.map((c) => (H - gap * (c.length - 1) - 2 * c.length) / Math.max(1, c.reduce((a, n) => a + n.w, 0))),
  );
  cols.forEach((col, ci) => {
    const hs = col.map((n) => Math.max(2, n.w * k));
    const total = hs.reduce((a, b) => a + b, 0) + gap * (col.length - 1);
    let y = (H - total) / 2;
    col.forEach((n, i) => {
      const nh = hs[i]!;
      Object.assign(n, { x: xs[ci]!, y, h: nh, out: y, in: y });
      y += nh + gap;
    });
  });

  const root = svg('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}` });
  const defs = svg('defs', {});
  const links = svg('g', { class: 'power-links' });
  const pairs: [Node, Node][] = [
    ...sources.map((s): [Node, Node] => [s, house]),
    ...groups.map((g): [Node, Node] => [house, g]),
    ...(showDevices ? devices.map((c): [Node, Node] => [c.parent!, c]) : []),
  ];
  pairs.forEach(([a, b], i) => {
    const flowW = Math.min(a === house ? b.w : a.w, b.w);
    const t = Math.max(1, flowW * k);
    const x0 = a.x + nodeW;
    const x1 = b.x;
    const xm = (x0 + x1) / 2;
    const y0 = a.out;
    const y1 = b.in;
    a.out += t;
    b.in += t;
    const id = `${idPrefix}${i}`;
    const grad = svg('linearGradient', { id, gradientUnits: 'userSpaceOnUse', x1: x0, x2: x1, y1: 0, y2: 0 });
    grad.append(svg('stop', { offset: 0, 'stop-color': a.color }), svg('stop', { offset: 1, 'stop-color': b.color }));
    defs.append(grad);
    links.append(
      svg(
        'path',
        {
          class: 'power-link',
          fill: `url(#${id})`,
          d: `M${x0},${y0}C${xm},${y0} ${xm},${y1} ${x1},${y1}L${x1},${y1 + t}C${xm},${y1 + t} ${xm},${y0 + t} ${x0},${y0 + t}Z`,
        },
        `${a.name} → ${b.name}: ${formatWatts(flowW)} · ${share(flowW, d.house)} of house`,
      ),
    );
  });

  const nodes = svg('g', {});
  const labels = svg('g', {});
  for (const col of cols) {
    // Nudge labels apart so small neighbours don't overlap, then back up if they run off the bottom.
    const ys = col.map((n) => n.y + n.h / 2);
    for (let i = 1; i < ys.length; i++) ys[i] = Math.max(ys[i]!, ys[i - 1]! + rowPx);
    const over = ys.length ? ys[ys.length - 1]! - (H - rowPx / 2) : 0;
    if (over > 0) {
      ys[ys.length - 1] = ys[ys.length - 1]! - over;
      for (let i = ys.length - 2; i >= 0; i--) ys[i] = Math.min(ys[i]!, ys[i + 1]! - rowPx);
    }
    col.forEach((n, i) => {
      const tip = `${n.name}${n.room ? ` (${n.room})` : ''}: ${formatWatts(n.w)} · ${share(n.w, d.house)} of house`;
      nodes.append(svg('rect', { class: 'power-node', x: n.x, y: n.y, width: nodeW, height: n.h, rx: 2, fill: n.color }, tip));
      const label = svg('text', { class: n.faded ? 'power-label power-label--faded' : 'power-label', x: n.x + nodeW + 4, y: ys[i]!, dy: '0.35em' }, tip);
      label.prepend(`${n.name} `);
      const val = svg('tspan', { class: 'power-label-value' });
      val.textContent = formatWatts(n.w);
      label.insertBefore(val, label.lastChild);
      labels.append(label);
    });
  }

  root.append(defs, links, nodes, labels);
  box.replaceChildren(root);
}

let canvas: HTMLCanvasElement | null = null;

/** Width in px of text set in `el`'s font. */
function textMeasurer(el: HTMLElement): (text: string) => number {
  const style = getComputedStyle(el);
  const ctx = (canvas ??= document.createElement('canvas')).getContext('2d');
  if (!ctx) return (text) => text.length * parseFloat(style.fontSize) * 0.6;
  ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  return (text) => ctx.measureText(text).width;
}
