// Service-alert normalization shared by the ATM (JSON) and FGC (GTFS-RT protobuf) adapters
// (api-contract §8.1). Each feed is first turned into language-neutral `FeedAlert`s (every
// translation kept, v1 lines only), which the feed caches store; the route then picks the text
// for the request's language, keeps what is active now or within the next 24 h and sorts.
//
// Field mapping (GTFS-RT reference, https://gtfs.org/documentation/realtime/reference/):
//  - severity: `severity_level` SEVERE / WARNING / INFO when present; otherwise `effect`
//    NO_SERVICE → severe; REDUCED_SERVICE, SIGNIFICANT_DELAYS, DETOUR, MODIFIED_SERVICE → warning;
//    anything else → info.
//  - text: requested language → `ca` (ATM writes `cat`) → `es` → first translation; HTML stripped,
//    whitespace collapsed.
//  - active period: the current one, else the next one to start; seconds × 1000; `null` ends
//    are open. No period at all = always active.
import type { AlertSeverity, DataSource, ServiceAlert } from '../../shared/types';

export type AlertLang = 'es' | 'en';

/** GTFS-RT `Alert.Effect` names by enum number (protobuf feeds carry numbers, JSON feeds names). */
export const EFFECT_NAMES: Record<number, string> = {
  1: 'NO_SERVICE',
  2: 'REDUCED_SERVICE',
  3: 'SIGNIFICANT_DELAYS',
  4: 'DETOUR',
  5: 'ADDITIONAL_SERVICE',
  6: 'MODIFIED_SERVICE',
  7: 'OTHER_EFFECT',
  8: 'UNKNOWN_EFFECT',
  9: 'STOP_MOVED',
  10: 'NO_EFFECT',
  11: 'ACCESSIBILITY_ISSUE',
};

/** GTFS-RT `Alert.SeverityLevel` names by enum number. */
export const SEVERITY_NAMES: Record<number, string> = { 1: 'UNKNOWN_SEVERITY', 2: 'INFO', 3: 'WARNING', 4: 'SEVERE' };

const WARNING_EFFECTS = new Set(['REDUCED_SERVICE', 'SIGNIFICANT_DELAYS', 'DETOUR', 'MODIFIED_SERVICE']);

export interface AlertText {
  text: string;
  language?: string;
}

/** One alert of one feed, language-neutral (what the feed caches store). */
export interface FeedAlert {
  /** '<source>:<entity id>'. */
  id: string;
  source: DataSource;
  /** v1 line names, sorted, de-duplicated (never empty: alerts without a v1 line are dropped). */
  lines: string[];
  /** Active periods in epoch ms (`null` = open end); empty = always active. */
  periods: Array<{ from: number | null; to: number | null }>;
  severity: AlertSeverity;
  header: AlertText[];
  description: AlertText[];
  url?: string;
}

/** Severity from `severity_level` (name or number), else from `effect` (name or number). */
export function alertSeverity(severityLevel: string | number | undefined, effect: string | number | undefined): AlertSeverity {
  const level = typeof severityLevel === 'number' ? SEVERITY_NAMES[severityLevel] : severityLevel;
  if (level === 'SEVERE') return 'severe';
  if (level === 'WARNING') return 'warning';
  if (level === 'INFO') return 'info';
  const name = typeof effect === 'number' ? EFFECT_NAMES[effect] : effect;
  if (name === 'NO_SERVICE') return 'severe';
  if (name && WARNING_EFFECTS.has(name)) return 'warning';
  return 'info';
}

const LANG_ALIASES: Record<string, string> = { cat: 'ca', 'ca-es': 'ca', 'es-es': 'es', 'en-gb': 'en', 'en-us': 'en' };

function langOf(raw: string | undefined): string {
  const l = (raw ?? '').trim().toLowerCase();
  return LANG_ALIASES[l] ?? l.split(/[-_]/)[0];
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** Plain text: tags removed (line breaks kept as spaces), a few entities decoded, whitespace collapsed. */
export function plainText(raw: string): string {
  return raw
    .replace(/<\s*br\s*\/?>/gi, ' ')
    .replace(/<\/?(p|div|li|ul|ol)[^>]*>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === '#') {
        const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : ' ';
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/[\u0000-\u001f\u007f \s]+/g, ' ')
    .trim();
}

/** api-contract §2.9: requested language → ca → es → first translation; '' when there is none. */
export function pickText(list: readonly AlertText[], lang: AlertLang): string {
  const usable = list.filter((t) => typeof t.text === 'string' && t.text.trim() !== '');
  if (!usable.length) return '';
  for (const want of [lang, 'ca', 'es']) {
    const hit = usable.find((t) => langOf(t.language) === want);
    if (hit) return plainText(hit.text);
  }
  return plainText(usable[0].text);
}

/** Window used for an alert at `now`: the current period, else the next one; null when every period ended. */
export function currentPeriod(periods: FeedAlert['periods'], now: number): { from: number | null; to: number | null } | null {
  if (periods.length === 0) return { from: null, to: null };
  const live = periods.filter((p) => p.to === null || p.to > now);
  if (!live.length) return null;
  const current = live.find((p) => p.from === null || p.from <= now);
  if (current) return current;
  return [...live].sort((a, b) => (a.from ?? 0) - (b.from ?? 0))[0];
}

/** Alerts active now or starting within this window are served (api-contract §8.1). */
export const ALERT_LOOKAHEAD_MS = 24 * 3600_000;

const SEVERITY_RANK: Record<AlertSeverity, number> = { severe: 0, warning: 1, info: 2 };

/**
 * FeedAlerts → ServiceAlerts for `lines` (empty = all) and `lang`: active now or starting within
 * 24 h; severe first, then by activeFrom (open start first), then id; one per id.
 */
export function toServiceAlerts(feed: readonly FeedAlert[], lines: readonly string[], lang: AlertLang, now: number): ServiceAlert[] {
  const wanted = new Set(lines);
  const seen = new Set<string>();
  const out: ServiceAlert[] = [];
  for (const a of feed) {
    if (seen.has(a.id)) continue;
    const hit = wanted.size ? a.lines.filter((l) => wanted.has(l)) : a.lines;
    if (!hit.length) continue;
    const period = currentPeriod(a.periods, now);
    if (!period || (period.from !== null && period.from > now + ALERT_LOOKAHEAD_MS)) continue;
    const header = pickText(a.header, lang);
    if (!header) continue;
    seen.add(a.id);
    out.push({
      id: a.id,
      lines: [...a.lines],
      header,
      description: pickText(a.description, lang),
      activeFrom: period.from,
      activeTo: period.to,
      severity: a.severity,
      source: a.source,
      ...(a.url ? { url: a.url } : {}),
    });
  }
  return out.sort(
    (x, y) => SEVERITY_RANK[x.severity] - SEVERITY_RANK[y.severity] || (x.activeFrom ?? 0) - (y.activeFrom ?? 0) || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0),
  );
}

/** Only https URLs are passed on (never javascript:, data:, …). */
export function safeAlertUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const u = new URL(raw.trim());
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : undefined;
  } catch {
    return undefined;
  }
}

/** Sorted, de-duplicated. */
export function uniqueLines(lines: Iterable<string>): string[] {
  return [...new Set(lines)].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
}
