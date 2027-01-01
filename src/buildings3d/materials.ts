import * as THREE from 'three';
import type { LightPreset } from '../app/timeOfDay.ts';
import type { QualityProfile } from '../contracts/app.ts';
import { createChunkOrthoTexture, type GpuPreparer } from '../world3d/materials.ts';
import { resolveRelativeUrl } from '../world3d/loader.ts';
import { REQUEST_TIMEOUT_MS } from '../world3d/streamer.ts';
import type { Bounds4 } from '../world3d/types.ts';
import type { BuildingsData, GroundMaterial } from './data.ts';
import { decorateFarNight, emptyFarNight, type FarNightProjection } from './farNight.ts';

export type LoadImage = (url: string, signal?: AbortSignal) => Promise<TexImageSource>;

export interface AerialRoof {
  texture: THREE.Texture;
  /** World x/z of the texture: x0, z0, width, depth. */
  rect: Bounds4;
  minY: number;
  /** Camera distances between which the material gives way to the aerial image. */
  fade: THREE.IUniform<THREE.Vector2>;
}

export interface BuildingMaterialWarmup {
  material: THREE.Material;
  receiveShadow?: boolean;
  /** The models store RGBA vertex colours, which select another shader program than RGB. */
  colorAlpha?: boolean;
}

/** The one set of materials every building shares, bound by the name written in the GLB. */
export interface SharedMaterialSet {
  get(name: string): THREE.MeshStandardMaterial;
  /** Downloads and uploads the textures of these materials, each at most once. */
  ensure(names: Iterable<string>): Promise<void>;
  setPreparer(preparer: GpuPreparer | null): void;
  /** Switches windows and lamps and redraws the reflected sky. Never changes a shader program. */
  setLight(light: LightPreset): void;
  prepareEnvironmentSkies(skies: readonly LightPreset["sky"][]): void;
  setWeatherWetness(wet: number, snow: number): void;
  /** Copy of a material whose roofs turn into the aerial image with distance. */
  roofVariant(name: string, roof: AerialRoof): THREE.MeshStandardMaterial;
  /** Far model's existing mesh, with the baked numeric facade projection. */
  farNightVariant(source: THREE.MeshStandardMaterial, projection: FarNightProjection, owned: boolean): THREE.MeshStandardMaterial;
  /** Adds the made ground to a terrain material. `ready` switches it on. */
  addGround(terrain: THREE.MeshStandardMaterial, mask: THREE.Texture, chunkSize: number): { ready: THREE.IUniform<number> };
  readonly warmup: readonly BuildingMaterialWarmup[];
  readonly gpuTextureBytes: number;
  dispose(): void;
}

export const GROUND_MATERIALS: readonly GroundMaterial[] = ['asphalt', 'paving', 'grass'];

/** Materials whose parts with a vertex alpha below 1 are lamps, lit signs or lit undersides. */
const GLOWING = ['window_frame', 'metal_panel', 'glass_roof'];
/** Glow of these parts compared with the windows. */
const LAMPS = 1.6;
const FAR_WINDOWS = 0.9;
const WARM_LIGHT = 0xffc27c;

