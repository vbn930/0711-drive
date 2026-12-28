/**
 * Live north-up campus minimap drawn on a high-DPI 2D canvas.
 *
 * World frame (matches src/sim/vehicle.ts): +X = east, +Z = south, heading 0 = +Z, PI/2 = +X.
 * Canvas frame: +x = right, +y = down, so world (x, z) maps to canvas (x, y) with a uniform
 * scale and no axis flip: north is always up.
 *
 * Static geometry (all roads, forest tracks, parking, woods, landmarks, perimeter, north arrow,
 * scale bar) is rendered once per resize into an offscreen layer; each update() only blits that
 * layer and draws the player arrow in O(1) time regardless of road count.
 */
import type { CampusRoadsAsset, RoadPolyline } from '../contracts/app.ts';
import type { CampusMapData, Vec2 } from '../types/map.ts';
import type { VehiclePose } from '../sim/vehicle.ts';

export type MinimapPose = Pick<VehiclePose, 'x' | 'z' | 'heading'>;

export interface WorldBounds2D {
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
}

/** Full 56-chunk (7 x 8) v0.3 campus world rectangle in metres. */
export const CAMPUS_V03_BOUNDS: WorldBounds2D = {
  minX: -1500,
  maxX: 250,
  minZ: -1250,
  maxZ: 750,
};

/** Visual palette constants for roads vs forest tracks so both stay readable on a phone. */
export const MINIMAP_PALETTE = {
  background: '#0d1626',
  boundsFill: '#101d31',
  boundsStroke: 'rgba(148, 163, 184, 0.36)',
  woodFill: '#17352c',
  parkingFill: 'rgba(100, 116, 139, 0.36)',
  landmarkFill: '#4a5b7a',
  roadCasing: '#020617',
  mainRoadFill: '#eef2f8',
  minorRoadFill: '#94a3b8',
  forestTrackFill: '#c8a96e',
  edgeBarrierStroke: '#f87171',
} as const;

export interface CampusMinimapOptions {
  /**
   * CSS length for the square minimap, e.g. 'clamp(112px, 24vmin, 184px)' or 160 (px).
   * Omit to keep the CSS size of a supplied canvas. A container mount defaults to the clamp above.
   */
  size?: number | string;
  /** Optional v0.3 campus-roads/0.1 asset. When supplied, draws the full road & forest track network. */
  roadsAsset?: CampusRoadsAsset | null;
  /** Explicit world bounds to fit; defaults to CAMPUS_V03_BOUNDS when roadsAsset is supplied. */
  bounds?: WorldBounds2D;
}

export interface CampusMinimap {
  readonly canvas: HTMLCanvasElement;
  /** Call once per rendered frame with the interpolated vehicle state. */
  update(pose: MinimapPose): void;
  /** Swap or attach a campus-roads/0.1 asset after mount and re-cache the static layer. */
  setRoadsAsset(roadsAsset: CampusRoadsAsset | null, bounds?: WorldBounds2D): void;
  /** Disconnects observers and removes (or restores) the canvas. Safe to call twice. */
  dispose(): void;
}

export interface MinimapTransform {
  /** Backing-store pixels per metre. */
  scale: number;
  offsetX: number;
  offsetY: number;
}

const DEFAULT_SIZE = 'clamp(112px, 24vmin, 184px)';
const MAX_DPR = 3;
const SCALE_BAR_STEPS_M = [100, 200, 500, 1000] as const;
const MAIN_ROAD_HALF_WIDTH_M = 2.6;
const COMPACT_MINIMAP_CSS_PX = 130;
const COMPACT_MINOR_ROAD_MIN_HALF_WIDTH_M = 2.2;

// One live minimap per canvas, so a remount cannot be undone by the previous instance's dispose().
const mounted = new WeakMap<HTMLCanvasElement, CampusMinimap>();

/** Fits an explicit world rectangle into a width x height box, preserving aspect. */
export function computeBoundsTransform(
  bounds: WorldBounds2D,
  width: number,
  height: number,
  padding: number,
): MinimapTransform {
  const spanX = Math.max(1e-6, bounds.maxX - bounds.minX);
  const spanZ = Math.max(1e-6, bounds.maxZ - bounds.minZ);
  const scale = Math.max(
    0,
    Math.min((width - padding * 2) / spanX, (height - padding * 2) / spanZ),
  );
  return {
    scale,
    offsetX: width / 2 - ((bounds.minX + bounds.maxX) / 2) * scale,
    offsetY: height / 2 - ((bounds.minZ + bounds.maxZ) / 2) * scale,
  };
}

