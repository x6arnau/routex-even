// runtime/map-frames.ts (slice 9): compose never waits for a map frame; minimap redraws follow
// the thresholds (page entry at once, then ≥ 3 s and moved > 4 px); the overview draws on open,
// refreshes ≤ 1 per 10 s while moving and reports only the changed tiles; prefetch once per
// itinerary. Logs carry no coordinates.
import { describe, expect, it } from 'vitest';
import type { HudScreenView, OverviewView, WalkView } from '../../../src/glasses/types';
import { MemoryTileStore, TileLoader, type DecodedTile } from '../../../src/map/tiles';
import { MapFrames } from '../../../src/runtime/map-frames';
import { walkEast, walker, walking, walkToStation } from '../engine/walk-helpers';
import { fixtureFetcher } from '../map/helpers';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const walkView = (status: 'ready' | 'frozen' = 'ready') => ({ screen: 'walk', minimap: { status, png: null } }) as unknown as HudScreenView;
const overviewView = () => {
  const blank = { status: 'ready' as const, png: null };
  return { screen: 'overview', tiles: [blank, blank, blank, blank] } as unknown as HudScreenView;
};

function setup(loader: TileLoader | null = null) {
  let real = 0;
  let renders = 0;
  const logs: string[] = [];
  const frames = new MapFrames({
    loader,
    requestRender: () => (renders += 1),
    log: (l) => logs.push(l),
    warn: (l) => logs.push(`WARN ${l}`),
    realNow: () => real,
  });
  return {
    frames,
    logs,
    renders: () => renders,
    at(ms: number) {
      real = ms;
    },
    /** Composes once per real second up to `ms` (the render loop does at least that while walking). */
    async run(ms: number, view: () => HudScreenView, state: Parameters<MapFrames['fill']>[1], zoom = 0) {
      while (real + 1_000 <= ms) {
        real += 1_000;
        frames.fill(view(), state, zoom);
        await flush();
      }
      real = ms;
      frames.fill(view(), state, zoom);
      await flush();
    },
  };
}

/** A loader whose loads finish only on `release()` (a slow tile fetch). */
function slowLoader() {
  const pending: (() => void)[] = [];
  const loader = {
    source: null,
    loadAll: () => new Promise<DecodedTile[]>((resolve) => pending.push(() => resolve([]))),
    prefetch: async () => 0,
  } as unknown as TileLoader;
  return {
    loader,
    pending: () => pending.length,
    async release() {
      pending.shift()!();
      await flush();
    },
  };
}

