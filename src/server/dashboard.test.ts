import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultConfig } from './config.js';
import { Dashboard } from './dashboard.js';
import { defineBackgroundModule, defineModule } from './module-api.js';

function setup(validateSettings: (s: { name: string }) => string | null | Promise<string | null>) {
  const calls: string[] = [];
  const mod = defineBackgroundModule<{ name: string }>({
    id: 'mod',
    name: 'Mod',
    description: '',
    settings: [{ id: 'name', name: 'Name', type: 'string', default: '' }],
    validateSettings: (settings) => {
      calls.push(settings.name);
      return validateSettings(settings);
    },
    start() {},
  });
  const dashboard = new Dashboard({
    modules: [mod],
    store: { save: async () => {} } as never,
    config: defaultConfig(),
    listThemes: async () => ['default'],
    cacheDir: '/nonexistent',
  });
  const settings = async () => (await dashboard.settingsState()).modules[0]!;
  return { dashboard, calls, settings };
}

describe('settings validation', () => {
  afterEach(() => vi.useRealTimers());

  it('rejects a save when the module reports a problem', async () => {
    const t = setup((s) => (s.name === 'bad' ? 'Bad name' : null));
    await expect(t.dashboard.updateModule('mod', { settings: { name: 'bad' } })).rejects.toThrow('Bad name');
    expect((await t.settings()).settings.name).toBe('');
    await t.dashboard.updateModule('mod', { settings: { name: 'good' } });
    expect((await t.settings()).settings.name).toBe('good');
  });

  it('checks when the module is enabled, but not when it is disabled or nothing changed', async () => {
    const t = setup(() => null);
    await t.dashboard.updateModule('mod', { enabled: true });
    await t.dashboard.updateModule('mod', { settings: { name: 'a' } });
    await t.dashboard.updateModule('mod', { settings: { name: 'a' } });
    await t.dashboard.updateModule('mod', { enabled: false });
    expect(t.calls).toEqual(['', 'a']);
  });

  it('saves anyway when the check throws', async () => {
    const t = setup(() => {
      throw new Error('offline');
    });
    await t.dashboard.updateModule('mod', { settings: { name: 'x' } });
    expect((await t.settings()).settings.name).toBe('x');
  });

  it('saves anyway when the check times out', async () => {
    vi.useFakeTimers();
    const t = setup(() => new Promise(() => {}));
    const save = t.dashboard.updateModule('mod', { settings: { name: 'x' } });
    await vi.advanceTimersByTimeAsync(15_000);
    await save;
    expect((await t.settings()).settings.name).toBe('x');
  });
});

describe('module assets', () => {
  it('serves what a module puts, under a URL that changes with the content', async () => {
    let put!: (name: string, data: string) => string;
    let remove!: (name: string) => void;
    const mod = defineModule({
      id: 'pics',
      name: 'Pics',
      description: '',
      size: { w: 1, h: 1 },
      settings: [],
      start(ctx) {
        put = (name, data) => ctx.assets.put(name, Buffer.from(data), 'image/png');
        remove = (name) => ctx.assets.delete(name);
      },
    });
    const config = defaultConfig();
    config.modules.pics = { enabled: true, pinned: null, settings: {} };
    const dashboard = new Dashboard({
      modules: [mod],
      store: { save: async () => {} } as never,
      config,
      listThemes: async () => ['default'],
      cacheDir: '/nonexistent',
    });
    await dashboard.start();

    const a = put('a.png', 'one');
    expect(a).toMatch(/^\/modules\/pics\/assets\/a\.png\?v=[0-9a-f]{12}$/);
    expect(put('a.png', 'two')).not.toBe(a);
    expect(dashboard.asset('pics', 'a.png')).toEqual({ data: Buffer.from('two'), contentType: 'image/png' });
    expect(() => put('../x', 'nope')).toThrow(/Invalid asset name/);
    remove('a.png');
    expect(dashboard.asset('pics', 'a.png')).toBeUndefined();

    put('b.png', 'three');
    await dashboard.updateModule('pics', { enabled: false });
    expect(dashboard.asset('pics', 'b.png')).toBeUndefined();
  });
});

describe('renamed modules', () => {
  it("moves the old module's cache directory", async () => {
    const cacheDir = await mkdtemp(join(tmpdir(), 'dashie-cache-'));
    try {
      await mkdir(join(cacheDir, 'bom-alerts'));
      await writeFile(join(cacheDir, 'bom-alerts', 'areas.json'), '{}');
      const dashboard = new Dashboard({
        modules: [],
        store: { save: async () => {} } as never,
        config: defaultConfig(),
        listThemes: async () => ['default'],
        cacheDir,
      });
      await dashboard.start();
      expect(await readFile(join(cacheDir, 'bom', 'areas.json'), 'utf8')).toBe('{}');
    } finally {
      await rm(cacheDir, { recursive: true, force: true });
    }
  });
});

describe('timezone', () => {
  it('gives modules the current timezone, without a restart when it changes', async () => {
    let read!: () => string;
    let starts = 0;
    const mod = defineModule({
      id: 'tz',
      name: 'TZ',
      description: '',
      size: { w: 1, h: 1 },
      settings: [],
      start(ctx) {
        starts++;
        read = () => ctx.timezone;
      },
    });
    const config = defaultConfig();
    config.modules.tz = { enabled: true, pinned: null, settings: {} };
    const dashboard = new Dashboard({
      modules: [mod],
      store: { save: async () => {} } as never,
      config,
      listThemes: async () => ['default'],
      cacheDir: '/nonexistent',
    });
    await dashboard.start();
    expect(read()).toBe('Australia/Adelaide');

    await dashboard.updateGeneral({ timezone: 'Europe/London' });
    expect(read()).toBe('Europe/London');
    expect(starts).toBe(1);
    expect((await dashboard.settingsState()).general.timezone).toBe('Europe/London');
    await expect(dashboard.updateGeneral({ timezone: 'Nowhere/Special' })).rejects.toThrow(/Unknown timezone/);
  });
});
