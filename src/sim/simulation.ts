import type { ControlState } from './input.ts';
import type { RoadNetwork } from '../world/roadNetwork.ts';
import {
  cloneVehicleState,
  createInitialVehicleState,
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
  readonly roadNetwork: RoadNetwork | null;

  dynamics?: VehicleDynamics;
  prevState: VehicleState;
  currState: VehicleState;
  lastSafePose: { current: VehiclePose | null } = { current: null };

  paused = false;
  simTime = 0;
  accumulator = 0;
  cameraSnapRequested = true;

  constructor(spawnPose: VehiclePose, roadNetwork: RoadNetwork | null) {
    this.spawnPose = { ...spawnPose };
    this.roadNetwork = roadNetwork;
    this.currState = createInitialVehicleState(this.spawnPose);
    this.prevState = cloneVehicleState(this.currState);
    if (roadNetwork) {
      const surface = roadNetwork.querySurface(this.currState.x, this.currState.z);
      this.currState.roadName = surface.roadName;
      this.currState.nearestLandmark = surface.nearestLandmark;
      this.prevState = cloneVehicleState(this.currState);
    }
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
      stepVehicle(this.currState, stepInput, FIXED_DT, this.roadNetwork, this.lastSafePose, this.dynamics);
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
    stepVehicle(this.currState, input, FIXED_DT, this.roadNetwork, this.lastSafePose, this.dynamics);
    this.simTime += FIXED_DT;
  }

  /**
   * Resets vehicle to lastSafePose (or spawn if none), zeroes velocity/slip/steering,
   * resets interpolation state, and flags an immediate camera snap.
   */
  resetToSafePose(forceSpawn = false): VehiclePose {
    let target = !forceSpawn && this.lastSafePose.current ? this.lastSafePose.current : this.spawnPose;
    if (
      target !== this.spawnPose &&
      this.roadNetwork &&
      (this.roadNetwork.resolveVehicleCollisions(target.x, target.z, 1.02).collided ||
        !this.roadNetwork.hasBarrierClearance(target.x, target.z, target.heading, 1.02, 4.5, 3.0))
    ) {
      target = this.spawnPose;
    }
    const roadName = this.roadNetwork
      ? this.roadNetwork.querySurface(target.x, target.z).roadName
      : 'Universitätsstraße';
    this.currState = createInitialVehicleState(target, roadName);
    if (this.roadNetwork) {
      this.currState.nearestLandmark = this.roadNetwork.querySurface(target.x, target.z).nearestLandmark;
    }
    this.prevState = cloneVehicleState(this.currState);
    this.accumulator = 0;
    this.cameraSnapRequested = true;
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
      steerAngle: a.steerAngle + (b.steerAngle - a.steerAngle) * t,
      wheelSpin: a.wheelSpin + (b.wheelSpin - a.wheelSpin) * t,
      bodyRoll: a.bodyRoll + (b.bodyRoll - a.bodyRoll) * t,
      bodyPitch: a.bodyPitch + (b.bodyPitch - a.bodyPitch) * t,
    };
  }
}
