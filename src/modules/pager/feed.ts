// Parsing for the SAGRN live paging feed (paging1.sacfs.org/live). Pure functions, no I/O.
import type { PagerItem, PagerKind } from './types.js';

/** One raw pager message as the feed shows it. */
export interface RawPage {
  /** Epoch ms. */
  time: number;
  text: string;
  /** Who was paged, e.g. "MFS Salisbury 321" or "CFS Para Group Officers Response". */
  source: string;
}

export const TIME_ZONE = 'Australia/Adelaide';

/**
 * Adelaide street directory pages at or above this are country-town inserts
 * (Encounter Bay is 313, Murray Bridge 349), so they don't count as Adelaide.
 */
const ADELAIDE_MAX_PAGE = 300;

/**
 * Three-letter words that end SAAS suburb names, so they aren't mistaken for a
 * country map prefix like MLR or WYA ("ENCOUNTER BAY 313 H 4").
 */
const SUBURB_WORDS = new Set(['BAY', 'END', 'TOP', 'OAK', 'ASH', 'LEA', 'ELM', 'DAM', 'RUN', 'GAP']);

const ROW = /<tr class="page"><td class="date">([^<]*)<\/td>\s*<td class="message">([\s\S]*?)<span class="name">([\s\S]*?)<\/span><\/td><\/tr>/g;

/** Parses the feed's HTML table rows, newest first as the feed sends them. */
export function parseRows(html: string): RawPage[] {
  const pages: RawPage[] = [];
  for (const [, date, message, name] of html.matchAll(ROW)) {
    const time = parseAdelaideTime(date!.trim());
    if (time === null) continue;
    pages.push({
      time,
      text: decodeHtml(stripTags(message!)).replace(/\s+/g, ' ').trim(),
      source: decodeHtml(stripTags(name!)).replace(/^\s*-\s*/, '').trim(),
    });
  }
  return pages;
}

function stripTags(s: string): string {
  return s.replace(/<[^>]*>/g, '');
}

function decodeHtml(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === '#') {
      const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : whole;
    }
    const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
    return named[code.toLowerCase()] ?? whole;
  });
}

const zoneFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: TIME_ZONE,
  hourCycle: 'h23',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: 'numeric',
  second: 'numeric',
});

/** Adelaide's offset from UTC at an instant, in ms. */
function zoneOffset(epochMs: number): number {
  const parts: Record<string, number> = {};
  for (const p of zoneFormat.formatToParts(epochMs)) if (p.type !== 'literal') parts[p.type] = Number(p.value);
  const asUtc = Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour!, parts.minute!, parts.second!);
  return asUtc - Math.floor(epochMs / 1000) * 1000;
}

/** "DD-MM-YY HH:MM:SS" in Adelaide local time → epoch ms. */
export function parseAdelaideTime(s: string): number | null {
  const m = /^(\d\d)-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)$/.exec(s);
  if (!m) return null;
  const [d, mo, y, h, mi, se] = m.slice(1).map(Number) as [number, number, number, number, number, number];
  const wall = Date.UTC(2000 + y, mo - 1, d, h, mi, se);
  // Two passes settle the offset correctly either side of a daylight-saving change.
  const first = wall - zoneOffset(wall);
  return wall - zoneOffset(first);
}

// ---- Classifying single pages ----

export type Classified =
  | {
      kind: 'incident';
      agency: 'fire' | 'ses';
      /** Incident number without leading zeros; SES ones keep their "S". */
      inc: string;
      /** The dd/mm/yy in the page, so numbers reused on another day don't merge. */
      date: string;
      type: string;
      level: number | null;
      /** SES priority (P1, P2…). */
      priority: number | null;
      location: string;
      details: string;
      map: string | null;
      adelaide: boolean;
      vehicles: string[];
      /** Aircraft named in the unit list (BMBR590, HLTK513…). */
      aircraft: string[];
      /** "(Part 1 of 2)": the rest of the vehicles arrive in a separate page. */
      continued: boolean;
    }
  | { kind: 'followUp'; inc: string; text: string }
  | { kind: 'part2'; vehicles: string[]; aircraft: string[] }
  | { kind: 'saas'; job: string; callsign: string; priority: number; type: string; location: string; adelaide: boolean }
  /** Aircraft sent to a fire: "*CFSRES BOMBERS 580 581 HLTK516 FB506 RESPOND GRASS FIRE YEELANNA …". */
  | { kind: 'aircraft'; aircraft: string[]; task: string; place: string }
  /** "ALL AIRCRAFT RELEASED FROM YEELANNA INCIDENT (F2612120119) 18 DROPS TOTAL". */
  | { kind: 'aircraftReleased'; place: string; text: string }
  | { kind: 'airInfo'; text: string }
  | { kind: 'info'; text: string };

