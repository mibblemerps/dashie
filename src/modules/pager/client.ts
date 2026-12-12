import { defineClientModule, formatRelativeTime, h, moduleHeader } from '../../client/dashboard/module-api.js';
import type { IncidentStatus, PagerData, PagerRow } from './types.js';
import './pager.css';

export default defineClientModule<PagerData>({
  id: 'pager',
  mount(el) {
    let current: PagerData | null = null;
    const render = () => {
      if (current) el.replaceChildren(...renderData(current));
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

function renderData(data: PagerData): HTMLElement[] {
  const header = moduleHeader('Pager', '📟');
  switch (data.status) {
    case 'loading':
      return [header, h('div', 'module-body module-message muted', 'Loading…')];
    case 'error':
      return [header, h('div', 'module-body module-message danger', data.message)];
  }

  if (data.error) {
    const stale = h('span', 'pager-stale warn', '⚠');
    stale.title = `Couldn't refresh: ${data.error}`;
    header.append(stale);
  }
  if (data.total > 0) header.append(h('span', 'badge', String(data.total)));

  const body = h('div', 'module-body pager-body');
  body.append(h('div', 'pager-summary text-sm muted', data.summary));
  if (data.items.length === 0) {
    body.append(h('div', 'module-message muted', 'No pages'));
  } else {
    const list = h('ul', 'list pager-list');
    list.append(...data.items.map((it) => renderRow(it, data.showVehicles, data.showAircraft, data.showPaged)));
    body.append(list);
    if (data.total > data.items.length) body.append(h('div', 'text-sm muted', `+${data.total - data.items.length} more`));
  }
  return [header, body];
}

function renderRow(it: PagerRow, showVehicles: boolean, showAircraft: boolean, showPaged: boolean): HTMLElement {
  const item = h('li', `list-item pager-item${it.highlight ? ' highlight' : ''}`);

  const top = h('div', 'pager-top');
  const pill = pillFor(it);
  const title = h('span', 'pager-title');
  title.append(h('span', 'pager-type', it.title));
  if (it.location) title.append(h('span', 'pager-location muted', ` · ${it.location}`));
  top.append(
    h('span', `pager-pill pager-pill--${pill.tone}`, pill.text),
    title,
    h('span', 'pager-time text-sm muted', formatRelativeTime(it.firstTime)),
  );
  item.append(top);

  if (it.incident) item.append(statusLine(it.incident));

  const extra = [it.detail, ...it.notes].filter(Boolean);
  if (showPaged && it.kind !== 'info' && it.kind !== 'air' && it.sources.length) extra.push(`Paged: ${it.sources.join(', ')}`);
  if (extra.length) item.append(h('div', 'pager-detail text-sm muted', extra.join(' · ')));

  // An unmatched aircraft row is all about its aircraft, so it always shows them.
  if (it.aircraft.length && (showAircraft || it.kind === 'air')) {
    item.append(resourceLine('✈️', it.aircraft.join(', '), 'pager-aircraft accent'));
  }
  if (showVehicles && it.vehicles.length) {
    const label = it.vehicles.length > 1 ? `${it.vehicles.length} · ${it.vehicles.join(' ')}` : it.vehicles[0]!;
    item.append(resourceLine('🚒', label, 'pager-vehicles muted'));
  }
  return item;
}

/** "Going · 4 resources · 2 aircraft", from the CFS incidents feed. */
function statusLine(incident: IncidentStatus): HTMLElement {
  const line = h('div', 'pager-status text-sm');
  line.append(h('span', `pager-status-text ${statusTone(incident.status)}`, incident.status));
  const counts = [
    incident.ground ? `${incident.ground} ${incident.ground === 1 ? 'resource' : 'resources'}` : '',
    incident.aircraft ? `${incident.aircraft} aircraft` : '',
  ].filter(Boolean);
  if (counts.length) line.append(h('span', 'muted', ` · ${counts.join(' · ')}`));
  for (const warning of incident.warnings) line.append(h('span', 'warn', ` · ⚠ ${warning}`));
  return line;
}

function statusTone(status: string): string {
  switch (status.toLowerCase()) {
    case 'going':
      return 'danger';
    case 'contained':
      return 'warn';
    case 'controlled':
      return 'accent';
    default:
      return 'muted';
  }
}

function resourceLine(icon: string, text: string, className: string): HTMLElement {
  const line = h('div', `pager-resources text-sm ${className}`);
  line.append(h('span', 'pager-resources-icon', icon), h('span', 'pager-resources-text', text));
  return line;
}

function pillFor(it: PagerRow): { text: string; tone: 'danger' | 'warn' | 'accent' | 'muted' } {
  switch (it.kind) {
    case 'fire': {
      const level = it.level ?? 1;
      return { text: it.level === null ? 'FIRE' : `LVL ${level}`, tone: level >= 3 ? 'danger' : level === 2 ? 'warn' : 'accent' };
    }
    case 'ses':
      return { text: it.priority === null ? 'SES' : `SES P${it.priority}`, tone: 'muted' };
    case 'saas':
      return { text: it.priority === null ? 'SAAS' : `PR ${it.priority}`, tone: 'muted' };
    case 'air':
      return { text: 'AIR', tone: 'accent' };
    case 'info':
      return { text: 'INFO', tone: 'muted' };
  }
}
