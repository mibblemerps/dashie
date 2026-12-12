import { describe, expect, it } from 'vitest';
import { classify, filterItems, isVehicle, mergePages, parseAdelaideTime, parseAircraft, parseRows, type RawPage, sortItems } from './feed.js';
import { findIncident, isActive, parseIncidents } from './incidents.js';
import type { PagerKind } from './types.js';

const row = (date: string, message: string, name: string) =>
  `<tr class="page"><td class="date">${date}</td> <td class="message">${message} <span class="name">- ${name}</span></td></tr>`;

// Real pages from the feed (12 Dec 2026), newest first as the feed sends them.
const FEED = [
  row('12-12-26 18:18:13', 'RN181 PR: 3 - GLOSSOP D01231 Disp: 18:18 Heat / Col', 'SAAS Renmark'),
  row('12-12-26 18:17:12', 'H711 PR: 2 - GOLDEN GROVE 72 M 13 D01228 Disp: 18:17 Breathing', 'SAAS H711'),
  row('12-12-26 18:17:12', 'H711 PR: 2 - GOLDEN GROVE 72 M 13 D01228 Disp: 18:17 Breathing', 'SAAS Modbury'),
  row('12-12-26 18:16:40', 'MFS: ADDITIONAL INFO FOR INC164 - LOCATION POSSIBLY FURTHER NTH AT PT WAKEFIELD RD BRIDGE', 'CFS Para Group Officers Response'),
  row('12-12-26 18:16:03', 'MFS: *CFSRES INC0164 12/12/26 18:15 RESPOND ROAD CRASH RESCUE, ALARM LEVEL: 1, : SOUTHBOUND UNDER PORT WAKEFIELD BRIDGE ON NORTH SOUTH MTWY WATERLOO CORNER,MAP:ADL 59 L5,TG 102, == CAR VS BARRIER, DRIVER IN VEHICLE(Part 1 of 2)', 'MFS Salisbury 321'),
  row('12-12-26 18:16:00', ':PAGG_LOGS2 SAL321 SLSB34P_R SLSBA34P TAN631 :(Part 2 of 2)', 'MFS Salisbury 321'),
  row('12-12-26 18:09:11', 'MFS: *CFSRES INC0164 12/12/26 18:09 RESPOND ROAD CRASH RESCUE, ALARM LEVEL: 1, : SOUTHBOUND UNDER PORT WAKEFIELD BRIDGE ON NORTH SOUTH MTWY WATERLOO CORNER,MAP:ADL 59 L5,TG 102, == CAR VS BARRIER, DRIVER IN VEHICLE(Part 1 of 2)', 'CFS Salisbury Response'),
  row('12-12-26 18:07:14', 'Captains. Relative to the TFB tomorrow can you please advise the duty officer if you are UNABLE to crew your units thanks', 'CFS Chaffey Group Info'),
  row('12-12-26 18:07:09', 'MFS: *CFSRES INC0165 12/12/26 18:07 RESPOND MINOR CLEANUP, ALARM LEVEL: 1, : @LYELL MCEWIN HOSPITAL: AMBULANCE BAY HAYDOWN RD ELIZABETH VALE,MAP:ADL 61 N11,TG C163 T183, == OIL ON ROAD IN AMBULANCE BAY :GAW359 :', 'MFS Gawler 359'),
  row('12-12-26 18:03:58', 'MFS: *CFSRES INC0127 12/12/26 18:03 RESPOND STRUCTURE FIRE, ALARM LEVEL: 4, 2-10 CORMACK RD WINGFIELD,MAP:ADL 92 N6,TG C166 T186, == VEHICLE FIRE IN WRECKERS :ADL2015 ADL204(Part 1 of 2)', 'MFS Salisbury 329'),
  row('12-12-26 17:54:00', 'MFS: *CFSRES INC0159 12/12/26 17:54 RESPOND TREE DOWN, ALARM LEVEL: 1, 59 GILBERT SIDING RD FINNISS,MAP:MLR 96D 0082,TG 138, == TREE DOWN ON ROAD :CUCK34 :', 'CFS Currency Creek Response'),
  row('12-12-26 17:53:00', 'MFS: *CFSRES INC:S0023 12/12/26 17:53 RESPOND TREE DOWN P1 304 LOBETHAL RD ASHTON MAP:ADL 133 N1 ,== TREE ON ROAD :EAS20_15 NORT34P :', 'SES Eastern Suburbs Response'),
  row('12-12-26 17:40:00', 'MFS: *CFSRES INC RESPOND , ALARM LEVEL: , ,,TG , : : OPEN SESAME FOR ATHELSTONE PUMPER', 'CFS Athelstone Response'),
  row('12-12-26 17:30:00', 'V180 PR: 5 - ENCOUNTER BAY 313 H 4 D01230 Disp: 17:30 Falls', 'SAAS Victor Harbor'),
  row('12-12-26 17:20:00', 'MFS: *CFSRES INC0100 12/12/26 17:20 RESPOND GRASS FIRE, ALARM LEVEL: 2, OLD RD &amp; NEW RD MURRAY BRIDGE,MAP:ADL 349 F11,TG 1, == GRASS FIRE :MBR34 :', 'CFS Murray Bridge Response'),
  // Aircraft (index 15 on).
  row('12-12-26 16:56:24', 'CFS: AIR OPS INFO: ALL AIRCRAFT RELEASED FROM YEELANNA INCIDENT (F2612120119) 18 DROPS TOTAL - SARC DAVIS', 'CFS STC Info'),
  row('12-12-26 15:32:10', 'CFS: *CFSRES HLTK516 RESPOND GRASS FIRE YEELANNA 340 M DEGREES 28 NMS FROM PLAB AIROPS GRN 246 TACTICAL VHF 056 FCTAF 126.35', 'CFS STC Info'),
  row('12-12-26 15:25:01', 'CFS: *CFSRES BOMBERS 580 581 582 FB506 FB512 RESPOND GRASS FIRE YEELANNA 340 M DEGREES 28 NMS FROM PLAB AIROPS GRN 246 TACTICAL VHF 056 FCTAF 126.35', 'CFS R2 HQ Response'),
  row('12-12-26 15:20:00', 'MFS: *CFSRES INC0119 12/12/26 15:20 RESPOND GRASS FIRE, ALARM LEVEL: 3, 339 GLOVER RD YEELANNA,MAP:EP 120 6500,TG 112, == HEADER FIRE IN PADDOCK :YEEL44 CMMN34 AC_HAATAIN AIRDESK5 R6_AIR :', 'CFS Yeelanna Response'),
  row('12-12-26 15:10:00', 'CFS: *CFSRES BOMBERS 590 591 HLTK513 FB501 FB502; RESPOND GRASS FIRE SANDY CREEK/COCKATOO VALLEY 339 M DEGREES 023 NMS FROM CAB. AIROPS GRN 108 TACTICAL VHF 056 FCTAF 132.55', 'CFS STC Info'),
  row('12-12-26 15:00:00', 'CFS: AIR OPS INFO: SRZ PLEASE RELOCATE TO CLAREMONT AIRBASE - SARC DAVIS', 'CFS STC Info'),
].join('');

