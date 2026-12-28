import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { createPropsLayer } from '../../src/layers/propsLayer.ts';
import { toWorldMap } from '../../src/geo/coords.ts';
import type { CampusMapData } from '../../src/types/map.ts';
import type { ChunkContext } from '../../src/contracts/app.ts';
import { createRampHeightSampler } from '../helpers/fakeWorld.ts';

describe('Track C — Props Layer', () => {
  const worldMap = toWorldMap(
    JSON.parse(fs.readFileSync(path.resolve('src/data/campus-map.json'), 'utf8')) as CampusMapData,
  );

  it('exposes finite Allmandring gate segment collider and transit prop colliders', () => {
    const heights = createRampHeightSampler({ slopeX: 0.02, slopeZ: -0.01, baseY: 1.0 });
    const bundle = createPropsLayer(worldMap, heights);

    const gateColliders = bundle.colliders.filter(
      (c) => c.kind === 'prop' && c.shape === 'segment' && c.sourceId.startsWith('gate:'),
    );
    expect(gateColliders.length).toBe(1);

    const busColliders = bundle.colliders.filter(
      (c) => c.kind === 'prop' && c.shape === 'circle' && c.sourceId.startsWith('bus:'),
    );
    expect(busColliders.length).toBe(worldMap.busStops.length);

    const sbahnColliders = bundle.colliders.filter(
      (c) => c.kind === 'prop' && c.shape === 'circle' && c.sourceId.startsWith('sbahn:'),
    );
    expect(sbahnColliders.length).toBe(worldMap.subwayEntrances.length);

    // Mount chunk containing Allmandring gate (-600..-500 -> c_2029_21596: x -750..-500, z -250..0)
    const gate = worldMap.branchClosures.find((b) => b.kind === 'gate')!;
    const ox = Math.floor(gate.position[0] / 250) * 250;
    const oz = Math.floor(gate.position[1] / 250) * 250;
    const ctx: ChunkContext = { id: 'c_gate', originX: ox, originZ: oz, size: 250, stride: 1 };
    const group = bundle.layer.mount(ctx);
    expect(group).not.toBeNull();
    expect(group!.children.length).toBeGreaterThan(0);

    // Verify every direct prop group is seated on terrain height
    for (const child of group!.children) {
      const ty = heights.heightAt(child.position.x, child.position.z)!;
      expect(Math.abs(child.position.y - ty)).toBeLessThan(1e-5);
    }

    // Verify unmount and dispose clean up resources
    const meshes: THREE.Mesh[] = [];
    group!.traverse((o) => {
      if (o instanceof THREE.Mesh) meshes.push(o);
    });
    expect(meshes.length).toBeGreaterThan(0);
    const matSpies = meshes.map((m) => vi.spyOn(m.material as THREE.Material, 'dispose'));

    bundle.layer.unmount('c_gate');
    bundle.layer.dispose();
    expect(matSpies.some((s) => s.mock.calls.length > 0)).toBe(true);
  });
});
