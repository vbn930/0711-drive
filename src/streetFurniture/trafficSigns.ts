import * as THREE from 'three';

export const SIGN_KINDS = ['205', '206', '240', '260', '239', '250', '274.1', '301', '314'] as const;
export type SignKind = typeof SIGN_KINDS[number];
type P2 = [number, number];
type P3 = [number, number, number];
type Lod = 'near' | 'far';

// Representative, stylised game assets based on German sign forms/sizes; not road-safety diagrams.
const RED = '#C8102E', WHITE = '#F4F4F2', BLUE = '#0455A1', BLACK = '#171717', METAL = '#A8ADB0';
const BOTTOM = 2;
export const SIGN_POLE_RADIUS = 0.03;
export const SIGN_PLATE_BACK_Z = 0.04;
export const SIGN_PLATE_FRONT_Z = 0.05;
export const SIGN_LAYER_STEP_Z = 0.012;

const SIZE: Record<SignKind, P2> = {
  '205': [.9, .7794], '206': [.9, .9], '240': [.6, .6], '260': [.6, .6],
  '239': [.42, .42], '250': [.6, .6], '274.1': [.84, 1.26], '301': [.9, .7794], '314': [.42, .42],
};

/** CCW in the front XY plane; normalize to the specified outside width and height. */
function regular(n: number, angle = 0): P2[] {
  const p: P2[] = Array.from({ length: n }, (_, i) => [Math.cos(angle + i * Math.PI * 2 / n), Math.sin(angle + i * Math.PI * 2 / n)]);
  const mx = Math.max(...p.map(v => Math.abs(v[0]))), my = Math.max(...p.map(v => Math.abs(v[1])));
  return p.map(([x, y]) => [x / (2 * mx), y / (2 * my)]);
}
const square: P2[] = [[-.5, -.5], [.5, -.5], [.5, .5], [-.5, .5]];
const scale = (p: P2[], f: number, dx = 0, dy = 0): P2[] => p.map(([x, y]) => [x * f + dx, y * f + dy]);
function inset(p: P2[], factor: number): P2[] {
  const cx = p.reduce((n, v) => n + v[0], 0) / p.length, cy = p.reduce((n, v) => n + v[1], 0) / p.length;
  return scale(p, factor, cx * (1 - factor), cy * (1 - factor));
}

