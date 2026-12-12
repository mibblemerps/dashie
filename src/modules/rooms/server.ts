import type { SettingDefinition, SettingValues } from '../../shared/types.js';
import { defineModule, importanceSetting } from '../../server/module-api.js';
import {
  isEntityId,
  parseEntityList,
  parseExtras,
  roomCard,
  roomHasEntities,
  type RoomConfig,
} from './cards.js';
import type { RoomCard, RoomsData } from './types.js';

export const ROOM_SLOTS = 6;

interface RoomDefaults {
  name: string;
  temperature?: string;
  airCon?: string;
  lights?: string;
  plugs?: string;
  motion?: string;
  co2?: string;
  extras?: string;
}

const ROOM_DEFAULTS: RoomDefaults[] = [
  {
    name: 'Bedroom',
    temperature: 'sensor.computer_room_climate1_room_temperature',
    airCon: 'climate.climate1_air_conditioner',
    lights: 'light.bedroom_lights',
    plugs: 'sensor.bedroom_smart_plug_1_current_consumption',
    motion: 'binary_sensor.bedroom_camera_motion',
  },
  {
    name: 'Computer room',
    temperature: 'sensor.climate2_room_temperature',
    lights: 'light.computer_room',
    plugs: 'sensor.general_smart_plug_current_consumption',
    motion: 'binary_sensor.computer_room_camera_motion',
    extras: 'Mini fridge = sensor.temp_humidity_sensor_temperature',
  },
  {
    name: 'Lounge room',
    temperature: 'sensor.lounge_room_air_sensor_temperature',
    lights: 'light.lounge_room',
    plugs: 'sensor.lounge_smart_plug_current_consumption',
    motion: 'binary_sensor.lounge_motion_sensor',
    co2: 'sensor.lounge_room_air_sensor_carbon_dioxide',
  },
];

/** Entity fields of each room slot, in settings-page order. */
const ROOM_FIELDS = [
  { key: 'temperature', name: 'Temperature sensor', placeholder: 'sensor.bedroom_temperature', list: false },
  { key: 'airCon', name: 'Air con', placeholder: 'climate.bedroom_air_conditioner', list: false },
  { key: 'lights', name: 'Lights', placeholder: 'light.bedroom', list: true },
  { key: 'plugs', name: 'Smart plugs (power)', placeholder: 'sensor.bedroom_plug_power', list: true },
  { key: 'motion', name: 'Motion sensors', placeholder: 'binary_sensor.bedroom_motion', list: true },
  { key: 'co2', name: 'CO₂ sensor', placeholder: 'sensor.bedroom_carbon_dioxide', list: false },
] as const;

const roomKey = (slot: number, field: string) => `room${slot}${field.charAt(0).toUpperCase()}${field.slice(1)}`;

function roomSettings(slot: number): SettingDefinition[] {
  const defaults: RoomDefaults = ROOM_DEFAULTS[slot - 1] ?? { name: '' };
  const category = `Room ${slot}`;
  return [
    { id: roomKey(slot, 'name'), category, name: 'Name', type: 'string', default: defaults.name, placeholder: 'Bedroom' },
    ...ROOM_FIELDS.map(
      (f): SettingDefinition => ({
        id: roomKey(slot, f.key),
        category,
        name: f.name,
        type: 'string',
        default: defaults[f.key] ?? '',
        placeholder: f.placeholder,
        ...(f.list ? { hint: 'Separate several with commas.' } : {}),
      }),
    ),
    {
      id: roomKey(slot, 'extras'),
      category,
      name: 'Other sensors',
      type: 'string',
      default: defaults.extras ?? '',
      placeholder: 'Mini fridge = sensor.fridge_temperature',
      hint: 'Each as "Label = entity_id", separated by commas.',
    },
  ];
}

const text = (settings: SettingValues, key: string) => String(settings[key] ?? '').trim();
const single = (settings: SettingValues, key: string) => text(settings, key) || null;

