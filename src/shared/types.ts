// Types shared between the server, the dashboard and the settings page.

export type SettingValue = string | number | boolean | null;
export type SettingValues = Record<string, SettingValue>;

interface SettingBase {
  /** Key used in the module's settings object. */
  id: string;
  /** Label shown on the settings page. */
  name: string;
  /** Subtext shown on the settings page to explain the setting. */
  hint?: string;
  /**
   * Optional group heading on the settings page. Uncategorised settings come first,
   * then each category in the order it first appears in the schema.
   */
  category?: string;
}

export interface NumberSetting extends SettingBase {
  type: 'number';
  /** `null` means "not set" (the module decides what that means). */
  default: number | null;
  min?: number;
  max?: number;
  /** Step for the input control, e.g. 0.05 for importance scores. */
  step?: number;
}

export interface StringSetting extends SettingBase {
  type: 'string';
  default: string;
  /** Masked on the settings page and never sent back to the browser. */
  secret?: boolean;
  placeholder?: string;
}

export interface BoolSetting extends SettingBase {
  type: 'bool';
  default: boolean;
}

export interface EnumSetting extends SettingBase {
  type: 'enum';
  default: string;
  options: { value: string; label: string }[];
}

export type SettingDefinition = NumberSetting | StringSetting | BoolSetting | EnumSetting;

/** How dynamic modules are packed into the grid. The first is the default. */
export const LAYOUT_MODES = [
  {
    value: 'first-fit',
    label: 'First fit',
    hint: 'Places each module, most important first, in the first spot it fits. Fast, but can leave gaps that drop modules.',
  },
  {
    value: 'exact',
    label: 'Exact search',
    hint: 'Searches every arrangement so a module is only dropped if it truly can’t fit alongside more important ones, and keeps modules where they were when it can.',
  },
] as const;

export type LayoutMode = (typeof LAYOUT_MODES)[number]['value'];

export function isLayoutMode(value: unknown): value is LayoutMode {
  return LAYOUT_MODES.some((mode) => mode.value === value);
}

export interface GridSize {
  cols: number;
  rows: number;
}

export interface ModuleSize {
  w: number;
  h: number;
}

export interface GridPosition {
  x: number;
  y: number;
}

export interface Placement extends GridPosition, ModuleSize {
  moduleId: string;
  pinned: boolean;
}

export interface Layout {
  grid: GridSize;
  placements: Placement[];
  /** Dynamic modules that wanted to show but didn't fit. */
  dropped: string[];
}

export interface Alert {
  /** Namespaced as `<moduleId>:<alertId>`. */
  id: string;
  /** Module that raised the alert. */
  source: string;
  /** Emoji or short text shown next to the alert. */
  icon: string;
  name: string;
  /** Optional image URL. */
  image?: string;
  body: string;
  /** Epoch milliseconds of when the alert was last raised. */
  time: number;
  persistent: boolean;
}

// ---- WebSocket protocol (server -> dashboard) ----

export type ServerMessage =
  | {
      type: 'init';
      buildId: string;
      layout: Layout;
      data: Record<string, unknown>;
      errors: Record<string, string>;
    }
  | { type: 'layout'; layout: Layout }
  | { type: 'data'; moduleId: string; data: unknown }
  /** `message: null` clears a previous error. */
  | { type: 'moduleError'; moduleId: string; message: string | null }
  | { type: 'reload' }
  | { type: 'ping' };

// ---- Settings API ----

interface ModuleInfoBase {
  id: string;
  name: string;
  description: string;
  settingsSchema: SettingDefinition[];
  enabled: boolean;
  /** Secret values are replaced by `null`; see `secretsSet`. */
  settings: SettingValues;
  /** Which secret settings currently have a value. */
  secretsSet: string[];
  /** Whether the module is currently running (enabled and started). */
  running: boolean;
  /** Current error, e.g. a failure to start. */
  error: string | null;
}

/** A module with a cell on the dashboard. */
export interface DisplayModuleInfo extends ModuleInfoBase {
  background: false;
  /** Current size (the user's override, or the default). */
  size: ModuleSize;
  defaultSize: ModuleSize;
  pinned: GridPosition | null;
  /** Current importance, or `null` if the module isn't running. */
  importance: number | null;
}

/** A module with no UI that only runs on the server. */
export interface BackgroundModuleInfo extends ModuleInfoBase {
  background: true;
}

export type ModuleInfo = DisplayModuleInfo | BackgroundModuleInfo;

export interface SettingsState {
  general: {
    theme: string;
    grid: GridSize;
    layoutMode: LayoutMode;
    timezone: string;
    hasPassword: boolean;
    homeAssistant: { url: string; hasToken: boolean };
  };
  themes: string[];
  modules: ModuleInfo[];
  layout: Layout;
}

export interface ModuleUpdate {
  enabled?: boolean;
  pinned?: GridPosition | null;
  /** null resets to the module's default size. */
  size?: ModuleSize | null;
  settings?: SettingValues;
}

export interface GeneralUpdate {
  theme?: string;
  grid?: GridSize;
  layoutMode?: LayoutMode;
  timezone?: string;
  homeAssistant?: HomeAssistantUpdate;
}

export interface HomeAssistantUpdate {
  url?: string;
  /** Omitted keeps the saved token; null or '' removes it. */
  token?: string | null;
}

export interface HomeAssistantTestResult {
  ok: boolean;
  message: string;
}
