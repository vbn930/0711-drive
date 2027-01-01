import * as THREE from 'three';
import { gameToWorldXZ } from './coords';
import type { GameMapData, LandmarkData, RouteFile } from './types';

export interface ComparisonLayer {
  group: THREE.Group;
  baseYByBuildingId: Map<string, number>;
  dispose(): void;
}

/**
 * Read-only comparison overlay projecting src/data/campus-map.json onto the
 * real LGL world via route.json.gameToWorld affine transform (CONTRACT section 8).
 * Highlights the 224.6 m Informatik misplacement (Ammonitenweg 11 vs U38) and
 * NWZ height discrepancy (27/32 m game vs 56.5/56.9 m LGL).
 */
export function buildComparisonLayer(
  gameMap: GameMapData,
  route: RouteFile,
  landmarks: LandmarkData[],
  sampleTerrainY: (wx: number, wz: number) => number,
): ComparisonLayer {
  const group = new THREE.Group();
  group.name = 'game-comparison-overlay';

  const affine = route.gameToWorld;
  const linePositions: number[] = [];
  const lineColors: number[] = [];
  const highlightMeshPositions: number[] = [];
  const highlightMeshIndices: number[] = [];

  const colorNormal = new THREE.Color(0x38bdf8); // cyan wireframe
  const colorNwz = new THREE.Color(0xf59e0b); // amber for NWZ height comparison
  const colorInformatik = new THREE.Color(0xf43f5e); // magenta/coral for misplaced Informatik

  let gameInfoCenterWorld: [number, number, number] | null = null;
  const baseYByBuildingId = new Map<string, number>();

  for (const b of gameMap.buildings) {
    const poly = b.polygon;
    if (!poly || poly.length < 3) continue;

    const [cwx, cwz] = gameToWorldXZ(b.center[0], b.center[1], affine);
    const baseY = sampleTerrainY(cwx, cwz);
    baseYByBuildingId.set(b.id, baseY);
    const topY = baseY + b.height;

    const isInfo = b.landmarkKey === 'informatik';
    const isNwz = b.landmarkKey === 'nwz_i' || b.landmarkKey === 'nwz_ii';
    const col = isInfo ? colorInformatik : isNwz ? colorNwz : colorNormal;

    if (isInfo) {
      gameInfoCenterWorld = [cwx, topY + 2, cwz];
    }

    const worldPts: Array<[number, number]> = poly.map(([gx, gz]) =>
      gameToWorldXZ(gx, gz, affine),
    );

    const n = worldPts.length;
    for (let i = 0; i < n; i++) {
      const [x0, z0] = worldPts[i];
      const [x1, z1] = worldPts[(i + 1) % n];

      // Bottom outline
      linePositions.push(x0, baseY + 0.25, z0, x1, baseY + 0.25, z1);
      lineColors.push(col.r, col.g, col.b, col.r, col.g, col.b);

      // Top outline (at game height)
      linePositions.push(x0, topY, z0, x1, topY, z1);
      lineColors.push(col.r, col.g, col.b, col.r, col.g, col.b);

      // Vertical corner edges (every vertex for landmarks, sparse for regular)
      if (isInfo || isNwz || i % 2 === 0) {
        linePositions.push(x0, baseY + 0.25, z0, x0, topY, z0);
        lineColors.push(col.r, col.g, col.b, col.r, col.g, col.b);
      }

      if (isInfo) {
        // Translucent glowing prism walls for misplaced game "Informatik"
        const vi = highlightMeshPositions.length / 3;
        highlightMeshPositions.push(
          x0, baseY + 0.2, z0,
          x1, baseY + 0.2, z1,
          x1, topY, z1,
          x0, topY, z0,
        );
        highlightMeshIndices.push(vi, vi + 1, vi + 2, vi, vi + 2, vi + 3);
      }
    }
  }

  const disposables: Array<{ dispose(): void }> = [];

  // 1. All game buildings wireframe (1 draw call)
  const wireGeo = new THREE.BufferGeometry();
  wireGeo.setAttribute(
    'position',
    new THREE.Float32BufferAttribute(linePositions, 3),
  );
  wireGeo.setAttribute(
    'color',
    new THREE.Float32BufferAttribute(lineColors, 3),
  );
  const wireMat = new THREE.LineBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0.78,
  });
  const wireLines = new THREE.LineSegments(wireGeo, wireMat);
  wireLines.name = 'game-buildings-wireframe';
  group.add(wireLines);
  disposables.push(wireGeo, wireMat);

  // 2. Highlighted game "Informatik" translucent prism + 224.6 m discrepancy arc to real U38
  if (highlightMeshIndices.length > 0) {
    const infoGeo = new THREE.BufferGeometry();
    infoGeo.setAttribute(
      'position',
      new THREE.Float32BufferAttribute(highlightMeshPositions, 3),
    );
    infoGeo.setIndex(highlightMeshIndices);
    infoGeo.computeVertexNormals();
    const infoMat = new THREE.MeshBasicMaterial({
      color: 0xf43f5e,
      transparent: true,
      opacity: 0.48,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const infoMesh = new THREE.Mesh(infoGeo, infoMat);
    infoMesh.name = 'game-informatik-highlight';
    group.add(infoMesh);
    disposables.push(infoGeo, infoMat);
  }

  const realU38 = landmarks.find((l) => l.key === 'informatik');
  if (gameInfoCenterWorld && realU38) {
    const start = new THREE.Vector3(
      gameInfoCenterWorld[0],
      gameInfoCenterWorld[1],
      gameInfoCenterWorld[2],
    );
    const end = new THREE.Vector3(
      realU38.world[0],
      realU38.world[1] + (realU38.measuredHeightM ?? 12.5) + 4,
      realU38.world[2],
    );
    const mid = start.clone().lerp(end, 0.5);
    mid.y += 45;
    const curve = new THREE.QuadraticBezierCurve3(start, mid, end);
    const pts = curve.getPoints(32);
    const arcGeo = new THREE.BufferGeometry().setFromPoints(pts);
    const arcMat = new THREE.LineBasicMaterial({
      color: 0xf43f5e,
      linewidth: 2,
    });
    const arcLine = new THREE.Line(arcGeo, arcMat);
    arcLine.name = 'informatik-discrepancy-arc';
    group.add(arcLine);
    disposables.push(arcGeo, arcMat);
  }

  // 3. Flat game loop baseline (y = spawn.y, demonstrating flat game vs 18.18 m DGM1 relief)
  const flatY = route.spawn[1] + 0.6;
  const flatLoopPts = gameMap.loop.points.map(([gx, gz]) => {
    const [wx, wz] = gameToWorldXZ(gx, gz, affine);
    return new THREE.Vector3(wx, flatY, wz);
  });
  const flatLoopGeo = new THREE.BufferGeometry().setFromPoints(flatLoopPts);
  const flatLoopMat = new THREE.LineBasicMaterial({
    color: 0x22d3ee,
    transparent: true,
    opacity: 0.7,
  });
  const flatLoopLine = new THREE.Line(flatLoopGeo, flatLoopMat);
  flatLoopLine.name = 'game-flat-loop';
  group.add(flatLoopLine);
  disposables.push(flatLoopGeo, flatLoopMat);

  return {
    group,
    baseYByBuildingId,
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}
