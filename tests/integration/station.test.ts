/** The station in the committed world: ground, roofs, roads, trees, signs and driving around the openings. */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import signsJson from '../../assets/world/signs/signs.json';
import { FAST_TRAVEL_POINTS } from '../../src/explore/index.ts';
import { discOffsets } from '../../src/physics/body.ts';
import { createRoadLayer } from '../../src/layers/index.ts';
import { roadJoints } from '../../src/layers/roadJoints.ts';
import { correctLod2Roofs, stationColliders } from '../../src/station3d/data.ts';
import { parseChunkBuildings, type BuildingData } from '../../src/world3d/index.ts';
import * as THREE from 'three';
import { campusManifest, campusRoads, createGame, groundPlan, heights, NEUTRAL, spawn, station, THROTTLE, vegetation } from './realWorld.ts';

const openings = station.parts.flatMap((p) => p.openings);
const plaza = station.parts.find((p) => p.id === 'plaza')!;
const [CX, , CZ] = plaza.position;
const solid = stationColliders(station);

const inRing = (ring: readonly number[], x: number, z: number) => {
  let odd = false;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    if (ring[i + 1] > z !== ring[j + 1] > z &&
        x < ring[i] + ((ring[j] - ring[i]) * (z - ring[i + 1])) / (ring[j + 1] - ring[i + 1])) odd = !odd;
  }
  return odd;
};
const inOpening = (x: number, z: number) => openings.some((ring) => inRing(ring, x, z));
/** Where no car may be: the plaza has a paved deck on its north side, which is part of the model and carries cars. */
const inPit = (x: number, z: number) => station.footprints.some((f) => inRing(f.ring, x, z));
/** Distance to the nearest wall or post of the station. */
const clearance = (x: number, z: number) => Math.min(...solid.colliders.map((c) => {
  if (c.shape === 'circle') return Math.hypot(x - c.x, z - c.z) - c.radius;
  if (c.shape !== 'segment') throw new Error('Station must use only planar colliders');
  const dx = c.bx - c.ax;
  const dz = c.bz - c.az;
  const t = Math.max(0, Math.min(1, ((x - c.ax) * dx + (z - c.az) * dz) / (dx * dx + dz * dz)));
  return Math.hypot(x - c.ax - t * dx, z - c.az - t * dz);
}));

