// Recorded fixtures and bundled Worker data must never carry the TMB keys (testing.md §8.2).
// Greps tests/fixtures and server/data for the real key values from .dev.vars (when present)
// and for auth query parameters.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { readTmbKeys } from '../../../scripts/lib/dev-vars';

const ROOTS = ['tests/fixtures', 'server/data'];

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

const files = ROOTS.flatMap((r) => walk(path.resolve(r))).filter((f) => /\.(json|geojson|txt|csv|pb)$/.test(f));
const keys = readTmbKeys();

describe('no secrets in fixtures or bundled data', () => {
  it('finds files to check', () => {
    expect(files.length).toBeGreaterThan(20);
  });

  it.each(files.map((f) => [path.relative(process.cwd(), f)]))('%s has no app_id/app_key parameters or key values', (file) => {
    const text = readFileSync(file, 'latin1');
    expect(text).not.toMatch(/app_key=|app_id=/i);
    expect(text).not.toContain('requestParameters');
    if (keys) {
      expect(text.includes(keys.appId)).toBe(false);
      expect(text.includes(keys.appKey)).toBe(false);
    }
  });
});
