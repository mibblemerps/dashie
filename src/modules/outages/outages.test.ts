import { afterEach, describe, expect, it, vi } from 'vitest';
import { AlertService } from '../../server/alerts.js';
import type { ModuleContext } from '../../server/module-api.js';
import { distanceKm, haversineKm, parseAdelaideTime, parseLive, sortRows, type RawOutage } from './feed.js';
import { createOutagesModule } from './server.js';
import type { OutagesData } from './types.js';

// Trimmed from the real feed (12 Dec 2026).
const PROSPECT: RawOutage = {
  episode_id: 3218,
  is_planned: 0,
  start_time: '2026-12-09T12:19:35',
  est_restoration: '2026-12-12T21:00:00',
  final_customers: 39,
  reason: 'To be investigated',
  centroid_lat: -34.8832137329185,
  centroid_lng: 138.58517623862818,
  suburbs: 'Prospect',
  points: [
    { lat: -34.8837268472867, lng: 138.584435740171 },
    { lat: -34.882849919399355, lng: 138.5856502742714 },
    { lat: -34.88302895301224, lng: 138.58712529757437 },
  ],
};

const PLANNED: RawOutage = {
  episode_id: 4000,
  is_planned: 1,
  start_time: '2026-12-12T08:00:00',
  est_restoration: '2026-12-12T15:00:00',
  final_customers: 120,
  reason: 'Planned maintenance',
  centroid_lat: -35.1,
  centroid_lng: 138.5,
  suburbs: 'Morphett Vale',
  points: [],
};

const FAR: RawOutage = {
  episode_id: 5000,
  is_planned: 0,
  est_restoration: null,
  final_customers: 800,
  reason: 'Storm damage',
  centroid_lat: -34.0,
  centroid_lng: 138.0,
  suburbs: 'Port Wakefield',
};

// About 1.5 km south of the Prospect outage.
const HOME = { lat: -34.897, lng: 138.586 };

describe('feed', () => {
  it('reads Adelaide local time, including daylight saving', () => {
    // 12 Dec is ACDT (UTC+10:30); 12 Jun is ACST (UTC+9:30).
    expect(parseAdelaideTime('2026-12-12T21:00:00')).toBe(Date.UTC(2026, 11, 12, 10, 30, 0));
    expect(parseAdelaideTime('2026-06-12 21:00:00')).toBe(Date.UTC(2026, 5, 12, 11, 30, 0));
    expect(parseAdelaideTime('nonsense')).toBeNull();
  });

  it('parses outages', () => {
    const [o] = parseLive({ outages: [PROSPECT] });
    expect(o).toMatchObject({
      id: '3218',
      suburbs: 'Prospect',
      customers: 39,
      planned: false,
      etaTime: Date.UTC(2026, 11, 12, 10, 30, 0),
    });
    expect(o!.shape).toHaveLength(4);
    expect(parseLive({ outages: [FAR] })[0]).toMatchObject({ etaTime: null, startTime: null });
    expect(parseLive({})).toEqual([]);
  });

  it('measures to the closest point of the outage', () => {
    const [o] = parseLive({ outages: [PROSPECT] });
    const toCentroid = haversineKm(HOME, { lat: PROSPECT.centroid_lat!, lng: PROSPECT.centroid_lng! });
    const d = distanceKm(HOME, o!)!;
    expect(d).toBeLessThan(toCentroid);
    expect(d).toBeGreaterThan(1.4);
    expect(d).toBeLessThan(1.6);
    expect(distanceKm(HOME, { shape: [] })).toBeNull();
  });

  it('sorts nearest first, falling back to customers, or most customers first', () => {
    const rows = [
      { id: 'a', customers: 10, distanceKm: 5 },
      { id: 'b', customers: 50, distanceKm: null },
      { id: 'c', customers: 30, distanceKm: 2 },
      { id: 'd', customers: 90, distanceKm: null },
    ];
    expect(sortRows(rows, 'nearest').map((r) => r.id)).toEqual(['c', 'a', 'd', 'b']);
    expect(sortRows(rows, 'customers').map((r) => r.id)).toEqual(['d', 'b', 'c', 'a']);
  });
});

