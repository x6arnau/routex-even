// Reads TMB keys from apps/routex/.dev.vars for the data and fixture scripts.
// Never print the values: log through `redact()` (or `scrub.redactSecrets`) only.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

export interface TmbKeys {
  appId: string;
  appKey: string;
}

export const DEV_VARS_PATH = path.resolve(process.cwd(), '.dev.vars');

/** Parses KEY=value lines (comments and blanks ignored, optional surrounding quotes stripped). */
export function parseDevVars(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}

export function readDevVars(file = DEV_VARS_PATH): Record<string, string> {
  return existsSync(file) ? parseDevVars(readFileSync(file, 'utf8')) : {};
}

/** TMB keys from .dev.vars, or null when the file or either key is missing/empty. */
export function readTmbKeys(file = DEV_VARS_PATH): TmbKeys | null {
  const vars = readDevVars(file);
  const appId = vars.TMB_APP_ID?.trim();
  const appKey = vars.TMB_APP_KEY?.trim();
  return appId && appKey ? { appId, appKey } : null;
}

export function requireTmbKeys(): TmbKeys {
  const keys = readTmbKeys();
  if (!keys) {
    console.error('Missing TMB_APP_ID / TMB_APP_KEY in apps/routex/.dev.vars (copy .dev.vars.example).');
    process.exit(1);
  }
  return keys;
}

/** Replaces the key values (raw and URL-encoded) with placeholders. */
export function redact(text: string, keys: TmbKeys | null): string {
  if (!keys) return text;
  let out = text;
  for (const [value, label] of [
    [keys.appId, '<APP_ID>'],
    [keys.appKey, '<APP_KEY>'],
  ] as const) {
    if (!value) continue;
    out = out.split(value).join(label);
    const enc = encodeURIComponent(value);
    if (enc !== value) out = out.split(enc).join(label);
  }
  return out;
}

/** console.log that can never print the keys. */
export function safeLogger(keys: TmbKeys | null): (...parts: unknown[]) => void {
  return (...parts) => console.log(redact(parts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p))).join(' '), keys));
}
