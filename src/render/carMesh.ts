import * as THREE from 'three';
import type { VehicleState } from '../sim/vehicle.ts';

export interface CarRig {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  frontWheelPivots: [THREE.Group, THREE.Group];
  wheelSpinMeshes: THREE.Object3D[];
  tailLightMat: THREE.MeshStandardMaterial;
  reverseLightMat: THREE.MeshStandardMaterial;
  updateFromState: (state: VehicleState) => void;
}

/**
 * Original unbranded low-poly compact hatchback modeled from scratch.
 * Local coordinates: +Z forward, +Y up, -X right (matches forward = (sin h, 0, cos h)).
 */
export function createCarRig(): CarRig {
  const root = new THREE.Group();
  root.name = 'PlayerCar';

  // Ground contact shadow plane
  const shadowGeo = new THREE.PlaneGeometry(2.15, 4.35);
  const shadowMat = new THREE.MeshBasicMaterial({
    color: 0x0b1120,
    transparent: true,
    opacity: 0.34,
    depthWrite: false,
  });
  const contactShadow = new THREE.Mesh(shadowGeo, shadowMat);
  contactShadow.rotation.x = -Math.PI / 2;
  contactShadow.position.y = 0.06;
  root.add(contactShadow);

  // Body group (receives cosmetic roll & pitch only)
  const bodyGroup = new THREE.Group();
  bodyGroup.position.y = 0.36;
  root.add(bodyGroup);

  const paintMat = new THREE.MeshStandardMaterial({
    color: 0x2563eb, // Original vivid cobalt hatchback paint
    roughness: 0.36,
    metalness: 0.22,
    flatShading: true,
  });
  const roofAccentMat = new THREE.MeshStandardMaterial({
    color: 0xe2e8f0, // Contrasting light silver roof
    roughness: 0.42,
    metalness: 0.15,
    flatShading: true,
  });
  const trimMat = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    roughness: 0.78,
    metalness: 0.1,
    flatShading: true,
  });
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    roughness: 0.15,
    metalness: 0.55,
  });
  const headlightMat = new THREE.MeshStandardMaterial({
    color: 0xfffbeb,
    emissive: 0xfef3c7,
    emissiveIntensity: 0.85,
    roughness: 0.2,
  });
  const tailLightMat = new THREE.MeshStandardMaterial({
    color: 0x991b1b,
    emissive: 0xdc2626,
    emissiveIntensity: 0.35,
    roughness: 0.25,
  });
  const reverseLightMat = new THREE.MeshStandardMaterial({
    color: 0xcbd5e1,
    emissive: 0xffffff,
    emissiveIntensity: 0.0,
    roughness: 0.25,
  });

  // Lower rocker skirt / chassis
  const skirt = new THREE.Mesh(new THREE.BoxGeometry(1.78, 0.22, 4.02), trimMat);
  skirt.position.set(0, 0.11, 0);
  skirt.castShadow = true;
  skirt.receiveShadow = true;
  bodyGroup.add(skirt);

  // Main beveled body shell (extruded side profile for clean hatchback lines!)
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

  const extrudeGeo = new THREE.ExtrudeGeometry(sideProfile, {
    depth: 1.66,
    bevelEnabled: true,
    bevelThickness: 0.08,
    bevelSize: 0.06,
    bevelSegments: 2,
  });
  // Rotate so X->Z (length), extrude depth along X (width)
  extrudeGeo.translate(0, 0, -0.83);
  extrudeGeo.rotateY(-Math.PI / 2);

  const mainShell = new THREE.Mesh(extrudeGeo, paintMat);
  mainShell.castShadow = true;
  mainShell.receiveShadow = true;
  bodyGroup.add(mainShell);

  // Contrasting light roof cap
  const roofCap = new THREE.Mesh(new THREE.BoxGeometry(1.44, 0.06, 1.48), roofAccentMat);
  roofCap.position.set(0, 1.29, -0.42);
  roofCap.castShadow = true;
  bodyGroup.add(roofCap);

  // Rear hatchback lip spoiler
  const spoiler = new THREE.Mesh(new THREE.BoxGeometry(1.42, 0.06, 0.22), trimMat);
  spoiler.position.set(0, 1.26, -1.25);
  bodyGroup.add(spoiler);

  // Contrasting dark window band (windshield, side windows, rear glass)
  const windshield = new THREE.Mesh(new THREE.BoxGeometry(1.48, 0.44, 0.62), glassMat);
  windshield.position.set(0, 0.99, 0.62);
  windshield.rotation.x = 0.66;
  bodyGroup.add(windshield);

  const sideWindows = new THREE.Mesh(new THREE.BoxGeometry(1.74, 0.36, 1.75), glassMat);
  sideWindows.position.set(0, 0.99, -0.45);
  bodyGroup.add(sideWindows);

  const rearGlass = new THREE.Mesh(new THREE.BoxGeometry(1.42, 0.38, 0.56), glassMat);
  rearGlass.position.set(0, 0.98, -1.5);
  rearGlass.rotation.x = -0.58;
  bodyGroup.add(rearGlass);

  // Front grille & bumpers
  const grille = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.18, 0.08), trimMat);
  grille.position.set(0, 0.44, 2.06);
  bodyGroup.add(grille);

  const rearBumper = new THREE.Mesh(new THREE.BoxGeometry(1.78, 0.2, 0.16), trimMat);
  rearBumper.position.set(0, 0.28, -2.01);
  bodyGroup.add(rearBumper);

  // Inset Headlights
  for (const side of [-1, 1]) {
    const hl = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.13, 0.08), headlightMat);
    hl.position.set(side * 0.62, 0.56, 2.04);
    bodyGroup.add(hl);

    // Side mirrors
    const mirror = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.1, 0.14), paintMat);
    mirror.position.set(side * 0.96, 0.85, 0.56);
    bodyGroup.add(mirror);

    // Inset Taillights (brake responsive)
    const tl = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.13, 0.08), tailLightMat);
    tl.position.set(side * 0.62, 0.64, -2.04);
    bodyGroup.add(tl);

    // Reverse lamps (illuminated in reverse)
    const rl = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.09, 0.08), reverseLightMat);
    rl.position.set(side * 0.36, 0.63, -2.045);
    bodyGroup.add(rl);
  }

  // Wheel arches & 4 spinning wheels (front 2 steered)
  const tireMat = new THREE.MeshStandardMaterial({
    color: 0x111827,
    roughness: 0.88,
    metalness: 0.05,
  });
  const rimMat = new THREE.MeshStandardMaterial({
    color: 0xd1d5db,
    roughness: 0.35,
    metalness: 0.65,
  });

  const wheelRadius = 0.34;
  const wheelWidth = 0.24;
  const tireGeo = new THREE.CylinderGeometry(wheelRadius, wheelRadius, wheelWidth, 16);
  tireGeo.rotateZ(Math.PI / 2);
  const rimGeo = new THREE.CylinderGeometry(0.2, 0.2, wheelWidth + 0.02, 10);
  rimGeo.rotateZ(Math.PI / 2);
  const spokeGeo = new THREE.BoxGeometry(wheelWidth + 0.03, 0.34, 0.06);

  function buildWheel(): THREE.Group {
    const spinGroup = new THREE.Group();
    const tire = new THREE.Mesh(tireGeo, tireMat);
    tire.castShadow = true;
    spinGroup.add(tire);
    const rim = new THREE.Mesh(rimGeo, rimMat);
    spinGroup.add(rim);
    const spoke = new THREE.Mesh(spokeGeo, trimMat);
    spinGroup.add(spoke);
    return spinGroup;
  }

  const frontLeftPivot = new THREE.Group();
  frontLeftPivot.position.set(0.84, wheelRadius, 1.25);
  const flSpin = buildWheel();
  frontLeftPivot.add(flSpin);
  root.add(frontLeftPivot);

  const frontRightPivot = new THREE.Group();
  frontRightPivot.position.set(-0.84, wheelRadius, 1.25);
  const frSpin = buildWheel();
  frontRightPivot.add(frSpin);
  root.add(frontRightPivot);

  const rearLeft = buildWheel();
  rearLeft.position.set(0.84, wheelRadius, -1.25);
  root.add(rearLeft);

  const rearRight = buildWheel();
  rearRight.position.set(-0.84, wheelRadius, -1.25);
  root.add(rearRight);

  const wheelSpinMeshes: THREE.Object3D[] = [flSpin, frSpin, rearLeft, rearRight];

  const updateFromState = (state: VehicleState) => {
    root.position.set(state.x, 0.04, state.z);
    root.rotation.y = state.heading;

    bodyGroup.rotation.z = state.bodyRoll;
    bodyGroup.rotation.x = state.bodyPitch;

    frontLeftPivot.rotation.y = state.steerAngle;
    frontRightPivot.rotation.y = state.steerAngle;

    for (const w of wheelSpinMeshes) {
      w.rotation.x = state.wheelSpin;
    }

    tailLightMat.emissiveIntensity = state.braking ? 2.1 : 0.35;
    reverseLightMat.emissiveIntensity = state.reversing ? 1.8 : 0.0;
  };

  return {
    root,
    bodyGroup,
    frontWheelPivots: [frontLeftPivot, frontRightPivot],
    wheelSpinMeshes,
    tailLightMat,
    reverseLightMat,
    updateFromState,
  };
}
