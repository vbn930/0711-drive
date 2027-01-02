import { existsSync, readFileSync } from 'node:fs';
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error plain script module
import { cleanText, productionPanels } from '../../scripts/signs/text.mjs';
// @ts-expect-error plain script module
import { FAST_TRAVEL_SEEDS, gameToWorld as scriptGameToWorld } from '../../scripts/signs/obstacles.mjs';
// @ts-expect-error plain script module
import { closestOnSegment, ringDistance, ringPoints, WORLD_BOUNDS } from '../../scripts/signs/solve.mjs';
import { FAST_TRAVEL_POINTS } from '../../src/explore/fastTravel.ts';
import { gameToWorld } from '../../src/geo/coords.ts';
import { CAP_HEIGHT, layoutSign, splitHouseNumber, SUFFIX_SCALE, type Measure, type TextItem } from '../../src/signs/layout.ts';
import { packFaces } from '../../src/signs/atlas.ts';
import { ATLAS, buildSignGeometry, createSignsLayer, createSignsLayerFromParts, parseSignsAsset } from '../../src/signs/signsLayer.ts';
import type { SignRecord } from '../../src/signs/types.ts';
import { isParody } from '../../src/signs/parodyGeometry.ts';
import { makeObjectGeometry, OBJECT_KINDS } from '../../src/streetFurniture/objects.ts';
import { makeSignGeometry, SIGN_KINDS } from '../../src/streetFurniture/trafficSigns.ts';
import { SCULPTURE_PLACEMENTS, sculptureWorldRing, withSculpturePlacements } from '../../src/sculptures/placements.ts';
import { isSculptureKind } from '../../src/sculptures/models.ts';
// @ts-expect-error plain script module
import { FURNITURE_HULLS, SCULPTURE_PLACEMENTS as CLEARANCE_SCULPTURES, nearestFurniture, panelRectangle, placedHull, polygonDistance } from '../../scripts/signs/clearance.mjs';
import { parseTtf } from './ttf.ts';

const text = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const bytes = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url));
const raw = text('assets/world/signs/signs.json');
// Legacy atlas/research tests are unchanged in scope; generated polygon signs
// have their own original-source, geometry, placement and layer regressions.
const { signs: allSigns } = parseSignsAsset(JSON.parse(raw));
const signs = allSigns.filter((s):s is SignRecord=>!isParody(s));
const fonts = [parseTtf(bytes('assets/world/signs/SignSans-Regular.ttf') as never), parseTtf(bytes('assets/world/signs/SignSans-Bold.ttf') as never)];
const measure: Measure = (value, bold) => fonts[bold ? 1 : 0].width(value);
const roads = JSON.parse(text('assets/world/roads.json')) as { roads: { name: string; halfWidth: number; points: [number, number][] }[] };
const footprints = (JSON.parse(text('assets/world/colliders.json')) as { footprints: [number, number[][]][] }).footprints.map(([, rings]) => ringPoints(rings[0]));
const lines = (sign: SignRecord) => sign.panels.flatMap((p) => p.lines);
/** Points across the width of a sign, where its posts and panel ends are. */
const across = (sign: SignRecord): [number, number][] => {
  const half = sign.type === 'street_name_plate' ? 0 : Math.min(sign.width, 2.6) / 2;
  return [-half, 0, half].map((o) => [sign.x + Math.cos(sign.yaw) * o, sign.z - Math.sin(sign.yaw) * o]);
};

