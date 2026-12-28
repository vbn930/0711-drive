import * as THREE from 'three';

export interface WarmupMaterialSpec {
  material: THREE.Material;
  instanced?: boolean;
  receiveShadow?: boolean;
  castShadow?: boolean;
}

export interface WarmupShadersOptions {
  /** Shared materials not guaranteed to be mounted at spawn. */
  extraMaterials?: readonly WarmupMaterialSpec[];
  /** Maximum time in ms to wait for compileAsync before continuing (default 1200). */
  timeoutMs?: number;
}

export interface WarmupShadersResult {
  method: 'compileAsync' | 'compile' | 'timeout' | 'failed';
  durationMs: number;
  extraCount: number;
}

export type ShaderCompiler = Pick<THREE.WebGLRenderer, 'compile'> & {
  compileAsync?: THREE.WebGLRenderer['compileAsync'];
  initTexture?: THREE.WebGLRenderer['initTexture'];
};

export const DEFAULT_WARMUP_TIMEOUT_MS = 1_200;

function createUnitTriangleGeometry(): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute(
    'position',
    new THREE.Float32BufferAttribute([0, 0, 0, 0.01, 0, 0, 0, 0.01, 0], 3),
  );
  geo.setAttribute(
    'normal',
    new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0], 3),
  );
  geo.setAttribute(
    'uv',
    new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1], 2),
  );
  geo.setAttribute(
    'color',
    new THREE.Float32BufferAttribute([1, 1, 1, 1, 1, 1, 1, 1, 1], 3),
  );
  return geo;
}

/**
 * Precompiles shaders for every mesh currently in `scene` plus any shared
 * materials passed in `extraMaterials` (e.g. edge barriers or facade styles not
 * present in spawn chunks) before the loading screen is dismissed.
 *
 * Uses `renderer.compileAsync` when available with a bounded timeout and falls
 * back to synchronous `renderer.compile` if `compileAsync` is missing or throws.
 * Temporary proxy meshes/geometries are cleaned up afterwards without disposing
 * the shared materials so their compiled programs stay cached in the renderer.
 */
export async function warmupSceneShaders(
  renderer: ShaderCompiler,
  scene: THREE.Scene,
  camera: THREE.Camera,
  options: WarmupShadersOptions = {},
): Promise<WarmupShadersResult> {
  const start = performance.now();
  const extraMaterials = options.extraMaterials ?? [];
  const timeoutMs = options.timeoutMs ?? DEFAULT_WARMUP_TIMEOUT_MS;

  const warmupGroup = new THREE.Group();
  warmupGroup.name = '__shader-warmup__';
  let triGeo: THREE.BufferGeometry | null = null;
  const instancedProxies: THREE.InstancedMesh[] = [];

  if (extraMaterials.length > 0) {
    triGeo = createUnitTriangleGeometry();
    const identity = new THREE.Matrix4();
    for (const spec of extraMaterials) {
      let mesh: THREE.Mesh;
      if (spec.instanced) {
        const inst = new THREE.InstancedMesh(triGeo, spec.material, 1);
        inst.setMatrixAt(0, identity);
        inst.instanceMatrix.needsUpdate = true;
        instancedProxies.push(inst);
        mesh = inst;
      } else {
        mesh = new THREE.Mesh(triGeo, spec.material);
      }
      mesh.receiveShadow = Boolean(spec.receiveShadow);
      mesh.castShadow = Boolean(spec.castShadow);
      mesh.frustumCulled = false;
      warmupGroup.add(mesh);
    }
    scene.add(warmupGroup);
    if (typeof renderer.initTexture === 'function') {
      for (const spec of extraMaterials) {
        const map = (spec.material as THREE.MeshStandardMaterial).map;
        if (map) renderer.initTexture(map);
      }
    }
  }

  let method: WarmupShadersResult['method'] = 'compile';
  let timerId: ReturnType<typeof setTimeout> | undefined;
  try {
    if (typeof renderer.compileAsync === 'function') {
      const compilePromise = Promise.resolve(renderer.compileAsync(scene, camera)).then(
        () => 'compileAsync' as const,
      );
      if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
        const timeoutPromise = new Promise<'timeout'>((resolve) => {
          timerId = setTimeout(() => resolve('timeout'), timeoutMs);
        });
        method = await Promise.race([compilePromise, timeoutPromise]);
        // Prevent unhandled rejection if compileAsync rejects after timeout.
        compilePromise.catch(() => {});
      } else {
        method = await compilePromise;
      }
    } else {
      renderer.compile(scene, camera);
      method = 'compile';
    }
  } catch {
    try {
      renderer.compile(scene, camera);
      method = 'compile';
    } catch {
      method = 'failed';
    }
  } finally {
    if (timerId !== undefined) clearTimeout(timerId);
    if (warmupGroup.parent) warmupGroup.removeFromParent();
    for (const inst of instancedProxies) inst.dispose();
    triGeo?.dispose();
  }

  return {
    method,
    durationMs: +(performance.now() - start).toFixed(1),
    extraCount: extraMaterials.length,
  };
}
