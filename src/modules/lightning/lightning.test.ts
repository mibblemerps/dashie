import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AlertService } from '../../server/alerts.js';
import type { ModuleContext } from '../../server/module-api.js';
import { decodeMessage, type FeedHandlers, parseStrike, type Strike } from './feed.js';
import { bearing, compass, distanceKm, mapView, tilesFor, toView, VIEW_UNITS } from './geo.js';
import { createLightningModule } from './server.js';
import type { LightningData } from './types.js';

/** The compressor Blitzortung's feed uses, to build test messages. */
function encode(input: string): string {
  const dictionary = new Map<string, number>();
  const out: string[] = [];
  let phrase = input[0]!;
  let code = 256;
  for (const c of input.slice(1)) {
    if (dictionary.has(phrase + c)) {
      phrase += c;
      continue;
    }
    out.push(phrase.length > 1 ? String.fromCharCode(dictionary.get(phrase)!) : phrase);
    dictionary.set(phrase + c, code++);
    phrase = c;
  }
  out.push(phrase.length > 1 ? String.fromCharCode(dictionary.get(phrase)!) : phrase);
  return out.join('');
}

const ADELAIDE = { lat: -34.9285, lon: 138.6007 };

describe('feed', () => {
  it('decodes compressed messages', () => {
    const json = JSON.stringify({ time: 1797068312347600500, lat: -34.5, lon: 138.5, alt: 0, sig: [{ sta: 1 }, { sta: 2 }, { sta: 3 }] });
    const encoded = encode(json);
    expect(encoded.length).toBeLessThan(json.length);
    expect(decodeMessage(encoded)).toBe(json);
  });

  it('parses strikes, with the time in ms', () => {
    expect(parseStrike(encode(JSON.stringify({ time: 1797068312347600500, lat: -34.5, lon: 138.5 })))).toEqual({
      lat: -34.5,
      lon: 138.5,
      time: 1797068312348,
    });
    expect(parseStrike('not json')).toBeNull();
    expect(parseStrike(JSON.stringify({ lat: 'x', lon: 1, time: 1 }))).toBeNull();
    expect(parseStrike(JSON.stringify({ lat: 95, lon: 1, time: 1 }))).toBeNull();
  });
});

describe('geo', () => {
  it('measures distance and direction', () => {
    const melbourne = { lat: -37.8136, lon: 144.9631 };
    expect(distanceKm(ADELAIDE, melbourne)).toBeCloseTo(654, -1);
    expect(compass(bearing(ADELAIDE, melbourne))).toBe('ESE');
    expect(compass(bearing(ADELAIDE, { lat: -34, lon: ADELAIDE.lon }))).toBe('N');
    expect(compass(359)).toBe('N');
  });

  it('centres the view and scales km to view units', () => {
    const view = mapView(ADELAIDE, 100);
    expect(toView(view, ADELAIDE)).toEqual({ x: 500, y: 500 });
    expect(view.unitsPerKm * 100).toBeCloseTo(VIEW_UNITS / 2, 5);
    // ~100 km due north lands near the top edge.
    const north = toView(view, { lat: ADELAIDE.lat + 100 / 110.57, lon: ADELAIDE.lon });
    expect(north.x).toBeCloseTo(500, 5);
    expect(north.y).toBeCloseTo(0, -1);
  });

  it('covers twice the view square with tiles', () => {
    const view = mapView(ADELAIDE, 100);
    const tiles = tilesFor(view);
    const left = Math.min(...tiles.map((t) => t.left));
    const top = Math.min(...tiles.map((t) => t.top));
    const right = Math.max(...tiles.map((t) => t.left + t.size));
    const bottom = Math.max(...tiles.map((t) => t.top + t.size));
    expect(left).toBeLessThanOrEqual(-VIEW_UNITS / 2);
    expect(top).toBeLessThanOrEqual(-VIEW_UNITS / 2);
    expect(right).toBeGreaterThanOrEqual(VIEW_UNITS * 1.5);
    expect(bottom).toBeGreaterThanOrEqual(VIEW_UNITS * 1.5);
    expect(tiles.length).toBeLessThanOrEqual(64);
  });
});