const PART = /\s*\(Part (\d+) of (\d+)\)\s*$/i;

export function classify(text: string): Classified {
  const part = PART.exec(text);
  const body = part ? text.slice(0, part.index) : text;
  const partNo = part ? Number(part[1]) : 1;

  const incident = parseIncident(body, partNo === 1 && part !== null);
  if (incident) return incident;

  const followUp = /ADDITIONAL INFO FOR INC:?\s*0*(S?\d+)\s*-?\s*(.*)$/i.exec(body);
  if (followUp) return { kind: 'followUp', inc: followUp[1]!.replace(/^S0*/, 'S'), text: followUp[2]!.trim() };

  if (partNo > 1) return { kind: 'part2', ...splitUnits(body) };

  const aircraft = parseAircraftDispatch(body);
  if (aircraft) return aircraft;

  const airInfo = /AIR ?OPS INFO:?\s*(.*)$/i.exec(body);
  if (airInfo) {
    const info = airInfo[1]!.replace(/\s*-\s*SARC \w+\s*$/i, '').trim();
    const released = /^ALL AIRCRAFT RELEASED FROM (.+?) INCIDENT(?: \([^)]*\))?\s*(.*)$/i.exec(info);
    if (released) return { kind: 'aircraftReleased', place: released[1]!.trim(), text: released[2]!.trim() };
    return { kind: 'airInfo', text: info };
  }

  const saas = /^(\S+) PR: ?(\d+) - (.*?) ?(D\d{4,}) Disp: ?\d\d:\d\d ?(.*)$/.exec(body);
  if (saas) {
    const [, callsign, priority, rawLocation, job, type] = saas;
    const { location, adelaide } = saasLocation(rawLocation!);
    return { kind: 'saas', job: job!, callsign: callsign!, priority: Number(priority), type: type!.trim(), location, adelaide };
  }

  return { kind: 'info', text };
}

function parseIncident(body: string, continued: boolean): Classified | null {
  // "MFS: *CFSRES INC0164 12/12/26 18:15 RESPOND ROAD CRASH RESCUE, ALARM LEVEL: 1, <where>,MAP:ADL 59 L5,TG 102, == <details> :<units>"
  // "MFS: *CFSRES INC:S0024 12/12/26 17:54 RESPOND TREE DOWN P1 <where> MAP:MLR 96D 0082 ,== <details> :<units> :"
  const head = /\*CFSRES INC:?(S?)0*(\d+) (\d\d\/\d\d\/\d\d) \d\d:\d\d RESPOND /i.exec(body);
  if (!head) return null; // includes blank template pages ("*CFSRES INC RESPOND , ALARM LEVEL: ,")
  const ses = head[1] !== '';
  let rest = body.slice(head.index + head[0].length);

  let type: string;
  let level: number | null = null;
  let priority: number | null = null;
  const fire = /^([^,]+), ALARM LEVEL: ?(\d*),?\s*/i.exec(rest);
  const sesHead = /^(.+?) P(\d)\s+/.exec(rest);
  if (fire) {
    type = fire[1]!.trim();
    level = fire[2] ? Number(fire[2]) : null;
    rest = rest.slice(fire[0].length);
  } else if (sesHead) {
    type = sesHead[1]!.trim();
    priority = Number(sesHead[2]);
    rest = rest.slice(sesHead[0].length);
  } else {
    const comma = rest.indexOf(',');
    type = (comma >= 0 ? rest.slice(0, comma) : rest).trim();
    rest = comma >= 0 ? rest.slice(comma + 1) : '';
  }

  // Location runs up to the map reference (or the first "==" if there isn't one).
  let location: string;
  let map: string | null = null;
  const mapAt = /,?\s*MAP:\s*([^,]*?)\s*(?:,|$)/i.exec(rest);
  if (mapAt) {
    location = rest.slice(0, mapAt.index);
    map = mapAt[1]!.trim() || null;
    rest = rest.slice(mapAt.index + mapAt[0].length);
  } else {
    const eq = rest.indexOf('==');
    location = eq >= 0 ? rest.slice(0, eq) : '';
    rest = eq >= 0 ? rest.slice(eq) : rest;
  }
  rest = rest.replace(/^\s*TG [^,]*,\s*/i, '');

  // Units are the trailing ":CODE CODE :" block.
  let units: Units = { vehicles: [], aircraft: [] };
  const unitsAt = /(?:^|\s):([A-Z0-9_ ]*?)\s*:?\s*$/.exec(rest);
  if (unitsAt) {
    units = splitUnits(unitsAt[1]!);
    rest = rest.slice(0, unitsAt.index);
  }
  const details = rest.replace(/^\s*,?\s*==\s*/, '').replace(/[\s,]+$/, '').trim();

  return {
    kind: 'incident',
    agency: ses ? 'ses' : 'fire',
    inc: ses ? `S${head[2]}` : head[2]!,
    date: head[3]!,
    type,
    level,
    priority,
    location: cleanLocation(location),
    details,
    map,
    adelaide: map !== null && isAdelaideMap(map),
    ...units,
    continued,
  };
}

