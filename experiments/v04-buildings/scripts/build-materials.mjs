// Draws every shared texture from formulas with fixed seeds. No photo, no download, no dependency.
// Usage: node experiments/v04-buildings/scripts/build-materials.mjs [--check]
import fs from 'node:fs';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';

const dir = new URL('../materials/', import.meta.url), check = process.argv.includes('--check');
const PPM = 128; // pixels per metre, the same for every wall, roof and ground texture

// ---------- PNG ----------
const crcTable = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
const crc = b => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => {
  const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length, 0); b.write(type, 4, 'latin1'); data.copy(b, 8);
  b.writeUInt32BE(crc(b.subarray(4, 8 + data.length)), 8 + data.length); return b;
};
function png(size, rgb) { // colours are rounded to steps of 4, which keeps the files small
  const row = size * 3 + 1, raw = Buffer.alloc(row * size);
  for (let y = 0; y < size; y++) for (let i = 0; i < size * 3; i++) raw[y * row + 1 + i] = Math.max(0, Math.min(255, Math.round(rgb[y * size * 3 + i] / 4) * 4));
  const head = Buffer.alloc(13); head.writeUInt32BE(size, 0); head.writeUInt32BE(size, 4); head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// ---------- seamless noise ----------
const hash = (x, y, s) => { let h = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(s, 2147483647) | 0; h = Math.imul(h ^ h >>> 13, 1274126177); return ((h ^ h >>> 16) >>> 0) / 4294967296; };
const mod = (a, n) => ((a % n) + n) % n, ease = t => t * t * (3 - 2 * t), mix = (a, b, t) => a + (b - a) * t;
const noise = (u, v, nx, ny, s) => { // u, v in 0..1, nx * ny cells
  const x = u * nx, y = v * ny, i = Math.floor(x), j = Math.floor(y), a = ease(x - i), b = ease(y - j), h = (p, q) => hash(mod(p, nx), mod(q, ny), s);
  return mix(mix(h(i, j), h(i + 1, j), a), mix(h(i, j + 1), h(i + 1, j + 1), a), b);
};
const fbm = (u, v, n, s, o = 4) => { let t = 0, a = 0.5, w = 0; for (let k = 0; k < o; k++) { t += a * noise(u, v, n << k, n << k, s + k); w += a; a /= 2; } return t / w; };
const line = (x, period, width) => { const d = Math.abs(mod(x + period / 2, period) - period / 2); return d < width / 2 ? 1 : 0; };
const shade = (c, d) => c.map(v => v + d);
const mixc = (a, b, t) => a.map((v, i) => mix(v, b[i], t));

// A low-contrast, seamless sky/curtain variation. Rank the quantized colours to
// preserve the old PNG's exact channel sums (not just the rounded metadata).
// The center 2x2 is a compatibility contract: constant-UV (0.5, 0.5) users
// bilinearly sample these four texels, not only the texel at (128, 128).
function flatGlass(size) {
  const middle = new Map([[127 * size + 127, [128, 140, 136]], [127 * size + 128, [128, 144, 140]],
    [128 * size + 127, [128, 140, 136]], [128 * size + 128, [128, 144, 140]]]);
  const pixels = Array.from({ length: size * size }, (_, i) => {
    const u = (i % size + 0.5) / size, v = (Math.floor(i / size) + 0.5) / size;
    return { i, t: noise(u, v, 2, 3, 95) + 0.15 * noise(u, v, 5, 3, 97) };
  }).filter(({ i }) => !middle.has(i)).sort((a, b) => a.t - b.t || a.i - b.i);
  const rgb = new Uint8Array(size * size * 3);
  const sums = [8378368, 9220096, 8957952], low = [124, 140, 136];
  for (let c = 0; c < 3; c++) {
    const highCount = (sums[c] - low[c] * pixels.length - [...middle.values()].reduce((s, p) => s + p[c], 0)) / 4;
    if (!Number.isInteger(highCount) || highCount < 0 || highCount > pixels.length) throw new Error('glass colour balance');
    for (let k = 0; k < pixels.length; k++) rgb[pixels[k].i * 3 + c] = low[c] + (k >= pixels.length - highCount ? 4 : 0);
  }
  for (const [i, colour] of middle) rgb.set(colour, i * 3);
  return (x, y) => rgb.subarray((y * size + x) * 3, (y * size + x) * 3 + 3);
}
const glassPixels = flatGlass(2 * PPM);

// ---------- the set ----------
// draw(x, y, u, v): x and y in metres, y downwards. Colours are sRGB.
const tileCells = (x, y, w, h, shift = 0.5) => { const r = Math.floor(y / h), o = mod(r, 2) * shift * w, c = Math.floor((x + o) / w); return { r, c, dx: mod(x + o, w), dy: mod(y, h) }; };
const M = {
  concrete: { m: 4, rough: 0.9, metal: 0, env: 0, use: 'raw concrete walls, slabs, walls in the open', draw: (x, y, u, v) => shade([168, 163, 154], (fbm(u, v, 6, 11) - 0.5) * 15 + (hash(x * 128 | 0, y * 128 | 0, 3) - 0.5) * 8 - 16 * line(x, 2, 0.016) - 12 * line(y, 1, 0.016)) },
  concrete_precast: { m: 4, rough: 0.8, metal: 0, env: 0, use: 'smooth light precast parts, balconies', draw: (x, y, u, v) => shade([216, 212, 205], (fbm(u, v, 4, 21) - 0.5) * 14 + (hash(x * 128 | 0, y * 128 | 0, 4) - 0.5) * 5) },
  metal_panel: { m: 4, rough: 0.42, metal: 0.35, env: 0.9, use: 'silver-grey steel or aluminium elements', draw: (x, y, u, v) => shade([203, 204, 206], (fbm(u, v, 3, 31, 3) - 0.5) * 12 + (noise(u, v, 256, 4, 32) - 0.5) * 5) },
  metal_corrugated: { m: 2, rough: 0.5, metal: 0.35, env: 0.8, use: 'trapezoidal sheet on halls', draw: (x, y, u, v) => shade([180, 184, 188], Math.sin(x * Math.PI * 16) * 22 + (fbm(u, v, 4, 41) - 0.5) * 10) },
  metal_corrugated_sharp: { m: 2, rough: 0.40, metal: 0.34, env: 0.8, use: 'high contrast rolled silver steel, 14 ribs per 2 m; rotate UV for horizontal sheet', draw: (x, y, u, v) => { const t=mod(x*7,1), ridge=Math.cos(t*Math.PI*2); const g= ridge>0 ? 205+44*ridge : 172+116*ridge; return shade([g,g+2,g+4], (noise(u,v,14,4,451)-0.5)*5); } },
  stone: { m: 4, rough: 0.8, metal: 0, env: 0, use: 'sawn stone slabs 1.0 x 0.5 m', draw: (x, y, u, v) => { const t = tileCells(x, y, 1, 0.5), j = t.dx < 0.012 || t.dy < 0.012; return shade([201, 190, 168], (hash(mod(t.c, 4), t.r, 51) - 0.5) * 18 + (fbm(u, v, 8, 52) - 0.5) * 22 - (j ? 42 : 0)); } },
  brick: { m: 4, rough: 0.92, metal: 0, env: 0, use: 'brick, 25 x 8.3 cm courses', draw: (x, y, u, v) => { const t = tileCells(x, y, 0.25, 4 / 48), j = t.dx < 0.014 || t.dy < 0.014, k = hash(mod(t.c, 16), t.r, 61); return j ? shade([176, 168, 156], (fbm(u, v, 16, 62) - 0.5) * 16) : shade(mixc([156, 78, 58], [128, 62, 50], k), (fbm(u, v, 32, 63, 2) - 0.5) * 26); } },
  wood: { m: 2, rough: 0.78, metal: 0, env: 0, use: 'vertical boards 12.5 cm', draw: (x, y, u, v) => { const b = Math.floor(x / 0.125), g = noise(u, v, 128, 6, 71 + b) * 0.6 + noise(u, v, 64, 3, 91 + b) * 0.4; return shade(mixc([164, 122, 80], [138, 98, 62], hash(b, 0, 72)), (g - 0.5) * 34 - (mod(x, 0.125) < 0.01 ? 50 : 0)); } },
  render: { m: 4, rough: 0.92, metal: 0, env: 0, use: 'plastered walls', draw: (x, y, u, v) => shade([226, 222, 212], (fbm(u, v, 5, 81) - 0.5) * 12 + (noise(u, v, 256, 256, 82) - 0.5) * 12) },
  glass: { m: 2, rough: 0.07, metal: 0.62, env: 1.0, use: 'all window panes; weak irregular colour variation', draw: (x, y) => glassPixels(Math.floor(x * PPM), Math.floor(y * PPM)) },
  window_frame: { m: 2, rough: 0.5, metal: 0.1, env: 0.5, use: 'frames, painted metal, roof covers; coloured by tint', draw: (x, y, u, v) => shade([224, 226, 226], (fbm(u, v, 4, 101) - 0.5) * 8) },
  roof_green: { m: 4, rough: 0.98, metal: 0, env: 0, use: 'planted flat roof', draw: (x, y, u, v) => { const a = fbm(u, v, 4, 111), b = fbm(u, v, 32, 112, 3); return shade(mixc([92, 100, 72], [112, 102, 82], ease(a)), (b - 0.5) * 48); } },
  roof_gravel: { m: 4, rough: 0.97, metal: 0, env: 0, use: 'gravel and bitumen flat roof', draw: (x, y, u, v) => shade([142, 134, 126], (noise(u, v, 128, 128, 121) - 0.5) * 48 + (fbm(u, v, 4, 122) - 0.5) * 26) },
  asphalt: { m: 4, rough: 0.95, metal: 0, env: 0, use: 'ground: roads and parking', draw: (x, y, u, v) => shade([120, 119, 118], (noise(u, v, 256, 256, 131) - 0.5) * 34 + (fbm(u, v, 3, 132) - 0.5) * 20) },
  paving: { m: 4, rough: 0.93, metal: 0, env: 0, use: 'ground: concrete slabs 50 x 25 cm', draw: (x, y, u, v) => { const t = tileCells(x, y, 0.5, 0.25), j = t.dx < 0.012 || t.dy < 0.012; return shade([166, 158, 149], (hash(mod(t.c, 8), t.r, 141) - 0.5) * 16 + (fbm(u, v, 12, 142) - 0.5) * 18 - (j ? 34 : 0)); } },
  grass: { m: 4, rough: 1, metal: 0, env: 0, use: 'ground: lawn', draw: (x, y, u, v) => shade(mixc([98, 110, 76], [114, 120, 88], fbm(u, v, 5, 151)), (noise(u, v, 256, 128, 152) - 0.5) * 38 + (fbm(u, v, 40, 153, 2) - 0.5) * 20) },
};

// Far windows: four rows of 512 x 128 pixels, each four facade modules wide. No fixed scale; only for the distant models.
//   0 Informatik dense rhythm   1 Informatik slit rhythm   2 NWZ II window storey   3 NWZ II podium
const FAR = 512, METAL = [203, 204, 206], PRE = [216, 212, 205];
function far(night) {
  const cell = (row, px, py) => {
    const k = Math.floor(px / 128), a = (px % 128) / 128, z = 1 - py / 128, r = hash(k, row, 7), lit = hash(k, row, 17) < 0.4;
    const pane = r2 => mixc([50, 64, 63], [90, 106, 103], r2), glow = l => l ? [255, 214, 150] : [10, 12, 16];
    if (row === 0) return a < 0.64 ? (night ? glow(lit) : pane(r)) : night ? [0, 0, 0] : a > 0.78 && a < 0.86 && z > 0.25 && z < 0.87 ? shade(METAL, r < 0.3 ? -110 : -14) : METAL;
    if (row === 1) return a < 0.30 ? (night ? glow(lit) : pane(r * 0.4)) : night ? [0, 0, 0] : a > 0.8 && a < 0.87 && z > 0.25 && z < 0.87 ? shade(METAL, -14) : METAL;
    if (row === 2) { const post = a < 0.05 || a > 0.97, half = Math.abs(a - 0.5) < 0.012, side = hash(k * 2 + (a > 0.5 ? 1 : 0), 2, 9); return night ? (post ? [0, 0, 0] : glow(hash(k, 5, 27) < 0.35)) : post ? PRE : half ? [120, 124, 124] : pane(side); }
    const h = 5.3 + z * 8.95, post = a < 0.045 || a > 0.965, open = (h > 10.7 && h < 12.12) || (h > 5.45 && h < 7.67) || (h > 8 && h < 8.6);
    if (h > 12.25 && h < 13.1) return night ? [0, 0, 0] : shade([150, 146, 142], mod(h, 0.18) < 0.07 ? -30 : 0);
    return open && !post ? (night ? glow(lit && h < 8) : pane(hash(k, 3, 9))) : night ? [0, 0, 0] : PRE;
  };
  return (x, y) => cell(Math.floor(y / 128), x, Math.min(125, Math.max(2, y % 128)));
}

let same = true;
const files = {};
function write(name, size, px) {
  const rgb = new Float64Array(size * size * 3);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) { const c = px(x, y); for (let i = 0; i < 3; i++) rgb[(y * size + x) * 3 + i] = c[i]; }
  const data = png(size, rgb), url = new URL(`${name}.png`, dir);
  if (check) { if (!fs.existsSync(url) || !fs.readFileSync(url).equals(data)) { same = false; console.log('DIFFERS', name); } } else fs.writeFileSync(url, data);
  const mean = [0, 1, 2].map(i => { let s = 0; for (let k = i; k < rgb.length; k += 3) s += rgb[k]; return Math.round(s / (size * size)); });
  files[name] = { file: `${name}.png`, size, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex'), gpuBytes: Math.round(size * size * 4 * 4 / 3), meanColour: '#' + mean.map(v => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('') };
}
const materials = {};
for (const [name, { m, rough, metal, env, use, draw }] of Object.entries(M)) {
  const size = m * PPM;
  write(name, size, (x, y) => draw((x + 0.5) / PPM, (y + 0.5) / PPM, (x + 0.5) / size, (y + 0.5) / size));
  materials[name] = { use, ...files[name], metresPerTile: m, pixelsPerMetre: PPM, roughness: rough, metalness: metal, envMapIntensity: env };
}
write('far_windows', FAR, far(false)); write('far_windows_night', FAR, far(true));
materials.far_windows = { use: 'distant models only: drawn window rhythms', ...files.far_windows, emissive: files.far_windows_night, roughness: 0.4, metalness: 0.3, envMapIntensity: 0.6 };
// Clear roof glass: the glass texture again, drawn see-through and from both sides. It adds no texture.
materials.glass_roof = { ...materials.glass, use: 'see-through roof glass; same texture as glass', roughness: 0.12, metalness: 0, envMapIntensity: 0.8, opacity: 0.5 };
// Polished steel uses the existing neutral 256 px sheet; no additional texture.
materials.metal_polished = { ...materials.window_frame, use: 'reflective cylindrical stainless steel; same texture as window_frame', roughness: 0.13, metalness: 0.82, envMapIntensity: 1.05 };
const all = Object.values(files), library = {
  schema: 'shared-materials/0.1',
  source: 'Drawn by scripts/build-materials.mjs from formulas with fixed seeds. No photo and no downloaded file is used.', licence: 'Own work of this project',
  totalBytes: all.reduce((s, f) => s + f.bytes, 0), totalGpuBytes: all.reduce((s, f) => s + f.gpuBytes, 0), materials,
};
const text = JSON.stringify(library, null, 1) + '\n', lib = new URL('library.json', dir);
if (check) { if (fs.readFileSync(lib, 'utf8').replaceAll('\r\n', '\n') !== text) { same = false; console.log('DIFFERS library.json'); } console.log(same ? 'materials: identical to the committed files' : 'materials: NOT identical'); } else fs.writeFileSync(lib, text);
console.log(`${all.length} textures, ${library.totalBytes} bytes on disk, ${(library.totalGpuBytes / 1048576).toFixed(1)} MiB on the GPU with mipmaps`);
process.exit(same ? 0 : 1);
