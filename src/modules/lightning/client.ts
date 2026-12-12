import { defineClientModule, formatRelativeTime, h, moduleHeader } from '../../client/dashboard/module-api.js';
import type { LightningData, LightningStrikeView } from './types.js';
import './lightning.css';

const SVG = 'http://www.w3.org/2000/svg';
/** Strikes are recoloured this often as they age. */
const AGE_MS = 15_000;
/** Strike colours by age, newest first (lightningmaps-style: white, yellow, orange, red). */
const AGE_COLOURS: [maxMinutes: number, colour: string][] = [
  [1, '#ffffff'],
  [5, '#fff200'],
  [10, '#ffb000'],
  [20, '#ff6a00'],
  [Infinity, '#e0201b'],
];

const CROSS = 'M-18 0H18M0 -18V18';

type OkData =Extract<LightningData, { status: 'ok' }>;

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

export default defineClientModule<LightningData>({
  id: 'lightning',
  mount(el) {
    let data: OkData | null = null;
    let staticKey = '';
    let strikeLayer: SVGGElement | null = null;
    let header: HTMLElement | null = null;
    let info: HTMLElement | null = null;

    /** Rebuilds the parts that only change with settings or tiles: the map, circles and marker. */
    const renderStatic = (d: OkData) => {
      header = h('header', 'module-header');
      const area = h('div', 'lightning-map');
      const root = svg('svg', { viewBox: '0 0 1000 1000', preserveAspectRatio: 'xMidYMid meet' });
      root.classList.add('lightning-svg');
      const tiles = svg('g', {});
      tiles.setAttribute('class', d.map?.dark ? 'lightning-tiles lightning-tiles--dark' : 'lightning-tiles');
      for (const t of d.map?.tiles ?? []) {
        // A hair of overlap hides seams between tiles when scaled.
        tiles.append(svg('image', { href: t.url, x: t.left, y: t.top, width: t.size + 0.5, height: t.size + 0.5 }));
      }
      root.append(tiles);
      if (d.nearbyRadius > 0) root.append(ring(d.nearbyRadius, 'lightning-ring lightning-ring--nearby'));
      if (d.alertRadius > 0) root.append(ring(d.alertRadius, 'lightning-ring lightning-ring--alert'));
      strikeLayer = svg('g', {});
      root.append(strikeLayer);
      const marker = svg('circle', { cx: 500, cy: 500, r: 9 });
      marker.classList.add('lightning-home');
      root.append(marker);
      area.append(root);

      info = h('div', 'lightning-info text-sm');
      area.append(info);
      if (d.map) area.append(h('div', 'lightning-attribution', d.map.attribution));
      if (!d.map) area.append(h('div', 'module-message muted lightning-loading', d.error ? `⚠ ${d.error}` : 'Loading map…'));

      const body = h('div', 'module-body lightning-body');
      body.append(area);
      if (d.map && d.error) body.append(h('div', 'text-sm warn', `⚠ ${d.error}`));
      el.replaceChildren(header, body);
    };

    /** Redraws strikes (coloured by age), the header and the summary line. */
    const renderLive = () => {
      if (!data || !strikeLayer || !header || !info) return;
      const now = Date.now();
      const historyMs = data.historyMinutes * 60_000;
      strikeLayer.replaceChildren(...data.strikes.filter((s) => now - s.time < historyMs).map((s) => strikeMark(s, now, historyMs)));

      header.replaceChildren(...moduleHeader('Lightning', '⚡').childNodes);
      if (data.nearbyCount > 0) {
        const badge = h('span', 'badge', String(data.nearbyCount));
        badge.title = `${data.nearbyCount} strikes within ${data.nearbyKm} km`;
        header.append(badge);
      }
      if (!data.connected) header.append(h('span', 'warn lightning-offline', '⚠ Offline'));

      const nearest = data.nearest && now - data.nearest.time < historyMs ? data.nearest : null;
      info.textContent = nearest
        ? `Nearest ${nearest.km < 1 ? '<1' : nearest.km} km ${nearest.direction} · ${formatRelativeTime(nearest.time, now)}`
        : `No lightning in the last ${data.historyMinutes} min`;
    };

    const timer = setInterval(renderLive, AGE_MS);

    return {
      update(next) {
        if (next.status !== 'ok') {
          data = null;
          staticKey = '';
          el.replaceChildren(moduleHeader('Lightning', '⚡'), h('div', 'module-body module-message muted', 'Loading…'));
          return;
        }
        data = next;
        const key = JSON.stringify([next.map, next.nearbyRadius, next.alertRadius, next.error]);
        if (key !== staticKey) {
          staticKey = key;
          renderStatic(next);
        }
        renderLive();
      },
      destroy: () => clearInterval(timer),
    };
  },
});

function ring(r: number, className: string): SVGCircleElement {
  const c = svg('circle', { cx: 500, cy: 500, r });
  c.setAttribute('class', className);
  return c;
}

function strikeMark(s: LightningStrikeView, now: number, historyMs: number): SVGElement {
  const minutes = (now - s.time) / 60_000;
  const colour = AGE_COLOURS.find(([max]) => minutes < max)![1];
  const g = svg('g', { transform: `translate(${s.x} ${s.y})`, opacity: (1 - 0.6 * Math.min(1, (now - s.time) / historyMs)).toFixed(2) });
  if (minutes < 1) {
    const pulse = svg('circle', { r: 20, fill: 'none', stroke: colour });
    pulse.setAttribute('class', 'lightning-pulse');
    g.append(pulse);
  }
  // A dark outline under the cross keeps it visible on light map styles.
  const outline = svg('path', { d: CROSS });
  outline.setAttribute('class', 'lightning-strike-outline');
  const mark = svg('path', { d: CROSS, stroke: colour });
  mark.setAttribute('class', 'lightning-strike');
  g.append(outline, mark);
  return g;
}
