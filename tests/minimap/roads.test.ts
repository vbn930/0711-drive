import { afterEach, describe, expect, it } from 'vitest';
import campusMapRaw from '../../src/data/campus-map.json';
import type { CampusRoadsAsset, RoadPolyline } from '../../src/contracts/app.ts';
import type { CampusMapData } from '../../src/types/map.ts';
import { toWorldMap } from '../../src/geo/coords.ts';
import { MINIMAP_PALETTE, mountCampusMinimap } from '../../src/ui/campusMinimap.ts';

const worldMap = toWorldMap(campusMapRaw as unknown as CampusMapData);

/** Synthetic 56-chunk campus-roads/0.1 fixture (~900 polylines: ~3x v0.2 density). */
function buildSyntheticRoadsAsset(roadCount = 600, trackCount = 300): CampusRoadsAsset {
  const roads: RoadPolyline[] = [];
  for (let i = 0; i < roadCount; i++) {
    const x0 = -1480 + ((i * 73) % 1680);
    const z0 = -480 + ((i * 59) % 1200);
    const main = i % 5 === 0;
    roads.push({
      name: main ? `Arterial ${i}` : `Service ${i}`,
      halfWidth: main ? 3.5 : 2.25,
      closed: false,
      surface: 'road',
      points: [
        [x0, z0],
        [x0 + 40, z0 + 18],
        [x0 + 75, z0 + 25],
      ],
    });
  }
  for (let i = 0; i < trackCount; i++) {
    const x0 = -1480 + ((i * 67) % 1680);
    const z0 = -1230 + ((i * 43) % 700);
    roads.push({
      name: `Pfaffenwald Track ${i}`,
      halfWidth: 1.75,
      closed: false,
      surface: 'gravel',
      points: [
        [x0, z0],
        [x0 + 35, z0 + 22],
        [x0 + 68, z0 + 10],
      ],
    });
  }
  return {
    schema: 'campus-roads/0.1',
    attribution: 'OpenStreetMap contributors (synthetic test fixture)',
    license: 'ODbL 1.0',
    sourceSha256: '0'.repeat(64),
    roads,
    parkingAreas: [
      [-600, 120, -560, 120, -560, 155, -600, 155],
      [-920, 350, -870, 350, -870, 390, -920, 390],
    ],
    edgeBarriers: [
      { x: -1496, z: -200, nx: -1, nz: 0, width: 6 },
      { x: 246, z: -300, nx: 1, nz: 0, width: 8 },
    ],
  };
}

interface RecordedStroke {
  strokeStyle: string;
  lineWidth: number;
  dash: number[];
}

function createFakeCanvasEnv() {
  const strokesByCanvas = new Map<unknown, RecordedStroke[]>();
  const drawImagesByCanvas = new Map<unknown, number>();

  class FakeCanvasElement {
    width = 0;
    height = 0;
    clientWidth = 144;
    clientHeight = 144;
    style: Record<string, string> = {};
    private attrs = new Map<string, string>();
    private ctx: Record<string, unknown>;

    constructor() {
      const strokes: RecordedStroke[] = [];
      strokesByCanvas.set(this, strokes);
      drawImagesByCanvas.set(this, 0);
      let dash: number[] = [];
      const self = this;
      const ctx: Record<string, unknown> = {
        strokeStyle: '',
        fillStyle: '',
        lineWidth: 1,
        lineJoin: 'miter',
        lineCap: 'butt',
        font: '',
        textAlign: 'left',
        textBaseline: 'alphabetic',
        save() {},
        restore() {
          dash = [];
        },
        clearRect() {},
        fillRect() {},
        strokeRect() {},
        beginPath() {},
        closePath() {},
        moveTo() {},
        lineTo() {},
        arc() {},
        fill() {},
        fillText() {},
        translate() {},
        rotate() {},
        scale() {},
        setLineDash(next: number[]) {
          dash = [...next];
        },
        stroke() {
          strokes.push({
            strokeStyle: String(ctx.strokeStyle),
            lineWidth: Number(ctx.lineWidth),
            dash: [...dash],
          });
        },
        drawImage() {
          drawImagesByCanvas.set(self, (drawImagesByCanvas.get(self) ?? 0) + 1);
        },
      };
      this.ctx = ctx;
    }

    getContext(kind: string) {
      return kind === '2d' ? this.ctx : null;
    }
    getAttribute(name: string) {
      return this.attrs.get(name) ?? null;
    }
    setAttribute(name: string, value: string) {
      this.attrs.set(name, value);
    }
    removeAttribute(name: string) {
      this.attrs.delete(name);
    }
    remove() {}
  }

  const createdCanvases: FakeCanvasElement[] = [];
  const origDocument = globalThis.document;
  const origWindow = globalThis.window;
  const origResizeObserver = globalThis.ResizeObserver;
  const origHTMLCanvas = globalThis.HTMLCanvasElement;

  (globalThis as any).HTMLCanvasElement = FakeCanvasElement;
  (globalThis as any).document = {
    createElement(tag: string) {
      if (tag !== 'canvas') throw new Error(`unexpected tag ${tag}`);
      const c = new FakeCanvasElement();
      createdCanvases.push(c);
      return c;
    },
  };
  (globalThis as any).window = {
    devicePixelRatio: 2,
    matchMedia: () => ({
      addEventListener() {},
      removeEventListener() {},
    }),
  };
  (globalThis as any).ResizeObserver = class {
    observe() {}
    disconnect() {}
  };

  return {
    target: new FakeCanvasElement(),
    createdCanvases,
    strokesByCanvas,
    drawImagesByCanvas,
    restore() {
      (globalThis as any).document = origDocument;
      (globalThis as any).window = origWindow;
      (globalThis as any).ResizeObserver = origResizeObserver;
      (globalThis as any).HTMLCanvasElement = origHTMLCanvas;
    },
  };
}

