import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ModuleContext } from '../../server/module-api.js';
import { isFlooding, parseEvents, parseLevels, parseStatus } from './feed.js';
import { createRivercamModule } from './server.js';
import type { RivercamData } from './types.js';

// Trimmed from the real API (12 Dec 2026).
const STATUS = {
  now: 1797065725,
  timezone: 'Australia/Darwin',
  frame: { ts: 1797065718, url: '/media/latest.jpg?t=1797065718' },
  level: { ts: 1797062460, metres: 0.39, at_frame: 0.39, trend_per_hour: -0.24 },
  status: 'normal',
  threshold: 1.5,
  classes: { minor: 16.0, moderate: 16.5, major: 17.5 },
  open_event: null,
};
const LEVELS = {
  threshold: 1.5,
  readings: [
    [1796979360, 0.37],
    [1796979960, 0.39],
    [1797062460, 0.39],
  ],
};
const EVENTS = [{ id: 1, start_ts: 1795737300, end_ts: 1795794900, peak: 2.53, peak_ts: 1795754100, class: 'above' }];

describe('feed', () => {
  it('parses status into ms and an absolute image URL', () => {
    expect(parseStatus(STATUS)).toEqual({
      imageUrl: 'https://rivercam.justlexx.com/media/latest.jpg?t=1797065718',
      frameTime: 1797065718000,
      levelM: 0.39,
      levelTime: 1797062460000,
      trendPerHourM: -0.24,
    });
    expect(parseStatus({ frame: null, level: { metres: null } })).toEqual({
      imageUrl: null,
      frameTime: null,
      levelM: null,
      levelTime: null,
      trendPerHourM: null,
    });
  });

  it('parses levels, skipping bad rows', () => {
    expect(parseLevels({ readings: [[2, 0.5], ['x', 1], [1, 0.4], null] })).toEqual([
      [1000, 0.4],
      [2000, 0.5],
    ]);
    expect(parseLevels({})).toEqual([]);
  });

  it('finds the highest peak', () => {
    expect(parseEvents([...EVENTS, { peak: 1.9 }])).toEqual({ peakM: 2.53, eventCount: 2 });
    expect(parseEvents([])).toEqual({ peakM: null, eventCount: 0 });
    expect(parseEvents(null)).toEqual({ peakM: null, eventCount: 0 });
  });

  it('floods only above the level', () => {
    expect(isFlooding(1.6, 1.5)).toBe(true);
    expect(isFlooding(1.5, 1.5)).toBe(false);
    expect(isFlooding(null, 1.5)).toBe(false);
  });
});

describe('server', () => {
  afterEach(() => vi.useRealTimers());

  function setup() {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let metres = 0.39;
    let failing = false;
    const module = createRivercamModule(async (input) => {
      if (failing) throw new Error('fetch failed');
      const url = String(input);
      const body = url.includes('/api/status')
        ? { ...STATUS, level: { ...STATUS.level, metres } }
        : url.includes('/api/levels')
          ? LEVELS
          : EVENTS;
      return new Response(JSON.stringify(body), { status: 200 });
    });
    const published: RivercamData[] = [];
    const importance: number[] = [];
    const ctx: ModuleContext<any> = {
      id: 'rivercam',
      settings: { floodLevel: 1.5, refreshSeconds: 60, importanceFlood: 0.8, importanceNormal: 0 },
      signal: new AbortController().signal,
      cacheDir: '',
      publish: (d) => published.push(d as RivercamData),
      setImportance: (i) => importance.push(i),
      assets: { put: () => '', delete() {} },
      interval: (fn, ms, immediate) => {
        setInterval(fn, ms);
        if (immediate) void fn();
      },
      alerts: { raise: () => { throw new Error('unused'); }, markPersistent: () => false, clear() {}, list: () => [], subscribe() {} },
      homeAssistant: { configured: false, getState: async () => { throw new Error('unused'); } },
      log: { info() {}, warn() {}, error() {} },
    };
    return {
      published,
      importance,
      start: async () => {
        void module.start(ctx);
        await vi.advanceTimersByTimeAsync(0);
      },
      tick: () => vi.advanceTimersByTimeAsync(60_000),
      latest: () => published.at(-1)!,
      setMetres: (m: number) => (metres = m),
      setFailing: (f: boolean) => (failing = f),
    };
  }

  it('publishes the river and stays hidden when not flooding', async () => {
    const t = setup();
    await t.start();
    expect(t.latest()).toMatchObject({
      status: 'ok',
      levelM: 0.39,
      flooding: false,
      floodLevelM: 1.5,
      peakM: 2.53,
      eventCount: 1,
      readings: [
        [1796979360000, 0.37],
        [1796979960000, 0.39],
        [1797062460000, 0.39],
      ],
    });
    expect(t.importance).toEqual([0]);
  });

  it('shows the card above the flood level, setting importance only on change', async () => {
    const t = setup();
    await t.start();
    t.setMetres(1.6);
    await t.tick();
    await t.tick();
    expect(t.latest()).toMatchObject({ flooding: true, levelM: 1.6 });
    t.setMetres(1.2);
    await t.tick();
    expect(t.importance).toEqual([0, 0.8, 0]);
  });

  it('keeps the last data when a refresh fails', async () => {
    const t = setup();
    await t.start();
    t.setFailing(true);
    await t.tick();
    expect(t.latest()).toMatchObject({ status: 'ok', levelM: 0.39, error: 'fetch failed' });
  });
});
