import { defineClientModule, formatRelativeTime, h, moduleHeader } from '../../client/dashboard/module-api.js';
import type { Alert } from '../../shared/types.js';
import type { AlertsData } from './types.js';
import './alerts.css';

export default defineClientModule<AlertsData>({
  id: 'alerts',
  mount(el) {
    let current: AlertsData | null = null;
    const render = () => {
      if (!current) return;
      const { alerts, total, showImages } = current;
      const header = moduleHeader('Alerts', '🔔');
      if (total > 0) header.append(h('span', 'badge', String(total)));

      const body = h('div', 'module-body alerts-body');
      if (alerts.length === 0) {
        body.append(h('div', 'module-message muted', 'No alerts'));
      } else {
        const list = h('ul', 'list');
        list.append(...alerts.map((alert) => renderAlert(alert, showImages)));
        body.append(list);
        if (total > alerts.length) body.append(h('div', 'text-sm muted', `+${total - alerts.length} more`));
      }
      el.replaceChildren(header, body);
    };

    // Re-render periodically so "5m ago" stays accurate.
    const timer = setInterval(render, 30_000);
    return {
      update(data) {
        current = data;
        render();
      },
      destroy() {
        clearInterval(timer);
      },
    };
  },
});

function renderAlert(alert: Alert, showImages: boolean): HTMLElement {
  const item = h('li', `list-item alert${alert.persistent ? ' highlight' : ''}`);
  const top = h('div', 'alert-top');
  top.append(
    h('span', 'alert-icon', alert.icon),
    h('span', 'alert-name', alert.name),
    h('span', `alert-time text-sm ${alert.persistent ? 'accent' : 'muted'}`, alert.persistent ? 'Now' : formatRelativeTime(alert.time)),
  );
  item.append(top);
  if (alert.body) item.append(h('div', 'alert-body text-sm muted', alert.body));
  if (showImages && alert.image) {
    const img = h('img', 'alert-image');
    img.src = alert.image;
    img.alt = '';
    img.loading = 'lazy';
    item.append(img);
  }
  return item;
}
