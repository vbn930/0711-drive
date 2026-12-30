import {
  BLOCKING,
  type BlockerId,
  type BuildingFootprint,
  type CollisionWorld,
  type Contact,
  type HeightSampler,
  type StaticCollider,
  type SurfaceCollider,
  type SegmentCollider,
  type CircleCollider,
} from '../contracts/world.ts';
import { VEHICLE_BOX } from '../contracts/drive.ts';

const CELL_M = 8;
const EPS = 1e-9;

/** Uniform hash grid over x/z. Items are stored in every cell their box touches. */
class Grid<T> {
  private readonly cells = new Map<number, T[]>();

  insert(item: T, minX: number, minZ: number, maxX: number, maxZ: number): void {
    for (let ix = Math.floor(minX / CELL_M); ix <= Math.floor(maxX / CELL_M); ix++) {
      for (let iz = Math.floor(minZ / CELL_M); iz <= Math.floor(maxZ / CELL_M); iz++) {
        const key = (ix + 32768) * 65536 + (iz + 32768);
        const cell = this.cells.get(key);
        if (cell) cell.push(item);
        else this.cells.set(key, [item]);
      }
    }
  }

  cellAt(ix: number, iz: number): readonly T[] | undefined {
    return this.cells.get((ix + 32768) * 65536 + (iz + 32768));
  }

  /** May yield the same item twice when it spans several cells. */
  visit(minX: number, minZ: number, maxX: number, maxZ: number, fn: (item: T) => void): void {
    for (let ix = Math.floor(minX / CELL_M); ix <= Math.floor(maxX / CELL_M); ix++) {
      for (let iz = Math.floor(minZ / CELL_M); iz <= Math.floor(maxZ / CELL_M); iz++) {
        const cell = this.cells.get((ix + 32768) * 65536 + (iz + 32768));
        if (cell) for (const item of cell) fn(item);
      }
    }
  }
}

interface Push {
  x: number;
  z: number;
  normalX: number;
  normalZ: number;
  blocker: BlockerId;
}

function pointSegmentDistance(x: number, z: number, ax: number, az: number, bx: number, bz: number) {
  const dx = bx - ax;
  const dz = bz - az;
  const len2 = dx * dx + dz * dz;
  const t = len2 > EPS ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / len2)) : 0;
  const qx = ax + dx * t;
  const qz = az + dz * t;
  return { qx, qz, distance: Math.hypot(x - qx, z - qz) };
}

/** Corrected centre for one collider, or null when the circle does not touch it. */
function pushOut(
  c: SegmentCollider | CircleCollider,
  fromX: number,
  fromZ: number,
  x: number,
  z: number,
  radius: number
): Push | null {
  const blocker: BlockerId = `${c.kind}:${c.sourceId}`;
  if (c.shape === 'circle') {
    const reach = radius + c.radius;
    let dx = x - c.x;
    let dz = z - c.z;
    let d = Math.hypot(dx, dz);
    if (d >= reach - EPS) return null;
    if (d < 1e-6) {
      dx = fromX - c.x;
      dz = fromZ - c.z;
      d = Math.hypot(dx, dz);
      if (d < 1e-6) {
        dx = 1;
        dz = 0;
        d = 1;
      }
    }
    const nx = dx / d;
    const nz = dz / d;
    return { x: c.x + nx * reach, z: c.z + nz * reach, normalX: nx, normalZ: nz, blocker };
  }

  const sx = c.bx - c.ax;
  const sz = c.bz - c.az;
  const len = Math.hypot(sx, sz);
  const near = pointSegmentDistance(x, z, c.ax, c.az, c.bx, c.bz);

  if (len > 1e-6) {
    // Unit normal of the wall line, turned toward the side the circle came from.
    let nx = -sz / len;
    let nz = sx / len;
    let fromSide = (fromX - c.ax) * nx + (fromZ - c.az) * nz;
    if (fromSide < 0) {
      nx = -nx;
      nz = -nz;
      fromSide = -fromSide;
    }
    const toSide = (x - c.ax) * nx + (z - c.az) * nz;
    // A centre that crossed the wall in one move is put back on its own side.
    if (fromSide > EPS && toSide < 0) {
      const t = fromSide / (fromSide - toSide);
      const along = ((fromX + (x - fromX) * t - c.ax) * sx + (fromZ + (z - fromZ) * t - c.az) * sz) / (len * len);
      if (along >= 0 && along <= 1) {
        const push = radius - toSide;
        return { x: x + nx * push, z: z + nz * push, normalX: nx, normalZ: nz, blocker };
      }
    }
    if (near.distance >= radius - EPS) return null;
    if (near.distance < 1e-6) {
      return { x: near.qx + nx * radius, z: near.qz + nz * radius, normalX: nx, normalZ: nz, blocker };
    }
  } else if (near.distance >= radius - EPS || near.distance < 1e-6) {
    return null;
  }

  const nx = (x - near.qx) / near.distance;
  const nz = (z - near.qz) / near.distance;
  return { x: near.qx + nx * radius, z: near.qz + nz * radius, normalX: nx, normalZ: nz, blocker };
}

