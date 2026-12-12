import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { isLayoutMode, LAYOUT_MODES, type GridPosition, type GridSize, type LayoutMode, type ModuleSize, type SettingValues } from '../shared/types.js';
import { HomeAssistantError, type HomeAssistantConfig, normalizeHaUrl } from './homeassistant.js';
import type { DisplayModule, ServerModule } from './module-api.js';
import { ValidationError } from './settings-schema.js';

export interface ModuleConfig {
  enabled: boolean;
  pinned: GridPosition | null;
  /** User-chosen size, or null/absent for the module's default. */
  size?: ModuleSize | null;
  settings: SettingValues;
}

export interface DashieConfig {
  version: 1;
  general: {
    theme: string;
    grid: GridSize;
    /** How dynamic modules are packed into the grid. */
    layoutMode: LayoutMode;
    /** IANA timezone name, used by modules that need the local date or time. */
    timezone: string;
    /** scrypt hash, or null for no password. */
    passwordHash: string | null;
    /** Shared by every module that reads from Home Assistant. */
    homeAssistant: HomeAssistantConfig;
  };
  modules: Record<string, ModuleConfig>;
}

export const GRID_LIMITS = { min: 1, max: 48 };
export const DEFAULT_TIMEZONE = 'Australia/Adelaide';

export function isValidTimezone(timezone: string): boolean {
  if (!timezone) return false;
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

/** The user's size if set, otherwise the module default. */
export function effectiveSize(mod: DisplayModule<any>, cfg: ModuleConfig | undefined): ModuleSize {
  return cfg?.size ?? mod.size;
}

/** Modules whose ID changed: their saved config (and cache directory) moves to the new ID. */
export const RENAMED_MODULES: Record<string, string> = {
  'bom-alerts': 'bom',
};

/** Defaults used the first time Dashie runs, or for modules added later. */
const FIRST_RUN_MODULES: Record<string, Partial<ModuleConfig>> = {
  clock: { enabled: true, pinned: { x: 0, y: 0 } },
  alerts: { enabled: true, pinned: { x: 12, y: 0 } },
  weather: { enabled: true },
};

export function defaultConfig(): DashieConfig {
  return {
    version: 1,
    general: {
      theme: 'default',
      grid: { cols: 16, rows: 9 },
      layoutMode: LAYOUT_MODES[0].value,
      timezone: DEFAULT_TIMEZONE,
      passwordHash: null,
      homeAssistant: { url: '', token: null },
    },
    modules: {},
  };
}

/** Fills in missing module entries so every registered module has a config, and drops stale layout for background modules. */
export function normalizeConfig(config: DashieConfig, modules: ServerModule<any>[]): DashieConfig {
  const result = structuredClone(config);
  for (const [from, to] of Object.entries(RENAMED_MODULES)) {
    if (result.modules[from] && !result.modules[to]) result.modules[to] = result.modules[from];
    delete result.modules[from];
  }
  for (const mod of modules) {
    const existing = result.modules[mod.id];
    if (existing) {
      // Background modules have no cell, e.g. if a module stopped having a UI.
      if (mod.background) {
        existing.pinned = null;
        delete existing.size;
      }
      continue;
    }
    const firstRun = FIRST_RUN_MODULES[mod.id] ?? {};
    result.modules[mod.id] = {
      enabled: firstRun.enabled ?? false,
      pinned: firstRun.pinned ?? null,
      settings: {},
    };
  }
  return result;
}

/**
 * Checks the parts of the config that would make the board inconsistent:
 * grid bounds, pinned modules fitting in the grid, pinned modules overlapping, and
 * background modules having no size or position.
 */
export function validateConfig(config: DashieConfig, modules: ServerModule<any>[]): void {
  const { cols, rows } = config.general.grid;
  for (const [name, value] of [['Columns', cols], ['Rows', rows]] as const) {
    if (!Number.isInteger(value) || value < GRID_LIMITS.min || value > GRID_LIMITS.max) {
      throw new ValidationError(`${name} must be a whole number from ${GRID_LIMITS.min} to ${GRID_LIMITS.max}`);
    }
  }

  if (!isLayoutMode(config.general.layoutMode)) {
    throw new ValidationError(`Unknown layout mode "${String(config.general.layoutMode)}"`);
  }

  if (!isValidTimezone(config.general.timezone)) {
    throw new ValidationError(`Unknown timezone "${config.general.timezone}". Use an IANA name such as ${DEFAULT_TIMEZONE}.`);
  }

  try {
    normalizeHaUrl(config.general.homeAssistant.url);
  } catch (err) {
    if (err instanceof HomeAssistantError) throw new ValidationError(err.message);
    throw err;
  }

  const occupied = new Map<string, string>();
  for (const mod of modules) {
    const cfg = config.modules[mod.id];
    if (mod.background) {
      if (cfg?.pinned || cfg?.size) throw new ValidationError(`${mod.name} runs in the background and has no size or position`);
      continue;
    }
    if (cfg?.size) {
      const { w, h } = cfg.size;
      if (!Number.isInteger(w) || !Number.isInteger(h)) {
        throw new ValidationError(`${mod.name}'s size must be whole cells`);
      }
      if (w < 1 || h < 1) throw new ValidationError(`${mod.name} must be at least 1×1`);
      if (w > cols || h > rows) {
        throw new ValidationError(`${mod.name} can't be bigger than the ${cols}×${rows} grid`);
      }
    }
    if (!cfg?.pinned) continue;
    const size = effectiveSize(mod, cfg);
    const { x, y } = cfg.pinned;
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0) {
      throw new ValidationError(`${mod.name} has an invalid pinned position`);
    }
    // Every pinned module must fit, enabled or not, so a grid resize can't cut one off.
    if (x + size.w > cols || y + size.h > rows) {
      throw new ValidationError(
        `${mod.name} is pinned at (${x}, ${y}) and is ${size.w}×${size.h}, which doesn't fit a ${cols}×${rows} grid. Move, resize or unpin it first.`,
      );
    }
    if (!cfg.enabled) continue;
    for (let row = y; row < y + size.h; row++) {
      for (let col = x; col < x + size.w; col++) {
        const key = `${col},${row}`;
        const other = occupied.get(key);
        if (other) throw new ValidationError(`${mod.name} would overlap ${other}`);
        occupied.set(key, mod.name);
      }
    }
  }
}

export class ConfigStore {
  private writeChain: Promise<void> = Promise.resolve();

  constructor(private readonly path: string) {}

  async load(): Promise<DashieConfig> {
    let raw: string;
    try {
      raw = await readFile(this.path, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return defaultConfig();
      throw err;
    }
    const parsed = JSON.parse(raw) as Partial<DashieConfig>;
    const defaults = defaultConfig();
    return {
      version: 1,
      general: {
        ...defaults.general,
        ...parsed.general,
        homeAssistant: { ...defaults.general.homeAssistant, ...parsed.general?.homeAssistant },
      },
      modules: parsed.modules ?? {},
    };
  }

  /** Writes atomically (temp file + rename) so a power cut can't corrupt the config. */
  save(config: DashieConfig): Promise<void> {
    const json = JSON.stringify(config, null, 2) + '\n';
    this.writeChain = this.writeChain
      .catch(() => {})
      .then(async () => {
        await mkdir(dirname(this.path), { recursive: true });
        const tmp = `${this.path}.tmp`;
        await writeFile(tmp, json, { mode: 0o600 });
        await rename(tmp, this.path);
      });
    return this.writeChain;
  }
}
