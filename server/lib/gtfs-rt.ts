// Minimal GTFS-RT protobuf reader (architecture §9.5): FeedMessage → header, entity →
// trip_update (trip, stop_time_update) and alert. Hand-written (~200 lines) instead of a generated
// pbf/protobufjs module: Workers forbid runtime code generation and the feed needs a handful of
// fields only. Field numbers follow gtfs-realtime.proto (https://gtfs.org/documentation/realtime/proto/).
//
// Also the PHP-prefix sanitizer (api-contract §6.2, data-sources "PHP-prefix issue"): FGC's file has
// been seen starting with 1,366 bytes of PHP warning HTML before the protobuf.

/** Thrown on any malformed or truncated input. */
export class PbfError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PbfError';
  }
}

const TWO_32 = 4294967296;

/** Cursor over a byte range. Varints are read as (lo, hi) 32-bit halves so uint64 seconds and
 *  negative int32 values (10-byte two's complement) decode without BigInt. */
export class PbfReader {
  pos: number;

  constructor(
    readonly buf: Uint8Array,
    start = 0,
    readonly end = buf.length,
  ) {
    this.pos = start;
  }

  get done(): boolean {
    return this.pos >= this.end;
  }

  private byte(): number {
    if (this.pos >= this.end) throw new PbfError('truncated varint');
    return this.buf[this.pos++];
  }

  /** Raw varint as [lo, hi] unsigned 32-bit halves. */
  varint64(): [number, number] {
    let lo = 0;
    let hi = 0;
    let b: number;
    // Bytes 0–3 fill lo bits 0–27.
    for (let shift = 0; shift < 28; shift += 7) {
      b = this.byte();
      lo |= (b & 0x7f) << shift;
      if (b < 0x80) return [lo >>> 0, 0];
    }
    // Byte 4: lo bits 28–31 and hi bits 0–2.
    b = this.byte();
    lo |= (b & 0x0f) << 28;
    hi = (b & 0x7f) >> 4;
    if (b < 0x80) return [lo >>> 0, hi >>> 0];
    for (let shift = 3; shift < 32; shift += 7) {
      b = this.byte();
      hi |= (b & 0x7f) << shift;
      if (b < 0x80) return [lo >>> 0, hi >>> 0];
    }
    throw new PbfError('varint too long');
  }

  /** uint32/uint64/enum (uint64 exact up to 2^53). */
  uint(): number {
    const [lo, hi] = this.varint64();
    return hi * TWO_32 + lo;
  }

  /** int32 (negative values are sign-extended to 10 bytes on the wire). */
  int32(): number {
    const [lo] = this.varint64();
    return lo | 0;
  }

  bool(): boolean {
    return this.uint() !== 0;
  }

  /** Length-delimited field: returns [start, end) and skips it. */
  bytesRange(): [number, number] {
    const len = this.uint();
    const start = this.pos;
    const end = start + len;
    if (len < 0 || end > this.end) throw new PbfError('length out of range');
    this.pos = end;
    return [start, end];
  }

  string(): string {
    const [s, e] = this.bytesRange();
    return utf8.decode(this.buf.subarray(s, e));
  }

  sub(): PbfReader {
    const [s, e] = this.bytesRange();
    return new PbfReader(this.buf, s, e);
  }

  /** Next field tag, or null at the end. */
  tag(): { field: number; wire: number } | null {
    if (this.pos >= this.end) return null;
    const key = this.uint();
    const field = Math.floor(key / 8);
    const wire = key % 8;
    if (field === 0) throw new PbfError('field number 0');
    return { field, wire };
  }

  skip(wire: number): void {
    switch (wire) {
      case 0:
        this.varint64();
        return;
      case 1:
        this.advance(8);
        return;
      case 2:
        this.bytesRange();
        return;
      case 5:
        this.advance(4);
        return;
      default:
        throw new PbfError(`unsupported wire type ${wire}`);
    }
  }

