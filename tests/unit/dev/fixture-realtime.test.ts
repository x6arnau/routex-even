// Dev fixture client, real time: a recorded iMetro / GTFS-RT answer while the fake clock is within
// 10 min of its capture, else synthetic arrivals; L9/L10 always `[]`, as the real Worker answers.
import { describe, expect, it } from 'vitest';
import { FixtureData, loadScenario, RECORDED_REALTIME_WINDOW_MS } from '../../../src/dev/fixture-client';
import { checkpointView, replayScenario } from '../../../src/dev/scenario-runner';
import { realtimeKey, step } from '../../../src/engine/journey';

const gracia = new FixtureData(await loadScenario('ft3-gracia'));
const recorded = gracia.set.realtime['fgc-GR'];

describe('fixture client real time', () => {
  it('serves the recorded FGC snapshot near its capture time (past trains dropped)', () => {
    const now = recorded.fetchedAt + 60_000;
    const res = gracia.arrivals({ agency: 'FGC', stopId: 'GR' }, now);
    expect(res.source).toBe('fgc-gtfsrt');
    expect(res.fetchedAt).toBe(recorded.fetchedAt);
    expect(res.data.every((a) => a.realtime && a.at >= now - 30_000)).toBe(true);
    expect(res.data.length).toBeLessThanOrEqual(recorded.data.length);
    expect(Math.abs(gracia.startMs - recorded.fetchedAt)).toBeLessThan(RECORDED_REALTIME_WINDOW_MS);
  });

  it('falls back to synthetic arrivals more than 10 min away from the capture', () => {
    gracia.plan(gracia.startMs);
    const now = recorded.fetchedAt + RECORDED_REALTIME_WINDOW_MS + 60_000;
    const res = gracia.arrivals({ agency: 'FGC', stopId: 'GR' }, now);
    expect(res.fetchedAt).toBe(now);
    expect(res.data.some((a) => a.line === 'L6' && a.headsign === 'Sarrià')).toBe(true);
    expect(res.source).toBe('fgc-gtfsrt');
  });

  it('L9S: `[]` like the real Worker, recorded or not; the engine then shows the schedule', async () => {
    const ft5 = new FixtureData(await loadScenario('ft5'));
    ft5.plan(ft5.startMs);
    const away = ft5.arrivals({ agency: 'TMB', stationCode: '916' }, ft5.startMs);
    expect(away.data).toEqual([]);
    expect(away.source).toBe('tmb-imetro');
    const rec = ft5.set.realtime['metro-916'];
    expect(rec.data).toEqual([]);
    expect(ft5.arrivals({ agency: 'TMB', stationCode: '916' }, rec.fetchedAt).data).toEqual([]);
  });
});

describe('FT5 L9S on the production path (empty iMetro answer)', async () => {
  const ft5 = new FixtureData(await loadScenario('ft5'));
  const transfer = replayScenario(ft5, 'TRANSFER');

  it('S9 shows a single scheduled `~` time, the itinerary departure', () => {
    expect(transfer.reached).toBe(true);
    const leg = transfer.state.itinerary!.legs[transfer.state.legIndex];
    expect(leg.line).toBe('L9S');
    expect(transfer.state.arrivals[realtimeKey(transfer.state.legIndex, leg)]?.arrivals).toEqual([]);
    const view = checkpointView(ft5, transfer);
    expect(view.screen).toBe('transfer');
    if (view.screen !== 'transfer') return;
    expect(view.arrivals).toEqual([{ at: leg.start, realtime: false }]);
  });

  it('S7 after the click: still a single `~` time (no "luego" list from estimates)', () => {
    const waiting = step(transfer.state, { type: 'confirm', now: transfer.now + 1000 });
    expect(waiting.state.name).toBe('WAITING');
    const view = checkpointView(ft5, { ...transfer, state: waiting.state, now: transfer.now + 1000 });
    expect(view.screen).toBe('platform');
    if (view.screen !== 'platform') return;
    expect(view.arrivals).toHaveLength(1);
    expect(view.arrivals[0].realtime).toBe(false);
  });
});