/** One non-indexed mesh: outward normals, linear vertex colours, board front +Z, bottom of pole y=0. */
export function makeSignGeometry(kind: SignKind, lod: Lod): THREE.BufferGeometry {
  const [w, h] = SIZE[kind], centre = BOTTOM + h / 2;
  const near = lod === 'near';
  const positions: number[] = [], normals: number[] = [], colours: number[] = [];
  const colourCache = new Map<string, THREE.Color>();
  const tri = (a: P3, b: P3, c: P3, hex: string) => {
    const n = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]).cross(new THREE.Vector3(c[0] - a[0], c[1] - a[1], c[2] - a[2])).normalize();
    let color = colourCache.get(hex); if (!color) { color = new THREE.Color(hex); colourCache.set(hex, color); }
    positions.push(...a, ...b, ...c);
    for (let i = 0; i < 3; i++) { normals.push(n.x, n.y, n.z); colours.push(color.r, color.g, color.b); }
  };
  const quad = (a: P3, b: P3, c: P3, d: P3, hex: string) => { tri(a, b, c, hex); tri(a, c, d, hex); };
  const polygon = (p: P3[], hex: string) => { for (let i = 1; i < p.length - 1; i++) tri(p[0], p[i], p[i + 1], hex); };
  const vertex = ([x, y]: P2, z: number): P3 => [x * w, centre + y * h, z];
  const zAt = (layer: number): number => SIGN_PLATE_FRONT_Z + layer * SIGN_LAYER_STEP_Z;
  const art = (p: P2[], hex: string, layer = 1) => polygon(p.map(v => vertex(v, zAt(layer))), hex);
  const ring = (outer: P2[], inner: P2[], hex: string, layer = 0) => {
    const z = zAt(layer);
    for (let i = 0; i < outer.length; i++) {
      const j = (i + 1) % outer.length;
      quad(vertex(outer[i], z), vertex(outer[j], z), vertex(inner[j], z), vertex(inner[i], z), hex);
    }
  };
  const rect = (x0: number, y0: number, x1: number, y1: number, hex: string, l = 1) => art([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], hex, l);
  const line = (a: P2, b: P2, t: number, hex: string, l = 1) => {
    const dx = b[0] - a[0], dy = b[1] - a[1], d = Math.hypot(dx, dy), nx = -dy / d * t / 2, ny = dx / d * t / 2;
    art([[a[0] - nx, a[1] - ny], [b[0] - nx, b[1] - ny], [b[0] + nx, b[1] + ny], [a[0] + nx, a[1] + ny]], hex, l);
  };
  const diamond = (x: number, y: number, r: number, hex: string, l = 1) => art([[x, y - r], [x + r, y], [x, y + r], [x - r, y]], hex, l);
  const wheelRing = (cx: number, cy: number, rOuter: number, rInner: number, sides: number, hex: string, l = 1) => {
    const outer = Array.from({ length: sides }, (_, i): P2 => {
      const a = (i * Math.PI * 2) / sides;
      return [cx + rOuter * Math.cos(a), cy + rOuter * Math.sin(a)];
    });
    const inner = Array.from({ length: sides }, (_, i): P2 => {
      const a = (i * Math.PI * 2) / sides;
      return [cx + rInner * Math.cos(a), cy + rInner * Math.sin(a)];
    });
    ring(outer, inner, hex, l);
  };

  // Four-sided tube centred at x=0, z=0 (frontmost pole vertex at z=+0.03, clear of plate back at z=+0.04).
  const poleRing = Array.from({ length: 4 }, (_, i) => [SIGN_POLE_RADIUS * Math.cos(i * Math.PI / 2), SIGN_POLE_RADIUS * Math.sin(i * Math.PI / 2)] as P2);
  const low = poleRing.map(([x, z]): P3 => [x, 0, z]), high = poleRing.map(([x, z]): P3 => [x, centre, z]);
  for (let i = 0; i < 4; i++) { const j = (i + 1) % 4; quad(low[i], high[i], high[j], low[j], METAL); }
  if (near) { polygon(low, METAL); polygon([...high].reverse(), METAL); }

  let p: P2[];
  switch (kind) {
    case '205': p = [[0, -.5], [.5, .5], [-.5, .5]]; break;
    case '301': p = [[-.5, -.5], [.5, -.5], [0, .5]]; break;
    case '206': p = regular(8, Math.PI / 8); break;
    case '240':
    case '239':
    case '250':
    case '260': p = regular(near ? 16 : 8); break;
    case '274.1':
    case '314': p = square; break;
  }
  const front = p.map(v => vertex(v, SIGN_PLATE_FRONT_Z));
  const back = p.map(v => vertex(v, SIGN_PLATE_BACK_Z));
  polygon([...back].reverse(), METAL);
  if (near) for (let i = 0; i < p.length; i++) { const j = (i + 1) % p.length; quad(front[i], back[i], back[j], front[j], METAL); }

  // Small geometric block glyphs built from non-overlapping bars (no background counter layers).
  function glyph(ch: string, x: number, y: number, gw: number, gh: number, fg: string, l = 1): void {
    const r = (a: number, b: number, c: number, d: number) => rect(x + a * gw, y + b * gh, x + c * gw, y + d * gh, fg, l);
    const s = (a: number, b: number, c: number, d: number) => line([x + a * gw, y + b * gh], [x + c * gw, y + d * gh], Math.min(gw, gh) * .19, fg, l);
    const t = .21;
    switch (ch) {
      case 'S':
        r(0, 1 - t, 1, 1); r(0, .5 - t / 2, 1, .5 + t / 2); r(0, 0, 1, t);
        r(0, .5 + t / 2, t, 1 - t); r(1 - t, t, 1, .5 - t / 2);
        break;
      case '3':
        r(0, 1 - t, 1, 1); r(0, .5 - t / 2, 1 - t, .5 + t / 2); r(0, 0, 1, t);
        r(1 - t, t, 1, 1 - t);
        break;
      case 'T':
        r(0, 1 - t, 1, 1); r(.5 - t / 2, 0, .5 + t / 2, 1 - t);
        break;
      case 'O':
      case '0':
        r(0, 0, t, 1); r(1 - t, 0, 1, 1); r(t, 0, 1 - t, t); r(t, 1 - t, 1 - t, 1);
        break;
      case 'P':
        r(0, 0, t, 1); r(t, 1 - t, 1, 1); r(t, .44, 1, .44 + t); r(1 - t, .44 + t, 1, 1 - t);
        break;
      case 'Z':
        r(0, 1 - t, 1, 1); r(0, 0, 1, t); s(.1, .1, .9, .9);
        break;
      case 'N':
        r(0, 0, t, 1); r(1 - t, 0, 1, 1); s(.1, .9, .9, .1);
        break;
      case 'E':
        r(0, 0, t, 1); r(t, 1 - t, 1, 1); r(t, .5 - t / 2, .83, .5 + t / 2); r(t, 0, 1, t);
        break;
    }
  }
  function word(text: string, y: number, width: number, gh: number, fg: string, l = 1) {
    const pitch = width / text.length;
    for (let i = 0; i < text.length; i++) glyph(text[i], -width / 2 + i * pitch, y, pitch * .78, gh, fg, l);
  }
  function person(x: number, y: number, s: number) {
    const at = (a: number, b: number): P2 => [x + s * a, y + s * b];
    diamond(x, y + .31 * s, .075 * s, WHITE, 1);
    line(at(0, .20), at(0, -.05), .10 * s, WHITE, 1);
    line(at(-.14, .08), at(.14, .08), .055 * s, WHITE, 1);
    line(at(0, -.04), at(-.12, -.29), .065 * s, WHITE, 1);
    line(at(0, -.04), at(.12, -.29), .065 * s, WHITE, 1);
  }

  switch (kind) {
    case '205': {
      const inner = inset(p, .78);
      ring(p, inner, RED, 0);
      art(inner, WHITE, 0);
      break;
    }
    case '301': {
      const inner = inset(p, .78);
      ring(p, inner, RED, 0);
      art(inner, WHITE, 0);
      line([0, -.28], [0, .19], .08, BLACK, 1);
      line([-.18, -.07], [.18, -.07], .045, BLACK, 1);
      break;
    }
    case '206': {
      if (near) {
        const wOuter = inset(p, .95);
        const rInner = inset(p, .86);
        ring(p, wOuter, RED, 0);
        ring(wOuter, rInner, WHITE, 0);
        art(rInner, RED, 0);
        word('STOP', -.115, .73, .23, WHITE, 1);
      } else {
        polygon(front, RED);
      }
      break;
    }
    case '240': {
      polygon(front, BLUE);
      if (near) {
        person(0, .20, .54);
        rect(-.30, -.01, .30, .02, WHITE, 1);
        // Classic bicycle silhouette: two hollow circular wheels, diamond frame, saddle & handlebars.
        wheelRing(-.16, -.22, .105, .068, 8, WHITE, 1);
        wheelRing(.16, -.22, .105, .068, 8, WHITE, 1);
        line([-.16, -.22], [-.06, -.10], .028, WHITE, 1); // rear stay
        line([-.01, -.22], [-.07, -.07], .028, WHITE, 1); // seat post
        rect(-.115, -.08, -.025, -.055, WHITE, 1); // saddle
        line([-.06, -.105], [.085, -.105], .028, WHITE, 1); // top tube
        line([-.01, -.22], [.085, -.105], .028, WHITE, 1); // down tube
        line([.16, -.22], [.08, -.055], .028, WHITE, 1); // front fork
        line([.06, -.055], [.125, -.055], .026, WHITE, 1); // handlebar
      }
      break;
    }
    case '239': {
      polygon(front, BLUE);
      if (near) {
        person(-.12, .02, .94);
        person(.16, -.08, .63);
      }
      break;
    }
    case '250': {
      const inner = inset(p, .75);
      ring(p, inner, RED, 0);
      art(inner, WHITE, 0);
      break;
    }
    case '260': {
      const inner = inset(p, .75);
      ring(p, inner, RED, 0);
      art(inner, WHITE, 0);
      if (near) {
        // Upper motorbike with rider (German StVO 260 silhouette facing left).
        wheelRing(-.145, .095, .068, .036, 6, BLACK, 1);
        wheelRing(.145, .095, .068, .036, 6, BLACK, 1);
        line([-.145, .095], [-.085, .225], .03, BLACK, 1); // front fork
        rect(-.13, .21, -.06, .245, BLACK, 1); // headlamp / handlebars
        art([[-.07, .095], [.145, .095], [.17, .165], [.03, .165], [-.085, .195]], BLACK, 1); // tank, seat & engine (CCW)
        // Rider: leaning torso, arm to handlebar, helmeted head.
        line([.03, .16], [-.015, .245], .052, BLACK, 1);
        line([-.015, .23], [-.085, .225], .024, BLACK, 1);
        art(scale(regular(6), .078, -.025, .29), BLACK, 1);
        // Lower passenger car silhouette.
        rect(-.22, -.23, .22, -.10, BLACK, 1);
        art([[-.17, -.10], [.17, -.10], [.105, -.025], [-.105, -.025]], BLACK, 1);
        rect(-.17, -.27, -.11, -.22, BLACK, 1);
        rect(.11, -.27, .17, -.22, BLACK, 1);
      }
      break;
    }
    case '274.1': {
      if (near) {
        const inner = inset(p, .97);
        ring(p, inner, BLACK, 0);
        art(inner, WHITE, 0);
      } else {
        polygon(front, WHITE);
      }
      const rp = scale(regular(near ? 16 : 8), .84, 0, .15).map(([x, y]): P2 => [x, y * w / h + .15 * (1 - w / h)]);
      const rpInner = inset(rp, .76);
      ring(rp, rpInner, RED, 1);
      art(rpInner, WHITE, 1);
      if (near) {
        word('30', .035, .42, .23, BLACK, 2);
        word('ZONE', -.35, .7, .14, BLACK, 1);
      }
      break;
    }
    case '314': {
      polygon(front, BLUE);
      glyph('P', -.19, -.32, .40, .64, WHITE, 1);
      break;
    }
  }

  const g = new THREE.BufferGeometry();
  const vertexCount = positions.length / 3;
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(colours, 3));
  g.setAttribute('emissiveMask', new THREE.Float32BufferAttribute(new Float32Array(vertexCount), 1));
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}
