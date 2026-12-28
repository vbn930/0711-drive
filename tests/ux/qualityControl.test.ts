import { describe, expect, it, vi } from 'vitest';
import {
  mountQualityControl,
  type QualityController,
  type QualityMode,
} from '../../src/ui/qualityControl.ts';
import { createFakeDom } from './fakeDom.ts';

function createFakeQualityController(initial: QualityMode = 'auto') {
  let current: QualityMode = initial;
  const listeners = new Set<(mode: QualityMode) => void>();
  const setMode = vi.fn((next: QualityMode) => {
    if (next === current) return;
    current = next;
    listeners.forEach((cb) => cb(current));
  });
  const controller: QualityController = {
    getMode: () => current,
    setMode,
    onChange: (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
  return { controller, setMode, listenerCount: () => listeners.size };
}

describe('quality control UI', () => {
  it('renders Auto / Low / Medium / High, updates via controller, and disposes cleanly', () => {
    const dom = createFakeDom();
    const fake = createFakeQualityController('auto');
    const mounted = mountQualityControl(dom.hostEl, fake.controller);

    const btn = (mode: QualityMode) => dom.host.find((el) => el.dataset.quality === mode);
    expect(btn('auto').textContent).toBe('Auto');
    expect(btn('low').textContent).toBe('Low');
    expect(btn('medium').textContent).toBe('Medium');
    expect(btn('high').textContent).toBe('High');

    expect(btn('auto').attributes['aria-checked']).toBe('true');
    expect(btn('auto').classList.contains('is-active')).toBe(true);
    expect(btn('low').attributes['aria-checked']).toBe('false');

    // User clicks Low -> calls controller.setMode('low') and syncs active state.
    btn('low').dispatch('click');
    expect(fake.setMode).toHaveBeenCalledWith('low');
    expect(btn('low').attributes['aria-checked']).toBe('true');
    expect(btn('low').classList.contains('is-active')).toBe(true);
    expect(btn('auto').attributes['aria-checked']).toBe('false');

    // External controller change (e.g. auto-scaler or another caller) updates UI.
    fake.controller.setMode('high');
    expect(btn('high').attributes['aria-checked']).toBe('true');
    expect(btn('low').attributes['aria-checked']).toBe('false');

    expect(fake.listenerCount()).toBe(1);
    mounted.dispose();
    expect(fake.listenerCount()).toBe(0);
    expect(dom.host.children).toHaveLength(0);
  });
});
