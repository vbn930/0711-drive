import { describe, expect, it, vi } from 'vitest';
import { adoptBootResource } from '../../src/app/bootOwnership.ts';

describe('boot resource ownership', () => {
  it('adopts completed resources before siblings settle', async () => {
    const adopt = vi.fn();
    const dispose = vi.fn();
    const value = {id: 'vegetation'};
    const loaded = adoptBootResource(Promise.resolve(value), () => false, adopt, dispose);
    await expect(Promise.all([loaded, Promise.reject(new Error('road failed'))])).rejects.toThrow('road failed');
    await expect(loaded).resolves.toBe(value);
    expect(adopt).toHaveBeenCalledWith(value);
    expect(dispose).not.toHaveBeenCalled();
  });

  it('disposes late completion from an abandoned boot rather than touching a new runtime', async () => {
    let stale = false;
    let resolve!: (value: string) => void;
    const adopt = vi.fn();
    const dispose = vi.fn();
    const loaded = adoptBootResource(new Promise<string>((r) => { resolve = r; }), () => stale, adopt, dispose);
    await expect(Promise.all([loaded, Promise.reject(new Error('boot failed'))])).rejects.toThrow('boot failed');
    stale = true;
    resolve('late texture');
    await expect(loaded).resolves.toBe('late texture');
    expect(adopt).not.toHaveBeenCalled();
    expect(dispose).toHaveBeenCalledExactlyOnceWith('late texture');
  });
});