describe('sign wording', () => {
  it('keeps only lines read from the sign; others stay as blank places', () => {
    const { panels, readLines } = productionPanels([
      { text: 'Universität Stuttgart', style: 'header_regular', status: 'read' },
      { text: 'Guessed institute', style: 'body', status: 'matched' },
      { text: '[two lines unreadable]', style: 'body', status: 'unread' },
      { text: '[Right blade] → Zentrum/S-Bahn [S-Bahn icon]', style: 'body', status: 'read' },
    ]);
    expect(readLines).toBe(2);
    expect(panels.map((p: { part: string | null }) => p.part)).toEqual([null, 'right']);
    expect(panels[0].lines).toEqual([{ style: 'header_regular', text: 'Universität Stuttgart' }, { style: 'body' }, { style: 'body' }]);
    expect(panels[1].lines).toEqual([{ style: 'body', text: '→ Zentrum/S-Bahn' }]);
    expect(cleanText('[Right board: campus map icon + →] Eingang ETI 2')).toBe('Eingang ETI 2 →');
  });

  // Reviewers can opt into this check with their own research file.
  const suppliedPath = process.env.CAMPUS_SIGNS_JSON;
  const privatePath = suppliedPath && existsSync(suppliedPath) ? suppliedPath : undefined;

  it.skipIf(!privatePath)('matches the read lines of the research file exactly', () => {
    const source = JSON.parse(readFileSync(privatePath!, 'utf8')) as { signs: { id: string; lines: { text: string; status: string }[] }[] };
    const byId = new Map(source.signs.map((s) => [s.id, s]));
    for (const sign of signs) {
      const read = byId.get(sign.id)!.lines.filter((l) => l.status === 'read').map((l) => cleanText(l.text)).filter(Boolean);
      expect(lines(sign).flatMap((l) => (l.text ? [l.text] : [])), sign.id).toEqual(read);
    }
  });

  it('ships no research fields, detector positions, photo links or layout notes', () => {
    expect(raw).not.toMatch(/mapillary|panoramax|wikimedia|https?:\/\/(?!www\.)|source_photo|evidence|second_reading|candidate|position_source|facing_deg|"status"|"lon"|"lat"/i);
    for (const sign of signs) {
      expect(sign.facing).toBe('estimated');
      for (const line of lines(sign)) expect(Object.keys(line).every((k) => k === 'style' || k === 'text')).toBe(true);
      for (const line of lines(sign)) expect(line.text ?? '').not.toMatch(/[[\]]/);
      expect(lines(sign).some((l) => l.text), sign.id).toBe(true);
    }
  });

  it('takes nothing but wording, size and colour from the research records', () => {
    const script = text('scripts/build-signs.mjs');
    const used = [...script.matchAll(/\bsource\.([a-z_]+)/gi)].map((m) => m[1]);
    expect(new Set(used)).toEqual(new Set(['lines', 'size_estimate_m', 'colors', 'colours']));
    expect(script).toMatch(/const \{ id, type \} = source;/);
  });
});

