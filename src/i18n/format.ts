// Number, time and name formats for the HUD (hud-design §5). Units have no space before them
// (`1,8km`, `23min`); Spanish uses a decimal comma, English a decimal point. Times are always
// shown in Europe/Madrid, whatever the phone's time zone.
import type { Lang } from '../../shared/types';

export const HUD_TIME_ZONE = 'Europe/Madrid';

/** hud-design §5: <100 m → 5 m, 100–999 m → 10 m, 1–9.9 km → one decimal, ≥10 km → integer. */
export function formatDistance(meters: number, lang: Lang): string {
  const m = Math.max(0, meters);
  if (m < 100) {
    const r = Math.round(m / 5) * 5;
    if (r < 100) return `${r}m`;
  }
  if (m < 1000) {
    const r = Math.round(m / 10) * 10;
    if (r < 1000) return `${r}m`;
  }
  const km = m / 1000;
  const oneDecimal = Math.round(km * 10) / 10;
  if (oneDecimal < 10) {
    const text = oneDecimal.toFixed(1);
    return `${lang === 'es' ? text.replace('.', ',') : text}km`;
  }
  return `${Math.round(km)}km`;
}

/** `<1min`, `23min`, `1h05`. */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, seconds);
  if (s < 60) return '<1min';
  const totalMin = Math.round(s / 60);
  if (totalMin < 60) return `${totalMin}min`;
  const h = Math.floor(totalMin / 60);
  const min = totalMin % 60;
  return `${h}h${String(min).padStart(2, '0')}`;
}

const clockFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: HUD_TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** 24 h, zero-padded, Europe/Madrid: `09:05`, `21:43`. */
export function formatClock(epochMs: number): string {
  const parts = clockFormatter.formatToParts(new Date(epochMs));
  const hour = parts.find((p) => p.type === 'hour')?.value ?? '00';
  const minute = parts.find((p) => p.type === 'minute')?.value ?? '00';
  return `${hour === '24' ? '00' : hour}:${minute}`;
}

/** Short date for the S1 info panel, e.g. `jue, 4 dic` / `Thu 4 Dec`. Latin-1 only. */
export function formatShortDate(epochMs: number, lang: Lang): string {
  const text = new Intl.DateTimeFormat(lang === 'es' ? 'es-ES' : 'en-GB', {
    timeZone: HUD_TIME_ZONE,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  }).format(new Date(epochMs));
  // Intl may use narrow no-break spaces (U+202F), which the G2 font lacks.
  return text.replace(/[  ]/g, ' ').replace(/\./g, '');
}

/** The scheduled / estimated marker (hud-design §4 `~`). */
export function scheduledMark(realtime: boolean): string {
  return realtime ? '' : '~';
}

/** Countdown to a departure: `<30 s` → `ahora`/`now`, else floor(min) (min 1) + `min`. */
export function formatCountdown(deltaMs: number, lang: Lang): string {
  if (deltaMs < 30_000) return lang === 'es' ? 'ahora' : 'now';
  return `${Math.max(1, Math.floor(deltaMs / 60_000))}min`;
}

/** Countdown with the `~` prefix when the value is not real-time (or is stale). */
export function formatArrival(atMs: number, nowMs: number, realtime: boolean, lang: Lang): string {
  return `${scheduledMark(realtime)}${formatCountdown(atMs - nowMs, lang)}`;
}

/** Whole minutes until `atMs`, minimum 0 (banner copy such as `tren en {n}min`). */
export function minutesUntil(atMs: number, nowMs: number): number {
  return Math.max(0, Math.floor((atMs - nowMs) / 60_000));
}

const CARDINALS: Record<Lang, readonly string[]> = {
  es: ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'],
  en: ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'],
};

/** 8-point cardinal for an absolute bearing in degrees (0 = north). */
export function formatCardinal(bearingDeg: number, lang: Lang): string {
  const idx = Math.round((((bearingDeg % 360) + 360) % 360) / 45) % 8;
  return CARDINALS[lang][idx];
}

const ARROWS = ['↑', '↗', '→', '↘', '↓', '↙', '←', '↖'] as const;

/** 8-way arrow glyph for a bearing relative to the heading (0 = straight ahead). */
export function relativeArrow(relativeDeg: number): string {
  const idx = Math.round((((relativeDeg % 360) + 360) % 360) / 45) % 8;
  return ARROWS[idx];
}

/** Line badge: `[L3]`. */
export function lineBadge(line: string): string {
  return `[${line}]`;
}

/** Badge chain for headers and summaries: `[L3] » [L5]`. */
export function badgeChain(lines: readonly string[]): string {
  return lines.map(lineBadge).join(' » ');
}

/** Bare chain for S3 list items, where every character counts: `L3 » L5`. */
export function bareChain(lines: readonly string[]): string {
  return lines.join(' » ');
}
