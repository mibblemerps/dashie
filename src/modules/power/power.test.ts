import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ModuleContext } from '../../server/module-api.js';
import { formatWatts, parsePower, type RawPower } from './feed.js';
import { createPowerModule } from './server.js';
import type { PowerData } from './types.js';

// Trimmed from the real tracker response (12 Dec 2026).
const SAMPLE: RawPower = {
  at: 1797065809980,
  sources: [
    { name: 'Grid', color: '#4A90C8', w: 3474.8 },
    { name: 'Solar', color: '#F5A524', w: 41.5 },
  ],
  house: 3516.3,
  groups: [
    {
      name: 'Housemates',
      color: '#5B8DEF',
      w: 1314.5,
      children: [
        { name: 'Nota', room: 'Gaming Room', w: 366.4, available: true },
        { name: 'Proto Den 2', room: 'Proto Den', w: 0, available: false },
        { name: 'Evap (estimated)', room: 'Untracked over 100 W', w: 626.9, available: true, untracked: true },
        { name: 'Hyper', room: 'Gaming Room', w: 321.2, available: true },
      ],
    },
    {
      name: 'Non-housemates',
      color: 'red; background: url(x)',
      w: 1100.1,
      children: [{ name: 'General', room: 'Computer Room', w: 1100.1, available: true }],
    },
  ],
  export: { w: 0, color: '#3FB950' },
  tariff: { name: 'Peak' },
  costPerHour: 1.39791204,
};

describe('parsePower', () => {
  it('keeps live devices and works out the solar share', () => {
    const r = parsePower(SAMPLE);
    expect(r).toMatchObject({ house: 3516.3, tariffName: 'Peak', exportW: 0 });
    expect(r.solarShare).toBeCloseTo(41.5 / 3516.3);
    expect(r.groups[0].devices.map((d) => d.name)).toEqual(['Nota', 'Evap (estimated)', 'Hyper']);
    expect(r.groups[0].w).toBe(1314.5);
  });

  it('drops estimated loads when asked, and resums the group', () => {
    const r = parsePower(SAMPLE, false);
    expect(r.groups[0].devices.map((d) => d.name)).toEqual(['Nota', 'Hyper']);
    expect(r.groups[0].w).toBeCloseTo(366.4 + 321.2);
  });

  it('only lets hex colours through', () => {
    expect(parsePower(SAMPLE).groups[1].color).toBe('#8a93a6');
  });

  it('rejects something that is not a power reading', () => {
    expect(() => parsePower({} as RawPower)).toThrow();
  });

  it('formats watts', () => {
    expect(formatWatts(850.4)).toBe('850 W');
    expect(formatWatts(3516.3)).toBe('3.52 kW');
  });
});

describe('server', () => {
  afterEach(() => vi.useRealTimers());

  function setup(settings: Record<string, unknown> = {}) {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let failing = false;
    const urls: string[] = [];
    const module = createPowerModule(async (url) => {
      urls.push(String(url));
      if (failing) throw new Error('fetch failed');
      return new Response(JSON.stringify(SAMPLE), { status: 200 });
    });
    const published: PowerData[] = [];
    const importance: number[] = [];
    const ctx = {
      id: 'power',
      settings: { url: 'http://tracker.local:8080', view: 'list', maxShown: 8, showUntracked: true, refreshSeconds: 10, importance: 0.3, ...settings },
      signal: new AbortController().signal,
      cacheDir: '',
      publish: (d: unknown) => published.push(d as PowerData),
      setImportance: (i: number) => importance.push(i),
      interval: (fn: () => void, ms: number, immediate?: boolean) => {
        setInterval(fn, ms);
        if (immediate) void fn();
      },
      log: { info() {}, warn() {}, error() {} },
    } as unknown as ModuleContext<any>;
    const start = async () => {
      void module.start(ctx);
      await vi.advanceTimersByTimeAsync(0);
    };
    return {
      module, published, importance, urls, start,
      tick: () => vi.advanceTimersByTimeAsync(10_000),
      latest: () => published.at(-1)!,
      setFailing: (f: boolean) => (failing = f),
    };
  }

  it('publishes the reading with the chosen view', async () => {
    const t = setup();
    await t.start();
    expect(t.urls[0]).toBe('http://tracker.local:8080/api/power');
    expect(t.latest()).toMatchObject({ status: 'ok', view: 'list', maxShown: 8, house: 3516.3 });
    expect(t.importance).toEqual([0.3]);
  });

  it('keeps the last reading, flagged, when a refresh fails', async () => {
    const t = setup();
    await t.start();
    t.setFailing(true);
    await t.tick();
    expect(t.latest()).toMatchObject({ status: 'ok', house: 3516.3, error: 'fetch failed' });
  });

  it('shows an error when the tracker is never reached', async () => {
    const t = setup();
    t.setFailing(true);
    await t.start();
    expect(t.latest()).toMatchObject({ status: 'error' });
  });

  it('checks the address', () => {
    const check = (url: string) =>
      createPowerModule().validateSettings!({ url } as any, { signal: new AbortController().signal, cacheDir: '', log: console });
    expect(check('http://10.1.32.135:8080/')).toBeNull();
    expect(check('10.1.32.135')).toMatch(/address/);
  });
});
