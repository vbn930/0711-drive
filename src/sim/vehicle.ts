import type { ControlState } from './input.ts';
import { SLOPE, type DriveEnvironment, type VehicleGroundState } from '../contracts/drive.ts';
import type { SurfaceKind } from '../contracts/world.ts';
import { DEFAULT_HALF_LENGTH, resolveBody } from '../physics/body.ts';
import { followGround } from '../physics/ground.ts';

export const VEHICLE_CONFIG = {
  wheelbase: 2.5,
  maxForwardSpeed: 55 / 3.6, // 15.2778 m/s (55 km/h)
  maxReverseSpeed: 15 / 3.6, // 4.1667 m/s (15 km/h)
  forwardAccel: 5.4,
  reverseAccel: 4.2,
  brakeDecel: 10.8,
  handbrakeDecel: 4.2,
  coastDecel: 1.35,
  aeroDrag: 0.012,
  maxSteerAngle: 0.56, // ~32 deg
  steerRate: 4.4,
  steerReturnRate: 5.8,
  steerSpeedFactor: 0.016,
  normalLateralDamping: 11.5,
  handbrakeLateralDamping: 2.0,
  rearGripDropRate: 6.5,
  rearGripRecoverRate: 3.4,
  minRearGrip: 0.16,
  reverseHoldDelay: 0.22,
  substeps: 4,
} as const;

/** Mild arcade gravel/off-road multipliers (v0.3 D5): settles ~46-48 km/h, slightly looser, never stalls. */
export const OFFROAD_SURFACE = {
  coastDecelScale: 1.35,
  aeroDragScale: 1.8,
  /** Steady-state full-throttle cruise speed on gravel/off-road (~47.5 km/h vs 55 km/h on asphalt). */
  targetForwardSpeed: 47.5 / 3.6,
  /** Gentle drag rate when above targetForwardSpeed (e.g. entering gravel from asphalt at 55 km/h). */
  overspeedDragRate: 0.75,
  lateralDampingScale: 0.72,
  cornerSlipExcitation: 0.34,
} as const;

export type GearState = 'D' | 'N' | 'R';

export interface VehiclePose {
  x: number;
  z: number;
  heading: number;
}

export interface VehicleState extends VehicleGroundState {
  x: number;
  z: number;
  heading: number; // radians, 0 = +Z (south), PI/2 = +X (east); forward = (sin(h), cos(h))
  vLong: number; // m/s along vehicle forward axis
  vLat: number; // m/s along vehicle right axis (-cos(h), sin(h))
  steerAngle: number; // radians, positive = steer left (increases heading)
  rearGrip: number; // 0.16..1.0
  wheelSpin: number; // radians accumulated
  gear: GearState;
  braking: boolean;
  reversing: boolean;
  handbraking: boolean;
  slipAngleDeg: number; // |heading - travel direction| in degrees
  speedKmh: number; // signed speed in km/h (positive forward, negative reverse)
  bodyRoll: number; // cosmetic lean radians
  bodyPitch: number; // cosmetic pitch radians
  colliding: boolean;
  lastBarrierId: string | null;
  timeSinceCollision: number;
  safeTravelTimer: number;
  reverseHoldTimer: number;
  brakeLockedAtZero: boolean;
  roadName: string;
  nearestLandmark: { name: string; address: string; distance: number } | null;
}

export function createInitialVehicleState(spawn: VehiclePose, roadName = 'Universitätsstraße'): VehicleState {
  return {
    x: spawn.x,
    z: spawn.z,
    heading: spawn.heading,
    y: 0,
    groundPitch: 0,
    groundRoll: 0,
    vLong: 0,
    vLat: 0,
    steerAngle: 0,
    rearGrip: 1.0,
    wheelSpin: 0,
    gear: 'N',
    braking: false,
    reversing: false,
    handbraking: false,
    slipAngleDeg: 0,
    speedKmh: 0,
    bodyRoll: 0,
    bodyPitch: 0,
    colliding: false,
    lastBarrierId: null,
    timeSinceCollision: 10,
    safeTravelTimer: 0,
    reverseHoldTimer: 0,
    brakeLockedAtZero: false,
    roadName,
    nearestLandmark: null,
  };
}

export function cloneVehicleState(s: VehicleState): VehicleState {
  return {
    ...s,
    nearestLandmark: s.nearestLandmark ? { ...s.nearestLandmark } : null,
  };
}

