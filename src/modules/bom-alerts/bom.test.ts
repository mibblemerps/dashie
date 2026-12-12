import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AlertService } from '../../server/alerts.js';
import type { BackgroundModuleContext } from '../../server/module-api.js';
import { AREA_LAYERS, areasContaining, findPlace, parseLocationQuery, PLACES_FILE, readPlaces, warningBody, warningIcon } from './bom.js';
import { matchAlert, parseCap } from './cap.js';
import { type BomSource, createBomAlerts, type RemoteFile } from './server.js';
import { polygonsContaining, readDbf } from './shapefile.js';

// ---- Builders for tiny shapefiles, dBASE tables and CAP files ----

type Ring = [number, number][];
const square = (x: number, y: number, size: number): Ring => [
  [x, y],
  [x, y + size],
  [x + size, y + size],
  [x + size, y],
  [x, y],
];

function shp(polygons: Ring[][]): Buffer {
  const records = polygons.map((rings, i) => {
    const points = rings.flat();
    const content = Buffer.alloc(44 + rings.length * 4 + points.length * 16);
    content.writeInt32LE(5, 0);
    const xs = points.map((p) => p[0]);
    const ys = points.map((p) => p[1]);
    [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].forEach((v, k) => content.writeDoubleLE(v, 4 + k * 8));
    content.writeInt32LE(rings.length, 36);
    content.writeInt32LE(points.length, 40);
    let start = 0;
    rings.forEach((ring, k) => {
      content.writeInt32LE(start, 44 + k * 4);
      start += ring.length;
    });
    points.forEach(([x, y], k) => {
      content.writeDoubleLE(x, 44 + rings.length * 4 + k * 16);
      content.writeDoubleLE(y, 44 + rings.length * 4 + k * 16 + 8);
    });
    const header = Buffer.alloc(8);
    header.writeInt32BE(i + 1, 0);
    header.writeInt32BE(content.length / 2, 4);
    return Buffer.concat([header, content]);
  });
  const header = Buffer.alloc(100);
  header.writeInt32BE(9994, 0);
  const body = Buffer.concat(records);
  header.writeInt32BE((100 + body.length) / 2, 24);
  return Buffer.concat([header, body]);
}

function dbf(fields: string[], rows: (string[] | null)[]): Buffer {
  const width = 20;
  const headerLength = 32 + fields.length * 32 + 1;
  const recordLength = 1 + fields.length * width;
  const buf = Buffer.alloc(headerLength + rows.length * recordLength, 0x20);
  buf.fill(0, 0, headerLength);
  buf.writeUInt32LE(rows.length, 4);
  buf.writeUInt16LE(headerLength, 8);
  buf.writeUInt16LE(recordLength, 10);
  fields.forEach((name, i) => {
    buf.write(name, 32 + i * 32, 'latin1');
    buf[32 + i * 32 + 11] = 0x43; // 'C'
    buf[32 + i * 32 + 16] = width;
  });
  buf[headerLength - 1] = 0x0d;
  rows.forEach((row, r) => {
    const start = headerLength + r * recordLength;
    buf[start] = row ? 0x20 : 0x2a;
    row?.forEach((value, i) => buf.write(value.slice(0, width), start + 1 + i * width, 'latin1'));
  });
  return buf;
}

interface InfoSpec {
  headline: string;
  codes: string[];
  expires?: string;
  event?: string;
  description?: string;
}

function cap(infos: InfoSpec[], { identifier = 'AusBoM-IDQ21013-1', status = 'Actual', msgType = 'Update' } = {}): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">
  <identifier>${identifier}</identifier>
  <status>${status}</status>
  <msgType>${msgType}</msgType>
  ${infos
    .map(
      (i) => `<info>
    <event>${i.event ?? 'Extreme Heat'}</event>
    <expires>${i.expires ?? '2026-12-12T09:55:42+00:00'}</expires>
    <headline>${i.headline}</headline>
    <description>${i.description ?? 'Hot &amp; dry.\n\nMore detail.'}</description>
    <area>
      <areaDesc>Somewhere</areaDesc>
      ${i.codes.map((c) => `<geocode><valueName>AMOC-AreaCode</valueName><value>${c}</value></geocode>`).join('')}
    </area>
  </info>`,
    )
    .join('\n')}
