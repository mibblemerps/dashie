// Turns Home Assistant states into the cards the front-end draws. Pure, so it's easy to test.
import { numericState, type HaEntityState } from '../../server/module-api.js';
import type { RoomCard, RoomRow, Tone } from './types.js';

export interface RoomConfig {
  name: string;
  temperature: string | null;
  airCon: string | null;
  lights: string[];
  plugs: string[];
  motion: string[];
  co2: string | null;
  extras: { label: string; entityId: string }[];
}


export type States = Map<string, HaEntityState>;

const ENTITY_ID = /^[a-z0-9_]+\.[a-z0-9_]+$/;

export function isEntityId(text: string): boolean {
  return ENTITY_ID.test(text);
}

/** Splits "a.b, c.d" (commas or spaces) into entity IDs. Doesn't check them. */
export function parseEntityList(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Parses "Mini fridge = sensor.x, Freezer = sensor.y". Throws with a readable message. */
export function parseExtras(text: string): { label: string; entityId: string }[] {
  return text
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const eq = part.indexOf('=');
      const label = eq < 0 ? '' : part.slice(0, eq).trim();
      const entityId = eq < 0 ? '' : part.slice(eq + 1).trim();
      if (!label || !isEntityId(entityId)) {
        throw new Error(`"${part}" should look like "Label = sensor.entity_id"`);
      }
      return { label, entityId };
    });
}

/** True when the room has at least one entity to show. */
export function roomHasEntities(room: RoomConfig): boolean {
  return (
    !!room.temperature ||
    !!room.airCon ||
    !!room.co2 ||
    room.lights.length + room.plugs.length + room.motion.length + room.extras.length > 0
  );
}

const missing = (entityId: string) => `${entityId} isn’t in Home Assistant`;
const noReading = (entityId: string) => `${entityId} has no reading right now`;
const UNAVAILABLE = new Set(['unavailable', 'unknown', '']);

/** "1,234" for big numbers, "12.3" for small ones, "0.25" for tiny ones. */
export function formatNumber(value: number): string {
  const abs = Math.abs(value);
  const digits = abs >= 100 ? 0 : abs >= 1 || abs === 0 ? 1 : 2;
  return value.toLocaleString('en-AU', { maximumFractionDigits: digits, minimumFractionDigits: 0 });
}

function withUnit(value: number, unit: string | null): string {
  if (!unit) return formatNumber(value);
  // "°C" sits next to the number in the screenshot style ("1.2 °C"); keep a space for all units.
  return `${formatNumber(value)} ${unit}`;
}

/** A sensor's numeric value, or a row explaining why there isn't one. */
function reading(states: States, entityId: string): { value: number; unit: string | null } | { problem: string } {
  const entity = states.get(entityId);
  if (!entity) return { problem: missing(entityId) };
  return numericState(entity) ?? { problem: noReading(entityId) };
}

export function temperatureHeadline(states: States, entityId: string | null): string | null {
  if (!entityId) return null;
  const r = reading(states, entityId);
  return 'problem' in r ? null : `${r.value.toFixed(1)}°`;
}