/**
 * Fits the drivable route (or explicit world bounds when provided) into a width x height box,
 * preserving aspect.
 */
export function computeMinimapTransform(
  map: CampusMapData,
  width: number,
  height: number,
  padding: number,
  bounds?: WorldBounds2D,
): MinimapTransform {
  if (bounds) return computeBoundsTransform(bounds, width, height, padding);
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  const include = ([x, z]: Vec2): void => {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  };
  map.loop.points.forEach(include);
  map.spur.points.forEach(include);
  map.branchClosures.forEach((c) => include(c.position));
  return computeBoundsTransform({ minX, maxX, minZ, maxZ }, width, height, padding);
}

/** Picks a readable round scale-bar length (metres) that fits within maxPixels. */
export function chooseScaleBarMeters(scale: number, maxPixels: number): number {
  if (scale <= 0 || maxPixels <= 0) return 200;
  let chosen: number = SCALE_BAR_STEPS_M[0];
  for (const step of SCALE_BAR_STEPS_M) {
    if (step * scale <= maxPixels) chosen = step;
  }
  return chosen;
}

export function worldToMinimap(t: MinimapTransform, x: number, z: number): Vec2 {
  return [x * t.scale + t.offsetX, z * t.scale + t.offsetY];
}

/** Canvas rotation (radians, clockwise) for an arrow authored pointing up. */
export function headingToMinimapRotation(heading: number): number {
  return Math.PI - heading;
}

function appendPolyline(
  g: CanvasRenderingContext2D,
  t: MinimapTransform,
  points: readonly Vec2[],
  close = false,
): void {
  if (points.length < 2) return;
  for (let i = 0; i < points.length; i++) {
    const [x, y] = worldToMinimap(t, points[i][0], points[i][1]);
    if (i === 0) g.moveTo(x, y);
    else g.lineTo(x, y);
  }
  if (close) g.closePath();
}

function drawRoadsAssetNetwork(
  g: CanvasRenderingContext2D,
  t: MinimapTransform,
  unit: number,
  cssSize: number,
  asset: CampusRoadsAsset,
): void {
  const compact = cssSize < COMPACT_MINIMAP_CSS_PX;
  // Parking lots sit below roads.
  if (asset.parkingAreas.length) {
    g.fillStyle = MINIMAP_PALETTE.parkingFill;
    g.beginPath();
    for (const flat of asset.parkingAreas) {
      if (flat.length < 6) continue;
      for (let i = 0; i < flat.length; i += 2) {
        const [x, y] = worldToMinimap(t, flat[i], flat[i + 1]);
        if (i === 0) g.moveTo(x, y);
        else g.lineTo(x, y);
      }
      g.closePath();
    }
    g.fill();
  }

  const gravelTracks: RoadPolyline[] = [];
  const minorRoads: RoadPolyline[] = [];
  const mainRoads: RoadPolyline[] = [];
  for (const road of asset.roads) {
    if (road.points.length < 2) continue;
    if (road.surface === 'gravel') gravelTracks.push(road);
    else if (road.halfWidth >= MAIN_ROAD_HALF_WIDTH_M) mainRoads.push(road);
    else if (!compact || road.halfWidth >= COMPACT_MINOR_ROAD_MIN_HALF_WIDTH_M || road.name.length > 0) {
      minorRoads.push(road);
    }
  }

  const mainWidth = Math.max(1.9 * unit, Math.min(4.2 * unit, 7.0 * t.scale));
  const minorWidth = compact
    ? Math.max(0.85 * unit, Math.min(1.8 * unit, 3.2 * t.scale))
    : Math.max(1.15 * unit, Math.min(2.6 * unit, 4.4 * t.scale));
  const gravelWidth = compact
    ? Math.max(0.95 * unit, Math.min(1.9 * unit, 2.8 * t.scale))
    : Math.max(1.1 * unit, Math.min(2.2 * unit, 3.2 * t.scale));

  // 1. Forest tracks: warm dashed lines clearly distinct from paved roads.
  if (gravelTracks.length) {
    g.save();
    g.beginPath();
    for (const track of gravelTracks) appendPolyline(g, t, track.points, track.closed);
    g.setLineDash([2.6 * unit, 2.2 * unit]);
    g.strokeStyle = MINIMAP_PALETTE.forestTrackFill;
    g.lineWidth = gravelWidth;
    g.stroke();
    g.restore();
  }

  // 2. Minor paved/service roads: solid muted slate.
  if (minorRoads.length) {
    g.beginPath();
    for (const road of minorRoads) appendPolyline(g, t, road.points, road.closed);
    g.strokeStyle = MINIMAP_PALETTE.minorRoadFill;
    g.lineWidth = minorWidth;
    g.stroke();
  }

  // 3. Main paved roads: dark casing then bright fill so arterials stay crisp on phones.
  if (mainRoads.length) {
    g.beginPath();
    for (const road of mainRoads) appendPolyline(g, t, road.points, road.closed);
    g.strokeStyle = MINIMAP_PALETTE.roadCasing;
    g.lineWidth = mainWidth + 1.8 * unit;
    g.stroke();
    g.strokeStyle = MINIMAP_PALETTE.mainRoadFill;
    g.lineWidth = mainWidth;
    g.stroke();
  }

  // 4. World-edge road exit barriers: small red perpendicular ticks.
  if (asset.edgeBarriers.length) {
    g.save();
    g.beginPath();
    for (const b of asset.edgeBarriers) {
      const [x, y] = worldToMinimap(t, b.x, b.z);
      const len = Math.hypot(b.nx, b.nz) || 1;
      const tx = -b.nz / len;
      const ty = b.nx / len;
      const half = Math.max(2.2 * unit, (b.width / 2) * t.scale);
      g.moveTo(x - tx * half, y - ty * half);
      g.lineTo(x + tx * half, y + ty * half);
    }
    g.lineCap = 'butt';
    g.strokeStyle = MINIMAP_PALETTE.edgeBarrierStroke;
    g.lineWidth = 1.8 * unit;
    g.stroke();
    g.restore();
  }
}

