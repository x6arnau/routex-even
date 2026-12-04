import { describe, expect, it } from 'vitest';
import { expandLine, isV1Line, lineChain, normalizeLine, v1Agency } from '../../../shared/lines';

describe('line names', () => {
  it.each([
    ['L5', 'L5'],
    ['5', 'L5'],
    ['l9n', 'L9N'],
    ['L 10 S', 'L10S'],
    ['L09', 'L9'],
    ['S1', 'S1'],
    [' r5 ', 'R5'],
    ['', ''],
    [undefined, ''],
  ])('normalizes %j → %j', (raw, expected) => {
    expect(normalizeLine(raw)).toBe(expected);
  });

  it('knows the v1 allow-list and operators', () => {
    expect(isV1Line('L9S')).toBe(true);
    expect(isV1Line('L9')).toBe(false);
    expect(isV1Line('S1')).toBe(false);
    expect(isV1Line('FM')).toBe(false);
    expect(v1Agency('L6')).toBe('FGC');
    expect(v1Agency('L11')).toBe('TMB');
    expect(v1Agency('R5')).toBeUndefined();
  });

  it('expands L9/L10 to both branches', () => {
    expect(expandLine('L9')).toEqual(['L9N', 'L9S']);
    expect(expandLine('l10')).toEqual(['L10N', 'L10S']);
    expect(expandLine('L5')).toEqual(['L5']);
    expect(expandLine('S2')).toEqual([]);
  });

  it('builds the summary chain with U+00BB', () => {
    expect(lineChain(['L3', 'L5'])).toBe('L3 » L5');
    expect(lineChain([])).toBe('');
  });
});
