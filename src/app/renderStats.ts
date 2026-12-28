import type * as THREE from 'three';
import type { WorldRuntime } from '../contracts/app.ts';

export interface RenderStats {
  /** Last frame, shadow pass included. */
  drawCalls: number;
  triangles: number;
  textures: number;
  geometries: number;
  /** Bytes over the wire for this page load (Resource Timing). */
  transferBytes: number;
  /** Same resources before any content encoding. */
  decodedBytes: number;
  chunkIds: string[];
  pending: number;
  chunksLoaded: number;
  chunksFailed: number;
  /** World textures only (orthophotos, roofs, facades). */
  worldTextureBytes: number;
  profile: string;
  pixelRatio: number;
  shadows: boolean;
}

export function collectRenderStats(
  renderer: THREE.WebGLRenderer,
  world: WorldRuntime,
  profile: string,
): RenderStats {
  const entries = [
    ...performance.getEntriesByType('navigation'),
    ...performance.getEntriesByType('resource'),
  ] as PerformanceResourceTiming[];
  let transferBytes = 0;
  let decodedBytes = 0;
  for (const e of entries) {
    transferBytes += e.transferSize;
    decodedBytes += e.decodedBodySize;
  }
  const stats = world.stats();
  return {
    drawCalls: renderer.info.render.calls,
    triangles: renderer.info.render.triangles,
    textures: renderer.info.memory.textures,
    geometries: renderer.info.memory.geometries,
    transferBytes,
    decodedBytes,
    chunkIds: stats.chunkIds,
    pending: stats.pending,
    chunksLoaded: stats.chunksLoaded,
    chunksFailed: stats.chunksFailed,
    worldTextureBytes: stats.gpuTextureBytes,
    profile,
    pixelRatio: renderer.getPixelRatio(),
    shadows: renderer.shadowMap.enabled && renderer.shadowMap.autoUpdate,
  };
}
