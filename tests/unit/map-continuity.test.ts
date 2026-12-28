import { describe, expect, it } from 'vitest';
import campusMapRaw from '../../src/data/campus-map.json';
import type { CampusMapData } from '../../src/types/map.ts';
import { RoadNetwork } from '../../src/world/roadNetwork.ts';
import { createRoadLayer } from '../../src/layers/roadLayer.ts';
import { createFlatHeightSampler } from '../helpers/fakeWorld.ts';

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

  it('every point along the loop is on road', () => {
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
      }
    }
  });

  it('Allmandring spur is ~188 m, with the turning apron on road before the gate', () => {
    const spurLen = roadNetwork.getSpurLength();
    expect(spurLen).toBeGreaterThan(170);
    expect(spurLen).toBeLessThan(205);

    const apron = mapData.spur.turningApron;
    const apronSurf = roadNetwork.querySurface(apron.center[0], apron.center[1]);
    expect(apronSurf.inTurningApron).toBe(true);
    expect(apronSurf.isOnRoad).toBe(true);
    expect(apronSurf.roadName).toBe('Allmandring');
  });

  it('spawn pull-off belongs to Universitätsstraße and merges onto it', () => {
    const sp = mapData.spawn;
    const surf = roadNetwork.querySurface(sp.position[0], sp.position[1]);
    expect(surf.roadName).toBe('Universitätsstraße');
    expect(surf.inPullOff).toBe(true);

    // Check merge path from spawn straight to roadAnchor
    for (let t = 0; t <= 1; t += 0.2) {
      const mx = sp.position[0] + (sp.roadAnchor[0] - sp.position[0]) * t;
      const mz = sp.position[1] + (sp.roadAnchor[1] - sp.position[1]) * t;
      expect(roadNetwork.querySurface(mx, mz).isOnRoad).toBe(true);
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

  it('dashed centrelines terminate on the real map and on float-boundary segments', () => {
    const dashVertices = (points: [number, number][], closed: boolean) => {
      const layer = createRoadLayer([{ points, halfWidth: 3.8, closed, name: 'probe' }], createFlatHeightSampler());
      const group = layer.mount({ id: 'c_all', originX: -5000, originZ: -5000, size: 10000, stride: 1 })!;
      const markings = group.getObjectByName('road-markings:c_all') as import('three').Mesh;
      const count = markings.geometry.getAttribute('position').count;
      layer.dispose();
      return count;
    };
    expect(dashVertices(mapData.loop.points, true)).toBeGreaterThan(100);
    expect(dashVertices(mapData.spur.points, false)).toBeGreaterThan(20);
    // Exact floating-point boundaries near the dash length (3.2) and cycle (7.4).
    const boundary: [number, number][] = [[0, 0], [3.1999999999999997, 0], [7.3999999999999995, 0], [100.59999999999999, 0]];
    expect(dashVertices(boundary, false)).toBeGreaterThan(16);
  });
});
