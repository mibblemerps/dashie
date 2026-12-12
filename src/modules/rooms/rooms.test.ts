import { describe, expect, it } from 'vitest';
import type { HaEntityState, ModuleContext } from '../../server/module-api.js';
import { resolveSettings } from '../../server/settings-schema.js';
import {
  airConRow,
  co2Row,
  co2Tone,
  lightsRow,
  motionRow,
  parseExtras,
  plugsRow,
  roomCard,
  sensorRow,
  type States,
} from './cards.js';
import rooms, { checkSettings, readRooms } from './server.js';
import type { RoomsData } from './types.js';

const ha = (entity_id: string, state: string, attributes: Record<string, unknown> = {}, last_changed = ''): HaEntityState => ({
  entity_id,
  state,
  attributes,
  last_changed,
  last_updated: last_changed,
});
const states = (...list: HaEntityState[]): States => new Map(list.map((e) => [e.entity_id, e]));

describe('rows', () => {
  it('shows air con mode and target, or Off', () => {
    expect(airConRow(states(ha('climate.a', 'off')), 'climate.a')).toMatchObject({ value: 'Off', pill: true });
    expect(airConRow(states(ha('climate.a', 'cool', { temperature: 22 })), 'climate.a')).toMatchObject({
      value: 'Cool',
      detail: '22°',
    });
    expect(airConRow(states(ha('climate.a', 'heat_cool')), 'climate.a').value).toBe('Heat/cool');
  });

  it('shows light brightness as a percentage', () => {
    expect(lightsRow(states(ha('light.a', 'on', { brightness: 158 })), ['light.a'])).toMatchObject({
      value: 'On',
      detail: '62%',
      dot: 'warn',
    });
    expect(lightsRow(states(ha('light.a', 'off')), ['light.a']).value).toBe('Off');
    expect(lightsRow(states(ha('light.a', 'on'), ha('light.b', 'off')), ['light.a', 'light.b']).value).toBe('1 of 2 on');
  });

  it('adds up plugs in watts', () => {
    const s = states(ha('sensor.a', '93.4', { unit_of_measurement: 'W' }), ha('sensor.b', '0.135', { unit_of_measurement: 'kW' }));
    expect(plugsRow(s, ['sensor.a']).value).toBe('93 W');
    expect(plugsRow(s, ['sensor.a', 'sensor.b'])).toMatchObject({ label: 'Plugs', value: '228 W' });
    expect(plugsRow(s, ['sensor.a', 'sensor.gone']).problem).toMatch(/Partial total/);
  });

  it('shows motion as detected, or clear since the last change', () => {
    expect(motionRow(states(ha('binary_sensor.m', 'on')), ['binary_sensor.m']).value).toBe('detected');
    const clear = motionRow(states(ha('binary_sensor.m', 'off', {}, '2026-12-12T01:00:00Z')), ['binary_sensor.m']);
    expect(clear).toMatchObject({ value: 'clear', since: Date.parse('2026-12-12T01:00:00Z') });
  });

  it('colours CO₂ by level', () => {
    expect(co2Tone(363)).toBe('good');
    expect(co2Tone(1200)).toBe('warn');
    expect(co2Tone(2000)).toBe('danger');
    expect(co2Row(states(ha('sensor.c', '363', { unit_of_measurement: 'ppm' })), 'sensor.c')).toMatchObject({
      value: '363 ppm',
      dot: 'good',
    });
  });

  it('shows a dash with a reason for missing or unavailable entities', () => {
    expect(sensorRow(states(), 'Fridge', 'sensor.f')).toMatchObject({ value: null, problem: /isn’t in Home Assistant/ });
    expect(sensorRow(states(ha('sensor.f', 'unavailable')), 'Fridge', 'sensor.f')).toMatchObject({
      value: null,
      problem: /no reading/,
    });
    expect(airConRow(states(ha('climate.a', 'unknown')), 'climate.a').value).toBeNull();
    expect(sensorRow(states(ha('sensor.f', '1.2', { unit_of_measurement: '°C' })), 'Fridge', 'sensor.f').value).toBe('1.2 °C');
  });
});

