// The engine is pure TypeScript (navigation-engine §1.1): no wall clock, network, storage, DOM
// or SDK. Comments are stripped before matching, so prose may mention these words.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ENGINE_DIR = path.resolve(__dirname, '../../../src/engine');

const BANNED: Array<[RegExp, string]> = [
  [/\bDate\.now\b/, 'Date.now'],
  [/\bnew\s+Date\b/, 'new Date'],
  [/\bfetch\s*\(/, 'fetch'],
  [/\blocalStorage\b|\bsessionStorage\b/, 'storage'],
  [/\bwindow\b/, 'window'],
  [/\bdocument\b/, 'document'],
  [/\bnavigator\b/, 'navigator'],
  [/\bsetTimeout\b|\bsetInterval\b/, 'timers'],
  [/\bperformance\.now\b/, 'performance.now'],
  [/@evenrealities\//, 'SDK import'],
  [/from\s+['"](react|react-dom)['"]/, 'React'],
];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? files(full) : full.endsWith('.ts') ? [full] : [];
  });
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

describe('engine purity', () => {
  const engineFiles = files(ENGINE_DIR);

  it('finds the engine modules', () => {
    const names = engineFiles.map((f) => path.basename(f)).sort();
    expect(names).toEqual(expect.arrayContaining(['alerts.ts', 'config.ts', 'geo.ts', 'journey.ts', 'progress.ts', 'timing.ts', 'types.ts']));
  });

  for (const [re, label] of BANNED) {
    it(`never uses ${label}`, () => {
      const offenders = engineFiles.filter((f) => re.test(stripComments(readFileSync(f, 'utf8'))));
      expect(offenders.map((f) => path.relative(ENGINE_DIR, f))).toEqual([]);
    });
  }

  it('imports only shared/, other engine modules and type-only HUD ids', () => {
    for (const file of engineFiles) {
      const source = stripComments(readFileSync(file, 'utf8'));
      for (const m of source.matchAll(/^import\s+(type\s+)?[^;]*?from\s+['"]([^'"]+)['"]/gm)) {
        const spec = m[2];
        const typeOnly = !!m[1];
        const ok = spec.startsWith('./') || spec.startsWith('../../shared/') || (typeOnly && spec === '../glasses/types');
        expect(ok, `${path.basename(file)} imports ${spec}`).toBe(true);
      }
    }
  });
});
