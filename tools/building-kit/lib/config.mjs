// Reads buildings/<id>.json, checks it and finds its files.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const KIT = fileURLToPath(new URL('..', import.meta.url));
export const REPO = path.resolve(KIT, '../..');
/** The project limits. A config may set lower ones, never higher ones. */
export const LIMITS = {
  near: { triangles: 30000, drawCalls: 8, bytes: 2e6 },
  far: { triangles: 1500, drawCalls: 2, bytes: 2e6 },
};
/** Only a difference from LoD2 may be accepted with a reason. Every other failed check stays failed. */
export const ACCEPTABLE = ['LoD2 position', 'LoD2 top height', 'LoD2 footprint covered', 'LoD2 outline'];
const KEYS = ['id', 'name', 'kind', 'lod2', 'near', 'far', 'position', 'rotationDeg', 'axesDeg', 'build', 'needsSculta', 'tests', 'card', 'limits',
  'flatNormals', 'closed', 'ground', 'accepted', 'with', 'glow', 'lamps', 'lampFingerprint', 'views', 'photos', 'note'];

const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isPoint = (v, n = 3) => Array.isArray(v) && v.length === n && v.every(Number.isFinite);
export function validateConfig(c) {
  const errors = [], need = (ok, text) => { if (!ok) errors.push(text); };
  if (!isRecord(c)) return ['config must be an object'];
  for (const key of Object.keys(c)) need(KEYS.includes(key), `unknown key "${key}"`);
  need(typeof c.id === 'string' && /^[a-z0-9][a-z0-9-]*$/.test(c.id), 'id: small letters, digits and dashes');
  need(typeof c.name === 'string' && c.name, 'name is missing');
  need(['sculta', 'parts', 'generator'].includes(c.kind), 'kind: sculta, parts or generator');
  need(Array.isArray(c.lod2) && c.lod2.length > 0 && c.lod2.every((x) => typeof x === 'string' && x.length > 0 && x.trim() === x) && new Set(c.lod2).size === c.lod2.length, 'lod2: list of LoD2 ids');
  for (const lod of ['near', 'far']) need(typeof c[lod] === 'string' && /\.glb$/.test(c[lod]) && !path.isAbsolute(c[lod]) && !c[lod].includes('..'), `${lod}: path of a GLB inside the repository`);
  need(isPoint(c.position), 'position: [x, y, z] in the game world');
  for (const key of ['rotationDeg', 'axesDeg']) need(c[key] === undefined || Number.isFinite(c[key]), `${key}: a number`);
  const command = (v) => Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string');
  need(c.build === undefined || command(c.build), 'build: the command as a list of words, without --check');
  need(c.tests === undefined || (Array.isArray(c.tests) && c.tests.every(command)), 'tests: list of commands');
  need(c.limits === undefined || isRecord(c.limits), 'limits: object of near and far limits');
  if (isRecord(c.limits)) for (const [lod, limits] of Object.entries(c.limits)) {
    need(Object.hasOwn(LIMITS, lod) && isRecord(limits), `limits.${lod}: unknown LOD or invalid object`);
    if (isRecord(limits)) for (const [key, value] of Object.entries(limits)) need(Object.hasOwn(LIMITS, lod) && Object.hasOwn(LIMITS[lod], key) && Number.isSafeInteger(value) && value > 0 && value <= (LIMITS[lod]?.[key] ?? -1), `limits.${lod}.${key}: must not be higher than ${LIMITS[lod]?.[key]} and must be a positive integer`);
  }
  need(c.accepted === undefined || isRecord(c.accepted), 'accepted: object of reasons');
  if (isRecord(c.accepted)) for (const [name, reason] of Object.entries(c.accepted)) {
    need(ACCEPTABLE.includes(name), `accepted: "${name}" cannot be accepted`);
    need(typeof reason === 'string' && reason.trim().length >= 10 && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(reason), `accepted: "${name}" needs a reason`);
  }
  need(c.flatNormals === undefined || typeof c.flatNormals === 'boolean', 'flatNormals: boolean');
  need(c.needsSculta === undefined || typeof c.needsSculta === 'boolean', 'needsSculta: boolean');
  need(c.closed === undefined || (Array.isArray(c.closed) && c.closed.every((x) => x === 'near' || x === 'far')), 'closed: list of near and far');
  const validGroundRing = (pts) => Array.isArray(pts) && pts.length >= 3 && pts.every((p) => isPoint(p, 2)) && Math.abs(pts.reduce((sum, p, i) => { const q = pts[(i + 1) % pts.length]; return sum + p[0] * q[1] - p[1] * q[0]; }, 0)) > 1e-8;
  need(c.ground === undefined || (isRecord(c.ground) && Number.isFinite(c.ground.bottom) && ((validGroundRing(c.ground.points) && c.ground.rings === undefined) || (c.ground.points === undefined && Array.isArray(c.ground.rings) && c.ground.rings.length > 0 && c.ground.rings.every(validGroundRing)))), 'ground: { points: [[x, z], ...] } or { rings: [points, ...] }, and bottom');
  const validFingerprint = (f) => isRecord(f) && Object.keys(f).length === 3 && ['areaM2', 'triangles', 'hash'].every((k) => Object.hasOwn(f, k)) &&
    Number.isFinite(f.areaM2) && f.areaM2 >= 0 && Number.isSafeInteger(f.triangles) && f.triangles >= 0 &&
    typeof f.hash === 'string' && /^[0-9a-f]{64}$/.test(f.hash);
  need(c.lampFingerprint === undefined || (isRecord(c.lampFingerprint) && Object.keys(c.lampFingerprint).length === 3 &&
    ['note', 'near', 'far'].every((k) => Object.hasOwn(c.lampFingerprint, k)) &&
    typeof c.lampFingerprint.note === 'string' && c.lampFingerprint.note.trim().length > 10 && !/[\r\n]/.test(c.lampFingerprint.note) &&
    validFingerprint(c.lampFingerprint.near) && validFingerprint(c.lampFingerprint.far)),
    'lampFingerprint: { note, near: { areaM2, triangles, hash }, far: { areaM2, triangles, hash } }');
  for (const [name, v] of Object.entries(c.views ?? {})) {
    need(/^[a-z0-9-]+$/.test(name) && isPoint(v.eye) && isPoint(v.look) && v.fov > 0 && v.fov < 120, `views.${name}: needs eye, look and fov`);
  }
  for (const [name, p] of Object.entries(c.photos ?? {})) {
    need(/^[a-z0-9-]+$/.test(name) && typeof p.file === 'string' && path.basename(p.file) === p.file, `photos.${name}.file: a file name without folder`);
    need(p.fromCard || (p.width > 0 && p.height > 0 && (p.camera || (p.points?.length >= 4 && p.start))), `photos.${name}: needs size and either 4 or more points with a start camera, or a fixed camera`);
  }
  return errors;
}

