import { defineClientModule, h, moduleHeader } from '../../client/dashboard/module-api.js';
import type { BomData, RadarView } from './types.js';
import './bom.css';

/** How long each frame shows, and how long the newest one is held before looping. */
const FRAME_MS = 500;
const HOLD_LAST_MS = 2500;

export default defineClientModule<BomData>({
  id: 'bom',
  mount(el) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    /** Frame URLs currently shown, so an update with the same frames doesn't restart the loop. */
    let shownKey = '';

    const stop = () => clearTimeout(timer);

    const renderRadar = (view: RadarView, raining: boolean, warnings: { icon: string; name: string }[], error?: string) => {
      const header = moduleHeader(view.name, raining ? '🌧️' : '📡');
      if (warnings.length) {
        const badge = h('span', 'badge', `${warnings.map((w) => w.icon).join('')} ${warnings.length}`);
        badge.title = warnings.map((w) => w.name).join('\n');
        header.append(badge);
      }

      const stack = h('div', 'bom-radar');
      for (const url of view.layersBelow) stack.append(layer(url));
      const frames = view.frames.map((f) => {
        const img = layer(f.url, 'bom-frame');
        stack.append(img);
        return img;
      });
      for (const url of view.layersAbove) stack.append(layer(url));
      if (view.marker) {
        const dot = h('i', 'bom-marker');
        dot.style.left = `${view.marker.x * 100}%`;
        dot.style.top = `${view.marker.y * 100}%`;
        stack.append(dot);
      }
      const time = h('span', 'bom-time text-sm');
      stack.append(time);

      const body = h('div', 'module-body bom-body');
      body.append(h('div', 'bom-frame-area'));
      body.firstElementChild!.append(stack);
      if (error) body.append(h('div', 'bom-error text-sm warn', `⚠ ${error}`));
      el.replaceChildren(header, body);

      // Loop through the frames, holding on the newest.
      let index = frames.length - 1;
      const show = () => {
        frames.forEach((img, i) => img.classList.toggle('bom-frame--shown', i === index));
        const frame = view.frames[index]!;
        time.textContent = new Date(frame.time).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
        time.classList.toggle('muted', index !== frames.length - 1);
      };
      const tick = () => {
        index = (index + 1) % frames.length;
        show();
        timer = setTimeout(tick, index === frames.length - 1 ? HOLD_LAST_MS : FRAME_MS);
      };
      show();
      stop();
      if (frames.length > 1) timer = setTimeout(tick, HOLD_LAST_MS);
    };

    return {
      update(data) {
        if (data.status !== 'ok' || !data.radar) {
          stop();
          shownKey = '';
          const message =
            data.status === 'loading' || (data.status === 'ok' && !data.error)
              ? 'Loading radar…'
              : `⚠ ${data.status === 'error' ? data.message : data.error}`;
          el.replaceChildren(moduleHeader('BOM radar', '📡'), h('div', 'module-body module-message muted', message));
          return;
        }
        const key = JSON.stringify([data.radar, data.raining, data.warnings, data.error]);
        if (key === shownKey) return;
        shownKey = key;
        renderRadar(data.radar, data.raining, data.warnings, data.error);
      },
      destroy: stop,
    };
  },
});

function layer(url: string, className = 'bom-layer'): HTMLImageElement {
  const img = h('img', className);
  img.src = url;
  img.alt = '';
  img.decoding = 'async';
  return img;
}
