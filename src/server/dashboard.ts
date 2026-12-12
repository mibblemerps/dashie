import { createHash } from 'node:crypto';
import { rename, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  GeneralUpdate,
  HomeAssistantTestResult,
  HomeAssistantUpdate,
  Layout,
  ModuleInfo,
  ModuleUpdate,
  ServerMessage,
  SettingsState,
  SettingValues,
} from '../shared/types.js';
import { AlertService } from './alerts.js';
import {
  type ConfigStore,
  type DashieConfig,
  effectiveSize,
  RENAMED_MODULES,
  normalizeConfig,
  validateConfig,
} from './config.js';
import { HomeAssistant, HomeAssistantError, normalizeHaUrl } from './homeassistant.js';
import { computeLayout, layoutsEqual } from './layout.js';
import type { DisplayModule, ModuleContext, ServerModule } from './module-api.js';
import { redactSecrets, resolveSettings, ValidationError, validateSettingsUpdate } from './settings-schema.js';

export interface ModuleAsset {
  data: Buffer;
  contentType: string;
}

interface RunningModule {
  def: ServerModule<any>;
  abort: AbortController;
  cleanups: (() => void)[];
  importance: number;
}

export interface DashboardOptions {
  modules: ServerModule<any>[];
  store: ConfigStore;
  config: DashieConfig;
  listThemes: () => Promise<string[]>;
  /** Parent of every module's cache directory. */
  cacheDir: string;
}

/**
 * Owns the config and the running modules, and turns their output into
 * WebSocket messages for every connected dashboard.
 */
export class Dashboard {
  readonly alerts = new AlertService();
  private readonly homeAssistant = new HomeAssistant(() => this.config.general.homeAssistant);

  private readonly modules: Map<string, ServerModule<any>>;
  private readonly running = new Map<string, RunningModule>();
  private readonly data = new Map<string, unknown>();
  /** Files served to dashboards, by module then name. */
  private readonly assets = new Map<string, Map<string, ModuleAsset>>();
  private readonly errors = new Map<string, string>();
  private readonly listeners = new Set<(msg: ServerMessage) => void>();
  private readonly store: ConfigStore;
  private readonly listThemes: () => Promise<string[]>;
  private readonly cacheDir: string;
  private config: DashieConfig;
  private layout: Layout;
  /** Serialises config mutations so concurrent requests can't interleave. */
  private mutationChain: Promise<unknown> = Promise.resolve();

  constructor(options: DashboardOptions) {
    const ids = new Set<string>();
    for (const mod of options.modules) {
      if (ids.has(mod.id)) throw new Error(`Duplicate module id "${mod.id}"`);
      ids.add(mod.id);
    }
    this.modules = new Map(options.modules.map((m) => [m.id, m]));
    this.store = options.store;
    this.listThemes = options.listThemes;
    this.cacheDir = options.cacheDir;
    this.config = normalizeConfig(options.config, options.modules);
    this.layout = this.computeLayout();
  }

  async start(): Promise<void> {
    this.alerts.start();
    await this.migrateCacheDirs();
    await this.store.save(this.config);
    for (const [id, cfg] of Object.entries(this.config.modules)) {
      if (cfg.enabled && this.modules.has(id)) await this.startModule(id);
    }
    this.relayout();
  }

  async stop(): Promise<void> {
    for (const id of [...this.running.keys()]) this.stopModule(id);
    this.alerts.stop();
  }

  /** Moves a renamed module's cache with it, so it doesn't have to rebuild it. */
  private async migrateCacheDirs(): Promise<void> {
    for (const [from, to] of Object.entries(RENAMED_MODULES)) {
      const source = join(this.cacheDir, from);
      const target = join(this.cacheDir, to);
      if (!(await stat(source).catch(() => null)) || (await stat(target).catch(() => null))) continue;
      try {
        await rename(source, target);
      } catch (err) {
        console.warn(`[dashboard] couldn't move cache ${source} to ${target}:`, err);
      }
    }
  }

  /** A file a module has published with `ctx.assets.put`. */
  asset(moduleId: string, name: string): ModuleAsset | undefined {
    return this.assets.get(moduleId)?.get(name);
  }

  // ---- WebSocket side ----