let roots = null;
/** Folder that holds the files of a building: this checkout, or the one named in roots.local.json while its branch is not merged. */
export function rootOf(id) {
  return path.resolve(REPO, readRoots()[id] ?? '.');
}
function readRoots() {
  if (!roots) {
    const file = process.env.BUILDING_KIT_ROOTS ?? path.join(KIT, 'roots.local.json');
    roots = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  }
  return roots;
}
/** The Sculta program: SCULTA, "sculta" in roots.local.json, or the place the build scripts expect. */
export const scultaPath = (root) => process.env.SCULTA ?? readRoots().sculta ?? path.join(root, '.tools/sculta-0.6.0/sculta.exe');

export function loadConfig(id) {
  const file = path.join(KIT, 'buildings', `${id}.json`);
  if (!fs.existsSync(file)) throw new Error(`No building "${id}". Known: ${listIds().join(', ')}`);
  const raw = JSON.parse(fs.readFileSync(file, 'utf8')), errors = validateConfig(raw);
  if (raw.id !== id) errors.push(`id must be "${id}" like the file name`);
  if (errors.length) throw new Error(`${id}.json: ${errors.join('; ')}`);
  const root = rootOf(id), limits = Object.fromEntries(['near', 'far'].map((lod) => [lod, { ...LIMITS[lod], ...raw.limits?.[lod] }]));
  return { rotationDeg: 0, views: {}, photos: {}, accepted: {}, with: [], ...raw, axesDeg: raw.axesDeg ?? raw.rotationDeg ?? 0, limits, root, files: { near: path.join(root, raw.near), far: path.join(root, raw.far) } };
}
export const listIds = () => fs.readdirSync(path.join(KIT, 'buildings')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();

/** True when the folder, or an existing folder above it, lies in a Git checkout. Links are followed. */
export function insideGit(folder) {
  let dir = path.resolve(folder);
  while (!fs.existsSync(dir)) dir = path.dirname(dir);
  dir = fs.realpathSync.native(dir);
  for (;;) {
    const marker = path.join(dir, '.git');
    // Empty sandbox directory markers are not Git checkouts; real checkout metadata or worktree pointer is.
    if (fs.existsSync(marker) && (fs.statSync(marker).isFile() || fs.existsSync(path.join(marker, 'HEAD')))) return true;
    const up = path.dirname(dir);
    if (up === dir) return false;
    dir = up;
  }
}
