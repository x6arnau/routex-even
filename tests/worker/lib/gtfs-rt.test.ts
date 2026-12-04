// GTFS-RT reader and PHP-prefix sanitizer (testing §3.2 F1–F5; architecture §9.5).
import { describe, expect, it } from 'vitest';
import { decodeFeed, MAX_FEED_AGE_S, PbfReader, sanitizeFeed, trimFeed } from '../../../server/lib/gtfs-rt';
import { fgcBytes, fgcCapturedAt, fgcMeta } from '../realtime-fixtures';

const NOW_S = Math.floor(fgcCapturedAt() / 1000);
const clean = fgcBytes('tripupdates-clean.pb');
const enc = new TextEncoder();

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** Varint encoder for the reader tests. */
function varint(n: bigint): number[] {
  const out: number[] = [];
  let v = BigInt.asUintN(64, n);
  do {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v) b |= 0x80;
    out.push(b);
  } while (v);
  return out;
}

describe('protobuf reader', () => {
  it('reads uint64 seconds and negative int32 delays (10-byte varints)', () => {
    const buf = new Uint8Array([...varint(1796414582n), ...varint(-90n), ...varint(2n ** 52n + 7n)]);
    const r = new PbfReader(buf);
    expect(r.uint()).toBe(1796414582);
    expect(r.int32()).toBe(-90);
    expect(r.uint()).toBe(2 ** 52 + 7);
    expect(r.done).toBe(true);
  });

  it('throws on truncated varints and out-of-range lengths', () => {
    expect(() => new PbfReader(new Uint8Array([0x80, 0x80])).uint()).toThrow();
    expect(() => decodeFeed(new Uint8Array([0x0a, 0x7f, 0x01]))).toThrow();
    expect(() => decodeFeed(new Uint8Array([0x0b, 0x00]))).toThrow(); // wire type 3
  });
});

describe('FeedMessage decoding (recorded FGC trip updates)', () => {
  const feed = decodeFeed(clean);
  const meta = fgcMeta<{ headerTimestamp: number; entities: number }>('tripupdates-clean.meta.json');

  it('reads the header and every entity', () => {
    expect(feed.header.gtfsRealtimeVersion).toBe('1.0');
    expect(feed.header.timestamp).toBe(meta.headerTimestamp);
    expect(feed.entities).toHaveLength(meta.entities);
  });

  it('finds trip updates with platform stop ids and absolute times, and no route_id (Verified 2026-12-04)', () => {
    const tus = feed.entities.flatMap((e) => (e.tripUpdate ? [e.tripUpdate] : []));
    expect(tus.length).toBeGreaterThan(20);
    expect(tus.every((t) => t.trip.routeId === undefined)).toBe(true);
    const stops = tus.flatMap((t) => t.stopTimeUpdates);
    expect(stops.every((u) => /^[A-Z]{2}\d$/.test(u.stopId ?? ''))).toBe(true);
    const times = stops.map((u) => u.arrival?.time ?? u.departure?.time ?? 0);
    expect(times.every((t) => t > 1.7e9 && t < 2e9)).toBe(true);
  });
});

