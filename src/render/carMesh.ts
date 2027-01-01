import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { VehicleState } from '../sim/vehicle.ts';

export interface Finish {
  color: number;
  roughness: number;
  metalness: number;
  emissive?: number;
  /** Lamp channel driven at runtime; emissive parts without one stay lit. */
  lamp?: 'tail' | 'reverse' | 'head';
}

export interface MeshPart {
  /** Already positioned and rotated in the parent's local frame. */
  geometry: THREE.BufferGeometry;
  finish: Finish;
}

export interface LampState {
  emissiveIntensity: number;
}

export interface CarRig {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  frontWheelPivots: [THREE.Object3D, THREE.Object3D];
  /** Transform-only nodes; the four wheels are drawn by one instanced mesh. */
  wheelSpinMeshes: THREE.Object3D[];
  headLightMat: LampState;
  tailLightMat: LampState;
  reverseLightMat: LampState;
  updateFromState: (state: VehicleState) => void;
}

export interface CarRigOptions {
  /** Body parts relative to the body group (axle height). Default: the hatchback. */
  body?: MeshPart[];
  /** Height of the rig origin above state.y. 0.04 suits the flat v0.1 road. */
  groundClearance?: number;
}

/**
 * Bakes colour, roughness, metalness and glow into vertex attributes so any
 * number of differently finished parts draw in one call. Consumes the inputs.
 */
export function mergeParts(parts: readonly MeshPart[]): THREE.BufferGeometry {
  const pieces = parts.map(({ geometry, finish }) => {
    const piece = geometry.index ? geometry.toNonIndexed() : geometry.clone();
    geometry.dispose();
    piece.deleteAttribute('uv');
    piece.clearGroups();
    const count = piece.getAttribute('position').count;
    const fill = (name: string, value: [number, number, number]) => {
      const data = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) data.set(value, i * 3);
      piece.setAttribute(name, new THREE.BufferAttribute(data, 3));
    };
    fill('color', new THREE.Color(finish.color).toArray() as [number, number, number]);
    fill('aSurface', [finish.roughness, finish.metalness, finish.lamp === 'tail' ? 1 : finish.lamp === 'reverse' ? 2 : finish.lamp === 'head' ? 3 : 0]);
    fill('aGlow', new THREE.Color(finish.emissive ?? 0).toArray() as [number, number, number]);
    return piece;
  });
  const merged = mergeGeometries(pieces);
  if (!merged) throw new Error('Car parts have mismatched attributes');
  for (const piece of pieces) piece.dispose();
  return merged;
}

/** A standard material reading the attributes written by mergeParts. */
export function createPartsMaterial(flatShading = true) {
  const tail = { value: 0.35 };
  const reverse = { value: 0 };
  const head = { value: 1 };
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTailGlow = tail;
    shader.uniforms.uHeadGlow = head;
    shader.uniforms.uReverseGlow = reverse;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
attribute vec3 aSurface;
attribute vec3 aGlow;
varying vec3 vSurface;
varying vec3 vGlow;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
vSurface = aSurface;
vGlow = aGlow;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
uniform float uTailGlow;
uniform float uHeadGlow;
uniform float uReverseGlow;
varying vec3 vSurface;
varying vec3 vGlow;`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = vSurface.x;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = vSurface.y;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
totalEmissiveRadiance += vGlow * (vSurface.z > 2.5 ? uHeadGlow : vSurface.z > 1.5 ? uReverseGlow : vSurface.z > 0.5 ? uTailGlow : 1.0);`);
  };
  material.customProgramCacheKey = () => 'car-parts';
  const lamp = (uniform: { value: number }): LampState => ({
    get emissiveIntensity() {
      return uniform.value;
    },
    set emissiveIntensity(value: number) {
      uniform.value = value;
    },
  });
  return { material, tail: lamp(tail), reverse: lamp(reverse), head: lamp(head) };
}