describe('cards', () => {
  it('builds a room with the temperature headline and rows in order', () => {
    const card = roomCard(
      {
        name: 'Lounge room',
        temperature: 'sensor.t',
        airCon: null,
        lights: ['light.l'],
        plugs: ['sensor.p'],
        motion: ['binary_sensor.m'],
        co2: 'sensor.c',
        extras: [],
      },
      states(
        ha('sensor.t', '24.46', { unit_of_measurement: '°C' }),
        ha('light.l', 'on'),
        ha('sensor.p', '48', { unit_of_measurement: 'W' }),
        ha('binary_sensor.m', 'off'),
        ha('sensor.c', '363'),
      ),
    );
    expect(card.temperature).toBe('24.5°');
    expect(card.rows.map((r) => r.label)).toEqual(['CO₂', 'Lights', 'Plug', 'Motion']);
  });
});

describe('settings', () => {
  const defaults = () => resolveSettings(rooms.settings, {});

  it('seeds the three listed rooms', () => {
    expect(readRooms(defaults()).map((r) => r.name)).toEqual(['Bedroom', 'Computer room', 'Lounge room']);
    expect(readRooms(defaults())[1]!.extras).toEqual([
      { label: 'Mini fridge', entityId: 'sensor.temp_humidity_sensor_temperature' },
    ]);
    expect(checkSettings(defaults())).toBeNull();
  });

  it('parses and rejects "Other sensors"', () => {
    expect(parseExtras('A = sensor.a, B=sensor.b')).toEqual([
      { label: 'A', entityId: 'sensor.a' },
      { label: 'B', entityId: 'sensor.b' },
    ]);
    expect(() => parseExtras('sensor.a')).toThrow(/Label = /);
  });

  it('names the room and field of a bad entity ID', () => {
    expect(checkSettings({ ...defaults(), room1Lights: 'Bedroom lights' })).toMatch(/^Bedroom: Lights: "Bedroom"/);
    expect(checkSettings({ ...defaults(), room2Temperature: 'sensor.a, sensor.b' })).toMatch(/takes one entity/);
    expect(checkSettings({ ...defaults(), room3Extras: 'nope' })).toMatch(/^Lounge room: Other sensors/);
  });
});

describe('module', () => {
  async function run(configured: boolean, getStates: () => Promise<States>) {
    const published: RoomsData[] = [];
    const ctx = {
      id: 'rooms',
      settings: resolveSettings(rooms.settings, {}),
      signal: new AbortController().signal,
      cacheDir: '',
      publish: (d: unknown) => published.push(d as RoomsData),
      setImportance: () => {},
      assets: { put: () => '', delete() {} },
      interval: (fn: () => void | Promise<void>, _ms: number, immediate?: boolean) => {
        if (immediate) void fn();
      },
      alerts: {} as ModuleContext['alerts'],
      homeAssistant: {
        configured,
        getState: async () => {
          throw new Error('unused');
        },
        getStates,
      },
      log: { info() {}, warn() {}, error() {} },
    } satisfies ModuleContext;
    await rooms.start(ctx);
    await new Promise((r) => setTimeout(r, 0));
    return published.at(-1)!;
  }

  it('explains when Home Assistant isn’t set up', async () => {
    expect(await run(false, async () => states())).toMatchObject({ status: 'error', message: /isn’t set up/ });
  });

  it('publishes a card for each room', async () => {
    const data = await run(true, async () => states(ha('sensor.lounge_room_air_sensor_temperature', '24.5')));
    expect(data.status).toBe('ok');
    if (data.status !== 'ok') return;
    expect(data.cards.map((c) => c.name)).toEqual(['Bedroom', 'Computer room', 'Lounge room']);
    expect(data.cards[2]!.temperature).toBe('24.5°');
  });
});
