import { describe, expect, it } from 'vitest';
import { decodePolyline, encodePolyline } from '../../../shared/polyline';

describe('polyline codec', () => {
  it('decodes the Google reference example at precision 5', () => {
    const pts = decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@', 5);
    expect(pts).toEqual([
      { lat: 38.5, lon: -120.2 },
      { lat: 40.7, lon: -120.95 },
      { lat: 43.252, lon: -126.453 },
    ]);
  });

  it('round-trips Barcelona coordinates at precision 6 (P10)', () => {
    const pts = [
      { lat: 41.375, lon: 2.149 },
      { lat: 41.380123, lon: 2.155678 },
      { lat: 41.403601, lon: 2.174412 },
    ];
    expect(decodePolyline(encodePolyline(pts, 6), 6)).toEqual(pts);
  });

  it('handles an empty string', () => {
    expect(decodePolyline('')).toEqual([]);
    expect(encodePolyline([])).toBe('');
  });
});