const PAINT: Finish = { color: 0x2563eb, roughness: 0.36, metalness: 0.22 }; // cobalt hatchback
const ROOF: Finish = { color: 0xe2e8f0, roughness: 0.42, metalness: 0.15 };
const TRIM: Finish = { color: 0x1e293b, roughness: 0.78, metalness: 0.1 };
const GLASS: Finish = { color: 0x1e293b, roughness: 0.15, metalness: 0.55 };
const HEADLIGHT: Finish = { color: 0xfffbeb, roughness: 0.2, metalness: 0, emissive: 0xfef3c7, lamp: 'head' };
const TAIL: Finish = { color: 0x991b1b, roughness: 0.25, metalness: 0, emissive: 0xdc2626, lamp: 'tail' };
const REVERSE: Finish = { color: 0xcbd5e1, roughness: 0.25, metalness: 0, emissive: 0xffffff, lamp: 'reverse' };
const TIRE: Finish = { color: 0x111827, roughness: 0.88, metalness: 0.05 };
const RIM: Finish = { color: 0xd1d5db, roughness: 0.35, metalness: 0.65 };

function box(finish: Finish, x: number, y: number, z: number, w: number, h: number, l: number, rx = 0): MeshPart {
  const geometry = new THREE.BoxGeometry(w, h, l);
  if (rx) geometry.rotateX(rx);
  return { geometry: geometry.translate(x, y, z), finish };
}

function hatchbackBody(): MeshPart[] {
  // Main beveled body shell (extruded side profile for clean hatchback lines)
  const sideProfile = new THREE.Shape();
  sideProfile.moveTo(-2.0, 0.18); // rear bumper bottom
  sideProfile.lineTo(1.98, 0.18); // front bumper bottom
  sideProfile.lineTo(2.04, 0.42); // front nose
  sideProfile.lineTo(1.9, 0.68); // hood front lip
  sideProfile.lineTo(0.88, 0.78); // base of windshield
  sideProfile.lineTo(0.32, 1.24); // top of windshield
  sideProfile.lineTo(-1.18, 1.24); // roofline
  sideProfile.lineTo(-1.82, 0.82); // hatchback rear glass
  sideProfile.lineTo(-2.02, 0.62); // rear deck
  sideProfile.closePath();

  const shell = new THREE.ExtrudeGeometry(sideProfile, {
    depth: 1.66,
    bevelEnabled: true,
    bevelThickness: 0.08,
    bevelSize: 0.06,
    bevelSegments: 2,
  });
  // Rotate so X->Z (length), extrude depth along X (width)
  shell.translate(0, 0, -0.83);
  shell.rotateY(-Math.PI / 2);

  const parts: MeshPart[] = [
    { geometry: shell, finish: PAINT },
    box(TRIM, 0, 0.11, 0, 1.78, 0.22, 4.02), // rocker skirt
    box(ROOF, 0, 1.29, -0.42, 1.44, 0.06, 1.48), // contrasting roof cap
    box(TRIM, 0, 1.26, -1.25, 1.42, 0.06, 0.22), // rear lip spoiler
    box(GLASS, 0, 0.99, 0.62, 1.48, 0.44, 0.62, 0.66), // windshield
    box(GLASS, 0, 0.99, -0.45, 1.74, 0.36, 1.75), // side windows
    box(GLASS, 0, 0.98, -1.5, 1.42, 0.38, 0.56, -0.58), // rear glass
    box(TRIM, 0, 0.44, 2.06, 0.92, 0.18, 0.08), // grille
    box(TRIM, 0, 0.28, -2.01, 1.78, 0.2, 0.16), // rear bumper
  ];
  for (const side of [-1, 1]) {
    parts.push(
      box(HEADLIGHT, side * 0.62, 0.56, 2.04, 0.32, 0.13, 0.08),
      box(PAINT, side * 0.96, 0.85, 0.56, 0.18, 0.1, 0.14), // mirrors
      box(TAIL, side * 0.62, 0.64, -2.04, 0.38, 0.13, 0.08),
      box(REVERSE, side * 0.36, 0.63, -2.045, 0.16, 0.09, 0.08)
    );
  }
  return parts;
}

const WHEEL_RADIUS = 0.34;
const WHEEL_WIDTH = 0.24;

