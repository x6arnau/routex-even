// FGC GTFS-RT → Arrival[] goldens (testing §3.1): the recorded trip-updates file, processed as
// the Worker does, at its capture time.
import { describe, expect, it } from 'vitest';
import { stationIndex } from '../../../server/lib/data';
import { fgcGolden, serializeGolden } from '../golden';
import { fgcBytes, fgcCapturedAt } from '../realtime-fixtures';

const STOPS = ['GR', 'PR', 'PC', 'SR', 'PE', 'TB', 'GR1'];

describe('recorded FGC trip updates → goldens (tests/fixtures/expected/realtime)', () => {
  it.each(STOPS)('fgc-%s', async (stop) => {
    const golden = fgcGolden(fgcBytes('tripupdates-clean.pb'), stop, fgcCapturedAt(), stationIndex);
    expect(golden).toBeDefined();
    await expect(serializeGolden(golden)).toMatchFileSnapshot(`../../fixtures/expected/realtime/fgc-${stop}.json`);
  });

  it('the ft3-gracia boarding station has an L6 train to Sarrià in the recorded snapshot', () => {
    const golden = fgcGolden(fgcBytes('tripupdates-clean.pb'), 'GR', fgcCapturedAt(), stationIndex);
    expect(golden?.data.some((a) => a.line === 'L6' && a.headsign === 'Sarrià')).toBe(true);
  });
});
