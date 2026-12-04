import { describe, expect, it } from 'vitest';
import { en } from '../../../src/i18n/en';
import { es } from '../../../src/i18n/es';
import {
  badgeChain,
  bareChain,
  formatArrival,
  formatCardinal,
  formatClock,
  formatCountdown,
  formatDistance,
  formatDuration,
  relativeArrow,
} from '../../../src/i18n/format';
import { resolveLang, stopsText, t } from '../../../src/i18n';

/** hud-design §4: Latin-1 printable + the confirmed glyphs Routex uses. */
const ALLOWED_EXTRA = new Set([...'↑↗→↘↓↙←↖↕▲▼◎●○━─★▶▷■»·±']);

function badChars(s: string): string[] {
  return [...s].filter((ch) => {
    const cp = ch.codePointAt(0)!;
    if (cp >= 0x20 && cp <= 0x7e) return false;
    if (cp >= 0xa0 && cp <= 0xff) return false;
    return !ALLOWED_EXTRA.has(ch);
  });
}

describe('i18n', () => {
  it('es and en have exactly the same keys', () => {
    expect(Object.keys(es).sort()).toEqual(Object.keys(en).sort());
  });

  it('every string uses only supported glyphs (no emoji, no …, no ›)', () => {
    for (const [lang, table] of [['es', es], ['en', en]] as const) {
      for (const [key, value] of Object.entries(table)) {
        expect(badChars(value), `${lang}:${key} = ${value}`).toEqual([]);
        expect(value, `${lang}:${key}`).not.toMatch(/…|›/);
      }
    }
  });

  it('both languages use the same placeholders per key', () => {
    const names = (s: string) => [...s.matchAll(/\{([a-zA-Z:]+)\}/g)].map((m) => m[1]).sort();
    for (const key of Object.keys(en) as Array<keyof typeof en>) {
      expect(names(es[key]), key).toEqual(names(en[key]));
    }
  });

  it('fills placeholders with localised quantities', () => {
    const at = Date.UTC(2026, 11, 4, 20, 43); // 21:43 Madrid
    expect(t('es', 'nav.eta', { 'hh:mm': { clock: at } })).toBe('Lleg. 21:43');
    expect(t('en', 'walk.destBearing', { arrow: '↗', dist: { dist: 1200 } })).toBe('Destination ↗ 1.2km');
    expect(t('es', 'walk.destBearing', { arrow: '↗', dist: { dist: 1200 } })).toBe('Destino ↗ 1,2km');
    expect(t('es', 'routes.item', { dur: { dur: 22 * 60 }, lines: 'L3 » L5', walk: { dur: 420 }, 'hh:mm': { clock: at } })).toBe(
      '22min · L3 » L5 · 7min a pie · lleg. 21:43',
    );
    expect(stopsText('es', 1)).toBe('1 parada');
    expect(stopsText('en', 4)).toBe('4 stops');
  });

  it('menu labels match hud-design §10', () => {
    expect([1, 2, 3, 4, 5].map((i) => es[`menu.${i}` as keyof typeof es])).toEqual(['Vista general', 'Recalcular', 'Siguiente tren', 'Avisos', 'Terminar ruta']);
  });

  it('picks the language: explicit, else es* phone → es, else en', () => {
    expect(resolveLang('en', 'es-ES')).toBe('en');
    expect(resolveLang(null, 'es-ES')).toBe('es');
    expect(resolveLang(undefined, 'ES')).toBe('es');
    expect(resolveLang(null, 'ca-ES')).toBe('en');
    expect(resolveLang(null, undefined)).toBe('en');
  });
});

describe('formats (hud-design §5)', () => {
  it.each([
    [0, '0m', '0m'],
    [43, '45m', '45m'],
    [97, '95m', '95m'],
    [98, '100m', '100m'],
    [204, '200m', '200m'],
    [455, '460m', '460m'],
    [996, '1,0km', '1.0km'],
    [1840, '1,8km', '1.8km'],
    [9940, '9,9km', '9.9km'],
    [9960, '10km', '10km'],
    [12_400, '12km', '12km'],
  ])('distance %d m → %s / %s', (m, esText, enText) => {
    expect(formatDistance(m, 'es')).toBe(esText);
    expect(formatDistance(m, 'en')).toBe(enText);
  });

  it.each([
    [20, '<1min'],
    [60, '1min'],
    [23 * 60, '23min'],
    [59 * 60 + 20, '59min'],
    [65 * 60, '1h05'],
    [2 * 3600 + 30 * 60, '2h30'],
  ])('duration %d s → %s', (s, text) => {
    expect(formatDuration(s)).toBe(text);
  });

  it('clock is 24 h Europe/Madrid, also across DST', () => {
    expect(formatClock(Date.UTC(2026, 11, 4, 8, 5))).toBe('09:05'); // CET
    expect(formatClock(Date.UTC(2026, 6, 4, 19, 43))).toBe('21:43'); // CEST
    expect(formatClock(Date.UTC(2026, 11, 4, 23, 0))).toBe('00:00');
  });

  it('countdowns: < 30 s is a word, else floor(min) with a minimum of 1; ~ when scheduled', () => {
    expect(formatCountdown(29_000, 'es')).toBe('ahora');
    expect(formatCountdown(10_000, 'en')).toBe('now');
    expect(formatCountdown(30_000, 'es')).toBe('1min');
    expect(formatCountdown(179_000, 'es')).toBe('2min');
    expect(formatArrival(1_000 + 180_000, 1_000, false, 'es')).toBe('~3min');
    expect(formatArrival(1_000 + 180_000, 1_000, true, 'en')).toBe('3min');
  });

  it('cardinals and relative arrows', () => {
    expect(formatCardinal(45, 'es')).toBe('NE');
    expect(formatCardinal(225, 'es')).toBe('SO');
    expect(formatCardinal(225, 'en')).toBe('SW');
    expect(formatCardinal(-90, 'es')).toBe('O');
    expect(relativeArrow(0)).toBe('↑');
    expect(relativeArrow(44)).toBe('↗');
    expect(relativeArrow(-90)).toBe('←');
    expect(relativeArrow(180)).toBe('↓');
  });

  it('line chains', () => {
    expect(badgeChain(['L3', 'L5'])).toBe('[L3] » [L5]');
    expect(bareChain(['L3', 'L5'])).toBe('L3 » L5');
  });
});