const pages = parseRows(FEED);

/** A re-page of an incident reported the day before, sharing INC0164 with the crash above. */
const EBA =
  'MFS: *CFSRES INC0164 12/12/26 08:45 RESPOND GRASS FIRE, ALARM LEVEL: 4, :BETWEEN EBA AND MOUNT MARY THIELE HWY EBA,MAP:RLMM 239 6628,TG 205, ==FIRE BURNING IN SCRUB NORTH OF THIELE HWY, 100M SQ, MOVING NORTH :EBA34 :';
const items = mergePages(pages);
const byId = (id: string) => items.find((it) => it.id === id)!;
const ALL = new Set<PagerKind>(['fire', 'air', 'ses', 'saas', 'info']);

describe('parsing', () => {
  it('reads Adelaide local time, including daylight saving', () => {
    // 12 Dec is ACDT (UTC+10:30); 12 Jun is ACST (UTC+9:30).
    expect(parseAdelaideTime('12-12-26 18:16:03')).toBe(Date.UTC(2026, 11, 12, 7, 46, 3));
    expect(parseAdelaideTime('12-06-26 18:16:03')).toBe(Date.UTC(2026, 5, 12, 8, 46, 3));
    expect(parseAdelaideTime('nonsense')).toBeNull();
  });

  it('parses rows and decodes entities', () => {
    expect(pages).toHaveLength(21);
    expect(pages[0]).toMatchObject({ source: 'SAAS Renmark', text: 'RN181 PR: 3 - GLOSSOP D01231 Disp: 18:18 Heat / Col' });
    expect(pages[14]!.text).toContain('OLD RD & NEW RD');
  });

  it('classifies fire incidents', () => {
    expect(classify(pages[4]!.text)).toMatchObject({
      kind: 'incident',
      agency: 'fire',
      inc: '164',
      type: 'ROAD CRASH RESCUE',
      level: 1,
      location: 'SOUTHBOUND UNDER PORT WAKEFIELD BRIDGE ON NORTH SOUTH MTWY WATERLOO CORNER',
      map: 'ADL 59 L5',
      details: 'CAR VS BARRIER, DRIVER IN VEHICLE',
      adelaide: true,
      continued: true,
    });
    expect(classify(pages[8]!.text)).toMatchObject({
      location: 'LYELL MCEWIN HOSPITAL: AMBULANCE BAY HAYDOWN RD ELIZABETH VALE',
      details: 'OIL ON ROAD IN AMBULANCE BAY',
      vehicles: ['GAW359'],
    });
  });

  it('classifies SES incidents', () => {
    expect(classify(pages[11]!.text)).toMatchObject({
      kind: 'incident',
      agency: 'ses',
      inc: 'S23',
      type: 'TREE DOWN',
      priority: 1,
      level: null,
      location: '304 LOBETHAL RD ASHTON',
      map: 'ADL 133 N1',
      details: 'TREE ON ROAD',
      vehicles: ['EAS20_15', 'NORT34P'],
    });
  });

  it('treats blank template pages as info', () => {
    expect(classify(pages[12]!.text).kind).toBe('info');
  });

  it('classifies SAAS pages and their map references', () => {
    expect(classify(pages[1]!.text)).toMatchObject({ kind: 'saas', job: 'D01228', priority: 2, type: 'Breathing', location: 'GOLDEN GROVE', adelaide: true });
    expect(classify(pages[0]!.text)).toMatchObject({ location: 'GLOSSOP', adelaide: false });
    // "BAY" is part of the suburb, and page 313 is a country insert.
    expect(classify(pages[13]!.text)).toMatchObject({ location: 'ENCOUNTER BAY', adelaide: false });
    expect(classify('MC181 PR: 5 - MILLICENT MLR 1 L 10 D01229 Disp: 18:17 Falls')).toMatchObject({ location: 'MILLICENT', adelaide: false });
  });
});

