import * as THREE from 'three';

export interface WarmupMaterialSpec {
  material: THREE.Material;
  instanced?: boolean;
  receiveShadow?: boolean;
  castShadow?: boolean;
  /** Vertex colours with alpha select another program than plain RGB ones. */
  colorAlpha?: boolean;
}

export interface WarmupShadersOptions {
  /** Shared materials not guaranteed to be mounted at spawn. */
  extraMaterials?: readonly WarmupMaterialSpec[];
  /** Maximum time in ms to wait for compileAsync before continuing (default 1200). */
  timeoutMs?: number;
  /** Prime depth programs with one real shadow pass when booting with shadows paused. */
  primeShadowPass?: boolean;
}

export interface WarmupShadersResult {
  method: 'compileAsync' | 'compile' | 'timeout' | 'failed';
  durationMs: number;
  extraCount: number;
}

export type ShaderCompiler = Pick<THREE.WebGLRenderer, 'compile'> & {
  compileAsync?: THREE.WebGLRenderer['compileAsync'];
  initTexture?: THREE.WebGLRenderer['initTexture'];
  render?: THREE.WebGLRenderer['render'];
  shadowMap?: Pick<THREE.WebGLRenderer['shadowMap'], 'enabled' | 'needsUpdate'>;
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
  let alphaGeo: THREE.BufferGeometry | null = null;
  const instancedProxies: THREE.InstancedMesh[] = [];

  let method: WarmupShadersResult['method'] = 'compile';
  let timerId: ReturnType<typeof setTimeout> | undefined;
  try {
    if (extraMaterials.length > 0) {
      triGeo = createUnitTriangleGeometry();
      const identity = new THREE.Matrix4();
      const primedCasterKinds = new Set<boolean>();
      for (const spec of extraMaterials) {
        let mesh: THREE.Mesh;
        if (spec.instanced) {
          const inst = new THREE.InstancedMesh(triGeo, spec.material, 1);
          inst.setMatrixAt(0, identity);
          inst.instanceMatrix.needsUpdate = true;
          instancedProxies.push(inst);
          mesh = inst;
        } else {
          if (spec.colorAlpha && !alphaGeo) {
            alphaGeo = triGeo.clone();
            alphaGeo.setAttribute('color', new THREE.Float32BufferAttribute(new Array(12).fill(1), 4));
          }
          mesh = new THREE.Mesh(spec.colorAlpha ? alphaGeo! : triGeo, spec.material);
        }
        mesh.receiveShadow = Boolean(spec.receiveShadow);
        mesh.castShadow = Boolean(spec.castShadow);
        const map = (spec.material as THREE.MeshStandardMaterial).map;
        // The current car and tree casters are opaque and untextured. Prime
        // their ordinary and instanced depth variants even if no tree is in
        // the initial shadow frustum. These proxies exist only during boot.
        const instanced = Boolean(spec.instanced);
        if (options.primeShadowPass && !map && !spec.material.transparent &&
            !primedCasterKinds.has(instanced)) {
          mesh.castShadow = true;
          primedCasterKinds.add(instanced);
        }
        mesh.frustumCulled = false;
        warmupGroup.add(mesh);
      }
      scene.add(warmupGroup);
      if (typeof renderer.initTexture === 'function') {
        for (const spec of extraMaterials) {
          const map = (spec.material as THREE.MeshStandardMaterial).map;
          // An optional eager upload may fail; shader warm-up is still useful.
          if (map) {
            try {
              renderer.initTexture(map);
            } catch {
              // The first normal render can retry the upload.
            }
          }
        }
      }
    }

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

    // compile() only visits the surface materials; Three creates its internal
    // depth materials when the shadow pass actually runs. A saved Low mode
    // skips that pass at startup, so warm it once behind the loading overlay.
    const shadowMap = renderer.shadowMap;
    if (options.primeShadowPass && shadowMap?.enabled && renderer.render) {
      const needsUpdate = shadowMap.needsUpdate;
      try {
        shadowMap.needsUpdate = true;
        renderer.render(scene, camera);
      } finally {
        shadowMap.needsUpdate = needsUpdate;
      }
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
    alphaGeo?.dispose();
  }

  return {
    method,
    durationMs: +(performance.now() - start).toFixed(1),
    extraCount: extraMaterials.length,
  };
}
