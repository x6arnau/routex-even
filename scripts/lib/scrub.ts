// Scrubbing for recorded upstream responses (testing.md §8.2): TMB planner echoes the request
// (`requestParameters`) and carries `debugOutput`; both are deleted, and any key value left
// anywhere is replaced by a placeholder. URLs written to sidecars never carry app_id/app_key.
import { redact, type TmbKeys } from './dev-vars';

const DROP_KEYS = new Set(['requestParameters', 'debugOutput']);

/** Deep copy without `requestParameters` / `debugOutput`. */
export function dropEchoes<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v) => dropEchoes(v)) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (DROP_KEYS.has(k)) continue;
      out[k] = dropEchoes(v);
    }
    return out as T;
  }
  return value;
}

/** Removes app_id / app_key query parameters from a URL. */
export function stripKeysFromUrl(url: string): string {
  const u = new URL(url);
  u.searchParams.delete('app_id');
  u.searchParams.delete('app_key');
  return u.toString();
}

/** JSON text of a scrubbed response: echoes dropped, key values redacted. */
export function scrubJson(value: unknown, keys: TmbKeys | null, indent = 0): string {
  return redact(JSON.stringify(dropEchoes(value), null, indent || undefined), keys);
}

/** True when the text still contains a key value or an auth query parameter. */
export function containsSecrets(text: string, keys: TmbKeys | null): boolean {
  if (/app_key=|app_id=/i.test(text)) return true;
  if (!keys) return false;
  return [keys.appId, keys.appKey].some((v) => v.length >= 4 && text.includes(v));
}
