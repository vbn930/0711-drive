import { describe, expect, it, vi } from 'vitest';
import {
  createOrientationGuard,
  isTouchOnlyDevice,
  isTouchPortrait,
} from '../../src/ui/orientationGuard.ts';
import { createFakeDom } from './fakeDom.ts';

describe('orientation guard (landscape-only touch phones)', () => {
  it('detects portrait only on touch phones without a mouse', () => {
    const dom = createFakeDom();
    // Narrow desktop window: not blocked.
    dom.win.coarse = false;
    dom.win.anyFine = true;
    dom.win.innerWidth = 390;
    dom.win.innerHeight = 844;
    expect(isTouchOnlyDevice(dom.win as any)).toBe(false);
    expect(isTouchPortrait(dom.win as any)).toBe(false);

    // Tablet with mouse attached (coarse + any-pointer: fine): not blocked.
    dom.win.coarse = true;
    dom.win.anyFine = true;
    expect(isTouchOnlyDevice(dom.win as any)).toBe(false);
    expect(isTouchPortrait(dom.win as any)).toBe(false);

    // Touch phone without mouse in portrait: blocked.
    dom.win.coarse = true;
    dom.win.anyFine = false;
    expect(isTouchOnlyDevice(dom.win as any)).toBe(true);
    expect(isTouchPortrait(dom.win as any)).toBe(true);

    // Touch phone in landscape: not blocked.
    dom.win.innerWidth = 844;
    dom.win.innerHeight = 390;
    expect(isTouchPortrait(dom.win as any)).toBe(false);

    // ?touch=1 forces touch phone mode even with fine pointer; ?touch=0 disables it.
    dom.win.anyFine = true;
    dom.win.innerWidth = 390;
    dom.win.innerHeight = 844;
    dom.win.location.search = '?touch=1';
    expect(isTouchPortrait(dom.win as any)).toBe(true);
    dom.win.location.search = '?touch=0';
    expect(isTouchPortrait(dom.win as any)).toBe(false);
  });

  it('continues loading when turning to landscape before start, and pauses on return after start', () => {
    const dom = createFakeDom();
    dom.win.coarse = true;
    dom.win.anyFine = false;
    dom.win.innerWidth = 390;
    dom.win.innerHeight = 844;

    const onEnterPortrait = vi.fn();
    const onExitPortrait = vi.fn();
    const guard = createOrientationGuard(dom.hostEl, { onEnterPortrait, onExitPortrait });

    expect(guard.isBlocked).toBe(true);
    expect(onEnterPortrait).toHaveBeenCalledWith({ started: false });
    const overlay = dom.host.children[0];
    expect(overlay.classList.contains('hidden')).toBe(false);
    expect(overlay.find((el) => el.id === 'rotate-title').textContent).toBe('Turn your phone sideways');
    const koSub = overlay.find((el) => el.classList.contains('rotate-sub-ko'));
    expect(koSub.attributes.lang).toBe('ko');
    expect(koSub.textContent).toBe('휴대폰을 가로로 돌려주세요.');

    // Rotate to landscape before driving has started -> started is false (no pause card).
    dom.win.innerWidth = 844;
    dom.win.innerHeight = 390;
    dom.win.dispatch('resize');
    expect(guard.isBlocked).toBe(false);
    expect(overlay.classList.contains('hidden')).toBe(true);
    expect(onExitPortrait).toHaveBeenLastCalledWith({ started: false });

    // Game starts playing in landscape, then player turns to portrait.
    guard.markStarted();
    dom.win.innerWidth = 390;
    dom.win.innerHeight = 844;
    dom.win.dispatch('resize');
    expect(guard.isBlocked).toBe(true);
    expect(onEnterPortrait).toHaveBeenLastCalledWith({ started: true });

    // Turning back to landscape reports started: true so the pause card opens.
    dom.win.innerWidth = 844;
    dom.win.innerHeight = 390;
    dom.win.dispatch('orientationchange');
    expect(guard.isBlocked).toBe(false);
    expect(onExitPortrait).toHaveBeenLastCalledWith({ started: true });

    guard.dispose();
    expect(dom.host.children).toHaveLength(0);
    expect(dom.win.entries).toHaveLength(0);
  });
});