/** Makes windows and lamps shine by `emissiveIntensity`. No texture: the models carry the pattern. */
function addNightLight(name: string, material: THREE.MeshStandardMaterial): void {
  if (name === 'glass') {
    // Vertex alpha is the brightness of that window at night.
    material.emissive.set(WARM_LIGHT);
    material.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <emissivemap_fragment>',
        '#include <emissivemap_fragment>\ntotalEmissiveRadiance *= vColor.a;',
      );
    };
  } else if (GLOWING.includes(name)) {
    material.emissive.set(0xffffff);
    material.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <color_fragment>', 'diffuseColor.rgb *= vColor.rgb;')
        .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance *= vColor.rgb * (1.0 - vColor.a);');
    };
  } else if (name === 'far_windows') {
    // Distant models have one picture for all windows, so chance decides which of them are lit:
    // a picture column is one window, a storey about 3.7 m, and only the dark glass shines.
    material.emissive.set(WARM_LIGHT);
    material.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying float vWindowY;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWindowY = (modelMatrix * vec4(position, 1.0)).y;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>
          varying float vWindowY;
          float windowHash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }`)
        .replace('#include <emissivemap_fragment>', `
          vec2 cell = vMapUv * 4.0;
          float storey = floor((vWindowY - fract(cell.y) * 3.7) / 3.7 + 0.5);
          float chance = windowHash(vec2(floor(cell.x), storey + 17.0));
          float pane = 1.0 - smoothstep(0.17, 0.25, dot(texture2D(map, vMapUv).rgb, vec3(0.2126, 0.7152, 0.0722)));
          // Too small to tell apart: the average, so nothing flickers in the distance.
          float near = 1.0 - smoothstep(0.4, 1.0, max(fwidth(cell.x), fwidth(vWindowY) / 3.7));
          totalEmissiveRadiance *= pane * mix(0.2, step(0.66, chance) * (0.3 + chance * 0.55), near);`);
    };
  } else return;
  material.emissiveIntensity = 0;
  material.customProgramCacheKey = () => `night-${GLOWING.includes(name) ? 'lamp' : name}`;
}

const mipmappedBytes = (width: number, height: number) => Math.round((width * height * 4 * 4) / 3);

/** Mean brightness of a texture in linear light, to compare it with the aerial image. */
function linearLuma(hex: string): number {
  const c = new THREE.Color(hex);
  return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
}

/** Small drawn sky for reflections: gradient, a band of trees and roofs, ground. */
function drawSky(sky: BuildingsData['sky']): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 128;
  const g = canvas.getContext('2d');
  if (!g) return null;
  const gradient = g.createLinearGradient(0, 0, 0, 64);
  gradient.addColorStop(0, sky.zenith);
  gradient.addColorStop(1, sky.horizon);
  g.fillStyle = gradient;
  g.fillRect(0, 0, 256, 64);
  g.fillStyle = sky.ground;
  g.fillRect(0, 64, 256, 64);
  g.fillStyle = sky.trees;
  for (let x = 0; x < 256; x++) {
    const h = 7 + 3 * Math.sin(x * 0.19) + 2 * Math.sin(x * 0.53 + 1);
    g.fillRect(x, 64 - h, 1, h + 2);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.mapping = THREE.EquirectangularReflectionMapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export interface SharedMaterialOptions {
  data: BuildingsData;
  /** URL of buildings.json; files are relative to it. */
  dataUrl: string;
  profile: QualityProfile;
  maxAnisotropy: number;
  loadImage?: LoadImage;
  requestTimeoutMs?: number;
  decorateGroundMaterial?: (material: THREE.MeshStandardMaterial) => void;
}

export function createSharedMaterials(options: SharedMaterialOptions): SharedMaterialSet {
  const { data, dataUrl, profile, maxAnisotropy } = options;
  const loadImage: LoadImage =
    options.loadImage ??
    (async (url, signal) =>
      (await createChunkOrthoTexture(url, profile, maxAnisotropy, signal)).texture.image as TexImageSource);
  const materials = new Map<string, THREE.MeshStandardMaterial>();
  /** By file: a see-through material shares the picture of the glass. */
  const loads = new Map<string, Promise<void>>();
  const activeLoads = new Set<AbortController>();
  const requestTimeoutMs = options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
  const maps = new Map<string, THREE.Texture>();
  let preparer: GpuPreparer | null = null;
  let environment: THREE.Texture | null = null;
  const environments = new Map<LightPreset['sky'], THREE.Texture>();
  const roofMaterials = new Set<THREE.MeshStandardMaterial>();
  const farNightMaterials = new Set<THREE.MeshStandardMaterial>();
  const farNightPower = { value: 0 };
  const weatherWet = { value: 0 };
  const weatherSnow = { value: 0 };
  let light: LightPreset | null = null;
  let imageBytes = 0;
  let disposed = false;

  // Every material exists from the start with an empty texture, so its shader
  // is compiled behind the loading screen. The pictures follow when needed.
  for (const [name, entry] of Object.entries(data.materials)) {
    const map = maps.get(entry.file) ?? new THREE.Texture();
    if (!maps.has(entry.file)) {
      maps.set(entry.file, map);
      map.name = name;
      map.colorSpace = THREE.SRGBColorSpace;
      map.wrapS = map.wrapT = THREE.RepeatWrapping;
      map.flipY = false;
      map.anisotropy = Math.min(maxAnisotropy, profile === 'mobile' ? 2 : 4);
    }
    const material = new THREE.MeshStandardMaterial({
      name,
      map,
      vertexColors: true,
      roughness: entry.roughness,
      metalness: entry.metalness,
    });
    material.envMapIntensity = entry.envMapIntensity;
    if (entry.opacity) {
      material.transparent = true;
      material.opacity = entry.opacity;
      material.side = THREE.DoubleSide;
      material.forceSinglePass = true;
      material.depthWrite = false;
    }
    addNightLight(name, material);
    if (name === 'asphalt' || name === 'paving') options.decorateGroundMaterial?.(material);
    materials.set(name, material);
  }

  const get = (name: string) => {
    const material = materials.get(name);
    if (!material) throw new Error(`No shared material "${name}"`);
    return material;
  };

  /** Prepare the three fixed skies before interactive play; transitions just select a cached texture. */
  const ensureEnvironment = (key: LightPreset['sky']): THREE.Texture | null => {
    if (disposed || !preparer?.createEnvironment) return null;
    const existing = environments.get(key);
    if (existing) return existing;
    const sky = drawSky(key ?? data.sky);
    if (!sky) return null;
    try {
      const next = preparer.createEnvironment(sky);
      environments.set(key, next);
      return next;
    } finally { sky.dispose(); }
  };
  const drawEnvironment = () => {
    environment = ensureEnvironment(light?.sky ?? null);
    if (!environment) return;
    for (const [name, material] of materials) {
      if (data.materials[name].envMapIntensity > 0) material.envMap = environment;
    }
    for (const material of [...roofMaterials, ...farNightMaterials]) {
      if (data.materials[material.name].envMapIntensity > 0) material.envMap = environment;
    }
  };

  const loadTexture = async (name: string): Promise<void> => {
    if (disposed) throw new Error('Building material set is disposed');
    const map = get(name).map!;
    const controller = new AbortController();
    const { signal } = controller;
    activeLoads.add(controller);
    let onAbort!: () => void;
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
    });
    const timer = setTimeout(
      () => controller.abort(new Error(`Timed out loading shared material "${name}"`)),
      requestTimeoutMs,
    );
    try {
      // A stalled decoder may ignore abort. Race it so the failed promise is
      // removed from the shared cache and the next building request can retry.
      const image = await Promise.race([
        loadImage(resolveRelativeUrl(dataUrl, data.materials[name].file), signal),
        aborted,
      ]);
      signal.throwIfAborted();
      map.image = image;
      map.needsUpdate = true;
      preparer?.uploadTexture(map);
      imageBytes += mipmappedBytes(data.materials[name].size, data.materials[name].size);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      activeLoads.delete(controller);
    }
  };

  const roofVariant = (name: string, roof: AerialRoof) => {
    const material = get(name).clone();
    roofMaterials.add(material);
    material.addEventListener('dispose', () => roofMaterials.delete(material));
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uAerial = { value: roof.texture };
      shader.uniforms.uAerialRect = { value: new THREE.Vector4(...roof.rect) };
      shader.uniforms.uRoofMinY = { value: roof.minY };
      shader.uniforms.uRoofFade = roof.fade;
      shader.uniforms.uWeatherSnow = weatherSnow;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec4 vRoof;')
        .replace(
          '#include <begin_vertex>',
          '#include <begin_vertex>\nvRoof = vec4((modelMatrix * vec4(position, 1.0)).xyz, normal.y);',
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          '#include <common>\nvarying vec4 vRoof;\nuniform sampler2D uAerial;\nuniform vec4 uAerialRect;\nuniform float uRoofMinY;\nuniform vec2 uRoofFade;\nuniform float uWeatherSnow;',
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          vec2 roofUv = (vRoof.xz - uAerialRect.xy) / uAerialRect.zw;
          vec3 aerial = texture2D(uAerial, vec2(roofUv.x, 1.0 - roofUv.y)).rgb;
          float isRoof = step(0.7, vRoof.w) * step(uRoofMinY, vRoof.y);
          diffuseColor.rgb = mix(diffuseColor.rgb, aerial, isRoof * smoothstep(uRoofFade.x, uRoofFade.y, length(vViewPosition)));
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.82, 0.87, 0.91), isRoof * uWeatherSnow * 0.62);`,
        );
    };
    material.customProgramCacheKey = () => 'building-roof';
    return material;
  };

  const farNightVariant = (source: THREE.MeshStandardMaterial, projection: FarNightProjection, owned: boolean) => {
    const material = owned ? source : source.clone();
    if (!owned) {
      material.onBeforeCompile = source.onBeforeCompile;
      material.customProgramCacheKey = source.customProgramCacheKey;
    }
    decorateFarNight(material, projection, farNightPower);
    farNightMaterials.add(material);
    material.addEventListener('dispose', () => farNightMaterials.delete(material));
    return material;
  };

  const groundTextures = () => GROUND_MATERIALS.map((name) => get(name).map!);
  const hasGround = GROUND_MATERIALS.every((name) => materials.has(name));

  const addGround = (terrain: THREE.MeshStandardMaterial, mask: THREE.Texture, chunkSize: number) => {
    const ready: THREE.IUniform<number> = { value: 0 };
    const [asphalt, paving, grass] = groundTextures();
    const tile = data.materials.asphalt.metresPerTile;
    const luma = new THREE.Vector3(...GROUND_MATERIALS.map((name) => linearLuma(data.materials[name].meanColour)));
    terrain.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, {
        uGroundReady: ready,
        uGroundMask: { value: mask },
        uAsphalt: { value: asphalt },
        uPaving: { value: paving },
        uGrass: { value: grass },
        uGroundLuma: { value: luma },
        uWeatherWet: weatherWet, uWeatherSnow: weatherSnow,
        uGroundFade: { value: new THREE.Vector2(...data.groundFadeM[profile]) },
      });
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vGround;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGround = position.xz;');
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec2 vGround;
          uniform float uGroundReady;
          uniform sampler2D uGroundMask, uAsphalt, uPaving, uGrass;
          uniform vec3 uGroundLuma;
          uniform vec2 uGroundFade;
          uniform float uWeatherWet, uWeatherSnow;`,
        )
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
          float weatherPavement = 0.0;
          if (uGroundReady > 0.0) {
            vec3 zone = texture2D(uGroundMask, vGround / ${chunkSize.toFixed(1)}).rgb;
            float cover = zone.r + zone.g + zone.b;
            float made = min(cover, 1.0) * (1.0 - smoothstep(uGroundFade.x, uGroundFade.y, length(vViewPosition)));
            vec2 tile = vGround / ${tile.toFixed(1)};
            vec2 tileDx = dFdx(tile), tileDy = dFdy(tile);
            // Average brightness of the aerial image over about 8 m keeps the made ground close to its surroundings.
            float lod = log2(float(textureSize(map, 0).x) / 32.0);
            vec3 around = textureLod(map, vMapUv, lod).rgb;
            if (made > 0.004) {
              zone /= cover;
              vec3 grass = textureGrad(uGrass, tile, tileDx, tileDy).rgb;
              // Blades reach irregularly over the border instead of ending on a straight line.
              float lawn = smoothstep(0.3, 0.7, zone.b + (grass.g - uGroundLuma.b) * 1.6 * zone.b * (1.0 - zone.b) * 4.0);
              float hard = smoothstep(0.35, 0.65, zone.r / max(zone.r + zone.g, 0.001));
              vec3 paved = mix(textureGrad(uPaving, tile, tileDx, tileDy).rgb, textureGrad(uAsphalt, tile, tileDx, tileDy).rgb, hard);
              weatherPavement = made * (1.0 - lawn);
              paved *= 1.0 - 0.34 * uWeatherWet;
              vec3 surface = mix(paved, grass, lawn);
              surface = mix(surface, vec3(0.82, 0.87, 0.91), uWeatherSnow * mix(0.32, 0.58, lawn));
              float mean = mix(mix(uGroundLuma.g, uGroundLuma.r, hard), uGroundLuma.b, lawn);
              float match = clamp(dot(around, vec3(0.2126, 0.7152, 0.0722)) / mean, 0.6, 1.25);
              diffuseColor.rgb = mix(diffuseColor.rgb, surface * mix(1.0, match, 0.5), made);
            }
          }`,
        )
        .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
          roughnessFactor = mix(roughnessFactor, 0.42, uWeatherWet * weatherPavement);`);
    };
    terrain.customProgramCacheKey = () => `made-ground-${chunkSize}-${tile}`;
    return { ready };
  };

  // Kept for the whole session: three drops a program when its last material goes.
  const warmup: BuildingMaterialWarmup[] = [...materials].filter(([name]) => !GROUND_MATERIALS.includes(name as GroundMaterial))
    .map(([, material]) => ({ material, colorAlpha: true }));
  // Pavements of the station are models with a ground material, and take shadows.
  for (const name of ['paving', 'asphalt']) if (materials.has(name))
    warmup.push({ material: get(name), colorAlpha: true, receiveShadow: true });
  const placeholder = new THREE.Texture();
  const firstRoof = [...materials.keys()].find((name) => name.startsWith('roof_') || name === 'render');
  const keep: THREE.Material[] = [];
  if (firstRoof) {
    const material = roofVariant(firstRoof, { texture: placeholder, rect: [0, 0, 1, 1], minY: 0, fade: { value: new THREE.Vector2(0, 1) } });
    warmup.push({ material, colorAlpha: true });
    keep.push(material);
    const farRoof = farNightVariant(roofVariant(firstRoof, { texture: placeholder, rect: [0, 0, 1, 1], minY: 0, fade: { value: new THREE.Vector2(0, 1) } }), emptyFarNight, true);
    warmup.push({ material: farRoof, colorAlpha: true });
    keep.push(farRoof);
  }
  // Far copies share programs. Compile each possible existing building material
  // before the interactive frame, never at the night/LOD switch. Ground is excluded.
  for (const [name, source] of materials) {
    if (GROUND_MATERIALS.includes(name as GroundMaterial) || name.startsWith('roof_')) continue;
    const material = farNightVariant(source, emptyFarNight, false);
    warmup.push({ material, colorAlpha: true });
    keep.push(material);
  }
  if (hasGround) {
    const material = new THREE.MeshStandardMaterial({ map: placeholder, roughness: 0.94, metalness: 0 });
    addGround(material, placeholder, 250);
    options.decorateGroundMaterial?.(material);
    warmup.push({ material, receiveShadow: true });
    keep.push(material);
  }

  return {
    get,
    warmup,
    roofVariant,
    farNightVariant,
    addGround,

    async ensure(names) {
      if (disposed) throw new Error('Building material set is disposed');
      await Promise.all(
        [...names].map((name) => {
          get(name);
          const { file } = data.materials[name];
          let load = loads.get(file);
          if (!load) {
            load = loadTexture(name);
            loads.set(file, load);
            // A failed download is forgotten, so the next request tries again.
            load.catch(() => { if (loads.get(file) === load) loads.delete(file); });
          }
          return load;
        }),
      );
      if (disposed) throw new Error('Building material set is disposed');
    },

    setPreparer(next) {
      if (disposed) return;
      preparer = next;
      if (!environment) drawEnvironment();
    },

    prepareEnvironmentSkies(skies) {
      for (const sky of skies) ensureEnvironment(sky);
      drawEnvironment();
    },

    setWeatherWetness(wet, snow) {
      weatherWet.value = wet;
      weatherSnow.value = snow;
      for (const name of ['asphalt', 'paving']) {
        const material = materials.get(name);
        if (!material) continue;
        material.color.setRGB(1 - 0.32 * wet, 1 - 0.32 * wet, 1 - 0.32 * wet);
        material.roughness = THREE.MathUtils.lerp(data.materials[name].roughness, 0.42, wet);
        material.color.r = THREE.MathUtils.lerp(material.color.r, 0.82, snow * 0.32);
        material.color.g = THREE.MathUtils.lerp(material.color.g, 0.87, snow * 0.32);
        material.color.b = THREE.MathUtils.lerp(material.color.b, 0.91, snow * 0.32);
      }
    },

    setLight(next) {
      if (disposed) return;
      const sameSky = light ? light.sky === next.sky : next.sky === null;
      light = next;
      farNightPower.value = next.windows;
      for (const [name, material] of materials) {
        material.envMapIntensity = data.materials[name].envMapIntensity * next.reflections;
        if (name === 'glass') material.emissiveIntensity = next.windows;
        else if (GLOWING.includes(name)) material.emissiveIntensity = next.windows * LAMPS;
        else if (name === 'far_windows') material.emissiveIntensity = next.windows * FAR_WINDOWS;
      }
      for (const material of [...roofMaterials, ...farNightMaterials]) material.envMapIntensity = data.materials[material.name].envMapIntensity * next.reflections;
      if (!sameSky) drawEnvironment();
    },

    get gpuTextureBytes() {
      let bytes = imageBytes;
      for (const tex of environments.values()) {
        const env = tex.image as { width?: number; height?: number } | undefined;
        bytes += (env?.width ?? 0) * (env?.height ?? 0) * 8;
      }
      return bytes;
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      for (const controller of activeLoads) controller.abort(new Error('Building material set is disposed'));
      for (const texture of environments.values()) texture.dispose();
      environments.clear();
      environment = null;
      for (const map of maps.values()) map.dispose();
      for (const material of materials.values()) {
        material.envMap = null;
        material.dispose();
      }
      loads.clear();
      imageBytes = 0;
      preparer = null;
      for (const material of keep) material.dispose();
      placeholder.dispose();
    },
  };
}
