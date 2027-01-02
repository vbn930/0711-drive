import type { BuildingFootprint, StaticCollider } from '../contracts/world.ts';
import type { StreetFurnitureAsset, StreetFurnitureAssetRow } from '../streetFurniture/layer.ts';
import { isSculptureKind, sculptureFootprint, type SculptureKind } from './models.ts';

export interface SculpturePlacement extends StreetFurnitureAssetRow {
  readonly kind: SculptureKind;
  readonly chunkId: string;
  readonly lat: number;
  readonly lon: number;
}

const radians=(deg:number)=>deg*Math.PI/180;
/** Public, map-corroborated positions. Heading is authored for clear approaches,
 * not copied artwork orientation. Bandtäle model withheld pending exact location. */
export const SCULPTURE_PLACEMENTS: readonly SculpturePlacement[] = Object.freeze([
  {kind:'sculptureSpire',chunkId:'c_2031_21598',osmNodeId:'5259969082',lat:48.7500319,lon:9.1054628,x:-247.6572454534471,z:-673.983705018647,y:11.064030575205976,heading:radians(60),headingEstimated:true},
  {kind:'sculptureSeats',chunkId:'c_2031_21597',osmNodeId:'5911627802',lat:48.746248,lon:9.105535,x:-241.76750564499525,z:-253.3714066669345,y:5.6680823915349015,heading:radians(135),headingEstimated:true},
  {kind:'sculptureHouse',chunkId:'c_2030_21596',osmNodeId:'5911627801',lat:48.746156,lon:9.1052239,x:-264.623388909793,z:-243.11303517315537,y:5.23358908740227,heading:radians(105),headingEstimated:true},
  // City publisher coordinates; corroborating OSM node is within 0.83 m.
  {kind:'sculptureStage',chunkId:'c_2030_21596',osmNodeId:'14121059530',lat:48.745974,lon:9.103617,x:-382.7247006185935,z:-222.7200064091012,y:0.10719495289822097,heading:radians(165),headingEstimated:true},
]);

/** Preserve the shipped generated OSM asset; append authored placements once
 * in the actual game loader, reusing its per-zone batch and shared material. */
export function withSculpturePlacements(asset: StreetFurnitureAsset): StreetFurnitureAsset {
  const zones={...asset.zones};
  for(const p of SCULPTURE_PLACEMENTS){
    const rows=zones[p.chunkId]??[];
    if(!rows.some(r=>r.kind===p.kind&&r.osmNodeId===p.osmNodeId))zones[p.chunkId]=[...rows,p];
  }
  return {...asset,zones};
}

export function sculptureWorldRing(row: StreetFurnitureAssetRow): [number,number][] {
  if(!isSculptureKind(row.kind))return [];
  const c=Math.cos(row.heading),s=Math.sin(row.heading);
  return sculptureFootprint(row.kind).map(([x,z])=>[row.x+x*c+z*s,row.z-x*s+z*c]);
}

/** One closed, planar collision footprint encloses each sculpture's solid base.
 * Registration is independent of LOD/chunk residency. */
export function buildSculptureSolids(asset: StreetFurnitureAsset): {colliders:StaticCollider[],footprints:BuildingFootprint[]} {
  const colliders:StaticCollider[]=[],footprints:BuildingFootprint[]=[];
  for(const rows of Object.values(asset.zones))for(const r of rows){
    if(!isSculptureKind(r.kind)||![r.x,r.y,r.z,r.heading].every(Number.isFinite))continue;
    const ring=sculptureWorldRing(r),id=`sculpture:${r.kind}:${r.osmNodeId??`${r.x}:${r.z}`}`;
    ring.forEach((a,i)=>{const b=ring[(i+1)%ring.length];colliders.push({shape:'segment',kind:'prop',sourceId:id,ax:a[0],az:a[1],bx:b[0],bz:b[1]});});
    footprints.push({id,rings:[ring.flat()]});
  }
  return {colliders,footprints};
}
