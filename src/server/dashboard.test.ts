import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultConfig } from './config.js';
import { Dashboard } from './dashboard.js';
import { defineBackgroundModule } from './module-api.js';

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
