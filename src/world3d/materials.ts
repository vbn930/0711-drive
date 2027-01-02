import * as THREE from 'three';
import { createHouseRenderTexture, HOUSE_RENDER_PANE_HALF, HOUSE_RENDER_TILE_SIZE } from './houseWalls.ts';
import type { LightPreset } from '../app/timeOfDay.ts';
import type { QualityProfile } from '../contracts/app.ts';
import { resolveRelativeUrl, type FetchLike } from './loader.ts';
import type { TexturesManifest } from './types.ts';

export interface FacadeMaterialLibrary {
  materials: Map<string, THREE.MeshStandardMaterial>;
  estimatedGpuBytes: number;
  /** Extra shared texture sampled by the facade shader, uploaded at boot. */
  auxiliaryTextures?: readonly THREE.Texture[];
  setLight(light: LightPreset): void;
  dispose(): void;
}

const MATERIAL_PBR_TUNING: Record<
  string,
  { roughness: number; metalness: number; emissiveHex: number; emissiveIntensity: number }
> = {
  glass_ribbon: { roughness: 0.42, metalness: 0.08, emissiveHex: 0xdce8f4, emissiveIntensity: 0.16 },
  glass_curtain: { roughness: 0.38, metalness: 0.08, emissiveHex: 0xd8e8f8, emissiveIntensity: 0.36 },
  punched_brick: { roughness: 0.86, metalness: 0.02, emissiveHex: 0xf6efe4, emissiveIntensity: 0.16 },
  facade_tiles: { roughness: 0.84, metalness: 0.02, emissiveHex: 0xf7f1e6, emissiveIntensity: 0.12 },
  red_brick: { roughness: 0.9, metalness: 0.0, emissiveHex: 0xf4ece4, emissiveIntensity: 0.12 },
  metal_cladding: { roughness: 0.55, metalness: 0.12, emissiveHex: 0xe8eef4, emissiveIntensity: 0.1 },
};

/** Windows drawn in a facade picture: columns, rows, offset of the first one, half width and half height of the glass. */
const WINDOWS: Record<string, [number, number, number, number, number]> = {
  glass_ribbon: [14, 8, 0, 0.45, 0.37],
  glass_curtain: [16, 10, 0, 0.45, 0.44],
  punched_brick: [6, 6, 0.5, 0.33, 0.33],
};

/**
 * Softer, lighter facades for the ordinary LoD2 buildings and lit windows at night. Chance decides
 * per room of three windows, so no texture and no draw call is needed.
 */
