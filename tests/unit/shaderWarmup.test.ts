import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { warmupSceneShaders, type ShaderCompiler } from '../../src/app/shaderWarmup.ts';

describe('shaderWarmup (R1a)', () => {
  it('uses compileAsync, mounts extra shared materials during compile, and removes proxies without disposing shared materials', async () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera();
    const matA = new THREE.MeshStandardMaterial({ color: 0xffffff });
    const matB = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true });
    const disposeA = vi.spyOn(matA, 'dispose');
    const disposeB = vi.spyOn(matB, 'dispose');

    let sawProxyMaterials: THREE.Material[] = [];
    let sawInstanced = false;
    const compiler: ShaderCompiler = {
      compile: vi.fn(),
      compileAsync: vi.fn(async (s: THREE.Object3D) => {
        s.traverse((o: THREE.Object3D) => {
          if (o instanceof THREE.Mesh) {
            sawProxyMaterials.push(o.material as THREE.Material);
            if (o instanceof THREE.InstancedMesh) sawInstanced = true;
          }
        });
        return s;
      }),
    };

    const res = await warmupSceneShaders(compiler, scene, camera, {
      extraMaterials: [
        { material: matA },
        { material: matB, instanced: true },
      ],
    });

    expect(res.method).toBe('compileAsync');
    expect(res.extraCount).toBe(2);
    expect(compiler.compileAsync).toHaveBeenCalledTimes(1);
    expect(compiler.compile).not.toHaveBeenCalled();
    expect(sawProxyMaterials).toContain(matA);
    expect(sawProxyMaterials).toContain(matB);
    expect(sawInstanced).toBe(true);
    // Temporary warmup group removed after compile; shared materials remain alive.
    expect(scene.children).toHaveLength(0);
    expect(disposeA).not.toHaveBeenCalled();
    expect(disposeB).not.toHaveBeenCalled();

    matA.dispose();
    matB.dispose();
  });

  it('respects timeoutMs when compileAsync hangs and still cleans up proxies', async () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera();
    const mat = new THREE.MeshStandardMaterial();
    const compiler: ShaderCompiler = {
      compile: vi.fn(),
      compileAsync: vi.fn(() => new Promise<THREE.Object3D>(() => {})),
    };

    const res = await warmupSceneShaders(compiler, scene, camera, {
      extraMaterials: [{ material: mat }],
      timeoutMs: 30,
    });

    expect(res.method).toBe('timeout');
    expect(scene.children).toHaveLength(0);
    mat.dispose();
  });

  it('continues shader compilation after an eager texture upload throws and disposes all proxies', async () => {
    const scene = new THREE.Scene();
    const texture = new THREE.Texture();
    const mat = new THREE.MeshStandardMaterial({ map: texture });
    const disposeMaterial = vi.spyOn(mat, 'dispose');
    const disposeTexture = vi.spyOn(texture, 'dispose');
    let proxyGeometryDisposals = 0;
    let proxyInstanceDisposals = 0;
    const compiler: ShaderCompiler = {
      initTexture: vi.fn(() => { throw new Error('injected upload failure'); }),
      compile: vi.fn((root: THREE.Object3D) => {
        root.traverse((object) => {
          if (object instanceof THREE.InstancedMesh) {
            object.geometry.addEventListener('dispose', () => proxyGeometryDisposals++);
            object.addEventListener('dispose', () => proxyInstanceDisposals++);
          }
        });
        return new Set<THREE.Material>();
      }),
    };
    const result = await warmupSceneShaders(compiler, scene, new THREE.PerspectiveCamera(), {
      extraMaterials: [{ material: mat, instanced: true }],
    });
    expect(result.method).toBe('compile');
    expect(compiler.initTexture).toHaveBeenCalledWith(texture);
    expect(compiler.compile).toHaveBeenCalledTimes(1);
    expect(scene.children).toHaveLength(0);
    expect(proxyGeometryDisposals).toBe(1);
    expect(proxyInstanceDisposals).toBe(1);
    expect(disposeMaterial).not.toHaveBeenCalled();
    expect(disposeTexture).not.toHaveBeenCalled();
    mat.dispose();
    texture.dispose();
  });

  it('primes the ordinary and instanced depth variants once before Low boot completes and restores the shadow flag', async () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera();
    const mat = new THREE.MeshStandardMaterial();
    const shadowMap = { enabled: true, needsUpdate: false, autoUpdate: false };
    const casterKinds: boolean[] = [];
    const compiler: ShaderCompiler = {
      compile: vi.fn(),
      shadowMap,
      render: vi.fn((root: THREE.Object3D) => {
        expect(shadowMap.needsUpdate).toBe(true);
        expect(shadowMap.autoUpdate).toBe(false);
        root.traverse((object) => {
          if (object instanceof THREE.Mesh && object.castShadow) {
            casterKinds.push(object instanceof THREE.InstancedMesh);
            expect(object.frustumCulled).toBe(false);
          }
        });
      }),
    };
    const result = await warmupSceneShaders(compiler, scene, camera, {
      primeShadowPass: true,
      extraMaterials: [{ material: mat }, { material: mat, instanced: true }],
    });
    expect(result.method).toBe('compile');
    expect(compiler.render).toHaveBeenCalledOnce();
    expect(casterKinds).toEqual([false, true]);
    expect(shadowMap.needsUpdate).toBe(false);
    expect(scene.children).toHaveLength(0);
    mat.dispose();
  });

  it('falls back to synchronous compile when compileAsync is absent or rejects', async () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera();

    const syncOnly: ShaderCompiler = { compile: vi.fn() };
    const r1 = await warmupSceneShaders(syncOnly, scene, camera);
    expect(r1.method).toBe('compile');
    expect(syncOnly.compile).toHaveBeenCalledTimes(1);

    const failingAsync: ShaderCompiler = {
      compile: vi.fn(),
      compileAsync: vi.fn(async () => {
        throw new Error('parallel compile failed');
      }),
    };
    const r2 = await warmupSceneShaders(failingAsync, scene, camera);
    expect(r2.method).toBe('compile');
    expect(failingAsync.compile).toHaveBeenCalledTimes(1);
  });
});