function capitalize(text: string): string {
  const spaced = text.replace(/_/g, ' ');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

export function airConRow(states: States, entityId: string): RoomRow {
  const entity = states.get(entityId);
  if (!entity) return { label: 'Air con', value: null, problem: missing(entityId) };
  const mode = entity.state.trim().toLowerCase();
  if (UNAVAILABLE.has(mode)) return { label: 'Air con', value: null, problem: noReading(entityId) };
  if (mode === 'off') return { label: 'Air con', value: 'Off', pill: true, tone: 'muted' };
  const target = Number(entity.attributes.temperature);
  const label = mode === 'heat_cool' ? 'Heat/cool' : mode === 'fan_only' ? 'Fan' : capitalize(mode);
  return {
    label: 'Air con',
    value: label,
    pill: true,
    tone: 'accent',
    ...(entity.attributes.temperature != null && Number.isFinite(target) ? { detail: `${formatNumber(target)}°` } : {}),
  };
}

export function lightsRow(states: States, entityIds: string[]): RoomRow {
  const lights = entityIds.map((id) => ({ id, entity: states.get(id) }));
  const known = lights.filter((l) => l.entity && !UNAVAILABLE.has(l.entity.state));
  if (known.length === 0) {
    const first = lights[0]!;
    return { label: 'Lights', value: null, problem: first.entity ? noReading(first.id) : missing(first.id) };
  }
  const on = known.filter((l) => l.entity!.state === 'on');
  if (on.length === 0) return { label: 'Lights', value: 'Off', tone: 'muted' };
  if (entityIds.length > 1) {
    return { label: 'Lights', value: `${on.length} of ${entityIds.length} on`, tone: 'warn', dot: 'warn' };
  }
  // HA brightness is 0-255; it's missing for lights that can't dim.
  const brightness = Number(on[0]!.entity!.attributes.brightness);
  const row: RoomRow = { label: 'Lights', value: 'On', tone: 'warn', dot: 'warn' };
  if (on[0]!.entity!.attributes.brightness != null && Number.isFinite(brightness)) {
    row.detail = `${Math.round((brightness / 255) * 100)}%`;
  }
  return row;
}

/** Watts from a power reading in W or kW. */
function toWatts(value: number, unit: string | null): number {
  return unit?.toLowerCase() === 'kw' ? value * 1000 : value;
}

export function plugsRow(states: States, entityIds: string[]): RoomRow {
  const label = entityIds.length > 1 ? 'Plugs' : 'Plug';
  let total = 0;
  let any = false;
  const problems: string[] = [];
  for (const id of entityIds) {
    const r = reading(states, id);
    if ('problem' in r) problems.push(r.problem);
    else {
      total += toWatts(r.value, r.unit);
      any = true;
    }
  }
  if (!any) return { label, value: null, problem: problems.join('; ') };
  const row: RoomRow = { label, value: `${Math.round(total).toLocaleString('en-AU')} W` };
  if (problems.length) row.problem = `Partial total: ${problems.join('; ')}`;
  return row;
}

export function motionRow(states: States, entityIds: string[]): RoomRow {
  const sensors = entityIds.map((id) => states.get(id)).filter((e) => e && !UNAVAILABLE.has(e.state)) as HaEntityState[];
  if (sensors.length === 0) {
    const first = entityIds[0]!;
    return { label: 'Motion', value: null, problem: states.has(first) ? noReading(first) : missing(first) };
  }
  if (sensors.some((s) => s.state === 'on')) return { label: 'Motion', value: 'detected', tone: 'accent' };
  // Clear since the most recent sensor went quiet.
  const since = Math.max(...sensors.map((s) => Date.parse(s.last_changed)).filter(Number.isFinite));
  return { label: 'Motion', value: 'clear', tone: 'muted', ...(Number.isFinite(since) ? { since } : {}) };
}

/** Indoor CO₂ bands: fine below 1000 ppm, stuffy below 1500, open a window above. */
export function co2Tone(ppm: number): Tone {
  return ppm < 1000 ? 'good' : ppm < 1500 ? 'warn' : 'danger';
}

export function co2Row(states: States, entityId: string): RoomRow {
  const r = reading(states, entityId);
  if ('problem' in r) return { label: 'CO₂', value: null, problem: r.problem };
  return { label: 'CO₂', value: `${Math.round(r.value)} ${r.unit ?? 'ppm'}`, dot: co2Tone(r.value) };
}

export function sensorRow(states: States, label: string, entityId: string): RoomRow {
  const entity = states.get(entityId);
  if (!entity) return { label, value: null, problem: missing(entityId) };
  const r = numericState(entity);
  if (r) return { label, value: withUnit(r.value, r.unit) };
  // Not a number: show the state itself (e.g. "open"), unless HA has nothing.
  if (UNAVAILABLE.has(entity.state)) return { label, value: null, problem: noReading(entityId) };
  return { label, value: capitalize(entity.state) };
}

export function roomCard(room: RoomConfig, states: States): RoomCard {
  const rows: RoomRow[] = [];
  if (room.co2) rows.push(co2Row(states, room.co2));
  if (room.airCon) rows.push(airConRow(states, room.airCon));
  for (const extra of room.extras) rows.push(sensorRow(states, extra.label, extra.entityId));
  if (room.lights.length) rows.push(lightsRow(states, room.lights));
  if (room.plugs.length) rows.push(plugsRow(states, room.plugs));
  if (room.motion.length) rows.push(motionRow(states, room.motion));
  return { name: room.name, temperature: temperatureHeadline(states, room.temperature), rows };
}
