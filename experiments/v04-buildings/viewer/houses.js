// A trial treatment of the ordinary LoD2 houses: lighter and less saturated by day, a few lit windows at night.
// It only patches the game's facade materials on this page. No texture, no extra draw call; two uniforms shared by all of them.
// Window grid of each facade picture: columns, rows, offset of the first window, half width and half height of the glass.
const GRID = { glass_ribbon: [14, 8, 0, 0.45, 0.37], glass_curtain: [16, 10, 0, 0.45, 0.44], punched_brick: [6, 6, 0.5, 0.33, 0.33] };

export function createHouseTreatment() {
  const uniforms = { uLighter: { value: 0 }, uLit: { value: 0 } }, done = new WeakSet();
  return {
    /** materials: Map or entries of [facade name, material]. */
    patch(entries) {
      for (const [name, m] of entries) {
        if (done.has(m)) continue; done.add(m);
        const g = GRID[name];
        m.onBeforeCompile = s => {
          Object.assign(s.uniforms, uniforms);
          s.fragmentShader = s.fragmentShader
            .replace('void main() {', `uniform float uLighter, uLit;
vec3 calm(vec3 c) { float l = dot(c, vec3(.2126, .7152, .0722)); return mix(vec3(l), c, .55) * .95 + .065; }
float cellHash(vec2 p) { vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
void main() {`)
            .replace('#include <color_fragment>', '#include <color_fragment>\n diffuseColor.rgb = mix(diffuseColor.rgb, calm(diffuseColor.rgb), uLighter);')
            .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
 { float l = dot(totalEmissiveRadiance, vec3(.2126, .7152, .0722)); totalEmissiveRadiance = mix(totalEmissiveRadiance, mix(vec3(l), totalEmissiveRadiance, .5), uLighter); }
${g ? ` { vec2 c = vMapUv * vec2(${g[0].toFixed(1)}, ${g[1].toFixed(1)}) + ${g[2].toFixed(1)}, id = floor(c), f = abs(fract(c) - .5), w = fwidth(c);
   float h = cellHash(id), room = cellHash(vec2(floor(id.x / 3.), id.y) + 71.), pane = (1. - smoothstep(${g[3]} - w.x, ${g[3]} + w.x, f.x)) * (1. - smoothstep(${g[4]} - w.y, ${g[4]} + w.y, f.y));
   float lit = step(.84, room) * step(.25, h) * (.45 + .55 * h) * pane;
   totalEmissiveRadiance += mix(lit, .015, smoothstep(.5, 1.2, max(w.x, w.y))) * uLit * vec3(.95, .6, .3); }` : ''}`);
        };
        m.customProgramCacheKey = () => `house-${g ? name : 'plain'}`;
        m.needsUpdate = true;
      }
    },
    set(on, lit) { uniforms.uLighter.value = on ? 1 : 0; uniforms.uLit.value = on ? lit : 0; },
  };
}
