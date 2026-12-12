import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AlertService } from '../../server/alerts.js';
import { crc32, deflateSync } from 'node:zlib';
import type { ModuleContext } from '../../server/module-api.js';
import { AREA_LAYERS, areasContaining, findPlace, parseLocationQuery, PLACES_FILE, readPlaces, warningBody, warningIcon } from './bom.js';
import { matchAlert, parseCap } from './cap.js';
import { decodePng } from './png.js';
import { frameTime, imagePosition, productId, rainNear, readRadarSites, sitesByDistance } from './radar.js';
import { type BomSource, createBomModule, type RemoteFile } from './server.js';
import type { BomData } from './types.js';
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
  const width = 40;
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

type Rgb = [number, number, number];

/** A palette PNG; `pixel(x, y)` returns a palette index (0 is transparent). */
function png(width: number, height: number, palette: Rgb[], pixel: (x: number, y: number) => number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'latin1');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
    return Buffer.concat([head, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 3;
  const raw = Buffer.alloc(height * (width + 1));
  for (let y = 0; y < height; y++) {
    // Use the "Up" filter on odd rows, to exercise unfiltering.
    const filter = y % 2;
    raw[y * (width + 1)] = filter;
    for (let x = 0; x < width; x++) {
      const value = pixel(x, y);
      const above = y > 0 ? pixel(x, y - 1) : 0;
      raw[y * (width + 1) + 1 + x] = filter === 1 ? (value - above) & 0xff : value;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('PLTE', Buffer.from(palette.flat())),
    chunk('tRNS', Buffer.from([0])),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** A 512×512 radar frame with a disc of moderate rain centred on (cx, cy). */
const radarFrame = (cx: number, cy: number, r = 12) =>
  png(512, 512, [[0, 0, 0], [20, 20, 255], [245, 245, 255]], (x, y) => ((x - cx) ** 2 + (y - cy) ** 2 <= r * r ? 1 : 0));

const RADAR_SITES = dbf(
  ['Name', 'RADAR_ID', 'LONGITUDE', 'LATITUDE', 'FULL_NAME', 'STATE', 'STATUS'],
  [
    ['Brisbane', '66', '153.24', '-27.7178', 'Brisbane (Mt Stapylton)', 'QLD', 'Public'],
    ['Marburg', '50', '152.539', '-27.608', 'Brisbane (Marburg)', 'QLD', 'Public'],
    ['Secret', '99', '153.0', '-27.5', 'Right on top of you', 'QLD', 'Reg_users'],
  ],
);

// ---- Unit tests ----

describe('PNG decoding', () => {
  it('decodes palette images with transparency and filters', () => {
    const image = decodePng(png(3, 2, [[0, 0, 0], [255, 0, 0], [0, 0, 255]], (x, y) => (x + y) % 3));
    expect(image.width).toBe(3);
    expect([...image.rgba.subarray(0, 12)]).toEqual([0, 0, 0, 0, 255, 0, 0, 255, 0, 0, 255, 255]);
    expect([...image.rgba.subarray(12, 16)]).toEqual([255, 0, 0, 255]); // (0,1) = index 1, from an "Up"-filtered row
  });

  it('rejects other files', () => {
    expect(() => decodePng(Buffer.from('GIF89a'))).toThrow(/Not a PNG/);
  });
});

describe('radar', () => {
  const sites = readRadarSites(RADAR_SITES);
  const home = { lat: -27.5, lon: 153 };

  it('reads public radar sites only', () => {
    expect(sites.map((s) => s.id)).toEqual([66, 50]);
  });

  it('sorts sites by distance and names products', () => {
    expect(sitesByDistance(sites, { lat: -27.6, lon: 152.5 }).map((s) => s.id)).toEqual([50, 66]);
    expect(productId(66, '128')).toBe('IDR663');
    expect(productId(2, '512')).toBe('IDR021');
  });

  it('places a location on the image', () => {
    const site = sites[0]!;
    expect(imagePosition(site, 128, site)).toEqual({ x: 0.5, y: 0.5 });
    const p = imagePosition(site, 128, home); // ~24 km west and north
    expect(p.x).toBeCloseTo(0.407, 2);
    expect(p.y).toBeCloseTo(0.406, 2);
  });

  it('reads frame times', () => {
    expect(frameTime('IDR663.T.202612120429.png')).toBe(Date.UTC(2026, 11, 12, 4, 29));
    expect(frameTime('IDR663.background.png')).toBeNull();
  });

  it('spots rain near a point', () => {
    const at = { x: 200 / 512, y: 200 / 512 };
    expect(rainNear(radarFrame(200, 200), at, 20, 128)).toBe(true);
    expect(rainNear(radarFrame(230, 200), at, 20, 128)).toBe(true); // 15 km away, within 20 km
    expect(rainNear(radarFrame(450, 450), at, 20, 128)).toBe(false);
    // The faintest level (drizzle, clutter) doesn't count.
    const drizzle = png(512, 512, [[0, 0, 0], [245, 245, 255]], (x, y) => ((x - 200) ** 2 + (y - 200) ** 2 < 400 ? 1 : 0));
    expect(rainNear(drizzle, at, 20, 128)).toBe(false);
  });
});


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

// ---- The module, against a fake FTP server ----

describe('BOM module', () => {
  let cacheDir: string;
  afterEach(async () => {
    vi.useRealTimers();
    await rm(cacheDir, { recursive: true, force: true });
  });

  // The location (-27.5, 153) sits in one Southeast Coast polygon, about 24 km NW of radar 66,
  // which puts it at pixel (208, 208) on the 128 km image.
  const HOME_PX = [208, 208] as const;

  async function setup(settings: Record<string, unknown> = {}) {
    cacheDir = await mkdtemp(join(tmpdir(), 'dashie-bom-'));
    vi.useFakeTimers({ now: Date.parse('2026-12-12T04:00:00Z'), toFake: ['setInterval', 'clearInterval', 'Date'] });

    const files = new Map<string, { data: Buffer; version: number }>();
    const put = (path: string, data: Buffer | string) =>
      files.set(path, { data: Buffer.from(data), version: (files.get(path)?.version ?? 0) + 1 });
    const spatial = '/anon/home/adfd/spatial';
    for (const layer of AREA_LAYERS) {
      put(`${spatial}/${layer}.shp`, shp([]));
      put(`${spatial}/${layer}.dbf`, dbf(['AAC', 'DIST_NAME'], []));
    }
    put(`${spatial}/IDM00001.shp`, shp([[square(152, -28, 2)], [square(140, -20, 2)]]));
    put(`${spatial}/IDM00001.dbf`, dbf(['AAC', 'DIST_NAME'], [['QLD_PW015', 'Southeast Coast'], ['QLD_PW010', 'North West']]));
    put(`${spatial}/${PLACES_FILE}.dbf`, dbf(['PT_NAME', 'STATE_CODE', 'LAT', 'LON'], [['Brisbane', 'QLD', '-27.5', '153']]));
    put(`${spatial}/IDR00006.dbf`, RADAR_SITES);
    for (const name of ['background', 'topography', 'locations', 'range']) {
      put(`/anon/gen/radar_transparencies/IDR663.${name}.png`, `layer ${name}`);
    }
    put('/anon/gen/radar_transparencies/IDR504.background.png', 'only 64 km for Marburg');
    const addFrame = (minute: number, rainAt: readonly [number, number]) =>
      put(`/anon/gen/radar/IDR663.T.20261212${String(400 + minute).padStart(4, '0')}.png`, radarFrame(...rainAt));
    const setWarning = (name: string, body: string) => put(`/anon/gen/fwo/${name}`, body);
    addFrame(0, [450, 450]); // one dry frame, so there's always a radar to show

    const gets: string[] = [];
    let failing = false;
    const source: BomSource = {
      list: async (path) => {
        // A directory, or a glob like /dir/IDR663.T.* (as the FTP server supports).
        const pattern = path.includes('*')
          ? new RegExp(`^${path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')}$`)
          : new RegExp(`^${path.replace(/[.+?^${}()|[\]\\]/g, '\\$&')}/[^/]+$`);
        return [...files]
          .filter(([p]) => pattern.test(p))
          .map(([p, f]): RemoteFile => ({ name: p.split('/').pop()!, size: f.data.length, modified: String(f.version) }));
      },
      get: async (path) => {
        gets.push(path);
        const file = files.get(path);
        if (!file) throw new Error(`550 ${path}: No such file`);
        return file.data;
      },
      close() {},
    };
    const module = createBomModule(async () => {
      if (failing) throw new Error('connect ETIMEDOUT');
      return source;
    });

    const service = new AlertService(() => Date.now());
    const published: BomData[] = [];
    const importance: number[] = [];
    const assets = new Map<string, Buffer>();
    const ctx: ModuleContext<any> = {
      id: 'bom',
      settings: {
        location: '',
        latitude: -27.5,
        longitude: 153,
        refreshMinutes: 5,
        radarRange: '128',
        radarId: null,
        frames: 3,
        rainRadiusKm: 20,
        importanceRain: 0.7,
        importanceClear: 0.2,
        ...settings,
      },
      signal: new AbortController().signal,
      cacheDir,
      publish: (d) => published.push(d as BomData),
      setImportance: (i) => importance.push(i),
      assets: {
        put: (name, data) => {
          assets.set(name, data);
          return `/asset/${name}`;
        },
        delete: (name) => void assets.delete(name),
      },
      interval: (fn, ms, immediate) => {
        setInterval(fn, ms);
        if (immediate) void fn();
      },
      alerts: {
        raise: (a) => service.raise('bom', a),
        markPersistent: (id) => service.markPersistent('bom', id),
        clear: (id) => service.clear('bom', id),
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
    const latest = () => published.at(-1)!;
    return {
      module, ctx, service, published, latest, importance, assets, gets, addFrame, setWarning, start, advance, flush,
      setFailing: (f: boolean) => (failing = f),
    };
  }

  describe('radar', () => {
    it('shows the latest frames from the nearest radar, with its map layers', async () => {
      const t = await setup();
      for (let m = 0; m < 5; m++) t.addFrame(m * 5, [450, 450]);
      await t.start();
      const data = t.latest();
      expect(data.status).toBe('ok');
      if (data.status !== 'ok') return;
      expect(data.radar).toMatchObject({
        name: 'Brisbane (Mt Stapylton)',
        rangeKm: 128,
        layersBelow: ['/asset/IDR663.background.png', '/asset/IDR663.topography.png'],
        layersAbove: ['/asset/IDR663.range.png', '/asset/IDR663.locations.png'],
      });
      expect(data.radar!.frames.map((f) => f.url)).toEqual([
        '/asset/IDR663.T.202612120410.png',
        '/asset/IDR663.T.202612120415.png',
        '/asset/IDR663.T.202612120420.png',
      ]);
      expect(data.radar!.marker!.x).toBeCloseTo(0.407, 2);
      expect(data.raining).toBe(false);
    });

    it('drops old frames as new ones arrive, and only downloads new ones', async () => {
      const t = await setup();
      for (let m = 0; m < 3; m++) t.addFrame(m * 5, [450, 450]);
      await t.start();
      t.addFrame(15, [450, 450]);
      t.gets.length = 0;
      await t.advance(5 * 60_000);
      expect(t.gets.filter((g) => g.includes('/radar/'))).toEqual(['/anon/gen/radar/IDR663.T.202612120415.png']);
      expect([...t.assets.keys()].filter((k) => k.includes('.T.'))).toEqual([
        'IDR663.T.202612120405.png',
        'IDR663.T.202612120410.png',
        'IDR663.T.202612120415.png',
      ]);
    });

    it('raises importance while it rains nearby, and drops it when it clears', async () => {
      const t = await setup();
      t.addFrame(0, [450, 450]);
      await t.start();
      expect(t.importance).toEqual([0.2]);

      t.addFrame(5, HOME_PX);
      await t.advance(5 * 60_000);
      expect(t.latest()).toMatchObject({ status: 'ok', raining: true });
      expect(t.importance).toEqual([0.2, 0.7]);

      t.addFrame(10, [450, 450]);
      await t.advance(5 * 60_000);
      expect(t.importance).toEqual([0.2, 0.7, 0.2]);
    });

    it('uses the storm importance while a thunderstorm warning is in force', async () => {
      const t = await setup();
      t.addFrame(0, [450, 450]);
      t.setWarning('IDQ21033.cap.xml', cap([{ headline: 'Severe Thunderstorm Warning', event: 'Thunderstorm', codes: ['QLD_PW015'] }]));
      await t.start();
      expect(t.importance.at(-1)).toBe(0.7);
      expect(t.latest()).toMatchObject({ warnings: [{ icon: '⛈️', name: 'Severe Thunderstorm Warning' }] });
    });

    it("doesn't count a heatwave as stormy", async () => {
      const t = await setup();
      t.addFrame(0, [450, 450]);
      t.setWarning('IDQ21013.cap.xml', cap([{ headline: 'Heatwave', codes: ['QLD_PW015'] }]));
      await t.start();
      expect(t.importance).toEqual([0.2]);
    });

    it('uses a chosen radar, and explains when it lacks the range', async () => {
      const t = await setup({ radarId: 50 });
      await t.start();
      expect(t.latest()).toMatchObject({ status: 'error', message: expect.stringMatching(/Radar 50 has no 128 km images/) });
    });

    it('keeps showing the radar through a failed refresh, flagged', async () => {
      const t = await setup();
      t.addFrame(0, [450, 450]);
      await t.start();
      t.setFailing(true);
      await t.advance(5 * 60_000);
      expect(t.latest()).toMatchObject({ status: 'ok', error: expect.stringMatching(/ETIMEDOUT/) });
      if (t.latest().status === 'ok') expect((t.latest() as { radar: unknown }).radar).not.toBeNull();
    });
  });

  describe('warnings', () => {
    it('keeps a warning persistent until BOM cancels it', async () => {
      const t = await setup();
      t.setWarning('IDQ21013.cap.xml', cap([{ headline: 'Severe heatwave warning for Queensland', codes: ['QLD_PW015'] }]));
      t.setWarning('IDQ20829.cap.xml', cap([{ headline: 'Flood Warning elsewhere', codes: ['QLD_RC170'] }]));
      await t.start();
      expect(t.service.list()).toMatchObject([
        { id: 'bom:IDQ21013', name: 'Severe heatwave warning for Queensland', icon: '🌡️', persistent: true },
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
      expect(t.latest()).toMatchObject({ error: expect.stringMatching(/ETIMEDOUT/) });
      expect(t.service.list()[0]!.persistent).toBe(true);
      t.setFailing(false);
      await t.advance(5 * 60_000);
      expect(t.latest()).not.toHaveProperty('error');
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

    it('caches the warning areas and boundary files', async () => {
      const t = await setup();
      await t.start();
      const cached = JSON.parse(await readFile(join(t.ctx.cacheDir, 'areas.json'), 'utf8'));
      expect(cached).toMatchObject({ key: 'coords:-27.5000,153.0000', areas: [{ code: 'QLD_PW015', name: 'Southeast Coast' }] });

      // A restart, and then a new location, need no boundary downloads.
      t.gets.length = 0;
      void t.module.start(t.ctx);
      await t.flush();
      const moved = { ...t.ctx, settings: { ...t.ctx.settings, latitude: -27.4, longitude: 153.1 } };
      void t.module.start(moved);
      await t.flush();
      expect(t.gets.filter((g) => g.includes('/spatial/'))).toEqual([]);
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
      expect(t.latest()).toMatchObject({ status: 'error', message: expect.stringMatching(/isn't one of BOM's forecast locations/) });
    });

    it('reports a location outside every warning area', async () => {
      const t = await setup({ latitude: 51.5, longitude: -0.1 });
      await t.start();
      expect(t.latest()).toMatchObject({ error: expect.stringMatching(/isn't inside any BOM warning area/) });
    });
  });

  describe('settings check', () => {
    const check = async (settings: Record<string, unknown>, failing = false) => {
      const t = await setup();
      t.setFailing(failing);
      const base = { ...t.ctx.settings, latitude: null, longitude: null };
      return t.module.validateSettings!({ ...base, ...settings } as never, {
        signal: new AbortController().signal,
        cacheDir: t.ctx.cacheDir,
        log: t.ctx.log,
      });
    };

    it('accepts coordinates or a known town', async () => {
      expect(await check({ latitude: -27.5, longitude: 153 })).toBeNull();
      expect(await check({ location: 'brisbane' })).toBeNull();
      expect(await check({ location: 'brisbane', radarId: 66 })).toBeNull();
    });

    it('rejects missing, half-set or unknown locations, and unknown radars', async () => {
      expect(await check({})).toMatch(/Set a town/);
      expect(await check({ latitude: -27.5 })).toMatch(/both latitude and longitude/);
      expect(await check({ location: 'Bris' })).toMatch(/Did you mean Brisbane QLD/);
      // Even though coordinates take priority, a bad town is still caught.
      expect(await check({ latitude: -27.5, longitude: 153, location: 'zzzz' })).toMatch(/isn't one of BOM's/);
      expect(await check({ location: 'Brisbane', radarId: 99 })).toMatch(/no public BOM radar number 99/);
    });

    it("throws (so the save goes ahead) when BOM can't be reached", async () => {
      await expect(check({ location: 'Brisbane' }, true)).rejects.toThrow(/ETIMEDOUT/);
    });
  });

  it('refuses to start without a location', async () => {
    const t = await setup({ latitude: null, longitude: null, location: '' });
    expect(() => t.module.start(t.ctx)).toThrow(/Set a town/);
  });
});
