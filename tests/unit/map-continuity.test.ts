import { describe, expect, it } from 'vitest';
import campusMapRaw from '../../src/data/campus-map.json';
import type { CampusMapData } from '../../src/types/map.ts';
import { RoadNetwork } from '../../src/world/roadNetwork.ts';
import { createDashedCenterlineGeometry } from '../../src/render/worldBuilder.ts';

const mapData = campusMapRaw as unknown as CampusMapData;
const roadNetwork = new RoadNetwork(mapData);

describe('Campus Vaihingen map topology & route continuity', () => {
  it('verified loop length is within 10% of 2.50 km (~2502 m) and closed', () => {
    const loopLen = roadNetwork.getLoopLength();
    expect(loopLen).toBeGreaterThanOrEqual(2250);
    expect(loopLen).toBeLessThanOrEqual(2750);
    expect(Math.abs(loopLen - 2502)).toBeLessThan(20);

    const pts = roadNetwork.getLoopPolyline();
    const first = pts[0];
    const last = pts[pts.length - 1];
    expect(Math.hypot(first[0] - last[0], first[1] - last[1])).toBeLessThan(0.01);
  });

  it('every point along the loop in both directions is unobstructed and on road', () => {
    const pts = roadNetwork.getLoopPolyline();
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const samples = Math.max(2, Math.ceil(segLen / 3));
      for (let s = 0; s <= samples; s++) {
        const t = s / samples;
        const x = a[0] + (b[0] - a[0]) * t;
        const z = a[1] + (b[1] - a[1]) * t;
        const surf = roadNetwork.querySurface(x, z);
        expect(surf.isOnRoad).toBe(true);
        const col = roadNetwork.resolveVehicleCollisions(x, z, 1.02);
        expect(col.collided).toBe(false);
      }
    }
  });

  it('Allmandring spur is ~188 m, traversable to the turning apron, and blocked at the gate', () => {
    const spurLen = roadNetwork.getSpurLength();
    expect(spurLen).toBeGreaterThan(170);
    expect(spurLen).toBeLessThan(205);

    // Turning apron center is navigable and clear of gate
    const apron = mapData.spur.turningApron;
    const apronSurf = roadNetwork.querySurface(apron.center[0], apron.center[1]);
    expect(apronSurf.inTurningApron).toBe(true);
    expect(apronSurf.roadName).toBe('Allmandring');
    expect(roadNetwork.resolveVehicleCollisions(apron.center[0], apron.center[1], 1.02).collided).toBe(false);

    // Gate position triggers solid allmandring_gate barrier collision
    const gate = mapData.spur.gate;
    const gateCol = roadNetwork.resolveVehicleCollisions(gate.position[0], gate.position[1], 1.02);
    expect(gateCol.collided).toBe(true);
    expect(gateCol.barrierId).toBe('allmandring_gate');
  });

  it('spawn pull-off is clear of collisions and merges smoothly onto Universitätsstraße', () => {
    const sp = mapData.spawn;
    const col = roadNetwork.resolveVehicleCollisions(sp.position[0], sp.position[1], 1.02);
    expect(col.collided).toBe(false);
    const surf = roadNetwork.querySurface(sp.position[0], sp.position[1]);
    expect(surf.roadName).toBe('Universitätsstraße');
    expect(surf.inPullOff).toBe(true);

    // Check merge path from spawn straight to roadAnchor
    for (let t = 0; t <= 1; t += 0.2) {
      const mx = sp.position[0] + (sp.roadAnchor[0] - sp.position[0]) * t;
      const mz = sp.position[1] + (sp.roadAnchor[1] - sp.position[1]) * t;
      expect(roadNetwork.resolveVehicleCollisions(mx, mz, 1.02).collided).toBe(false);
    }
  });

  it('includes all required campus landmarks and OSM attribution metadata', () => {
    const keys = new Set(mapData.buildings.map((b) => b.landmarkKey).filter(Boolean));
    expect(keys.has('internationales_zentrum')).toBe(true);
    expect(keys.has('informatik')).toBe(true);
    expect(keys.has('nwz_ii')).toBe(true);
    expect(keys.has('audimax')).toBe(true);
    expect(keys.has('haus_der_studierenden')).toBe(true);
    expect(mapData.meta.attribution).toContain('OpenStreetMap');
    expect(mapData.busStops.length).toBeGreaterThanOrEqual(2);
    expect(mapData.subwayEntrances.length).toBeGreaterThanOrEqual(2);
  });

  it('createDashedCenterlineGeometry terminates cleanly on real campus map and float-boundary segments', () => {
    const loopGeo = createDashedCenterlineGeometry(mapData.loop.points, 0.056);
    const spurGeo = createDashedCenterlineGeometry(mapData.spur.points, 0.056);
    expect(loopGeo.getAttribute('position').count).toBeGreaterThan(100);
    expect(spurGeo.getAttribute('position').count).toBeGreaterThan(20);

    // Regression case: exact floating-point boundaries near dashLen (3.2) and cycle (7.4)
    const boundaryGeo = createDashedCenterlineGeometry(
      [
        [0, 0],
        [3.1999999999999997, 0],
        [7.3999999999999995, 0],
        [100.59999999999999, 0],
      ],
      0.056
    );
    expect(boundaryGeo.getAttribute('position').count).toBeGreaterThan(16);
    loopGeo.dispose();
    spurGeo.dispose();
    boundaryGeo.dispose();
  });
});
