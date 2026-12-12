import { afterEach, describe, expect, it, vi } from 'vitest';
import { HomeAssistant, HomeAssistantError, normalizeHaUrl, numericState, type HaEntityState } from './homeassistant.js';

const entity = (state: string, unit?: string): HaEntityState => ({
  entity_id: 'sensor.test',
  state,
  attributes: unit ? { unit_of_measurement: unit } : {},
  last_changed: '',
  last_updated: '',
});

afterEach(() => vi.unstubAllGlobals());

describe('normalizeHaUrl', () => {
  it('trims whitespace and trailing slashes', () => {
    expect(normalizeHaUrl('  http://ha.local:8123/ ')).toBe('http://ha.local:8123');
  });
  it('allows empty', () => {
    expect(normalizeHaUrl('')).toBe('');
  });
  it('rejects non-URLs and other protocols', () => {
    expect(() => normalizeHaUrl('ha.local:8123')).toThrow(HomeAssistantError);
    expect(() => normalizeHaUrl('homeassistant')).toThrow(HomeAssistantError);
    expect(() => normalizeHaUrl('ftp://ha.local')).toThrow(/http/);
  });
});

describe('numericState', () => {
  it('parses a numeric state and its unit', () => {
    expect(numericState(entity('21.4', '°C'))).toEqual({ value: 21.4, unit: '°C' });
    expect(numericState(entity('60'))).toEqual({ value: 60, unit: null });
  });
  it('returns null for missing readings', () => {
    expect(numericState(entity('unavailable', '°C'))).toBeNull();
    expect(numericState(entity('unknown'))).toBeNull();
    expect(numericState(entity(''))).toBeNull();
  });
});

describe('HomeAssistant', () => {
  const ha = (token: string | null = 'secret') => new HomeAssistant(() => ({ url: 'http://ha.local:8123', token }));

  it('fetches a state with the bearer token', async () => {
    const fetchMock = vi.fn(async () => Response.json(entity('21', '°C')));
    vi.stubGlobal('fetch', fetchMock);
    await expect(ha().getState('sensor.outside temp')).resolves.toMatchObject({ state: '21' });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://ha.local:8123/api/states/sensor.outside%20temp');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer secret');
  });

  it('fetches every state in one request, keyed by entity ID', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json([
        { ...entity('21', '°C'), entity_id: 'sensor.a' },
        { ...entity('on'), entity_id: 'light.b' },
      ]),
    );
    vi.stubGlobal('fetch', fetchMock);
    const states = await ha().getStates();
    expect(fetchMock).toHaveBeenCalledOnce();
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe('http://ha.local:8123/api/states');
    expect(states.get('sensor.a')?.state).toBe('21');
    expect(states.get('light.b')?.state).toBe('on');
  });

  it('explains common failures', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 401 })));
    await expect(ha().getState('sensor.x')).rejects.toThrow(/rejected the access token/);

    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })));
    await expect(ha().getState('sensor.x')).rejects.toThrow(/"sensor.x" not found/);

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
      }),
    );
    await expect(ha().getState('sensor.x')).rejects.toThrow(/Couldn’t reach .* \(ECONNREFUSED\)/);
  });

  it('refuses to make requests when not configured', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(ha(null).configured).toBe(false);
    await expect(ha(null).getState('sensor.x')).rejects.toThrow(/isn’t set up/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
