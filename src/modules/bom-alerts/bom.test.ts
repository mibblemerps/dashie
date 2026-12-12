import { afterEach, describe, expect, it, vi } from 'vitest';
import { AlertService } from '../../server/alerts.js';
import type { BackgroundModuleContext } from '../../server/module-api.js';
import {
  type BomWarning,
  encodeGeohash,
  isActive,
  parseLocationQuery,
  parseWarnings,
  pickLocation,
  warningBody,
  warningIcon,
} from './bom.js';
import bomAlerts from './server.js';

const warning = (overrides: Record<string, unknown> = {}) => ({
  id: 'QLD_RC022_IDQ20885',
  type: 'severe_thunderstorm_warning',
  title: 'Severe Thunderstorm Warning for Brisbane',
  short_title: 'Severe Thunderstorm Warning',
  state: 'QLD',
  warning_group_type: 'major',
  issue_time: '2026-12-12T05:05:00Z',
  expiry_time: '2026-12-12T13:05:00.000Z',
  phase: 'new',
  ...overrides,
});

describe('BOM helpers', () => {
  it('encodes geohashes', () => {
    // Reference values from the standard algorithm.
    expect(encodeGeohash(57.64911, 10.40744, 11)).toBe('u4pruydqqvj');
    expect(encodeGeohash(-27.4698, 153.0251)).toBe('r7hgdp');
  });

  it('splits a trailing state off the location', () => {
    expect(parseLocationQuery('Richmond VIC')).toEqual({ search: 'Richmond', state: 'VIC' });
    expect(parseLocationQuery('Richmond, nsw')).toEqual({ search: 'Richmond', state: 'NSW' });
    expect(parseLocationQuery('4000')).toEqual({ search: '4000', state: null });
    expect(parseLocationQuery('Mount Isa')).toEqual({ search: 'Mount Isa', state: null });
  });

  it('picks the right search result', () => {
    const results = [
      { geohash: 'r1r0fsn', name: 'Richmond Lowlands', state: 'NSW', postcode: '2753' },
      { geohash: 'r3gx2fd', name: 'Richmond', state: 'NSW', postcode: '2753' },
      { geohash: 'r1r0fsb', name: 'Richmond', state: 'VIC', postcode: '3121' },
    ];
    expect(pickLocation(results, 'Richmond', null)?.geohash).toBe('r3gx2fd');
    expect(pickLocation(results, 'Richmond', 'VIC')?.geohash).toBe('r1r0fsb');
    expect(pickLocation(results, 'Richmond', 'WA')).toBeNull();
  });

  it('parses warnings and skips junk', () => {
    const [w, ...rest] = parseWarnings({ data: [warning(), { nope: true }, null] });
    expect(rest).toHaveLength(0);
    expect(w).toMatchObject({ id: 'QLD_RC022_IDQ20885', shortTitle: 'Severe Thunderstorm Warning', phase: 'new' });
    expect(w!.expiryTime).toBe(Date.parse('2026-12-12T13:05:00Z'));
    expect(() => parseWarnings({ error: 'x' })).toThrow(/Unexpected/);
  });

  it('treats cancelled, final and expired warnings as over', () => {
    const now = Date.parse('2026-12-12T06:00:00Z');
    const parse = (o: Record<string, unknown>) => parseWarnings({ data: [warning(o)] })[0]!;
    expect(isActive(parse({}), now)).toBe(true);
    expect(isActive(parse({ phase: 'cancelled' }), now)).toBe(false);
    expect(isActive(parse({ phase: 'final' }), now)).toBe(false);
    expect(isActive(parse({ expiry_time: '2026-12-12T05:59:00Z' }), now)).toBe(false);
    expect(isActive(parse({ expiry_time: undefined }), now)).toBe(true);
  });

  it('formats alerts', () => {
    expect(warningIcon('fire_weather_warning')).toBe('🔥');
    expect(warningIcon('marine_wind_warning')).toBe('⚓');
    expect(warningIcon('something_new')).toBe('⚠️');
    const w: BomWarning = parseWarnings({ data: [warning()] })[0]!;
    // Brisbane is UTC+10 with no daylight saving.
    expect(warningBody(w)).toBe('Severe Thunderstorm Warning for Brisbane. Issued Sat 3:05 pm, expires Sat 11:05 pm.');
  });
});

