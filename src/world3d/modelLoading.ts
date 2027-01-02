import * as THREE from 'three';
import type { GLTF, GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { FetchLike } from './loader.ts';

/** Back to the far model only this much beyond the switch distance, so it cannot flicker. */
export const SWITCH_HYSTERESIS = 1.1;
/** The near model is fetched this far before the switch and dropped this far after it. */
export const NEAR_FETCH_MARGIN_M = 60;
export const NEAR_DROP_MARGIN_M = 150;

/** One download with retries. `value` is set only once everything is on the GPU. */
export interface Resource<T> {
  value: T | null;
  controller: AbortController | null;
  attempts: number;
  retryAt: number;
}

export const newResource = <T>(): Resource<T> => ({ value: null, controller: null, attempts: 0, retryAt: 0 });

export const isSettled = (resource: Resource<unknown> | undefined): boolean =>
  !resource || resource.value !== null || (resource.attempts > 0 && !resource.controller);

export interface StartResourceOptions<T> {
  resource: Resource<T>;
  now: () => number;
  requestTimeoutMs: number;
  timeoutError: () => Error;
  /** Sets attempts and retryAt, and reports the failure. */
  fail: (resource: Resource<T>, error: unknown) => void;
  /** Runs when a request starts, for pending counters. */
  start: () => void;
  /** Runs once when a request succeeds, fails, is aborted or times out. */
  finish: () => void;
  load: (signal: AbortSignal, progress: () => void) => Promise<T>;
  discard: (value: T) => void;
  /** The building layer finishes a timeout in the same task; the station after the abort microtask. */
  finishTimeoutSynchronously?: boolean;
}

/** Runs one download unless it is running, done or waiting after a failure. */
export function startResource<T>(options: StartResourceOptions<T>): boolean {
  const { resource, now, requestTimeoutMs } = options;
  if (resource.value !== null || resource.controller || now() < resource.retryAt) return false;
  const controller = new AbortController();
  resource.controller = controller;
  options.start();
  let timer: ReturnType<typeof setTimeout>;
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    if (resource.controller === controller) resource.controller = null;
    options.finish();
  };
  const timeout = () => {
    options.fail(resource, options.timeoutError());
    controller.abort();
    if (options.finishTimeoutSynchronously) finish();
  };
  // Bound a stalled stage without charging completed stages and GPU slices
  // against the same deadline.
  const progress = () => {
    if (controller.signal.aborted) return;
    clearTimeout(timer);
    timer = setTimeout(timeout, requestTimeoutMs);
  };
  progress();
  // Drop/unmount can abort even if a decoder or injected fetch ignores its signal.
  // Wait a microtask so slot removal/replacement is complete before refreshing.
  controller.signal.addEventListener('abort', () => queueMicrotask(finish), { once: true });
  options.load(controller.signal, progress)
    .then((value) => {
      if (controller.signal.aborted) {
        options.discard(value);
        return;
      }
      resource.value = value;
      resource.attempts = 0;
    })
    .catch((error: unknown) => {
      if (!controller.signal.aborted) options.fail(resource, error);
    })
    .finally(finish);
  return true;
}

/** Distance from a point to an axis-aligned rectangle in the XZ plane. */
export function distanceToXZBox(
  minX: number, minZ: number, maxX: number, maxZ: number, x: number, z: number,
): number {
  return Math.hypot(Math.max(minX - x, 0, x - maxX), Math.max(minZ - z, 0, z - maxZ));
}

/** Unpacks gzip, unless a server that knows the file already did. */
export async function unpack(res: Response): Promise<ArrayBuffer> {
  const packed = await res.arrayBuffer();
  const bytes = new Uint8Array(packed);
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return packed;
  if (typeof DecompressionStream === 'function') {
    return new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  }
  // Older WebGL2-capable browsers lack Compression Streams. Three already
  // includes fflate (MIT): load the small fallback only when necessary.
  const { gunzipSync } = await import('three/examples/jsm/libs/fflate.module.js');
  return new Uint8Array(gunzipSync(bytes)).buffer;
}

/** A corrupt export must not hide a usable LoD2 body. Count alone is not enough. */
export function hasDrawableTriangle(mesh: THREE.Mesh): boolean {
  const geometry = mesh.geometry;
  const position = geometry.getAttribute('position');
  if (!position || position.count < 3) return false;
  const index = geometry.getIndex();
  const total = index?.count ?? position.count;
  const start = geometry.drawRange.start;
  const end = Math.min(total, start + geometry.drawRange.count);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (let i = start; i + 2 < end; i += 3) {
    const ia = index ? index.getX(i) : i, ib = index ? index.getX(i + 1) : i + 1, ic = index ? index.getX(i + 2) : i + 2;
    if (ia < 0 || ib < 0 || ic < 0 || ia >= position.count || ib >= position.count || ic >= position.count) continue;
    a.fromBufferAttribute(position, ia).applyMatrix4(mesh.matrixWorld);
    b.fromBufferAttribute(position, ib).applyMatrix4(mesh.matrixWorld);
    c.fromBufferAttribute(position, ic).applyMatrix4(mesh.matrixWorld);
    const areaSquared = b.sub(a).cross(c.sub(a)).lengthSq();
    if (Number.isFinite(areaSquared) && areaSquared > 0) return true;
  }
  return false;
}

/** Frees the geometry of a loaded model and any material it owns. */
export function disposeModel(model: THREE.Group): void {
  model.removeFromParent();
  model.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    o.geometry.dispose();
    if (o.userData.ownMaterial) (o.material as THREE.Material).dispose();
  });
}

export interface GlbModelOptions {
  url: string;
  fetchImpl: FetchLike;
  loader: GLTFLoader;
  materials: { ensure(names: Iterable<string>): Promise<void> };
  signal: AbortSignal;
  progress: () => void;
  frame: () => Promise<void>;
  upload: (mesh: THREE.Mesh) => void;
  /** Wraps the parsed scene in the layer's model group (name, position, metadata). */
  createModel(gltf: GLTF): THREE.Group;
  /** Binds a parsed mesh to the shared materials; returns the material name to ensure. */
  bindMesh(mesh: THREE.Mesh): string;
  attach(model: THREE.Group): void;
}

/** Fetches, unpacks, validates, binds and uploads one GLB model. */
export async function prepareGlbModel(options: GlbModelOptions): Promise<THREE.Group> {
  const { url, fetchImpl, loader, materials, signal, progress, frame, upload, createModel, bindMesh, attach } = options;
  const res = await fetchImpl(url, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url}`);
  progress();
  const buffer = await unpack(res);
  signal.throwIfAborted();
  progress();
  const gltf = await loader.parseAsync(buffer, '');
  const model = createModel(gltf);
  const meshes: THREE.Mesh[] = [];
  const names = new Set<string>();
  try {
    gltf.scene.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      meshes.push(o);
      names.add(bindMesh(o));
    });
    // Reject empty exports and wholly collapsed components. A mesh with some
    // zero-area triangles can still be valid (committed assets contain them).
    model.updateMatrixWorld(true);
    if (meshes.length === 0 || !meshes.every(hasDrawableTriangle)) {
      throw new Error(`No drawable mesh in one or more components of ${url}`);
    }
    signal.throwIfAborted();
    progress();
    await materials.ensure(names);
    progress();
    for (const mesh of meshes) {
      await frame();
      signal.throwIfAborted();
      upload(mesh);
      progress();
    }
    signal.throwIfAborted();
    model.visible = false;
    attach(model);
    return model;
  } catch (error) {
    disposeModel(model);
    throw error;
  }
}
