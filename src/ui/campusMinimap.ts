/**
 * Live north-up campus minimap drawn on a high-DPI 2D canvas.
 *
 * World frame (matches src/sim/vehicle.ts): +X = east, +Z = south, heading 0 = +Z, PI/2 = +X.
 * Canvas frame: +x = right, +y = down, so world (x, z) maps to canvas (x, y) with a uniform
 * scale and no axis flip: north is always up.
 *
 * Static geometry is rendered once per resize into an offscreen layer; each update only blits
 * that layer and draws the player arrow.
 */
import type { CampusMapData, Vec2 } from '../types/map.ts';
import type { VehiclePose } from '../sim/vehicle.ts';

export type MinimapPose = Pick<VehiclePose, 'x' | 'z' | 'heading'>;

export interface CampusMinimapOptions {
  /**
   * CSS length for the square minimap, e.g. 'clamp(112px, 24vmin, 184px)' or 160 (px).
   * Omit to keep the CSS size of a supplied canvas. A container mount defaults to the clamp above.
   */
  size?: number | string;
}

export interface CampusMinimap {
  readonly canvas: HTMLCanvasElement;
  /** Call once per rendered frame with the interpolated vehicle state. */
  update(pose: MinimapPose): void;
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

// One live minimap per canvas, so a remount cannot be undone by the previous instance's dispose().
const mounted = new WeakMap<HTMLCanvasElement, CampusMinimap>();

/** Fits the drivable route (not the scenery) into a width x height box, preserving aspect. */
export function computeMinimapTransform(
  map: CampusMapData,
  width: number,
  height: number,
  padding: number,
): MinimapTransform {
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

  const scale = Math.max(
    0,
    Math.min((width - padding * 2) / (maxX - minX), (height - padding * 2) / (maxZ - minZ)),
  );
  return {
    scale,
    offsetX: width / 2 - ((minX + maxX) / 2) * scale,
    offsetY: height / 2 - ((minZ + maxZ) / 2) * scale,
  };
}

export function worldToMinimap(t: MinimapTransform, x: number, z: number): Vec2 {
  return [x * t.scale + t.offsetX, z * t.scale + t.offsetY];
}

/** Canvas rotation (radians, clockwise) for an arrow authored pointing up. */
export function headingToMinimapRotation(heading: number): number {
  return Math.PI - heading;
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

  const layer = document.createElement('canvas');
  let transform: MinimapTransform = { scale: 0, offsetX: 0, offsetY: 0 };
  let unit = 1; // backing pixels per 1 CSS px at the 128 px reference size
  let pose: MinimapPose | null = null;
  let drawnX = NaN;
  let drawnY = NaN;
  let drawnHeading = NaN;
  let disposed = false;
  let dprQuery: MediaQueryList | null = null;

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
    unit = dpr * Math.min(1.5, Math.max(0.85, Math.min(cssW, cssH) / 128));
    transform = computeMinimapTransform(map, w, h, 13 * unit);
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
      points.forEach((p, i) => {
        const [x, y] = at(p);
        if (i === 0) g.moveTo(x, y);
        else g.lineTo(x, y);
      });
      if (close) g.closePath();
    };
    const dot = (p: Vec2, radius: number, fill: string): void => {
      const [x, y] = at(p);
      g.beginPath();
      g.arc(x, y, radius, 0, Math.PI * 2);
      g.fillStyle = fill;
      g.fill();
    };

    g.clearRect(0, 0, w, h);
    g.fillStyle = '#0d1626';
    g.fillRect(0, 0, w, h);
    g.lineJoin = 'round';
    g.lineCap = 'round';

    g.fillStyle = '#17352c';
    for (const wood of map.woods) {
      trace(wood.polygon, true);
      g.fill();
    }

    g.fillStyle = '#4a5b7a';
    for (const b of map.buildings) {
      if (!b.landmarkKey) continue;
      trace(b.polygon, true);
      g.fill();
    }

    // Roads: all casings first, then all fills, so junctions merge cleanly.
    const main = Math.max(2.8 * unit, map.meta.mainRoadHalfWidth * 2 * transform.scale);
    const side = Math.max(2 * unit, map.meta.spurRoadHalfWidth * 2 * transform.scale);
    const loop = map.loop.points;
    const roads: [Vec2[], number, string][] = [
      [map.spur.points, side, '#aebbd0'],
      [loop, main, '#f4f7fb'],
    ];
    for (const [points, width] of roads) {
      trace(points);
      g.strokeStyle = '#020617';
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

    // S-Bahn entrance: the single transit marker.
    const station = map.subwayEntrances[0];
    if (station) {
      const [x, y] = at(station.position);
      const r = 5 * unit;
      // Nudged south of the road so it never hides the route.
      const sy = y + r + main;
      g.beginPath();
      g.arc(x, sy, r, 0, Math.PI * 2);
      g.fillStyle = '#15803d';
      g.fill();
      g.fillStyle = '#ffffff';
      g.font = `800 ${7 * unit}px system-ui, sans-serif`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText('S', x, sy + 0.4 * unit);
    }

    // Gates: a red bar across the way, perpendicular to the normal. Other v0.1 branch
    // closures are no longer walls, so they are not drawn.
    for (const c of map.branchClosures.filter((b) => b.kind === 'gate')) {
      const [x, y] = at(c.position);
      const n = Math.hypot(c.normal[0], c.normal[1]) || 1;
      const tx = -c.normal[1] / n;
      const ty = c.normal[0] / n;
      const half = Math.max(4.5 * unit, (c.width / 2) * transform.scale);
      g.beginPath();
      g.moveTo(x - tx * half, y - ty * half);
      g.lineTo(x + tx * half, y + ty * half);
      g.lineCap = 'butt';
      g.strokeStyle = '#020617';
      g.lineWidth = 4.6 * unit;
      g.stroke();
      g.strokeStyle = '#ff4d4f';
      g.lineWidth = 2.6 * unit;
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

    // Scale bar (200 m).
    const barLength = 200 * transform.scale;
    const bx = 7 * unit;
    const by = h - 7 * unit;
    g.strokeStyle = '#cbd5e1';
    g.lineWidth = 1.2 * unit;
    g.beginPath();
    g.moveTo(bx, by - 3 * unit);
    g.lineTo(bx, by);
    g.lineTo(bx + barLength, by);
    g.lineTo(bx + barLength, by - 3 * unit);
    g.stroke();
    g.fillStyle = '#cbd5e1';
    g.font = `600 ${8 * unit}px system-ui, sans-serif`;
    g.textAlign = 'left';
    g.textBaseline = 'bottom';
    g.fillText('200 m', bx, by - 3.5 * unit);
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
