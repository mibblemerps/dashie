import { defineClientModule, h, moduleHeader } from '../../client/dashboard/module-api.js';
import type { RoomCard, RoomRow, RoomsData } from './types.js';
import './rooms.css';

/** "just now", "26 min ago", "2h ago", "3d ago". */
export function ago(time: number, now = Date.now()): string {
  const minutes = Math.floor(Math.max(0, now - time) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export default defineClientModule<RoomsData>({
  id: 'rooms',
  mount(el) {
    let current: RoomsData | null = null;
    const render = () => {
      const data = current;
      if (!data) return;
      const header = moduleHeader('Rooms', '⌂');
      if (data.status === 'loading') {
        el.replaceChildren(header, h('div', 'module-body module-message muted', 'Loading…'));
        return;
      }
      if (data.status === 'error') {
        el.replaceChildren(header, h('div', 'module-body module-message danger', data.message));
        return;
      }
      if (data.error) {
        const stale = h('span', 'rooms-stale warn', '⚠');
        stale.title = `Couldn't refresh: ${data.error}`;
        header.append(stale);
      }
      const body = h('div', 'module-body rooms-body');
      if (data.cards.length === 0) {
        body.classList.add('module-message', 'muted');
        body.textContent = 'Add rooms in Settings';
      } else {
        body.append(...data.cards.map(renderCard));
      }
      el.replaceChildren(header, body);
    };
    // Keeps "26 min ago" current between server updates.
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

function renderCard(card: RoomCard): HTMLElement {
  const el = h('div', 'rooms-card surface-alt');
  const title = h('div', 'rooms-card-title');
  title.append(h('span', 'rooms-card-name', card.name));
  if (card.temperature) title.append(h('span', 'rooms-card-temp text-lg', card.temperature));
  el.append(title);
  for (const row of card.rows) el.append(renderRow(row));
  return el;
}

function renderRow(row: RoomRow): HTMLElement {
  const el = h('div', 'rooms-row');
  if (row.problem) el.title = row.problem;
  el.append(h('span', 'rooms-label muted', row.label));
  const value = h('span', 'rooms-value');
  if (row.value === null) {
    value.append(h('span', 'muted', '—'));
  } else {
    if (row.dot) value.append(h('span', `rooms-dot rooms-dot--${row.dot}`));
    const main = h('span', row.pill ? 'rooms-pill' : '', row.value);
    if (row.tone) main.classList.add(toneClass(row.tone));
    value.append(main);
    if (row.detail) value.append(` ${row.detail}`);
    if (row.since !== undefined) value.append(h('span', 'muted', ` · ${ago(row.since)}`));
  }
  el.append(value);
  return el;
}

function toneClass(tone: NonNullable<RoomRow['tone']>): string {
  return tone === 'good' ? 'rooms-good' : tone;
}
