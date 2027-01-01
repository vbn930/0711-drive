import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { createPropsLayer } from '../../src/layers/propsLayer.ts';
import { toWorldMap } from '../../src/geo/coords.ts';
import type { CampusMapData } from '../../src/types/map.ts';
import type { ChunkContext, RoadEdgeBarrier } from '../../src/contracts/app.ts';
import { createRampHeightSampler } from '../helpers/fakeWorld.ts';

describe('Track C — Props Layer', () => {
  const worldMap = toWorldMap(
    JSON.parse(fs.readFileSync(path.resolve('src/data/campus-map.json'), 'utf8')) as CampusMapData,
  );

  it('exposes the Allmandring gate and leaves stops and S-Bahn exits to the station layer', () => {
    const heights = createRampHeightSampler({ slopeX: 0.02, slopeZ: -0.01, baseY: 1.0 });
    const bundle = createPropsLayer(worldMap, heights);

    const gateColliders = bundle.colliders.filter(
      (c) => c.kind === 'prop' && c.shape === 'segment' && c.sourceId.startsWith('gate:'),
    );
    expect(gateColliders.length).toBe(1);

    expect(bundle.colliders).toHaveLength(1);
    const [stopX, stopZ] = worldMap.busStops[0].position;
    const stopChunk = { id: 'c_stop', originX: Math.floor(stopX / 250) * 250, originZ: Math.floor(stopZ / 250) * 250, size: 250, stride: 1 as const };
    expect(bundle.layer.mount(stopChunk)).toBeNull();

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

  it('mounts multiple edgeBarriers per chunk as a single InstancedMesh with matching finite SegmentColliders', () => {
    const heights = createRampHeightSampler({ slopeX: 0.03, slopeZ: -0.02, baseY: 2.0 });
    const edgeBarriers: RoadEdgeBarrier[] = [
      { x: 246, z: 40, nx: 1, nz: 0, width: 7.0 },
      { x: 246, z: 180, nx: 1, nz: 0, width: 4.5 },
      { x: -1496, z: -200, nx: -1, nz: 0, width: 6.0 },
    ];
    const bundle = createPropsLayer(worldMap, heights, edgeBarriers);

    // Matching finite segment colliders for every edge barrier
    const barrierCols = bundle.colliders.filter(
      (c) => c.kind === 'prop' && c.shape === 'segment' && c.sourceId.startsWith('edge-barrier:'),
    );
    expect(barrierCols).toHaveLength(3);
    if (barrierCols[0].shape === 'segment') {
      const len = Math.hypot(barrierCols[0].bx - barrierCols[0].ax, barrierCols[0].bz - barrierCols[0].az);
      expect(len).toBeCloseTo(7.0, 5);
    }

    // East edge chunk containing two barriers -> exactly 1 InstancedMesh (<= 1 draw call)
    const eastChunk: ChunkContext = { id: 'c_east', originX: 0, originZ: 0, size: 250, stride: 1 };
    const group = bundle.layer.mount(eastChunk)!;
    expect(group).not.toBeNull();

    const instMeshes: THREE.InstancedMesh[] = [];
    group.traverse((o) => {
      if (o instanceof THREE.InstancedMesh) instMeshes.push(o);
    });
    expect(instMeshes).toHaveLength(1);
    expect(instMeshes[0].name).toBe('edge-barriers:c_east');
    expect(instMeshes[0].count).toBe(2);

    // Verify terrain seating and width scaling on each instance matrix
    const mat4 = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    for (let i = 0; i < 2; i++) {
      instMeshes[0].getMatrixAt(i, mat4);
      mat4.decompose(pos, quat, scale);
      const b = edgeBarriers[i];
      expect(pos.x).toBeCloseTo(b.x, 5);
      expect(pos.z).toBeCloseTo(b.z, 5);
      expect(pos.y).toBeCloseTo(heights.heightAt(b.x, b.z)!, 5);
      expect(scale.x).toBeCloseTo(b.width, 5);
    }

    // Unmount disposes InstancedMesh without disposing shared geometry/material
    const instSpy = vi.spyOn(instMeshes[0], 'dispose');
    const sharedGeoSpy = vi.spyOn(instMeshes[0].geometry, 'dispose');
    const sharedMatSpy = vi.spyOn(instMeshes[0].material as THREE.Material, 'dispose');

    bundle.layer.unmount('c_east');
    expect(instSpy).toHaveBeenCalledTimes(1);
    expect(sharedGeoSpy).not.toHaveBeenCalled();
    expect(sharedMatSpy).not.toHaveBeenCalled();

    bundle.layer.dispose();
    expect(sharedGeoSpy).toHaveBeenCalledTimes(1);
    expect(sharedMatSpy).toHaveBeenCalledTimes(1);
  });
  it('seats an unmodeled portal barrier on sloped terrain and keeps physical endpoints aligned', () => {
    const heights = createRampHeightSampler({slopeX:.08,slopeZ:-.04,baseY:2});
    const b: RoadEdgeBarrier={x:100,z:100,nx:.6,nz:.8,width:7.3,kind:'unmodeled-tunnel'};
    const bundle=createPropsLayer(worldMap,heights,[b]);
    const group=bundle.layer.mount({id:'c_portal',originX:0,originZ:0,size:250,stride:1})!;
    const mesh=group.children.find(o=>o instanceof THREE.InstancedMesh) as THREE.InstancedMesh;
    const mat=new THREE.Matrix4();mesh.getMatrixAt(0,mat);
    const ends=[new THREE.Vector3(-.5,0,0).applyMatrix4(mat),new THREE.Vector3(.5,0,0).applyMatrix4(mat)];
    const c=bundle.colliders.find(c=>c.kind==='prop'&&c.shape==='segment'&&c.sourceId.startsWith('edge-barrier:'))!;
    expect(c.shape).toBe('segment');
    if(c.shape!=='segment')throw Error('Missing segment');
    expect(ends[0].x).toBeCloseTo(c.bx,4);expect(ends[0].z).toBeCloseTo(c.bz,4);
    expect(ends[1].x).toBeCloseTo(c.ax,4);expect(ends[1].z).toBeCloseTo(c.az,4);
    for(const v of ends)expect(v.y).toBeCloseTo(heights.heightAt(v.x,v.z)!,4);
    bundle.layer.dispose();
  });

});
