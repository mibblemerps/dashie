import { describe, expect, it } from 'vitest';
import { AlertService, DEFAULT_TTL_MS, MAX_ALERTS, PERSISTENT_WINDOW_MS } from './alerts.js';

function setup() {
  let now = 1_000_000;
  const service = new AlertService(() => now);
  return { service, advance: (ms: number) => (now += ms) };
}

const base = { icon: '!', name: 'Test', body: 'body' };

describe('AlertService', () => {
  it('namespaces IDs by source and updates on re-raise', () => {
    const { service } = setup();
    service.raise('weather', { ...base, id: 'storm' });
    service.raise('weather', { ...base, id: 'storm', name: 'Updated' });
    service.raise('system', { ...base, id: 'storm' });
    expect(service.list().map((a) => [a.id, a.name]).sort()).toEqual([
      ['system:storm', 'Test'],
      ['weather:storm', 'Updated'],
    ]);
  });

  it('lists persistent alerts first, then newest first', () => {
    const { service, advance } = setup();
    service.raise('m', { ...base, id: 'old' });
    advance(1000);
    service.raise('m', { ...base, id: 'pinned', persistent: true });
    advance(1000);
    service.raise('m', { ...base, id: 'new' });
    expect(service.list().map((a) => a.id)).toEqual(['m:pinned', 'm:new', 'm:old']);
  });

  it('drops persistence after the window unless re-marked', () => {
    const { service, advance } = setup();
    service.raise('m', { ...base, id: 'a', persistent: true });
    service.raise('m', { ...base, id: 'b', persistent: true });

    advance(PERSISTENT_WINDOW_MS / 2);
    service.markPersistent('m', 'a');
    advance(PERSISTENT_WINDOW_MS / 2 + 1);
    service.sweep();

    const byId = Object.fromEntries(service.list().map((x) => [x.id, x.persistent]));
    expect(byId).toEqual({ 'm:a': true, 'm:b': false });
  });

  it('expires non-persistent alerts after their TTL', () => {
    const { service, advance } = setup();
    service.raise('m', { ...base, id: 'short', ttlMs: 5000 });
    service.raise('m', { ...base, id: 'default' });
    advance(5001);
    service.sweep();
    expect(service.list().map((a) => a.id)).toEqual(['m:default']);
    advance(DEFAULT_TTL_MS);
    service.sweep();
    expect(service.list()).toEqual([]);
  });

  it('caps the number of alerts, keeping persistent ones', () => {
    const { service, advance } = setup();
    service.raise('m', { ...base, id: 'keep', persistent: true });
    for (let i = 0; i < MAX_ALERTS + 5; i++) {
      advance(1);
      service.raise('m', { ...base, id: `n${i}` });
    }
    const ids = service.list().map((a) => a.id);
    expect(ids).toHaveLength(MAX_ALERTS);
    expect(ids).toContain('m:keep');
    expect(ids).not.toContain('m:n0');
  });

  it('notifies subscribers and supports clearing', () => {
    const { service } = setup();
    const seen: number[] = [];
    const unsubscribe = service.subscribe((alerts) => seen.push(alerts.length));
    service.raise('m', { ...base, id: 'a' });
    service.raise('m', { ...base, id: 'b' });
    service.clear('m', 'a');
    service.clearSource('m');
    unsubscribe();
    service.raise('m', { ...base, id: 'c' });
    expect(seen).toEqual([1, 2, 1, 0]);
  });
});