describe('MapFrames minimap', () => {
  it('first frame on page entry, then only past the thresholds', async () => {
    const w = walker(walking());
    walkEast(w, 0, 14);
    const m = setup();
    const first = m.frames.fill(walkView(), w.state) as WalkView;
    expect(first.minimap?.png).toBeNull(); // never waits for the frame
    await flush();
    expect(m.renders()).toBe(1);
    expect(m.logs[0]).toMatch(/^minimap frame n=1 reason=first moved=0\.0 turned=0\.0 dtMs=- tiles=0\/\d+ src=icgc heading=(up|north) frozen=0 entrance=0 bytes=\d+ ms=\d+$/);

    m.at(1_000);
    const second = m.frames.fill(walkView(), w.state) as WalkView;
    expect(second.minimap?.png?.length).toBeGreaterThan(100);
    // 1.4 m more (< 4 px at z16) after 3 s: no frame.
    walkEast(w, 15.4, 15.4);
    await m.run(3_500, () => walkView(), w.state);
    expect(m.logs.filter((l) => l.startsWith('minimap frame')).length).toBe(1);
    // 20 m more (~11 px): a frame.
    walkEast(w, 16.8, 36);
    await m.run(4_000, () => walkView(), w.state);
    const frames = m.logs.filter((l) => l.startsWith('minimap frame'));
    expect(frames.length).toBe(2);
    expect(frames[1]).toMatch(/reason=moved moved=\d+\.\d turned=\d+\.\d dtMs=4000 /);
    expect(Number(frames[1].match(/moved=([\d.]+)/)![1])).toBeGreaterThan(4);
    // No coordinates in the logs.
    expect(m.logs.join('\n')).not.toMatch(/41\.\d{3}|2\.1\d{3}/);
  });

  it('page entry after a gap redraws at once (reason=first)', async () => {
    const w = walker(walking());
    walkEast(w, 0, 14);
    const m = setup();
    m.frames.fill(walkView(), w.state);
    await flush();
    m.at(30_000);
    expect((m.frames.fill(walkView(), w.state) as WalkView).minimap?.png).toBeNull();
    await flush();
    expect(m.logs.filter((l) => l.startsWith('minimap frame')).map((l) => l.match(/reason=(\w+)/)![1])).toEqual(['first', 'first']);
  });

  it('page entry while a draw from the previous visit is still running: no stale frame, then a fresh first frame', async () => {
    const w = walker(walking());
    walkEast(w, 0, 14);
    const slow = slowLoader();
    const m = setup(slow.loader);
    m.frames.fill(walkView(), w.state);
    await slow.release();
    m.at(1_000);
    expect((m.frames.fill(walkView(), w.state) as WalkView).minimap?.png).not.toBeNull();
    // Moved on: a redraw starts and hangs on its tiles.
    walkEast(w, 15.4, 60);
    await m.run(5_000, () => walkView(), w.state);
    expect(slow.pending()).toBe(1);
    // The page was left and is entered again while that draw still runs: nothing shown.
    m.at(30_000);
    expect((m.frames.fill(walkView(), w.state) as WalkView).minimap?.png).toBeNull();
    // The old draw lands: still nothing (it belongs to the previous visit); a reason=first draw starts.
    await slow.release();
    m.at(30_200);
    expect((m.frames.fill(walkView(), w.state) as WalkView).minimap?.png).toBeNull();
    expect(slow.pending()).toBe(1);
    await slow.release();
    m.at(30_400);
    expect((m.frames.fill(walkView(), w.state) as WalkView).minimap?.png).not.toBeNull();
    expect(m.logs.filter((l) => l.startsWith('minimap frame')).map((l) => l.match(/reason=(\w+)/)![1])).toEqual(['first', 'moved', 'first']);
  });

  it('frozen (GPS lost): one frame for the hollow marker, then none', async () => {
    const w = walker(walking());
    walkEast(w, 0, 14);
    const m = setup();
    m.frames.fill(walkView(), w.state);
    await flush();
    await m.run(3_000, () => walkView('frozen'), w.state);
    walkEast(w, 15.4, 60);
    await m.run(9_000, () => walkView('frozen'), w.state);
    const reasons = m.logs.filter((l) => l.startsWith('minimap frame')).map((l) => `${l.match(/reason=(\w+)/)![1]}:${l.match(/frozen=(\d)/)![1]}`);
    expect(reasons).toEqual(['first:0', 'scene:1']);
  });
});