// Clip the actual surface by the vertical band swept by the car body, using
// DGM at its centre, rather than flattening every bridge and stair to ground.
function surfacePush(c: SurfaceCollider, fromX: number, fromZ: number, x: number, z: number, radius: number, ground: number): Push | null {
  const low = ground + VEHICLE_BOX.clearanceM, high = ground + VEHICLE_BOX.heightM;
  if (c.vertices.every(v => v[1] < low) || c.vertices.every(v => v[1] > high)) return null;
  type P = [number, number, number];
  const clip = (poly: P[], level: number, sign: number): P[] => {
    const out: P[] = [];
    for (let i=0;i<poly.length;i++) {
      const a=poly[i], b=poly[(i+1)%poly.length], da=(a[1]-level)*sign, db=(b[1]-level)*sign;
      if (da>=0) out.push(a);
      if (da*db<0) {
        const f=da/(da-db);
        out.push([a[0]+(b[0]-a[0])*f,level,a[2]+(b[2]-a[2])*f]);
      }
    }
    return out;
  };
  const poly=clip(clip(c.vertices,low,1),high,-1);
  if (!poly.length) return null;
  const blocker: BlockerId = `${c.kind}:${c.sourceId}`;
  if(poly.length===1){
    const p=poly[0];return pushOut({...c,shape:'circle',x:p[0],z:p[2],radius:0},fromX,fromZ,x,z,radius);
  }
  let inside=false,bestNear: ReturnType<typeof pointSegmentDistance>|null=null;
  let best: Push|null=null,depth=0;
  for(let i=0,j=poly.length-1;i<poly.length;j=i++){
    const a=poly[j], b=poly[i];
    if(a[2]>z!==b[2]>z&&x<a[0]+(b[0]-a[0])*(z-a[2])/(b[2]-a[2]))inside=!inside;
    const edge=pointSegmentDistance(x,z,a[0],a[2],b[0],b[2]);
    if(!bestNear||edge.distance<bestNear.distance)bestNear=edge;
    const hit=pushOut({...c,shape:'segment',ax:a[0],az:a[2],bx:b[0],bz:b[2]},fromX,fromZ,x,z,radius);
    if(hit){const d=Math.hypot(hit.x-x,hit.z-z);if(d>depth){depth=d;best=hit;}}
  }
  if(inside&&bestNear){
    const dx=bestNear.qx-x,dz=bestNear.qz-z,d=Math.hypot(dx,dz);
    if(d>EPS)return {x:bestNear.qx+dx/d*radius,z:bestNear.qz+dz/d*radius,normalX:dx/d,normalZ:dz/d,blocker};
  }
  return best;
}

function inRings(rings: readonly number[][], x: number, z: number): boolean {
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
      const xi = ring[i];
      const zi = ring[i + 1];
      const xj = ring[j];
      const zj = ring[j + 1];
      if (zi > z !== zj > z && x < xi + ((xj - xi) * (z - zi)) / (zj - zi)) inside = !inside;
    }
  }
  return inside;
}

function inCorridor(footprint: BuildingFootprint, x: number, z: number): boolean {
  const corridor = footprint.corridor;
  if (!corridor) return false;
  const line = corridor.centerline;
  for (let i = 1; i < line.length; i++) {
    const near = pointSegmentDistance(x, z, line[i - 1][0], line[i - 1][1], line[i][0], line[i][1]);
    if (near.distance <= corridor.halfWidthM) return true;
  }
  return false;
}