function styleFacade(key: string, material: THREE.MeshStandardMaterial, windows: THREE.IUniform<number>, houseRender?: THREE.DataTexture): void {
  const grid = WINDOWS[key];
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uWindows = windows;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform float uWindows;
        float windowHash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        diffuseColor.rgb = mix(vec3(dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722))), diffuseColor.rgb, 0.55) * 0.95 + 0.065;`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        totalEmissiveRadiance = mix(vec3(dot(totalEmissiveRadiance, vec3(0.2126, 0.7152, 0.0722))), totalEmissiveRadiance, 0.5);${grid ? `
        {
          vec2 cell = vMapUv * vec2(${grid[0].toFixed(1)}, ${grid[1].toFixed(1)}) + ${grid[2].toFixed(1)};
          vec2 id = floor(cell), d = abs(fract(cell) - 0.5), w = fwidth(cell);
          float chance = windowHash(id);
          float room = windowHash(vec2(floor(id.x / 3.0), id.y) + 71.0);
          ${houseRender ? `vec2 paneHalf = vec2(${grid[3]}, ${grid[4]});
          if (vHouseWallLook > 0.5) paneHalf = vec2(${HOUSE_RENDER_PANE_HALF[0]}, ${HOUSE_RENDER_PANE_HALF[1]});
          float pane = (1.0 - smoothstep(paneHalf.x - w.x, paneHalf.x + w.x, d.x)) * (1.0 - smoothstep(paneHalf.y - w.y, paneHalf.y + w.y, d.y));` : `float pane = (1.0 - smoothstep(${grid[3]} - w.x, ${grid[3]} + w.x, d.x)) * (1.0 - smoothstep(${grid[4]} - w.y, ${grid[4]} + w.y, d.y));`}
          float lit = step(0.84, room) * step(0.25, chance) * (0.45 + 0.55 * chance) * pane;
          // Too small to tell apart: the average, so nothing flickers in the distance.
          totalEmissiveRadiance += mix(lit, 0.015, smoothstep(0.5, 1.2, max(w.x, w.y))) * uWindows * vec3(0.95, 0.6, 0.3);
        }` : ''}`);
    if (houseRender) {
      // One shared batch/material; a constant per triangle chooses the original
      // map or one of two independently authored plaster palettes. No new draw
      // or program variants when the house, time, weather or LOD changes.
      shader.uniforms.uHouseRender = { value: houseRender };
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float houseWallLook;\nvarying float vHouseWallLook;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvHouseWallLook = houseWallLook;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>
          uniform sampler2D uHouseRender;
          varying float vHouseWallLook;
          vec3 houseRenderColor(vec2 uv) {
            vec4 tile = texture2D(uHouseRender, uv * 6.0 + 0.5);
            // Linear-light tint only on plaster; leave the independently drawn
            // pane and its frame identical in both looks.
            vec3 tint = vHouseWallLook > 1.5 ? vec3(0.65, 0.58, 0.47) : vec3(1.0);
            return tile.rgb * mix(vec3(1.0), tint, tile.a);
          }`)
        .replace('#include <map_fragment>', `
          if (vHouseWallLook > 0.5) { diffuseColor.rgb *= houseRenderColor(vMapUv); }
          else {
            #include <map_fragment>
          }`)
        .replace('#include <emissivemap_fragment>', `
          if (vHouseWallLook > 0.5) { totalEmissiveRadiance *= houseRenderColor(vEmissiveMapUv); }
          else {
            #include <emissivemap_fragment>
          }`);
    }
  };
  material.customProgramCacheKey = () => `facade-${grid ? key : 'plain'}${houseRender ? '-house-render-v1' : ''}`;
}

function estimateTextureGpuBytes(width: number, height: number): number {
  return Math.round(width * height * 4 * (4 / 3));
}

function loadTextureAsync(
  loader: THREE.TextureLoader,
  url: string,
): Promise<THREE.Texture> {
  return new Promise((resolve, reject) => {
    loader.load(url, resolve, undefined, reject);
  });
}

/**
 * Load the 6 local CC0 architectural wall textures from world/textures/.
 * Zero external requests; shared across all streamed chunks.
 */
export async function createFacadeMaterialLibrary(
  texturesUrl: string,
  manifest: TexturesManifest,
  profile: QualityProfile,
  maxAnisotropy: number,
): Promise<FacadeMaterialLibrary> {
  const loader = new THREE.TextureLoader();
  const materials = new Map<string, THREE.MeshStandardMaterial>();
  const texturesToDispose: THREE.Texture[] = [];
  const auxiliaryTextures: THREE.Texture[] = [];
  let estimatedGpuBytes = 0;
  const windows: THREE.IUniform<number> = { value: 0 };
  /** Brightness by day of the picture's own light. */
  const ownLight = new Map<THREE.MeshStandardMaterial, number>();

  const targetAniso = Math.min(maxAnisotropy, profile === 'mobile' ? 2 : 4);

  const entries = Object.entries(manifest.textures);
  await Promise.all(
    entries.map(async ([key, entry]) => {
      const url = resolveRelativeUrl(texturesUrl, entry.file);
      const tuning = MATERIAL_PBR_TUNING[key] ?? {
        roughness: 0.75,
        metalness: 0.04,
        emissiveHex: 0x14181e,
        emissiveIntensity: 0.08,
      };
      try {
        const tex = await loadTextureAsync(loader, url);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.RepeatWrapping;
        tex.anisotropy = targetAniso;
        tex.generateMipmaps = true;
        tex.needsUpdate = true;
        texturesToDispose.push(tex);

        const img = tex.image as { width?: number; height?: number } | undefined;
        estimatedGpuBytes += estimateTextureGpuBytes(
          img?.width ?? 512,
          img?.height ?? 512,
        );

        const mat = new THREE.MeshStandardMaterial({
          map: tex,
          vertexColors: true,
          roughness: tuning.roughness,
          metalness: tuning.metalness,
          emissive: new THREE.Color(tuning.emissiveHex),
          emissiveMap: tex,
          emissiveIntensity: tuning.emissiveIntensity,
          side: THREE.FrontSide,
        });
        let houseRender: THREE.DataTexture | undefined;
        if (key === 'punched_brick') {
          houseRender = createHouseRenderTexture(targetAniso);
          auxiliaryTextures.push(houseRender);
          texturesToDispose.push(houseRender);
          estimatedGpuBytes += estimateTextureGpuBytes(HOUSE_RENDER_TILE_SIZE, HOUSE_RENDER_TILE_SIZE);
        }
        styleFacade(key, mat, windows, houseRender);
        ownLight.set(mat, tuning.emissiveIntensity);
        materials.set(key, mat);
      } catch {
        const mat = new THREE.MeshStandardMaterial({
          color: 0xc8ccd2,
          vertexColors: true,
          roughness: tuning.roughness,
          metalness: tuning.metalness,
        });
        materials.set(key, mat);
      }
    }),
  );

  return {
    materials,
    estimatedGpuBytes,
    auxiliaryTextures,
    setLight(light) {
      windows.value = light.windows;
      for (const [mat, day] of ownLight) mat.emissiveIntensity = day * light.ownLight.facades;
    },
    dispose() {
      for (const mat of materials.values()) mat.dispose();
      for (const tex of texturesToDispose) tex.dispose();
      materials.clear();
    },
  };
}

/** Browser pieces of an abortable image load; replaced in unit tests. */
export interface ImageLoadIO {
  fetchImpl: FetchLike;
  createImage(): HTMLImageElement;
  createObjectURL(blob: Blob): string;
  revokeObjectURL(url: string): void;
}

export const createImageLoadIO = (
  fetchImpl: FetchLike = (input, init) => fetch(input, init),
): ImageLoadIO => ({
  fetchImpl,
  createImage: () => document.createElement('img'),
  createObjectURL: (blob) => URL.createObjectURL(blob),
  revokeObjectURL: (url) => URL.revokeObjectURL(url),
});

const browserImageIO = createImageLoadIO();

/**
 * An `<img>` download cannot be cancelled reliably, so the bytes are fetched
 * with the signal and the image is decoded from them.
 */
export async function loadAssetImage(
  url: string,
  signal: AbortSignal | undefined,
  io: ImageLoadIO,
): Promise<HTMLImageElement> {
  signal?.throwIfAborted();
  const res = await io.fetchImpl(url, signal ? { signal } : undefined);
  if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url}`);
  const blob = await res.blob();
  signal?.throwIfAborted();

  const src = io.createObjectURL(blob);
  const image = io.createImage();
  let onAbort: (() => void) | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      onAbort = () => {
        image.onload = null;
        image.onerror = null;
        image.src = '';
        reject(signal!.reason);
      };
      image.onload = () => resolve();
      image.onerror = () => reject(new Error(`Could not decode ${url}`));
      signal?.addEventListener('abort', onAbort, { once: true });
      image.src = src;
    });
    // Decode off the main thread now, so the later GPU upload does not stall a frame.
    await image.decode?.().catch(() => {});
    signal?.throwIfAborted();
    return image;
  } finally {
    if (onAbort) signal?.removeEventListener('abort', onAbort);
    io.revokeObjectURL(src);
  }
}

