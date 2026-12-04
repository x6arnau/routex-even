import { describe, expect, it } from 'vitest';
import { parseBool, parseLatLon, parseStationId, parseTime, roundedKey } from '../../../server/lib/validate';

const NOW = Date.parse('2026-12-04T12:30:00Z');

describe('parseLatLon', () => {
  it('accepts lat,lon inside Catalunya', () => {
    expect(parseLatLon('41.37905,2.1396', 'from')).toEqual({ lat: 41.37905, lon: 2.1396 });
    expect(parseLatLon('41,2', 'from')).toEqual({ lat: 41, lon: 2 });
  });

  it.each(['', '41.37905', '41.37905, 2.1396', '2.1396;41.37', 'abc,def', '41.123456789,2.1'])('rejects %j as BAD_REQUEST', (raw) => {
    expect(() => parseLatLon(raw, 'from')).toThrow(expect.objectContaining({ status: 400, code: 'BAD_REQUEST', extra: { param: 'from' } }));
  });

  it('rejects out-of-range values as BAD_REQUEST', () => {
    expect(() => parseLatLon('91,2', 'to')).toThrow(expect.objectContaining({ code: 'BAD_REQUEST' }));
  });

  it.each(['40.4168,-3.7038', '48.8566,2.3522', '41.38,3.5', '40.4,0.5'])('rejects %s outside Catalunya as OUT_OF_AREA', (raw) => {
    expect(() => parseLatLon(raw, 'to')).toThrow(expect.objectContaining({ status: 400, code: 'OUT_OF_AREA', extra: { param: 'to' } }));
  });
});

describe('parseTime', () => {
  it('defaults to now', () => {
    expect(parseTime(undefined, NOW)).toBe(NOW);
  });

  it('accepts ISO 8601 with Z or an explicit offset', () => {
    expect(parseTime('2026-12-04T13:30:00+01:00', NOW)).toBe(NOW);
    expect(parseTime('2026-12-04T12:30:00Z', NOW)).toBe(NOW);
    expect(parseTime('2026-12-04T12:30:00.000Z', NOW)).toBe(NOW);
    expect(parseTime('2026-12-04T13:30+01:00', NOW)).toBe(NOW);
  });

  it.each(['2026-12-04T13:30:00', '2026-12-04 13:30', '13:30', '2026-12-04'])('rejects %j without an offset', (raw) => {
    expect(() => parseTime(raw, NOW)).toThrow(expect.objectContaining({ status: 400, code: 'BAD_REQUEST', extra: { param: 'time' } }));
  });

  it('rejects times outside [now - 15 min, now + 7 d]', () => {
    expect(() => parseTime('2026-12-04T12:14:00Z', NOW)).toThrow(expect.objectContaining({ code: 'BAD_REQUEST' }));
    expect(parseTime('2026-12-04T12:15:00Z', NOW)).toBe(NOW - 15 * 60_000);
    expect(() => parseTime('2026-12-11T12:31:00Z', NOW)).toThrow(expect.objectContaining({ code: 'BAD_REQUEST' }));
  });
});

describe('parseBool / parseStationId / roundedKey', () => {
  it('parses exact booleans only', () => {
    expect(parseBool(undefined, 'arriveBy', false)).toBe(false);
    expect(parseBool('true', 'arriveBy', false)).toBe(true);
    expect(() => parseBool('1', 'arriveBy', false)).toThrow(expect.objectContaining({ code: 'BAD_REQUEST' }));
  });

  it('validates station ids, decoded or still encoded', () => {
    expect(parseStationId('TMB:6660216')).toBe('TMB:6660216');
    expect(parseStationId('TMB%3A6660216')).toBe('TMB:6660216');
    expect(parseStationId('FGC:PR')).toBe('FGC:PR');
    for (const bad of ['TMB:abc', 'FGC:PR1', 'tmb:1', 'XYZ:1', '', 'TMB:12345678901']) {
      expect(() => parseStationId(bad)).toThrow(expect.objectContaining({ code: 'BAD_REQUEST', extra: { param: 'stationId' } }));
    }
  });

  it('rounds cache-key coordinates', () => {
    expect(roundedKey({ lat: 41.379051, lon: 2.139649 }, 4)).toBe('41.3791,2.1396');
  });
});
