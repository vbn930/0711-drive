// The shared material set: one THREE material per entry of materials/library.json, used by every building.
import * as THREE from 'three';

const base = new URL('../materials/library.json', import.meta.url).href.replace(/library\.json.*$/, '');

/** Small drawn sky for reflections: sky gradient, a band of trees and roofs, ground. No picture is loaded. */
function skyTexture({ zenith, horizon, trees, ground }) {
  const canvas = document.createElement('canvas'); canvas.width = 256; canvas.height = 128;
  const g = canvas.getContext('2d'), sky = g.createLinearGradient(0, 0, 0, 64);
  sky.addColorStop(0, zenith); sky.addColorStop(1, horizon);
  g.fillStyle = sky; g.fillRect(0, 0, 256, 64);
  g.fillStyle = ground; g.fillRect(0, 64, 256, 64);
  g.fillStyle = trees;
  for (let x = 0; x < 256; x++) { const h = 7 + 3 * Math.sin(x * 0.19) + 2 * Math.sin(x * 0.53 + 1); g.fillRect(x, 64 - h, 1, h + 2); }
  const texture = new THREE.CanvasTexture(canvas);
  texture.mapping = THREE.EquirectangularReflectionMapping; texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

const GLOWING = ['window_frame', 'metal_panel', 'glass_roof'];
export async function createSharedMaterials(renderer, { anisotropy = 4, mobile = false } = {}) {
  const library = await (await fetch(`${base}library.json`)).json();
  const loader = new THREE.TextureLoader(), materials = new Map(), textures = [], files = new Map();
  const load = entry => { if (!files.has(entry.file)) files.set(entry.file, loadFile(entry)); return files.get(entry.file); };
  const loadFile = async entry => {
    const t = await loader.loadAsync(base + entry.file);
    t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.flipY = false;
    t.anisotropy = mobile ? 2 : anisotropy; textures.push(t); return t;
  };
  await Promise.all(Object.entries(library.materials).map(async ([name, e]) => {
    const m = new THREE.MeshStandardMaterial({ name, map: await load(e), vertexColors: true, roughness: e.roughness, metalness: e.metalness });
    m.envMapIntensity = e.envMapIntensity;
    if (e.emissive) { m.emissiveMap = await load(e.emissive); m.emissive.set(0xffffff); m.emissiveIntensity = 0; }
    if (e.opacity) { m.transparent = true; m.opacity = e.opacity; m.side = THREE.DoubleSide; m.forceSinglePass = true; m.depthWrite = false; }
    if (name === 'glass') {
      // Vertex alpha is the brightness of that window at night. The material stays opaque.
      m.emissive.set(0xffc27c); m.emissiveIntensity = 0;
      m.onBeforeCompile = s => { s.fragmentShader = s.fragmentShader.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n totalEmissiveRadiance *= vColor.a;'); };
      m.customProgramCacheKey = () => 'shared-glass';
    }
    if (GLOWING.includes(name)) {
      // Vertex alpha below 1 makes a part glow in its own colour when the windows are on: signs, lamps, lit undersides.
      m.emissive.set(0xffffff); m.emissiveIntensity = 0;
      m.onBeforeCompile = s => { s.fragmentShader = s.fragmentShader.replace('#include <color_fragment>', 'diffuseColor.rgb *= vColor.rgb;').replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance *= vColor.rgb * (1. - vColor.a);'); };
      m.customProgramCacheKey = () => 'shared-glow';
    }
    materials.set(name, m);
  }));
  const pmrem = new THREE.PMREMGenerator(renderer);
  let environment = null;
  return {
    library, materials, textures,
    /** Rebuilds the reflection sky and switches the windows on or off. */
    setTime(preset) {
      const sky = skyTexture(preset.sky); environment?.dispose();
      environment = pmrem.fromEquirectangular(sky); sky.dispose();
      for (const [name, m] of materials) {
        if (library.materials[name].envMapIntensity > 0) { m.envMap = environment.texture; m.envMapIntensity = library.materials[name].envMapIntensity * preset.reflections; m.needsUpdate = true; }
        if (name === 'glass') m.emissiveIntensity = preset.windows;
        if (GLOWING.includes(name)) m.emissiveIntensity = preset.windows * 1.6;
        if (name === 'far_windows') m.emissiveIntensity = preset.windows * 0.8;
      }
    },
    environmentBytes: () => environment ? environment.width * environment.height * 8 : 0,
    /** Replaces the placeholder materials of a GLB. */
    apply(scene) {
      scene.traverse(o => {
        if (!o.isMesh) return;
        const m = materials.get(o.material.userData.sharedMaterial);
        if (!m) throw new Error(`No shared material for ${o.material.name}`);
        o.material = m; o.castShadow = o.receiveShadow = !m.transparent;
      });
      return scene;
    },
  };
}
