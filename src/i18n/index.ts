// Typed message lookup. View models carry message keys + typed params (Msg) so they stay
// language-neutral and JSON-serializable; screens resolve them here at render time.
import type { Lang } from '../../shared/types';
import { en, type MessageKey } from './en';
import { es } from './es';
import { formatClock, formatDistance, formatDuration } from './format';

export type { MessageKey } from './en';
export type { Lang } from '../../shared/types';

export const MESSAGES: Record<Lang, Record<MessageKey, string>> = { en, es };

/** A param is a plain value or a quantity the formatter localises per language. */
export type MsgParam =
  | string
  | number
  | { dist: number }
  | { dur: number }
  | { clock: number }
  | { msg: Msg };

export interface Msg {
  key: MessageKey;
  params?: Record<string, MsgParam>;
}

/*@__NO_SIDE_EFFECTS__*/
export function msg(key: MessageKey, params?: Record<string, MsgParam>): Msg {
  return params ? { key, params } : { key };
}

function paramText(lang: Lang, value: MsgParam): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  if ('dist' in value) return formatDistance(value.dist, lang);
  if ('dur' in value) return formatDuration(value.dur);
  if ('clock' in value) return formatClock(value.clock);
  return resolve(lang, value.msg);
}

/** Looks up `key` and fills `{name}` placeholders. Unknown placeholders are left as-is (tests catch them). */
export function t(lang: Lang, key: MessageKey, params?: Record<string, MsgParam>): string {
  const template = MESSAGES[lang][key];
  if (!params) return template;
  return template.replace(/\{([a-zA-Z:]+)\}/g, (whole, name: string) => {
    const value = params[name];
    return value === undefined ? whole : paramText(lang, value);
  });
}

export function resolve(lang: Lang, m: Msg): string {
  return t(lang, m.key, m.params);
}

/** `1 parada` / `4 paradas`. */
export function stopsText(lang: Lang, n: number): string {
  return t(lang, n === 1 ? 'nav.stops.one' : 'nav.stops.other', { n });
}

/** HUD language: explicit setting/dev param, else the phone's language (es* → es), else en. */
export function resolveLang(explicit: string | null | undefined, navigatorLanguage: string | undefined): Lang {
  if (explicit === 'es' || explicit === 'en') return explicit;
  return navigatorLanguage?.toLowerCase().startsWith('es') ? 'es' : 'en';
}
