import * as THREE from 'three';
import { resolveRelativeUrl } from './loader';
import type { QualityProfile, TexturesManifest } from './types';

export interface FacadeMaterialLibrary {
  materials: Map<string, THREE.MeshStandardMaterial>;
  estimatedGpuBytes: number;
  dispose(): void;
}

const MATERIAL_PBR_TUNING: Record<
  string,
  { roughness: number; metalness: number; emissiveHex: number; emissiveIntensity: number }
> = {
  glass_ribbon: { roughness: 0.42, metalness: 0.08, emissiveHex: 0x1c2c3d, emissiveIntensity: 0.24 },
  glass_curtain: { roughness: 0.38, metalness: 0.08, emissiveHex: 0x20354a, emissiveIntensity: 0.32 },
  punched_brick: { roughness: 0.86, metalness: 0.02, emissiveHex: 0x14100d, emissiveIntensity: 0.06 },
  facade_tiles: { roughness: 0.72, metalness: 0.04, emissiveHex: 0x14181e, emissiveIntensity: 0.08 },
  red_brick: { roughness: 0.9, metalness: 0.0, emissiveHex: 0x140e0c, emissiveIntensity: 0.05 },
  metal_cladding: { roughness: 0.55, metalness: 0.14, emissiveHex: 0x161e26, emissiveIntensity: 0.12 },
};

function estimateTextureGpuBytes(width: number, height: number): number {
  // RGBA8 + mipmap chain (~4/3 factor), per CONTRACT.md section 9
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
 * Load the 6 local CC0 architectural wall textures from fixtures/textures/.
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
  let estimatedGpuBytes = 0;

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
          emissiveIntensity: tuning.emissiveIntensity,
          side: THREE.FrontSide,
        });
        materials.set(key, mat);
      } catch {
        // Fallback flat architectural material if texture fails to load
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
    dispose() {
      for (const mat of materials.values()) mat.dispose();
      for (const tex of texturesToDispose) tex.dispose();
      materials.clear();
    },
  };
}

export function createChunkOrthoTexture(
  url: string,
  profile: QualityProfile,
  maxAnisotropy: number,
): Promise<{ texture: THREE.Texture; gpuBytes: number }> {
  const loader = new THREE.TextureLoader();
  const targetAniso = Math.min(maxAnisotropy, profile === 'mobile' ? 2 : 4);
  return new Promise((resolve, reject) => {
    loader.load(
      url,
      (tex) => {
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.wrapS = THREE.ClampToEdgeWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        tex.anisotropy = targetAniso;
        tex.generateMipmaps = true;
        tex.needsUpdate = true;
        const img = tex.image as { width?: number; height?: number } | undefined;
        const w = img?.width ?? 512;
        const h = img?.height ?? 512;
        resolve({ texture: tex, gpuBytes: estimateTextureGpuBytes(w, h) });
      },
      undefined,
      reject,
    );
  });
}