describe('server', () => {
  afterEach(() => vi.useRealTimers());

  function setup(settings: Record<string, unknown> = {}) {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let body: unknown = { outages: [PROSPECT, PLANNED, FAR] };
    let failing = false;
    const module = createOutagesModule(async () => {
      if (failing) throw new Error('fetch failed');
      return new Response(JSON.stringify(body), { status: 200 });
    });
    const service = new AlertService(() => Date.now());
    const published: OutagesData[] = [];
    const importance: number[] = [];
    const ctx: ModuleContext<any> = {
      id: 'outages',
      settings: {
        latitude: HOME.lat,
        longitude: HOME.lng,
        radiusKm: 5,
        sortOrder: 'nearest',
        includePlanned: false,
        maxShown: 5,
        refreshSeconds: 60,
        nearHighlights: true,
        nearRaisesImportance: true,
        nearRaisesAlert: false,
        importanceNear: 0.7,
        importanceActive: 0.25,
        importanceIdle: 0.1,
        ...settings,
      },
      signal: new AbortController().signal,
      cacheDir: '',
      publish: (d) => published.push(d as OutagesData),
      setImportance: (i) => importance.push(i),
      assets: { put: () => '', delete() {} },
      interval: (fn, ms, immediate) => {
        setInterval(fn, ms);
        if (immediate) void fn();
      },
      alerts: {
        raise: (a) => service.raise('outages', a),
        markPersistent: (id) => service.markPersistent('outages', id),
        clear: (id) => service.clear('outages', id),
        list: () => service.list(),
        subscribe: (l) => void service.subscribe(l),
      },
      homeAssistant: { configured: false, getState: async () => { throw new Error('unused'); } },
      log: { info() {}, warn() {}, error() {} },
    };
    const tick = () => vi.advanceTimersByTimeAsync(60_000);
    const start = async () => {
      void module.start(ctx);
      await vi.advanceTimersByTimeAsync(0);
    };
    return {
      module, service, published, importance, start, tick,
      latest: () => published.at(-1)!,
      setBody: (b: unknown) => (body = b),
      setFailing: (f: boolean) => (failing = f),
    };
  }

  it('publishes outages nearest first, without planned ones', async () => {
    const t = setup();
    await t.start();
    const data = t.latest();
    expect(data.status).toBe('ok');
    if (data.status !== 'ok') return;
    expect(data).toMatchObject({ count: 2, customers: 839, nearCount: 1, hasHome: true, radiusKm: 5 });
    expect(data.nearestKm).toBeCloseTo(1.5, 0);
    expect(data.items.map((r) => [r.suburbs, r.near])).toEqual([
      ['Prospect', true],
      ['Port Wakefield', false],
    ]);
  });

  it('includes planned outages when asked, and works without a home', async () => {
    const t = setup({ includePlanned: true, latitude: null, longitude: null });
    await t.start();
    const data = t.latest();
    if (data.status !== 'ok') throw new Error('not ok');
    expect(data).toMatchObject({ count: 3, nearestKm: null, nearCount: 0, hasHome: false });
    expect(data.items.map((r) => r.suburbs)).toEqual(['Port Wakefield', 'Morphett Vale', 'Prospect']);
  });

  it('sets importance only when it changes', async () => {
    const t = setup();
    await t.start();
    await t.tick();
    expect(t.importance).toEqual([0.7]);
    t.setBody({ outages: [FAR] });
    await t.tick();
    t.setBody({ outages: [] });
    await t.tick();
    await t.tick();
    expect(t.importance).toEqual([0.7, 0.25, 0.1]);
  });

  it('raises an alert for an outage near home and clears it when power is back', async () => {
    const t = setup({ nearRaisesAlert: true });
    await t.start();
    expect(t.service.list()).toMatchObject([{ source: 'outages', name: 'Power outage · Prospect' }]);
    t.setBody({ outages: [FAR] });
    await t.tick();
    expect(t.service.list()).toEqual([]);
  });

  it('keeps the last data when a refresh fails', async () => {
    const t = setup();
    await t.start();
    t.setFailing(true);
    await t.tick();
    expect(t.latest()).toMatchObject({ status: 'ok', count: 2, error: 'fetch failed' });
  });

  it('reports an error before any data has loaded', async () => {
    const t = setup();
    t.setFailing(true);
    await t.start();
    expect(t.latest()).toMatchObject({ status: 'error', message: expect.stringContaining('fetch failed') });
  });

  it('rejects half-set coordinates', async () => {
    const check = (s: Record<string, unknown>) =>
      createOutagesModule().validateSettings!(s as any, { signal: new AbortController().signal, cacheDir: '', log: console });
    expect(await check({ latitude: -34.9, longitude: null })).toMatch(/both latitude and longitude/);
    expect(await check({ latitude: null, longitude: null })).toBeNull();
    expect(await check({ latitude: -34.9, longitude: 138.6 })).toBeNull();
  });
});
