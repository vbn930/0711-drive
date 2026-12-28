import * as THREE from 'three';
import type { BuildingData, CampusMapData, Vec2 } from '../types/map.ts';

export interface WorldVisuals {
  root: THREE.Group;
  occluders: THREE.Object3D[];
}

function makeWindowTexture(baseHex: string, windowHex: string, bandColor: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, 128, 128);

  // Subtle horizontal concrete bands
  ctx.fillStyle = bandColor;
  for (let y = 0; y < 128; y += 32) {
    ctx.fillRect(0, y, 128, 5);
  }

  // Repeated window strips
  ctx.fillStyle = windowHex;
  for (let y = 10; y < 128; y += 32) {
    for (let x = 8; x < 120; x += 24) {
      ctx.fillRect(x, y, 16, 15);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(0.08, 0.08);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeSignTexture(title: string, subtitle: string, bg = '#f8fafc', fg = '#0f172a', accent = '#1d4ed8'): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 192;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 512, 192);

  ctx.strokeStyle = accent;
  ctx.lineWidth = 10;
  ctx.strokeRect(8, 8, 496, 176);

  ctx.fillStyle = accent;
  ctx.fillRect(8, 8, 496, 22);

  ctx.fillStyle = fg;
  ctx.font = 'bold 42px "Segoe UI", Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(title, 256, 86, 460);

  if (subtitle) {
    ctx.fillStyle = '#334155';
    ctx.font = '600 26px "Segoe UI", Arial, sans-serif';
    ctx.fillText(subtitle, 256, 142, 460);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createRibbonGeometry(points: Vec2[], halfWidth: number, y: number, closed: boolean): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const segCount = closed ? points.length - 1 : points.length - 1;
  let vIndex = 0;

  for (let i = 0; i < segCount; i++) {
    const a = points[i];
    const b = points[i + 1];
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const len = Math.hypot(dx, dz);
    if (len < 1e-4) continue;
    const nx = (-dz / len) * halfWidth;
    const nz = (dx / len) * halfWidth;

    positions.push(
      a[0] + nx, y, a[1] + nz,
      a[0] - nx, y, a[1] - nz,
      b[0] + nx, y, b[1] + nz,
      b[0] - nx, y, b[1] - nz
    );
    for (let k = 0; k < 4; k++) normals.push(0, 1, 0);
    uvs.push(0, 0, 1, 0, 0, len / 10, 1, len / 10);

    indices.push(vIndex, vIndex + 2, vIndex + 1, vIndex + 1, vIndex + 2, vIndex + 3);
    vIndex += 4;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

export function createDashedCenterlineGeometry(points: Vec2[], y: number): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  let vIndex = 0;

  const dashLen = 3.2;
  const gapLen = 4.2;
  const cycle = dashLen + gapLen;
  const halfW = 0.11;
  const minStep = 1e-3;
  let acc = 0;

  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const len = Math.hypot(dx, dz);
    if (len < 0.2) continue;
    const tx = dx / len;
    const tz = dz / len;
    const nx = -tz * halfW;
    const nz = tx * halfW;

    let s = 0;
    const maxIterations = Math.ceil(len / minStep) + 16;
    let iter = 0;
    while (s < len - minStep && iter < maxIterations) {
      iter++;
      const phase = ((acc + s) % cycle + cycle) % cycle;
      if (phase < dashLen - minStep) {
        const segEnd = Math.min(len, s + (dashLen - phase));
        if (segEnd - s >= 0.05) {
          const ax = a[0] + tx * s;
          const az = a[1] + tz * s;
          const bx = a[0] + tx * segEnd;
          const bz = a[1] + tz * segEnd;
          positions.push(
            ax + nx, y, az + nz,
            ax - nx, y, az - nz,
            bx + nx, y, bz + nz,
            bx - nx, y, bz - nz
          );
          for (let k = 0; k < 4; k++) normals.push(0, 1, 0);
          indices.push(vIndex, vIndex + 2, vIndex + 1, vIndex + 1, vIndex + 2, vIndex + 3);
          vIndex += 4;
        }
        s = Math.max(segEnd, s + minStep);
      } else {
        s += Math.max(minStep, cycle - phase);
      }
    }
    acc = (acc + len) % cycle;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setIndex(indices);
  return geo;
}

function createExtrudedBuilding(b: BuildingData, material: THREE.Material): THREE.Mesh | null {
  if (b.polygon.length < 3) return null;
  const shape = new THREE.Shape();
  // Shape uses (x, -z) so after rotateX(-PI/2), y_shape -> -z_world -> +z_world
  shape.moveTo(b.polygon[0][0], -b.polygon[0][1]);
  for (let i = 1; i < b.polygon.length; i++) {
    shape.lineTo(b.polygon[i][0], -b.polygon[i][1]);
  }
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: b.height,
    bevelEnabled: false,
  });
  geo.rotateX(-Math.PI / 2);

  const mesh = new THREE.Mesh(geo, material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

export function buildCampusWorld(map: CampusMapData): WorldVisuals {
  const root = new THREE.Group();
  root.name = 'CampusWorld';
  const occluders: THREE.Object3D[] = [];

  // 1. Ground plane (lush campus lawn) + gentle perimeter hills outside the campus core
  const groundMat = new THREE.MeshStandardMaterial({
    color: 0x6f9959,
    roughness: 0.94,
    metalness: 0.0,
  });
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(2400, 2400), groundMat);
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.02;
  ground.receiveShadow = true;
  root.add(ground);

  // Subtle wooded floor patches under OSM woods
  const woodFloorMat = new THREE.MeshStandardMaterial({
    color: 0x4b7444,
    roughness: 0.96,
  });
  for (const wood of map.woods) {
    if (wood.polygon.length < 3) continue;
    const shape = new THREE.Shape();
    shape.moveTo(wood.polygon[0][0], -wood.polygon[0][1]);
    for (let i = 1; i < wood.polygon.length; i++) {
      shape.lineTo(wood.polygon[i][0], -wood.polygon[i][1]);
    }
    shape.closePath();
    const wGeo = new THREE.ShapeGeometry(shape);
    wGeo.rotateX(-Math.PI / 2);
    const wMesh = new THREE.Mesh(wGeo, woodFloorMat);
    wMesh.position.y = 0.005;
    wMesh.receiveShadow = true;
    root.add(wMesh);
  }

  // Gentle distant Pfaffenwald hillside silhouette behind the northern road
  const hillMat = new THREE.MeshStandardMaterial({
    color: 0x4c7347,
    roughness: 0.95,
    flatShading: true,
  });
  const hillSpecs: [number, number, number, number][] = [
    [-260, -540, 180, 26],
    [40, -570, 220, 32],
    [340, -520, 190, 24],
    [-490, -180, 160, 20],
    [570, -160, 170, 22],
  ];
  for (const [hx, hz, rad, height] of hillSpecs) {
    const hill = new THREE.Mesh(new THREE.ConeGeometry(rad, height, 7), hillMat);
    hill.position.set(hx, height * 0.42, hz);
    hill.receiveShadow = true;
    root.add(hill);
  }

  // 2. Continuous Roads, Sidewalks/Curbs, Stitched Vertex Caps, Markings, Pull-off & Turning Apron
  const sidewalkMat = new THREE.MeshStandardMaterial({
    color: 0xbec5cc,
    roughness: 0.88,
  });
  const asphaltMat = new THREE.MeshStandardMaterial({
    color: 0x3b424d,
    roughness: 0.84,
    metalness: 0.04,
  });
  const markingMat = new THREE.MeshBasicMaterial({ color: 0xf1f5f9 });

  const mainW = map.meta.mainRoadHalfWidth;
  const spurW = map.meta.spurRoadHalfWidth;
  const curbExtra = 1.65;

  // Sidewalk / curb base ribbons
  const loopSidewalk = new THREE.Mesh(createRibbonGeometry(map.loop.points, mainW + curbExtra, 0.025, true), sidewalkMat);
  loopSidewalk.receiveShadow = true;
  root.add(loopSidewalk);

  const spurSidewalk = new THREE.Mesh(createRibbonGeometry(map.spur.points, spurW + curbExtra, 0.025, false), sidewalkMat);
  spurSidewalk.receiveShadow = true;
  root.add(spurSidewalk);

  // Recessed asphalt ribbons
  const loopAsphalt = new THREE.Mesh(createRibbonGeometry(map.loop.points, mainW, 0.045, true), asphaltMat);
  loopAsphalt.receiveShadow = true;
  root.add(loopAsphalt);

  const spurAsphalt = new THREE.Mesh(createRibbonGeometry(map.spur.points, spurW, 0.045, false), asphaltMat);
  spurAsphalt.receiveShadow = true;
  root.add(spurAsphalt);

  // Stitched circular intersection & bend caps (instanced for zero gaps and 2 draw calls!)
  const capAsphaltGeo = new THREE.CircleGeometry(1, 14);
  capAsphaltGeo.rotateX(-Math.PI / 2);
  const allLoopVerts = map.loop.points;
  const allSpurVerts = map.spur.points;
  const totalCaps = allLoopVerts.length + allSpurVerts.length;

  const sidewalkCaps = new THREE.InstancedMesh(capAsphaltGeo, sidewalkMat, totalCaps);
  const asphaltCaps = new THREE.InstancedMesh(capAsphaltGeo, asphaltMat, totalCaps);
  sidewalkCaps.receiveShadow = true;
  asphaltCaps.receiveShadow = true;
  const dummy = new THREE.Object3D();
  let capIdx = 0;

  for (const pt of allLoopVerts) {
    dummy.position.set(pt[0], 0.024, pt[1]);
    dummy.scale.set(mainW + curbExtra, 1, mainW + curbExtra);
    dummy.updateMatrix();
    sidewalkCaps.setMatrixAt(capIdx, dummy.matrix);

    dummy.position.set(pt[0], 0.044, pt[1]);
    dummy.scale.set(mainW, 1, mainW);
    dummy.updateMatrix();
    asphaltCaps.setMatrixAt(capIdx, dummy.matrix);
    capIdx++;
  }
  for (const pt of allSpurVerts) {
    dummy.position.set(pt[0], 0.024, pt[1]);
    dummy.scale.set(spurW + curbExtra, 1, spurW + curbExtra);
    dummy.updateMatrix();
    sidewalkCaps.setMatrixAt(capIdx, dummy.matrix);

    dummy.position.set(pt[0], 0.044, pt[1]);
    dummy.scale.set(spurW, 1, spurW);
    dummy.updateMatrix();
    asphaltCaps.setMatrixAt(capIdx, dummy.matrix);
    capIdx++;
  }
  root.add(sidewalkCaps, asphaltCaps);

  // Dashed centerlines
  root.add(new THREE.Mesh(createDashedCenterlineGeometry(map.loop.points, 0.056), markingMat));
  root.add(new THREE.Mesh(createDashedCenterlineGeometry(map.spur.points, 0.056), markingMat));

  // Authored Spawn Pull-off Bay (Universitätsstraße transit frontage)
  const pullOffGroup = new THREE.Group();
  pullOffGroup.position.set(map.spawn.position[0], 0, map.spawn.position[1]);
  pullOffGroup.rotation.y = map.spawn.heading;

  const pullSidewalk = new THREE.Mesh(
    new THREE.BoxGeometry(map.spawn.pullOffWidth + 2.8, 0.05, map.spawn.pullOffLength + 3.2),
    sidewalkMat
  );
  pullSidewalk.position.y = 0.01;
  pullSidewalk.receiveShadow = true;
  pullOffGroup.add(pullSidewalk);

  const pullAsphalt = new THREE.Mesh(
    new THREE.BoxGeometry(map.spawn.pullOffWidth + 1.4, 0.05, map.spawn.pullOffLength),
    asphaltMat
  );
  pullAsphalt.position.set(-0.5, 0.025, 0);
  pullAsphalt.receiveShadow = true;
  pullOffGroup.add(pullAsphalt);

  // Crisp white parking bay outline
  const bayLine = new THREE.Mesh(new THREE.PlaneGeometry(0.14, map.spawn.pullOffLength - 4), markingMat);
  bayLine.rotation.x = -Math.PI / 2;
  bayLine.position.set(map.spawn.pullOffWidth * 0.42, 0.058, 0);
  pullOffGroup.add(bayLine);
  root.add(pullOffGroup);

  // Allmandring Turning Apron before the gate
  const apron = map.spur.turningApron;
  const apronCurb = new THREE.Mesh(new THREE.CircleGeometry(apron.radius + curbExtra, 24), sidewalkMat);
  apronCurb.rotation.x = -Math.PI / 2;
  apronCurb.position.set(apron.center[0], 0.026, apron.center[1]);
  apronCurb.receiveShadow = true;
  root.add(apronCurb);

  const apronSurf = new THREE.Mesh(new THREE.CircleGeometry(apron.radius, 24), asphaltMat);
  apronSurf.rotation.x = -Math.PI / 2;
  apronSurf.position.set(apron.center[0], 0.046, apron.center[1]);
  apronSurf.receiveShadow = true;
  root.add(apronSurf);

  // 3. Buildings & Recognizable Campus Landmarks
  const styleMaterials: Record<string, THREE.MeshStandardMaterial> = {
    iz: new THREE.MeshStandardMaterial({
      map: makeWindowTexture('#e9d5b5', '#334155', '#d6bc92'),
      roughness: 0.72,
    }),
    nwz: new THREE.MeshStandardMaterial({
      map: makeWindowTexture('#cbd5e1', '#1e3a5f', '#94a3b8'),
      roughness: 0.68,
    }),
    audimax: new THREE.MeshStandardMaterial({
      map: makeWindowTexture('#d9c8b4', '#1e293b', '#bfa88e'),
      roughness: 0.75,
    }),
    informatik: new THREE.MeshStandardMaterial({
      map: makeWindowTexture('#dbeafe', '#1e3a8a', '#93c5fd'),
      roughness: 0.65,
    }),
    student: new THREE.MeshStandardMaterial({
      map: makeWindowTexture('#e7cbb9', '#334155', '#c97b5d'),
      roughness: 0.74,
    }),
    campus_blue: new THREE.MeshStandardMaterial({
      map: makeWindowTexture('#d1dde8', '#254266', '#a8bed4'),
      roughness: 0.72,
    }),
    campus_tall: new THREE.MeshStandardMaterial({
      map: makeWindowTexture('#d6dce2', '#2b3e52', '#b5c0cc'),
      roughness: 0.76,
    }),
    campus_mid: new THREE.MeshStandardMaterial({
      map: makeWindowTexture('#e2ded5', '#334155', '#c8c2b6'),
      roughness: 0.78,
    }),
    campus_low: new THREE.MeshStandardMaterial({
      map: makeWindowTexture('#e8dfd1', '#3b4a5e', '#d2c5b0'),
      roughness: 0.8,
    }),
  };

  const roofTrimMat = new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.82 });
  const canopyMat = new THREE.MeshStandardMaterial({ color: 0x1d4ed8, roughness: 0.55 });

  for (const b of map.buildings) {
    const mat = styleMaterials[b.style] || styleMaterials.campus_mid;
    const mesh = createExtrudedBuilding(b, mat);
    if (!mesh) continue;
    root.add(mesh);
    occluders.push(mesh);

    // Hero landmarks get purposeful architectural accents + readable rooftop/facade label
    if (b.landmarkKey) {
      const accentHeight = b.landmarkKey === 'nwz_ii' ? 3.2 : 1.6;
      const cap = new THREE.Mesh(
        new THREE.BoxGeometry(10, accentHeight, 10),
        b.landmarkKey === 'haus_der_studierenden' ? canopyMat : roofTrimMat
      );
      cap.position.set(b.center[0], b.height + accentHeight * 0.5, b.center[1]);
      cap.castShadow = true;
      root.add(cap);

      // Landmark rooftop identifier sign visible from the road
      const signTex = makeSignTexture(
        b.name.length > 26 ? b.name.slice(0, 26) : b.name,
        b.address,
        '#0f172a',
        '#f8fafc',
        '#38bdf8'
      );
      const signMat = new THREE.MeshBasicMaterial({ map: signTex });
      const signGroup = new THREE.Group();
      signGroup.position.set(b.center[0], b.height + accentHeight + 3.6, b.center[1]);
      signGroup.lookAt(0, b.height + accentHeight + 3.6, 150);
      const signFront = new THREE.Mesh(new THREE.PlaneGeometry(14, 5.2), signMat);
      signFront.position.z = 0.08;
      signGroup.add(signFront);
      const signBack = new THREE.Mesh(new THREE.PlaneGeometry(14, 5.2), signMat);
      signBack.position.z = -0.08;
      signBack.rotation.y = Math.PI;
      signGroup.add(signBack);
      root.add(signGroup);
    }
  }

  // 4. Transit Frontage: Bus Stop Shelters & S-Bahn Universität Underground Entrance
  const shelterGlassMat = new THREE.MeshStandardMaterial({
    color: 0x93c5fd,
    transparent: true,
    opacity: 0.55,
    roughness: 0.15,
  });
  const metalMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.45, metalness: 0.5 });
  const busYellowMat = new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.45 });
  const sbahnGreenMat = new THREE.MeshStandardMaterial({ color: 0x15803d, roughness: 0.45 });

  for (const stop of map.busStops) {
    const g = new THREE.Group();
    g.position.set(stop.position[0], 0.05, stop.position[1]);
    g.rotation.y = map.spawn.heading;

    const roof = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.12, 4.6), metalMat);
    roof.position.set(0, 2.55, 0);
    roof.castShadow = true;
    g.add(roof);

    const backGlass = new THREE.Mesh(new THREE.BoxGeometry(0.1, 2.2, 4.2), shelterGlassMat);
    backGlass.position.set(0.75, 1.3, 0);
    g.add(backGlass);

    for (const pz of [-2.0, 2.0]) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 2.5, 8), metalMat);
      post.position.set(0.7, 1.25, pz);
      g.add(post);
    }

    // Iconic German yellow H-Haltestelle bus pole
    const hPole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 3.1, 8), metalMat);
    hPole.position.set(-0.5, 1.55, 2.6);
    g.add(hPole);
    const hDisc = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.08, 12), busYellowMat);
    hDisc.rotation.z = Math.PI / 2;
    hDisc.position.set(-0.5, 3.05, 2.6);
    g.add(hDisc);

    root.add(g);
  }

  for (const ent of map.subwayEntrances) {
    const g = new THREE.Group();
    g.position.set(ent.position[0], 0.05, ent.position[1]);
    g.rotation.y = map.spawn.heading;

    // Plaza pad + stairwell surround + green S-Bahn canopy
    const plaza = new THREE.Mesh(new THREE.BoxGeometry(8.5, 0.1, 6.5), sidewalkMat);
    plaza.position.y = 0.04;
    g.add(plaza);

    const well = new THREE.Mesh(new THREE.BoxGeometry(4.4, 0.9, 3.2), roofTrimMat);
    well.position.set(0, 0.45, 0);
    g.add(well);

    const canopy = new THREE.Mesh(new THREE.BoxGeometry(5.6, 0.22, 4.4), sbahnGreenMat);
    canopy.position.set(0, 3.1, 0);
    canopy.castShadow = true;
    g.add(canopy);

    const sSignTex = makeSignTexture('S  Universität', 'S-Bahn · Bus', '#15803d', '#ffffff', '#f8fafc');
    const sSignMat = new THREE.MeshBasicMaterial({ map: sSignTex });
    const sSignFront = new THREE.Mesh(new THREE.PlaneGeometry(3.8, 1.3), sSignMat);
    sSignFront.position.set(0, 3.9, 0.06);
    g.add(sSignFront);
    const sSignBack = new THREE.Mesh(new THREE.PlaneGeometry(3.8, 1.3), sSignMat);
    sSignBack.position.set(0, 3.9, -0.06);
    sSignBack.rotation.y = Math.PI;
    g.add(sSignBack);

    root.add(g);
  }

  // 5. German Street-Name Signs (with diacritics)
  for (const s of map.signs) {
    const g = new THREE.Group();
    g.position.set(s.position[0], 0.05, s.position[1]);
    g.rotation.y = s.facing;

    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 2.65, 8), metalMat);
    pole.position.set(0, 1.325, -0.09);
    pole.castShadow = true;
    g.add(pole);

    const tex = makeSignTexture(s.text, s.subtext);
    const board = new THREE.Mesh(
      new THREE.BoxGeometry(3.2, 1.15, 0.08),
      new THREE.MeshStandardMaterial({ map: tex, roughness: 0.4 })
    );
    board.position.set(0, 2.95, 0);
    board.castShadow = true;
    g.add(board);

    root.add(g);
  }

  // 6. Physical Gate & Closed Off-Route Branch Barriers (Red/White German Schranke)
  const stripeCanvas = document.createElement('canvas');
  stripeCanvas.width = 256;
  stripeCanvas.height = 64;
  const sctx = stripeCanvas.getContext('2d')!;
  for (let i = 0; i < 8; i++) {
    sctx.fillStyle = i % 2 === 0 ? '#dc2626' : '#f8fafc';
    sctx.fillRect(i * 32, 0, 32, 64);
  }
  const stripeTex = new THREE.CanvasTexture(stripeCanvas);
  stripeTex.colorSpace = THREE.SRGBColorSpace;
  const barrierBeamMat = new THREE.MeshStandardMaterial({ map: stripeTex, roughness: 0.45 });

  for (const bc of map.branchClosures) {
    const g = new THREE.Group();
    g.position.set(bc.position[0], 0.05, bc.position[1]);
    const angle = Math.atan2(bc.normal[0], bc.normal[1]);
    g.rotation.y = angle;

    const beam = new THREE.Mesh(new THREE.BoxGeometry(bc.width, 0.36, 0.24), barrierBeamMat);
    beam.position.y = 1.05;
    beam.castShadow = true;
    g.add(beam);

    for (const px of [-bc.width * 0.44, 0, bc.width * 0.44]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.24, 1.3, 0.28), metalMat);
      post.position.set(px, 0.65, 0);
      post.castShadow = true;
      g.add(post);
    }

    if (bc.kind === 'gate') {
      const gateTex = makeSignTexture('Durchfahrt verboten', 'Allmandring · Zugang', '#f8fafc', '#b91c1c', '#dc2626');
      const gateSign = new THREE.Mesh(
        new THREE.PlaneGeometry(2.6, 0.95),
        new THREE.MeshBasicMaterial({ map: gateTex, side: THREE.DoubleSide })
      );
      gateSign.position.set(0, 2.05, 0.16);
      g.add(gateSign);
    }

    root.add(g);
  }

  // 7. Instanced Trees (Pfaffenwald conifers + campus broadleaf canopies — 4 draw calls total!)
  const trunkGeo = new THREE.CylinderGeometry(0.22, 0.32, 2.6, 6);
  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x6b4f35, roughness: 0.95, flatShading: true });

  const coniferGeo = new THREE.ConeGeometry(2.4, 7.2, 7);
  const coniferMat = new THREE.MeshStandardMaterial({ color: 0x2d5a34, roughness: 0.88, flatShading: true });

  const broadleafGeo = new THREE.DodecahedronGeometry(2.5, 0);
  const broadleafMat = new THREE.MeshStandardMaterial({ color: 0x458042, roughness: 0.86, flatShading: true });

  const coniferTrees = map.trees.filter((t) => t[3] === 1);
  const broadleafTrees = map.trees.filter((t) => t[3] === 0);

  const trunkInst = new THREE.InstancedMesh(trunkGeo, trunkMat, map.trees.length);
  trunkInst.castShadow = true;
  trunkInst.receiveShadow = true;

  const coniferInst = new THREE.InstancedMesh(coniferGeo, coniferMat, Math.max(1, coniferTrees.length));
  coniferInst.castShadow = true;
  coniferInst.receiveShadow = true;

  const broadleafInst = new THREE.InstancedMesh(broadleafGeo, broadleafMat, Math.max(1, broadleafTrees.length));
  broadleafInst.castShadow = true;
  broadleafInst.receiveShadow = true;

  let cIdx = 0;
  let bIdx = 0;
  map.trees.forEach(([tx, tz, sc, isConifer], idx) => {
    dummy.position.set(tx, 1.3 * sc, tz);
    dummy.rotation.set(0, (idx * 1.7) % (Math.PI * 2), 0);
    dummy.scale.set(sc, sc, sc);
    dummy.updateMatrix();
    trunkInst.setMatrixAt(idx, dummy.matrix);

    if (isConifer === 1) {
      dummy.position.set(tx, 5.2 * sc, tz);
      dummy.scale.set(sc, sc * 1.08, sc);
      dummy.updateMatrix();
      coniferInst.setMatrixAt(cIdx++, dummy.matrix);
    } else {
      dummy.position.set(tx, 4.1 * sc, tz);
      dummy.scale.set(sc * 1.05, sc * 0.92, sc * 1.05);
      dummy.updateMatrix();
      broadleafInst.setMatrixAt(bIdx++, dummy.matrix);
    }
  });

  root.add(trunkInst);
  if (coniferTrees.length > 0) root.add(coniferInst);
  if (broadleafTrees.length > 0) root.add(broadleafInst);

  return { root, occluders };
}
