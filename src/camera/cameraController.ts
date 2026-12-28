import * as THREE from 'three';
import type { CameraController, CameraMode, CameraTarget, CreateCameraController } from '../contracts/app.ts';
import type { HeightSampler } from '../contracts/world.ts';

export const CAMERA = {
  chaseBack: 6.2,
  chaseUp: 3.05,
  /** Orbit pivot height above target.y. */
  pivotUp: 1.25,
  minBoom: 2.6,
  /** Extra boom length (fraction) and vertical fov (degrees) on a phone held upright. */
  portraitBoom: 0.35,
  portraitFov: 14,
  /** Minimum camera height above terrain. */
  clearance: 0.5,
  /** Minimum height of the pivot-to-camera line above terrain. */
  lineClearance: 0.3,
  // Clear the windscreen and the SUV bonnet, which sits 1.2 m above the road.
  hoodUp: 1.48,
  hoodForward: 1.14,
  pitchMin: -0.25,
  pitchMax: 0.9,
  recenterDelayS: 2.5,
  recenterMinSpeed: 2,
  recenterRate: 3,
  mouseYawPerPx: 0.005,
  mousePitchPerPx: 0.004,
} as const;

export interface ExploreCameraController extends CameraController {
  /** Free-look offsets. Positive yaw turns the view left, positive pitch looks further down. */
  readonly yaw: number;
  readonly pitch: number;
  setAutoRecenter(enabled: boolean): void;
  /** Disable C and mouse drag while paused or a modal is open. */
  setInputEnabled(enabled: boolean): void;
}

const wrapAngle = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const damp = (rate: number, dt: number): number => 1 - Math.exp(-rate * dt);

