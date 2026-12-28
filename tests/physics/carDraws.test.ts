import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createFleetRig } from '../../src/fleet/render.ts';
import { createCarRig, createPartsMaterial } from '../../src/render/carMesh.ts';
import { createInitialVehicleState } from '../../src/sim/vehicle.ts';
import { createRampHeightSampler } from '../helpers/fakeWorld.ts';
import { keys, setupFleet, spawn } from './setup.ts';

/** One draw call per mesh: no multi-material meshes are allowed. */
function meshes(root: THREE.Object3D): THREE.Mesh[] {
  const found: THREE.Mesh[] = [];
  root.traverse((o) => { // includes cars culled by distance
    if (o instanceof THREE.Mesh) {
      expect(Array.isArray(o.material)).toBe(false);
      found.push(o);
    }
  });
  return found;
}

describe('car-rig draw-call budget', () => {
  it('draws all five cars and the four bays in 16 calls (v0.1: about 165 for the cars)', () => {
    const { fleet, sim } = setupFleet();
    const view = createFleetRig(fleet);
    view.updateFromState(sim.currState);
    const all = meshes(view.root);
    for (const car of [fleet.active, ...fleet.parked.map((p) => p.car)]) {
      expect(meshes(view.root.getObjectByName(car.id)!)).toHaveLength(3);
    }
    expect(all).toHaveLength(5 * 3 + 1);
    // Shadow pass adds only the five bodies.
    expect(all.filter((m) => m.castShadow)).toHaveLength(5);
  });

  it('keeps all four wheels, steering the front pair and spinning every one', () => {
    const rig = createCarRig();
    rig.updateFromState({ ...createInitialVehicleState(spawn), steerAngle: 0.3, wheelSpin: 1.1 });
    const wheels = rig.root.getObjectByName('wheels') as THREE.InstancedMesh;
    expect(wheels.count).toBe(4);
    const matrix = new THREE.Matrix4();
    for (let i = 0; i < 4; i++) {
      wheels.getMatrixAt(i, matrix);
      const position = new THREE.Vector3().setFromMatrixPosition(matrix);
      expect(Math.abs(position.x)).toBeCloseTo(0.84);
      expect(Math.abs(position.z)).toBeCloseTo(1.25);
      const euler = new THREE.Euler().setFromRotationMatrix(matrix, 'YXZ');
      expect(euler.y).toBeCloseTo(i < 2 ? 0.3 : 0);
      expect(euler.x).toBeCloseTo(1.1);
    }
  });

  it('lights lamps through shader uniforms that each car owns', () => {
    const a = createPartsMaterial();
    const b = createPartsMaterial();
    const source = THREE.ShaderLib.standard;
    const shader = { uniforms: {}, vertexShader: source.vertexShader, fragmentShader: source.fragmentShader } as
      unknown as THREE.WebGLProgramParametersWithUniforms;
    a.material.onBeforeCompile(shader, null as unknown as THREE.WebGLRenderer);
    // Every replacement found its anchor in this three.js version.
    for (const text of ['attribute vec3 aSurface', 'vGlow = aGlow']) expect(shader.vertexShader).toContain(text);
    for (const text of ['roughnessFactor = vSurface.x', 'metalnessFactor = vSurface.y', 'totalEmissiveRadiance += vGlow']) {
      expect(shader.fragmentShader).toContain(text);
    }
    a.tail.emissiveIntensity = 2.1;
    expect(shader.uniforms.uTailGlow.value).toBe(2.1);
    expect(b.tail.emissiveIntensity).toBe(0.35);
  });

  it('tilts parked cars with the terrain and follows the driven car', () => {
    const { fleet, sim } = setupFleet(createRampHeightSampler({ slopeX: 0.1, slopeZ: 0.1, baseY: 30 }));
    const view = createFleetRig(fleet);
    view.updateFromState(sim.currState);
    for (const p of fleet.parked) {
      const rig = view.root.getObjectByName(p.car.id)!;
      const ground = fleet.groundAt(p);
      expect(rig.position.y).toBeCloseTo(ground.y, 6);
      expect(rig.rotation.x).toBeCloseTo(-ground.groundPitch, 6);
      expect(rig.rotation.z).toBeCloseTo(-ground.groundRoll, 6);
      // The rig's local up matches the slope normal in world space.
      const up = new THREE.Vector3(0, 1, 0).applyQuaternion(rig.quaternion);
      // Verge cars straddle the 6 cm road edge, which adds up to 2 degrees of roll.
      expect(up.angleTo(new THREE.Vector3(-0.1, 1, -0.1).normalize())).toBeLessThan(0.04);
    }
    expect(fleet.trySwitch(keys)).toBe(true);
    view.updateFromState(sim.currState);
    const active = view.root.getObjectByName(fleet.active.id)!;
    expect(active.position.y).toBeCloseTo(sim.currState.y, 6);
  });
});
