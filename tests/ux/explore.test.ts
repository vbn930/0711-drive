import { afterEach, describe, expect, it, vi } from 'vitest';
import campusMap from '../../src/data/campus-map.json';
import type { CampusMapData } from '../../src/types/map.ts';
import { toWorldMap } from '../../src/geo/coords.ts';
import type { FastTravelDeps } from '../../src/contracts/app.ts';
import {
  BANNER_MS,
  CAMPUS_DISTRICTS,
  CAMPUS_ZONES,
  createDistrictBanner,
  createDistrictTracker,
  createFastTravelMenu,
  createZoneTracker,
  FAST_TRAVEL_POINTS,
  roadPolylinesFromMap,
  zoneContains,
  type ExploreFastTravelMenu,
} from '../../src/explore/index.ts';
import { createFakeDom } from './fakeDom.ts';

const roads = roadPolylinesFromMap(toWorldMap(campusMap as unknown as CampusMapData));
const tracker = () => createDistrictTracker(CAMPUS_DISTRICTS, roads);
/** Inside only the mensa circle / only the informatik circle / outside every zone. */
const MENSA = [-425, -300] as const;
const INFO = [-159, -137] as const;
const NOWHERE = [-700, -700] as const;

afterEach(() => vi.useRealTimers());

describe('district tracker (U2)', () => {
  it('has all seven districts and ten banner zones', () => {
    expect(new Set(CAMPUS_DISTRICTS.map((z) => z.id)).size).toBe(7);
    expect(new Set(CAMPUS_ZONES.map((z) => z.id)).size).toBe(10);
  });

  it('matches road corridors and prefers priority on overlap', () => {
    const t = tracker();
    expect(t.reset(-185, -45, 0)?.id).toBe('sbahn');
    for (const name of ['Universitätsstraße', 'Pfaffenwaldring', 'Allmandring']) {
      const zone = CAMPUS_DISTRICTS.find((z) => z.title === name)!;
      expect(roads.some((r) => r.name === name && r.points.every(([x, z]) => zoneContains(zone, roads, x, z)))).toBe(true);
    }
  });

  it('enters after 0.4 s and ignores brief crossings', () => {
    const t = tracker();
    expect(t.update(...MENSA, 0)).toBeNull();
    expect(t.update(...MENSA, 399)).toBeNull();
    expect(t.update(...MENSA, 400)).toEqual({ id: 'mensa', firstVisit: true, timeMs: 400 });
    expect(t.update(...INFO, 500)).toBeNull();
    expect(t.update(...MENSA, 700)).toBeNull();
    expect(t.update(...INFO, 800)).toBeNull();
    expect(t.current).toBe('mensa');
  });

  it('keeps the current zone within the exit margin', () => {
    const t = tracker();
    t.reset(...MENSA, 0);
    t.update(-425, -339, 100);
    t.update(-425, -339, 1000);
    expect(t.current).toBe('mensa');
    t.update(-425, -345, 1100);
    t.update(-425, -345, 1600);
    expect(t.current).not.toBe('mensa');
  });

  it('applies the 20 s cooldown and reports firstVisit once', () => {
    const t = tracker();
    const events: string[] = [];
    const off = t.onEnter((e) => events.push(`${e.id}:${e.firstVisit}`));
    t.reset(...MENSA, 0);
    t.reset(...INFO, 1000);
    expect(t.reset(...MENSA, 2000)).toBeNull();
    expect(t.current).toBe('mensa');
    t.reset(...NOWHERE, 3000);
    expect(t.current).toBeNull();
    t.reset(...MENSA, 20_000);
    expect(events).toEqual(['mensa:true', 'informatik:true', 'mensa:false']);
    off();
    t.reset(...INFO, 50_000);
    expect(events).toHaveLength(3);
  });

  it('announces the landmark places', () => {
    const t = createZoneTracker(CAMPUS_ZONES, roads);
    expect(t.reset(-296, -116, 0)?.id).toBe('nwz');
    expect(t.reset(-285, -188, 1)?.id).toBe('bibliothek');
    expect(t.reset(9, -260, 2)?.id).toBe('guesthouse');
  });

  it('shows the banner for 3 s', () => {
    vi.useFakeTimers();
    const dom = createFakeDom();
    const t = tracker();
    const banner = createDistrictBanner(dom.hostEl, CAMPUS_DISTRICTS, t);
    t.reset(...MENSA, 0);
    const root = dom.host.children[0];
    expect(root.children[0].textContent).toBe('Mensa Vaihingen');
    vi.advanceTimersByTime(BANNER_MS - 1);
    expect(root.classList.contains('is-visible')).toBe(true);
    vi.advanceTimersByTime(1);
    expect(root.classList.contains('is-visible')).toBe(false);
    banner.dispose();
    expect(dom.host.children).toHaveLength(0);
  });
});