describe('merging', () => {
  it('merges repeat pages, Part 2s and follow-ups into one incident', () => {
    const inc = byId('fire-164-12/12/26');
    expect(inc.sources).toEqual(['CFS Salisbury Response', 'MFS Salisbury 321']);
    expect(inc.vehicles).toEqual(['SAL321', 'SLSB34P_R', 'SLSBA34P', 'TAN631']);
    expect(inc.notes).toEqual(['LOCATION POSSIBLY FURTHER NTH AT PT WAKEFIELD RD BRIDGE']);
    expect(inc.firstTime).toBe(parseAdelaideTime('12-12-26 18:09:11'));
    expect(inc.time).toBe(parseAdelaideTime('12-12-26 18:16:40'));
    expect(items.filter((it) => it.id.startsWith('fire-164'))).toHaveLength(1);
  });

  it('keeps incidents that share a number and date apart', () => {
    // Yesterday's Eba fire re-paged this morning, and tonight's crash given the same number.
    const merged = mergePages([
      { time: parseAdelaideTime('12-12-26 08:45:29')!, source: 'CFS Eba Response', text: EBA },
      ...pages.filter((p) => /INC0?164/.test(p.text)),
    ]);
    const eba = merged.find((it) => it.id === 'fire-164-12/12/26')!;
    const crash = merged.find((it) => it.id === 'fire-164-12/12/26#2')!;
    expect(eba).toMatchObject({ title: 'GRASS FIRE', level: 4, inc: '164' });
    expect(crash).toMatchObject({ title: 'ROAD CRASH RESCUE', level: 1, inc: '164' });
    // A follow-up goes to the latest incident with its number.
    expect(crash.notes).toEqual(['LOCATION POSSIBLY FURTHER NTH AT PT WAKEFIELD RD BRIDGE']);
    expect(eba.notes).toEqual([]);
  });

  it('keeps an incident together when a corrected address moves its grid square', () => {
    const t = parseAdelaideTime('12-12-26 16:25:06')!;
    const merged = mergePages([
      { time: t, source: 'MFS Murray Bridge', text: 'MFS: *CFSRES INC0130 12/12/26 16:24 RESPOND STRUCTURE FIRE, ALARM LEVEL: 1, :RECYCLING DEPOT THOMAS ST MURRAY BRIDGE,MAP:ADL 349 N8,TG 1, == SMOKE :MBR34 :' },
      { time: t + 600_000, source: 'MFS Murray Bridge', text: 'MFS: *CFSRES INC0130 12/12/26 16:34 RESPOND STRUCTURE FIRE, ALARM LEVEL: 2, : RECYCLING CENTRE 55 THOMAS ST MURRAY BRIDGE,MAP:ADL 349 N7,TG 1, == SMOKE :MBR34 :' },
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ level: 2, location: 'RECYCLING CENTRE 55 THOMAS ST MURRAY BRIDGE' });
  });

  it('merges SAAS pages for the same job', () => {
    expect(byId('saas-D01228').sources).toEqual(['SAAS H711', 'SAAS Modbury']);
  });

  it('treats pages outside the Adelaide directory as country', () => {
    expect(byId('fire-159-12/12/26').adelaide).toBe(false); // MAP:MLR
    expect(byId('fire-100-12/12/26').adelaide).toBe(false); // ADL page 349
  });

  it('shows a follow-up whose incident has aged out as info', () => {
    const orphan: RawPage = { time: 1, source: 'CFS X', text: 'MFS: ADDITIONAL INFO FOR INC99 - HYDRANT OUT' };
    expect(mergePages([orphan])).toMatchObject([{ kind: 'info', title: 'INC99: HYDRANT OUT' }]);
  });
});

