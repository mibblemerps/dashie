import type { Alert, ModuleSize, NumberSetting, SettingDefinition, SettingValue, SettingValues } from '../shared/types.js';
import type { RaiseAlert } from './alerts.js';
import type { HaEntityState, HaHistoryPoint } from './homeassistant.js';

export type { HaEntityState, HaHistoryPoint } from './homeassistant.js';
export { HomeAssistantError, numericState } from './homeassistant.js';

/**
 * What a module gets when it starts. Everything registered through the context
 * (intervals, alert subscriptions, the abort signal) is cleaned up automatically
 * when the module stops, e.g. when it's disabled or its settings change.
 */
export interface ModuleContext<S extends Record<keyof S, SettingValue> = SettingValues> extends BaseContext<S> {
  /** Sends data to the module's front-end. The latest value is cached for new dashboards. */
  publish(data: unknown): void;

  /**
   * Sets the module's importance (0-1, 0 = hidden). Only call this when the
   * importance has meaningfully changed: every change triggers a re-layout.
   */
  setImportance(importance: number): void;

  /**
   * Files the front-end loads by URL, such as images. `put` returns the URL to use, which
   * changes whenever the content does, so browsers can cache it. Names may contain letters,
   * digits, `.`, `_` and `-`. Everything is removed when the module stops.
   */
  assets: {
    put(name: string, data: Buffer, contentType: string): string;
    delete(name: string): void;
  };
}

/** What a background module gets when it starts. Cleanup works the same as ModuleContext. */
export interface BackgroundModuleContext<S extends Record<keyof S, SettingValue> = SettingValues>
  extends BaseContext<S> {
  /**
   * Shows a problem on the module's card in Settings, since there's no cell to show it in.
   * Pass `null` to clear it. Cleared automatically when the module restarts.
   */
  setError(message: string | null): void;
}

interface BaseContext<S extends Record<keyof S, SettingValue>> {
  readonly id: string;
  /** Resolved settings (stored values merged over defaults). */
  readonly settings: S;
  /**
   * The dashboard's timezone (Settings → General), an IANA name. It can change
   * without a restart, so read it each time rather than once in `start`.
   */
  readonly timezone: string;
  /** Aborted when the module stops. Pass it to `fetch` and friends. */
  readonly signal: AbortSignal;
  /**
   * A directory for this module's cache files (`data/cache/<id>/` by default). It survives
   * restarts but may not exist yet, so create it before writing.
   */
  readonly cacheDir: string;

  /** setInterval that is cleared when the module stops. Also runs `fn` immediately if `immediate`. */
  interval(fn: () => void | Promise<void>, ms: number, immediate?: boolean): void;

  alerts: {
    raise(alert: RaiseAlert): Alert;
    markPersistent(id: string): boolean;
    clear(id: string): void;
    /** All active alerts from every module. */
    list(): Alert[];
    /** Called whenever any alert changes. */
    subscribe(listener: (alerts: Alert[]) => void): void;
  };

  /**
   * The shared Home Assistant connection (Settings → General). Requests are
   * cancelled when the module stops. Config changes apply without a restart,
   * so check `configured` on each refresh rather than once in `start`.
   */
  homeAssistant: {
    readonly configured: boolean;
    /** Throws a HomeAssistantError with a user-readable message on failure. */
    getState(entityId: string): Promise<HaEntityState>;
    /** Every entity's state in one request, keyed by entity ID. Throws like getState. */
    getStates(): Promise<Map<string, HaEntityState>>;
    /** State changes since `start`, oldest first, starting with the state at `start`. Throws like getState. */
    getHistory(entityIds: string[], start: Date): Promise<Map<string, HaHistoryPoint[]>>;
    /** HA's time zone, e.g. "Australia/Adelaide". Use it for "today", since the server may run in UTC. */
    getTimeZone(): Promise<string>;
  };

  log: {
    info(...args: unknown[]): void;
    warn(...args: unknown[]): void;
    error(...args: unknown[]): void;
  };
}

interface ModuleBase<S extends Record<keyof S, SettingValue>> {
  /** Unique ID. Must match the client module's ID, if there is one. */
  id: string;
  name: string;
  description: string;
  settings: SettingDefinition[];
  /**
   * Optional check that runs when settings are saved (and when the module is enabled),
   * for problems the schema can't express, like a place name that doesn't exist.
   * Return a message to reject the save (shown to the user), or null to accept it.
   * Throwing means "couldn't check" (e.g. offline): it's logged and the save goes ahead.
   * Times out after 15s, which also counts as "couldn't check".
   */
  validateSettings?(settings: S, ctx: SettingsCheckContext): string | null | Promise<string | null>;
}

export interface SettingsCheckContext {
  /** Aborted if the check times out. */
  readonly signal: AbortSignal;
  /** Same directory as the module's `ctx.cacheDir`. */
  readonly cacheDir: string;
  /** Same as `ctx.timezone`. */
  readonly timezone: string;
  log: BaseContext<SettingValues>['log'];
}

/** A module with a cell on the dashboard and a front-end half in registry.client.ts. */
export interface DisplayModule<S extends Record<keyof S, SettingValue> = SettingValues> extends ModuleBase<S> {
  background?: false;
  /** Default size on the grid, in cells. Users can resize it to anything from 1×1 up to the grid. */
  size: ModuleSize;
  /** Importance before the module first calls setImportance. Defaults to 0.5. */
  defaultImportance?: number;
  /** Called when the module starts. May return a cleanup function. */
  start(ctx: ModuleContext<S>): ModuleStartResult;
}

/**
 * A module with no UI that only runs on the server, e.g. one that watches a feed
 * and raises alerts. It has no client half and never appears in the layout.
 */
export interface BackgroundModule<S extends Record<keyof S, SettingValue> = SettingValues> extends ModuleBase<S> {
  background: true;
  /** Called when the module starts. May return a cleanup function. */
  start(ctx: BackgroundModuleContext<S>): ModuleStartResult;
}

export type ModuleStartResult = void | (() => void) | Promise<void | (() => void)>;

export type ServerModule<S extends Record<keyof S, SettingValue> = SettingValues> =
  | DisplayModule<S>
  | BackgroundModule<S>;

/** Standard 0-1 importance setting, so every module's importance knobs look the same. */
export function importanceSetting(id: string, name: string, defaultValue: number, hint?: string): NumberSetting {
  return {
    id,
    name,
    type: 'number',
    default: defaultValue,
    min: 0,
    max: 1,
    step: 0.05,
    hint: hint ?? 'Higher values are placed first on the dashboard. 0 hides the module (unless it is pinned).',
  };
}

/** Identity helper that gives modules typed settings. */
export function defineModule<S extends Record<keyof S, SettingValue>>(module: DisplayModule<S>): DisplayModule<S> {
  return module;
}

/** Like defineModule, for a module with no UI. Register it in registry.server.ts only. */
export function defineBackgroundModule<S extends Record<keyof S, SettingValue>>(
  module: Omit<BackgroundModule<S>, 'background'>,
): BackgroundModule<S> {
  return { ...module, background: true };
}