interface Units {
  vehicles: string[];
  aircraft: string[];
}

/** Splits a ":CODE CODE :" unit list into appliances and aircraft, dropping everything else. */
function splitUnits(s: string): Units {
  const units: Units = { vehicles: [], aircraft: [] };
  for (const code of s.replace(/^[\s:]+|[\s:]+$/g, '').split(/\s+/)) {
    const aircraft = UNIT_AIRCRAFT.find(([re]) => re.test(code));
    if (aircraft) units.aircraft.push(`${aircraft[1]} ${aircraft[0].exec(code)![1]}`);
    else if (isVehicle(code)) units.vehicles.push(code);
  }
  return units;
}

/** Aircraft codes as they appear in incident unit lists. */
const UNIT_AIRCRAFT: [RegExp, string][] = [
  [/^BMBR(\d+)$/, 'Bomber'],
  [/^FBRD(\d+)$/, 'Firebird'],
  [/^HLTK(\d+)$/, 'Helitak'],
];

/**
 * The unit list mixes appliances (SAL321, SLSB34P_R, HOOKLIFT02, ATHLPUMP_R) with officers
 * (AC_HAATAIN, R3_BYRNE, SDO_MCNE4), desks and groups (AIRDESK5, PAGG_LOGS2, R6_AIR), and
 * sometimes stray words from the details. Keep only the appliances.
 */
export function isVehicle(code: string): boolean {
  // Bare numbers and measurements from the details ("417", "100M").
  if (!/^[A-Z0-9_]+$/.test(code) || /^\d+[A-Z]{0,2}$/.test(code)) return false;
  if (!/\d/.test(code) && !code.includes('_') && !code.endsWith('PUMP')) return false;
  if (/^(AC|ACO|CD|CO|DCO|SDO|RDO|NR|SR|F\d+|R\d+|REG\w*|SES_RDOS|RDOS\w*|PAGG|SESHOLD|SMGMT\w*)_/.test(code)) return false;
  if (/^(AIRDESK|SMGMT|REGCMD)|HOLD|_(DO|AIR|ALL)$|_[A-Z]{4,}$/.test(code)) return false;
  return true;
}

/** Aircraft codes in dispatch pages, where every token is an aircraft. */
const AIRCRAFT_TYPES: [RegExp, string][] = [
  [/^HLTK(\d+)$/, 'Helitak'],
  [/^FB(?:RD)?(\d+)$/, 'Firebird'],
  [/^BD(\d+)$/, 'Birddog'],
  [/^FS(\d+)$/, 'Firescan'],
  [/^(?:BMBR|BOMBER)(\d+)$/, 'Bomber'],
];