/**
 * Mounts the minimap. Pass the existing `#hud-minimap` canvas to take it over (it needs a CSS
 * size, or pass `size`), or any other element to have a canvas appended to it. The result
 * satisfies HudController's MinimapAdapter.
 */
export function mountCampusMinimap(
  target: HTMLElement,
  map: CampusMapData,
  options: CampusMinimapOptions = {},
): CampusMinimap {
  const created = !(target instanceof HTMLCanvasElement);
  const canvas = created ? document.createElement('canvas') : (target as HTMLCanvasElement);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Campus minimap: 2D canvas is unavailable');
  const ctx: CanvasRenderingContext2D = context;

  mounted.get(canvas)?.dispose();

  const previousStyle = canvas.getAttribute('style');
  const previousWidth = canvas.width;
  const previousHeight = canvas.height;

  const size = options.size ?? (created ? DEFAULT_SIZE : undefined);
  if (size !== undefined) {
    const css = typeof size === 'number' ? `${size}px` : size;
    canvas.style.width = css;
    canvas.style.height = css;
  }
  if (created) {
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', 'Campus route minimap, north up');
    canvas.style.display = 'block';
    canvas.style.borderRadius = '10px';
    target.appendChild(canvas);
  }

  let roadsAsset: CampusRoadsAsset | null = options.roadsAsset ?? null;
  let explicitBounds: WorldBounds2D | undefined = options.bounds;

  const layer = document.createElement('canvas');
  let transform: MinimapTransform = { scale: 0, offsetX: 0, offsetY: 0 };
  let unit = 1; // backing pixels per 1 CSS px at the 128 px reference size
  let cssSize = 128;
  let pose: MinimapPose | null = null;
  let drawnX = NaN;
  let drawnY = NaN;
  let drawnHeading = NaN;
  let disposed = false;
  let dprQuery: MediaQueryList | null = null;

  function activeBounds(): WorldBounds2D | undefined {
    return explicitBounds ?? (roadsAsset ? CAMPUS_V03_BOUNDS : undefined);
  }

  function resize(): void {
    if (disposed) return;
    const cssW = canvas.clientWidth;
    const cssH = canvas.clientHeight;
    if (!cssW || !cssH) return; // hidden; the ResizeObserver fires again when shown
    const dpr = Math.min(MAX_DPR, window.devicePixelRatio || 1);
    const w = Math.round(cssW * dpr);
    const h = Math.round(cssH * dpr);
    canvas.width = layer.width = w;
    canvas.height = layer.height = h;
    // Line widths grow gently with the panel so large maps do not look spindly.
    cssSize = Math.min(cssW, cssH);
    unit = dpr * Math.min(1.5, Math.max(0.85, cssSize / 128));
    transform = computeMinimapTransform(map, w, h, 11 * unit, activeBounds());
    drawStatic();
    drawnX = NaN;
    draw();
  }

  function watchDpr(): void {
    dprQuery?.removeEventListener('change', onDprChange);
    dprQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    dprQuery.addEventListener('change', onDprChange);
  }

  function onDprChange(): void {
    watchDpr();
    resize();
  }

  function drawStatic(): void {
    const g = layer.getContext('2d');
    if (!g) return;
    const w = layer.width;
    const h = layer.height;
    const at = (p: Vec2): Vec2 => worldToMinimap(transform, p[0], p[1]);
    const trace = (points: Vec2[], close = false): void => {
      g.beginPath();
      appendPolyline(g, transform, points, close);
    };
    const dot = (p: Vec2, radius: number, fill: string): void => {
      const [x, y] = at(p);
      g.beginPath();
      g.arc(x, y, radius, 0, Math.PI * 2);
      g.fillStyle = fill;
      g.fill();
    };

    g.clearRect(0, 0, w, h);
    g.fillStyle = MINIMAP_PALETTE.background;
    g.fillRect(0, 0, w, h);
    g.lineJoin = 'round';
    g.lineCap = 'round';

    const bounds = activeBounds();
    if (bounds) {
      const [bx0, by0] = worldToMinimap(transform, bounds.minX, bounds.minZ);
      const [bx1, by1] = worldToMinimap(transform, bounds.maxX, bounds.maxZ);
      g.fillStyle = MINIMAP_PALETTE.boundsFill;
      g.fillRect(bx0, by0, bx1 - bx0, by1 - by0);
      g.strokeStyle = MINIMAP_PALETTE.boundsStroke;
      g.lineWidth = 1 * unit;
      g.strokeRect(bx0, by0, bx1 - bx0, by1 - by0);
    }

    g.fillStyle = MINIMAP_PALETTE.woodFill;
    for (const wood of map.woods) {
      trace(wood.polygon, true);
      g.fill();
    }

    g.fillStyle = MINIMAP_PALETTE.landmarkFill;
    for (const b of map.buildings) {
      if (!b.landmarkKey) continue;
      trace(b.polygon, true);
      g.fill();
    }

    const mainWidth = Math.max(2.8 * unit, map.meta.mainRoadHalfWidth * 2 * transform.scale);
    if (roadsAsset) {
      drawRoadsAssetNetwork(g, transform, unit, cssSize, roadsAsset);
    } else {
      // v0.2 fallback: loop + Allmandring spur.
      const side = Math.max(2 * unit, map.meta.spurRoadHalfWidth * 2 * transform.scale);
      const loop = map.loop.points;
      const roads: [Vec2[], number, string][] = [
        [map.spur.points, side, '#aebbd0'],
        [loop, mainWidth, '#f4f7fb'],
      ];
      for (const [points, width] of roads) {
        trace(points);
        g.strokeStyle = MINIMAP_PALETTE.roadCasing;
        g.lineWidth = width + 2.4 * unit;
        g.stroke();
      }
      for (const [points, width, color] of roads) {
        trace(points);
        g.strokeStyle = color;
        g.lineWidth = width;
        g.stroke();
      }
      dot(map.spur.turningApron.center, Math.max(side * 0.8, map.spur.turningApron.radius * transform.scale), '#aebbd0');
    }

    // S-Bahn entrance: the single transit marker.
    const station = map.subwayEntrances[0];
    if (station) {
      const [x, y] = at(station.position);
      const r = (roadsAsset ? 4.2 : 5) * unit;
      const sy = y + r + (roadsAsset ? 2.2 * unit : mainWidth);
      g.beginPath();
      g.arc(x, sy, r, 0, Math.PI * 2);
      g.fillStyle = '#15803d';
      g.fill();
      g.fillStyle = '#ffffff';
      g.font = `800 ${(roadsAsset ? 6.2 : 7) * unit}px system-ui, sans-serif`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText('S', x, sy + 0.4 * unit);
    }

    // Gates: a red bar across the way, perpendicular to the normal.
    for (const c of map.branchClosures.filter((b) => b.kind === 'gate')) {
      const [x, y] = at(c.position);
      const n = Math.hypot(c.normal[0], c.normal[1]) || 1;
      const tx = -c.normal[1] / n;
      const ty = c.normal[0] / n;
      const half = Math.max((roadsAsset ? 3.2 : 4.5) * unit, (c.width / 2) * transform.scale);
      g.beginPath();
      g.moveTo(x - tx * half, y - ty * half);
      g.lineTo(x + tx * half, y + ty * half);
      g.lineCap = 'butt';
      g.strokeStyle = MINIMAP_PALETTE.roadCasing;
      g.lineWidth = (roadsAsset ? 3.4 : 4.6) * unit;
      g.stroke();
      g.strokeStyle = '#ff4d4f';
      g.lineWidth = (roadsAsset ? 2.0 : 2.6) * unit;
      g.stroke();
    }

    // North indicator.
    const nx = w - 10 * unit;
    g.fillStyle = '#ff6b6b';
    g.beginPath();
    g.moveTo(nx, 4 * unit);
    g.lineTo(nx + 4 * unit, 11 * unit);
    g.lineTo(nx - 4 * unit, 11 * unit);
    g.closePath();
    g.fill();
    g.fillStyle = '#ffffff';
    g.font = `800 ${9 * unit}px system-ui, sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'top';
    g.fillText('N', nx, 12.5 * unit);

    // Adaptive scale bar (200 m on v0.2 loop, 500 m on 56-chunk v0.3 campus) with dark scrim for legibility.
    const barMeters = chooseScaleBarMeters(transform.scale, w * 0.34);
    const barLength = barMeters * transform.scale;
    const bx = 7 * unit;
    const by = h - 7 * unit;
    const padX = 3.5 * unit;
    const padY = 2.5 * unit;
    const scrimW = Math.max(barLength, 27 * unit) + padX * 2;
    const scrimH = 14.5 * unit + padY;
    g.fillStyle = 'rgba(13, 22, 38, 0.84)';
    g.fillRect(bx - padX, by - scrimH + padY, scrimW, scrimH);
    g.strokeStyle = '#cbd5e1';
    g.lineWidth = 1.2 * unit;
    g.beginPath();
    g.moveTo(bx, by - 3 * unit);
    g.lineTo(bx, by);
    g.lineTo(bx + barLength, by);
    g.lineTo(bx + barLength, by - 3 * unit);
    g.stroke();
    g.fillStyle = '#e2e8f0';
    g.font = `600 ${8 * unit}px system-ui, sans-serif`;
    g.textAlign = 'left';
    g.textBaseline = 'bottom';
    g.fillText(`${barMeters} m`, bx, by - 3.5 * unit);
  }

  function draw(): void {
    if (!layer.width || !transform.scale) return;
    let x = 0;
    let y = 0;
    let rotation = 0;
    if (pose) {
      const margin = 7 * unit;
      const [px, py] = worldToMinimap(transform, pose.x, pose.z);
      x = Math.max(margin, Math.min(canvas.width - margin, px));
      y = Math.max(margin, Math.min(canvas.height - margin, py));
      rotation = headingToMinimapRotation(pose.heading);
      // Skip sub-visible changes (parked or paused car).
      if (
        Math.abs(x - drawnX) < 0.2 &&
        Math.abs(y - drawnY) < 0.2 &&
        Math.abs(Math.sin((pose.heading - drawnHeading) / 2)) < 0.004
      ) {
        return;
      }
      drawnX = x;
      drawnY = y;
      drawnHeading = pose.heading;
    }

    ctx.drawImage(layer, 0, 0);
    if (!pose) return;

    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rotation);
    ctx.scale(unit, unit);
    ctx.beginPath();
    ctx.moveTo(0, -8.5);
    ctx.lineTo(6, 6.5);
    ctx.lineTo(0, 3.2);
    ctx.lineTo(-6, 6.5);
    ctx.closePath();
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#020617';
    ctx.lineWidth = 3.4;
    ctx.stroke();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.fillStyle = '#ff9f1c';
    ctx.fill();
    ctx.restore();
  }

  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  watchDpr();
  resize();

  const minimap: CampusMinimap = {
    canvas,
    update(next: MinimapPose): void {
      if (disposed) return;
      if (!Number.isFinite(next.x) || !Number.isFinite(next.z) || !Number.isFinite(next.heading)) return;
      pose = { x: next.x, z: next.z, heading: next.heading };
      draw();
    },
    setRoadsAsset(nextAsset: CampusRoadsAsset | null, nextBounds?: WorldBounds2D): void {
      if (disposed) return;
      roadsAsset = nextAsset;
      explicitBounds = nextBounds;
      resize();
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      mounted.delete(canvas);
      observer.disconnect();
      dprQuery?.removeEventListener('change', onDprChange);
      dprQuery = null;
      layer.width = layer.height = 0;
      if (created) {
        canvas.remove();
      } else {
        canvas.width = previousWidth;
        canvas.height = previousHeight;
        if (previousStyle === null) canvas.removeAttribute('style');
        else canvas.setAttribute('style', previousStyle);
      }
    },
  };
  mounted.set(canvas, minimap);
  return minimap;
}