describe('sign placement', () => {
  it('has unique signs inside the world', () => {
    expect(new Set(signs.map((s) => s.id)).size).toBe(signs.length);
    for (const s of signs) {
      expect(s.x, s.id).toBeGreaterThan(WORLD_BOUNDS.minX);
      expect(s.x, s.id).toBeLessThan(WORLD_BOUNDS.maxX);
      expect(s.z, s.id).toBeGreaterThan(WORLD_BOUNDS.minZ);
      expect(s.z, s.id).toBeLessThan(WORLD_BOUNDS.maxZ);
    }
  });

  it('keeps posts off every road and gravel track', () => {
    for (const sign of signs) {
      if (sign.mount === 'overpass') {
        expect(sign.elevation, sign.id).toBeGreaterThanOrEqual(4);
        continue;
      }
      for (const p of across(sign)) {
        for (const road of roads.roads) {
          for (let i = 1; i < road.points.length; i++) {
            expect(closestOnSegment(p, road.points[i - 1], road.points[i]).d, `${sign.id} on ${road.name}`).toBeGreaterThan(road.halfWidth);
          }
        }
      }
    }
  }, 30_000);

  it('keeps every sign out of the buildings', () => {
    for (const sign of signs) {
      if (sign.mount === 'overpass') continue;
      for (const p of across(sign)) {
        for (const ring of footprints) expect(ringDistance(p, ring), sign.id).toBeGreaterThan(sign.mount === 'facade' ? 0 : 0.2);
      }
    }
  }, 30_000);

  it('leaves the fast-travel arrivals free', () => {
    expect(FAST_TRAVEL_SEEDS).toEqual(FAST_TRAVEL_POINTS.map((p) => [p.seed.x, p.seed.z]));
    expect(scriptGameToWorld([12, -34])).toEqual(gameToWorld(12, -34));
    for (const s of signs) for (const p of FAST_TRAVEL_POINTS) {
      if (s.mount !== 'overpass') expect(Math.hypot(s.x - p.seed.x, s.z - p.seed.z), `${s.id} ${p.id}`).toBeGreaterThan(8);
    }
  });

  it('clears every whole panel width from street furniture and sculptures by 0.3 m in plan', () => {
    const asset = JSON.parse(text('assets/world/street-furniture.json'));
    const rows = Object.values(withSculpturePlacements(asset).zones).flat() as { kind: string; x: number; z: number; heading: number; id?: string; osmNodeId?: string }[];
    const hull = (kind: string): [number, number][] => {
      const geometry = isSculptureKind(kind) ? null : Object.hasOwn(FURNITURE_HULLS, kind) && (OBJECT_KINDS as readonly string[]).includes(kind)
        ? makeObjectGeometry(kind as never, 'near')
        : makeSignGeometry(kind as never, 'near');
      if (!geometry) return [];
      const positions = geometry.getAttribute('position');
      const points = Array.from({ length: positions.count }, (_, i): [number, number] => [positions.getX(i), positions.getZ(i)])
        .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      const unique = points.filter((p, i) => !i || Math.hypot(p[0] - points[i - 1][0], p[1] - points[i - 1][1]) > 1e-6);
      const cross = (o: [number, number], a: [number, number], b: [number, number]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
      const lower: [number, number][] = [];
      for (const p of unique) { while (lower.length >= 2 && cross(lower.at(-2)!, lower.at(-1)!, p) <= 1e-9) lower.pop(); lower.push(p); }
      const upper: [number, number][] = [];
      for (const p of unique.slice().reverse()) { while (upper.length >= 2 && cross(upper.at(-2)!, upper.at(-1)!, p) <= 1e-9) upper.pop(); upper.push(p); }
      return lower.slice(0, -1).concat(upper.slice(0, -1));
    };
    const localHulls = new Map(rows.filter((row) => !isSculptureKind(row.kind)).map((row) => [row.kind, hull(row.kind)]));
    const obstacles = rows.map((row) => {
      let poly: [number, number][];
      if (isSculptureKind(row.kind)) poly = sculptureWorldRing(row as never);
      else {
        const local = localHulls.get(row.kind);
        if (!local?.length) throw new Error(`No plan hull for street furniture kind ${row.kind}`);
        const c = Math.cos(row.heading), s = Math.sin(row.heading);
        poly = local.map(([lx, lz]) => [row.x + lx * c + lz * s, row.z - lx * s + lz * c]);
      }
      return { id: row.id ?? `${row.kind}@${row.x},${row.z}`, kind: row.kind, poly, bounds: { minX: 0, maxX: 0, minZ: 0, maxZ: 0 } };
    });
    for (const obstacle of obstacles) {
      const xs = obstacle.poly.map((p) => p[0]), zs = obstacle.poly.map((p) => p[1]);
      obstacle.bounds = { minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) };
    }
    const failures: string[] = [];
    for (const sign of signs) {
      const width = sign.type === 'white_guide_post' ? Math.min(sign.width, 1.1) : sign.type === 'bus_sbahn_sign' ? Math.max(0.6, sign.width) : sign.width;
      const rect = panelRectangle({ x: sign.x, z: sign.z, yaw: sign.yaw, width, panelShift: sign.panelShiftM ?? 0, depth: 0.04 });
      const hit = nearestFurniture(rect, obstacles, 10);
      if (hit && hit.distance < 0.3 - 1e-6) failures.push(`${sign.id}: ${hit.distance.toFixed(3)} m from ${hit.kind} ${hit.id}`);
    }
    expect(failures, failures.join('\n')).toEqual([]);
  }, 30_000);

  it('keeps the generator plan hulls in sync with the game models and runtime sculptures', () => {
    const hull = (kind: string): [number, number][] => {
      const geometry = (OBJECT_KINDS as readonly string[]).includes(kind) ? makeObjectGeometry(kind as never, 'near') : makeSignGeometry(kind as never, 'near');
      const positions = geometry.getAttribute('position');
      const points = Array.from({ length: positions.count }, (_, i): [number, number] => [positions.getX(i), positions.getZ(i)])
        .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      const unique = points.filter((p, i) => !i || Math.hypot(p[0] - points[i - 1][0], p[1] - points[i - 1][1]) > 1e-6);
      const cross = (o: [number, number], a: [number, number], b: [number, number]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
      const lower: [number, number][] = [];
      for (const p of unique) { while (lower.length >= 2 && cross(lower.at(-2)!, lower.at(-1)!, p) <= 1e-9) lower.pop(); lower.push(p); }
      const upper: [number, number][] = [];
      for (const p of unique.slice().reverse()) { while (upper.length >= 2 && cross(upper.at(-2)!, upper.at(-1)!, p) <= 1e-9) upper.pop(); upper.push(p); }
      return lower.slice(0, -1).concat(upper.slice(0, -1));
    };
    for (const kind of [...OBJECT_KINDS, ...SIGN_KINDS]) {
      const expected = hull(kind);
      const actual = FURNITURE_HULLS[kind] as [number, number][];
      expect(actual, kind).toHaveLength(expected.length);
      for (const p of expected) expect(Math.min(...actual.map((q) => Math.hypot(q[0] - p[0], q[1] - p[1]))), `${kind} ${p}`).toBeLessThan(1e-3);
      for (const q of actual) expect(Math.min(...expected.map((p) => Math.hypot(q[0] - p[0], q[1] - p[1]))), `${kind} ${q}`).toBeLessThan(1e-3);
    }
    expect(CLEARANCE_SCULPTURES.map((s) => [s.kind, s.x, s.z, s.heading])).toEqual(SCULPTURE_PLACEMENTS.map((s) => [s.kind, s.x, s.z, s.heading]));
    expect(polygonDistance([[0, 0], [1, 0], [1, 1], [0, 1]], placedHull('postBollard', 2, 0.5, 0))).toBeGreaterThan(0.9);
  });
});

describe('sign layout', () => {
  const layouts = signs.map((sign) => ({ sign, layout: layoutSign(sign, measure) }));

  it('has a glyph for every character in both weights', () => {
    for (const s of signs) for (const line of lines(s)) for (const ch of line.text ?? '') {
      for (const font of fonts) expect(font.has(ch), `${s.id} ${ch}`).toBe(true);
    }
  });

  it('keeps all lettering on its panel and large enough to read', () => {
    for (const { sign, layout } of layouts) {
      const items = layout.panels.flatMap((p) => p.face.items.map((item) => ({ item, face: p.face })));
      const shown = items.filter((i) => i.item.kind === 'text').map((i) => (i.item as TextItem).text).join(' ');
      for (const line of lines(sign)) for (const word of (line.text ?? '').match(/[\p{L}]{2,}/gu) ?? []) expect(shown, `${sign.id} lost ${word}`).toContain(word);
      for (const { item, face } of items) {
        if (item.kind !== 'text') continue;
        const label = `${sign.id} "${item.text}"`;
        const left = item.align === 'center' ? item.x - item.width / 2 : item.align === 'right' ? item.x - item.width : item.x;
        const box = item.rotated
          ? { x0: item.x - item.size * CAP_HEIGHT, x1: item.x, y0: item.y - item.width, y1: item.y }
          : { x0: left, x1: left + item.width, y0: item.y - item.size * CAP_HEIGHT, y1: item.y };
        expect(box.x0, label).toBeGreaterThanOrEqual(-1e-3);
        expect(box.y0, label).toBeGreaterThanOrEqual(-1e-3);
        expect(box.x1, label).toBeLessThanOrEqual(face.w + 1e-3);
        expect(box.y1, label).toBeLessThanOrEqual(face.h + 1e-3);
        expect(item.size, label).toBeGreaterThan(0.018);
      }
    }
  });

  it('sets house-number letters at 40 % of the digit height', () => {
    expect(splitHouseNumber('30B')).toEqual({ main: '30', suffix: 'B', tail: '' });
    expect(splitHouseNumber('6 A,B')).toEqual({ main: '6', suffix: 'A,B', tail: '' });
    expect(splitHouseNumber('62-')).toEqual({ main: '62', suffix: '', tail: '-' });
    const panel = layouts.find((l) => l.sign.id === 'NP-19')!.layout.panels[0].face.items.filter((i): i is TextItem => i.kind === 'text');
    const digits = panel.find((i) => i.text === '30')!;
    expect(panel.find((i) => i.text === 'B')!.size / digits.size).toBeCloseTo(SUFFIX_SCALE, 5);
  });

  it('fits one atlas per profile without overlaps', () => {
    const faces = layouts.flatMap((l) => l.layout.panels.map((p) => p.face));
    for (const [profile, spec] of Object.entries(ATLAS)) {
      const packing = packFaces(faces, spec.width, spec.height, spec.pixelsPerMetre);
      expect(packing.pixelsPerMetre, profile).toBeGreaterThan(spec.pixelsPerMetre * 0.6);
      const boxes = [...packing.regions, packing.white];
      for (let i = 0; i < boxes.length; i++) {
        const a = boxes[i];
        expect(a.x + a.w).toBeLessThanOrEqual(spec.width);
        expect(a.y + a.h).toBeLessThanOrEqual(spec.height);
        for (let j = i + 1; j < boxes.length; j++) {
          const b = boxes[j];
          expect(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h).toBe(false);
        }
      }
    }
  });

  it('draws one mesh per chunk, unmirrored, and hides it beyond the range', () => {
    const material = new THREE.MeshStandardMaterial();
    const entries = layouts.map(({ sign, layout }) => ({ sign, geometry: buildSignGeometry(sign, layout, () => [0, 0, 1, 1], [0, 0, 0, 0], () => 0) }));
    // First triangle of the front face: top left, bottom left, bottom right as the reader sees it.
    for (const { sign, geometry } of entries) {
      const at = (i: number) => new THREE.Vector3().fromArray(geometry.position, i * 3);
      const normal = new THREE.Vector3(Math.sin(sign.yaw), 0, Math.cos(sign.yaw));
      const right = new THREE.Vector3().crossVectors(normal.clone().negate(), new THREE.Vector3(0, 1, 0));
      expect(at(2).sub(at(1)).dot(right), sign.id).toBeGreaterThan(0);
      expect(at(0).y, sign.id).toBeGreaterThan(at(1).y);
      expect(new THREE.Triangle(at(0), at(1), at(2)).getNormal(new THREE.Vector3()).dot(normal), sign.id).toBeGreaterThan(0.99);
    }
    const layer = createSignsLayerFromParts(entries, material, 1, 100);
    const sign = signs[0];
    const chunk = { id: 'c', originX: Math.floor(sign.x / 250) * 250, originZ: Math.floor(sign.z / 250) * 250, size: 250, stride: 1 as const };
    const mesh = layer.mount(chunk) as THREE.Mesh;
    expect(mesh).toBeInstanceOf(THREE.Mesh);
    expect(mesh.geometry.getAttribute('position').count).toBeGreaterThan(0);
    layer.update(sign.x, sign.z, 1);
    expect(mesh.visible).toBe(true);
    layer.update(sign.x + 5_000, sign.z, 1);
    expect(mesh.visible).toBe(false);
    layer.unmount('c');
    layer.dispose();
  });
});

describe('sign font resource lifetime', () => {
  afterEach(() => vi.unstubAllGlobals());

  function mockAtlasDom(failData = false, failDraw = false) {
    class MockFont {
      async load() { return this; }
    }
    const registered = new Set<MockFont>();
    const ctx = {
      fillRect: vi.fn(() => {
        if (failDraw) throw new Error('injected canvas draw failure');
      }),
      save: vi.fn(), restore: vi.fn(), beginPath: vi.fn(), rect: vi.fn(), clip: vi.fn(),
      translate: vi.fn(), rotate: vi.fn(), arc: vi.fn(), fill: vi.fn(), fillText: vi.fn(),
      measureText: (value: string) => ({ width: 100 * measure(value, false) }),
    };
    vi.stubGlobal('FontFace', MockFont);
    vi.stubGlobal('document', {
      fonts: registered,
      createElement: () => ({ getContext: () => ctx }),
    });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.endsWith('.json')
      ? { ok: !failData, status: 404, json: async () => ({ ...JSON.parse(raw), signs: signs.slice(0, 1) }) }
      : { ok: true, arrayBuffer: async () => new ArrayBuffer(8) }));
    return { registered, ctx };
  }

  const heightSampler = { heightAt: () => 0, sample: () => null, contains: () => true };

  it('does not retain FontFaces after successful atlas creation or reboot', async () => {
    const { registered, ctx } = mockAtlasDom();
    for (let i = 0; i < 3; i++) {
      const layer = await createSignsLayer('/', heightSampler, 'mobile', 1);
      expect(registered.size).toBe(0);
      layer.dispose();
    }
    expect(ctx.fillText).toHaveBeenCalled();
  });

  it('does not retain FontFaces when sign data fails', async () => {
    const { registered } = mockAtlasDom(true);
    await expect(createSignsLayer('/', heightSampler, 'mobile', 1)).rejects.toThrow('Campus sign data failed');
    expect(registered.size).toBe(0);
  });

  it('unregisters FontFaces after atlas draw failure', async () => {
    const { registered } = mockAtlasDom(false, true);
    await expect(createSignsLayer('/', heightSampler, 'mobile', 1)).rejects.toThrow('injected canvas draw failure');
    expect(registered.size).toBe(0);
  });
});
