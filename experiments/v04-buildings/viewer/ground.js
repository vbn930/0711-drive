// Two ways to colour the ground and the roof around Informatik:
//   aerial  the LGL orthophoto, as in the game today
//   made    shared ground materials near the building, blending into the orthophoto between 25 and 48 m from its walls
// The areas below are read off the LGL orthophoto, in pixels of 0.2 m from the north-west corner of tile c_2031_21596.
import * as THREE from 'three';

const PAVING = [[[0, 300], [60, 285], [150, 262], [330, 290], [500, 290], [520, 262], [560, 262], [575, 330], [610, 352], [700, 362], [640, 402], [300, 375], [275, 770], [610, 795], [645, 800], [335, 872], [300, 860], [255, 880], [245, 830], [190, 790], [185, 740], [90, 695], [180, 560], [250, 500], [250, 450], [215, 440], [165, 335], [0, 360]]];
const ASPHALT = [
  [[635, 400], [720, 372], [755, 500], [790, 590], [835, 700], [830, 770], [780, 800], [610, 795]],
  [[565, 250], [620, 215], [690, 205], [760, 300], [800, 420], [850, 600], [900, 720], [940, 740], [820, 800], [835, 720], [760, 480], [700, 360], [600, 345], [562, 300]],
  [[250, 1050], [480, 960], [830, 810], [940, 740], [960, 765], [840, 840], [500, 985], [270, 1080]],
];
const LAWN = [[[585, 265], [640, 250], [715, 310], [700, 328], [600, 300]], [[640, 405], [715, 395], [718, 422], [638, 430]], [[634, 495], [745, 485], [750, 508], [632, 520]], [[628, 592], [775, 575], [780, 598], [626, 622]], [[620, 690], [775, 665], [780, 690], [616, 722]], [[205, 510], [262, 505], [250, 770], [205, 760]]];
const FOOTPRINT = [[296.5, 374.5], [635.3, 397.6], [608.1, 796.1], [269.2, 773]];

function maskTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 1024;
  const g = c.getContext('2d'); g.scale(1024 / 1250, 1024 / 1250);
  const fill = (polygons, colour) => { g.fillStyle = colour; for (const p of polygons) { g.beginPath(); p.forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y)); g.fill(); } };
  g.fillStyle = '#0000ff'; g.fillRect(0, 0, 1250, 1250);
  fill(PAVING, '#00ff00'); fill(ASPHALT, '#ff0000'); fill(LAWN, '#0000ff');
  const t = new THREE.CanvasTexture(c); t.flipY = false; t.generateMipmaps = true; t.anisotropy = 4; return t;
}

/** Terrain material of the tile with a switch between the two versions. */
export function madeGroundMaterial(source, shared) {
  const m = source.clone(), map = n => shared.materials.get(n).map;
  m.onBeforeCompile = s => {
    Object.assign(s.uniforms, { uMask: { value: maskTexture() }, uAsphalt: { value: map('asphalt') }, uPaving: { value: map('paving') }, uGrass: { value: map('grass') } });
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\n varying vec2 vTile;').replace('#include <begin_vertex>', '#include <begin_vertex>\n vTile = position.xz;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>
      varying vec2 vTile; uniform sampler2D uMask, uAsphalt, uPaving, uGrass;
      float edge(vec2 p, vec2 a, vec2 b) { vec2 e = b - a; return dot(p - a, normalize(vec2(e.y, -e.x))); }`)
      .replace('#include <map_fragment>', `#include <map_fragment>
      vec2 p = vTile;
      float d = max(max(edge(p, vec2(${FOOTPRINT[0].map(v => (v / 5).toFixed(2))}), vec2(${FOOTPRINT[1].map(v => (v / 5).toFixed(2))})), edge(p, vec2(${FOOTPRINT[1].map(v => (v / 5).toFixed(2))}), vec2(${FOOTPRINT[2].map(v => (v / 5).toFixed(2))}))),
                    max(edge(p, vec2(${FOOTPRINT[2].map(v => (v / 5).toFixed(2))}), vec2(${FOOTPRINT[3].map(v => (v / 5).toFixed(2))})), edge(p, vec2(${FOOTPRINT[3].map(v => (v / 5).toFixed(2))}), vec2(${FOOTPRINT[0].map(v => (v / 5).toFixed(2))}))));
      vec3 k = texture2D(uMask, p / 250.0).rgb; k /= max(k.r + k.g + k.b, 0.01);
      vec3 made = k.r * texture2D(uAsphalt, p / 4.0).rgb + k.g * texture2D(uPaving, p / 4.0).rgb + k.b * texture2D(uGrass, p / 4.0).rgb;
      diffuseColor.rgb = mix(made, diffuseColor.rgb, smoothstep(25.0, 48.0, d));`);
  };
  m.customProgramCacheKey = () => 'made-ground';
  return m;
}

/** Copies of the building's materials whose roof surfaces show the orthophoto, as on every LoD2 roof today. */
export function aerialRoof(scene, texture, bounds, worldPosition) {
  const cache = new Map(), [x0, z0, x1, z1] = bounds;
  scene.traverse(o => {
    if (!o.isMesh) return;
    const original = o.material;
    if (!cache.has(original)) {
      const m = original.clone(), before = original.onBeforeCompile;
      m.onBeforeCompile = (s, r) => {
        before.call(m, s, r);
        s.uniforms.uAerial = { value: texture };
        s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\n varying vec4 vRoof;')
          .replace('#include <begin_vertex>', '#include <begin_vertex>\n { vec4 w = modelMatrix * vec4(position, 1.0); vRoof = vec4(w.xyz, normalize(mat3(modelMatrix) * normal).y); }');
        s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\n varying vec4 vRoof; uniform sampler2D uAerial;')
          .replace('#include <color_fragment>', `#include <color_fragment>
          if (vRoof.w > 0.3 && vRoof.y > 15.3) { vec2 q = (vRoof.xz - vec2(${(worldPosition[0] + x0).toFixed(2)}, ${(worldPosition[2] + z0).toFixed(2)})) / vec2(${(x1 - x0).toFixed(2)}, ${(z1 - z0).toFixed(2)}); diffuseColor.rgb = texture2D(uAerial, vec2(q.x, 1.0 - q.y)).rgb; }`);
      };
      m.customProgramCacheKey = () => `aerial-roof-${original.name}`;
      cache.set(original, m);
    }
    o.userData.madeMaterial = original; o.userData.aerialMaterial = cache.get(original);
  });
  return [...cache.entries()];
}
