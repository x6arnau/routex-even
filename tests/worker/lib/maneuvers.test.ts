import { describe, expect, it } from 'vitest';
import { classifyTurn, cleanStreetName, normalizeManeuvers, otpStepsToManeuvers, type OtpStep } from '../../../shared/maneuvers';
import type { LatLon, Maneuver } from '../../../shared/types';

/** A straight east-west street (~8.3 m per 1e-4° of longitude at 41.4°N), then north. */
function lPath(): LatLon[] {
  const pts: LatLon[] = [];
  for (let i = 0; i <= 20; i++) pts.push({ lat: 41.4, lon: 2.17 + i * 1e-4 }); // ~170 m east
  for (let i = 1; i <= 20; i++) pts.push({ lat: 41.4 + i * 1e-4, lon: 2.172 }); // ~220 m north
  return pts;
}

const step = (relativeDirection: string, streetName: string, distance: number, at: LatLon, bogusName = false): OtpStep => ({
  relativeDirection,
  streetName,
  distance,
  lat: at.lat,
  lon: at.lon,
  bogusName,
});

describe('OTP relativeDirection mapping (api-contract §4.4)', () => {
  const geometry = lPath();
  const end = geometry[geometry.length - 1];
  it.each([
    ['DEPART', { type: 'depart' }],
    ['LEFT', { type: 'turn', direction: 'left' }],
    ['RIGHT', { type: 'turn', direction: 'right' }],
    ['SLIGHTLY_LEFT', { type: 'turn', direction: 'slight_left' }],
    ['SLIGHTLY_RIGHT', { type: 'turn', direction: 'slight_right' }],
    ['HARD_LEFT', { type: 'turn', direction: 'sharp_left' }],
    ['HARD_RIGHT', { type: 'turn', direction: 'sharp_right' }],
    ['UTURN_LEFT', { type: 'turn', direction: 'uturn' }],
    ['UTURN_RIGHT', { type: 'turn', direction: 'uturn' }],
    ['ELEVATOR', { type: 'elevator' }],
    ['ENTER_STATION', { type: 'enter_station' }],
    ['EXIT_STATION', { type: 'exit_station' }],
  ])('%s → %o', (rel, expected) => {
    const out = otpStepsToManeuvers([step('DEPART', 'Carrer A', 100, geometry[0]), step(rel, 'Carrer B', 100, geometry[12])], { geometry, end })!;
    expect(out[1]).toMatchObject(expected);
  });

  it('maps unknown values to continue', () => {
    const out = otpStepsToManeuvers([step('DEPART', 'Carrer A', 100, geometry[0]), step('SOMETHING_NEW', 'Carrer B', 100, geometry[12])], { geometry, end })!;
    expect(out[1].type).toBe('continue');
  });

  it('appends arrive at the leg end, but not after enter_station', () => {
    const a = otpStepsToManeuvers([step('DEPART', 'Carrer A', 170, geometry[0]), step('LEFT', 'Carrer B', 220, geometry[20])], { geometry, end })!;
    expect(a.map((m) => m.type)).toEqual(['depart', 'turn', 'arrive']);
    expect(a[2]).toMatchObject({ distanceM: 0, location: end, geometryIndex: geometry.length - 1 });
    const b = otpStepsToManeuvers([step('DEPART', 'Carrer A', 170, geometry[0]), step('ENTER_STATION', 'Mallorca - Marina', 20, geometry[20])], { geometry, end })!;
    expect(b.map((m) => m.type)).toEqual(['depart', 'enter_station']);
    expect(b[1].street).toBe('Mallorca - Marina');
  });

  it('returns undefined without steps (client then calls /walk)', () => {
    expect(otpStepsToManeuvers(undefined, { geometry, end })).toBeUndefined();
    expect(otpStepsToManeuvers([], { geometry, end })).toBeUndefined();
  });

  it('assigns monotonic geometry indices', () => {
    const out = otpStepsToManeuvers([step('DEPART', 'Carrer A', 170, geometry[0]), step('LEFT', 'Carrer B', 220, geometry[20])], { geometry, end })!;
    expect(out.map((m) => m.geometryIndex)).toEqual([0, 20, 40]);
  });
});

describe('street names', () => {
  it('never invents a street for bogus or generic names', () => {
    expect(cleanStreetName('Carrer Sense Nom', true)).toBeUndefined();
    expect(cleanStreetName('Carrer Sense Nom')).toBeUndefined();
    expect(cleanStreetName('Carrer de la Marina', true)).toBeUndefined();
    for (const n of ['-1', 'open area', 'default level', 'Platforms 1-3', 'Vies 1-2', 'path', '']) expect(cleanStreetName(n)).toBeUndefined();
    expect(cleanStreetName('Carrer de Mallorca')).toBe('Carrer de Mallorca');
    expect(cleanStreetName('Via Augusta')).toBe('Via Augusta');
  });

  it('turns "Ascensor - <exit>" into an elevator maneuver', () => {
    const geometry = lPath();
    const out = otpStepsToManeuvers(
      [step('EXIT_STATION', 'Mallorca - Marina', 36, geometry[0]), step('RIGHT', 'Ascensor - Mallorca - Marina', 8, geometry[4], true), step('RIGHT', 'Carrer de la Marina', 150, geometry[20])],
      { geometry, end: geometry[40] },
    )!;
    expect(out.map((m) => m.type)).toEqual(['exit_station', 'elevator', 'turn', 'arrive']);
    expect(out[1].street).toBeUndefined();
  });

  it('keeps a bogus-named turn as direction + distance only', () => {
    const geometry = lPath();
    const out = otpStepsToManeuvers([step('DEPART', 'Carrer Sense Nom', 170, geometry[0], true), step('LEFT', 'Carrer Sense Nom', 220, geometry[20], true)], { geometry, end: geometry[40] })!;
    expect(out[0]).toMatchObject({ type: 'depart' });
    expect(out[0].street).toBeUndefined();
    expect(out[1]).toMatchObject({ type: 'turn', direction: 'left' });
    expect(out[1].street).toBeUndefined();
    expect(JSON.stringify(out)).not.toContain('Sense Nom');
  });
});

