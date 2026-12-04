// Seeded, stateless pseudo-random numbers for the dev harness (mock GPS noise, synthetic data).
// `unit(seed, ...keys)` is a pure function of its inputs, so replays are identical whatever the
// call order or timer jitter. Dev only.
import { DEV_SENTINEL } from './sentinel';

export const PRNG_MARKER = DEV_SENTINEL;

/** 32-bit mix of integers (FNV-1a over their bytes, then an avalanche). */
export function hashInts(...values: number[]): number {
  let h = 0x811c9dc5;
  for (const value of values) {
    let v = Math.trunc(value) | 0;
    for (let i = 0; i < 4; i++) {
      h ^= v & 0xff;
      h = Math.imul(h, 0x01000193);
      v >>>= 8;
    }
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** Mulberry32 generator (stateful, for sequences). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Deterministic value in [0, 1) for (seed, keys…). */
export function unit(seed: number, ...keys: number[]): number {
  return mulberry32(hashInts(seed, ...keys))();
}

/** Deterministic value in [−1, 1). */
export function signedUnit(seed: number, ...keys: number[]): number {
  return unit(seed, ...keys) * 2 - 1;
}