describe('BOM alerts module', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function setup(settings: Partial<Record<string, unknown>> = {}) {
    let now = Date.parse('2026-12-12T06:00:00Z');
    vi.useFakeTimers({ now, toFake: ['setInterval', 'clearInterval', 'Date'] });
    const service = new AlertService(() => Date.now());
    const responses: unknown[] = [];
    const fetchMock = vi.fn(async (url: string) => {
      const body = responses.length > 1 ? responses.shift() : responses[0];
      return { ok: true, status: 200, json: async () => body, url } as unknown as Response;
    });
    vi.stubGlobal('fetch', fetchMock);
    const errors: (string | null)[] = [];
    const abort = new AbortController();
    const ctx: BackgroundModuleContext<any> = {
      id: 'bom-alerts',
      settings: { location: '', latitude: -27.4698, longitude: 153.0251, refreshMinutes: 5, ...settings },
      signal: abort.signal,
      setError: (m) => errors.push(m),
      interval: (fn, ms, immediate) => {
        setInterval(fn, ms);
        if (immediate) void fn();
      },
      alerts: {
        raise: (a) => service.raise('bom-alerts', a),
        markPersistent: (id) => service.markPersistent('bom-alerts', id),
        clear: (id) => service.clear('bom-alerts', id),
        list: () => service.list(),
        subscribe: (l) => void service.subscribe(l),
      },
      homeAssistant: { configured: false, getState: async () => { throw new Error('unused'); } },
      log: { info() {}, warn() {}, error() {} },
    };
    const flush = async () => {
      for (let i = 0; i < 10; i++) await Promise.resolve();
    };
    const advance = async (ms: number) => {
      now += ms;
      await vi.advanceTimersByTimeAsync(ms);
      service.sweep();
      await flush();
    };
    return { ctx, service, responses, fetchMock, errors, flush, advance };
  }

  it('keeps a warning persistent until BOM stops listing it', async () => {
    const t = setup();
    t.responses.push({ data: [warning()] });
    void bomAlerts.start(t.ctx);
    await t.flush();
    expect(t.fetchMock.mock.calls[0]![0]).toBe('https://api.weather.bom.gov.au/v1/locations/r7hgdp/warnings');
    expect(t.service.list()).toMatchObject([{ id: 'bom-alerts:QLD_RC022_IDQ20885', persistent: true, icon: '⛈️' }]);

    // Well past the 60s lease, it's still persistent.
    await t.advance(4 * 60_000);
    expect(t.service.list()[0]!.persistent).toBe(true);

    t.responses[0] = { data: [warning({ phase: 'cancelled' })] };
    await t.advance(60_000);
    expect(t.service.list()).toEqual([]);
  });

  it('keeps alerts up through a failed refresh and reports the error', async () => {
    const t = setup();
    t.responses.push({ data: [warning()] });
    void bomAlerts.start(t.ctx);
    await t.flush();
    t.responses[0] = { error: 'nope' };
    await t.advance(5 * 60_000);
    expect(t.errors.at(-1)).toMatch(/Unexpected/);
    expect(t.service.list()[0]!.persistent).toBe(true);
  });

  it('looks up a place name when no coordinates are set', async () => {
    const t = setup({ latitude: null, longitude: null, location: 'Richmond VIC' });
    t.responses.push(
      { data: [{ geohash: 'r3gx2fd', name: 'Richmond', state: 'NSW', postcode: '2753' }, { geohash: 'r1r0fsb', name: 'Richmond', state: 'VIC', postcode: '3121' }] },
      { data: [] },
    );
    void bomAlerts.start(t.ctx);
    await t.flush();
    expect(t.fetchMock.mock.calls.map((c) => c[0])).toEqual([
      'https://api.weather.bom.gov.au/v1/locations?search=Richmond',
      'https://api.weather.bom.gov.au/v1/locations/r1r0fs/warnings',
    ]);
  });

  it('refuses to start without a location', () => {
    const t = setup({ latitude: null, longitude: null, location: '' });
    expect(() => bomAlerts.start(t.ctx)).toThrow(/Set a location/);
  });
});