function setupMenu(over: Partial<FastTravelDeps> = {}) {
  const dom = createFakeDom();
  const deps = {
    find: vi.fn((seed) => ({ ...seed, x: seed.x + 1 })),
    ensureLoaded: vi.fn(async () => {}),
    place: vi.fn(),
    activeHalfLength: () => 2.1,
    ...over,
  };
  const onOpen = vi.fn();
  const menu = createFastTravelMenu(dom.hostEl, FAST_TRAVEL_POINTS, deps, onOpen) as ExploreFastTravelMenu;
  const item = (id: string) => dom.host.find((el) => el.dataset.id === id);
  const key = (code: string) => dom.win.dispatch('keydown', { code });
  return { ...dom, deps, onOpen, menu, item, key };
}
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('fast travel (U3)', () => {
  it('lists the eight points with the planned seeds', () => {
    expect(FAST_TRAVEL_POINTS.map((p) => p.id)).toEqual([
      'sbahn', 'nwz', 'informatik', 'mensa', 'bibliothek', 'allmandring', 'guesthouse', 'underpass',
    ]);
    expect(FAST_TRAVEL_POINTS[5].seed).toEqual({ x: -600.1, z: -74.3, heading: -1.53 });
    const t = createZoneTracker(CAMPUS_ZONES, roads);
    for (const [i, p] of FAST_TRAVEL_POINTS.entries()) {
      t.reset(p.seed.x, p.seed.z, i * 30_000);
      expect(t.current, p.id).toBe(p.district);
    }
  });

  it('finds, loads, then places the car', async () => {
    const m = setupMenu();
    m.menu.open();
    await expect(m.menu.travel('mensa')).resolves.toBe(true);
    expect(m.deps.find).toHaveBeenCalledWith(FAST_TRAVEL_POINTS[3].seed, 2.1, 25);
    expect(m.deps.ensureLoaded).toHaveBeenCalledWith(-446, -245);
    expect(m.deps.place).toHaveBeenCalledWith({ x: -446, z: -245, heading: 2.51 });
    expect(m.menu.isOpen).toBe(false);
    expect(m.onOpen.mock.calls).toEqual([[true], [false]]);
  });

  it.each([
    ['no clear pose', { find: () => null }],
    ['load failure', { ensureLoaded: async () => Promise.reject(new Error('offline')) }],
  ])('leaves the car in place on %s', async (_name, over) => {
    const m = setupMenu(over);
    m.menu.open();
    await expect(m.menu.travel('nwz')).resolves.toBe(false);
    expect(m.deps.place).not.toHaveBeenCalled();
    expect(m.menu.isOpen).toBe(true);
  });

  it('abandons a loading travel when closed and rejects double requests', async () => {
    let finish!: () => void;
    const m = setupMenu({ ensureLoaded: () => new Promise<void>((r) => (finish = r)) });
    m.menu.open();
    const first = m.menu.travel('sbahn');
    await expect(m.menu.travel('mensa')).resolves.toBe(false);
    m.menu.close();
    finish();
    await expect(first).resolves.toBe(false);
    expect(m.deps.place).not.toHaveBeenCalled();
  });

  it('is keyboard operable and shields the game from keys while open', async () => {
    const m = setupMenu();
    const game = vi.fn();
    m.win.addEventListener('keydown', game);
    m.key('KeyT');
    expect(m.menu.isOpen).toBe(true);
    m.key('ArrowDown');
    expect(m.doc.activeElement).toBe(m.item('nwz'));
    m.key('Escape');
    expect(m.menu.isOpen).toBe(false);
    expect(game).not.toHaveBeenCalled();
    m.key('KeyT');
    m.key('Digit3');
    await flush();
    expect(m.deps.place).toHaveBeenCalledOnce();
    m.menu.setInputEnabled(false);
    m.key('KeyT');
    expect(m.menu.isOpen).toBe(false);
    m.menu.dispose();
    expect(m.host.children).toHaveLength(0);
  });

  it('ignores the stray click from the tap that opened it', async () => {
    const m = setupMenu();
    m.menu.open();
    m.item('mensa').dispatch('click', { detail: 1 });
    await flush();
    expect(m.deps.place).not.toHaveBeenCalled();
    m.item('mensa').dispatch('pointerdown');
    m.item('mensa').dispatch('click', { detail: 1 });
    await flush();
    expect(m.deps.place).toHaveBeenCalledOnce();
  });
});
