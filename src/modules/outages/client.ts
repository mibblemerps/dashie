import { defineClientModule, h, moduleHeader } from '../../client/dashboard/module-api.js';
import type { OutageRow, OutagesData } from './types.js';
import './outages.css';

export default defineClientModule<OutagesData>({
  id: 'outages',
  mount(el) {
    let current: OutagesData | null = null;
    const render = () => {
      if (current) el.replaceChildren(...renderData(current));
    };
    // Re-render now and then so a "Tomorrow" ETA becomes a plain time once the day turns over.
    const timer = setInterval(render, 60_000);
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

function renderData(data: OutagesData): HTMLElement[] {
  const header = moduleHeader('Power outages', '🔌');
  switch (data.status) {
    case 'loading':
      return [header, h('div', 'module-body module-message muted', 'Loading…')];
    case 'error':
      return [header, h('div', 'module-body module-message danger', data.message)];
  }

  if (data.error) {
    const stale = h('span', 'outages-stale warn', '⚠');
    stale.title = `Couldn't refresh: ${data.error}`;
    header.append(stale);
  }

  const body = h('div', 'module-body outages-body');

  const stats = h('div', 'outages-stats');
  stats.append(stat(String(data.count), data.count === 1 ? 'outage in SA' : 'outages in SA'));
  stats.append(stat(data.customers.toLocaleString(), 'customers off'));
  if (data.hasHome && data.nearestKm !== null) {
    const { value, unit } = splitKm(data.nearestKm);
    stats.append(stat(value, 'nearest', unit));
  }
  body.append(stats);

  if (data.hasHome) {
    const radius = `${formatNumber(data.radiusKm)} km`;
    const near = data.nearCount > 0;
    const status = h('div', `outages-status text-sm ${near ? 'danger' : 'muted'}`);
    status.append(
      h('span', `outages-dot${near ? ' outages-dot--near' : ''}`),
      h(
        'span',
        undefined,
        near
          ? `${data.nearCount} ${data.nearCount === 1 ? 'outage' : 'outages'} within ${radius} of home`
          : `Nothing within ${radius} of home`,
      ),
    );
    body.append(status);
  }

  if (data.items.length > 0) {
    const anyDistance = data.items.some((it) => it.distanceKm !== null);
    body.append(h('div', 'outages-caption text-sm muted', anyDistance ? 'Nearest first' : 'Most customers first'));
    const list = h('ul', 'list outages-list');
    list.append(...data.items.map(renderRow));
    body.append(list);
    if (data.count > data.items.length) body.append(h('div', 'text-sm muted', `+${data.count - data.items.length} more`));
  } else {
    body.append(h('div', 'module-message muted', 'No outages'));
  }
  return [header, body];
}

function stat(value: string, label: string, unit?: string): HTMLElement {
  const el = h('div', 'outages-stat');
  const num = h('div', 'outages-stat-value text-lg', value);
  if (unit) num.append(h('span', 'outages-stat-unit muted', unit));
  el.append(num, h('div', 'outages-stat-label text-sm muted', label));
  return el;
}

function renderRow(it: OutageRow): HTMLElement {
  const item = h('li', `list-item outages-item${it.near ? ' highlight' : ''}`);
  const name = h('span', 'outages-name');
  name.append(h('span', 'outages-suburb', it.suburbs));
  name.append(h('span', 'outages-customers muted', ` · ${it.customers.toLocaleString()} ${it.customers === 1 ? 'customer' : 'customers'}`));
  if (it.planned) name.append(h('span', 'outages-planned muted', ' · planned'));
  if (it.reason && it.reason !== 'To be investigated') name.title = it.reason;

  const right = h('span', 'outages-right text-sm muted');
  if (it.etaTime !== null) right.append(h('span', 'outages-eta', `ETA ${formatEta(it.etaTime)}`));
  if (it.distanceKm !== null) {
    const { value, unit } = splitKm(it.distanceKm);
    right.append(h('span', 'outages-distance', `${value} ${unit}`));
  }
  item.append(name, right);
  return item;
}

function splitKm(km: number): { value: string; unit: string } {
  if (km < 1) return { value: String(Math.round(km * 1000 / 10) * 10), unit: 'm' };
  return { value: km < 10 ? km.toFixed(1) : String(Math.round(km)), unit: 'km' };
}

function formatNumber(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

/** "9:00 pm" today, "Tomorrow 9:00 am", or "Mon 9:00 am" further out. */
function formatEta(epochMs: number, now = new Date()): string {
  const eta = new Date(epochMs);
  const time = eta.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const days = Math.round((startOfDay(eta) - startOfDay(now)) / 86_400_000);
  if (days === 0) return time;
  if (days === 1) return `Tomorrow ${time}`;
  if (days > 1 && days < 7) return `${eta.toLocaleDateString(undefined, { weekday: 'short' })} ${time}`;
  return `${eta.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} ${time}`;
}

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}
