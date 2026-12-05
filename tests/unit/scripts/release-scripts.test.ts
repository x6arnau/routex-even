import { readFileSync } from 'node:fs';
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { buildLabel, missingSecrets, secretNames } from '../../../scripts/deploy-worker';
import { checkIcon, makeIcon } from '../../../scripts/make-icon';
import { renderBlock, updateReadme } from '../../../scripts/readme-screens';
import { galleryItems } from '../../../src/glasses/screens/catalog';
import { buildManifest, PHONE_SHOTS, README_SCREENS, screenFile } from '../../hud/readme-screens';
import { checkReadmeShots, pickPhoneShot, simulatorVersion } from '../../hud/screens';

const MANIFEST = {
  simulator: '0.9.5',
  screens: [
    { id: 'home', title: { en: 'S1 Home', es: 'S1 Inicio' }, description: { en: 'Root | page', es: 'Raíz' }, file: '01-home.png' },
    { id: 'walk', title: { en: 'S4 Walk', es: 'S4 A pie' }, description: { en: 'Arrow', es: 'Flecha' }, file: '02-walk.png' },
  ],
  phone: [{ id: 'phone-search', title: { en: 'Search', es: 'Buscar' }, description: { en: 'Find', es: 'Buscar' }, file: 'phone-search.png' }],
};

const README = ['# App', '', '## Glasses Gestures', '', '| a | b |', '', '## Tech Stack', '', 'x', ''].join('\n');

describe('readme:screens', () => {
  it('renders the table with EN titles, relative images, the ES link and the footer', () => {
    const block = renderBlock(MANIFEST);
    expect(block.startsWith('<!-- screens:start -->')).toBe(true);
    expect(block.endsWith('<!-- screens:end -->')).toBe(true);
    expect(block).toContain('| Screen | Screenshot |');
    expect(block).toContain('| **S1 Home**<br>Root \\| page | ![S1 Home](docs/screenshots/en/01-home.png) |');
    expect(block).toContain('[docs/screenshots/es/](docs/screenshots/es/)');
    expect(block).toContain('<img src="docs/screenshots/en/phone-search.png" alt="Search" width="300">');
    expect(block).toContain('_Simulator 0.9.5 · mocked data and GPS_');
  });

  it('inserts a Screens section right after Glasses Gestures, then is idempotent', () => {
    const once = updateReadme(README, renderBlock(MANIFEST));
    expect(once.indexOf('## Screens')).toBeGreaterThan(once.indexOf('## Glasses Gestures'));
    expect(once.indexOf('## Screens')).toBeLessThan(once.indexOf('## Tech Stack'));
    expect(updateReadme(once, renderBlock(MANIFEST))).toBe(once);
  });

  it('only rewrites the marked block and keeps CRLF files CRLF', () => {
    const once = updateReadme(README, renderBlock(MANIFEST)).replace(/\n/g, '\r\n');
    const changed = updateReadme(once, renderBlock({ ...MANIFEST, screens: MANIFEST.screens.slice(0, 1) }));
    expect(changed).not.toContain('02-walk.png');
    expect(changed).toContain('\r\n## Tech Stack\r\n');
    expect(changed.split('## Screens').length).toBe(2);
    expect(changed.replace(/\r\n/g, '')).not.toMatch(/\n/);
  });

  it('links the Spanish set only when the manifest exported it', () => {
    expect(renderBlock({ ...MANIFEST, langs: ['en', 'es'] })).toContain('docs/screenshots/es/');
    expect(renderBlock({ ...MANIFEST, langs: ['en'] })).not.toContain('docs/screenshots/es/');
  });
});

