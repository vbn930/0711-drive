import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { CAMERA, createCameraController, type ExploreCameraController } from '../../src/camera/index.ts';
import type { CameraTarget } from '../../src/contracts/app.ts';
import { createFlatHeightSampler, createRampHeightSampler, createStepHeightSampler } from '../helpers/fakeWorld.ts';
import { createFakeDom } from './fakeDom.ts';

const flat = createFlatHeightSampler();
const car = (over: Partial<CameraTarget> = {}): CameraTarget => ({
  x: 0, z: 0, y: 0, heading: 0, groundPitch: 0, groundRoll: 0, vLong: 0, ...over,
});
const make = () => createCameraController(1.6) as ExploreCameraController;
const forwardOf = (c: ExploreCameraController) => c.camera.getWorldDirection(new THREE.Vector3());

describe('camera controller (U4)', () => {
  it('chases behind the car and follows target.y', () => {
    const c = make();
    c.update(car({ y: 12 }), 0.016, true, createFlatHeightSampler({ y: 12 }), []);
    expect(c.camera.position.z).toBeCloseTo(-CAMERA.chaseBack, 2);
    expect(c.camera.position.y).toBeCloseTo(12 + CAMERA.chaseUp, 2);
    expect(forwardOf(c).z).toBeGreaterThan(0.9);
  });

  it('stays above a ridge behind the car and above steep slopes', () => {
    const ridge = createStepHeightSampler({ stepHeight: -6, stepAt: -3, axis: 'z', baseY: 6 });
    const c = make();
    c.update(car(), 0.016, true, ridge, []);
    const p = c.camera.position;
    expect(p.y).toBeGreaterThanOrEqual(ridge.heightAt(p.x, p.z)! + CAMERA.clearance - 1e-6);

    const slope = createRampHeightSampler({ slopeZ: -0.6 });
    const s = make();
    for (let i = 0; i < 120; i++) {
      s.look(i === 0 ? 0 : 0.05, -1);
      s.update(car(), 0.016, i === 0, slope, []);
      const q = s.camera.position;
      expect(q.y).toBeGreaterThanOrEqual(slope.heightAt(q.x, q.z)! + CAMERA.clearance - 1e-6);
    }
  });

  it('shortens the boom when an occluder is behind the car', () => {
    const wall = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 0.5), new THREE.MeshBasicMaterial());
    wall.position.set(0, 0, -4);
    wall.updateMatrixWorld();
    const c = make();
    c.update(car(), 0.016, true, flat, [wall]);
    expect(c.camera.position.z).toBeGreaterThan(-4);
  });

  it('toggles to a hood view that follows pitch, roll and look yaw', () => {
    const c = make();
    c.toggleMode();
    expect(c.mode).toBe('hood');
    c.update(car({ y: 2 }), 0.016, true, flat, []);
    expect(c.camera.position.y).toBeCloseTo(2 + CAMERA.hoodUp);
    expect(c.camera.position.z).toBeCloseTo(CAMERA.hoodForward);
    expect(forwardOf(c).z).toBeCloseTo(1);

    c.update(car({ groundPitch: 0.2, groundRoll: 0.1 }), 0.016, false, flat, []);
    expect(Math.asin(forwardOf(c).y)).toBeCloseTo(0.2);
    // Right side of the view is world -X at heading 0; positive roll raises it.
    expect(new THREE.Vector3(1, 0, 0).applyQuaternion(c.camera.quaternion).y).toBeGreaterThan(0.09);

    c.look(Math.PI / 2, 0);
    c.update(car(), 0.016, false, flat, []);
    expect(forwardOf(c).x).toBeCloseTo(1);
    c.toggleMode();
    expect(c.mode).toBe('chase');
  });

  it('clamps pitch, wraps yaw and recentres only after idle while moving', () => {
    const c = make();
    c.look(0, 5);
    expect(c.pitch).toBe(CAMERA.pitchMax);
    c.look(0, -5);
    expect(c.pitch).toBe(CAMERA.pitchMin);
    c.look(Math.PI + 0.1, 0);
    expect(c.yaw).toBeCloseTo(-Math.PI + 0.1);

    const run = (seconds: number, vLong: number) => {
      for (let i = 0; i < seconds * 20; i++) c.update(car({ vLong }), 0.05, false, flat, []);
    };
    run(5, 1);
    expect(c.yaw).toBeCloseTo(-Math.PI + 0.1);
    c.look(0, 0);
    run(2, 10);
    expect(c.yaw).toBeCloseTo(-Math.PI + 0.1);
    run(4, 10);
    expect(c.yaw).toBe(0);

    c.setAutoRecenter(false);
    c.look(1, 0);
    run(6, 10);
    expect(c.yaw).toBeCloseTo(1);
    c.recenter();
    run(4, 0);
    expect(c.yaw).toBe(0);
  });

  it('binds C and mouse drag, ignores touch, and detaches', () => {
    const dom = createFakeDom();
    const c = make();
    const detach = c.attach(dom.canvasEl);
    dom.win.dispatch('keydown', { code: 'KeyC' });
    dom.win.dispatch('keydown', { code: 'KeyC', repeat: true });
    expect(c.mode).toBe('hood');

    const drag = (pointerType: string) => {
      dom.canvas.dispatch('pointerdown', { pointerId: 1, pointerType, button: 0, clientX: 0, clientY: 0 });
      dom.canvas.dispatch('pointermove', { pointerId: 1, clientX: 100, clientY: 0 });
      dom.canvas.dispatch('pointerup', { pointerId: 1 });
    };
    drag('touch');
    expect(c.yaw).toBe(0);
    drag('mouse');
    expect(c.yaw).toBeCloseTo(-100 * CAMERA.mouseYawPerPx);

    c.setInputEnabled(false);
    dom.win.dispatch('keydown', { code: 'KeyC' });
    expect(c.mode).toBe('hood');
    detach();
    expect(dom.win.entries).toHaveLength(0);
    expect(dom.canvas.entries).toHaveLength(0);
  });
});
