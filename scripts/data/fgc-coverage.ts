// Manual live probe of FGC GTFS-RT line coverage (data-sources Open check 5). Two ODS requests
// (records + file) per run; refuses to run when the daily quota is below 20 % unless --force.
// Prints only counts, prefix length and quota: no trip ids, no coordinates.
// Usage: npx tsx scripts/data/fgc-coverage.ts [--force]
import { fgcPatterns } from '../../server/lib/data';
import { sanitizeFeed } from '../../server/lib/gtfs-rt';
import { ODS_BASE, QUOTA_LOW_SHARE, safeFileUrl } from '../../server/lib/snapshot';
import { attributedShare, buildFgcSnapshot, FGC_TRIP_UPDATES } from '../../server/providers/fgc-gtfsrt';

const UA = { 'User-Agent': 'Routex/0.1 coverage probe (+https://github.com/x6arnau/routex-even)' };
const force = process.argv.includes('--force');

function quota(res: Response): { limit: number; remaining: number } {
  return { limit: Number(res.headers.get('x-ratelimit-limit') ?? NaN), remaining: Number(res.headers.get('x-ratelimit-remaining') ?? NaN) };
}

async function main(): Promise<void> {
  const rec = await fetch(`${ODS_BASE}/${FGC_TRIP_UPDATES}/records?limit=1`, { headers: UA });
  const q = quota(rec);
  console.log(`ODS records: HTTP ${rec.status}, quota ${q.remaining}/${q.limit}`);
  if (rec.status === 429) throw new Error('ODS quota exhausted (429); try after 00:00 UTC');
  if (!force && q.remaining < q.limit * QUOTA_LOW_SHARE) throw new Error('quota below 20 %: not downloading the file (use --force)');
  const url = safeFileUrl(((await rec.json()) as { results?: Array<{ file?: { url?: string } }> }).results?.[0]?.file?.url);
  if (!url) throw new Error('no file url in the ODS records answer');
  const file = await fetch(url, { headers: UA });
  const bytes = new Uint8Array(await file.arrayBuffer());
  const nowS = Math.floor(Date.now() / 1000);
  const s = sanitizeFeed(bytes, nowS);
  console.log(`file: HTTP ${file.status}, ${bytes.length} bytes, quota ${quota(file).remaining}/${quota(file).limit}`);
  if (!s) throw new Error('feed undecodable (PHP/HTML only or truncated)');
  console.log(`PHP prefix: ${s.prefixBytes} bytes; header age ${nowS - (s.feed.header.timestamp ?? 0)} s${s.old ? ' (OLD)' : ''}; ${s.feed.entities.length} entities`);

  const { coverage } = buildFgcSnapshot(s.feed);
  const withV1 = coverage.line + coverage.v1Ambiguous + coverage.mixed;
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  console.log(`trips ${coverage.total}: one v1 line ${coverage.line}, v1-ambiguous ${coverage.v1Ambiguous}, v1+S/R ${coverage.mixed}, S/R only ${coverage.other}, unmatched ${coverage.unmatched}`);
  console.log(`trip-id key narrowed ${coverage.byTripKey} trips; keys ignored (contradicted a stop sequence): ${coverage.distrustedKeys}`);
  console.log(`attributed ${coverage.line + coverage.v1Ambiguous}/${withV1} trips with an L-line candidate: ${pct(attributedShare(coverage))} (gate ≥ 90%)`);

  // Stop sequences alone, for comparison: outbound trips end at an L-only terminus (end
  // anchoring works); inbound trips on a shared trunk stay ambiguous without the trip-id key.
  const seqOnly = buildFgcSnapshot(s.feed, { ...fgcPatterns, tripKeys: {} }).coverage;
  console.log(`stop sequences alone: ${seqOnly.line + seqOnly.v1Ambiguous}/${seqOnly.line + seqOnly.v1Ambiguous + seqOnly.mixed} (${pct(attributedShare(seqOnly))})`);
}

main().catch((error: unknown) => {
  console.error(`fgc-coverage failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
