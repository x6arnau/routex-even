// Writes the synthetic Plaça d'Espanya → Sagrada Família scenario (product-spec §7):
//   tests/fixtures/expected/plan/espanya-sagrada.json (+ .meta.json, synthetic: true)
//   tests/fixtures/expected/stations/<station>.exits.json / .transfers.json (+ .meta.json)
//   tests/fixtures/scenarios/espanya-sagrada.json
//   tests/fixtures/traces/espanya-walk.json (mock GPS trace of the first walk)
// Names are real; coordinates are real-ish (±50 m); station ids, realtime codes, times, entrances
// and exits are illustrative until slice 3 records real TMB data. Run: npx tsx scripts/make-synthetic-journey.ts
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { encodePolyline } from '../shared/polyline';
import type {
  ExitsResponse,
  IntermediateStop,
  Itinerary,
  LatLon,
  Leg,
  Maneuver,
  Place,
  PlanResponse,
  StationExit,
  StationId,
  StopRef,
  TransferInfo,
  TransfersResponse,
  TurnDirection,
} from '../shared/types';
import { signedUnit, unit } from '../src/dev/prng';

const ROOT = path.resolve(import.meta.dirname, '..', 'tests', 'fixtures');
const ID = 'espanya-sagrada';
const CAPTURED = '2026-12-04T18:05:00+01:00';
const T0 = Date.parse(CAPTURED);
const WALK_MPS = 1.3;

const at = (hh: number, mm: number, ss = 0) => Date.UTC(2026, 11, 4, hh - 1, mm, ss);
const ll = (lat: number, lon: number): LatLon => ({ lat, lon });

