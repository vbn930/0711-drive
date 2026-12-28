import { describe, expect, it } from 'vitest';
import { KeyboardInputManager, type ControlState } from '../../src/sim/input.ts';
import { FIXED_DT, GameSimulation, MAX_STEPS_PER_FRAME } from '../../src/sim/simulation.ts';
import { normalizeAngle } from '../../src/sim/vehicle.ts';
import { createFlatHeightSampler } from '../helpers/fakeWorld.ts';
import { setup, spawn } from '../physics/setup.ts';

const NEUTRAL: ControlState = {
  throttle: false,
  brake: false,
  steerLeft: false,
  steerRight: false,
  handbrake: false,
};

function makeKeyEvent(code: string, repeat = false) {
  let prevented = false;
  return {
    code,
    repeat,
    target: null,
    preventDefault: () => {
      prevented = true;
    },
    wasPrevented: () => prevented,
  };
}

describe('Vaihingen Drive deterministic vehicle & timing checks', () => {
  it('Acceleration: W and ArrowUp reach >=25 km/h, move >=10 m in 3 s, and respect 55 km/h cap', () => {
    for (const keyCode of ['KeyW', 'ArrowUp']) {
      const sim = new GameSimulation({ x: 0, z: 0, heading: 0 }, null);
      const inputMgr = new KeyboardInputManager({ onReset: () => {}, onTogglePause: () => {} });
      inputMgr.handleKeyDown(makeKeyEvent(keyCode));

      for (let i = 0; i < 180; i++) {
        sim.stepFixed(inputMgr.getControlState());
      }
      expect(sim.currState.speedKmh).toBeGreaterThanOrEqual(25);
      expect(sim.currState.z).toBeGreaterThanOrEqual(10);

      // Longer straight run (10 s more) to verify 55 km/h cap within 1 km/h
      for (let i = 0; i < 600; i++) {
        sim.stepFixed(inputMgr.getControlState());
      }
      expect(sim.currState.speedKmh).toBeLessThanOrEqual(56);
      expect(sim.currState.speedKmh).toBeGreaterThanOrEqual(53.5);
    }
  });

  it('Steering: at 22 km/h, 0.6 s left/right (A/D and ArrowLeft/Right) turns >=8 deg with wheel return', () => {
    const cases: [string, number][] = [
      ['KeyA', 1],
      ['KeyD', -1],
      ['ArrowLeft', 1],
      ['ArrowRight', -1],
    ];

    for (const [keyCode, expectedSign] of cases) {
      const sim = new GameSimulation({ x: 0, z: 0, heading: 0 }, null);
      sim.currState.vLong = 22.5 / 3.6;
      const inputMgr = new KeyboardInputManager({ onReset: () => {}, onTogglePause: () => {} });
      inputMgr.handleKeyDown(makeKeyEvent(keyCode));

      for (let i = 0; i < 36; i++) {
        sim.stepFixed(inputMgr.getControlState());
      }
      const deltaDeg = (normalizeAngle(sim.currState.heading) * 180) / Math.PI;
      expect(Math.sign(deltaDeg)).toBe(expectedSign);
      expect(Math.abs(deltaDeg)).toBeGreaterThanOrEqual(8);
      expect(Math.sign(sim.currState.steerAngle)).toBe(expectedSign);

      // Release key and verify front wheels return to center
      inputMgr.handleKeyUp(makeKeyEvent(keyCode));
      for (let i = 0; i < 30; i++) {
        sim.stepFixed(inputMgr.getControlState());
      }
      expect(Math.abs(sim.currState.steerAngle)).toBeLessThan(0.01);
    }
  });

  it('Brake and reverse: stops from 30 km/h within 2 s and 13 m without flip, then reverses <=16 km/h', () => {
    const sim = new GameSimulation({ x: 0, z: 0, heading: 0 }, null);
    sim.currState.vLong = 30 / 3.6;

    const brakeInput: ControlState = { ...NEUTRAL, brake: true };
    let stopTick = -1;
    let sawNegativeBeforeRelease = false;
    for (let i = 1; i <= 120; i++) {
      sim.stepFixed(brakeInput);
      if (sim.currState.vLong < 0) sawNegativeBeforeRelease = true;
      if (sim.currState.vLong === 0) {
        stopTick = i;
        break;
      }
    }
    expect(stopTick).toBeGreaterThan(0);
    expect(stopTick / 60).toBeLessThanOrEqual(2.0);
    expect(sim.currState.z).toBeLessThanOrEqual(13.0);
    expect(sawNegativeBeforeRelease).toBe(false);

    // Release at zero, then hold S again to reverse >= 5 m and stay <= 16 km/h
    sim.stepFixed(NEUTRAL);
    const startZ = sim.currState.z;
    for (let i = 0; i < 240; i++) {
      sim.stepFixed(brakeInput);
    }
    expect(startZ - sim.currState.z).toBeGreaterThanOrEqual(5);
    expect(sim.currState.gear).toBe('R');
    expect(Math.abs(sim.currState.speedKmh)).toBeLessThanOrEqual(16);

    // Pressing W while reversing slows through zero first
    const throttleInput: ControlState = { ...NEUTRAL, throttle: true };
    const revSpeedBefore = sim.currState.vLong;
    sim.stepFixed(throttleInput);
    expect(sim.currState.vLong).toBeGreaterThan(revSpeedBefore);
    expect(sim.currState.vLong).toBeLessThanOrEqual(0);
  });

  it('Handbrake: increases peak slip by >=8 deg at 30 km/h, recovers <5 deg within 1 s, and Space slows car', () => {
    // Normal steer run at 30 km/h
    const normalSim = new GameSimulation({ x: 0, z: 0, heading: 0 }, null);
    normalSim.currState.vLong = 30 / 3.6;
    let normalPeakSlip = 0;
    for (let i = 0; i < 45; i++) {
      normalSim.stepFixed({ ...NEUTRAL, steerLeft: true });
      if (normalSim.currState.slipAngleDeg > normalPeakSlip) {
        normalPeakSlip = normalSim.currState.slipAngleDeg;
      }
    }

    // Handbrake + same steer at 30 km/h
    const hbSim = new GameSimulation({ x: 0, z: 0, heading: 0 }, null);
    hbSim.currState.vLong = 30 / 3.6;
    let hbPeakSlip = 0;
    for (let i = 0; i < 45; i++) {
      hbSim.stepFixed({ ...NEUTRAL, steerLeft: true, handbrake: true });
      if (hbSim.currState.slipAngleDeg > hbPeakSlip) {
        hbPeakSlip = hbSim.currState.slipAngleDeg;
      }
    }
    expect(hbPeakSlip - normalPeakSlip).toBeGreaterThanOrEqual(8);

    // Release handbrake & straighten -> slip drops below 5 deg within 1 s
    for (let i = 0; i < 60; i++) {
      hbSim.stepFixed(NEUTRAL);
    }
    expect(hbSim.currState.slipAngleDeg).toBeLessThan(5);

    // Space alone slows the car noticeably faster than coasting
    const coastSim = new GameSimulation({ x: 0, z: 0, heading: 0 }, null);
    const spaceSim = new GameSimulation({ x: 0, z: 0, heading: 0 }, null);
    coastSim.currState.vLong = 30 / 3.6;
    spaceSim.currState.vLong = 30 / 3.6;
    for (let i = 0; i < 60; i++) {
      coastSim.stepFixed(NEUTRAL);
      spaceSim.stepFixed({ ...NEUTRAL, handbrake: true });
    }
    expect(spaceSim.currState.vLong).toBeLessThan(coastSim.currState.vLong - 2.0);
  });

  it('Reset & Focus: R restores zeroed pose and suppresses held keys until release + fresh press', () => {
    const { sim } = setup(createFlatHeightSampler(), spawn);
    sim.lastSafePose.current = { ...spawn };
    const inputMgr = new KeyboardInputManager({
      onReset: () => sim.resetToSafePose(false),
      onTogglePause: () => sim.pause(),
    });

    // Hold steering + throttle, then press R with the spawn as the saved pose
    inputMgr.handleKeyDown(makeKeyEvent('KeyW'));
    inputMgr.handleKeyDown(makeKeyEvent('KeyA'));
    for (let i = 0; i < 20; i++) sim.stepFixed(inputMgr.getControlState());
    expect(sim.currState.speedKmh).toBeGreaterThan(0);

    inputMgr.handleKeyDown(makeKeyEvent('KeyR'));
    expect(sim.currState.speedKmh).toBe(0);
    expect(sim.currState.slipAngleDeg).toBe(0);
    expect(sim.currState.steerAngle).toBe(0);
    expect(sim.currState.x).toBeCloseTo(spawn.x, 2);
    expect(sim.cameraSnapRequested).toBe(true);

    // Repeat KeyW without releasing must remain suppressed
    inputMgr.handleKeyDown(makeKeyEvent('KeyW', true));
    expect(inputMgr.getControlState().throttle).toBe(false);

    // Release and press fresh -> accepted
    inputMgr.handleKeyUp(makeKeyEvent('KeyW'));
    inputMgr.handleKeyDown(makeKeyEvent('KeyW'));
    expect(inputMgr.getControlState().throttle).toBe(true);

    // Pause during throttle produces zero displacement
    sim.pause();
    inputMgr.clearAllOnFocusLoss();
    const px = sim.currState.x;
    const pz = sim.currState.z;
    sim.advanceFrame(0.05, inputMgr.getControlState());
    expect(sim.currState.x).toBe(px);
    expect(sim.currState.z).toBe(pz);
    sim.resume();
    expect(inputMgr.getControlState().throttle).toBe(false);
  });

  it('Fixed timestep: 30, 60, and 120 Hz match over 10 s and 500 ms stall clamps to <=6 steps', () => {
    const schedule = (simTime: number): ControlState => ({
      throttle: simTime < 7.0,
      brake: simTime >= 7.5 && simTime < 8.5,
      steerLeft: simTime >= 2.0 && simTime < 3.5,
      steerRight: simTime >= 4.5 && simTime < 6.0,
      handbrake: simTime >= 5.0 && simTime < 5.5,
    });

    const runAtHz = (hz: number) => {
      const sim = new GameSimulation({ x: 0, z: 0, heading: 0 }, null);
      const frameDt = 1 / hz;
      const totalFrames = hz * 10;
      for (let f = 0; f < totalFrames; f++) {
        sim.advanceFrame(frameDt, schedule);
      }
      return sim.currState;
    };

    const s30 = runAtHz(30);
    const s60 = runAtHz(60);
    const s120 = runAtHz(120);

    for (const other of [s30, s120]) {
      expect(Math.hypot(other.x - s60.x, other.z - s60.z)).toBeLessThanOrEqual(0.25);
      expect((Math.abs(normalizeAngle(other.heading - s60.heading)) * 180) / Math.PI).toBeLessThanOrEqual(1.0);
      expect(Math.abs(other.speedKmh - s60.speedKmh)).toBeLessThanOrEqual(0.5);
    }

    // 500 ms stall test
    const stallSim = new GameSimulation({ x: 0, z: 0, heading: 0 }, null);
    const res = stallSim.advanceFrame(0.5, { ...NEUTRAL, throttle: true });
    expect(res.stepsExecuted).toBeLessThanOrEqual(MAX_STEPS_PER_FRAME);
    expect(stallSim.accumulator).toBeLessThan(FIXED_DT);
  });

  it('Pull-off end normal (Issue 3): driving straight from outer pull-off bay has no lateral teleport jump', () => {
    const sinH = Math.sin(spawn.heading);
    const cosH = Math.cos(spawn.heading);
    // Outer bay position (same as ember coupe: 1.6 m forward, 2.65 m right of spawn)
    const start = {
      x: spawn.x + sinH * 1.6 - cosH * 2.65,
      z: spawn.z + cosH * 1.6 + sinH * 2.65,
      heading: spawn.heading,
    };
    const { sim } = setup(createFlatHeightSampler(), start);

    let maxLatStep = 0;
    for (let i = 0; i < 180; i++) {
      const px = sim.currState.x;
      const pz = sim.currState.z;
      sim.stepFixed({ ...NEUTRAL, throttle: true });
      const lat = Math.abs(-(sim.currState.x - px) * cosH + (sim.currState.z - pz) * sinH);
      if (lat > maxLatStep) maxLatStep = lat;
      expect(sim.currState.colliding).toBe(false);
    }
    expect(maxLatStep).toBeLessThan(0.35);
  });

  it('Focus-loss key repeat: repeat keydown after blur/focus-loss does not re-accelerate until fresh press', () => {
    const inputMgr = new KeyboardInputManager({ onReset: () => {}, onTogglePause: () => {} });
    inputMgr.handleKeyDown(makeKeyEvent('KeyW', false));
    expect(inputMgr.getControlState().throttle).toBe(true);

    inputMgr.clearAllOnFocusLoss();
    expect(inputMgr.getControlState().throttle).toBe(false);

    // OS repeat keydown while key was still physically held across blur must NOT activate throttle
    inputMgr.handleKeyDown(makeKeyEvent('KeyW', true));
    expect(inputMgr.getControlState().throttle).toBe(false);

    // Fresh non-repeat press activates throttle
    inputMgr.handleKeyDown(makeKeyEvent('KeyW', false));
    expect(inputMgr.getControlState().throttle).toBe(true);
  });

  it('Deterministic gravel/road transition: identical inputs produce bit-identical state and slow down on gravel', () => {
    const makeGravelBandRoads = () => ({
      surfaceAt: (_x: number, z: number) => (z >= 15 && z <= 120 ? ('gravel' as const) : ('road' as const)),
      isOnRoad: (_x: number, z: number) => z < 15 || z > 120,
      describe: (_x: number, z: number) => ({
        roadName: z >= 15 && z <= 120 ? 'Pfaffenwald Track' : 'Universitätsstraße',
        nearestLandmark: null,
      }),
    });
    const makeAllRoad = () => ({
      surfaceAt: () => 'road' as const,
      isOnRoad: () => true,
      describe: () => ({ roadName: 'Universitätsstraße', nearestLandmark: null }),
    });

    const runDrive = (roads: ReturnType<typeof makeGravelBandRoads>) => {
      const { sim } = setup(createFlatHeightSampler(), { x: 0, z: 0, heading: 0 }, roads);
      for (let i = 0; i < 360; i++) {
        sim.stepFixed({
          throttle: i < 300,
          brake: i >= 320,
          steerLeft: i >= 90 && i < 120,
          steerRight: i >= 120 && i < 150,
          handbrake: false,
        });
      }
      return sim.currState;
    };

    const a = runDrive(makeGravelBandRoads());
    const b = runDrive(makeGravelBandRoads());
    const allRoad = runDrive(makeAllRoad());
    expect(a).toEqual(b);
    expect(a.z).toBeLessThan(allRoad.z - 2);
  });
});