/** Chunk orthophoto or roof texture. Aborting `signal` stops the download. */
export async function createChunkOrthoTexture(
  url: string,
  profile: QualityProfile,
  maxAnisotropy: number,
  signal?: AbortSignal,
  io: ImageLoadIO = browserImageIO,
): Promise<{ texture: THREE.Texture; gpuBytes: number }> {
  const image = await loadAssetImage(url, signal, io);
  const texture = new THREE.Texture(image);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.anisotropy = Math.min(maxAnisotropy, profile === 'mobile' ? 2 : 4);
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return {
    texture,
    gpuBytes: estimateTextureGpuBytes(image.width || 512, image.height || 512),
  };
}

/** Puts a hidden chunk on the GPU before the frame that first shows it. */
export interface GpuPreparer {
  uploadTexture(texture: THREE.Texture): void;
  /**
   * Upload the vertex buffers of these scene objects and compile their shader
   * programs, without drawing anything on screen. Hidden roots are included.
   */
  uploadObjects(objects: readonly THREE.Object3D[]): void;
  /** Turns an equirectangular picture into a reflection map. The caller disposes it. */
  createEnvironment?(equirectangular: THREE.Texture): THREE.Texture;
  dispose(): void;
}

/**
 * `renderer.render()` skips invisible objects, so their buffers are uploaded by
 * drawing them once, with a trivial material, into a 1x1 target. `scene` is the
 * scene they are shown in: its lights and fog select the shader programs.
 */
