import type { SettingDefinition, SettingValue, SettingValues } from '../shared/types.js';

export class ValidationError extends Error {
  override name = 'ValidationError';
}

/** Default values for every setting in a schema. */
export function defaultSettings(schema: SettingDefinition[]): SettingValues {
  return Object.fromEntries(schema.map((def) => [def.id, def.default]));
}

/**
 * Merges stored values over the schema defaults, silently replacing anything
 * invalid (e.g. a setting whose type changed) with its default.
 */
export function resolveSettings(schema: SettingDefinition[], stored: SettingValues): SettingValues {
  const result = defaultSettings(schema);
  for (const def of schema) {
    if (!(def.id in stored)) continue;
    try {
      result[def.id] = coerceSetting(def, stored[def.id]);
    } catch {
      // keep the default
    }
  }
  return result;
}

/**
 * Validates an incoming partial update and returns the coerced values.
 * Unknown keys are rejected so typos don't silently vanish.
 */
export function validateSettingsUpdate(
  schema: SettingDefinition[],
  update: Record<string, unknown>,
): SettingValues {
  const byId = new Map(schema.map((def) => [def.id, def]));
  const result: SettingValues = {};
  for (const [key, value] of Object.entries(update)) {
    const def = byId.get(key);
    if (!def) throw new ValidationError(`Unknown setting "${key}"`);
    result[key] = coerceSetting(def, value);
  }
  return result;
}

export function coerceSetting(def: SettingDefinition, value: unknown): SettingValue {
  switch (def.type) {
    case 'number': {
      if (value === null || value === '') return null;
      const num = typeof value === 'string' ? Number(value) : value;
      if (typeof num !== 'number' || !Number.isFinite(num)) {
        throw new ValidationError(`${def.name} must be a number`);
      }
      if (def.min !== undefined && num < def.min) {
        throw new ValidationError(`${def.name} must be at least ${def.min}`);
      }
      if (def.max !== undefined && num > def.max) {
        throw new ValidationError(`${def.name} must be at most ${def.max}`);
      }
      return num;
    }
    case 'string':
      if (typeof value !== 'string') throw new ValidationError(`${def.name} must be text`);
      return value;
    case 'bool':
      if (typeof value !== 'boolean') throw new ValidationError(`${def.name} must be true or false`);
      return value;
    case 'enum':
      if (typeof value !== 'string' || !def.options.some((opt) => opt.value === value)) {
        throw new ValidationError(`${def.name} must be one of: ${def.options.map((o) => o.value).join(', ')}`);
      }
      return value;
  }
}

/** Copy of the settings with secret values removed, safe to send to the browser. */
export function redactSecrets(
  schema: SettingDefinition[],
  values: SettingValues,
): { settings: SettingValues; secretsSet: string[] } {
  const settings = { ...values };
  const secretsSet: string[] = [];
  for (const def of schema) {
    if (def.type === 'string' && def.secret) {
      if (values[def.id]) secretsSet.push(def.id);
      settings[def.id] = null;
    }
  }
  return { settings, secretsSet };
}
