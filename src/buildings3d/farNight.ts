import * as THREE from 'three';

// Four 32x32 indexed emissive masks of actual near windows (4 bits/cell),
// plus four 16x8 depth masks (8 bits/cell). Delivered as numeric metadata in
// the existing far GLB, not a texture; no additional fetch/draw/vertex buffers.
export interface FarNightProjection {
  schema: 1;
  box: number[];
  cells: number[];
  depth: number[];
  palette: number[][];
  gains: number[][];
  legacy: boolean;
  /** 0: projected shell, 1: explicit windows, 2: windows + dark IWZ ribbons. */
  receiver: 0 | 1 | 2;
}
const numeric = (v: unknown, n: number, test: (x: number) => boolean): v is number[] =>
  Array.isArray(v) && v.length === n && v.every(x => typeof x === 'number' && Number.isFinite(x) && test(x));
const word = (x: number) => Number.isInteger(x) && x >= 0 && x <= 0xffffffff;
const color = (x: number) => x >= 0 && x <= 2.5;
export function parseFarNight(raw: unknown): FarNightProjection | null {
  const p = raw as FarNightProjection | undefined;
  if (!p || p.schema !== 1 || typeof p.legacy !== 'boolean' || ![0,1,2].includes(p.receiver) || !numeric(p.box,6,()=>true) ||
    p.box.slice(0,3).some((v,i)=>v>=p.box[i+3]) || !numeric(p.cells,512,word) || !numeric(p.depth,128,word) ||
    !Array.isArray(p.palette) || p.palette.length!==16 || !p.palette.every(v=>numeric(v,3,color)) || p.palette[0].some(v=>v!==0) ||
    !Array.isArray(p.gains) || p.gains.length!==4 || !p.gains.every(v=>numeric(v,3,color))) return null;
  return p;
}
export const emptyFarNight: FarNightProjection = {
  schema: 1, box: [0,0,0,1,1,1], cells: Array(512).fill(0), depth: Array(128).fill(0),
  palette: Array.from({length:16},()=>[0,0,0]), gains: Array.from({length:4},()=>[1,1,1]), legacy: false, receiver: 0,
};

/** A uniform lookup on a far replacement's existing mesh/material. The daytime
 * diffuse/normal/roughness/AO and original geometry are unmodified. At night
 * only a mapped near-window region and its matching depth plane can emit. */
export function decorateFarNight(material: THREE.MeshStandardMaterial, projection: FarNightProjection, power: THREE.IUniform<number>): void {
  const previous = material.onBeforeCompile, key = material.customProgramCacheKey();
  const values = {
    uFarNightCells: {value: new Uint32Array(projection.cells)},
    uFarNightDepth: {value: new Uint32Array(projection.depth)},
    uFarNightPalette: {value: projection.palette.map(v=>new THREE.Vector3(...v))},
    uFarNightGain: {value: projection.gains.map(v=>new THREE.Vector3(...v))},
    uFarNightMin: {value: new THREE.Vector3(...projection.box.slice(0,3))},
    uFarNightMax: {value: new THREE.Vector3(...projection.box.slice(3))},
    uFarNightStrength: power,
    uFarNightLegacy: {value: projection.legacy ? 1 : 0},
    uFarNightReceiver: {value: projection.receiver},
  };
  // Legacy far texture has painted mullions and solid zones. Keep these dark
  // using its existing map. Other models have real merged glass/window bands.
  const mapMask = material.name === 'far_windows'
    ? '(uFarNightLegacy > 0 ? 1.0 - smoothstep(0.17, 0.25, dot(texture2D(map, vMapUv).rgb, vec3(0.2126, 0.7152, 0.0722))) : 1.0)'
    : '1.0';
  const receiverMask = ['glass','far_windows'].includes(material.name) ? '1.0'
    : material.name === 'concrete_precast' ? '(uFarNightReceiver == 0 || (uFarNightReceiver == 2 && max(vColor.r, max(vColor.g, vColor.b)) <= 0.45) ? 1.0 : 0.0)'
    : '(uFarNightReceiver == 0 ? 1.0 : 0.0)';
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer);
    Object.assign(shader.uniforms, values);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vFarNightPos;\nvarying vec3 vFarNightNormal;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFarNightPos = position;\nvFarNightNormal = normal;');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>
      varying vec3 vFarNightPos;
      varying vec3 vFarNightNormal;
      uniform highp uvec4 uFarNightCells[128];
      uniform highp uvec4 uFarNightDepth[32];
      uniform vec3 uFarNightPalette[16];
      uniform vec3 uFarNightGain[4];
      uniform vec3 uFarNightMin;
      uniform vec3 uFarNightMax;
      uniform float uFarNightStrength;
      uniform int uFarNightLegacy;
      uniform int uFarNightReceiver;
      vec3 farNightEmission(float mask) {
        if (uFarNightStrength <= 0.0) return vec3(0.0);
        vec3 n = normalize(vFarNightNormal);
        if (abs(n.y) > 0.7) return vec3(0.0);
        bool xface = abs(n.x) > abs(n.z);
        int side = xface ? (n.x > 0.0 ? 1 : 3) : (n.z > 0.0 ? 2 : 0);
        float signDepth = side == 1 || side == 2 ? 1.0 : -1.0;
        vec3 rel = (vFarNightPos - uFarNightMin) / (uFarNightMax - uFarNightMin);
        vec2 uv = vec2(xface ? rel.z : rel.x, rel.y);
        if (any(lessThan(uv, vec2(0.0))) || any(greaterThanEqual(uv, vec2(1.0)))) return vec3(0.0);
        ivec2 cell = ivec2(floor(uv * 32.0));
        int i = side * 1024 + cell.y * 32 + cell.x;
        uint packedCell = uFarNightCells[i / 32][(i / 8) % 4];
        uint lightCode = (packedCell >> uint((i % 8) * 4)) & 15u;
        if (lightCode == 0u) return vec3(0.0);
        ivec2 depCell = ivec2(floor(uv * vec2(16.0, 8.0)));
        int di = side * 128 + depCell.y * 16 + depCell.x;
        uint packedDepth = uFarNightDepth[di / 16][(di / 4) % 4];
        uint depthCode = (packedDepth >> uint((di % 4) * 8)) & 255u;
        if (depthCode == 0u) return vec3(0.0);
        float lo = xface ? uFarNightMin.x : uFarNightMin.z;
        float hi = xface ? uFarNightMax.x : uFarNightMax.z;
        float extent = hi-lo;
        float depth = signDepth * (xface ? vFarNightPos.x : vFarNightPos.z);
        float target = (signDepth > 0.0 ? lo : -hi) + (float(depthCode)-1.0)/254.0*extent;
        if (abs(depth-target) > max(2.5, extent/16.0)) return vec3(0.0);
        return uFarNightPalette[int(lightCode)] * uFarNightGain[side] * (uFarNightStrength * mask);
      }`)
      // Even if the source material had its own legacy hash or glowing alpha,
      // the far model uses the measured near pattern instead, not both.
      .replace('#include <lights_fragment_begin>', `totalEmissiveRadiance = farNightEmission((${mapMask}) * (${receiverMask}));\n#include <lights_fragment_begin>`);
  };
  material.customProgramCacheKey = () => `${key}-far-night-projected-v1-${material.name === 'far_windows' ? 'pane' : material.name === 'glass' ? 'glass' : material.name === 'concrete_precast' ? 'ribbon' : 'solid'}`;
}