describe('filtering and sorting', () => {
  it('shows only fire incidents by default, and only Adelaide ones when asked', () => {
    const fire = filterItems(items, { adelaideOnly: false, kinds: new Set(['fire']) });
    expect(fire.map((it) => it.id).sort()).toEqual(['fire-100-12/12/26', 'fire-119-12/12/26', 'fire-127-12/12/26', 'fire-159-12/12/26', 'fire-164-12/12/26', 'fire-165-12/12/26']);
    const adl = filterItems(items, { adelaideOnly: true, kinds: ALL });
    expect(adl.map((it) => it.id).sort()).toEqual(['fire-127-12/12/26', 'fire-164-12/12/26', 'fire-165-12/12/26', 'saas-D01228', 'ses-S23-12/12/26']);
  });

  it('sorts biggest first', () => {
    const sorted = sortItems(items, 'level').map((it) => it.id);
    expect(sorted.slice(0, 3)).toEqual(['fire-127-12/12/26', 'fire-119-12/12/26', 'fire-100-12/12/26']);
    // Level 1 fires before SES and SAAS, SAAS by priority, info last.
    expect(sorted.indexOf('fire-165-12/12/26')).toBeLessThan(sorted.indexOf('ses-S23-12/12/26'));
    expect(sorted.indexOf('ses-S23-12/12/26')).toBeLessThan(sorted.indexOf('saas-D01228'));
    expect(sorted.indexOf('saas-D01228')).toBeLessThan(sorted.indexOf('saas-D01231'));
    expect(items.find((it) => it.id === sorted.at(-1))!.kind).toBe('info');
  });

  it('sorts latest first', () => {
    const sorted = sortItems(items, 'latest');
    expect(sorted[0]!.id).toBe('saas-D01231');
    for (let i = 1; i < sorted.length; i++) expect(sorted[i - 1]!.time).toBeGreaterThanOrEqual(sorted[i]!.time);
  });
});

