import * as THREE from 'three';
import { createCarRig, createPartsMaterial, mergeParts, type CarRig, type Finish, type MeshPart } from '../render/carMesh.ts';
import { createInitialVehicleState, type VehicleState } from '../sim/vehicle.ts';
import type { CarSpec, Fleet } from './fleet.ts';

function finish(color: number, roughness = 0.45): Finish {
  return { color, roughness, metalness: 0.17 };
}

// Keep the original suspension, tyre contact, steering, spin, lighting and lean
// hooks. All body dimensions below are metres relative to the axle centre.
export function createFleetCar(car: CarSpec, groundClearance?: number): CarRig {
  const rig = createCarRig({
    body: car.shape === 'hatch' ? undefined : bodyParts(car),
    groundClearance,
  });
  rig.root.name = car.id;
  return rig;
}

function bodyParts(car: CarSpec): MeshPart[] {
  const parts: MeshPart[] = [];

  const suv = car.shape === 'suv', sport = car.shape === 'coupe';
  const end = car.halfLength - 0.11;
  const belt = suv ? 0.84 : sport ? 0.58 : 0.71;
  const top = suv ? 1.42 : sport ? 0.98 : 1.24;
  const rear = suv ? -1.99 : sport ? -1.83 : -1.52;
  const front = sport ? 0.87 : 1.13;
  const roofRear = suv ? -1.79 : sport ? -0.91 : -1.29;
  const roofFront = sport ? 0.09 : 0.54;
  const paint = finish(car.paint, 0.29);
  const black = finish(0x161e29, 0.65);
  const silver = finish(0xe7ede9);
  const glass = finish(0x19364b, 0.15);
  const headlight: Finish = { ...finish(0xfff6df), emissive: 0xfdeac2, lamp: 'head' };
  const tailLight: Finish = { color: 0x991b1b, roughness: 0.25, metalness: 0, emissive: 0xdc2626, lamp: 'tail' };
  const reverseLight: Finish = { color: 0xcbd5e1, roughness: 0.25, metalness: 0, emissive: 0xffffff, lamp: 'reverse' };

  function part(geometry: THREE.BufferGeometry, surface: Finish) {
    parts.push({ geometry, finish: surface });
  }
  function box(surface: Finish, x: number, y: number, z: number, w: number, h: number, l: number, rz = 0) {
    const geometry = new THREE.BoxGeometry(w, h, l);
    if (rz) geometry.rotateZ(rz);
    part(geometry.translate(x, y, z), surface);
  }

  // Cut both wheel wells directly into the continuous lower body.
  const side = new THREE.Shape();
  side.moveTo(-end, 0.015);
  for (const axle of [-1.25, 1.25]) {
    side.lineTo(axle - 0.38, 0.015);
    side.absarc(axle, 0.015, 0.38, Math.PI, 0, true);
  }
  side.lineTo(end, 0.015);
  side.lineTo(end, belt - 0.16);
  side.lineTo(end - 0.23, belt - 0.08);
  side.lineTo(front, belt);
  side.lineTo(-end + 0.12, belt);
  side.lineTo(-end, belt - 0.09);
  side.closePath();
  const panel = new THREE.ExtrudeGeometry(side, {
    depth: 1.74, bevelThickness: 0.045, bevelSize: 0.025, bevelSegments: 1, curveSegments: 5,
  });
  part(panel.translate(0, 0, -0.87).rotateY(-Math.PI / 2), paint);

  // Taper the glass towards the roof. More rake and a longer bonnet on
  // the coupe, an upright tail and cargo rails on the utility vehicle.
  const canopy = new THREE.BoxGeometry();
  const vertices = canopy.attributes.position;
  for (let i = 0; i < vertices.count; i++) {
    const high = vertices.getY(i) > 0;
    const nose = vertices.getZ(i) > 0;
    vertices.setXYZ(i, vertices.getX(i) * (high ? 1.44 : 1.73),
      high ? top : belt, high ? (nose ? roofFront : roofRear) : (nose ? front : rear));
  }
  canopy.computeVertexNormals();
  part(canopy, glass);
  box(suv ? black : sport ? paint : silver, 0, top, (roofFront + roofRear) / 2,
    1.52, 0.085, roofFront - roofRear + 0.12);

  for (const sign of [-1, 1]) {
    box(black, sign * 0.8, (top + belt) / 2, sport ? -0.65 : -0.36,
      0.075, top - belt, 0.11, sign * Math.atan(0.145 / (top - belt)));
    box(paint, sign * 0.945, belt + 0.1, front - 0.2, 0.18, 0.105, 0.21);
    box(black, sign * 0.88, 0.025, 0, 0.1, 0.125, 1.68);
    box(silver, sign * 0.919, belt - 0.1, -0.28, 0.025, 0.04, 0.21);
    box(headlight, sign * 0.62, belt - 0.205, end, 0.42, 0.11, 0.09);
    box(tailLight, sign * 0.625, belt - 0.17, -end - 0.025,
      sport ? 0.43 : 0.23, sport ? 0.09 : 0.23, 0.075);
    box(reverseLight, sign * 0.37, belt - 0.19, -end - 0.025, 0.13, 0.065, 0.075);
    if (suv) box(silver, sign * 0.58, top + 0.08, -0.63, 0.075, 0.095, 1.95);
    if (sport) {
      box(black, sign * 0.52, belt + 0.055, -end + 0.14, 0.07, 0.13, 0.09);
      box(silver, sign * 0.64, 0, -end - 0.03, 0.24, 0.08, 0.105);
    }
  }
  box(black, 0, 0.135, end, 0.85, 0.17, 0.08);
  box(black, 0, 0.085, -end, 1.73, 0.18, 0.105);
  box(silver, 0, 0.22, -end - 0.045, 0.45, 0.115, 0.042);
  if (sport) {
    box(black, 0, belt + 0.118, -end + 0.13, 1.69, 0.055, 0.22);
    box(tailLight, 0, belt - 0.11, -end - 0.023, 1.05, 0.035, 0.072);
  } else {
    box(black, 0, top - 0.01, roofRear - 0.075, 1.5, 0.065, 0.2);
    box(tailLight, 0, top - 0.055, roofRear - 0.146, 0.52, 0.04, 0.045);
  }
  return parts;
}