export function createGpuPreparer(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
): GpuPreparer {
  const camera = new THREE.PerspectiveCamera();
  const target = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false });
  const material = new THREE.MeshBasicMaterial({
    colorWrite: false,
    depthWrite: false,
    depthTest: false,
  });
  const warmScene = new THREE.Scene();
  warmScene.overrideMaterial = material;

  return {
    uploadTexture(texture) {
      renderer.initTexture(texture);
    },

    uploadObjects(objects) {
      const previousTarget = renderer.getRenderTarget();
      // Keep the warm-up draw out of the frame statistics.
      const { calls, triangles, points, lines } = renderer.info.render;
      const shown = objects.map((o) => o.visible);
      const culled: THREE.Object3D[] = [];
      try {
        for (const root of objects) {
          root.visible = true;
          root.traverse((o) => {
            if (o.frustumCulled) {
              o.frustumCulled = false;
              culled.push(o);
            }
          });
        }
        renderer.setRenderTarget(null);
        for (const root of objects) {
          renderer.compile(root, camera, scene);
          root.traverse((o) => {
            const own = (o as THREE.Mesh).material;
            for (const m of Array.isArray(own) ? own : own ? [own] : []) {
              const map = (m as THREE.MeshStandardMaterial).map;
              if (map) renderer.initTexture(map);
            }
          });
        }
        // Borrow the objects without re-parenting them.
        warmScene.children = [...objects];
        renderer.setRenderTarget(target);
        renderer.render(warmScene, camera);
      } finally {
        warmScene.children = [];
        objects.forEach((o, i) => (o.visible = shown[i]));
        for (const o of culled) o.frustumCulled = true;
        renderer.setRenderTarget(previousTarget);
        Object.assign(renderer.info.render, { calls, triangles, points, lines });
      }
    },

    createEnvironment(equirectangular) {
      const generator = new THREE.PMREMGenerator(renderer);
      try {
        const target = generator.fromEquirectangular(equirectangular);
        const { texture } = target;
        // The render target owns the framebuffer behind the returned texture.
        const release = () => {
          texture.removeEventListener('dispose', release);
          target.dispose();
        };
        texture.addEventListener('dispose', release);
        return texture;
      } finally {
        generator.dispose();
      }
    },

    dispose() {
      target.dispose();
      material.dispose();
    },
  };
}
