import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createCarRig, createPartsMaterial } from '../../src/render/carMesh.ts';
import { createFleetRig } from '../../src/fleet/render.ts';
import { keys, setupFleet } from './setup.ts';

function shaderFor(material: THREE.Material) {
  const standard = THREE.ShaderLib.standard;
  const shader = { uniforms: {}, vertexShader: standard.vertexShader, fragmentShader: standard.fragmentShader } as
    unknown as THREE.WebGLProgramParametersWithUniforms;
  material.onBeforeCompile(shader, null as unknown as THREE.WebGLRenderer);
  return shader;
}

describe('headlights use the existing batched material', () => {
  it('bakes headlight code 3 without changing tail and reverse paths or program keys', () => {
    const rig = createCarRig();
    const mesh = rig.bodyGroup.children[0] as THREE.Mesh;
    const attr = mesh.geometry.getAttribute('aSurface');
    const channels = new Set<number>();
    for (let i=0; i<attr.count; i++) channels.add(attr.getZ(i));
    expect(channels).toEqual(new Set([0, 1, 2, 3]));
    const material = mesh.material as THREE.Material;
    const shader = shaderFor(material);
    const key = material.customProgramCacheKey();
    rig.headLightMat.emissiveIntensity = 0.62;
    expect(shader.uniforms.uHeadGlow.value).toBe(0.62);
    expect(shader.uniforms.uTailGlow.value).toBe(0.35);
    expect(shader.uniforms.uReverseGlow.value).toBe(0);
    expect(shader.fragmentShader).toContain('vSurface.z > 2.5 ? uHeadGlow : vSurface.z > 1.5 ? uReverseGlow');
    expect(material.customProgramCacheKey()).toBe(key);
    expect(createPartsMaterial().material.customProgramCacheKey()).toBe(key);
    let draws = 0; rig.root.traverse(o => { if (o instanceof THREE.Mesh) draws++; });
    expect(draws).toBe(3);
  });
  it('only illuminates the active car, including after a switch, and clamps invalid values', () => {
    const { sim, fleet } = setupFleet(), view = createFleetRig(fleet);
    view.updateFromState(sim.currState);
    const cars = [fleet.active, ...fleet.parked.map(p=>p.car)];
    const uniforms = cars.map(car => {
      let material: THREE.Material | undefined;
      view.root.getObjectByName(car.id)!.traverse(o => {
        if (o instanceof THREE.Mesh && o.castShadow) material = o.material as THREE.Material;
      });
      return shaderFor(material!).uniforms;
    });
    const check = (strength: number) => cars.forEach((car,i) =>
      expect(uniforms[i].uHeadGlow.value).toBe(car === fleet.active ? strength : 0));
    view.setHeadlights(1); check(1);
    expect(fleet.trySwitch(keys)).toBe(true);
    view.updateFromState(sim.currState); check(1);
    view.setHeadlights(0.5); check(0.5);
    view.setHeadlights(NaN); check(0);
    view.setHeadlights(2); check(1);
  });
});