function wheelGeometry(): THREE.BufferGeometry {
  return mergeParts([
    { geometry: new THREE.CylinderGeometry(WHEEL_RADIUS, WHEEL_RADIUS, WHEEL_WIDTH, 16).rotateZ(Math.PI / 2), finish: TIRE },
    { geometry: new THREE.CylinderGeometry(0.2, 0.2, WHEEL_WIDTH + 0.02, 10).rotateZ(Math.PI / 2), finish: RIM },
    box(TRIM, 0, 0, 0, WHEEL_WIDTH + 0.03, 0.34, 0.06), // spoke
  ]);
}

/**
 * Original unbranded low-poly compact hatchback modeled from scratch.
 * Local coordinates: +Z forward, +Y up, -X right (matches forward = (sin h, 0, cos h)).
 * Three draw calls per car: contact shadow, merged body, instanced wheels.
 */
export function createCarRig(options: CarRigOptions = {}): CarRig {
  const clearance = options.groundClearance ?? 0.04;
  const root = new THREE.Group();
  root.name = 'PlayerCar';
  root.rotation.order = 'YXZ'; // heading first, then the terrain pitch and roll

  const contactShadow = new THREE.Mesh(
    new THREE.PlaneGeometry(2.15, 4.35),
    new THREE.MeshBasicMaterial({
      color: 0x0b1120,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    })
  );
  contactShadow.rotation.x = -Math.PI / 2;
  contactShadow.position.y = 0.02 + clearance;
  root.add(contactShadow);

  // Body group (receives cosmetic roll & pitch only)
  const bodyGroup = new THREE.Group();
  bodyGroup.position.y = 0.36;
  root.add(bodyGroup);

  const paint = createPartsMaterial();
  const body = new THREE.Mesh(mergeParts(options.body ?? hatchbackBody()), paint.material);
  body.castShadow = true;
  body.receiveShadow = true;
  bodyGroup.add(body);

  // Wheel transforms: front left, front right (both steered), rear left, rear right.
  const hubs = [[0.84, 1.25], [-0.84, 1.25], [0.84, -1.25], [-0.84, -1.25]].map(([x, z]) => {
    const pivot = new THREE.Object3D();
    pivot.position.set(x, WHEEL_RADIUS, z);
    const spin = new THREE.Object3D();
    pivot.add(spin);
    root.add(pivot);
    return { pivot, spin };
  });
  // No shadow casting: the contact shadow covers the wheels and saves a draw each.
  const wheels = new THREE.InstancedMesh(wheelGeometry(), createPartsMaterial(false).material, hubs.length);
  wheels.name = 'wheels';
  const wheelMatrix = new THREE.Matrix4();
  const placeWheels = () => {
    hubs.forEach(({ pivot, spin }, i) => {
      pivot.updateMatrix();
      spin.updateMatrix();
      wheels.setMatrixAt(i, wheelMatrix.multiplyMatrices(pivot.matrix, spin.matrix));
    });
    wheels.instanceMatrix.needsUpdate = true;
  };
  placeWheels();
  root.add(wheels);

  const frontWheelPivots: [THREE.Object3D, THREE.Object3D] = [hubs[0].pivot, hubs[1].pivot];
  const wheelSpinMeshes: THREE.Object3D[] = hubs.map((hub) => hub.spin);

  const updateFromState = (state: VehicleState) => {
    root.position.set(state.x, state.y + clearance, state.z);
    root.rotation.set(-state.groundPitch, state.heading, -state.groundRoll, 'YXZ');

    bodyGroup.rotation.z = state.bodyRoll;
    bodyGroup.rotation.x = state.bodyPitch;

    frontWheelPivots[0].rotation.y = state.steerAngle;
    frontWheelPivots[1].rotation.y = state.steerAngle;
    for (const w of wheelSpinMeshes) w.rotation.x = state.wheelSpin;
    placeWheels();

    paint.tail.emissiveIntensity = state.braking ? 2.1 : 0.35;
    paint.reverse.emissiveIntensity = state.reversing ? 1.8 : 0.0;
  };

  return {
    root,
    bodyGroup,
    frontWheelPivots,
    wheelSpinMeshes,
    headLightMat: paint.head,
    tailLightMat: paint.tail,
    reverseLightMat: paint.reverse,
    updateFromState,
  };
}
