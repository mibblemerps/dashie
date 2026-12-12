import { describe, expect, it } from 'vitest';
import { defaultConfig, effectiveSize, normalizeConfig, validateConfig } from './config.js';
import type { ServerModule } from './module-api.js';
import { redactSecrets, resolveSettings, validateSettingsUpdate } from './settings-schema.js';
import { hashPassword, verifyPassword } from './auth.js';
import type { SettingDefinition } from '../shared/types.js';

const mod = (id: string, w: number, h: number): ServerModule => ({
  id,
  name: id.toUpperCase(),
  description: '',
  size: { w, h },
  settings: [],
  start() {},
});

const modules = [mod('a', 4, 2), mod('b', 2, 2)];

function config(pins: Record<string, { x: number; y: number } | null>, grid = { cols: 16, rows: 9 }) {
  const cfg = normalizeConfig(defaultConfig(), modules);
  cfg.general.grid = grid;
  for (const [id, pinned] of Object.entries(pins)) cfg.modules[id] = { enabled: true, pinned, settings: {} };
  return cfg;
}

describe('validateConfig', () => {
  it('accepts a valid config', () => {
    expect(() => validateConfig(config({ a: { x: 0, y: 0 }, b: { x: 4, y: 0 } }), modules)).not.toThrow();
  });

  it('blocks resizing the grid so a pinned module would be cut off', () => {
    expect(() => validateConfig(config({ a: { x: 12, y: 0 } }, { cols: 15, rows: 9 }), modules)).toThrow(
      /doesn't fit a 15×9 grid/,
    );
  });

  it('rejects overlapping pinned modules', () => {
    expect(() => validateConfig(config({ a: { x: 0, y: 0 }, b: { x: 3, y: 1 } }), modules)).toThrow(/overlap/);
  });

  it('ignores overlaps with disabled modules', () => {
    const cfg = config({ a: { x: 0, y: 0 }, b: { x: 3, y: 1 } });
    cfg.modules.b!.enabled = false;
    expect(() => validateConfig(cfg, modules)).not.toThrow();
  });

  it('rejects silly grid sizes', () => {
    expect(() => validateConfig(config({}, { cols: 0, rows: 9 }), modules)).toThrow(/Columns/);
    expect(() => validateConfig(config({}, { cols: 16, rows: 2.5 }), modules)).toThrow(/Rows/);
  });

  it('defaults the layout mode to first fit and rejects unknown ones', () => {
    const cfg = config({});
    expect(cfg.general.layoutMode).toBe('first-fit');
    cfg.general.layoutMode = 'exact';
    expect(() => validateConfig(cfg, modules)).not.toThrow();
    cfg.general.layoutMode = 'tetris' as never;
    expect(() => validateConfig(cfg, modules)).toThrow(/Unknown layout mode/);
  });

  it('defaults the timezone to Adelaide and rejects unknown ones', () => {
    const cfg = config({});
    expect(cfg.general.timezone).toBe('Australia/Adelaide');
    cfg.general.timezone = 'Mars/Olympus_Mons';
    expect(() => validateConfig(cfg, modules)).toThrow(/Unknown timezone/);
    cfg.general.timezone = '';
    expect(() => validateConfig(cfg, modules)).toThrow(/Unknown timezone/);
  });
});

describe('renamed modules', () => {
  it('moves the saved config to the new ID', () => {
    const cfg = defaultConfig();
    cfg.modules['bom-alerts'] = { enabled: true, pinned: null, settings: { location: 'Brisbane' } };
    const normalized = normalizeConfig(cfg, [mod('bom', 4, 4)]);
    expect(normalized.modules.bom).toEqual({ enabled: true, pinned: null, settings: { location: 'Brisbane' } });
    expect(normalized.modules['bom-alerts']).toBeUndefined();
  });
});