/** "BOMBERS 580 581 HLTK516 FB506" → ["Bomber 580", "Bomber 581", "Helitak 516", "Firebird 506"]. */
export function parseAircraft(list: string): string[] {
  const out: string[] = [];
  let bombers = false;
  for (const token of list.split(/[\s,;&]+/).filter(Boolean)) {
    if (/^(BOMBERS?|BMBRS?)$/.test(token)) {
      bombers = true;
      continue;
    }
    if (/^\d+$/.test(token)) {
      if (bombers) out.push(`Bomber ${token}`);
      continue;
    }
    bombers = false;
    const known = AIRCRAFT_TYPES.find(([re]) => re.test(token));
    if (known) out.push(`${known[1]} ${known[0].exec(token)![1]}`);
    else if (/^[A-Z]+\d+$/.test(token)) out.push(token);
  }
  return out;
}

/** Words that end the incident type in an aircraft page, before the place: "GRASS FIRE YEELANNA". */
const TASK_TYPE_END = /(FIRE|FLIGHT)$/;

function parseAircraftDispatch(body: string): Classified | null {
  const m = /\*CFSRES (?:CORRECTION )?(?!INC)(.+?);? RESPOND (.+?)(?:\s+\d+\s?M DEGREES\b.*|\s+AS PER\b.*|\.?\s+AIROPS\b.*)?$/i.exec(body);
  if (!m) return null;
  const aircraft = parseAircraft(m[1]!);
  if (aircraft.length === 0) return null;
  const task = m[2]!.replace(/[\s.]+$/, '');
  const words = task.split(/\s+/);
  let typeEnd = -1;
  words.forEach((w, i) => {
    if (TASK_TYPE_END.test(w)) typeEnd = i;
  });
  return { kind: 'aircraft', aircraft, task, place: words.slice(typeEnd + 1).join(' ') };
}

/** Strips the leading ": " and "@" the feed puts before named places. */
function cleanLocation(s: string): string {
  return s.replace(/^[\s:,]+/, '').replace(/^@\s*/, '').replace(/[\s,]+$/, '').replace(/\s+/g, ' ');
}

/** "ADL 92 N6" → true; "MLR 96D 0082", "ADL 313 H4" → false. */
function isAdelaideMap(map: string): boolean {
  const m = /^ADL\s+(\d+)/i.exec(map);
  return m !== null && Number(m[1]) < ADELAIDE_MAX_PAGE;
}

/**
 * SAAS locations end in a street directory reference: "GOLDEN GROVE 72 M 13" is the
 * Adelaide directory; "MILLICENT MLR 1 L 10" has a country prefix; "GLOSSOP" has none.
 */
function saasLocation(raw: string): { location: string; adelaide: boolean } {
  let location = cleanLocation(raw);
  const ref = /\s+(?:([A-Z]{3})\s+)?(\d+)\s+[A-Z]\s+\d+$/.exec(location);
  if (!ref) return { location, adelaide: false };
  const prefix = ref[1];
  const countryPrefix = prefix !== undefined && !SUBURB_WORDS.has(prefix);
  location = location.slice(0, ref.index);
  if (prefix && !countryPrefix) location += ` ${prefix}`;
  return { location, adelaide: !countryPrefix && Number(ref[2]) < ADELAIDE_MAX_PAGE };
}

// ---- Merging pages into incidents ----

interface Building {
  item: PagerItem;
  /** Map reference from the incident's pages, to tell apart incidents that share a number. */
  map: string | null;
  sources: Set<string>;
  vehicles: Set<string>;
  aircraft: Set<string>;
  notes: string[];
}

/** How far apart a Part 1 and its Part 2 can be (the feed often shows Part 2 first). */
const PART_GAP_MS = 2 * 60_000;

/** An aircraft page can come a little before the incident page it belongs with. */
const AIRCRAFT_LEAD_MS = 10 * 60_000;

/**
 * Turns raw pages into one item per incident: repeat pages to other brigades,
 * re-pages and Part 2s are merged, "additional info" is attached, and aircraft
 * are attached to the fire they were sent to.
 */
