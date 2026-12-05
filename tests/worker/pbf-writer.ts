// Minimal protobuf writer for synthetic GTFS-RT alert feeds (tests only): FeedMessage with a header
// and Alert entities, field numbers from gtfs-realtime.proto. Synthetic fixtures complement the
// recorded FGC capture, whose entities are all stop-only per-train notes (no v1 line).
const enc = new TextEncoder();

function varint(n: number): number[] {
  const out: number[] = [];
  let v = BigInt(Math.floor(n));
  do {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v > 0n) b |= 0x80;
    out.push(b);
  } while (v > 0n);
  return out;
}

function key(field: number, wire: number): number[] {
  return varint(field * 8 + wire);
}

function lenField(field: number, bytes: number[]): number[] {
  return [...key(field, 2), ...varint(bytes.length), ...bytes];
}

function str(field: number, s: string): number[] {
  return lenField(field, [...enc.encode(s)]);
}

function uint(field: number, n: number): number[] {
  return [...key(field, 0), ...varint(n)];
}

export interface SynthAlert {
  id: string;
  routeIds?: string[];
  stopIds?: string[];
  agencyId?: string;
  periods?: Array<{ start?: number; end?: number }>;
  effect?: number;
  severity?: number;
  header: Array<[lang: string, text: string]>;
  description?: Array<[lang: string, text: string]>;
  url?: string;
  deleted?: boolean;
}

function translated(field: number, list: Array<[string, string]>): number[] {
  const inner = list.flatMap(([lang, text]) => lenField(1, [...str(1, text), ...str(2, lang)]));
  return lenField(field, inner);
}

function alertBytes(a: SynthAlert): number[] {
  const out: number[] = [];
  for (const p of a.periods ?? []) out.push(...lenField(1, [...(p.start ? uint(1, p.start) : []), ...(p.end ? uint(2, p.end) : [])]));
  for (const r of a.routeIds ?? []) out.push(...lenField(5, [...(a.agencyId ? str(1, a.agencyId) : []), ...str(2, r)]));
  for (const s of a.stopIds ?? []) out.push(...lenField(5, str(5, s)));
  if (a.agencyId && !(a.routeIds?.length || a.stopIds?.length)) out.push(...lenField(5, str(1, a.agencyId)));
  if (a.effect) out.push(...uint(7, a.effect));
  if (a.url) out.push(...translated(8, [['', a.url]]));
  out.push(...translated(10, a.header));
  if (a.description) out.push(...translated(11, a.description));
  if (a.severity) out.push(...uint(14, a.severity));
  return out;
}

/** A FeedMessage (header version 2.0, `timestampS`) with the given alerts. */
export function alertFeed(timestampS: number, alerts: SynthAlert[]): Uint8Array {
  const header = lenField(1, [...str(1, '2.0'), ...uint(2, 0), ...uint(3, timestampS)]);
  const entities = alerts.flatMap((a) => lenField(2, [...str(1, a.id), ...(a.deleted ? uint(2, 1) : []), ...lenField(5, alertBytes(a))]));
  return new Uint8Array([...header, ...entities]);
}