  private advance(n: number): void {
    if (this.pos + n > this.end) throw new PbfError('truncated fixed field');
    this.pos += n;
  }
}

const utf8 = new TextDecoder('utf-8');

// ─────────────────────────── Message shapes (subset) ───────────────────────────

export interface FeedHeader {
  gtfsRealtimeVersion: string;
  incrementality?: number;
  /** POSIX seconds. */
  timestamp?: number;
}

export interface TripDescriptor {
  tripId?: string;
  routeId?: string;
  directionId?: number;
  startTime?: string;
  startDate?: string;
  /** 0 SCHEDULED, 1 ADDED, 2 UNSCHEDULED, 3 CANCELED. */
  scheduleRelationship?: number;
}

export interface StopTimeEvent {
  delay?: number;
  /** POSIX seconds. */
  time?: number;
}

export interface StopTimeUpdate {
  stopSequence?: number;
  stopId?: string;
  arrival?: StopTimeEvent;
  departure?: StopTimeEvent;
  /** 0 SCHEDULED, 1 SKIPPED, 2 NO_DATA. */
  scheduleRelationship?: number;
}

export interface TripUpdate {
  trip: TripDescriptor;
  stopTimeUpdates: StopTimeUpdate[];
  timestamp?: number;
}

export interface Translation {
  text: string;
  language?: string;
}

export interface EntitySelector {
  agencyId?: string;
  routeId?: string;
  stopId?: string;
}

export interface GtfsAlert {
  activePeriods: Array<{ start?: number; end?: number }>;
  informedEntities: EntitySelector[];
  cause?: number;
  effect?: number;
  url: Translation[];
  headerText: Translation[];
  descriptionText: Translation[];
  severityLevel?: number;
}

export interface FeedEntity {
  id: string;
  isDeleted?: boolean;
  tripUpdate?: TripUpdate;
  alert?: GtfsAlert;
}

export interface FeedMessage {
  header: FeedHeader;
  entities: FeedEntity[];
}

// ─────────────────────────── Decoders ───────────────────────────

function readHeader(r: PbfReader): FeedHeader {
  const h: FeedHeader = { gtfsRealtimeVersion: '' };
  for (let t = r.tag(); t; t = r.tag()) {
    if (t.field === 1 && t.wire === 2) h.gtfsRealtimeVersion = r.string();
    else if (t.field === 2 && t.wire === 0) h.incrementality = r.uint();
    else if (t.field === 3 && t.wire === 0) h.timestamp = r.uint();
    else r.skip(t.wire);
  }
  return h;
}

function readTrip(r: PbfReader): TripDescriptor {
  const d: TripDescriptor = {};
  for (let t = r.tag(); t; t = r.tag()) {
    if (t.field === 1 && t.wire === 2) d.tripId = r.string();
    else if (t.field === 2 && t.wire === 2) d.startTime = r.string();
    else if (t.field === 3 && t.wire === 2) d.startDate = r.string();
    else if (t.field === 4 && t.wire === 0) d.scheduleRelationship = r.uint();
    else if (t.field === 5 && t.wire === 2) d.routeId = r.string();
    else if (t.field === 6 && t.wire === 0) d.directionId = r.uint();
    else r.skip(t.wire);
  }
  return d;
}

function readEvent(r: PbfReader): StopTimeEvent {
  const e: StopTimeEvent = {};
  for (let t = r.tag(); t; t = r.tag()) {
    if (t.field === 1 && t.wire === 0) e.delay = r.int32();
    else if (t.field === 2 && t.wire === 0) e.time = r.uint();
    else r.skip(t.wire);
  }
  return e;
}

