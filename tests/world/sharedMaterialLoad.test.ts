import { afterEach, describe, expect, it, vi } from 'vitest';
import raw from '../../assets/world/buildings/buildings.json';
import { parseBuildingsData } from '../../src/buildings3d/data.ts';
import { createSharedMaterials, type LoadImage } from '../../src/buildings3d/materials.ts';

const data = parseBuildingsData(raw);
const name = Object.keys(data.materials)[0];
const image = (width: number) => ({width, height: width}) as unknown as TexImageSource;
const options = {data, dataUrl: 'http://game.test/buildings.json', profile: 'desktop' as const, maxAnisotropy: 1};

afterEach(() => vi.useRealTimers());
describe('shared texture loader', () => {
  it('evicts a hung cached texture after timeout, permits one retry and rejects stale completion', async () => {
    vi.useFakeTimers();
    let late!: (value: TexImageSource) => void;
    const old = new Promise<TexImageSource>(resolve => { late = resolve; });
    const accepted = image(512);
    const loadImage = vi.fn<LoadImage>()
      .mockReturnValueOnce(old)
      .mockResolvedValueOnce(accepted);
    const set = createSharedMaterials({...options, loadImage, requestTimeoutMs: 100});
    try {
      const first = set.ensure([name]);
      const same = set.ensure([name]);
      const firstFailed = expect(first).rejects.toThrow('Timed out loading shared material');
      const sameFailed = expect(same).rejects.toThrow('Timed out loading shared material');
      expect(loadImage).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(100);
      await firstFailed;
      await sameFailed;
      expect(loadImage.mock.calls[0][1]?.aborted).toBe(true);
      await set.ensure([name]);
      expect(loadImage).toHaveBeenCalledTimes(2);
      expect(set.get(name).map?.image).toBe(accepted);
      const bytes = set.gpuTextureBytes;
      expect(bytes).toBeGreaterThan(0);
      late(image(256));
      await Promise.resolve();
      expect(set.get(name).map?.image).toBe(accepted);
      expect(set.gpuTextureBytes).toBe(bytes);
    } finally {
      set.dispose();
    }
  });

  it('settles a hanging load when disposed, even if the decoder ignores abort', async () => {
    const loadImage = vi.fn<LoadImage>().mockReturnValue(new Promise(() => {}));
    const set = createSharedMaterials({...options, loadImage});
    const pending = set.ensure([name]);
    const rejected = expect(pending).rejects.toThrow('Building material set is disposed');
    set.dispose();
    await rejected;
    expect(loadImage.mock.calls[0][1]?.aborted).toBe(true);
    expect(set.gpuTextureBytes).toBe(0);
  });
});
