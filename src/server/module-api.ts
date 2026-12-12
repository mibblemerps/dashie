import type { Alert, ModuleSize, NumberSetting, SettingDefinition, SettingValue, SettingValues } from '../shared/types.js';
import type { RaiseAlert } from './alerts.js';
import type { HaEntityState } from './homeassistant.js';

export type { HaEntityState } from './homeassistant.js';
export { HomeAssistantError, numericState } from './homeassistant.js';

/**
 * What a module gets when it starts. Everything registered through the context
 * (intervals, alert subscriptions, the abort signal) is cleaned up automatically
 * when the module stops, e.g. when it's disabled or its settings change.
 */
export interface ModuleContext<S extends Record<keyof S, SettingValue> = SettingValues> {
  readonly id: string;
  /** Resolved settings (stored values merged over defaults). */
  readonly settings: S;
  /** Aborted when the module stops. Pass it to `fetch` and friends. */
  readonly signal: AbortSignal;

  /** Sends data to the module's front-end. The latest value is cached for new dashboards. */
  publish(data: unknown): void;

  /**
   * Sets the module's importance (0-1, 0 = hidden). Only call this when the
   * importance has meaningfully changed: every change triggers a re-layout.
   */
  setImportance(importance: number): void;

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
  };

  log: {
    info(...args: unknown[]): void;
    warn(...args: unknown[]): void;
    error(...args: unknown[]): void;
  };
}

export interface ServerModule<S extends Record<keyof S, SettingValue> = SettingValues> {
  /** Unique ID. Must match the client module's ID. */
  id: string;
  name: string;
  description: string;
  /** Default size on the grid, in cells. Users can resize within minSize/maxSize. */
  size: ModuleSize;
  /** Smallest size the module still renders sensibly at. Defaults to 1×1. */
  minSize?: ModuleSize;
  /** Largest allowed size. Defaults to the grid size. */
  maxSize?: ModuleSize;
  settings: SettingDefinition[];
  /** Importance before the module first calls setImportance. Defaults to 0.5. */
  defaultImportance?: number;
  /** Called when the module starts. May return a cleanup function. */
  start(ctx: ModuleContext<S>): void | (() => void) | Promise<void | (() => void)>;
}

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
export function defineModule<S extends Record<keyof S, SettingValue>>(module: ServerModule<S>): ServerModule<S> {
  return module;
}