  subscribe(listener: (msg: ServerMessage) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  initMessage(buildId: string): ServerMessage {
    return {
      type: 'init',
      buildId,
      layout: this.layout,
      data: Object.fromEntries(this.data),
      errors: Object.fromEntries(this.errors),
    };
  }

  private broadcast(msg: ServerMessage): void {
    for (const listener of this.listeners) listener(msg);
  }

  // ---- Settings side ----

  get passwordHash(): string | null {
    return this.config.general.passwordHash;
  }

  get theme(): string {
    return this.config.general.theme;
  }

  async settingsState(): Promise<SettingsState> {
    return {
      general: {
        theme: this.config.general.theme,
        grid: { ...this.config.general.grid },
        layoutMode: this.config.general.layoutMode,
        timezone: this.config.general.timezone,
        hasPassword: !!this.config.general.passwordHash,
        homeAssistant: {
          url: this.config.general.homeAssistant.url,
          hasToken: !!this.config.general.homeAssistant.token,
        },
      },
      themes: await this.listThemes(),
      modules: [...this.modules.values()].map((def) => this.moduleInfo(def)),
      layout: this.layout,
    };
  }

  updateGeneral(update: GeneralUpdate): Promise<void> {
    return this.mutate(async () => {
      const next = structuredClone(this.config);
      if (update.theme !== undefined) {
        const themes = await this.listThemes();
        if (!themes.includes(update.theme)) throw new ValidationError(`Unknown theme "${update.theme}"`);
        next.general.theme = update.theme;
      }
      if (update.grid !== undefined) {
        next.general.grid = { cols: Number(update.grid.cols), rows: Number(update.grid.rows) };
      }
      if (update.layoutMode !== undefined) next.general.layoutMode = update.layoutMode;
      if (update.timezone !== undefined) next.general.timezone = update.timezone;
      if (update.homeAssistant !== undefined) {
        next.general.homeAssistant = this.resolveHomeAssistant(update.homeAssistant);
      }
      validateConfig(next, [...this.modules.values()]);
      await this.commit(next);
      this.relayout();
      // Theme and grid changes are cheapest to apply with a full reload. Timezone and Home
      // Assistant changes need nothing: modules read them whenever they use them.
      if (update.theme !== undefined || update.grid !== undefined) this.broadcast({ type: 'reload' });
    });
  }

  /** Tests a URL/token pair from the settings page. A missing token means "use the saved one". */
  async testHomeAssistant(update: HomeAssistantUpdate): Promise<HomeAssistantTestResult> {
    try {
      const config = this.resolveHomeAssistant(update);
      if (!config.url) return { ok: false, message: 'Enter a URL first.' };
      if (!config.token) return { ok: false, message: 'Enter an access token first.' };
      const { locationName, version } = await HomeAssistant.test(config);
      return { ok: true, message: `Connected to ${locationName} (Home Assistant ${version}).` };
    } catch (err) {
      if (err instanceof HomeAssistantError || err instanceof ValidationError) {
        return { ok: false, message: err.message };
      }
      throw err;
    }
  }

  /** Merges an update over the saved Home Assistant settings. */
  private resolveHomeAssistant(update: HomeAssistantUpdate): DashieConfig['general']['homeAssistant'] {
    const saved = this.config.general.homeAssistant;
    let url = saved.url;
    if (update.url !== undefined) {
      if (typeof update.url !== 'string') throw new ValidationError('Home Assistant URL must be text');
      try {
        url = normalizeHaUrl(update.url);
      } catch (err) {
        throw err instanceof HomeAssistantError ? new ValidationError(err.message) : err;
      }
    }
    let token = saved.token;
    if (update.token !== undefined) {
      if (update.token !== null && typeof update.token !== 'string') {
        throw new ValidationError('Home Assistant token must be text');
      }
      token = update.token?.trim() || null;
    }
    return { url, token };
  }

  setPasswordHash(hash: string | null): Promise<void> {
    return this.mutate(async () => {
      const next = structuredClone(this.config);
      next.general.passwordHash = hash;
      await this.commit(next);
    });
  }

  updateModule(id: string, update: ModuleUpdate): Promise<void> {
    return this.mutate(async () => {
      const def = this.modules.get(id);
      if (!def) throw new ValidationError(`Unknown module "${id}"`);
      const next = structuredClone(this.config);
      const cfg = next.modules[id]!;
      const before = this.config.modules[id]!;

      if (update.enabled !== undefined) cfg.enabled = !!update.enabled;
      if (def.background && (update.pinned || update.size)) {
        throw new ValidationError(`${def.name} runs in the background and has no size or position`);
      }
      if (!def.background && update.pinned !== undefined) {
        cfg.pinned = update.pinned ? { x: Number(update.pinned.x), y: Number(update.pinned.y) } : null;
      }
      if (!def.background && update.size !== undefined) {
        const size = update.size ? { w: Number(update.size.w), h: Number(update.size.h) } : null;
        // Storing the default size as an override would stop it following future default changes.
        cfg.size = size && (size.w !== def.size.w || size.h !== def.size.h) ? size : null;
      }
      let settingsChanged = false;
      if (update.settings !== undefined) {
        const changes = validateSettingsUpdate(def.settings, update.settings);
        cfg.settings = { ...cfg.settings, ...changes };
        settingsChanged = JSON.stringify(cfg.settings) !== JSON.stringify(before.settings);
      }

      validateConfig(next, [...this.modules.values()]);
      if (settingsChanged || (!before.enabled && cfg.enabled)) await this.checkSettings(def, cfg.settings);
      await this.commit(next);

      if (before.enabled && !cfg.enabled) {
        this.stopModule(id);
        this.alerts.clearSource(id);
      } else if (!before.enabled && cfg.enabled) {
        await this.startModule(id);
      } else if (cfg.enabled && settingsChanged) {
        this.stopModule(id);
        await this.startModule(id);
      }
      this.relayout();
    });
  }

  /** Runs the module's own settings check, if it has one. Throws a ValidationError to reject the save. */
  private async checkSettings(def: ServerModule<any>, stored: SettingValues): Promise<void> {
    if (!def.validateSettings) return;
    const log = prefixedLogger(def.id);
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        abort.abort();
        reject(new Error(`timed out after ${SETTINGS_CHECK_TIMEOUT_MS / 1000}s`));
      }, SETTINGS_CHECK_TIMEOUT_MS);
    });
    let problem: string | null;
    try {
      const check = def.validateSettings(resolveSettings(def.settings, stored), {
        signal: abort.signal,
        cacheDir: join(this.cacheDir, def.id),
        timezone: this.config.general.timezone,
        log,
      });
      problem = await Promise.race([check, timeout]);
    } catch (err) {
      log.warn("couldn't check settings, saving anyway:", err instanceof Error ? err.message : err);
      return;
    } finally {
      clearTimeout(timer);
    }
    if (problem) throw new ValidationError(problem);
  }

  private moduleInfo(def: ServerModule<any>): ModuleInfo {
    const cfg = this.config.modules[def.id]!;
    const resolved = resolveSettings(def.settings, cfg.settings);
    const { settings, secretsSet } = redactSecrets(def.settings, resolved);
    const running = this.running.get(def.id);
    const base = {
      id: def.id,
      name: def.name,
      description: def.description,
      settingsSchema: def.settings,
      enabled: cfg.enabled,
      settings,
      secretsSet,
      running: !!running,
      error: this.errors.get(def.id) ?? null,
    };
    if (def.background) return { ...base, background: true };
    return {
      ...base,
      background: false,
      size: { ...effectiveSize(def, cfg) },
      defaultSize: { ...def.size },
      pinned: cfg.pinned ? { ...cfg.pinned } : null,
      importance: running?.importance ?? null,
    };
  }

  private mutate<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.mutationChain.then(fn, fn);
    this.mutationChain = result.catch(() => {});
    return result;
  }

  private async commit(next: DashieConfig): Promise<void> {
    await this.store.save(next);
    this.config = next;
  }

  // ---- Module lifecycle ----

  private async startModule(id: string): Promise<void> {
    const def = this.modules.get(id)!;
    const running: RunningModule = {
      def,
      abort: new AbortController(),
      cleanups: [],
      importance: def.background ? 0 : clampImportance(def.defaultImportance ?? 0.5),
    };
    this.running.set(id, running);
    this.setError(id, null);

    const alive = () => this.running.get(id) === running;
    const log = prefixedLogger(id);
    const settings = resolveSettings(def.settings, this.config.modules[id]!.settings);
    const ha = this.homeAssistant;
    // Defined on each context after spreading `base`, since spreading would freeze a getter.
    const liveTimezone = <T extends object>(ctx: T): T & { readonly timezone: string } =>
      Object.defineProperty(ctx, 'timezone', { get: () => this.config.general.timezone, enumerable: true }) as T & {
        readonly timezone: string;
      };

    const base = {
      id,
      settings,
      signal: running.abort.signal,
      cacheDir: join(this.cacheDir, id),
      interval: (fn, ms, immediate = false) => {
        const run = () => {
          if (!alive()) return;
          Promise.resolve()
            .then(fn)
            .catch((err) => log.error('interval failed:', err));
        };
        const timer = setInterval(run, ms);
        running.cleanups.push(() => clearInterval(timer));
        if (immediate) run();
      },
      alerts: {
        raise: (alert) => this.alerts.raise(id, alert),
        markPersistent: (alertId) => this.alerts.markPersistent(id, alertId),
        clear: (alertId) => this.alerts.clear(id, alertId),
        list: () => this.alerts.list(),
        subscribe: (listener) => {
          running.cleanups.push(this.alerts.subscribe(listener));
        },
      },
      homeAssistant: {
        get configured() {
          return ha.configured;
        },
        getState: (entityId) => ha.getState(entityId, running.abort.signal),
        getStates: () => ha.getStates(running.abort.signal),
        getHistory: (entityIds, start) => ha.getHistory(entityIds, start, running.abort.signal),
        getTimeZone: () => ha.getTimeZone(running.abort.signal),
      },
      log,
    } satisfies Omit<ModuleContext<SettingValues>, 'publish' | 'setImportance' | 'assets' | 'timezone'>;

    try {
      let cleanup;
      if (def.background) {
        cleanup = await def.start(
          liveTimezone({
            ...base,
            setError: (message: string | null) => {
              if (alive()) this.setError(id, message);
            },
          }),
        );
      } else {
        const ctx: ModuleContext<SettingValues> = liveTimezone<Omit<ModuleContext<SettingValues>, 'timezone'>>({
          ...base,
          publish: (data) => {
            if (!alive()) return;
            this.data.set(id, data);
            this.broadcast({ type: 'data', moduleId: id, data });
          },
          setImportance: (importance) => {
            if (!alive()) return;
            const value = clampImportance(importance);
            if (value === running.importance) return;
            running.importance = value;
            this.relayout();
          },
          assets: {
            put: (name, data, contentType) => {
              if (!/^[\w.-]+$/.test(name)) throw new Error(`Invalid asset name "${name}"`);
              if (alive()) {
                if (!this.assets.has(id)) this.assets.set(id, new Map());
                this.assets.get(id)!.set(name, { data, contentType });
              }
              const version = createHash('sha1').update(data).digest('hex').slice(0, 12);
              return `/modules/${id}/assets/${name}?v=${version}`;
            },
            delete: (name) => {
              this.assets.get(id)?.delete(name);
            },
          },
        });
        cleanup = await def.start(ctx);
      }
      if (typeof cleanup === 'function') running.cleanups.push(cleanup);
    } catch (err) {
      log.error('failed to start:', err);
      this.setError(id, `Failed to start: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private stopModule(id: string): void {
    const running = this.running.get(id);
    if (!running) return;
    this.running.delete(id);
    running.abort.abort();
    for (const cleanup of running.cleanups) {
      try {
        cleanup();
      } catch (err) {
        console.error(`[${id}] cleanup failed`, err);
      }
    }
    this.data.delete(id);
    this.assets.delete(id);
    this.setError(id, null);
  }

  private setError(id: string, message: string | null): void {
    if (message === null && !this.errors.has(id)) return;
    if (message === null) this.errors.delete(id);
    else this.errors.set(id, message);
    this.broadcast({ type: 'moduleError', moduleId: id, message });
  }

  // ---- Layout ----

  private computeLayout(): Layout {
    const items = [...this.modules.values()]
      .filter((def): def is DisplayModule<any> => !def.background && !!this.config.modules[def.id]?.enabled)
      .map((def) => ({
        moduleId: def.id,
        size: effectiveSize(def, this.config.modules[def.id]),
        pinned: this.config.modules[def.id]!.pinned,
        importance: this.running.get(def.id)?.importance ?? 0,
      }));
    return computeLayout(this.config.general.grid, items, {
      mode: this.config.general.layoutMode,
      // Unset while the constructor computes the first layout.
      previous: this.layout ?? null,
    });
  }

  private relayout(): void {
    const next = this.computeLayout();
    if (layoutsEqual(next, this.layout)) return;
    this.layout = next;
    this.broadcast({ type: 'layout', layout: next });
  }
}

const SETTINGS_CHECK_TIMEOUT_MS = 15_000;

function clampImportance(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function prefixedLogger(id: string): ModuleContext['log'] {
  const prefix = `[${id}]`;
  return {
    info: (...args) => console.log(prefix, ...args),
    warn: (...args) => console.warn(prefix, ...args),
    error: (...args) => console.error(prefix, ...args),
  };
}