describe('lightning module', () => {
  let dir: string | null = null;
  afterEach(async () => {
    vi.useRealTimers();
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = null;
  });

  async function start(settings: Record<string, unknown> = {}) {
    vi.useFakeTimers({ now: new Date('2026-12-12T05:00:00Z'), toFake: ['Date'] });
    dir ??= await mkdtemp(join(tmpdir(), 'dashie-lightning-'));
    const published: LightningData[] = [];
    const importance: number[] = [];
    const timers: (() => void | Promise<void>)[] = [];
    const alertService = new AlertService();
    let feed: FeedHandlers | null = null;
    const controller = new AbortController();
    const module = createLightningModule(
      (handlers) => {
        feed = handlers;
        return () => {};
      },
      async () => Buffer.from('png'),
    );
    const ctx = {
      id: 'lightning',
      settings: {
        latitude: ADELAIDE.lat,
        longitude: ADELAIDE.lon,
        mapRadiusKm: 100,
        mapStyle: 'dark',
        historyMinutes: 30,
        alertEnabled: true,
        alertRadiusKm: 20,
        alertCooldownMinutes: 30,
        nearbyRadiusKm: 50,
        importanceNearby: 0.8,
        importanceClear: 0.1,
        ...settings,
      },
      signal: controller.signal,
      cacheDir: dir,
      publish: (data: unknown) => published.push(data as LightningData),
      setImportance: (v: number) => importance.push(v),
      interval: (fn: () => void | Promise<void>, _ms: number, immediate?: boolean) => {
        timers.push(fn);
        if (immediate) void fn();
      },
      assets: { put: (name: string) => `/assets/${name}`, delete: () => {} },
      alerts: {
        raise: (a) => alertService.raise('lightning', a),
        markPersistent: () => true,
        clear: () => {},
        list: () => alertService.list(),
        subscribe: () => {},
      } as ModuleContext['alerts'],
      homeAssistant: { configured: false, getState: async () => ({}) as never },
      log: { info: () => {}, warn: () => {}, error: () => {} },
    };
    await module.start(ctx as unknown as ModuleContext<any>);
    const strike = (kmNorth: number, ageMs = 0) => {
      const s: Strike = { lat: ADELAIDE.lat + kmNorth / 110.57, lon: ADELAIDE.lon, time: Date.now() - ageMs };
      feed!.onStrike(s);
    };
    const tick = async () => {
      for (const fn of timers) await fn();
    };
    const latest = () => published.filter((d) => d.status === 'ok').at(-1) as Extract<LightningData, { status: 'ok' }>;
    const advance = (ms: number) => vi.setSystemTime(Date.now() + ms);
    // Let the tiles finish loading, so nothing is still writing to the cache dir.
    await vi.waitFor(() => expect(latest()?.map?.tiles.length).toBeGreaterThan(0));
    return { strike, tick, latest, advance, importance, alerts: () => alertService.list(), feed: () => feed! };
  }

  it('loads the map and shows strikes', async () => {
    const m = await start();
    m.feed().onConnected(true);
    m.strike(80);
    m.strike(5000); // far away: ignored
    await m.tick();
    const data = m.latest();
    expect(data.connected).toBe(true);
    expect(data.strikes).toHaveLength(1);
    expect(data.nearest).toMatchObject({ km: 80, direction: 'N' });
    expect(data.nearbyCount).toBe(0);
    expect(data.map!.attribution).toContain('Blitzortung');
  });

  it('switches importance when lightning is nearby, and back once it ages out', async () => {
    const m = await start();
    expect(m.importance).toEqual([0.1]);
    m.strike(80);
    expect(m.importance).toEqual([0.1]);
    m.strike(40);
    m.strike(30);
    expect(m.importance).toEqual([0.1, 0.8]);
    m.advance(31 * 60_000);
    await m.tick();
    expect(m.importance).toEqual([0.1, 0.8, 0.1]);
  });

  it('alerts within the alert radius, then waits for the cooldown', async () => {
    const m = await start();
    m.strike(30); // nearby, but outside the alert radius
    expect(m.alerts()).toHaveLength(0);
    m.strike(10);
    expect(m.alerts()).toHaveLength(1);
    expect(m.alerts()[0]).toMatchObject({ name: 'Lightning nearby', body: 'Lightning was detected 10 km N of your location.' });
    const firstTime = m.alerts()[0]!.time;

    m.advance(29 * 60_000);
    m.strike(5);
    expect(m.alerts()[0]!.time).toBe(firstTime);

    m.advance(2 * 60_000);
    m.strike(5);
    expect(m.alerts()[0]!.time).toBeGreaterThan(firstTime);
  });

  it('ignores stale strikes for alerts, and can be turned off', async () => {
    const m = await start();
    m.strike(5, 15 * 60_000);
    expect(m.alerts()).toHaveLength(0);

    const off = await start({ alertEnabled: false });
    off.strike(5);
    expect(off.alerts()).toHaveLength(0);
  });

  it('keeps the cooldown across restarts', async () => {
    const first = await start();
    first.strike(5);
    expect(first.alerts()).toHaveLength(1);
    await vi.waitFor(async () => expect(JSON.parse(await readFile(join(dir!, 'alert.json'), 'utf8'))).toHaveProperty('lastAlert'));

    const second = await start();
    second.advance(10 * 60_000);
    second.strike(5);
    expect(second.alerts()).toHaveLength(0);
  });
});
