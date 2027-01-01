import { describe, expect, it, vi } from 'vitest';
import { createTouchControls, shouldShowTouchControls } from '../../src/ui/touch/index.ts';
import { formatInteractPrompt } from '../../src/ui/hud.ts';
import { mergeControls } from '../../src/contracts/app.ts';
import { createFakeDom, type FakeElement } from './fakeDom.ts';

const IDLE = { throttle: false, brake: false, steerLeft: false, steerRight: false, handbrake: false };

function setup(coarse = true) {
  const dom = createFakeDom();
  dom.win.coarse = coarse;
  const callbacks = {
    onSwitchCar: vi.fn(),
    onReset: vi.fn(),
    onToggleCamera: vi.fn(),
    onLook: vi.fn(),
    onFastTravel: vi.fn(),
    onPause: vi.fn(),
  };
  const controls = createTouchControls(dom.hostEl, dom.canvasEl, callbacks);
  const btn = (name: string) => dom.host.find((el) => el.dataset.control === name);
  return { ...dom, callbacks, controls, btn };
}
const down = (el: FakeElement, pointerId: number, init = {}) =>
  el.dispatch('pointerdown', { pointerId, pointerType: 'touch', clientX: 0, clientY: 0, ...init });
const up = (el: FakeElement, pointerId: number, type = 'pointerup') =>
  el.dispatch(type, { pointerId, clientX: 0, clientY: 0 });