describe('station in the campus world', () => {
  it('corrects both LoD2 roofs in the committed data and nothing else', () => {
    expect(station.lod2Fixes).toHaveLength(2);
    for (const fix of station.lod2Fixes) {
      const chunk = campusManifest.chunks.find((c) => c.id === fix.chunk)!;
      const { buildings } = parseChunkBuildings(fs.readFileSync(path.resolve('assets/world/campus', chunk.buildings.file), 'utf8')) as { buildings: BuildingData[] };
      const after = correctLod2Roofs(station.lod2Fixes, chunk, buildings);
      expect(after.map((b) => b.id)).toEqual(buildings.map((b) => b.id));
      expect(after.filter((b, i) => b !== buildings[i]).map((b) => b.id)).toEqual([fix.id]);
      const fixed = after.find((b) => b.id === fix.id)!;
      const original = buildings.find((b) => b.id === fix.id)!;
      const extent = (b: BuildingData, axis: number) => {
        const v = b.surfaces.flatMap((s) => s.rings.flatMap((r) => r.filter((_, i) => i % 3 === axis)));
        return [Math.min(...v), Math.max(...v)];
      };
      for (const axis of [0, 2]) {
        extent(fixed, axis).forEach((v, i) => expect(Math.abs(v - extent(original, axis)[i])).toBeLessThan(1.5));
      }
      expect(fixed.surfaces.flatMap((s) => s.rings.flat()).every(Number.isFinite)).toBe(true);

      // Newer data with other surfaces must not be mangled.
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const changed = [{ ...original, surfaces: original.surfaces.slice(1) }];
      expect(correctLod2Roofs(station.lod2Fixes, chunk, changed)).toEqual(changed);
      expect(warn).toHaveBeenCalledOnce();
      warn.mockRestore();
    }
  });

  it('keeps trees, campus signs, roads and arrival points out of the openings and walls', () => {
    for (const c of vegetation.colliders) {
      if (c.shape === 'circle') expect(inOpening(c.x, c.z), `tree at ${c.x} ${c.z}`).toBe(false);
    }
    for (const sign of (signsJson as unknown as { signs: { id: string; x: number; z: number }[] }).signs) {
      expect(inOpening(sign.x, sign.z), sign.id).toBe(false);
      expect(clearance(sign.x, sign.z), sign.id).toBeGreaterThan(5);
    }
    for (const { x, z } of [spawn, ...FAST_TRAVEL_POINTS.map((p) => p.seed)]) {
      expect(inOpening(x, z)).toBe(false);
      expect(clearance(x, z)).toBeGreaterThan(2.5);
    }
    // Road meshes are not cut, so none may reach over an opening.
    const layer = createRoadLayer(campusRoads, heights, groundPlan);
    for (const id of station.chunks) {
      const { worldPosition: [originX, , originZ] } = campusManifest.chunks.find((c) => c.id === id)!;
      layer.mount({ id, originX, originZ, size: 250, stride: 1 })!.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        const p = o.geometry.getAttribute('position');
        for (let i = 0; i < p.count; i++) expect(inOpening(p.getX(i), p.getZ(i)), o.name).toBe(false);
      });
    }
    layer.dispose();
  });

  it('closes the wedge between two roads at a bend', () => {
    const joints = roadJoints(campusRoads.roads);
    expect(joints.length).toBeGreaterThan(0);
    const layer = createRoadLayer(campusRoads, heights, groundPlan);
    const ray = new THREE.Raycaster();
    // The wedge probes do not mutate a mounted road mesh. Build each actual
    // chunk once within this test instead of remounting it for every joint.
    const asphaltByChunk = new Map<string, THREE.Object3D>();
    let tested = 0;
    for (const { at: [x, z], a, b } of joints) {
      // Outside of the bend, half a kerb inside the asphalt edge.
      const out = [-(a.dir[0] + b.dir[0]), -(a.dir[1] + b.dir[1])];
      const length = Math.hypot(out[0], out[1]);
      const px = x + (out[0] / length) * (Math.min(a.half, b.half) - 0.3);
      const pz = z + (out[1] / length) * (Math.min(a.half, b.half) - 0.3);
      if (length < 0.1 || heights.heightAt(px, pz) === null || groundPlan.isLot(px, pz)) continue;
      const chunk = campusManifest.chunks.find(({ worldPosition: [ox, , oz] }) => px >= ox && px < ox + 250 && pz >= oz && pz < oz + 250)!;
      let asphalt = asphaltByChunk.get(chunk.id);
      if (!asphalt) {
        const group = layer.mount({ id: chunk.id, originX: chunk.worldPosition[0], originZ: chunk.worldPosition[2], size: 250, stride: 1 })!;
        asphalt = group.children.find((c) => c.name.startsWith('road-asphalt'))!;
        asphaltByChunk.set(chunk.id, asphalt);
      }
      ray.set(new THREE.Vector3(px, 300, pz), new THREE.Vector3(0, -1, 0));
      const hit = ray.intersectObject(asphalt)[0];
      expect(hit, `bend at ${x} ${z}`).toBeDefined();
      expect(Math.abs(hit.point.y - heights.heightAt(px, pz)! - 0.06)).toBeLessThan(0.05);
      tested++;
    }
    expect(tested).toBeGreaterThan(50);
    for (const id of asphaltByChunk.keys()) layer.unmount(id);
    layer.dispose();
  });

  it('lets no car into the plaza or a stair, from any side and at any speed', () => {
    const { world, sim } = createGame();
    let contacts = 0;
    const attack = (tx: number, tz: number, angle: number, speed: number, from: number) => {
      const x = tx + Math.sin(angle) * from;
      const z = tz + Math.cos(angle) * from;
      const pose = { x, z, heading: angle + Math.PI };
      if (inOpening(x, z) || !world.heights.contains(x, z, 5) || clearance(x, z) < 3) return;
      sim.teleportTo(pose);
      sim.currState.vLong = speed;
      for (let i = 0; i < 240; i++) {
        sim.stepFixed(i % 80 < 60 ? THROTTLE : NEUTRAL);
        const car = sim.currState;
        for (const along of discOffsets(2.24)) {
          const px = car.x + Math.sin(car.heading) * along;
          const pz = car.z + Math.cos(car.heading) * along;
          if (inPit(px, pz)) throw new Error(`car over the pit at ${px.toFixed(2)} ${pz.toFixed(2)} from ${angle}`);
        }
        if (car.colliding) contacts++;
      }
    };
    for (let i = 0; i < 24; i++) {
      for (const speed of [4, 14, 30]) attack(CX, CZ, (i * Math.PI) / 12, speed, 24);
    }
    for (const ring of openings.slice(1)) {
      const n = ring.length / 2;
      const cx = ring.filter((_, i) => i % 2 === 0).reduce((s, v) => s + v, 0) / n;
      const cz = ring.filter((_, i) => i % 2 === 1).reduce((s, v) => s + v, 0) / n;
      for (let i = 0; i < 12; i++) for (const speed of [6, 25]) attack(cx, cz, (i * Math.PI) / 6, speed, 12);
    }
    expect(contacts).toBeGreaterThan(100);
  }, 30_000); // Steps many car attacks at several speeds; can exceed 5 s on a busy PC.

  it('rejects a start inside the plaza', () => {
    const { world } = createGame();
    expect(world.isClear(CX, CZ, 1)).toBe(false);
    expect(world.isClear(CX, CZ - 7, 1)).toBe(false);
  });
});