let env: ReturnType<typeof createFakeCanvasEnv> | null = null;
afterEach(() => {
  env?.restore();
  env = null;
});

describe('campus minimap v0.3 roads asset & static caching', () => {
  it('distinguishes paved roads from dashed forest tracks and caches static layer across updates', () => {
    env = createFakeCanvasEnv();
    const asset = buildSyntheticRoadsAsset(600, 300);

    const t0 = performance.now();
    const minimap = mountCampusMinimap(env.target as unknown as HTMLElement, worldMap, {
      roadsAsset: asset,
    });
    const staticBuildMs = performance.now() - t0;

    // Offscreen layer canvas is the first canvas created by mountCampusMinimap.
    const layer = env.createdCanvases[0];
    expect(layer).toBeDefined();
    const staticStrokes = env.strokesByCanvas.get(layer)!;

    const gravelStroke = staticStrokes.find((s) => s.strokeStyle === MINIMAP_PALETTE.forestTrackFill);
    const mainRoadStroke = staticStrokes.find((s) => s.strokeStyle === MINIMAP_PALETTE.mainRoadFill);
    const minorRoadStroke = staticStrokes.find((s) => s.strokeStyle === MINIMAP_PALETTE.minorRoadFill);
    expect(gravelStroke).toBeDefined();
    expect(gravelStroke!.dash.length).toBe(2);
    expect(mainRoadStroke).toBeDefined();
    expect(mainRoadStroke!.dash).toEqual([]);
    expect(minorRoadStroke).toBeDefined();
    expect(minorRoadStroke!.dash).toEqual([]);
    expect(gravelStroke!.strokeStyle).not.toBe(mainRoadStroke!.strokeStyle);

    // Static layer was drawn once; now drive 200 frames across the 56-chunk campus.
    const strokesBeforeUpdates = staticStrokes.length;
    const tUpdate0 = performance.now();
    for (let i = 0; i < 200; i++) {
      minimap.update({ x: -1400 + i * 8, z: -1100 + i * 9, heading: i * 0.05 });
    }
    const updatesMs = performance.now() - tUpdate0;

    // Static layer was NEVER re-drawn during 200 pose updates (O(1) blit per frame).
    expect(staticStrokes.length).toBe(strokesBeforeUpdates);
    // Visible canvas blitted the cached layer on every frame.
    expect(env.drawImagesByCanvas.get(env.target)).toBe(201); // 1 initial + 200 updates
    // Per-frame update cost stays tiny (< 0.5 ms/frame even in Node).
    expect(updatesMs / 200).toBeLessThan(0.5);
    expect(staticBuildMs).toBeGreaterThanOrEqual(0);

    minimap.dispose();
  });

  it('thins narrow unnamed service roads on compact phone minimaps while keeping them on desktop (R10)', () => {
    const narrowUnnamedOnly: CampusRoadsAsset = {
      schema: 'campus-roads/0.1',
      attribution: 'synthetic',
      license: 'ODbL 1.0',
      sourceSha256: '0'.repeat(64),
      roads: [
        {
          name: '',
          halfWidth: 1.5,
          closed: false,
          surface: 'road',
          points: [[-400, -100], [-300, -100]],
        },
        {
          name: 'Universitätsstraße',
          halfWidth: 3.5,
          closed: false,
          surface: 'road',
          points: [[-500, 0], [-100, 0]],
        },
      ],
      parkingAreas: [],
      edgeBarriers: [],
    };

    // Compact phone minimap (< 130 CSS px): narrow unnamed service road is skipped.
    env = createFakeCanvasEnv();
    env.target.clientWidth = 104;
    env.target.clientHeight = 104;
    const phoneMap = mountCampusMinimap(env.target as unknown as HTMLElement, worldMap, {
      roadsAsset: narrowUnnamedOnly,
    });
    const phoneStrokes = env.strokesByCanvas.get(env.createdCanvases[0])!;
    expect(phoneStrokes.some((s) => s.strokeStyle === MINIMAP_PALETTE.minorRoadFill)).toBe(false);
    expect(phoneStrokes.some((s) => s.strokeStyle === MINIMAP_PALETTE.mainRoadFill)).toBe(true);
    phoneMap.dispose();
    env.restore();

    // Desktop minimap (>= 130 CSS px): narrow unnamed service road IS drawn.
    env = createFakeCanvasEnv();
    env.target.clientWidth = 160;
    env.target.clientHeight = 160;
    const desktopMap = mountCampusMinimap(env.target as unknown as HTMLElement, worldMap, {
      roadsAsset: narrowUnnamedOnly,
    });
    const desktopStrokes = env.strokesByCanvas.get(env.createdCanvases[0])!;
    expect(desktopStrokes.some((s) => s.strokeStyle === MINIMAP_PALETTE.minorRoadFill)).toBe(true);
    expect(desktopStrokes.some((s) => s.strokeStyle === MINIMAP_PALETTE.mainRoadFill)).toBe(true);
    desktopMap.dispose();
  });
});