describe('touch controls (U1)', () => {
  it('isolates steer, throttle and look pointers', () => {
    const t = setup();
    down(t.btn('steerLeft'), 1);
    down(t.btn('throttle'), 2);
    down(t.canvas, 3, { clientX: 100, clientY: 100 });
    t.canvas.dispatch('pointermove', { pointerId: 3, clientX: 110, clientY: 105 });
    t.canvas.dispatch('pointermove', { pointerId: 2, clientX: 500, clientY: 500 });
    expect(t.controls.read()).toEqual({ ...IDLE, steerLeft: true, throttle: true });
    expect(t.callbacks.onLook).toHaveBeenCalledTimes(1);
    const [dYaw, dPitch] = t.callbacks.onLook.mock.calls[0];
    expect(dYaw).toBeLessThan(0);
    expect(dPitch).toBeGreaterThan(0);
    up(t.btn('steerLeft'), 1);
    expect(t.controls.read()).toEqual({ ...IDLE, throttle: true });
  });

  it('keeps a pedal held while another finger on it lifts', () => {
    const t = setup();
    down(t.btn('throttle'), 1);
    down(t.btn('throttle'), 2);
    up(t.btn('throttle'), 1);
    expect(t.controls.read().throttle).toBe(true);
    up(t.btn('throttle'), 2);
    expect(t.controls.read().throttle).toBe(false);
  });

  it.each(['pointercancel', 'lostpointercapture'])('releases on %s', (type) => {
    const t = setup();
    down(t.btn('brake'), 4);
    up(t.btn('brake'), 4, type);
    expect(t.controls.read()).toEqual(IDLE);
    expect(t.btn('brake').classList.contains('is-pressed')).toBe(false);
  });

  it('releases everything on blur, hidden tab, clear() and setVisible(false)', () => {
    const t = setup();
    const releases = [
      () => t.win.dispatch('blur'),
      () => {
        t.doc.hidden = true;
        t.doc.dispatch('visibilitychange');
      },
      () => t.controls.clear(),
      () => t.controls.setVisible(false),
    ];
    for (const release of releases) {
      t.controls.setVisible(true);
      down(t.btn('throttle'), 1);
      down(t.canvas, 2);
      release();
      expect(t.controls.read()).toEqual(IDLE);
      t.canvas.dispatch('pointermove', { pointerId: 2, clientX: 40, clientY: 0 });
    }
    expect(t.callbacks.onLook).not.toHaveBeenCalled();
  });

  it('lets a steering thumb slide to the other direction', () => {
    const t = setup();
    t.btn('steerRight').rect = { left: 80, right: 140, top: 0, bottom: 60 };
    down(t.btn('steerLeft'), 1);
    t.btn('steerLeft').dispatch('pointermove', { pointerId: 1, clientX: 100, clientY: 30 });
    expect(t.controls.read()).toEqual({ ...IDLE, steerRight: true });
  });

  it('fires action buttons for a secondary finger, and not after cancel', () => {
    const t = setup();
    down(t.btn('throttle'), 1);
    for (const name of ['switch', 'reset', 'camera', 'travel', 'pause']) {
      down(t.btn(name), 2);
      up(t.btn(name), 2);
      // Chromium can dispatch a second touch click with detail 0 after pointerup.
      t.btn(name).dispatch('click', { detail: 0, pointerType: 'touch' });
      t.btn(name).dispatch('click', { detail: 0, sourceCapabilities: { firesTouchEvents: true } });
      t.btn(name).dispatch('click', { detail: 0, pointerId: 2 });
    }
    down(t.btn('reset'), 3);
    up(t.btn('reset'), 3, 'pointercancel');
    const { onLook: _, ...actions } = t.callbacks;
    for (const fn of Object.values(actions)) expect(fn).toHaveBeenCalledTimes(1);
    t.btn('reset').dispatch('click', { detail: 0, pointerType: '', pointerId: -1 });
    t.btn('reset').dispatch('click', { detail: 1 });
    expect(t.callbacks.onReset).toHaveBeenCalledTimes(2);
    expect(t.controls.read().throttle).toBe(true);
  });

  it('OR-merges with the keyboard state', () => {
    const t = setup();
    down(t.btn('steerRight'), 1);
    const keyboard = { ...IDLE, throttle: true, handbrake: true };
    expect(mergeControls(keyboard, t.controls.read())).toEqual({ ...keyboard, steerRight: true });
  });

  it('ignores mouse drag on the canvas, which the camera controller owns', () => {
    const t = setup();
    down(t.canvas, 1, { pointerType: 'mouse' });
    t.canvas.dispatch('pointermove', { pointerId: 1, clientX: 40, clientY: 0 });
    expect(t.callbacks.onLook).not.toHaveBeenCalled();
  });

  it('uses words/icons instead of keyboard letters E and R on touch buttons and CAR in touch prompt', () => {
    const t = setup();
    expect(t.btn('switch').textContent).toBe('CAR');
    expect(t.btn('reset').textContent).toBe('RESET');
    expect(t.btn('switch').textContent).not.toBe('E');
    expect(t.btn('reset').textContent).not.toBe('R');
    expect(formatInteractPrompt('[E] 노을 쿠페 탑승', true)).toBe('[CAR] 노을 쿠페 탑승');
    expect(formatInteractPrompt('[E] 노을 쿠페 탑승', false)).toBe('[E] 노을 쿠페 탑승');
    t.controls.dispose();
  });

  it('shows for coarse pointers or ?touch=1 and disposes cleanly', () => {
    const t = setup(false);
    const root = t.host.children[0];
    expect(root.hidden).toBe(true);
    t.win.location.search = '?touch=1';
    expect(shouldShowTouchControls(t.win as any)).toBe(true);
    t.controls.setVisible(true);
    expect(t.doc.documentElement.classList.contains('has-touch-controls')).toBe(true);
    expect(t.canvas.style.touchAction).toBe('none');
    t.controls.dispose();
    expect(t.host.children).toHaveLength(0);
    expect(t.canvas.entries).toHaveLength(0);
    expect(t.win.entries).toHaveLength(0);
    expect(t.doc.entries).toHaveLength(0);
    expect(t.canvas.style.touchAction).toBe('');
    expect(t.doc.documentElement.classList.contains('has-touch-controls')).toBe(false);
  });
});
