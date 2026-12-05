import { describe, expect, it } from 'vitest';
import { parseDevParams } from '../../../src/dev/params';

describe('dev URL params', () => {
  it('defaults', () => {
    const p = parseDevParams('');
    expect(p.speed).toBe(1);
    expect(p.mockGps).toBeUndefined();
    expect(p.fixtures).toBe('off');
    expect(p.images).toBe('on');
  });

  it('parses the README gallery subset (items=, slice 11)', () => {
    expect(parseDevParams('gallery=1&items=home:default, walk:far,,menu').galleryIds).toEqual(['home:default', 'walk:far', 'menu']);
    expect(parseDevParams('gallery=1&items=').galleryIds).toBeUndefined();
    expect(parseDevParams('gallery=1').galleryIds).toBeUndefined();
  });

  it('parses a full simulator scenario URL', () => {
    const p = parseDevParams('?now=2026-12-04T18:05:00%2B01:00&speed=0&mockGps=route&scenario=espanya-sagrada&lang=es&gpsGap=120-180&fail=plan:UPSTREAM_ERROR&imageHealth=ignore');
    expect(p.now).toBe(Date.parse('2026-12-04T17:05:00Z'));
    expect(p.speed).toBe(0);
    expect(p.mockGps).toBe('route');
    expect(p.fixtures).toBe('client');
    expect(p.lang).toBe('es');
    expect(p.gpsGap).toEqual([120, 180]);
    expect(p.fail).toEqual({ route: 'plan', code: 'UPSTREAM_ERROR' });
    expect(p.imageHealthIgnore).toBe(true);
  });

  it('parses the slice 5 walk options (offroute, offrouteHold, reverse, heading=off)', () => {
    const p = parseDevParams('?mockGps=route&offroute=150&offrouteHold=200&reverse=120&heading=off');
    expect(p).toMatchObject({ offroute: 150, offrouteHold: 200, reverse: 120, headingOff: true });
  });

  it('treats lat/lng as a static mock and other names as traces', () => {
    expect(parseDevParams('?lat=41.38&lng=2.17').mockGps).toBe('static');
    expect(parseDevParams('?mockGps=ft1-sants-sagrada').mockGps).toEqual({ trace: 'ft1-sants-sagrada' });
  });

  it('parses the slice 9 map params (tiles, images, imagesFailN, imageProbeS)', () => {
    expect(parseDevParams('').tilesFixtures).toBe(false);
    expect(parseDevParams('?scenario=espanya-sagrada').tilesFixtures).toBe(true);
    expect(parseDevParams('?scenario=espanya-sagrada&tiles=live').tilesFixtures).toBe(false);
    expect(parseDevParams('?tiles=fixtures').tilesFixtures).toBe(true);
    const p = parseDevParams('?images=fail&imagesFailN=4&imageProbeS=6');
    expect(p).toMatchObject({ images: 'fail', imagesFailN: 4, imageProbeS: 6 });
    expect(parseDevParams('?images=off').images).toBe('off');
    expect(parseDevParams('').overviewReturn).toBe(true);
    expect(parseDevParams('?overviewReturn=off').overviewReturn).toBe(false);
  });

  it('parses the slice 7 seeds (seedJourney, sysExitAfter)', () => {
    const p = parseDevParams('?scenario=espanya-sagrada&seedJourney=onboard-l5&sysExitAfter=25');
    expect(p).toMatchObject({ seedJourney: 'onboard-l5', sysExitAfter: 25 });
    expect(parseDevParams('').sysExitAfter).toBeUndefined();
  });
});
