import { afterEach, describe, expect, it, vi } from 'vitest';
import campusMap from '../../src/data/campus-map.json';
import type { CampusMapData } from '../../src/types/map.ts';
import { toWorldMap } from '../../src/geo/coords.ts';
import type { DistrictId, FastTravelDeps, FastTravelId } from '../../src/contracts/app.ts';
import {
  BANNER_MS,
  CAMPUS_DISTRICTS,
  CAMPUS_ZONES,
  createDistrictBanner,
  createDistrictTracker,
  createEdgeNotice,
  createFastTravelMenu,
  createZoneTracker,
  createZoneBanner,
  EDGE_NOTICE_COOLDOWN_MS,
  EDGE_NOTICE_MS,
  EDGE_NOTICE_TEXT,
  FAST_TRAVEL_GROUPS,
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
const NOWHERE = [-1600, -1600] as const;

afterEach(() => vi.useRealTimers());

describe('district tracker (U2 & U5)', () => {
  it('has all fourteen districts and twenty-one banner zones', () => {
    const expectedIds: DistrictId[] = [
      'sbahn', 'universitaetsstrasse', 'pfaffenwaldring', 'mensa',
      'informatik', 'allmandring', 'campuswald',
      'nwz', 'bibliothek', 'guesthouse',
      'fraunhofer', 'hdm', 'hlrs', 'dlr_mpa',
      'arena2036', 'sportzentrum', 'iswa_bandtaele', 'pfaffenwald_west',
      'greenteam', 'fkfs', 'dachswald',
    ];
    expect(new Set(CAMPUS_DISTRICTS.map((z) => z.id)).size).toBe(14);
    expect(new Set(CAMPUS_ZONES.map((z) => z.id)).size).toBe(21);
    expect(new Set(CAMPUS_ZONES.map((z) => z.id))).toEqual(new Set(expectedIds));
    for (const z of CAMPUS_ZONES) {
      expect(z.title.length, z.id).toBeGreaterThan(0);
      expect(z.subtitle.length, z.id).toBeGreaterThan(0);
      expect(z.shapes.length, z.id).toBeGreaterThan(0);
      expect(Number.isFinite(z.priority), z.id).toBe(true);
    }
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

  it('refreshes the visual same-zone arrival label without creating an entry or moving the cooldown',()=>{
    vi.useFakeTimers();
    const dom=createFakeDom(),t=createZoneTracker(CAMPUS_ZONES,roads),events:string[]=[];
    t.onEnter(e=>events.push(e.id+':'+e.firstVisit));
    const banner=createZoneBanner(dom.hostEl,CAMPUS_ZONES,t);
    expect(t.reset(...MENSA,0)?.firstVisit).toBe(true);
    vi.advanceTimersByTime(BANNER_MS);
    const root=dom.host.children[0];
    expect(root.classList.contains('is-visible')).toBe(false);
    expect(t.reset(...MENSA,6000)).toBeNull();
    banner.refresh(t.current!);
    expect(root.classList.contains('is-visible')).toBe(true);
    expect(root.children[0].textContent).toBe('Mensa Vaihingen');
    expect(events).toEqual(['mensa:true']);
    t.reset(...INFO,10000);
    // The driving cooldown still uses the original entry at t=0, not the
    // visual refresh at t=6000; no additional achievement event was emitted.
    expect(t.reset(...MENSA,20000)?.firstVisit).toBe(false);
    expect(events).toEqual(['mensa:true','informatik:true','mensa:false']);
    banner.dispose();
  });

  it('announces the v0.2 and v0.3 landmark places and resolves overlaps by priority (U5)', () => {
    const t = createZoneTracker(CAMPUS_ZONES, roads);
    expect(t.reset(-296, -116, 0)?.id).toBe('nwz');
    expect(t.reset(-285, -188, 1)?.id).toBe('bibliothek');
    expect(t.reset(9, -260, 2)?.id).toBe('guesthouse');
    // New v0.3 zones & priority checks on overlapping polygons:
    // HdM overlaps Allmandring south edge -> HdM wins (20 > 15).
    expect(t.reset(-500, 200, 3)?.id).toBe('hdm');
    // Fraunhofer overlaps Allmandring south edge -> Fraunhofer wins (20 > 15).
    expect(t.reset(-700, 230, 4)?.id).toBe('fraunhofer');
    // HLRS sits south of Fraunhofer at Nobelstraße 19 -> HLRS (25).
    expect(t.reset(-820, 520, 5)?.id).toBe('hlrs');
    // Sportzentrum / Allmandring IV south -> sportzentrum (20 > 15).
    expect(t.reset(-1050, 380, 6)?.id).toBe('sportzentrum');
    // Allmandring IV north (outside sportzentrum/fraunhofer/hdm) -> allmandring (15).
    expect(t.reset(-1050, 20, 7)?.id).toBe('allmandring');
    // DLR & MPA overrides Campuswald (20 > 5).
    expect(t.reset(-426, -543, 8)?.id).toBe('dlr_mpa');
    // ARENA2036 overrides Campuswald (25 > 5).
    expect(t.reset(-150, -560, 9)?.id).toBe('arena2036');
    // ISWA overrides Pfaffenwald West (25 > 10 > 5).
    expect(t.reset(-1456, -890, 10)?.id).toBe('iswa_bandtaele');
    // Pfaffenwald West overrides Campuswald (10 > 5).
    expect(t.reset(-1200, -600, 11)?.id).toBe('pfaffenwald_west');
    // Pfaffenwald North falls into Campuswald (5).
    expect(t.reset(-476, -809, 12)?.id).toBe('campuswald');
    // New eastern column: Greenteam hall, FKFS/Rennteam and Dachswald.
    expect(t.reset(291, -651, 13)?.id).toBe('greenteam');
    expect(t.reset(424, -695, 14)?.id).toBe('fkfs');
    expect(t.reset(430, 120, 15)?.id).toBe('dachswald');
  });

  it('shows the banner for 3 s for both v0.2 and new v0.3 zones', () => {
    vi.useFakeTimers();
    const dom = createFakeDom();
    const t = createZoneTracker(CAMPUS_ZONES, roads);
    const banner = createDistrictBanner(dom.hostEl, CAMPUS_ZONES, t);
    t.reset(...MENSA, 0);
    const root = dom.host.children[0];
    expect(root.children[0].textContent).toBe('Mensa Vaihingen');
    vi.advanceTimersByTime(BANNER_MS - 1);
    expect(root.classList.contains('is-visible')).toBe(true);
    vi.advanceTimersByTime(1);
    expect(root.classList.contains('is-visible')).toBe(false);

    t.reset(-667, 413, 5000);
    expect(root.children[0].textContent).toBe('Fraunhofer-Institutszentrum');
    expect(root.classList.contains('is-visible')).toBe(true);
    vi.advanceTimersByTime(BANNER_MS);
    expect(root.classList.contains('is-visible')).toBe(false);

    banner.dispose();
    expect(dom.host.children).toHaveLength(0);
  });

  it('hides the banner when the current zone changes without an announcement (R7)', () => {
    vi.useFakeTimers();
    const dom = createFakeDom();
    const t = createZoneTracker(CAMPUS_ZONES, roads);
    const banner = createDistrictBanner(dom.hostEl, CAMPUS_ZONES, t);
    const root = dom.host.children[0];

    // Mensa -> ISWA -> Mensa within 20 s cooldown: ISWA banner must hide on return to Mensa.
    t.reset(...MENSA, 0);
    expect(root.children[0].textContent).toBe('Mensa Vaihingen');
    expect(root.classList.contains('is-visible')).toBe(true);

    t.reset(-1456, -890, 1000);
    expect(root.children[0].textContent).toBe('ISWA · Bandtäle');
    expect(root.classList.contains('is-visible')).toBe(true);

    expect(t.reset(...MENSA, 2000)).toBeNull();
    expect(t.current).toBe('mensa');
    expect(root.classList.contains('is-visible')).toBe(false);

    // Leaving all zones (current -> null) also hides an active banner.
    t.reset(-667, 413, 3000);
    expect(root.classList.contains('is-visible')).toBe(true);
    t.reset(...NOWHERE, 4000);
    expect(t.current).toBeNull();
    expect(root.classList.contains('is-visible')).toBe(false);

    banner.dispose();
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

describe('fast travel (U3 & U5)', () => {
  it('lists all 14 points with the planned seeds inside their districts', () => {
    const expected: FastTravelId[] = [
      'sbahn', 'nwz', 'informatik', 'mensa', 'bibliothek', 'allmandring', 'guesthouse', 'underpass',
      'allmandring_west', 'fraunhofer', 'hlrs', 'dlr_mpa', 'iswa', 'pfaffenwald',
    ];
    expect(FAST_TRAVEL_POINTS.map((p) => p.id)).toEqual(expected);
    expect(FAST_TRAVEL_POINTS[5].seed).toEqual({ x: -600.1, z: -74.3, heading: -1.53 });
    expect(FAST_TRAVEL_GROUPS.flatMap((g) => g.ids)).toEqual(expected);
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
    expect(m.deps.ensureLoaded).toHaveBeenCalledWith(-446, -245, expect.any(AbortSignal));
    expect(m.deps.place).toHaveBeenCalledWith({ x: -446, z: -245, heading: 2.51 });
    expect(m.menu.isOpen).toBe(false);
    expect(m.onOpen.mock.calls).toEqual([[true], [false]]);
  });

  it('rechecks the destination after loading swaps building colliders', async () => {
    const seed = FAST_TRAVEL_POINTS[3].seed;
    const initial = { ...seed, x: seed.x + 1 };
    const arrival = { ...seed, x: seed.x + 2 };
    const find = vi.fn().mockReturnValueOnce(initial).mockReturnValue(arrival);
    const m = setupMenu({ find });
    m.menu.open();
    await expect(m.menu.travel('mensa')).resolves.toBe(true);
    expect(m.deps.ensureLoaded).toHaveBeenCalledWith(initial.x, initial.z, expect.any(AbortSignal));
    expect(find).toHaveBeenCalledTimes(3);
    expect(m.deps.ensureLoaded).toHaveBeenCalledWith(arrival.x,arrival.z, expect.any(AbortSignal));
    expect(m.deps.place).toHaveBeenCalledWith(arrival);
    expect(m.deps.place).not.toHaveBeenCalledWith(initial);
  });

  it('does not teleport when the destination becomes blocked during loading', async () => {
    const find = vi.fn().mockReturnValueOnce(FAST_TRAVEL_POINTS[3].seed).mockReturnValueOnce(null);
    const m = setupMenu({ find });
    m.menu.open();
    await expect(m.menu.travel('mensa')).resolves.toBe(false);
    expect(m.deps.place).not.toHaveBeenCalled();
    expect(m.menu.isOpen).toBe(true);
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

  it('aborts a loading trip on close and starts a second trip immediately', async () => {
    let firstSignal: AbortSignal | undefined;
    const ensureLoaded = vi.fn((_x: number, _z: number, signal?: AbortSignal) => {
      if (!firstSignal) {
        firstSignal = signal;
        return new Promise<void>((_, reject) => {
          signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
        });
      }
      return Promise.resolve();
    });
    const m = setupMenu({ ensureLoaded });
    m.menu.open();
    const first = m.menu.travel('sbahn');
    await flush();
    expect(firstSignal?.aborted).toBe(false);
    m.menu.close();
    expect(firstSignal?.aborted).toBe(true);
    await expect(first).resolves.toBe(false);
    expect(m.deps.place).not.toHaveBeenCalled();
    m.menu.open();
    await expect(m.menu.travel('mensa')).resolves.toBe(true);
    expect(m.deps.place).toHaveBeenCalledTimes(1);
  });

  it('supports keys 1-9 for the primary nine and arrow keys / click for all 14 (U5)', async () => {
    const m = setupMenu();
    const game = vi.fn();
    m.win.addEventListener('keydown', game);

    // Groups rendered with shortcuts 1-9 on first nine and none on 10-14.
    expect(m.item('sbahn').dataset.shortcut).toBe('1');
    expect(m.item('allmandring_west').dataset.shortcut).toBe('9');
    expect(m.item('fraunhofer').dataset.shortcut).toBeUndefined();
    expect(m.item('pfaffenwald').dataset.shortcut).toBeUndefined();

    m.key('KeyT');
    expect(m.menu.isOpen).toBe(true);
    // Arrow through all 14 items to reach the last item ('pfaffenwald').
    for (let i = 0; i < 13; i++) m.key('ArrowDown');
    expect(m.doc.activeElement).toBe(m.item('pfaffenwald'));
    // One more ArrowDown focuses Close, then wraps back to sbahn.
    m.key('ArrowDown');
    expect(m.doc.activeElement?.classList.contains('fast-travel-close')).toBe(true);
    m.key('ArrowDown');
    expect(m.doc.activeElement).toBe(m.item('sbahn'));

    m.key('Escape');
    expect(m.menu.isOpen).toBe(false);
    expect(game).not.toHaveBeenCalled();

    // Key 9 travels to allmandring_west.
    m.key('KeyT');
    m.key('Digit9');
    await flush();
    expect(m.deps.place).toHaveBeenCalledWith({ x: -1087.5, z: 256.1, heading: 1.78 });

    // Click/tap reaches items beyond 9 (e.g. pfaffenwald).
    m.key('KeyT');
    m.item('pfaffenwald').dispatch('pointerdown');
    m.item('pfaffenwald').dispatch('click', { detail: 1 });
    await flush();
    expect(m.deps.place).toHaveBeenCalledWith({ x: -544.6, z: -858.2, heading: 3.0 });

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
    m.item('mensa').dispatch('click', { detail: 0, pointerType: 'touch' });
    m.item('mensa').dispatch('click', { detail: 0, sourceCapabilities: { firesTouchEvents: true } });
    m.item('mensa').dispatch('pointerdown', { pointerId: 2 });
    m.item('mensa').dispatch('pointercancel', { pointerId: 2 });
    m.item('mensa').dispatch('click', { detail: 0, pointerType: 'touch' });
    await flush();
    expect(m.deps.place).not.toHaveBeenCalled();
    expect(m.menu.isOpen).toBe(true);
    m.item('mensa').dispatch('pointerdown');
    m.item('mensa').dispatch('click', { detail: 1 });
    await flush();
    expect(m.deps.place).toHaveBeenCalledOnce();
    m.menu.open();
    m.item('mensa').dispatch('click', { detail: 0, pointerType: '', pointerId: -1 });
    await flush();
    expect(m.deps.place).toHaveBeenCalledTimes(2);
  });
});

describe('campus boundary edge notice (U5)', () => {
  it('shows a non-blocking toast for 2 s on perimeter hits with a 6 s cooldown', () => {
    vi.useFakeTimers();
    const dom = createFakeDom();
    const notice = createEdgeNotice(dom.hostEl);
    const el = dom.host.children[0];
    expect(el.textContent).toBe(EDGE_NOTICE_TEXT);
    expect(el.attributes.role).toBe('status');

    // Non-perimeter barriers do not trigger the toast.
    expect(notice.update('building', 1000)).toBe(false);
    expect(notice.update('gate', 1500)).toBe(false);
    expect(notice.update(null, 1600)).toBe(false);
    expect(notice.isVisible).toBe(false);

    // First perimeter hit displays for 2 s.
    expect(notice.update('perimeter', 2000)).toBe(true);
    expect(notice.isVisible).toBe(true);
    expect(el.classList.contains('is-visible')).toBe(true);

    vi.advanceTimersByTime(EDGE_NOTICE_MS - 1);
    expect(notice.isVisible).toBe(true);
    vi.advanceTimersByTime(1);
    expect(notice.isVisible).toBe(false);
    expect(el.classList.contains('is-visible')).toBe(false);

    // Within 6 s cooldown: suppressed.
    expect(EDGE_NOTICE_COOLDOWN_MS).toBe(6_000);
    expect(notice.update('perimeter', 7_999)).toBe(false);
    expect(notice.isVisible).toBe(false);

    // At 6 s cooldown boundary: shows again.
    expect(notice.update('perimeter', 8_000)).toBe(true);
    expect(notice.isVisible).toBe(true);

    // R5: road-end barriers (`prop:edge-barrier:*`) also trigger the boundary notice.
    vi.advanceTimersByTime(EDGE_NOTICE_MS);
    expect(notice.isVisible).toBe(false);
    expect(notice.update('prop:edge-barrier:12', 14_000)).toBe(true);
    expect(notice.isVisible).toBe(true);
    expect(notice.update('prop:edge-barrier:12', 15_000)).toBe(false);
    expect(notice.update('prop:edge-barrier:0', 20_000)).toBe(true);

    notice.dispose();
    expect(notice.isVisible).toBe(false);
    expect(dom.host.children).toHaveLength(0);
  });
});
