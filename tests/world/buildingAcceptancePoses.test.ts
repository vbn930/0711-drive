import { describe, expect, it } from 'vitest';
import raw from '../../assets/world/buildings/buildings.json';
import expectedRaw from './building-acceptance-expectations.json';
import { buildingInteractionPoints, parseBuildingsData, toModelXZ } from '../../src/buildings3d/data.ts';
import { buildingLodDistance, SWITCH_HYSTERESIS } from '../../src/buildings3d/layer.ts';
import { CAMERA } from '../../src/camera/cameraController.ts';
type Profile = 'desktop' | 'mobile';
type Pose = { x: number; z: number; heading: number };
const data = parseBuildingsData(raw);
const expected = expectedRaw as Record<string, { browser: Record<Profile, Record<'near' | 'far', Pose>> }>;
// Include maximum chase offset and a safety margin for fixture rounding.
const margin = Math.max(10, Math.hypot(CAMERA.chaseBack + .65, CAMERA.chaseUp - CAMERA.pivotUp + .2) + 2);
describe('browser acceptance poses', () => {
  it('NWZ I off-body camera does not activate the mobile near mesh in its empty bounding-box gap', () => {
    const b=data.buildings.find(b=>b.id==='nwz1')!;
    const p=buildingInteractionPoints(b),xs=p.map(q=>q[0]),zs=p.map(q=>q[1]);
    const box={minX:Math.min(...xs),maxX:Math.max(...xs),minZ:Math.min(...zs),maxZ:Math.max(...zs)};
    const [x,z]=toModelXZ(b,-277.489222,-163.024434);
    expect(buildingLodDistance(b,'desktop',box,x,z)).toBe(0);
    expect(buildingLodDistance(b,'mobile',box,x,z)).toBeCloseTo(23.777,2);
    expect(buildingLodDistance(b,'mobile',box,x,z)).toBeGreaterThan(b.switchDistanceMobileM*SWITCH_HYSTERESIS);
  });
  it('covers exactly every replacement', () => {
    expect(Object.keys(expected).sort()).toEqual(data.buildings.map(b => b.id).sort());
  });
  for (const b of data.buildings) for (const profile of ['desktop', 'mobile'] as const) {
    it(`${b.id} ${profile}: near and far are outside the hysteresis band with a camera margin`, () => {
      const p = buildingInteractionPoints(b);
      const xs = p.map(q => q[0]), zs = p.map(q => q[1]);
      const [minX, maxX, minZ, maxZ] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
      const distance = (q: Pose) => {
        const [x,z] = toModelXZ(b, q.x, q.z);
        return buildingLodDistance(b, profile, {minX,maxX,minZ,maxZ}, x,z);
      };
      const limit = profile === 'desktop' ? b.switchDistanceM : b.switchDistanceMobileM;
      const poses = expected[b.id].browser[profile];
      for (const level of ['near','far'] as const) {
        const q = poses[level];
        expect([q.x,q.z,q.heading].every(Number.isFinite), level).toBe(true);
      }
      expect(distance(poses.near), 'near even if camera is farther than car').toBeLessThanOrEqual(limit - margin);
      expect(distance(poses.far), 'far even with previous near LOD and camera closer than car').toBeGreaterThanOrEqual(limit * SWITCH_HYSTERESIS + margin);
    });
  }
});