describe('README screenshot set (npm run screens -- --out)', () => {
  const manifest = buildManifest(['en', 'es'], '0.9.5');

  it('every HUD row is a gallery item, in both languages; slugs are unique', () => {
    for (const lang of ['es', 'en'] as const) {
      const ids = new Set(galleryItems(lang).map((i) => `${i.screen}:${i.variant}`));
      for (const r of README_SCREENS) if (r.item !== 'menu') expect(ids.has(r.item), r.item).toBe(true);
    }
    const slugs = [...README_SCREENS.map((r) => r.slug), ...PHONE_SHOTS.map((p) => p.slug)];
    expect(new Set(slugs).size).toBe(slugs.length);
    expect(README_SCREENS[0].item).not.toBe('menu'); // the menu opens over the previous item
  });

  it('manifest file names are NN-<slug>.png in README order, unique, and match screenFile', () => {
    const files = [...manifest.screens.map((s) => s.file), ...manifest.phone.map((p) => p.file)];
    expect(new Set(files).size).toBe(files.length);
    manifest.screens.forEach((s, i) => {
      expect(s.file).toBe(screenFile(i, README_SCREENS[i].slug));
      expect(s.file).toBe(`${String(i + 1).padStart(2, '0')}-${README_SCREENS[i].slug}.png`);
    });
    expect(manifest.langs).toEqual(['en', 'es']);
  });

  it('refuses captures that do not match the README rows', () => {
    const ok = README_SCREENS.map((r, i) => ({ slug: r.slug, item: r.item, file: `${i}.png`, raw: `${i}.raw.png`, lit: 1 }));
    expect(() => checkReadmeShots(ok, manifest, 'en')).not.toThrow();
    expect(() => checkReadmeShots(ok.slice(1), manifest, 'en')).toThrow(/shots, expected/);
    const swapped = [ok[1], ok[0], ...ok.slice(2)];
    expect(() => checkReadmeShots(swapped, manifest, 'en')).toThrow(/expected boot/);
  });

  it('a phone shot must have exactly one capture in the run folder', () => {
    expect(pickPhoneShot(['01-web-search-empty.png', '02-web-search.png', '03-S3.png'], 'search')).toBe('02-web-search.png');
    expect(() => pickPhoneShot(['01-web-search.png', '04-web-search.png'], 'search')).toThrow(/2 captures/);
    expect(() => pickPhoneShot(['01-web-places.png'], 'search')).toThrow(/0 captures/);
  });

  it('the manifest names the installed simulator version, not a constant', () => {
    const installed = JSON.parse(readFileSync('node_modules/@evenrealities/evenhub-simulator/package.json', 'utf8')) as { version: string };
    expect(simulatorVersion()).toBe(installed.version);
  });

  it('alert variants carry alert text in the HUD language (api-contract §2.9)', () => {
    const view = (lang: 'es' | 'en', screen: string, variant: string) =>
      JSON.stringify(galleryItems(lang).find((i) => i.screen === screen && i.variant === variant)!.view);
    expect(view('en', 'walk', 'alertBanner')).toContain('no service at Sagrada Família');
    expect(view('es', 'walk', 'alertBanner')).toContain('sin servicio en Sagrada Família');
    expect(view('en', 'system', 'alertDetail')).not.toMatch(/frecuencia|Obras|ascensor/);
    expect(view('en', 'routeOptions', 'replanAlert')).toContain('Service interrupted');
  });
});

describe('deploy:worker secret check', () => {
  it('reads secret names (never values) from `wrangler secret list --format json`', () => {
    const out = 'some banner\n[{"name":"TMB_APP_ID","type":"secret_text"},{"name":"OTHER","type":"secret_text"}]\n';
    expect(secretNames(out)).toEqual(['TMB_APP_ID', 'OTHER']);
    expect(missingSecrets(secretNames(out) ?? [])).toEqual(['TMB_APP_KEY']);
    expect(missingSecrets(['TMB_APP_ID', 'TMB_APP_KEY'])).toEqual([]);
    expect(secretNames('not json')).toBeNull();
  });

  it('labels the deployed build with the app.json version and the git short SHA', () => {
    expect(buildLabel('0.1.0', 'a03d9e8', false)).toBe('0.1.0+a03d9e8');
    expect(buildLabel('0.1.0', 'a03d9e8', true)).toBe('0.1.0+a03d9e8.dirty');
    expect(buildLabel('0.1.0', null, false)).toBe('0.1.0');
    expect(() => buildLabel('v0.1', 'a03d9e8', false)).toThrow(/x\.y\.z/);
  });
});

describe('public/icon.png (Even Hub icon rules)', () => {
  it('is the generated icon and passes the rules: 24×24, transparent or opaque #F4F4F4, 2×2 blocks', () => {
    const committed = readFileSync('public/icon.png');
    expect(checkIcon(committed)).toEqual([]);
    expect(PNG.sync.read(committed).data.equals(PNG.sync.read(makeIcon()).data)).toBe(true);
  });

  it('rejects white pixels, a half block and a wrong size', () => {
    const png = PNG.sync.read(makeIcon());
    const white = Buffer.from(png.data);
    const i = white.findIndex((_, k) => k % 4 === 3 && white[k] === 255) - 3;
    white.fill(255, i, i + 3);
    expect(checkIcon(PNG.sync.write(Object.assign(new PNG({ width: 24, height: 24 }), { data: white }))).join()).toMatch(/#F4F4F4/);
    const half = makeIcon(['#'.padEnd(12, '.'), ...Array(11).fill('.'.repeat(12))]);
    const halfPng = PNG.sync.read(half);
    halfPng.data[3] = 0; // (0,0) off: the block at 0,0 is incomplete
    expect(checkIcon(PNG.sync.write(halfPng)).join()).toMatch(/2×2/);
    expect(checkIcon(PNG.sync.write(new PNG({ width: 16, height: 16 }))).join()).toMatch(/24×24/);
  });
});
