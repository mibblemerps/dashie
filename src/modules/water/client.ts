import { defineClientModule, h, moduleHeader } from '../../client/dashboard/module-api.js';
import type { WaterData, WaterMeter } from './types.js';
import './water.css';

export default defineClientModule<WaterData>({
  id: 'water',
  mount(el) {
    return {
      update(data) {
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
        if (data.meters.length === 0) {
          body.classList.add('module-message', 'muted');
          body.textContent = 'Add water meters in Settings';
        } else {
          body.append(...data.meters.map(renderMeter));
        }
        el.replaceChildren(header, body);
      },
    };
  },
});

function renderMeter(m: WaterMeter): HTMLElement {
  const el = h('div', 'water-meter surface-alt');
  if (m.problem) el.title = m.problem;
  el.append(h('div', 'water-name', m.name));
  el.append(h('div', `water-flow text-lg${m.flowing ? ' accent' : ''}`, m.flow ?? '—'));
  el.append(h('div', 'water-label text-sm muted', m.flowing ? 'flowing now' : 'not flowing'));
  if (m.total !== null || m.problem) {
    el.append(h('div', 'water-total text-sm muted', `${m.total ?? '—'} total`));
  }
  return el;
}
