import * as THREE from 'three';
import type { VehicleState } from '../sim/vehicle.ts';

export class ChaseCameraController {
  readonly camera: THREE.PerspectiveCamera;
  private readonly currentPos = new THREE.Vector3();
  private readonly currentLookAt = new THREE.Vector3();
  private readonly raycaster = new THREE.Raycaster();
  private currentBoom = 6.2;
  private readonly baseFov = 58;
  private reducedMotion = false;
  private initialized = false;

  constructor(aspect: number) {
    this.camera = new THREE.PerspectiveCamera(this.baseFov, aspect, 0.25, 750);
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
      this.reducedMotion = mq.matches;
      mq.addEventListener?.('change', (ev) => {
        this.reducedMotion = ev.matches;
      });
    }
  }

  resize(width: number, height: number): void {
    this.camera.aspect = Math.max(0.1, width / Math.max(1, height));
    this.camera.updateProjectionMatrix();
  }

  update(
    state: VehicleState & { y?: number },
    dt: number,
    snap: boolean,
    occluders: THREE.Object3D[]
  ): void {
    const y = state.y ?? 0;
    const sinH = Math.sin(state.heading);
    const cosH = Math.cos(state.heading);

    // Speed-weighted forward look
    const speedNorm = Math.min(1, Math.abs(state.vLong) / 15.3);
    const desiredBoom = 6.2 + (this.reducedMotion ? 0 : speedNorm * 0.65);
    const desiredHeight = 3.05 + (this.reducedMotion ? 0 : speedNorm * 0.2);

    const anchor = new THREE.Vector3(state.x, y + 1.25, state.z);
    const backDir = new THREE.Vector3(-sinH, 0, -cosH).normalize();
    const rawTargetPos = new THREE.Vector3(
      state.x + backDir.x * desiredBoom,
      y + desiredHeight,
      state.z + backDir.z * desiredBoom
    );

    // Obstruction check: shorten boom if a building/landmark sits between car and camera
    let allowedBoom = desiredBoom;
    if (occluders.length > 0) {
      const toCam = rawTargetPos.clone().sub(anchor);
      const dist = toCam.length();
      if (dist > 0.5) {
        this.raycaster.set(anchor, toCam.divideScalar(dist));
        this.raycaster.near = 0.6;
        this.raycaster.far = dist;
        const hits = this.raycaster.intersectObjects(occluders, false);
        if (hits.length > 0) {
          allowedBoom = Math.max(2.6, hits[0].distance - 0.7);
        }
      }
    }

    if (snap || !this.initialized) {
      this.currentBoom = allowedBoom;
    } else {
      // Shorten rapidly on obstruction, ease back out smoothly when clear
      const boomRate = allowedBoom < this.currentBoom ? 16 : 4.5;
      this.currentBoom += (allowedBoom - this.currentBoom) * (1 - Math.exp(-boomRate * dt));
    }

    const boomScale = this.currentBoom / desiredBoom;
    const targetPos = new THREE.Vector3(
      state.x + backDir.x * this.currentBoom,
      y + 1.25 + (desiredHeight - 1.25) * boomScale,
      state.z + backDir.z * this.currentBoom
    );

    const lookAhead = 5.5 + speedNorm * 5.0;
    const targetLookAt = new THREE.Vector3(
      state.x + sinH * lookAhead,
      y + 1.25,
      state.z + cosH * lookAhead
    );

    if (snap || !this.initialized) {
      this.currentPos.copy(targetPos);
      this.currentLookAt.copy(targetLookAt);
      this.initialized = true;
    } else {
      const posLambda = this.reducedMotion ? 14 : 7.5;
      const lookLambda = this.reducedMotion ? 16 : 10.5;
      this.currentPos.lerp(targetPos, 1 - Math.exp(-posLambda * dt));
      this.currentLookAt.lerp(targetLookAt, 1 - Math.exp(-lookLambda * dt));
    }

    // Subtle speed FOV only when reduced motion is off
    const targetFov = this.reducedMotion ? this.baseFov : this.baseFov + speedNorm * 5.5;
    if (Math.abs(this.camera.fov - targetFov) > 0.05) {
      this.camera.fov += (targetFov - this.camera.fov) * (snap ? 1 : 1 - Math.exp(-6 * dt));
      this.camera.updateProjectionMatrix();
    }

    this.camera.position.copy(this.currentPos);
    this.camera.lookAt(this.currentLookAt);
  }
}
