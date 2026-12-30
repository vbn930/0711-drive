// Used by launch.mjs. A status check is not enough: vite answers a missing file
// with index.html and HTTP 200.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WORLD_BOUNDS = JSON.parse(
  readFileSync(new URL('../data/world-bounds.json', import.meta.url), 'utf8'),
);
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonemptyString = (value) => typeof value === 'string' && value.trim().length > 0;
const positiveInt = (value) => Number.isSafeInteger(value) && value > 0;
const finiteTuple = (value, length) => Array.isArray(value) && value.length === length && value.every(Number.isFinite);

/** Why `body` is not the world manifest, or null if it is. */
export function manifestProblem(body) {
  let manifest;
  try {
    manifest = JSON.parse(body);
  } catch {
    return 'JSON이 아닙니다. 파일이 없으면 서버가 index.html을 대신 보냅니다.';
  }
  if (!object(manifest) || manifest.schema !== 'campus-tile/0.2') return 'campus-tile/0.2 형식이 아닙니다.';
  // The launcher intentionally requires the current packed schema; keep the
  // CRS/chunk-size and record checks aligned with world3d/loader.ts. The launcher
  // supports Node 18, so it cannot import the TypeScript runtime directly.
  if (manifest.crs !== 'EPSG:25832') return 'CRS가 EPSG:25832가 아닙니다.';
  if (manifest.chunkSize !== WORLD_BOUNDS.chunkSize) return `chunkSize가 ${WORLD_BOUNDS.chunkSize}이 아닙니다.`;
  if (!nonemptyString(manifest.route) || !nonemptyString(manifest.landmarks)) return 'route 또는 landmarks 경로가 없습니다.';
  if (!Array.isArray(manifest.chunks) || manifest.chunks.length === 0) return '청크 목록이 비어 있습니다.';
  const pack = manifest.heightsPack;
  if (!object(pack) || typeof pack.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(pack.sha256)) return 'heightsPack sha256 digest missing or invalid';
  if (!object(pack) || !nonemptyString(pack.file)) return 'heightsPack.file 경로가 없습니다.';
  if (!['int16-le', 'int16-le-gradient-zigzag-split'].includes(pack.encoding) || !Number.isFinite(pack.scale) || !Number.isFinite(pack.offset)) return 'heightsPack 인코딩/스케일이 올바르지 않습니다.';
  if (!positiveInt(pack.gridWidth) || !positiveInt(pack.gridHeight) || !Number.isFinite(pack.spacing) || pack.spacing <= 0) return 'heightsPack 그리드가 올바르지 않습니다.';
  if (!Array.isArray(pack.chunkOrder) || pack.chunkOrder.length !== pack.chunkCount || pack.chunkCount !== manifest.chunks.length ||
      !pack.chunkOrder.every(nonemptyString) || new Set(pack.chunkOrder).size !== pack.chunkOrder.length) return 'heightsPack 청크 순서가 올바르지 않습니다.';
  const recordBytes = pack.gridWidth * pack.gridHeight * 2;
  if (!positiveInt(recordBytes * pack.chunkCount) || pack.bytes !== recordBytes * pack.chunkCount) return 'heightsPack 크기가 올바르지 않습니다.';

  const byId = new Map();
  for (const chunk of manifest.chunks) {
    if (!object(chunk) || !nonemptyString(chunk.id) || !finiteTuple(chunk.worldPosition, 3) || byId.has(chunk.id)) return '잘못되었거나 중복된 청크 항목입니다.';
    const terrain = chunk.terrain;
    if (!object(terrain) || terrain.file !== pack.file || terrain.width !== pack.gridWidth || terrain.height !== pack.gridHeight || terrain.spacing !== pack.spacing) return `청크 ${chunk.id}의 terrain이 올바르지 않습니다.`;
    const d=terrain.detail;
    if(d!==undefined){
      if(!object(d)||!(positiveInt(d.width)&&positiveInt(d.height)&&d.width>=2&&d.height>=2&&d.width<=101&&d.height<=101&&Number.isFinite(d.spacing)&&d.spacing>0&&terrain.spacing%d.spacing===0&&Number.isFinite(d.x)&&Number.isFinite(d.z)&&d.x>0&&d.z>0&&d.x+(d.width-1)*d.spacing<manifest.chunkSize&&d.z+(d.height-1)*d.spacing<manifest.chunkSize&&[d.x,d.z,d.x+(d.width-1)*d.spacing,d.z+(d.height-1)*d.spacing].every(v=>v%terrain.spacing===0)&&finiteTuple(d.heightsMm,d.width*d.height)))return `Invalid terrain detail for ${chunk.id}`;
    }
    if (!object(chunk.buildings) || !nonemptyString(chunk.buildings.file) || !object(chunk.roofTexture) || !nonemptyString(chunk.roofTexture.file) ||
        !Array.isArray(chunk.ortho) || chunk.ortho.length === 0 || !chunk.ortho.every((entry) => object(entry) && nonemptyString(entry.file) && positiveInt(entry.size))) return `청크 ${chunk.id}의 파일 경로가 올바르지 않습니다.`;
    byId.set(chunk.id, chunk);
  }
  for (const [index, id] of pack.chunkOrder.entries()) {
    const chunk = byId.get(id);
    if (!chunk || (chunk.terrain.byteOffset !== undefined && chunk.terrain.byteOffset !== index * recordBytes)) return `heightsPack 청크 ${id}의 순서/오프셋이 올바르지 않습니다.`;
  }
  return null;
}

// Importing the validator (e.g. launch.mjs) must not run the CLI. Accept a
// filename, or '-' for stdin; with no argument check the committed manifest.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const filename = process.argv[2] ?? fileURLToPath(new URL('../assets/world/campus/manifest.json', import.meta.url));
  try {
    if (process.argv.length > 3) throw new Error('사용법: node scripts/check-manifest.mjs [file|-]');
    const problem = manifestProblem(readFileSync(filename === '-' ? 0 : filename, 'utf8'));
    if (problem) throw new Error(problem);
    console.log('Valid campus manifest.');
  } catch (error) {
    console.error(`Invalid campus manifest: ${error.message}`);
    process.exitCode = 1;
  }
}