/** Every bay surface and line in one mesh, laid on the ground it stands on. */
function parkingBays(fleet: Fleet): THREE.Mesh {
  const parts: MeshPart[] = [];
  const asphalt = finish(0x48515d, 0.94);
  const marking = finish(0xfff7dc);
  for (const p of fleet.parked) {
    const ground = fleet.groundAt(p);
    const transform = new THREE.Matrix4().compose(
      // Keep the slab's top just about level with the tyres.
      new THREE.Vector3(p.x, ground.y - 0.044, p.z),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(-ground.groundPitch, p.heading, -ground.groundRoll, 'YXZ')),
      new THREE.Vector3(1, 1, 1)
    );
    const slab = (surface: Finish, y: number, z: number, w: number, h: number, l: number) =>
      parts.push({ geometry: new THREE.BoxGeometry(w, h, l).translate(0, y, z).applyMatrix4(transform), finish: surface });
    slab(asphalt, 0.044, 0, 2.44, 0.02, 6);
    for (const end of [-1, 1]) slab(marking, 0.058, end * 2.88, 2.34, 0.01, 0.1);
  }
  const mesh = new THREE.Mesh(mergeParts(parts), createPartsMaterial().material);
  mesh.name = 'parkingBays';
  mesh.receiveShadow = true;
  return mesh;
}

// A rig belongs to one identity for its entire life. A swap changes which
// rig receives live simulation data, leaving the others in neutral.
export function createFleetRig(fleet: Fleet): Pick<CarRig, 'root' | 'updateFromState'> & { setHeadlights(intensity: number): void } {
  const root = new THREE.Group();
  root.name = 'CampusFleet';
  const rigs = new Map<CarSpec, CarRig>();
  for (const car of [fleet.active, ...fleet.parked.map(p => p.car)]) {
    // The sim already rests the axle on the terrain: no extra clearance.
    const rig = createFleetCar(car, 0);
    rigs.set(car, rig);
    root.add(rig.root);
  }
  root.add(parkingBays(fleet));

  let headIntensity = 1;
  function syncHeadlights() {
    for (const [car, rig] of rigs) rig.headLightMat.emissiveIntensity = car === fleet.active ? headIntensity : 0;
  }
  function setHeadlights(intensity: number) {
    const next = Number.isFinite(intensity) ? Math.min(1, Math.max(0, intensity)) : 0;
    if (next === headIntensity) return;
    headIntensity = next;
    syncHeadlights();
  }

  let lastActive: CarSpec | null = null;
  function updateFromState(state: VehicleState) {
    if (lastActive !== fleet.active) {
      for (const p of fleet.parked) {
        rigs.get(p.car)!.updateFromState({ ...createInitialVehicleState(p), ...fleet.groundAt(p) });
      }
      lastActive = fleet.active;
      syncHeadlights();
    }
    for (const [car, rig] of rigs) {
      const dx = rig.root.position.x - state.x, dz = rig.root.position.z - state.z;
      rig.root.visible = car === fleet.active || dx * dx + dz * dz < 225 * 225;
    }
    rigs.get(fleet.active)!.updateFromState(state);
  }
  return { root, updateFromState, setHeadlights };
}