describe('TRANSFER_STATION', () => {
  const geometry = lPath();
  it('is folded into the previous maneuver as instruction text', () => {
    const out = otpStepsToManeuvers([step('DEPART', 'Carrer A', 60, geometry[0]), step('ENTER_STATION', 'Ronda Universitat', 50, geometry[7]), step('TRANSFER_STATION', 'L1 - L3', 159, geometry[13])], {
      geometry,
      end: geometry[40],
    })!;
    expect(out.map((m) => m.type)).toEqual(['depart', 'enter_station']);
    expect(out[1]).toMatchObject({ street: 'Ronda Universitat', instruction: 'L1 - L3', distanceM: 209 });
  });

  it('leads the leg as a continue when it is the first step', () => {
    const out = otpStepsToManeuvers([step('TRANSFER_STATION', 'L5 - L2', 125, geometry[0]), step('EXIT_STATION', 'Mallorca - Marina', 36, geometry[15])], { geometry, end: geometry[40] })!;
    expect(out[0]).toMatchObject({ type: 'continue', direction: 'straight', instruction: 'L5 - L2', distanceM: 125 });
    expect(out[0].street).toBeUndefined();
  });
});

describe('normalization (navigation-engine §5.2)', () => {
  const geometry = lPath();
  const m = (type: Maneuver['type'], i: number, distanceM: number, extra: Partial<Maneuver> = {}): Maneuver => ({ type, distanceM, location: geometry[i], geometryIndex: i, ...extra });

  it('drops a no-op continue on the same street and keeps its distance', () => {
    const out = normalizeManeuvers([m('depart', 0, 80, { street: 'A' }), m('continue', 10, 90, { direction: 'straight', street: 'A' }), m('turn', 20, 220, { direction: 'left', street: 'B' }), m('arrive', 40, 0)], geometry);
    expect(out.map((x) => x.type)).toEqual(['depart', 'turn', 'arrive']);
    expect(out[0].distanceM).toBe(170);
  });

  it('keeps a continue onto a new street', () => {
    const out = normalizeManeuvers([m('depart', 0, 80, { street: 'A' }), m('continue', 10, 90, { direction: 'straight', street: 'B' }), m('arrive', 20, 0)], geometry);
    expect(out.map((x) => x.type)).toEqual(['depart', 'continue', 'arrive']);
  });

  it('merges a maneuver shorter than 15 m with the next, direction from the net bearing change', () => {
    const out = normalizeManeuvers(
      [m('depart', 0, 160, { street: 'A' }), m('turn', 19, 9, { direction: 'slight_left', street: 'X' }), m('turn', 20, 220, { direction: 'right', street: 'B' }), m('arrive', 40, 0)],
      geometry,
    );
    expect(out).toHaveLength(3);
    expect(out[1]).toMatchObject({ type: 'turn', direction: 'left', street: 'B', distanceM: 229, geometryIndex: 19 });
  });

  it('absorbs tiny turns right before a structural maneuver', () => {
    const out = normalizeManeuvers(
      [m('depart', 0, 150, { street: 'A' }), m('turn', 18, 5, { direction: 'right' }), m('turn', 19, 1, { direction: 'right' }), m('enter_station', 20, 20, { street: 'Door' })],
      geometry,
    );
    expect(out.map((x) => x.type)).toEqual(['depart', 'enter_station']);
    expect(out[0].distanceM).toBe(156);
  });

  it('never drops structural maneuvers and is idempotent', () => {
    const input = [m('depart', 0, 5), m('stairs', 1, 5), m('elevator', 2, 5), m('turn', 3, 5, { direction: 'uturn' }), m('exit_station', 4, 5, { street: 'E' }), m('arrive', 40, 0)];
    const once = normalizeManeuvers(input, geometry);
    expect(once.map((x) => x.type)).toEqual(['depart', 'stairs', 'elevator', 'turn', 'exit_station', 'arrive']);
    expect(normalizeManeuvers(once, geometry)).toEqual(once);
  });

  it('classifies bearing changes (§5.5)', () => {
    expect(classifyTurn(10)).toBeNull();
    expect(classifyTurn(30)).toBe('slight_right');
    expect(classifyTurn(-90)).toBe('left');
    expect(classifyTurn(150)).toBe('sharp_right');
    expect(classifyTurn(-175)).toBe('uturn');
  });
});