</alert>`;
}

// ---- Unit tests ----

describe('shapefiles', () => {
  const file = shp([
    [square(0, 0, 10), square(4, 4, 2)], // a square with a hole
    [square(20, 0, 10)],
  ]);

  it('finds the polygons containing a point', () => {
    expect(polygonsContaining(file, 1, 1)).toEqual([0]);
    expect(polygonsContaining(file, 25, 5)).toEqual([1]);
    expect(polygonsContaining(file, 15, 5)).toEqual([]);
  });

  it('respects holes', () => {
    expect(polygonsContaining(file, 5, 5)).toEqual([]);
  });

  it('reads dBASE rows, keeping deleted ones as null', () => {
    expect(readDbf(dbf(['AAC', 'DIST_NAME'], [['QLD_PW015', 'Southeast Coast'], null]))).toEqual([
      { AAC: 'QLD_PW015', DIST_NAME: 'Southeast Coast' },
      null,
    ]);
  });

  it('maps polygons to area codes', () => {
    const table = dbf(['AAC', 'DIST_NAME'], [['QLD_PW015', 'Southeast Coast'], ['QLD_PW001', 'Peninsula']]);
    expect(areasContaining(file, table, 25, 5)).toEqual([{ code: 'QLD_PW001', name: 'Peninsula' }]);
  });
});

describe('places', () => {
  const places = readPlaces(
    dbf(
      ['PT_NAME', 'STATE_CODE', 'LAT', 'LON'],
      [
        ['Richmond', 'NSW', '-33.6', '150.75'],
        ['Richmond', 'TAS', '-42.73', '147.43'],
        ['Scottsdale', 'TAS', '-41.16', '147.51'],
      ],
    ),
  );

  it('splits a trailing state off the query', () => {
    expect(parseLocationQuery('Richmond VIC')).toEqual({ name: 'Richmond', state: 'VIC' });
    expect(parseLocationQuery('Richmond, tas')).toEqual({ name: 'Richmond', state: 'TAS' });
    expect(parseLocationQuery('Mount Isa')).toEqual({ name: 'Mount Isa', state: null });
  });

  it('finds places by name and state', () => {
    expect(findPlace(places, 'scottsdale')).toMatchObject({ lat: -41.16, lon: 147.51 });
    expect(findPlace(places, 'Richmond TAS')).toMatchObject({ state: 'TAS' });
    expect(() => findPlace(places, 'Richmond')).toThrow(/more than one/);
    expect(() => findPlace(places, 'Scott')).toThrow(/Did you mean Scottsdale TAS/);
  });
});

describe('CAP', () => {
  const now = Date.parse('2026-12-12T04:00:00Z');
  const areas = new Set(['QLD_PW015']);

  it('parses alerts', () => {
    const alert = parseCap(cap([{ headline: 'Severe heatwave warning for Queensland', codes: ['QLD_PW001', 'QLD_PW015'] }]));
    expect(alert).toMatchObject({ identifier: 'AusBoM-IDQ21013-1', status: 'Actual', msgType: 'Update' });
    expect(alert.infos[0]).toMatchObject({
      headline: 'Severe heatwave warning for Queensland',
      description: 'Hot & dry.\n\nMore detail.',
      areaCodes: ['QLD_PW001', 'QLD_PW015'],
      expires: Date.parse('2026-12-12T09:55:42Z'),
    });
    expect(() => parseCap('<html></html>')).toThrow(/Not a CAP/);
  });

  it('matches only in-force infos for our areas', () => {
    const match = (infos: InfoSpec[], opts?: Parameters<typeof cap>[1]) => matchAlert(parseCap(cap(infos, opts)), areas, now);
    expect(match([{ headline: 'Heatwave', codes: ['QLD_PW015'] }])?.headline).toBe('Heatwave');
    expect(match([{ headline: 'Heatwave', codes: ['QLD_PW005'] }])).toBeNull();
    expect(match([{ headline: 'Heatwave', codes: ['QLD_PW015'], expires: '2026-12-12T03:00:00Z' }])).toBeNull();
    expect(match([{ headline: 'Cancellation of heatwave warning', codes: ['QLD_PW015'] }])).toBeNull();
    expect(match([{ headline: 'Final Flood Warning for X', codes: ['QLD_PW015'] }])).toBeNull();
    expect(match([{ headline: 'Heatwave', codes: ['QLD_PW015'] }], { status: 'Test' })).toBeNull();
    expect(match([{ headline: 'Heatwave', codes: ['QLD_PW015'] }], { msgType: 'Cancel' })).toBeNull();
    // Cancelled in one district, still in force in ours.
    expect(
      match([
        { headline: 'Cancellation of heatwave warning', codes: ['QLD_PW005'] },
        { headline: 'Severe heatwave warning', codes: ['QLD_PW015'] },
      ])?.headline,
    ).toBe('Severe heatwave warning');
  });

  it('formats alerts', () => {
    const info = parseCap(cap([{ headline: 'Heatwave', codes: ['QLD_PW015'] }])).infos[0]!;
    // Brisbane is UTC+10 with no daylight saving.
    expect(warningBody(info, ['QLD_PW015'])).toBe('Hot & dry. Expires Sat 7:55 pm.');
    expect(warningIcon(info, ['QLD_PW015'])).toBe('🌡️');
    expect(warningIcon({ ...info, event: 'Wind', headline: 'Gale warning' }, ['NSW_MW003'])).toBe('⚓');
    expect(warningIcon({ ...info, event: 'Something new', headline: '' }, [])).toBe('⚠️');
  });
});

// ---- The module, against a fake FTP server ----

describe('BOM alerts module', () => {
  let cacheDir: string;
  afterEach(async () => {
    vi.useRealTimers();
    await rm(cacheDir, { recursive: true, force: true });
  });

  async function setup(settings: Record<string, unknown> = {}) {
    cacheDir = await mkdtemp(join(tmpdir(), 'dashie-bom-'));
    vi.useFakeTimers({ now: Date.parse('2026-12-12T04:00:00Z'), toFake: ['setInterval', 'clearInterval', 'Date'] });

    // The location (-27.5, 153) sits in one Southeast Coast polygon; every other layer is empty.
    const files = new Map<string, Buffer>();
    for (const layer of AREA_LAYERS) {
      files.set(`/anon/home/adfd/spatial/${layer}.shp`, shp([]));
      files.set(`/anon/home/adfd/spatial/${layer}.dbf`, dbf(['AAC', 'DIST_NAME'], []));
    }
    files.set('/anon/home/adfd/spatial/IDM00001.shp', shp([[square(152, -28, 2)], [square(140, -20, 2)]]));
    files.set('/anon/home/adfd/spatial/IDM00001.dbf', dbf(['AAC', 'DIST_NAME'], [['QLD_PW015', 'Southeast Coast'], ['QLD_PW010', 'North West']]));
    files.set(
      `/anon/home/adfd/spatial/${PLACES_FILE}.dbf`,
      dbf(['PT_NAME', 'STATE_CODE', 'LAT', 'LON'], [['Brisbane', 'QLD', '-27.5', '153']]),
    );
    const warnings = new Map<string, { body: string; version: number }>();
    const setWarning = (name: string, body: string) =>
      warnings.set(name, { body, version: (warnings.get(name)?.version ?? 0) + 1 });

    const gets: string[] = [];
    const source: BomSource = {
      list: async () =>
        [...warnings].map(([name, w]): RemoteFile => ({ name, size: w.body.length, modified: String(w.version) })),
      get: async (path) => {
        gets.push(path);
        const warning = warnings.get(path.replace('/anon/gen/fwo/', ''));
        if (warning) return Buffer.from(warning.body);
        const file = files.get(path);
        if (!file) throw new Error(`550 ${path}: No such file`);
        return file;
      },
      close() {},
    };
    let failing = false;
    const module = createBomAlerts(async () => {
      if (failing) throw new Error('connect ETIMEDOUT');
      return source;
    });

    const service = new AlertService(() => Date.now());
    const errors: (string | null)[] = [];
    const ctx: BackgroundModuleContext<any> = {
      id: 'bom-alerts',
      settings: { location: '', latitude: -27.5, longitude: 153, refreshMinutes: 5, ...settings },
      signal: new AbortController().signal,
      cacheDir,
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
    // The module does real file I/O (its cache), so give that a moment as well as the fake timers.
    const flush = () => vi.advanceTimersByTimeAsync(0).then(() => new Promise((r) => setTimeout(r, 25)));
    const advance = async (ms: number) => {
      await vi.advanceTimersByTimeAsync(ms);
      service.sweep();
      await flush();
    };
    const start = async () => {
      void module.start(ctx);
      await flush();
    };
    return { module, ctx: ctx as BackgroundModuleContext<any>, service, errors, gets, setWarning, start, advance, flush, setFailing: (f: boolean) => (failing = f) };
  }

  it('keeps a warning persistent until BOM cancels it', async () => {
    const t = await setup();
    t.setWarning('IDQ21013.cap.xml', cap([{ headline: 'Severe heatwave warning for Queensland', codes: ['QLD_PW015'] }]));
    t.setWarning('IDQ20829.cap.xml', cap([{ headline: 'Flood Warning elsewhere', codes: ['QLD_RC170'] }]));
    await t.start();
    expect(t.service.list()).toMatchObject([
      { id: 'bom-alerts:IDQ21013', name: 'Severe heatwave warning for Queensland', icon: '🌡️', persistent: true },
    ]);

    // Well past the 60s lease, it's still persistent.
    await t.advance(4 * 60_000);
    expect(t.service.list()[0]!.persistent).toBe(true);

    t.setWarning('IDQ21013.cap.xml', cap([{ headline: 'Cancellation of heatwave warning for Queensland', codes: ['QLD_PW015'] }]));
    await t.advance(60_000);
    expect(t.service.list()).toEqual([]);
  });

  it('clears a warning once it expires, even without a refresh', async () => {
    const t = await setup();
    t.setWarning('IDQ21013.cap.xml', cap([{ headline: 'Heatwave', codes: ['QLD_PW015'], expires: '2026-12-12T04:02:00Z' }]));
    await t.start();
    expect(t.service.list()).toHaveLength(1);
    await t.advance(2 * 60_000);
    expect(t.service.list()).toEqual([]);
  });

  it('keeps alerts up through a failed refresh and reports the error', async () => {
    const t = await setup();
    t.setWarning('IDQ21013.cap.xml', cap([{ headline: 'Heatwave', codes: ['QLD_PW015'] }]));
    await t.start();
    t.setFailing(true);
    await t.advance(5 * 60_000);
    expect(t.errors.at(-1)).toMatch(/ETIMEDOUT/);
    expect(t.service.list()[0]!.persistent).toBe(true);
    t.setFailing(false);
    await t.advance(5 * 60_000);
    expect(t.errors.at(-1)).toBeNull();
  });

  it('only downloads warning files that changed', async () => {
    const t = await setup();
    t.setWarning('IDQ21013.cap.xml', cap([{ headline: 'Heatwave', codes: ['QLD_PW015'] }]));
    await t.start();
    const count = () => t.gets.filter((g) => g.endsWith('IDQ21013.cap.xml')).length;
    expect(count()).toBe(1);
    await t.advance(5 * 60_000);
    expect(count()).toBe(1);
  });

  it('caches the warning areas for the location', async () => {
    const t = await setup();
    await t.start();
    const cached = JSON.parse(await readFile(join(t.ctx.cacheDir, 'areas.json'), 'utf8'));
    expect(cached).toMatchObject({ key: 'coords:-27.5000,153.0000', areas: [{ code: 'QLD_PW015', name: 'Southeast Coast' }] });

    t.gets.length = 0;
    void t.module.start(t.ctx); // a restart reuses the cache
    await t.flush();
    expect(t.gets.filter((g) => g.includes('/spatial/'))).toEqual([]);
  });

  it('keeps boundary files on disk, so a new location needs no download', async () => {
    const t = await setup();
    await t.start();
    t.gets.length = 0;
    t.ctx = { ...t.ctx, settings: { ...t.ctx.settings, latitude: -27.4, longitude: 153.1 } };
    void t.module.start(t.ctx);
    await t.flush();
    expect(t.gets.filter((g) => g.includes('/spatial/'))).toEqual([]);
    const cached = JSON.parse(await readFile(join(t.ctx.cacheDir, 'areas.json'), 'utf8'));
    expect(cached).toMatchObject({ key: 'coords:-27.4000,153.1000', areas: [{ code: 'QLD_PW015' }] });
  });

  it('looks up a town when no coordinates are set', async () => {
    const t = await setup({ latitude: null, longitude: null, location: 'Brisbane QLD' });
    t.setWarning('IDQ21013.cap.xml', cap([{ headline: 'Heatwave', codes: ['QLD_PW015'] }]));
    await t.start();
    expect(t.service.list()).toHaveLength(1);
  });

  it('reports an unknown town', async () => {
    const t = await setup({ latitude: null, longitude: null, location: 'Atlantis' });
    await t.start();
    expect(t.errors.at(-1)).toMatch(/isn't one of BOM's forecast locations/);
  });

  it('reports a location outside every warning area', async () => {
    const t = await setup({ latitude: 51.5, longitude: -0.1 });
    await t.start();
    expect(t.errors.at(-1)).toMatch(/isn't inside any BOM warning area/);
  });

  describe('settings check', () => {
    const check = async (settings: Record<string, unknown>, failing = false) => {
      const t = await setup();
      t.setFailing(failing);
      const base = { location: '', latitude: null, longitude: null, refreshMinutes: 5 };
      return t.module.validateSettings!({ ...base, ...settings } as never, {
        signal: new AbortController().signal,
        cacheDir: t.ctx.cacheDir,
        log: t.ctx.log,
      });
    };

    it('accepts coordinates or a known town', async () => {
      expect(await check({ latitude: -27.5, longitude: 153 })).toBeNull();
      expect(await check({ location: 'brisbane' })).toBeNull();
    });

    it('rejects missing, half-set or unknown locations', async () => {
      expect(await check({})).toMatch(/Set a town/);
      expect(await check({ latitude: -27.5 })).toMatch(/both latitude and longitude/);
      expect(await check({ location: 'Bris' })).toMatch(/Did you mean Brisbane QLD/);
      // Even though coordinates take priority, a bad town is still caught.
      expect(await check({ latitude: -27.5, longitude: 153, location: 'zzzz' })).toMatch(/isn't one of BOM's/);
    });

    it("throws (so the save goes ahead) when BOM can't be reached", async () => {
      await expect(check({ location: 'Brisbane' }, true)).rejects.toThrow(/ETIMEDOUT/);
    });

    it('caches the town list', async () => {
      const t = await setup();
      const opts = { signal: new AbortController().signal, cacheDir: t.ctx.cacheDir, log: t.ctx.log };
      const settings = { location: 'Brisbane', latitude: null, longitude: null, refreshMinutes: 5 };
      await t.module.validateSettings!(settings, opts);
      t.setFailing(true);
      expect(await t.module.validateSettings!(settings, opts)).toBeNull();
    });
  });

  it('refuses to start without a location', async () => {
    const t = await setup({ latitude: null, longitude: null, location: '' });
    expect(() => t.module.start(t.ctx)).toThrow(/Set a town/);
  });
});