export function mergePages(pages: RawPage[]): PagerItem[] {
  const ordered = [...pages].sort((a, b) => a.time - b.time);
  const items = new Map<string, Building>();
  const part1s: { source: string; time: number; key: string }[] = [];
  const part2s: { source: string; time: number; vehicles: string[]; aircraft: string[] }[] = [];
  const followUps: { inc: string; text: string; page: RawPage }[] = [];
  const aircraftPages: { c: Extract<Classified, { kind: 'aircraft' }>; page: RawPage }[] = [];
  const releases: { c: Extract<Classified, { kind: 'aircraftReleased' }>; page: RawPage }[] = [];
  /** Latest incident key for each incident number, for follow-ups. */
  const byInc = new Map<string, string>();
  /** Every key used for an incident number and date. */
  const keysFor = new Map<string, string[]>();

  /** Gets or creates an item and records the page against it. */
  const touch = (key: string, page: RawPage, init: Partial<PagerItem> & Pick<PagerItem, 'kind' | 'title'>): Building => {
    let b = items.get(key);
    if (!b) {
      const item: PagerItem = {
        id: key,
        level: null,
        priority: null,
        location: '',
        detail: '',
        notes: [],
        sources: [],
        vehicles: [],
        aircraft: [],
        adelaide: false,
        time: page.time,
        firstTime: page.time,
        inc: null,
        ...init,
      };
      b = { item, map: null, sources: new Set(), vehicles: new Set(), aircraft: new Set(), notes: [] };
      items.set(key, b);
    }
    if (page.source) b.sources.add(page.source);
    b.item.time = Math.max(b.item.time, page.time);
    b.item.firstTime = Math.min(b.item.firstTime, page.time);
    return b;
  };
  const note = (b: Building, text: string, time: number) => {
    if (text && !b.notes.includes(text)) b.notes.push(text);
    b.item.time = Math.max(b.item.time, time);
  };
  const infoRow = (text: string, page: RawPage, kind: 'info' | 'air' = 'info') =>
    touch(`${kind}-${hash(text)}`, page, { kind, title: text });

  /**
   * Incident numbers restart daily, and an incident from yesterday can be re-paged with today's
   * date, so the same number and date can be two incidents. Re-pages stay on the same map page
   * (a corrected address can move the grid square: "ADL 349 N8" → "ADL 349 N7"), so a different
   * map page, or without maps a different location, means a different incident.
   */
  const incidentKey = (c: Extract<Classified, { kind: 'incident' }>): string => {
    const base = `${c.agency}-${c.inc}-${c.date}`;
    const keys = keysFor.get(base) ?? [];
    const same = keys.find((key) => {
      const b = items.get(key)!;
      if (c.map && b.map) return mapPage(c.map) === mapPage(b.map);
      return !c.location || !b.item.location || c.location === b.item.location;
    });
    if (same) return same;
    const key = keys.length === 0 ? base : `${base}#${keys.length + 1}`;
    keys.push(key);
    keysFor.set(base, keys);
    return key;
  };

  for (const page of ordered) {
    const c = classify(page.text);
    switch (c.kind) {
      case 'incident': {
        const key = incidentKey(c);
        const b = touch(key, page, { kind: c.agency, title: c.type, adelaide: c.adelaide, inc: c.inc });
        if (c.map) b.map ??= c.map;
        const it = b.item;
        if (c.level !== null) it.level = Math.max(it.level ?? 0, c.level);
        if (c.priority !== null) it.priority = it.priority === null ? c.priority : Math.min(it.priority, c.priority);
        // Later pages may refine the type, location or details; keep the newest non-empty ones.
        if (c.type) it.title = c.type;
        if (c.location) it.location = c.location;
        if (c.details) it.detail = c.details;
        if (c.map) it.adelaide = c.adelaide;
        for (const v of c.vehicles) b.vehicles.add(v);
        for (const a of c.aircraft) b.aircraft.add(a);
        if (c.continued) part1s.push({ source: page.source, time: page.time, key });
        byInc.set(c.inc, key);
        break;
      }
      case 'part2':
        part2s.push({ source: page.source, time: page.time, vehicles: c.vehicles, aircraft: c.aircraft });
        break;
      case 'followUp':
        followUps.push({ inc: c.inc, text: c.text, page });
        break;
      case 'aircraft':
        aircraftPages.push({ c, page });
        break;
      case 'aircraftReleased':
        releases.push({ c, page });
        break;
      case 'saas': {
        const b = touch(`saas-${c.job}`, page, {
          kind: 'saas',
          title: c.type || 'Ambulance',
          priority: c.priority,
          location: c.location,
          adelaide: c.adelaide,
        });
        b.vehicles.add(c.callsign);
        break;
      }
      case 'airInfo':
        infoRow(c.text, page, 'air');
        break;
      case 'info':
        infoRow(c.text, page);
        break;
    }
  }

  for (const p2 of part2s) {
    let best: (typeof part1s)[number] | null = null;
    for (const p1 of part1s) {
      if (p1.source !== p2.source) continue;
      const gap = Math.abs(p1.time - p2.time);
      if (gap <= PART_GAP_MS && (!best || gap < Math.abs(best.time - p2.time))) best = p1;
    }
    if (!best) continue;
    const b = items.get(best.key)!;
    for (const v of p2.vehicles) b.vehicles.add(v);
    for (const a of p2.aircraft) b.aircraft.add(a);
  }

  for (const f of followUps) {
    const key = byInc.get(f.inc);
    const b = key ? items.get(key) : undefined;
    // If its incident is older than the window, show it on its own.
    if (b) note(b, f.text, f.page.time);
    else infoRow(`INC${f.inc}: ${f.text}`, f.page);
  }

  // Aircraft pages name the place, not the incident number, so match on the location.
  const fires = [...items.values()].filter((b) => b.item.kind === 'fire' && !/AIR SUPPORT/i.test(b.item.title));
  const fireAt = (place: string, time: number): Building | undefined => {
    const places = place.split('/').map((p) => p.trim()).filter(Boolean);
    // The suburb ends the location; failing that, accept a shortened name ("BLACKFELLOWS" for "… BLACKFELLOWS CAVES").
    const score = (loc: string) =>
      places.some((p) => loc === p || loc.endsWith(` ${p}`)) ? 2 : places.some((p) => ` ${loc} `.includes(` ${p} `)) ? 1 : 0;
    let best: { b: Building; score: number } | undefined;
    for (const b of fires) {
      if (b.item.firstTime > time + AIRCRAFT_LEAD_MS) continue;
      const s = score(b.item.location);
      if (s === 0) continue;
      if (!best || s > best.score || (s === best.score && b.item.firstTime > best.b.item.firstTime)) best = { b, score: s };
    }
    return best?.b;
  };

  for (const { c, page } of aircraftPages) {
    const fire = c.place ? fireAt(c.place, page.time) : undefined;
    const b = fire ?? touch(`air-${hash(c.task)}`, page, { kind: 'air', title: c.task });
    for (const a of c.aircraft) b.aircraft.add(a);
    if (fire) {
      if (page.source) fire.sources.add(page.source);
      fire.item.time = Math.max(fire.item.time, page.time);
    }
  }

  for (const { c, page } of releases) {
    const text = `All aircraft released${c.text ? `, ${c.text.toLowerCase()}` : ''}`;
    const fire = fireAt(c.place, page.time);
    if (fire) note(fire, text, page.time);
    else infoRow(`${c.place}: ${text}`, page, 'air');
  }

  return [...items.values()].map((b) => ({
    ...b.item,
    sources: [...b.sources],
    vehicles: [...b.vehicles],
    aircraft: [...b.aircraft],
    notes: b.notes,
  }));
}