function haversine(a: LatLon, b: LatLon): number {
  const R = 6_371_000;
  const r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r;
  const dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function pathLength(points: LatLon[]): number {
  let d = 0;
  for (let i = 1; i < points.length; i++) d += haversine(points[i - 1], points[i]);
  return Math.round(d);
}

function hex12(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (const ch of text) {
    h1 = Math.imul(h1 ^ ch.charCodeAt(0), 16777619) >>> 0;
    h2 = Math.imul(h2 ^ ch.charCodeAt(0), 2246822519) >>> 0;
  }
  return (h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0')).slice(0, 12);
}

// ─────────────────────────── Stations ───────────────────────────

interface StationDef {
  id: StationId;
  name: string;
  location: LatLon;
}

const S = {
  espanya: { id: 'TMB:ESPANYA', name: 'Espanya', location: ll(41.375, 2.149) },
  pobleSec: { id: 'TMB:POBLE_SEC', name: 'Poble Sec', location: ll(41.3747, 2.1584) },
  parallel: { id: 'TMB:PARALLEL', name: 'Paral·lel', location: ll(41.3752, 2.1683) },
  drassanes: { id: 'TMB:DRASSANES', name: 'Drassanes', location: ll(41.3767, 2.1757) },
  liceu: { id: 'TMB:LICEU', name: 'Liceu', location: ll(41.3807, 2.1735) },
  catalunya: { id: 'TMB:CATALUNYA', name: 'Catalunya', location: ll(41.3868, 2.1701) },
  pgGracia: { id: 'TMB:PASSEIG_DE_GRACIA', name: 'Passeig de Gràcia', location: ll(41.3917, 2.165) },
  diagonal: { id: 'TMB:DIAGONAL', name: 'Diagonal', location: ll(41.3963, 2.1601) },
  diagonalL5: { id: 'TMB:DIAGONAL', name: 'Diagonal', location: ll(41.3958, 2.1614) },
  verdaguer: { id: 'TMB:VERDAGUER', name: 'Verdaguer', location: ll(41.3995, 2.1677) },
  sagrada: { id: 'TMB:SAGRADA_FAMILIA', name: 'Sagrada Família', location: ll(41.4048, 2.1756) },
  tetuan: { id: 'TMB:TETUAN', name: 'Tetuan', location: ll(41.3948, 2.1755) },
  monumental: { id: 'TMB:MONUMENTAL', name: 'Monumental', location: ll(41.3996, 2.1798) },
  rocafort: { id: 'TMB:ROCAFORT', name: 'Rocafort', location: ll(41.3786, 2.1543) },
  urgell: { id: 'TMB:URGELL', name: 'Urgell', location: ll(41.3824, 2.1593) },
  universitat: { id: 'TMB:UNIVERSITAT', name: 'Universitat', location: ll(41.3857, 2.1636) },
} satisfies Record<string, StationDef>;

function stop(def: StationDef, realtimeId?: string): StopRef {
  return { name: def.name, location: def.location, stationId: def.id, ...(realtimeId ? { realtimeId } : {}) };
}

// ─────────────────────────── Leg builders ───────────────────────────

interface WalkStepDef {
  /** Index into the points. */
  i: number;
  type: Maneuver['type'];
  direction?: TurnDirection;
  street?: string;
  instruction?: string;
}

function walkLeg(points: LatLon[], steps: WalkStepDef[], from: StopRef, to: StopRef, start: number, extraS = 0): Leg {
  const distanceM = pathLength(points);
  const cumAt = (i: number) => pathLength(points.slice(0, i + 1));
  const maneuvers: Maneuver[] = steps.map((s, k) => {
    const next = steps[k + 1];
    return {
      type: s.type,
      ...(s.direction ? { direction: s.direction } : {}),
      distanceM: next ? cumAt(next.i) - cumAt(s.i) : 0,
      ...(s.street ? { street: s.street } : {}),
      ...(s.instruction ? { instruction: s.instruction } : {}),
      location: points[s.i],
      geometryIndex: s.i,
    };
  });
  return {
    mode: 'WALK',
    from,
    to,
    start,
    end: start + Math.round(distanceM / WALK_MPS + extraS) * 1000,
    distanceM,
    geometry: encodePolyline(points),
    steps: maneuvers,
  };
}

function subwayLeg(line: string, headsign: string, stations: Array<[StationDef, string | undefined]>, start: number, offsetsS: number[]): Leg {
  const points = stations.map(([s]) => s.location);
  const [first] = stations;
  const last = stations[stations.length - 1];
  const intermediateStops: IntermediateStop[] = stations.slice(1, -1).map(([s], k) => ({ ...stop(s), at: start + offsetsS[k + 1] * 1000 }));
  return {
    mode: 'SUBWAY',
    from: stop(first[0], first[1]),
    to: stop(last[0], last[1]),
    start,
    end: start + offsetsS[offsetsS.length - 1] * 1000,
    distanceM: pathLength(points),
    geometry: encodePolyline(points),
    line,
    headsign,
    agency: 'TMB',
    intermediateStops,
  };
}

function itinerary(legs: Leg[], summary: string): Itinerary {
  const departure = legs[0].start;
  const arrival = legs[legs.length - 1].end;
  const walkDistanceM = legs.filter((l) => l.mode === 'WALK').reduce((s, l) => s + l.distanceM, 0);
  const subways = legs.filter((l) => l.mode === 'SUBWAY').length;
  const id = `it_${hex12(JSON.stringify(legs.map((l) => [l.mode, l.line ?? '', l.start, l.end, l.geometry])))}`;
  return { id, departure, arrival, durationS: Math.round((arrival - departure) / 1000), walkDistanceM, transfers: Math.max(0, subways - 1), legs, summary, planner: 'tmb-planner' };
}

// ─────────────────────────── The trip ───────────────────────────

const ORIGIN: Place = {
  id: 'current',
  name: "Hotel Plaça d'Espanya",
  label: "Hotel Plaça d'Espanya, Barcelona",
  location: ll(41.3778, 2.1458),
  kind: 'current',
  source: 'user',
};

const BASILICA = ll(41.4036, 2.1744);
const DESTINATION: Place = {
  id: 'photon:W15000000',
  name: 'Basílica de la Sagrada Família',
  label: 'Basílica de la Sagrada Família, Barcelona',
  location: BASILICA,
  municipality: 'Barcelona',
  kind: 'poi',
  category: 'amenity=place_of_worship',
  source: 'photon',
};

const ENTRANCE_ESPANYA = ll(41.3751, 2.1497);
const EXIT_PROVENCA = ll(41.4041, 2.1762);

// Leg 0: hotel → Espanya L3 entrance (≈ 540 m, so S4 shows before S6 at 300 m).
const walk0Points = [ORIGIN.location, ll(41.3758, 2.1481), ll(41.3762, 2.1494), ENTRANCE_ESPANYA];
const leg0 = walkLeg(
  walk0Points,
  [
    { i: 0, type: 'depart', street: 'Carrer de Tarragona' },
    { i: 1, type: 'turn', direction: 'left', street: "Plaça d'Espanya" },
    { i: 2, type: 'turn', direction: 'right', street: 'Gran Via de les Corts Catalanes' },
    { i: 3, type: 'enter_station', street: "Pl. d'Espanya" },
  ],
  { name: '', location: ORIGIN.location },
  stop(S.espanya, '322'),
  at(18, 5),
);

// Leg 1: L3 Espanya → Diagonal (7 stops).
const leg1 = subwayLeg(
  'L3',
  'Trinitat Nova',
  [
    [S.espanya, '322'],
    [S.pobleSec, undefined],
    [S.parallel, undefined],
    [S.drassanes, undefined],
    [S.liceu, undefined],
    [S.catalunya, undefined],
    [S.pgGracia, undefined],
    [S.diagonal, '328'],
  ],
  at(18, 15),
  [0, 95, 190, 280, 370, 470, 565, 660],
);

// Leg 2: in-station transfer L3 → L5 at Diagonal (TRANSFER_STATION in the planner's steps).
const leg2 = walkLeg(
  [S.diagonal.location, ll(41.3961, 2.1607), S.diagonalL5.location],
  [
    { i: 0, type: 'depart', instruction: 'TRANSFER_STATION · Diagonal L3 → L5' },
    { i: 1, type: 'stairs', instruction: 'Stairs down to L5' },
    { i: 2, type: 'arrive', instruction: "Platform L5 → Vall d'Hebron" },
  ],
  stop(S.diagonal, '328'),
  stop(S.diagonalL5, '526'),
  leg1.end,
  60,
);

// Leg 3: L5 Diagonal → Sagrada Família (2 stops).
const leg3 = subwayLeg(
  'L5',
  "Vall d'Hebron",
  [
    [S.diagonalL5, '526'],
    [S.verdaguer, undefined],
    [S.sagrada, '530'],
  ],
  at(18, 30),
  [0, 110, 220],
);

// Leg 4: exit Provença (lift) → the Basílica.
const leg4 = walkLeg(
  [EXIT_PROVENCA, ll(41.4033, 2.1752), BASILICA],
  [
    { i: 0, type: 'depart', street: 'Carrer de la Marina' },
    { i: 1, type: 'turn', direction: 'right', street: 'Carrer de Provença' },
    { i: 2, type: 'arrive' },
  ],
  { ...stop(S.sagrada, '530'), location: EXIT_PROVENCA },
  { name: '', location: BASILICA },
  leg3.end,
  60,
);

const option1 = itinerary([leg0, leg1, leg2, leg3, leg4], 'L3 » L5');

// Option 2: L3 to Passeig de Gràcia, change to L2.
const o2walk0 = { ...leg0 };
const o2l3 = subwayLeg('L3', 'Trinitat Nova', [[S.espanya, '322'], [S.pobleSec, undefined], [S.parallel, undefined], [S.drassanes, undefined], [S.liceu, undefined], [S.catalunya, undefined], [S.pgGracia, '327']], at(18, 15), [0, 95, 190, 280, 370, 470, 565]);
const o2xfer = walkLeg([S.pgGracia.location, ll(41.3921, 2.1655)], [{ i: 0, type: 'depart', instruction: 'TRANSFER_STATION · Passeig de Gràcia L3 → L2' }, { i: 1, type: 'arrive' }], stop(S.pgGracia, '327'), stop({ ...S.pgGracia, location: ll(41.3921, 2.1655) }, '217'), o2l3.end, 150);
const o2l2 = subwayLeg('L2', 'Badalona Pompeu Fabra', [[{ ...S.pgGracia, location: ll(41.3921, 2.1655) }, '217'], [S.tetuan, undefined], [S.monumental, undefined], [S.sagrada, '221']], at(18, 31), [0, 100, 200, 300]);
const o2walk = walkLeg([ll(41.4043, 2.1752), BASILICA], [{ i: 0, type: 'depart', street: 'Carrer de Sardenya' }, { i: 1, type: 'arrive' }], stop(S.sagrada, '221'), { name: '', location: BASILICA }, o2l2.end, 60);
const option2 = itinerary([o2walk0, o2l3, o2xfer, o2l2, o2walk], 'L3 » L2');

// Option 3: L1 to Universitat, change to L2.
const entranceL1 = ll(41.3756, 2.1478);
const o3walk0 = walkLeg([ORIGIN.location, ll(41.3765, 2.1468), entranceL1], [{ i: 0, type: 'depart', street: 'Carrer de Tarragona' }, { i: 1, type: 'turn', direction: 'right', street: 'Carrer de la Creu Coberta' }, { i: 2, type: 'enter_station', street: 'Creu Coberta' }], { name: '', location: ORIGIN.location }, stop({ ...S.espanya, location: entranceL1 }, '126'), at(18, 5));
const o3l1 = subwayLeg('L1', 'Fondo', [[{ ...S.espanya, location: entranceL1 }, '126'], [S.rocafort, undefined], [S.urgell, undefined], [S.universitat, '129']], at(18, 14), [0, 100, 190, 280]);
const o3xfer = walkLeg([S.universitat.location, ll(41.386, 2.1641)], [{ i: 0, type: 'depart', instruction: 'TRANSFER_STATION · Universitat L1 → L2' }, { i: 1, type: 'arrive' }], stop(S.universitat, '129'), stop({ ...S.universitat, location: ll(41.386, 2.1641) }, '215'), o3l1.end, 180);
const o3l2 = subwayLeg('L2', 'Badalona Pompeu Fabra', [[{ ...S.universitat, location: ll(41.386, 2.1641) }, '215'], [{ ...S.pgGracia, location: ll(41.3921, 2.1655) }, undefined], [S.tetuan, undefined], [S.monumental, undefined], [S.sagrada, '221']], at(18, 29), [0, 130, 240, 350, 460]);
const o3walk = walkLeg([ll(41.4043, 2.1752), BASILICA], [{ i: 0, type: 'depart', street: 'Carrer de Sardenya' }, { i: 1, type: 'arrive' }], stop(S.sagrada, '221'), { name: '', location: BASILICA }, o3l2.end, 60);
const option3 = itinerary([o3walk0, o3l1, o3xfer, o3l2, o3walk], 'L1 » L2');

const plan: PlanResponse = { data: [option1, option2, option3], source: 'tmb-planner', fetchedAt: T0 };

// ─────────────────────────── Station data ───────────────────────────

function exit(station: StationDef, code: string, name: string, location: LatLon, kind: StationExit['kind'], accessible?: boolean): StationExit {
  return { id: `${station.id}:${code}`, stationId: station.id, name, location, kind, ...(accessible ? { accessible: true } : {}), source: 'TMB' };
}

const exits: Record<string, StationExit[]> = {
  [S.espanya.id]: [
    exit(S.espanya, '1', "Pl. d'Espanya", ENTRANCE_ESPANYA, 'stairs'),
    exit(S.espanya, '2', 'Reina Maria Cristina', ll(41.3744, 2.1487), 'escalator', true),
    exit(S.espanya, '3', 'Creu Coberta', ll(41.3756, 2.1478), 'stairs'),
  ],
  [S.diagonal.id]: [
    exit(S.diagonal, '1', 'Rambla de Catalunya', ll(41.3957, 2.16), 'stairs'),
    exit(S.diagonal, '2', 'Pg. de Gràcia', ll(41.3966, 2.1612), 'escalator', true),
  ],
  [S.sagrada.id]: [
    exit(S.sagrada, '1', 'Provença', EXIT_PROVENCA, 'elevator', true),
    exit(S.sagrada, '2', 'Marina', ll(41.405, 2.1765), 'escalator'),
    exit(S.sagrada, '3', 'Sardenya', ll(41.4044, 2.1733), 'stairs'),
  ],
};

const transfers: Record<string, TransferInfo[]> = {
  [S.espanya.id]: [],
  [S.diagonal.id]: [
    {
      stationId: S.diagonal.id,
      fromLine: 'L3',
      toLine: 'L5',
      toStationId: S.diagonal.id,
      minTransferS: 180,
      walkDistanceM: leg2.distanceM,
      hint: { es: 'Sigue L5 · baja escaleras', en: 'Follow L5 · stairs down' },
      source: 'curated',
    },
  ],
  [S.sagrada.id]: [],
};

// ─────────────────────────── Trace (first walk at 1.4 m/s) ───────────────────────────

function traceOf(points: LatLon[], seed: number) {
  const segs: Array<{ a: LatLon; b: LatLon; len: number; start: number }> = [];
  let acc = 0;
  for (let i = 1; i < points.length; i++) {
    const len = haversine(points[i - 1], points[i]);
    segs.push({ a: points[i - 1], b: points[i], len, start: acc });
    acc += len;
  }
  const fixes = [];
  for (let t = 0; t * 1.4 <= acc + 1.4; t++) {
    const d = Math.min(acc, t * 1.4);
    const seg = segs.find((s) => d <= s.start + s.len) ?? segs[segs.length - 1];
    const f = seg.len ? (d - seg.start) / seg.len : 0;
    const lat = seg.a.lat + (seg.b.lat - seg.a.lat) * f + (signedUnit(seed, t, 1) * 4) / 111_320;
    const lon = seg.a.lon + (seg.b.lon - seg.a.lon) * f + (signedUnit(seed, t, 2) * 4) / 83_500;
    fixes.push({ t, lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lon * 1e6) / 1e6, acc: Math.round(8 + unit(seed, t, 3) * 7), speed: 1.4 });
  }
  return { meta: { id: 'espanya-walk', synthetic: true }, fixes };
}

// ─────────────────────────── Scenario ───────────────────────────

const scenario = {
  meta: { id: ID, synthetic: true, source: 'product-spec §7 walkthrough' },
  start: CAPTURED,
  origin: { name: ORIGIN.name, location: ORIGIN.location },
  destination: DESTINATION,
  plan: ID,
  stations: Object.keys(exits),
  seed: {
    places: {
      home: { id: 'saved:home', name: 'Home', label: 'Home', location: ll(41.4036, 2.1565), kind: 'saved', source: 'user' } satisfies Place,
      work: { id: 'saved:work', name: 'Work', label: 'Work', location: ll(41.4034, 2.1946), kind: 'saved', source: 'user' } satisfies Place,
      favourites: [] as Place[],
    },
    recents: [DESTINATION],
  },
};

// ─────────────────────────── Write ───────────────────────────

function write(rel: string, value: unknown): void {
  const file = path.join(ROOT, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
  console.log(`wrote tests/fixtures/${rel.replace(/\\/g, '/')}`);
}

const meta = (provider: string) => ({ capturedAt: CAPTURED, provider, synthetic: true, generator: 'scripts/make-synthetic-journey.ts' });
const stationFile = (id: string) => id.replace(':', '-');

write(`expected/plan/${ID}.json`, plan);
write(`expected/plan/${ID}.meta.json`, meta('tmb-planner'));
for (const id of Object.keys(exits)) {
  const ex: ExitsResponse = { data: exits[id], source: 'tmb-transit', fetchedAt: T0 };
  const tr: TransfersResponse = { data: transfers[id] ?? [], source: 'curated', fetchedAt: T0 };
  write(`expected/stations/${stationFile(id)}.exits.json`, ex);
  write(`expected/stations/${stationFile(id)}.transfers.json`, tr);
  write(`expected/stations/${stationFile(id)}.meta.json`, meta('tmb-transit'));
}
write(`scenarios/${ID}.json`, scenario);
write('traces/espanya-walk.json', traceOf(walk0Points, 7));
console.log(`option 1: ${option1.id} ${Math.round(option1.durationS / 60)} min, walk ${option1.walkDistanceM} m, leg0 ${leg0.distanceM} m`);