/** Reads the room slots. Throws on bad "Other sensors" text; validateSettings catches that first. */
export function readRooms(settings: SettingValues): RoomConfig[] {
  const rooms: RoomConfig[] = [];
  for (let slot = 1; slot <= ROOM_SLOTS; slot++) {
    const room: RoomConfig = {
      name: text(settings, roomKey(slot, 'name')) || `Room ${slot}`,
      temperature: single(settings, roomKey(slot, 'temperature')),
      airCon: single(settings, roomKey(slot, 'airCon')),
      lights: parseEntityList(text(settings, roomKey(slot, 'lights'))),
      plugs: parseEntityList(text(settings, roomKey(slot, 'plugs'))),
      motion: parseEntityList(text(settings, roomKey(slot, 'motion'))),
      co2: single(settings, roomKey(slot, 'co2')),
      extras: parseExtras(text(settings, roomKey(slot, 'extras'))),
    };
    if (roomHasEntities(room)) rooms.push(room);
  }
  return rooms;
}

/** A readable problem with the entity settings, or null. */
export function checkSettings(settings: SettingValues): string | null {
  for (let slot = 1; slot <= ROOM_SLOTS; slot++) {
    const roomName = text(settings, roomKey(slot, 'name')) || `Room ${slot}`;
    for (const f of ROOM_FIELDS) {
      const ids = parseEntityList(text(settings, roomKey(slot, f.key)));
      if (!f.list && ids.length > 1) return `${roomName}: ${f.name} takes one entity.`;
      const bad = ids.find((id) => !isEntityId(id));
      if (bad) return `${roomName}: ${f.name}: "${bad}" isn’t an entity ID like sensor.living_room_temperature.`;
    }
    try {
      parseExtras(text(settings, roomKey(slot, 'extras')));
    } catch (err) {
      return `${roomName}: Other sensors: ${(err as Error).message}.`;
    }
  }
  return null;
}

const NOT_SET_UP = 'Home Assistant isn’t set up. Add its URL and token in Settings → General.';

export default defineModule<SettingValues>({
  id: 'rooms',
  name: 'Rooms',
  description:
    'A card for each room from Home Assistant: temperature, air con, lights, plug power, motion and CO₂.',
  size: { w: 8, h: 3 },
  defaultImportance: 0.3,
  settings: [
    { id: 'refreshSeconds', name: 'Check every (seconds)', type: 'number', default: 10, min: 5, max: 300 },
    ...Array.from({ length: ROOM_SLOTS }, (_, i) => roomSettings(i + 1)).flat(),
    { ...importanceSetting('importance', 'Importance', 0.3), category: 'Importance' },
  ],

  validateSettings: (settings) => checkSettings(settings),

  start(ctx) {
    const { settings } = ctx;
    const rooms = readRooms(settings);
    ctx.setImportance(Number(settings.importance));

    let last: RoomCard[] | null = null;
    ctx.publish({ status: 'loading' } satisfies RoomsData);

    const show = (cards: RoomCard[], error?: string) =>
      ctx.publish({
        status: 'ok',
        cards,
        ...(error ? { error } : {}),
      } satisfies RoomsData);

    const refresh = async () => {
      try {
        // Checked on every refresh: the connection can be set up while the module runs.
        if (!ctx.homeAssistant.configured) throw new Error(NOT_SET_UP);
        const states = await ctx.homeAssistant.getStates();
        const cards = rooms.map((room) => roomCard(room, states));
        last = cards;
        show(cards);
      } catch (err) {
        if (ctx.signal.aborted) return;
        const message = err instanceof Error ? err.message : String(err);
        ctx.log.warn('refresh failed:', message);
        if (last && message !== NOT_SET_UP) show(last, message);
        else ctx.publish({ status: 'error', message } satisfies RoomsData);
      }
    };

    ctx.interval(refresh, Number(settings.refreshSeconds) * 1000, true);
  },
});