describe('vehicles', () => {
  it('keeps appliances and drops officers, desks and stray words', () => {
    for (const code of ['SAL321', 'SLSB34P_R', 'HOOKLIFT02', 'ATHLPUMP_R', 'MURRPUMP', 'BDLG_BW11', 'EAS20_15', 'BIRD24']) {
      expect(isVehicle(code), code).toBe(true);
    }
    for (const code of ['AC_HAATAIN', 'CD_CASTLE', 'R3_BYRNE', 'SDO_MCNE4', 'AIRDESK5', 'PAGG_LOGS2', 'R6_AIR', 'SWNG_DO', 'R5_HOLD_08', 'REGCMD_ALL', 'SMGMTGRP', 'ENTRANCE', 'GATE', '417', '100M']) {
      expect(isVehicle(code), code).toBe(false);
    }
  });

  it('lists only the vehicles on an incident', () => {
    expect(byId('fire-119-12/12/26').vehicles).toEqual(['YEEL44', 'CMMN34']);
  });
});

describe('aircraft', () => {
  it('names aircraft from their callsigns', () => {
    expect(parseAircraft('BOMBERS 580 581 HLTK516 FB506')).toEqual(['Bomber 580', 'Bomber 581', 'Helitak 516', 'Firebird 506']);
    expect(parseAircraft('BOMBERS 592 593 BD500 FS555')).toEqual(['Bomber 592', 'Bomber 593', 'Birddog 500', 'Firescan 555']);
    expect(parseAircraft('BOMBER 592')).toEqual(['Bomber 592']);
  });

  it('classifies dispatch pages and finds the place', () => {
    expect(classify(pages[17]!.text)).toMatchObject({ kind: 'aircraft', task: 'GRASS FIRE YEELANNA', place: 'YEELANNA' });
    expect(classify('CFS: *CFSRES FS555 RESPOND RECON FLIGHT NATURI AS PER SARC DETAILS. AIROPS GRN 222')).toMatchObject({
      kind: 'aircraft',
      aircraft: ['Firescan 555'],
      task: 'RECON FLIGHT NATURI',
      place: 'NATURI',
    });
  });

  it('attaches aircraft and their release to the fire they were sent to', () => {
    const fire = byId('fire-119-12/12/26');
    expect(fire.aircraft).toEqual(['Bomber 580', 'Bomber 581', 'Bomber 582', 'Firebird 506', 'Firebird 512', 'Helitak 516']);
    expect(fire.notes).toEqual(['All aircraft released, 18 drops total']);
    expect(items.filter((it) => it.kind === 'air' && it.title.includes('YEELANNA'))).toHaveLength(0);
  });

  it('shows aircraft for a fire that is not in the list, and air ops notices, as their own rows', () => {
    const air = items.filter((it) => it.kind === 'air');
    expect(air.map((it) => it.title).sort()).toEqual(['GRASS FIRE SANDY CREEK/COCKATOO VALLEY', 'SRZ PLEASE RELOCATE TO CLAREMONT AIRBASE']);
    expect(air.find((it) => it.title.startsWith('GRASS'))!.aircraft).toEqual(['Bomber 590', 'Bomber 591', 'Helitak 513', 'Firebird 501', 'Firebird 502']);
  });
});