function readStopTimeUpdate(r: PbfReader): StopTimeUpdate {
  const u: StopTimeUpdate = {};
  for (let t = r.tag(); t; t = r.tag()) {
    if (t.field === 1 && t.wire === 0) u.stopSequence = r.uint();
    else if (t.field === 2 && t.wire === 2) u.arrival = readEvent(r.sub());
    else if (t.field === 3 && t.wire === 2) u.departure = readEvent(r.sub());
    else if (t.field === 4 && t.wire === 2) u.stopId = r.string();
    else if (t.field === 5 && t.wire === 0) u.scheduleRelationship = r.uint();
    else r.skip(t.wire);
  }
  return u;
}

function readTripUpdate(r: PbfReader): TripUpdate {
  const u: TripUpdate = { trip: {}, stopTimeUpdates: [] };
  for (let t = r.tag(); t; t = r.tag()) {
    if (t.field === 1 && t.wire === 2) u.trip = readTrip(r.sub());
    else if (t.field === 2 && t.wire === 2) u.stopTimeUpdates.push(readStopTimeUpdate(r.sub()));
    else if (t.field === 4 && t.wire === 0) u.timestamp = r.uint();
    else r.skip(t.wire);
  }
  return u;
}

function readTranslated(r: PbfReader): Translation[] {
  const out: Translation[] = [];
  for (let t = r.tag(); t; t = r.tag()) {
    if (t.field === 1 && t.wire === 2) {
      const s = r.sub();
      const tr: Translation = { text: '' };
      for (let u = s.tag(); u; u = s.tag()) {
        if (u.field === 1 && u.wire === 2) tr.text = s.string();
        else if (u.field === 2 && u.wire === 2) tr.language = s.string();
        else s.skip(u.wire);
      }
      out.push(tr);
    } else r.skip(t.wire);
  }
  return out;
}

function readAlert(r: PbfReader): GtfsAlert {
  const a: GtfsAlert = { activePeriods: [], informedEntities: [], url: [], headerText: [], descriptionText: [] };
  for (let t = r.tag(); t; t = r.tag()) {
    if (t.field === 1 && t.wire === 2) {
      const s = r.sub();
      const p: { start?: number; end?: number } = {};
      for (let u = s.tag(); u; u = s.tag()) {
        if (u.field === 1 && u.wire === 0) p.start = s.uint();
        else if (u.field === 2 && u.wire === 0) p.end = s.uint();
        else s.skip(u.wire);
      }
      a.activePeriods.push(p);
    } else if (t.field === 5 && t.wire === 2) {
      const s = r.sub();
      const e: EntitySelector = {};
      for (let u = s.tag(); u; u = s.tag()) {
        if (u.field === 1 && u.wire === 2) e.agencyId = s.string();
        else if (u.field === 2 && u.wire === 2) e.routeId = s.string();
        else if (u.field === 5 && u.wire === 2) e.stopId = s.string();
        else s.skip(u.wire);
      }
      a.informedEntities.push(e);
    } else if (t.field === 6 && t.wire === 0) a.cause = r.uint();
    else if (t.field === 7 && t.wire === 0) a.effect = r.uint();
    else if (t.field === 8 && t.wire === 2) a.url = readTranslated(r.sub());
    else if (t.field === 10 && t.wire === 2) a.headerText = readTranslated(r.sub());
    else if (t.field === 11 && t.wire === 2) a.descriptionText = readTranslated(r.sub());
    else if (t.field === 14 && t.wire === 0) a.severityLevel = r.uint();
    else r.skip(t.wire);
  }
  return a;
}

function readEntity(r: PbfReader): FeedEntity {
  const e: FeedEntity = { id: '' };
  for (let t = r.tag(); t; t = r.tag()) {
    if (t.field === 1 && t.wire === 2) e.id = r.string();
    else if (t.field === 2 && t.wire === 0) e.isDeleted = r.bool();
    else if (t.field === 3 && t.wire === 2) e.tripUpdate = readTripUpdate(r.sub());
    else if (t.field === 5 && t.wire === 2) e.alert = readAlert(r.sub());
    else r.skip(t.wire);
  }
  return e;
}