describe('sanitizer (testing §3.2)', () => {
  const reference = decodeFeed(clean);

  it('F1 clean file: decodes from byte 0', () => {
    const s = sanitizeFeed(clean, NOW_S);
    expect(s?.prefixBytes).toBe(0);
    expect(s?.old).toBe(false);
    expect(s?.feed).toEqual(reference);
  });

  it('F2 real capture with the PHP warning prefix: strips 1,367 bytes (1,366 of HTML + newline)', () => {
    const bytes = fgcBytes('tripupdates-php-prefix.pb');
    const meta = fgcMeta<{ headerTimestamp: number; prefixBytes: number }>('tripupdates-php-prefix.meta.json');
    expect(new TextDecoder().decode(bytes.subarray(0, 6))).toBe('<br />');
    const s = sanitizeFeed(bytes, meta.headerTimestamp + 60);
    expect(s?.prefixBytes).toBe(meta.prefixBytes);
    expect(s?.feed.header.timestamp).toBe(meta.headerTimestamp);
    expect(s?.feed.entities.length).toBeGreaterThan(50);
  });

  it.each([0, 1366, 5000])('F3 synthetic HTML prefix of %i bytes: same entities as the clean file', (n) => {
    const s = sanitizeFeed(fgcBytes(`tripupdates-prefix-${n}.pb`), NOW_S);
    expect(s?.prefixBytes).toBe(n);
    expect(s?.feed).toEqual(reference);
  });

  it('F3 leading whitespace', () => {
    const s = sanitizeFeed(concat(enc.encode('\n \r\n\t'), clean), NOW_S);
    expect(s?.prefixBytes).toBe(5);
    expect(s?.feed).toEqual(reference);
  });

  it('F4 HTML only: nothing decodes', () => {
    expect(sanitizeFeed(enc.encode('<br />\n<b>Warning</b>: something\n<html><body>Service unavailable</body></html>\n'), NOW_S)).toBeNull();
  });

  it('F5 empty or truncated body: nothing decodes', () => {
    expect(sanitizeFeed(new Uint8Array(0), NOW_S)).toBeNull();
    expect(sanitizeFeed(clean.subarray(0, Math.floor(clean.length / 2)), NOW_S)).toBeNull();
    expect(sanitizeFeed(clean.subarray(0, 9), NOW_S)).toBeNull();
  });

  it('does not look past the first 16 KiB for a start', () => {
    // '<' (0x3C) is tag 7 with the invalid wire type 4, so byte 0 cannot start a message.
    expect(sanitizeFeed(concat(new Uint8Array(17 * 1024).fill(0x3c), clean), NOW_S)).toBeNull();
    expect(sanitizeFeed(concat(new Uint8Array(15 * 1024).fill(0x3c), clean), NOW_S)?.prefixBytes).toBe(15 * 1024);
  });

  it('flags a header older than 10 minutes', () => {
    const s = sanitizeFeed(clean, (reference.header.timestamp ?? 0) + MAX_FEED_AGE_S + 1);
    expect(s?.old).toBe(true);
    expect(s?.feed).toEqual(reference);
  });

  it('a feed that decodes from byte 0 is taken even when old: offsets inside it are not scanned', () => {
    // An old feed whose only entity id holds the bytes of a fresh feed: the old scan went on to
    // the 0x0A inside and returned that "fresh" inner message with a bogus prefix.
    const FRESH = NOW_S;
    const header = (ts: number) => [0x0a, 3, ...enc.encode('1.0'), 0x18, ...varint(BigInt(ts))];
    const fresh = [0x0a, header(FRESH).length, ...header(FRESH)];
    const entity = [0x0a, fresh.length, ...fresh];
    const oldHeader = header(FRESH - MAX_FEED_AGE_S - 600);
    const buf = new Uint8Array([0x0a, oldHeader.length, ...oldHeader, 0x12, entity.length, ...entity]);
    const innerAt = buf.length - fresh.length;
    expect(sanitizeFeed(buf.subarray(innerAt), FRESH)?.old).toBe(false); // the inner bytes are a fresh feed
    const s = sanitizeFeed(buf, FRESH);
    expect(s?.prefixBytes).toBe(0);
    expect(s?.old).toBe(true);
    expect(s?.feed.entities).toHaveLength(1);
  });

  it('trimFeed keeps the header and whole entities under the byte budget', () => {
    const trimmed = trimFeed(clean, 4000);
    expect(trimmed.length).toBeLessThanOrEqual(4000 + 64);
    const feed = decodeFeed(trimmed);
    expect(feed.header).toEqual(reference.header);
    expect(feed.entities).toEqual(reference.entities.slice(0, feed.entities.length));
    expect(feed.entities.length).toBeGreaterThan(0);
  });
});
