import { describe, expect, it } from 'vitest';
import campusMapRaw from '../../src/data/campus-map.json';
import type { CampusMapData } from '../../src/types/map.ts';
import { RoadNetwork } from '../../src/world/roadNetwork.ts';
import { KeyboardInputManager, type ControlState } from '../../src/sim/input.ts';
import { FIXED_DT, GameSimulation, MAX_STEPS_PER_FRAME } from '../../src/sim/simulation.ts';
import { normalizeAngle } from '../../src/sim/vehicle.ts';

const mapData = campusMapRaw as unknown as CampusMapData;
const roadNetwork = new RoadNetwork(mapData);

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

  it('Collision: Allmandring gate blocks straight-on and angled max-speed impacts without crossing or NaN', () => {
    const gate = mapData.spur.gate;
    // Place car 14 m east of gate facing directly into the gate at max speed (55 km/h)
    const approachHeading = Math.atan2(-gate.normal[0], -gate.normal[1]);
    for (const angleOffset of [0, 0.25]) {
      const startX = gate.position[0] + gate.normal[0] * 8;
      const startZ = gate.position[1] + gate.normal[1] * 8;
      const sim = new GameSimulation({ x: startX, z: startZ, heading: approachHeading + angleOffset }, roadNetwork);
      sim.currState.vLong = 55 / 3.6;

      let hitGate = false;
      for (let i = 0; i < 120; i++) {
        sim.stepFixed({ ...NEUTRAL, throttle: true });
        if (sim.currState.lastBarrierId === 'allmandring_gate') hitGate = true;
        // Verify car never crosses behind the gate plane
        const signedAlongGateNormal =
          (sim.currState.x - gate.position[0]) * gate.normal[0] +
          (sim.currState.z - gate.position[1]) * gate.normal[1];
        expect(signedAlongGateNormal).toBeGreaterThanOrEqual(1.0);
        expect(Number.isFinite(sim.currState.x)).toBe(true);
        expect(Number.isFinite(sim.currState.z)).toBe(true);
      }
      expect(hitGate).toBe(true);

      // Verify car can cleanly back away after colliding
      const beforeBackX = sim.currState.x;
      const beforeBackZ = sim.currState.z;
      for (let i = 0; i < 90; i++) {
        sim.stepFixed({ ...NEUTRAL, brake: true });
      }
      const distBacked = Math.hypot(sim.currState.x - beforeBackX, sim.currState.z - beforeBackZ);
      expect(distBacked).toBeGreaterThan(2.0);
    }
  });

  it('Reset & Focus: R restores zeroed pose and suppresses held keys until release + fresh press', () => {
    const sim = new GameSimulation(
      { x: mapData.spawn.position[0], z: mapData.spawn.position[1], heading: mapData.spawn.heading },
      roadNetwork
    );
    const inputMgr = new KeyboardInputManager({
      onReset: () => sim.resetToSafePose(false),
      onTogglePause: () => sim.pause(),
    });

    // Hold steering + throttle, then press R with no lastSafePose
    inputMgr.handleKeyDown(makeKeyEvent('KeyW'));
    inputMgr.handleKeyDown(makeKeyEvent('KeyA'));
    for (let i = 0; i < 20; i++) sim.stepFixed(inputMgr.getControlState());
    expect(sim.currState.speedKmh).toBeGreaterThan(0);

    inputMgr.handleKeyDown(makeKeyEvent('KeyR'));
    expect(sim.currState.speedKmh).toBe(0);
    expect(sim.currState.slipAngleDeg).toBe(0);
    expect(sim.currState.steerAngle).toBe(0);
    expect(sim.currState.x).toBeCloseTo(mapData.spawn.position[0], 2);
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

  it('Curb friction (Issue 1): grazing a curb slides smoothly and pulls away cleanly under W + steer', () => {
    // Use a straight segment of Pfaffenwaldring (loop edge 12) to test 2 deg and 10 deg curb contact
    const edge = roadNetwork.edges.find((e) => e.kind === 'loop' && e.length > 40)!;
    const roadHeading = Math.atan2(edge.tx, edge.tz);
    // Right normal of edge = (-tz, tx); place car just touching the right curb
    const rightX = -edge.tz;
    const rightZ = edge.tx;
    const curbDist = edge.halfWidth + 1.35 - 1.02;

    // 1. 2-degree graze at 48 km/h for 0.2 s: should stay > 30 km/h (before fix: dropped to 0.6 km/h)
    const grazeX = edge.ax + edge.tx * 5 + rightX * (curbDist - 0.05);
    const grazeZ = edge.az + edge.tz * 5 + rightZ * (curbDist - 0.05);
    const sim2 = new GameSimulation({ x: grazeX, z: grazeZ, heading: roadHeading - (2 * Math.PI) / 180 }, roadNetwork);
    sim2.currState.vLong = 48 / 3.6;
    for (let i = 0; i < 12; i++) {
      sim2.stepFixed({ ...NEUTRAL, throttle: true });
    }
    const speedAfter2Deg = sim2.currState.speedKmh;

    // 2. 10-degree contact for 1.0 s, then W + steer left to pull away -> exceeds 10 km/h within 1.5 s
    const sim10 = new GameSimulation({ x: grazeX, z: grazeZ, heading: roadHeading - (10 * Math.PI) / 180 }, roadNetwork);
    sim10.currState.vLong = 30 / 3.6;
    for (let i = 0; i < 60; i++) {
      sim10.stepFixed({ ...NEUTRAL, throttle: true });
    }
    for (let i = 0; i < 90; i++) {
      sim10.stepFixed({ ...NEUTRAL, throttle: true, steerLeft: true });
    }
    const speedAfterEscape = sim10.currState.speedKmh;

    console.info(`Issue 1 probe (AFTER): 2deg@0.2s=${speedAfter2Deg.toFixed(2)} km/h, 10deg escape@1.5s=${speedAfterEscape.toFixed(2)} km/h`);
    expect(speedAfter2Deg).toBeGreaterThan(30);
    expect(speedAfterEscape).toBeGreaterThan(15);
  });

  it('Pull-off end normal (Issue 3): driving straight from outer pull-off bay has no lateral teleport jump', () => {
    const sp = mapData.spawn;
    const sinH = Math.sin(sp.heading);
    const cosH = Math.cos(sp.heading);
    // Outer bay position (same as ember coupe: 1.6 m forward, 2.65 m right of spawn)
    const startX = sp.position[0] + sinH * 1.6 - cosH * 2.65;
    const startZ = sp.position[1] + cosH * 1.6 + sinH * 2.65;
    const sim = new GameSimulation({ x: startX, z: startZ, heading: sp.heading }, roadNetwork);
    const wOnly: ControlState = { ...NEUTRAL, throttle: true };

    let maxLatStep = 0;
    for (let i = 0; i < 180; i++) {
      const px = sim.currState.x;
      const pz = sim.currState.z;
      sim.stepFixed(wOnly);
      const dx = sim.currState.x - px;
      const dz = sim.currState.z - pz;
      const lat = Math.abs(-dx * cosH + dz * sinH);
      if (lat > maxLatStep) maxLatStep = lat;
    }
    console.info(`Issue 3 probe: maxSingleTickLateralJump=${maxLatStep.toFixed(3)} m`);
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
});