/** "ADL 349 N8" → "ADL 349": the map book and page, without the grid square. */
function mapPage(map: string): string {
  return map.toUpperCase().split(/\s+/).slice(0, 2).join(' ');
}

function hash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

// ---- Filtering and sorting ----

export interface FilterOptions {
  adelaideOnly: boolean;
  kinds: Set<PagerKind>;
}

export function filterItems(items: PagerItem[], opts: FilterOptions): PagerItem[] {
  return items.filter((it) => opts.kinds.has(it.kind) && (!opts.adelaideOnly || it.adelaide));
}

export type SortOrder = 'level' | 'latest';

const KIND_ORDER: Record<PagerKind, number> = { fire: 0, air: 1, ses: 2, saas: 3, info: 4 };

/** How big an item is: alarm level for fires; SES and SAAS count as level 1, info as 0. */
export function levelScore(it: PagerItem): number {
  if (it.kind === 'fire') return it.level ?? 1;
  return it.kind === 'info' ? 0 : 1;
}

export function sortItems(items: PagerItem[], order: SortOrder): PagerItem[] {
  const sorted = [...items];
  if (order === 'latest') return sorted.sort((a, b) => b.time - a.time);
  return sorted.sort(
    (a, b) =>
      levelScore(b) - levelScore(a) ||
      KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
      (a.priority ?? 9) - (b.priority ?? 9) ||
      b.time - a.time,
  );
}
