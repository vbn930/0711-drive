// Used by launch.mjs. A status check is not enough: vite answers a missing file
// with index.html and HTTP 200.

/** Why `body` is not the world manifest, or null if it is. */
export function manifestProblem(body) {
  let manifest;
  try {
    manifest = JSON.parse(body);
  } catch {
    return 'JSON이 아닙니다. 파일이 없으면 서버가 index.html을 대신 보냅니다.';
  }
  if (manifest?.schema !== 'campus-tile/0.2') return 'campus-tile/0.2 형식이 아닙니다.';
  if (!Array.isArray(manifest.chunks) || manifest.chunks.length === 0) return '청크 목록이 비어 있습니다.';
  if (!manifest.heightsPack?.file) return 'heightsPack 항목이 없습니다.';
  return null;
}
