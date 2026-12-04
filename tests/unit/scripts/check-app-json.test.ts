import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cacheWarnings, checkManifest, hasKvCacheBinding, type Manifest } from '../../../scripts/check-app-json';

const appJson = JSON.parse(readFileSync('app.json', 'utf8')) as Manifest;
const valid = (): Manifest => JSON.parse(JSON.stringify(appJson).replace('https://routex-api.REPLACE_ME.workers.dev', 'https://routex-api.example.workers.dev')) as Manifest;

describe('check-app-json', () => {
  it('fails on the committed app.json while the Worker origin is a placeholder', () => {
    expect(checkManifest(appJson).join('\n')).toMatch(/placeholder/);
    expect(checkManifest(appJson, { allowPlaceholder: true })).toEqual([]);
  });

  it('accepts the manifest once the origin is real', () => {
    expect(checkManifest(valid())).toEqual([]);
    expect(checkManifest(valid(), { workerUrl: 'https://routex-api.example.workers.dev' })).toEqual([]);
  });

  it('requires the Worker URL origin to be whitelisted', () => {
    expect(checkManifest(valid(), { workerUrl: 'https://other.example.workers.dev' }).join()).toMatch(/not in the network whitelist/);
  });

  it.each([
    ['package_id', 'com.x6arnau.route-x', /package_id/],
    ['package_id', 'routex', /package_id/],
    ['edition', '202501', /edition/],
    ['name', 'Even Routex', /Even/],
    ['name', 'A name that is far too long', /1–20/],
    ['version', 'v0.1.0', /version/],
    ['min_sdk_version', '0.0.14', /min_sdk_version/],
    ['min_app_version', '2.2.10', /min_app_version/],
    ['supported_languages', ['ca'], /supported_languages/],
    ['permissions', { network: true }, /array/],
  ])('rejects %s = %j', (field, value, message) => {
    const m = { ...valid(), [field]: value } as Manifest;
    expect(checkManifest(m).join('\n')).toMatch(message);
  });

  it('checks permission entries and whitelist origins', () => {
    const m = valid();
    const perms = m.permissions as Array<Record<string, unknown>>;
    perms[1].whitelist = ['https://eines.icgc.cat/geocodificador', 'https://*.example.com', 'http://plain.example', 'eines.icgc.cat'];
    perms[0].desc = '';
    const errors = checkManifest(m).join('\n');
    expect(errors).toMatch(/desc must be 1–300/);
    expect(errors.match(/full https origin/g)).toHaveLength(4);
  });
});

describe('check-app-json cache warnings (architecture §9.3)', () => {
  const wrangler = readFileSync('wrangler.toml', 'utf8');
  const withOrigin = (origin: string): Manifest => JSON.parse(JSON.stringify(appJson).replace('https://routex-api.REPLACE_ME.workers.dev', origin)) as Manifest;

  it('warns for a *.workers.dev Worker origin while the ROUTEX_CACHE KV binding is commented out', () => {
    expect(hasKvCacheBinding(wrangler)).toBe(false);
    expect(cacheWarnings(valid(), wrangler).join('\n')).toMatch(/workers\.dev.*Cache API is a no-op/);
  });

  it('is quiet with the KV binding or a custom-domain origin', () => {
    const bound = `${wrangler}\n[[kv_namespaces]]\nbinding = "ROUTEX_CACHE"\nid = "abc"\n`;
    expect(hasKvCacheBinding(bound)).toBe(true);
    expect(cacheWarnings(valid(), bound)).toEqual([]);
    expect(cacheWarnings(withOrigin('https://api.routex.example'), wrangler)).toEqual([]);
  });
});
