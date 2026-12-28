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
