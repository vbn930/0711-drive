import type { ControlState } from './input.ts';
import type { RoadNetwork } from '../world/roadNetwork.ts';
import type { ClearPoseFinder, DriveEnvironment } from '../contracts/drive.ts';
import { DEFAULT_HALF_LENGTH } from '../physics/body.ts';
import { findClearPose, isPoseClear } from '../physics/clearPose.ts';
import { groundUnder } from '../physics/ground.ts';
import {
  cloneVehicleState,
  createInitialVehicleState,
  isDriveEnvironment,
  normalizeAngle,
  stepVehicle,
  type VehicleDynamics,
  type VehiclePose,
  type VehicleState,
} from './vehicle.ts';

export const FIXED_DT = 1 / 60;
export const MAX_FRAME_DELTA = 0.1; // 100 ms clamp
export const MAX_STEPS_PER_FRAME = 6;

export interface SimulationStepResult {
  stepsExecuted: number;
  alpha: number;
  simTime: number;
}

export class GameSimulation {
  readonly spawnPose: VehiclePose;
  /** v0.1 curb-bounded mode. Null when driving off-road. */
  readonly roadNetwork: RoadNetwork | null;
  /** v0.2 off-road mode: terrain, static colliders and road names. */
  readonly environment: DriveEnvironment | null;

  dynamics?: VehicleDynamics;
  prevState: VehicleState;
  currState: VehicleState;
  lastSafePose: { current: VehiclePose | null } = { current: null };

  paused = false;
  simTime = 0;
  accumulator = 0;
  cameraSnapRequested = true;

  constructor(spawnPose: VehiclePose, ground: RoadNetwork | DriveEnvironment | null) {
    this.spawnPose = { ...spawnPose };
    this.environment = isDriveEnvironment(ground) ? ground : null;
    this.roadNetwork = isDriveEnvironment(ground) ? null : ground;
    this.currState = this.stateAt(this.spawnPose);
    this.prevState = cloneVehicleState(this.currState);
  }

  private get ground(): RoadNetwork | DriveEnvironment | null {
    return this.environment ?? this.roadNetwork;
  }

  /** A car at rest at `pose`, resting on the terrain, with HUD metadata filled in. */
  private stateAt(pose: VehiclePose): VehicleState {
    const state = createInitialVehicleState(pose);
    if (this.environment) {
      Object.assign(state, groundUnder(this.environment.world.heights, pose.x, pose.z, pose.heading));
      Object.assign(state, this.environment.roads.describe(pose.x, pose.z));
    } else if (this.roadNetwork) {
      const surface = this.roadNetwork.querySurface(pose.x, pose.z);
      state.roadName = surface.roadName;
      state.nearestLandmark = surface.nearestLandmark;
    }
    return state;
  }

  /**
   * Advances simulation using fixed 60 Hz steps with 100 ms frame delta clamp
   * and at most 6 simulation steps per frame. Excess wall time is discarded.
   */
  advanceFrame(
    frameDeltaSeconds: number,
    input: ControlState | ((simTime: number) => ControlState)
  ): SimulationStepResult {
    if (this.paused) {
      return { stepsExecuted: 0, alpha: 1, simTime: this.simTime };
    }

    const clampedDt = Math.max(0, Math.min(MAX_FRAME_DELTA, frameDeltaSeconds));
    this.accumulator += clampedDt;

    let steps = 0;
    while (this.accumulator >= FIXED_DT - 1e-9 && steps < MAX_STEPS_PER_FRAME) {
      this.prevState = cloneVehicleState(this.currState);
      const stepInput = typeof input === 'function' ? input(this.simTime) : input;
      stepVehicle(this.currState, stepInput, FIXED_DT, this.ground, this.lastSafePose, this.dynamics);
      this.accumulator = Math.max(0, this.accumulator - FIXED_DT);
      this.simTime += FIXED_DT;
      steps++;
    }

    // Discard any excess backlog beyond MAX_STEPS_PER_FRAME
    if (steps >= MAX_STEPS_PER_FRAME && this.accumulator >= FIXED_DT) {
      this.accumulator = 0;
    }

    const alpha = Math.max(0, Math.min(1, this.accumulator / FIXED_DT));
    return { stepsExecuted: steps, alpha, simTime: this.simTime };
  }

  /**
   * Executes a single exact fixed 1/60s step (used for deterministic tick-scheduled tests).
   */
  stepFixed(input: ControlState): void {
    this.prevState = cloneVehicleState(this.currState);
    stepVehicle(this.currState, input, FIXED_DT, this.ground, this.lastSafePose, this.dynamics);
    this.simTime += FIXED_DT;
  }