export const createCameraController: CreateCameraController = (aspect): ExploreCameraController => {
  const camera = new THREE.PerspectiveCamera(58, aspect, 0.25, 750);
  const reducedMotion =
    typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;

  let mode: CameraMode = 'chase';
  let yaw = 0;
  let pitch = 0;
  let idleS = 0;
  let recentering = false;
  let autoRecenter = true;
  let inputEnabled = true;
  let dragPointer: number | null = null;
  let initialized = false;
  let followHeading = 0;
  let boom = 1;
  let lift = 0;
  const pivot = new THREE.Vector3();
  const raycaster = new THREE.Raycaster();

  /** Lowest camera height that keeps the camera and the line to the pivot above the terrain. */
  function minCameraY(position: THREE.Vector3, heights: HeightSampler): number {
    let minY = -Infinity;
    for (let i = 3; i <= 10; i++) {
      const t = i / 10;
      const h = heights.heightAt(pivot.x + (position.x - pivot.x) * t, pivot.z + (position.z - pivot.z) * t);
      if (h === null) continue;
      const need = h + (i === 10 ? CAMERA.clearance : CAMERA.lineClearance);
      minY = Math.max(minY, pivot.y + (need - pivot.y) / t);
    }
    return minY;
  }

  function setFov(target: number, k: number): void {
    if (Math.abs(camera.fov - target) <= 0.05) return;
    camera.fov += (target - camera.fov) * k;
    camera.updateProjectionMatrix();
  }

  function updateRecenter(speed: number, dt: number): void {
    if (dragPointer !== null) idleS = 0;
    else idleS += dt;
    if (autoRecenter && idleS >= CAMERA.recenterDelayS && Math.abs(speed) > CAMERA.recenterMinSpeed) {
      recentering = true;
    }
    if (!recentering) return;
    const k = damp(CAMERA.recenterRate, dt);
    yaw -= yaw * k;
    pitch -= pitch * k;
    if (Math.abs(yaw) < 1e-3 && Math.abs(pitch) < 1e-3) {
      yaw = pitch = 0;
      recentering = false;
    }
  }

  function updateHood(target: CameraTarget, k: number): void {
    const car = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(-target.groundPitch, target.heading, -target.groundRoll, 'YXZ'),
    );
    camera.position.set(0, CAMERA.hoodUp, CAMERA.hoodForward).applyQuaternion(car);
    camera.position.x += target.x;
    camera.position.y += target.y;
    camera.position.z += target.z;
    // The camera looks along -Z, the car drives along +Z.
    camera.quaternion.copy(car).multiply(
      new THREE.Quaternion().setFromEuler(new THREE.Euler(-pitch, Math.PI + yaw, 0, 'YXZ')),
    );
    setFov(68, k);
  }

  function updateChase(
    target: CameraTarget,
    dt: number,
    snap: boolean,
    heights: HeightSampler,
    occluders: THREE.Object3D[],
  ): void {
    const speedNorm = reducedMotion ? 0 : Math.min(1, Math.abs(target.vLong) / 15.3);
    const goal = new THREE.Vector3(target.x, target.y + CAMERA.pivotUp, target.z);
    if (snap) {
      pivot.copy(goal);
      followHeading = target.heading;
      boom = 1;
      lift = 0;
    } else {
      pivot.lerp(goal, damp(14, dt));
      followHeading = wrapAngle(followHeading + wrapAngle(target.heading - followHeading) * damp(6, dt));
    }

    // A tall screen sees little to the sides: back off and widen so the car does not fill it.
    const portrait = clamp((1 - camera.aspect) / 0.54, 0, 1);
    const distance = 1 + CAMERA.portraitBoom * portrait;
    const back = (CAMERA.chaseBack + speedNorm * 0.65) * distance;
    const up = (CAMERA.chaseUp - CAMERA.pivotUp + speedNorm * 0.2) * distance;
    const radius = Math.hypot(back, up);
    const elevation = Math.atan2(up, back) + pitch;
    const heading = followHeading + yaw;
    const flat = Math.cos(elevation) * radius;
    const offset = new THREE.Vector3(
      -Math.sin(heading) * flat,
      Math.sin(elevation) * radius,
      -Math.cos(heading) * flat,
    );

    let allowed = 1;
    if (occluders.length > 0) {
      raycaster.set(pivot, offset.clone().divideScalar(radius));
      raycaster.near = 0.6;
      raycaster.far = radius;
      const hit = raycaster.intersectObjects(occluders, true)[0];
      if (hit) allowed = Math.min(1, Math.max(CAMERA.minBoom, hit.distance - 0.7) / radius);
    }
    boom = snap ? allowed : boom + (allowed - boom) * damp(allowed < boom ? 16 : 4.5, dt);

    camera.position.copy(pivot).addScaledVector(offset, boom);
    // Rise immediately over terrain, settle back gently.
    const needed = Math.max(0, minCameraY(camera.position, heights) - camera.position.y);
    lift = needed >= lift ? needed : lift + (needed - lift) * damp(4, dt);
    camera.position.y += lift;

    const ahead = (5.5 + speedNorm * 5) * Math.max(0, Math.cos(yaw));
    camera.lookAt(
      pivot.x + Math.sin(followHeading) * ahead,
      pivot.y,
      pivot.z + Math.cos(followHeading) * ahead,
    );
    setFov(58 + CAMERA.portraitFov * portrait + speedNorm * 5.5, snap ? 1 : damp(6, dt));
  }

  const controller: ExploreCameraController = {
    camera,
    get mode() {
      return mode;
    },
    get yaw() {
      return yaw;
    },
    get pitch() {
      return pitch;
    },
    toggleMode() {
      mode = mode === 'chase' ? 'hood' : 'chase';
      initialized = false;
    },
    look(dYaw, dPitch) {
      if (!Number.isFinite(dYaw) || !Number.isFinite(dPitch)) return;
      yaw = wrapAngle(yaw + dYaw);
      pitch = clamp(pitch + dPitch, CAMERA.pitchMin, CAMERA.pitchMax);
      idleS = 0;
      recentering = false;
    },
    recenter() {
      recentering = true;
    },
    setAutoRecenter(enabled) {
      autoRecenter = enabled;
    },
    setInputEnabled(enabled) {
      inputEnabled = enabled;
      if (!enabled) dragPointer = null;
    },
    update(target, dt, snap, heights, occluders) {
      const step = Math.max(0, dt);
      if (snap) {
        yaw = pitch = idleS = 0;
        recentering = false;
      } else {
        updateRecenter(target.vLong, step);
      }
      const hard = snap || !initialized;
      initialized = true;
      if (mode === 'hood') updateHood(target, hard ? 1 : damp(6, step));
      else updateChase(target, step, hard, heights, occluders);
    },
    resize(width, height) {
      camera.aspect = Math.max(0.1, width / Math.max(1, height));
      camera.updateProjectionMatrix();
    },
    attach(canvas) {
      const win = canvas.ownerDocument.defaultView!;
      const abort = new AbortController();
      const { signal } = abort;
      let lastX = 0;
      let lastY = 0;
      const endDrag = (e: PointerEvent) => {
        if (e.pointerId === dragPointer) dragPointer = null;
      };
      win.addEventListener(
        'keydown',
        (e: KeyboardEvent) => {
          if (!inputEnabled || e.code !== 'KeyC' || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
          controller.toggleMode();
        },
        { signal },
      );
      win.addEventListener('blur', () => (dragPointer = null), { signal });
      // Touch drags are handled by the touch controls, so only the mouse is bound here.
      canvas.addEventListener(
        'pointerdown',
        (e: PointerEvent) => {
          if (!inputEnabled || e.pointerType !== 'mouse' || e.button !== 0) return;
          dragPointer = e.pointerId;
          lastX = e.clientX;
          lastY = e.clientY;
          canvas.setPointerCapture?.(e.pointerId);
        },
        { signal },
      );
      canvas.addEventListener(
        'pointermove',
        (e: PointerEvent) => {
          if (e.pointerId !== dragPointer) return;
          controller.look(
            -(e.clientX - lastX) * CAMERA.mouseYawPerPx,
            (e.clientY - lastY) * CAMERA.mousePitchPerPx,
          );
          lastX = e.clientX;
          lastY = e.clientY;
        },
        { signal },
      );
      canvas.addEventListener('pointerup', endDrag, { signal });
      canvas.addEventListener('pointercancel', endDrag, { signal });
      canvas.addEventListener('lostpointercapture', endDrag, { signal });
      return () => {
        dragPointer = null;
        abort.abort();
      };
    },
  };
  return controller;
};