/** Decodes a whole FeedMessage from `start`; throws PbfError on malformed input or a missing header. */
export function decodeFeed(buf: Uint8Array, start = 0): FeedMessage {
  const r = new PbfReader(buf, start);
  let header: FeedHeader | undefined;
  const entities: FeedEntity[] = [];
  for (let t = r.tag(); t; t = r.tag()) {
    if (t.field === 1 && t.wire === 2) header = readHeader(r.sub());
    else if (t.field === 2 && t.wire === 2) entities.push(readEntity(r.sub()));
    else r.skip(t.wire);
  }
  if (!header) throw new PbfError('no FeedHeader');
  return { header, entities };
}

// ─────────────────────────── Sanitizer ───────────────────────────

/** Bytes scanned for a protobuf start after a non-protobuf prefix. */
export const PREFIX_SCAN_BYTES = 16 * 1024;
/** A header older than this marks the snapshot stale (api-contract §6.2). */
export const MAX_FEED_AGE_S = 600;

export interface SanitizedFeed {
  feed: FeedMessage;
  /** Bytes dropped before the protobuf (0 for a clean file). */
  prefixBytes: number;
  /** header.timestamp older than MAX_FEED_AGE_S at `nowS` (or in the future by more than that). */
  old: boolean;
}

const VERSION_RE = /^\d+\.\d+$/;

function plausible(feed: FeedMessage): boolean {
  return VERSION_RE.test(feed.header.gtfsRealtimeVersion) && (feed.header.timestamp ?? 0) > 0;
}

function tryDecode(buf: Uint8Array, start: number): FeedMessage | null {
  try {
    const feed = decodeFeed(buf, start);
    return plausible(feed) ? feed : null;
  } catch {
    return null;
  }
}

/**
 * Decodes from byte 0; failing that, from every 0x0A (FeedMessage.header tag) offset within the
 * first PREFIX_SCAN_BYTES. A candidate must decode to the end and carry a `gtfs_realtime_version`
 * and a timestamp. A feed that decodes from byte 0 is returned at once (flagged `old` when its
 * header is more than MAX_FEED_AGE_S away from `nowS`): offsets inside a genuine protobuf cannot
 * hold a newer genuine header, so scanning them would only burn CPU. After a prefix, the first
 * candidate that is not old wins; if none is, the first candidate is returned flagged `old`.
 * Null when nothing decodes.
 */
export function sanitizeFeed(buf: Uint8Array, nowS: number): SanitizedFeed | null {
  if (buf.length === 0) return null;
  const isOld = (f: FeedMessage) => Math.abs(nowS - (f.header.timestamp ?? 0)) > MAX_FEED_AGE_S;
  const atZero = tryDecode(buf, 0);
  if (atZero) return { feed: atZero, prefixBytes: 0, old: isOld(atZero) };
  let first: SanitizedFeed | null = null;
  const limit = Math.min(buf.length, PREFIX_SCAN_BYTES);
  for (let i = 1; i < limit; i++) {
    if (buf[i] !== 0x0a) continue;
    const feed = tryDecode(buf, i);
    if (!feed) continue;
    const candidate = { feed, prefixBytes: i, old: isOld(feed) };
    if (!candidate.old) return candidate;
    first ??= candidate;
  }
  return first;
}

/**
 * Keeps the header and as many whole entities as fit in `maxBytes` (fixture trimming; top-level
 * slicing, no re-encoding). `buf` must start with the protobuf (sanitize first).
 */
export function trimFeed(buf: Uint8Array, maxBytes: number): Uint8Array {
  const r = new PbfReader(buf);
  const parts: Array<[number, number]> = [];
  let total = 0;
  for (;;) {
    const at = r.pos;
    const t = r.tag();
    if (!t) break;
    r.skip(t.wire);
    const len = r.pos - at;
    if (t.field !== 1 && total + len > maxBytes) break;
    parts.push([at, r.pos]);
    total += len;
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const [s, e] of parts) {
    out.set(buf.subarray(s, e), o);
    o += e - s;
  }
  return out;
}