export function normalizeAngle(a: number): number {
  let r = a;
  while (r > Math.PI) r -= Math.PI * 2;
  while (r < -Math.PI) r += Math.PI * 2;
  return r;
}

export interface VehicleDynamics {
  readonly forwardAccel: number;
  /** Body half length of the driven car, for the off-road collision discs. */
  readonly halfLength?: number;
  parkedHit(pose: VehiclePose): string | null;
}

export function stepVehicle(
  state: VehicleState,
  input: ControlState,
  dt: number,
  /** Null is open flat ground with nothing to hit, for handling tests. */
  env: DriveEnvironment | null,
  lastSafePoseRef?: { current: VehiclePose | null },
  dynamics?: VehicleDynamics
): void {
  const cfg = VEHICLE_CONFIG;
  const subDt = dt / cfg.substeps;
  const start = { x: state.x, z: state.z, heading: state.heading };
  const surfaceKind: SurfaceKind = env
    ? env.roads.surfaceAt
      ? env.roads.surfaceAt(state.x, state.z)
      : env.roads.isOnRoad(state.x, state.z)
        ? 'road'
        : 'terrain'
    : 'road';
  const isOffRoad = surfaceKind === 'gravel' || surfaceKind === 'terrain';

  // Gravity along the heading for this tick. A pedal must be able to overcome the
  // drift it left last tick, otherwise the car can never pull away on a hill.
  const slopeDv = env ? -SLOPE.gravity * SLOPE.gravityScale * Math.sin(state.groundPitch) * dt : 0;
  const drift = Math.abs(slopeDv) * 1.5 + 1e-9;
  if (slopeDv !== 0 && input.throttle !== input.brake) {
    const against = input.throttle ? -state.vLong : state.vLong;
    if (against > 0 && against <= drift) state.vLong = 0;
  }

  // 1. Steering angle update (smooth response & self-centering)
  const steerDir = (input.steerLeft ? 1 : 0) - (input.steerRight ? 1 : 0);
  const absSpeed = Math.abs(state.vLong);
  const speedScale = 1 / (1 + cfg.steerSpeedFactor * absSpeed * absSpeed);
  const effectiveMaxSteer = cfg.maxSteerAngle * Math.max(0.38, speedScale);

  if (steerDir !== 0) {
    const target = steerDir * effectiveMaxSteer;
    const delta = target - state.steerAngle;
    const maxStep = cfg.steerRate * dt;
    state.steerAngle += Math.max(-maxStep, Math.min(maxStep, delta));
  } else {
    const maxStep = cfg.steerReturnRate * dt;
    if (Math.abs(state.steerAngle) <= maxStep) {
      state.steerAngle = 0;
    } else {
      state.steerAngle -= Math.sign(state.steerAngle) * maxStep;
    }
  }

  // 2. Rear grip blend for handbrake
  const handbrakeActive = input.handbrake && state.vLong > 2.2;
  if (handbrakeActive) {
    state.rearGrip = Math.max(cfg.minRearGrip, state.rearGrip - cfg.rearGripDropRate * dt);
  } else {
    state.rearGrip = Math.min(1.0, state.rearGrip + cfg.rearGripRecoverRate * dt);
  }

  // 3. Longitudinal acceleration / braking / reverse logic
  let targetPitch = 0;
  state.braking = false;
  state.handbraking = input.handbrake;

  if (!input.brake) {
    state.brakeLockedAtZero = false;
    state.reverseHoldTimer = 0;
  }

  if (input.throttle && !input.brake) {
    if (state.vLong < 0) {
      // Slow reverse cleanly through zero first
      state.vLong = Math.min(0, state.vLong + cfg.brakeDecel * dt);
      state.braking = true;
      targetPitch = 0.03;
    } else {
      // Smooth power curve tapering cleanly at maxForwardSpeed (or off-road target speed)
      const speedRatio = Math.max(0, state.vLong / cfg.maxForwardSpeed);
      const accelFactor = Math.max(0.18, 1 - 0.62 * speedRatio * speedRatio);
      const driveAccel = (dynamics?.forwardAccel ?? cfg.forwardAccel) * accelFactor;
      if (isOffRoad) {
        if (state.vLong <= OFFROAD_SURFACE.targetForwardSpeed) {
          const offRatio = state.vLong / OFFROAD_SURFACE.targetForwardSpeed;
          const offTaper = Math.max(0, 1 - offRatio * offRatio * offRatio * offRatio);
          state.vLong += driveAccel * offTaper * dt;
          if (state.vLong > OFFROAD_SURFACE.targetForwardSpeed) {
            state.vLong = OFFROAD_SURFACE.targetForwardSpeed;
          }
        } else {
          state.vLong -= (state.vLong - OFFROAD_SURFACE.targetForwardSpeed) * OFFROAD_SURFACE.overspeedDragRate * dt;
        }
      } else {
        state.vLong += driveAccel * dt;
        if (state.vLong > cfg.maxForwardSpeed) state.vLong = cfg.maxForwardSpeed;
      }
      targetPitch = -0.028 * accelFactor;
    }
  } else if (input.brake && !input.throttle) {
    if (state.vLong > 0) {
      // Active forward braking to exact zero
      state.vLong = Math.max(0, state.vLong - cfg.brakeDecel * dt);
      state.braking = true;
      targetPitch = 0.038;
      if (state.vLong === 0) {
        state.brakeLockedAtZero = true;
        state.reverseHoldTimer = 0;
      }
    } else if (state.brakeLockedAtZero && state.reverseHoldTimer < cfg.reverseHoldDelay) {
      // Brief dwell at zero so braking to a stop doesn't abruptly flip to reverse
      state.vLong = 0;
      state.braking = true;
      state.reverseHoldTimer += dt;
    } else {
      // Engage reverse smoothly up to 15 km/h
      state.brakeLockedAtZero = false;
      // A car already rolling back faster than reverse speed is not snapped to it.
      state.vLong = Math.max(state.vLong - cfg.reverseAccel * dt, Math.min(state.vLong, -cfg.maxReverseSpeed));
      targetPitch = 0.018;
    }
  } else if (input.throttle && input.brake) {
    // Both pedals -> brake to zero
    const sign = Math.sign(state.vLong);
    const next = Math.abs(state.vLong) - cfg.brakeDecel * dt;
    state.vLong = next <= 0 ? 0 : sign * next;
    state.braking = true;
  } else {
    // Natural rolling resistance + aero drag
    const coastDecel = isOffRoad ? cfg.coastDecel * OFFROAD_SURFACE.coastDecelScale : cfg.coastDecel;
    const aeroDrag = isOffRoad ? cfg.aeroDrag * OFFROAD_SURFACE.aeroDragScale : cfg.aeroDrag;
    const decel = coastDecel + aeroDrag * state.vLong * state.vLong;
    if (Math.abs(state.vLong) <= decel * dt) {
      state.vLong = 0;
    } else {
      state.vLong -= Math.sign(state.vLong) * decel * dt;
    }
  }

  if (env) {
    state.vLong = Math.max(-cfg.maxForwardSpeed, Math.min(cfg.maxForwardSpeed, state.vLong + slopeDv));
    // Parked cars do not creep, so E still works on a slope.
    if (!input.throttle && !input.brake && Math.abs(state.vLong) < SLOPE.restHoldSpeed) state.vLong = 0;
  }

  // Handbrake longitudinal drag (Space alone slows the car)
  if (input.handbrake) {
    state.braking = true;
    const hbDecel = cfg.handbrakeDecel * dt;
    if (Math.abs(state.vLong) <= hbDecel) {
      state.vLong = 0;
    } else {
      state.vLong -= Math.sign(state.vLong) * hbDecel;
    }
  }

  // 4. Planar bicycle yaw + damped lateral slip + conservative substep integration & collision
  let collidedThisStep = false;
  let lastBarrierId: string | null = null;
  let lastYawRate = 0;

  const normalLatDamp = isOffRoad
    ? cfg.normalLateralDamping * OFFROAD_SURFACE.lateralDampingScale
    : cfg.normalLateralDamping;
  const baseDriftExcitation = isOffRoad ? OFFROAD_SURFACE.cornerSlipExcitation : 0;

  for (let s = 0; s < cfg.substeps; s++) {
    const baseYawRate = (state.vLong / cfg.wheelbase) * Math.tan(state.steerAngle);
    const slipBoost = 1 + (1 - state.rearGrip) * 0.85;
    const yawRate = baseYawRate * slipBoost;
    lastYawRate = yawRate;

    // Lateral velocity induced by turning when rear grip is reduced (controlled handbrake drift)
    // Right vector is (-cos h, sin h); turning left (yawRate > 0) swings rear right -> body slides right (+vLat)
    const driftExcitation = (1 - state.rearGrip) * 0.92 + baseDriftExcitation * state.rearGrip;
    state.vLat += yawRate * state.vLong * driftExcitation * subDt;

    // Lateral grip damping (strong during normal driving, lower during handbrake drift)
    const latDamp =
      cfg.handbrakeLateralDamping +
      (normalLatDamp - cfg.handbrakeLateralDamping) * state.rearGrip;
    state.vLat *= Math.exp(-latDamp * subDt);
    if (Math.abs(state.vLat) < 1e-4) state.vLat = 0;

    const oldX = state.x;
    const oldZ = state.z;
    const oldHeading = state.heading;
    // Advance heading
    state.heading = normalizeAngle(state.heading + yawRate * subDt);

    // World velocity from body frame:
    // forward = (sin h, cos h), right = (-cos h, sin h)
    const sinH = Math.sin(state.heading);
    const cosH = Math.cos(state.heading);
    const vx = sinH * state.vLong - cosH * state.vLat;
    const vz = cosH * state.vLong + sinH * state.vLat;

    state.x += vx * subDt;
    state.z += vz * subDt;

    // Off-road: walls, props, cliffs and the tile edge. No road corridor.
    if (env) {
      const contact = resolveBody(
        env.world, { x: oldX, z: oldZ, heading: oldHeading }, state,
        dynamics?.halfLength ?? DEFAULT_HALF_LENGTH, subDt
      );
      if (contact) {
        collidedThisStep = true;
        lastBarrierId = contact.blocker;
      }
    }

    // A solid parked car rejects this substep, including rotation. Retain the
    // last valid pose so contact cannot push us through another collider.
    const parkedId = dynamics?.parkedHit(state);
    if (parkedId) {
      state.x = oldX;
      state.z = oldZ;
      state.heading = oldHeading;
      state.vLong = 0;
      state.vLat = 0;
      collidedThisStep = true;
      lastBarrierId = parkedId;
      break;
    }
  }

  // Clamp non-finite safety guard
  if (!Number.isFinite(state.x) || !Number.isFinite(state.z) || !Number.isFinite(state.heading)) {
    state.x = env ? start.x : 0;
    state.z = env ? start.z : 0;
    state.heading = env ? start.heading : 0;
    state.vLong = 0;
    state.vLat = 0;
  }

  // 5. Update telemetry & cosmetic body lean
  state.colliding = collidedThisStep;
  if (collidedThisStep) {
    state.timeSinceCollision = 0;
    state.lastBarrierId = lastBarrierId;
  } else {
    state.timeSinceCollision = Math.min(60, state.timeSinceCollision + dt);
  }

  state.wheelSpin += (state.vLong / 0.34) * dt;
  state.speedKmh = state.vLong * 3.6;
  state.reversing = state.vLong < -0.15 || (state.gear === 'R' && input.brake && state.vLong <= 0);
  if (state.vLong > 0.15) state.gear = 'D';
  else if (state.vLong < -0.15) state.gear = 'R';
  else state.gear = 'N';

  const totalSpeed = Math.hypot(state.vLong, state.vLat);
  if (totalSpeed > 0.5) {
    state.slipAngleDeg = Math.abs((Math.atan2(state.vLat, Math.abs(state.vLong)) * 180) / Math.PI);
  } else {
    state.slipAngleDeg = 0;
  }

  // Cosmetic roll & pitch (strictly visual, never affects collisions)
  const targetRoll = Math.max(-0.075, Math.min(0.075, lastYawRate * state.vLong * 0.0085));
  const leanAlpha = 1 - Math.exp(-10 * dt);
  state.bodyRoll += (targetRoll - state.bodyRoll) * leanAlpha;
  state.bodyPitch += (targetPitch - state.bodyPitch) * leanAlpha;

  // 6. Road query & last-safe pose recording
  if (env) {
    followGround(state, env.world.heights, dt);
    const info = env.roads.describe(state.x, state.z);
    state.roadName = info.roadName;
    state.nearestLandmark = info.nearestLandmark;

    // Any open, fairly level ground counts, on or off the road.
    if (lastSafePoseRef) {
      const safe =
        state.vLong > 1.8 &&
        state.slipAngleDeg < 8 &&
        state.timeSinceCollision > 0.8 &&
        env.world.isClear(state.x, state.z, 2.5, 0.25);
      state.safeTravelTimer = safe ? state.safeTravelTimer + dt : 0;
      if (safe && state.safeTravelTimer >= 0.55) {
        lastSafePoseRef.current = { x: state.x, z: state.z, heading: state.heading };
      }
    }
  }
}