  /**
   * Places the car at rest at `pose`, grounded on the terrain, and flags a camera
   * snap. The caller supplies a clear pose (see findClearPose) and releases input.
   * The pose becomes the R target, so R never jumps back across a fast travel.
   */
  teleportTo(pose: VehiclePose): void {
    this.lastSafePose.current = { x: pose.x, z: pose.z, heading: pose.heading };
    this.place(pose);
  }

  private place(pose: VehiclePose): void {
    this.currState = this.stateAt(pose);
    this.prevState = cloneVehicleState(this.currState);
    this.accumulator = 0;
    this.cameraSnapRequested = true;
  }

  /** Off-road: nearest pose clear of colliders, buildings and parked cars. */
  readonly findClearPose: ClearPoseFinder = (seed, halfLength, maxRadiusM) =>
    this.environment
      ? findClearPose(this.environment.world, seed, halfLength, maxRadiusM, {
          blocked: (pose) => Boolean(this.dynamics?.parkedHit(pose)),
        })
      : null;

  reset(forceSpawn = false): VehiclePose {
    return this.resetToSafePose(forceSpawn);
  }

  /** Last safe pose if still free, else a clear pose near the car, else near spawn. */
  private recoveryPose(forceSpawn: boolean): VehiclePose {
    const { world } = this.environment!;
    const halfLength = this.dynamics?.halfLength ?? DEFAULT_HALF_LENGTH;
    const blocked = (pose: VehiclePose) => Boolean(this.dynamics?.parkedHit(pose));
    const saved = this.lastSafePose.current;
    if (!forceSpawn) {
      if (saved && isPoseClear(world, saved, halfLength, { blocked, runoutM: 2 })) return saved;
      const { x, z, heading } = this.currState;
      const options = { blocked, nearby: true };
      const near =
        findClearPose(world, { x, z, heading }, halfLength, 25, { ...options, reachableFrom: { x, z } }) ??
        findClearPose(world, { x, z, heading }, halfLength, 25, options);
      if (near) return near;
    }
    return findClearPose(world, this.spawnPose, halfLength, 40, { blocked }) ?? this.spawnPose;
  }

  /**
   * Resets vehicle to lastSafePose (or spawn if none), zeroes velocity/slip/steering,
   * resets interpolation state, and flags an immediate camera snap.
   */
  resetToSafePose(forceSpawn = false): VehiclePose {
    if (this.environment) {
      const target = this.recoveryPose(forceSpawn);
      this.place(target);
      return target;
    }
    let target = !forceSpawn && this.lastSafePose.current ? this.lastSafePose.current : this.spawnPose;
    if (
      target !== this.spawnPose &&
      this.roadNetwork &&
      (this.roadNetwork.resolveVehicleCollisions(target.x, target.z, 1.02).collided ||
        !this.roadNetwork.hasBarrierClearance(target.x, target.z, target.heading, 1.02, 4.5, 3.0))
    ) {
      target = this.spawnPose;
    }
    this.place(target);
    return target;
  }

  /**
   * Pauses in place and discards partial accumulator time so resume has no time catch-up.
   */
  pause(): void {
    this.paused = true;
    this.accumulator = 0;
  }

  resume(): void {
    this.paused = false;
    this.accumulator = 0;
  }

  /**
   * Returns interpolated vehicle state for smooth rendering between 60 Hz ticks.
   */
  getInterpolatedState(alpha: number): VehicleState {
    const t = Math.max(0, Math.min(1, alpha));
    const a = this.prevState;
    const b = this.currState;
    const dh = normalizeAngle(b.heading - a.heading);
    return {
      ...b,
      x: a.x + (b.x - a.x) * t,
      z: a.z + (b.z - a.z) * t,
      heading: normalizeAngle(a.heading + dh * t),
      y: a.y + (b.y - a.y) * t,
      groundPitch: a.groundPitch + (b.groundPitch - a.groundPitch) * t,
      groundRoll: a.groundRoll + (b.groundRoll - a.groundRoll) * t,
      steerAngle: a.steerAngle + (b.steerAngle - a.steerAngle) * t,
      wheelSpin: a.wheelSpin + (b.wheelSpin - a.wheelSpin) * t,
      bodyRoll: a.bodyRoll + (b.bodyRoll - a.bodyRoll) * t,
      bodyPitch: a.bodyPitch + (b.bodyPitch - a.bodyPitch) * t,
    };
  }
}