describe('MapFrames overview', () => {
  it('draws four tiles on open, then ≤ 1 refresh per 10 s with only the changed tiles', async () => {
    const w = walker(walking(walkToStation()));
    walkEast(w, 0, 14);
    const m = setup();
    expect((m.frames.fill(overviewView(), w.state) as OverviewView).tiles[0].png).toBeNull();
    await flush();
    const open = m.frames.fill(overviewView(), w.state) as OverviewView;
    expect(open.tiles.every((t) => (t.png?.length ?? 0) > 50)).toBe(true);
    expect(m.logs.find((l) => l.startsWith('overview frame'))).toMatch(/^overview frame n=1 reason=first zoom=0 changed=tileNW,tileNE,tileSW,tileSE first=tile\w+ dtMs=- tiles=\d+\/\d+ src=\w+ streets=[01]$/);
    // Moving, but inside 10 s: nothing new.
    walkEast(w, 15.4, 120);
    await m.run(5_000, overviewView, w.state);
    expect(m.logs.filter((l) => l.startsWith('overview frame')).length).toBe(1);
    await m.run(11_000, overviewView, w.state);
    const refresh = m.logs.filter((l) => l.startsWith('overview frame'))[1];
    expect(refresh).toMatch(/reason=moved zoom=0 changed=/);
    const changed = refresh.match(/changed=(\S+)/)![1];
    expect(changed === 'none' ? 0 : changed.split(',').length).toBeLessThan(4);
  });

  it('overview re-entry while a draw is running shows nothing until a frame of this visit lands', async () => {
    const w = walker(walking(walkToStation()));
    walkEast(w, 0, 14);
    const slow = slowLoader();
    const m = setup(slow.loader);
    m.frames.fill(overviewView(), w.state);
    await slow.release();
    m.at(500);
    expect((m.frames.fill(overviewView(), w.state) as OverviewView).tiles[0].png).not.toBeNull();
    // A zoom draw hangs, the page is left and entered again.
    m.at(1_000);
    m.frames.fill(overviewView(), w.state, 1);
    m.at(20_000);
    expect((m.frames.fill(overviewView(), w.state, 1) as OverviewView).tiles[0].png).toBeNull();
    await slow.release();
    m.at(20_200);
    expect((m.frames.fill(overviewView(), w.state, 1) as OverviewView).tiles[0].png).toBeNull();
    await slow.release();
    m.at(20_400);
    expect((m.frames.fill(overviewView(), w.state, 1) as OverviewView).tiles[0].png).not.toBeNull();
    const frames = m.logs.filter((l) => l.startsWith('overview frame'));
    expect(frames).toHaveLength(3);
    expect(frames[2]).toMatch(/reason=first zoom=1 changed=tileNW,tileNE,tileSW,tileSE/);
    // Only the draws above: no extra redraw once the visit's frame is in.
    m.at(21_000);
    m.frames.fill(overviewView(), w.state, 1);
    expect(slow.pending()).toBe(0);
  });

  it('S5 → S4 → S5 within the page gap is still a new visit (fresh fit, nothing stale shown)', async () => {
    const w = walker(walking(walkToStation()));
    walkEast(w, 0, 14);
    const m = setup();
    m.frames.fill(overviewView(), w.state);
    await flush();
    m.at(500);
    expect((m.frames.fill(overviewView(), w.state) as OverviewView).tiles[0].png).not.toBeNull();
    m.at(800);
    m.frames.fill(walkView(), w.state);
    await flush();
    m.at(1_200);
    expect((m.frames.fill(overviewView(), w.state) as OverviewView).tiles[0].png).toBeNull();
    await flush();
    expect(m.logs.filter((l) => l.startsWith('overview frame')).map((l) => l.match(/reason=(\w+)/)![1])).toEqual(['first', 'first']);
    expect(m.logs.filter((l) => l.startsWith('minimap frame')).map((l) => l.match(/reason=(\w+)/)![1])).toEqual(['first']);
  });

  it('a zoom change redraws at once', async () => {
    const w = walker(walking(walkToStation()));
    walkEast(w, 0, 14);
    const m = setup();
    m.frames.fill(overviewView(), w.state, 0);
    await flush();
    await m.run(1_000, overviewView, w.state, 1);
    expect(m.logs.filter((l) => l.startsWith('overview frame')).map((l) => l.match(/zoom=(\d)/)![1])).toEqual(['0', '1']);
  });
});

describe('MapFrames prefetch', () => {
  it('prefetches the walk corridor once per itinerary, ICGC only', async () => {
    const fetcher = fixtureFetcher();
    const loader = new TileLoader({ fetcher, store: new MemoryTileStore(200) });
    const w = walker(walking(walkToStation()));
    walkEast(w, 0, 3);
    const m = setup(loader);
    m.frames.fill(walkView(), w.state);
    m.frames.fill(walkView(), w.state);
    await flush();
    await flush();
    expect(m.logs.filter((l) => l.startsWith('tiles prefetch')).length).toBe(1);
    expect(fetcher.calls.length).toBeGreaterThan(0);
    expect(fetcher.calls.every((c) => c.startsWith('icgc/16/'))).toBe(true);
  });
});