export function createCollisionWorld(heights: HeightSampler): CollisionWorld {
  const colliders = new Grid<StaticCollider>();
  const footprints = new Grid<BuildingFootprint>();
  const disabled = new Set<string>();
  const isOff = (item: { group?: string }) => item.group !== undefined && disabled.has(item.group);

  function deepestPush(fromX: number, fromZ: number, x: number, z: number, radius: number): Push | null {
    let best: Push | null = null;
    let bestDepth = 0;
    let bodyGround: number | null | undefined;
    colliders.visit(
      Math.min(fromX, x) - radius,
      Math.min(fromZ, z) - radius,
      Math.max(fromX, x) + radius,
      Math.max(fromZ, z) + radius,
      (c) => {
        if (isOff(c)) return;
        if (c.shape === 'surface' && bodyGround === undefined) bodyGround = heights.heightAt(x,z);
        const push = c.shape === 'surface'
          ? (bodyGround == null ? null : surfacePush(c, fromX, fromZ, x, z, radius, bodyGround))
          : pushOut(c, fromX, fromZ, x, z, radius);
        if (!push) return;
        const depth = Math.hypot(push.x - x, push.z - z);
        if (depth > bestDepth) {
          best = push;
          bestDepth = depth;
        }
      }
    );
    return best;
  }

  const insideTiles = (x: number, z: number, radius: number) =>
    heights.contains(x, z, radius + BLOCKING.perimeterInsetM);

  /** Keeps the axis that stays inside the tile union, so the car slides along the edge. */
  function perimeter(fromX: number, fromZ: number, x: number, z: number, radius: number): Push | null {
    if (insideTiles(x, z, radius)) return null;
    const dx = x - fromX;
    const dz = z - fromZ;
    const keepX = insideTiles(x, fromZ, radius);
    const keepZ = insideTiles(fromX, z, radius);
    const blocker: BlockerId = 'perimeter';
    if (keepX && (!keepZ || Math.abs(dx) >= Math.abs(dz))) {
      return { x, z: fromZ, normalX: 0, normalZ: dz > 0 ? -1 : 1, blocker };
    }
    if (keepZ) return { x: fromX, z, normalX: dx > 0 ? -1 : 1, normalZ: 0, blocker };
    const d = Math.hypot(dx, dz);
    return {
      x: fromX,
      z: fromZ,
      normalX: d > EPS ? -dx / d : 0,
      normalZ: d > EPS ? -dz / d : 1,
      blocker,
    };
  }

  /** Rise over run measured gradeProbeM ahead of (x, z) along the move from (fromX, fromZ). */
  function tooSteep(fromX: number, fromZ: number, x: number, z: number): boolean {
    const d = Math.hypot(x - fromX, z - fromZ);
    if (d < 1e-7) return false;
    const probe = BLOCKING.gradeProbeM;
    const h0 = heights.heightAt(x, z);
    const h1 = heights.heightAt(x + ((x - fromX) / d) * probe, z + ((z - fromZ) / d) * probe);
    if (h0 === null || h1 === null) return false;
    const grade = (h1 - h0) / probe;
    return grade > BLOCKING.maxClimbGrade || grade < -BLOCKING.maxDropGrade;
  }

  function cliff(fromX: number, fromZ: number, x: number, z: number): Push | null {
    if (!tooSteep(fromX, fromZ, x, z)) return null;
    const mx = x - fromX;
    const mz = z - fromZ;
    const m = Math.hypot(mx, mz);
    // Terrain gradient around the probe gives the face direction to slide along.
    const cx = x + (mx / m) * BLOCKING.gradeProbeM * 0.5;
    const cz = z + (mz / m) * BLOCKING.gradeProbeM * 0.5;
    const e = BLOCKING.gradeProbeM * 0.5;
    const centre = heights.heightAt(cx, cz) ?? 0;
    const gx = ((heights.heightAt(cx + e, cz) ?? centre) - (heights.heightAt(cx - e, cz) ?? centre)) / (2 * e);
    const gz = ((heights.heightAt(cx, cz + e) ?? centre) - (heights.heightAt(cx, cz - e) ?? centre)) / (2 * e);
    const g = Math.hypot(gx, gz);
    let nx = -mx / m;
    let nz = -mz / m;
    if (g > 1e-6) {
      const sign = gx * mx + gz * mz > 0 ? -1 : 1;
      nx = (sign * gx) / g;
      nz = (sign * gz) / g;
    }
    const inward = mx * nx + mz * nz;
    let rx = x - nx * Math.min(0, inward);
    let rz = z - nz * Math.min(0, inward);
    if (tooSteep(fromX, fromZ, rx, rz)) {
      rx = fromX;
      rz = fromZ;
    }
    return { x: rx, z: rz, normalX: nx, normalZ: nz, blocker: 'cliff' };
  }

  // Static lamp lookup data is created at registration, never in the frame loop.
  // Stamps avoid a clear/repopulate Set and its per-frame allocations. 2-D
  // colliders retain their existing solid-wall interpretation: the compact
  // source contains no top elevation. Their base follows the sampled ground.
  interface LampItem {
    stamp: number; minX: number; minZ: number; maxX: number; maxZ: number;
    baseA: number; baseB: number; surfaceWall: boolean;
  }
  const lampItems = new WeakMap<StaticCollider, LampItem>();
  let lampStamp = 0;
  let lampX = 0, lampY = 0, lampZ = 0, lampFx = 0, lampFz = 1;
  let lampOut: Float32Array;
  const reach = 24, spread = .4;
  let t0 = 0, t1 = 1;
  function clipLamp(a: number, b: number): boolean {
    if (a < 0 && b < 0) return false;
    if (a < 0) t0 = Math.max(t0, a / (a - b));
    else if (b < 0) t1 = Math.min(t1, a / (a - b));
    return t0 <= t1;
  }
  /** Reject axis-aligned box if any of the four beam half-planes has no
   * intersection. This conservative broad phase cannot omit a real hit. */
  function boxInLamp(minX: number, minZ: number, maxX: number, maxZ: number): boolean {
    const cx = (minX + maxX) * .5 - lampX, cz = (minZ + maxZ) * .5 - lampZ;
    const hx = (maxX - minX) * .5, hz = (maxZ - minZ) * .5;
    const f = cx * lampFx + cz * lampFz;
    const span = hx * Math.abs(lampFx) + hz * Math.abs(lampFz);
    if (f + span < 0 || f - span > reach) return false;
    const leftX = spread * lampFx - lampFz, leftZ = spread * lampFz + lampFx;
    if (cx * leftX + cz * leftZ + hx * Math.abs(leftX) + hz * Math.abs(leftZ) < 0) return false;
    const rightX = spread * lampFx + lampFz, rightZ = spread * lampFz - lampFx;
    return cx * rightX + cz * rightZ + hx * Math.abs(rightX) + hz * Math.abs(rightZ) >= 0;
  }
  function lampSegment(ax: number, az: number, bx: number, bz: number) {
    const af=(ax-lampX)*lampFx+(az-lampZ)*lampFz, bf=(bx-lampX)*lampFx+(bz-lampZ)*lampFz;
    const ar=-(ax-lampX)*lampFz+(az-lampZ)*lampFx, br=-(bx-lampX)*lampFz+(bz-lampZ)*lampFx;
    if(Math.max(af,bf)<0||Math.min(af,bf)>reach)return;
    // Clip once against the full wedge, then only visit sectors that the
    // clipped segment can cross (including boundary-touching neighbours).
    t0=0;t1=1;
    if(!clipLamp(af,bf)||!clipLamp(ar+spread*af,br+spread*bf)||!clipLamp(spread*af-ar,spread*bf-br))return;
    const f0=af+(bf-af)*t0, f1=af+(bf-af)*t1;
    const s0=f0>EPS?(ar+(br-ar)*t0)/f0: -spread;
    const s1=f1>EPS?(ar+(br-ar)*t1)/f1: spread;
    const n=lampOut.length;
    const first=f0<=EPS||f1<=EPS?0:Math.max(0,Math.floor((Math.min(s0,s1)+spread)*n/(2*spread)-EPS));
    const last=f0<=EPS||f1<=EPS?n-1:Math.min(n-1,Math.floor((Math.max(s0,s1)+spread)*n/(2*spread)+EPS));
    for(let i=first;i<=last;i++){
      const lo=-.4+.8*i/n,hi=-.4+.8*(i+1)/n;
      t0=0;t1=1;
      if(!clipLamp(af,bf)||!clipLamp(ar-lo*af,br-lo*bf)||!clipLamp(hi*af-ar,hi*bf-br))continue;
      lampOut[i]=Math.min(lampOut[i],Math.max(0,Math.min(af+(bf-af)*t0,af+(bf-af)*t1)-.15));
    }
  }
  function lampSurface(c: SurfaceCollider) {
    // Exact cross-section of a tall, non-drivable triangle by the horizontal
    // plane through the lamp. Only the section itself can intercept a sector.
    let ax=0, az=0, bx=0, bz=0, count=0;
    const v=c.vertices;
    for(let i=0;i<3;i++){
      const a=v[i],b=v[(i+1)%3];
      const da=a[1]-lampY,db=b[1]-lampY;
      if (da===0) {
        if(count===0){ax=a[0];az=a[2];count=1;}
        else if(a[0]!==ax||a[2]!==az){bx=a[0];bz=a[2];count=2;}
      }
      if((da<0&&db>0)||(da>0&&db<0)){
        const t=da/(da-db),x=a[0]+(b[0]-a[0])*t,z=a[2]+(b[2]-a[2])*t;
        if(count===0){ax=x;az=z;count=1;}
        else {bx=x;bz=z;count=2;}
      }
    }
    if(count===2)lampSegment(ax,az,bx,bz);
    else if(count===1)lampSegment(ax,az,ax,az);
  }
  /** Conservative ground-light cutoffs without per-frame closures, arrays,
   * iterator objects or temporary sets. Query only cells/items in the wedge. */
  function headlightOcclusion(x:number,y:number,z:number,fx:number,fz:number,out:Float32Array) {
    out.fill(reach);
    lampX=x; lampY=y; lampZ=z; lampFx=fx; lampFz=fz; lampOut=out; lampStamp++;
    const ex=x+reach*fx, ez=z+reach*fz, rx=reach*spread*fz, rz=reach*spread*fx;
    const minX=Math.min(x,ex-rx,ex+rx), maxX=Math.max(x,ex-rx,ex+rx);
    const minZ=Math.min(z,ez-rz,ez+rz), maxZ=Math.max(z,ez-rz,ez+rz);
    // Preserve the legacy candidate domain (24 m square of grid cells).
    // The wedge may protrude by <2 m from that square at oblique headings;
    // do not introduce new optical blockers solely from a wider grid query.
    const oldMinX=Math.floor((x-reach)/CELL_M),oldMaxX=Math.floor((x+reach)/CELL_M);
    const oldMinZ=Math.floor((z-reach)/CELL_M),oldMaxZ=Math.floor((z+reach)/CELL_M);
    for(let ix=Math.floor(minX/CELL_M);ix<=Math.floor(maxX/CELL_M);ix++){
      for(let iz=Math.floor(minZ/CELL_M);iz<=Math.floor(maxZ/CELL_M);iz++){
        if(!boxInLamp(ix*CELL_M,iz*CELL_M,(ix+1)*CELL_M,(iz+1)*CELL_M))continue;
        const cell=colliders.cellAt(ix,iz);
        if(!cell)continue;
        for(let i=0;i<cell.length;i++){
          const c=cell[i],item=lampItems.get(c)!;
          if(item.stamp===lampStamp)continue;
          item.stamp=lampStamp;
          if(isOff(c)||Math.floor(item.minX/CELL_M)>oldMaxX||Math.floor(item.maxX/CELL_M)<oldMinX||
             Math.floor(item.minZ/CELL_M)>oldMaxZ||Math.floor(item.maxZ/CELL_M)<oldMinZ||
             !boxInLamp(item.minX,item.minZ,item.maxX,item.maxZ))continue;
          if(c.shape==='segment'){
            // Legacy 2-D solids have no roof height. Clip their inferred
            // ground-based bottom edge instead of inventing an upper bound.
            const da=item.baseA-y,db=item.baseB-y;
            if(da>0&&db>0)continue;
            if(da>0||db>0){
              const t=da/(da-db),ix=c.ax+(c.bx-c.ax)*t,iz=c.az+(c.bz-c.az)*t;
              if(da>0)lampSegment(ix,iz,c.bx,c.bz);else lampSegment(c.ax,c.az,ix,iz);
            }else lampSegment(c.ax,c.az,c.bx,c.bz);
          }else if(c.shape==='circle'){
            const a=item.minX,b=item.maxX,d=item.minZ,e=item.maxZ;
            lampSegment(a,d,b,d);lampSegment(b,d,b,e);lampSegment(b,e,a,e);lampSegment(a,e,a,d);
          }else if(item.surfaceWall)lampSurface(c);
        }
      }
    }
  }
  function registerLamp(c:StaticCollider,minX:number,minZ:number,maxX:number,maxZ:number):void {
    let baseA=-Infinity,baseB=-Infinity,surfaceWall=false;
    if(c.shape==='segment'){
      baseA=heights.heightAt?.(c.ax,c.az)??-Infinity;
      baseB=heights.heightAt?.(c.bx,c.bz)??-Infinity;
      // Missing ground at an outside-map endpoint: retain the conservative
      // legacy full segment, rather than interpolating an infinite height.
      if(!Number.isFinite(baseA)||!Number.isFinite(baseB))baseA=baseB=-Infinity;
    }else if(c.shape==='surface'){
      const [a,b,d]=c.vertices;
      const ux=b[0]-a[0],uy=b[1]-a[1],uz=b[2]-a[2];
      const vx=d[0]-a[0],vy=d[1]-a[1],vz=d[2]-a[2];
      const nx=uy*vz-uz*vy,ny=uz*vx-ux*vz,nz=ux*vy-uy*vx;
      const rise=Math.max(a[1],b[1],d[1])-Math.min(a[1],b[1],d[1]);
      // Ramp grades that the car can climb are not walls. The existing
      // physical body begins 0.3m above ground; low risers and curbs are
      // not light barriers even if their normals are vertical.
      surfaceWall=rise>=.3&&Math.hypot(nx,nz)>BLOCKING.maxClimbGrade*Math.abs(ny);
    }
    lampItems.set(c,{stamp:0,minX,minZ,maxX,maxZ,baseA,baseB,surfaceWall});
    colliders.insert(c,minX,minZ,maxX,maxZ);
  }
  return {
    heights,
    headlightOcclusion,

    add(list: readonly StaticCollider[]): void {
      for (const c of list) {
        if (c.shape === 'circle') {
          registerLamp(c, c.x - c.radius, c.z - c.radius, c.x + c.radius, c.z + c.radius);
        } else if (c.shape === 'surface') {
          const xs=c.vertices.map(v=>v[0]), zs=c.vertices.map(v=>v[2]);
          registerLamp(c, Math.min(...xs),Math.min(...zs),Math.max(...xs),Math.max(...zs));
        } else {
          registerLamp(c, Math.min(c.ax, c.bx), Math.min(c.az, c.bz), Math.max(c.ax, c.bx), Math.max(c.az, c.bz));
        }
      }
    },

    addFootprints(list: readonly BuildingFootprint[]): void {
      for (const f of list) {
        const outer = f.rings[0];
        if (!outer || outer.length < 6) continue;
        let minX = Infinity;
        let minZ = Infinity;
        let maxX = -Infinity;
        let maxZ = -Infinity;
        for (let i = 0; i < outer.length; i += 2) {
          minX = Math.min(minX, outer[i]);
          maxX = Math.max(maxX, outer[i]);
          minZ = Math.min(minZ, outer[i + 1]);
          maxZ = Math.max(maxZ, outer[i + 1]);
        }
        footprints.insert(f, minX, minZ, maxX, maxZ);
      }
    },

    setGroupEnabled(group, enabled): void {
      if (enabled) disabled.delete(group);
      else disabled.add(group);
    },

    resolveCircle(fromX, fromZ, toX, toZ, radius): Contact | null {
      let x = toX;
      let z = toZ;
      let contact: Push | null = null;
      for (let i = 0; i < 4; i++) {
        const push = deepestPush(fromX, fromZ, x, z, radius);
        if (!push) break;
        x = push.x;
        z = push.z;
        contact = push;
      }
      const edge = perimeter(fromX, fromZ, x, z, radius);
      if (edge) {
        x = edge.x;
        z = edge.z;
        contact = edge;
      }
      const face = cliff(fromX, fromZ, x, z);
      if (face) {
        x = face.x;
        z = face.z;
        contact = face;
      }
      return contact ? { x, z, normalX: contact.normalX, normalZ: contact.normalZ, blocker: contact.blocker } : null;
    },

    isClear(x, z, radius, maxGrade): boolean {
      if (!insideTiles(x, z, radius)) return false;
      const sample = heights.sample(x, z);
      if (!sample || (maxGrade !== undefined && sample.grade > maxGrade)) return false;
      if (deepestPush(x, z, x, z, radius)) return false;
      let inside = false;
      footprints.visit(x, z, x, z, (f) => {
        if (!inside && !isOff(f) && (f.minY === undefined || sample.terrainY+1.7 >= f.minY) && (f.maxY === undefined || sample.terrainY+0.3 <= f.maxY) && inRings(f.rings, x, z) && !inCorridor(f, x, z)) inside = true;
      });
      return !inside;
    },
  };
}