describe('aircraft in unit lists', () => {
  it('moves aircraft codes out of the vehicles', () => {
    const c = classify(
      'MFS: *CFSRES INC0112 11/12/26 16:20 RESPOND GRASS FIRE, ALARM LEVEL: 3, SOUTH EAST OF DOCKING RD/BALMORAL RD SANDY CREEK,MAP:ADL 13 K3,TG 102, == GRASS FIRE :CONC14 LYND34 BMBR590 FBRD501 HLTK513 PAGGC2 :',
    );
    expect(c).toMatchObject({ vehicles: ['CONC14', 'LYND34', 'PAGGC2'], aircraft: ['Bomber 590', 'Firebird 501', 'Helitak 513'] });
  });

  it('matches a release that shortens the suburb name', () => {
    const t = parseAdelaideTime('11-12-26 16:30:00')!;
    const merged = mergePages([
      { time: t, source: 'CFS Kongorong Response', text: 'MFS: *CFSRES INC0115 11/12/26 16:30 RESPOND GRASS FIRE, ALARM LEVEL: 1, APPROX. 1KM FROM TOWNSHIP COASTAL RD BLACKFELLOWS CAVES,MAP:SE 1 A1,TG 1, == GRASS :KONG34 :' },
      { time: t + 3_600_000, source: 'CFS STC Info', text: 'CFS: AIR OPS INFO: ALL AIRCRAFT RELEASED FROM BLACKFELLOWS INCIDENT (F2612110115) 8 DROPS TOTAL - SARC DAVIS' },
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.notes).toEqual(['All aircraft released, 8 drops total']);
  });
});

describe('CFS incidents feed', () => {
  // Real entries from cfs_current_incidents.json (12 Dec 2026), trimmed.
  const FEED = [
    {
      id: 'F2612120127',
      agency: 'MFS',
      location: { name: 'WINGFIELD' },
      incident: { type: 'STRUCTURE FIRE', status: 'Going', level: 'L1' },
      resources: { ground: 4, aircraft: 0 },
      messages: [],
    },
    {
      id: 'F2612120084',
      location: { name: 'YORKETOWN' },
      incident: { status: 'Contained' },
      resources: { ground: '15', aircraft: 2 },
      messages: [
        { title: 'WEAVERS, YORKETOWN', is_warning: false },
        { title: 'Advice - Yorketown', is_warning: true },
      ],
    },
    { id: 'F2612110164', location: { name: 'EBA' }, incident: { status: 'Going' }, resources: { ground: 6, aircraft: 0 } },
    { id: 'nonsense', location: { name: 'X' }, incident: { status: 'Going' } },
    { id: 'F2612120001' },
  ];
  const feed = parseIncidents(FEED);
  const t = parseAdelaideTime('12-12-26 18:00:00')!;
  const merged = mergePages([
    { time: t, source: 'MFS Salisbury 329', text: pages[9]!.text }, // INC0127 Wingfield
    { time: t, source: 'CFS Eba Response', text: EBA },
    { time: t, source: 'MFS Salisbury 321', text: pages[4]!.text }, // INC0164 Waterloo Corner
  ]);
  const find = (location: string) => findIncident(feed, merged.find((it) => it.location.endsWith(location))!);

  it('reads incident numbers, suburbs, status, resources and warnings', () => {
    expect(feed.map((f) => [f.inc, f.suburb])).toEqual([['127', 'WINGFIELD'], ['84', 'YORKETOWN'], ['164', 'EBA']]);
    expect(feed[1]!.status).toEqual({ status: 'Contained', ground: 15, aircraft: 2, warnings: ['Advice - Yorketown'] });
  });

  it('matches on incident number and suburb, whatever the date', () => {
    expect(find('WINGFIELD')).toEqual({ status: 'Going', ground: 4, aircraft: 0, warnings: [] });
    // Re-paged today, but reported yesterday.
    expect(find('THIELE HWY EBA')?.status).toBe('Going');
    // Same number as the Eba fire, different suburb.
    expect(find('WATERLOO CORNER')).toBeNull();
  });

  it('counts Going and Contained with resources on scene as still active', () => {
    expect(isActive(feed[0]!.status)).toBe(true);
    expect(isActive(feed[1]!.status)).toBe(true);
    // Left Going after the last crew went home.
    expect(isActive({ status: 'Going', ground: 0, aircraft: 0, warnings: [] })).toBe(false);
    expect(isActive({ status: 'Going', ground: 0, aircraft: 1, warnings: [] })).toBe(true);
    expect(isActive({ status: 'Controlled', ground: 0, aircraft: 0, warnings: [] })).toBe(false);
    expect(isActive({ status: 'Safe', ground: 0, aircraft: 0, warnings: [] })).toBe(false);
  });

  it('ignores anything that is not a list', () => {
    expect(parseIncidents({ error: 'unavailable' })).toEqual([]);
  });
});