describe('module sizes', () => {
  const sized = [mod('a', 4, 2), mod('b', 2, 2)];
  const withSize = (size: { w: number; h: number }, pinned: { x: number; y: number } | null = null) => {
    const cfg = config({ b: { x: 8, y: 0 } });
    cfg.modules.a = { enabled: true, pinned, size, settings: {} };
    return cfg;
  };

  it('uses the override for effective size', () => {
    expect(effectiveSize(sized[0]!, { enabled: true, pinned: null, size: { w: 3, h: 3 }, settings: {} })).toEqual({ w: 3, h: 3 });
    expect(effectiveSize(sized[0]!, { enabled: true, pinned: null, settings: {} })).toEqual({ w: 4, h: 2 });
  });

  it('allows any size from 1×1 up to the grid', () => {
    expect(() => validateConfig(withSize({ w: 1, h: 1 }), sized)).not.toThrow();
    expect(() => validateConfig(withSize({ w: 0, h: 1 }), sized)).toThrow(/at least 1×1/);
    expect(() => validateConfig(withSize({ w: 16, h: 9 }), sized)).not.toThrow();
    expect(() => validateConfig(withSize({ w: 17, h: 2 }), sized)).toThrow(/bigger than the 16×9 grid/);
    expect(() => validateConfig(withSize({ w: 2.5, h: 2 }), sized)).toThrow(/whole cells/);
  });

  it('checks pinned overlap and bounds using the resized size', () => {
    // a at (4,0) resized to 6 wide would cover x=4..9, overlapping b at x=8.
    expect(() => validateConfig(withSize({ w: 6, h: 2 }, { x: 4, y: 0 }), sized)).toThrow(/overlap/);
    expect(() => validateConfig(withSize({ w: 4, h: 2 }, { x: 4, y: 0 }), sized)).not.toThrow();
    expect(() => validateConfig(withSize({ w: 6, h: 4 }, { x: 0, y: 6 }), sized)).toThrow(/doesn't fit/);
  });
});

describe('background modules', () => {
  const bg: ServerModule = { id: 'bg', name: 'BG', description: '', background: true, settings: [], start() {} };
  const withBg = [...modules, bg];

  it('passes validation without a size or position', () => {
    const cfg = normalizeConfig(defaultConfig(), withBg);
    cfg.modules.bg!.enabled = true;
    expect(() => validateConfig(cfg, withBg)).not.toThrow();
  });

  it('rejects a pin or size', () => {
    const cfg = normalizeConfig(defaultConfig(), withBg);
    cfg.modules.bg!.pinned = { x: 0, y: 0 };
    expect(() => validateConfig(cfg, withBg)).toThrow(/background/);
  });

  it('drops stale layout config when normalizing', () => {
    const cfg = defaultConfig();
    cfg.modules.bg = { enabled: true, pinned: { x: 1, y: 1 }, size: { w: 2, h: 2 }, settings: {} };
    const normalized = normalizeConfig(cfg, withBg);
    expect(normalized.modules.bg).toEqual({ enabled: true, pinned: null, settings: {} });
    expect(() => validateConfig(normalized, withBg)).not.toThrow();
  });
});

describe('settings schema', () => {
  const schema: SettingDefinition[] = [
    { id: 'n', name: 'Number', type: 'number', default: 5, min: 1, max: 10 },
    { id: 'lat', name: 'Lat', type: 'number', default: null },
    { id: 'flag', name: 'Flag', type: 'bool', default: false },
    { id: 'mode', name: 'Mode', type: 'enum', default: 'a', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] },
    { id: 'key', name: 'Key', type: 'string', default: '', secret: true },
  ];

  it('merges stored values over defaults and drops invalid ones', () => {
    expect(resolveSettings(schema, { n: 7, mode: 'zzz', flag: 'yes' as never })).toEqual({
      n: 7,
      lat: null,
      flag: false,
      mode: 'a',
      key: '',
    });
  });

  it('validates updates', () => {
    expect(validateSettingsUpdate(schema, { n: '3', lat: null, mode: 'b' })).toEqual({ n: 3, lat: null, mode: 'b' });
    expect(() => validateSettingsUpdate(schema, { n: 11 })).toThrow(/at most 10/);
    expect(() => validateSettingsUpdate(schema, { flag: 'true' })).toThrow(/true or false/);
    expect(() => validateSettingsUpdate(schema, { nope: 1 })).toThrow(/Unknown setting/);
  });

  it('never returns secret values', () => {
    expect(redactSecrets(schema, { n: 1, key: 'hunter2' })).toEqual({
      settings: { n: 1, key: null },
      secretsSet: ['key'],
    });
  });
});

describe('password hashing', () => {
  it('verifies the right password only', async () => {
    const hash = await hashPassword('correct horse');
    expect(hash).not.toContain('correct horse');
    expect(await verifyPassword('correct horse', hash)).toBe(true);
    expect(await verifyPassword('wrong', hash)).toBe(false);
    expect(await verifyPassword('x', 'garbage')).toBe(false);
  });
});
