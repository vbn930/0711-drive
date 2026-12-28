import './touch.css';
import { isNonPointerActivation } from '../pointerActivation.ts';
import type { CreateTouchControls, TouchControls } from '../../contracts/app.ts';
import type { ControlState } from '../../sim/input.ts';

export const TOUCH_LOOK = { yawPerPx: 0.006, pitchPerPx: 0.004 } as const;

type Held = 'steerLeft' | 'steerRight' | 'throttle' | 'brake';

/** True for coarse pointers; `?touch=1` / `?touch=0` overrides. */
export function shouldShowTouchControls(win: Pick<Window, 'matchMedia' | 'location'>): boolean {
  const forced = new URLSearchParams(win.location?.search ?? '').get('touch');
  if (forced === '1') return true;
  if (forced === '0') return false;
  return win.matchMedia?.('(pointer: coarse)').matches === true;
}

export const createTouchControls: CreateTouchControls = (host, canvas, callbacks): TouchControls => {
  const doc = host.ownerDocument;
  const win = doc.defaultView!;
  const abort = new AbortController();
  const { signal } = abort;
  /** pointerId -> the pedal or steer button that pointer holds. */
  const held = new Map<number, Held>();
  const heldButtons = new Map<Held, HTMLElement>();
  /** pointerId -> action button pressed but not yet released. */
  const taps = new Map<number, HTMLElement>();
  let lookPointer: { id: number; x: number; y: number } | null = null;
  let visible = false;

  const root = doc.createElement('div');
  root.className = 'touch-controls';

  const group = (className: string) => {
    const node = doc.createElement('div');
    node.className = `touch-group ${className}`;
    root.append(node);
    return node;
  };
  const button = (parent: HTMLElement, name: string, text: string, label: string) => {
    const node = doc.createElement('button');
    node.type = 'button';
    node.className = 'touch-btn';
    node.dataset.control = name;
    node.textContent = text;
    node.setAttribute('aria-label', label);
    node.addEventListener('contextmenu', (e) => e.preventDefault(), { signal });
    parent.append(node);
    return node;
  };

  const paint = () => {
    const active = new Set(held.values());
    heldButtons.forEach((node, name) => node.classList.toggle('is-pressed', active.has(name)));
  };

  const contains = (node: HTMLElement, e: PointerEvent) => {
    const r = node.getBoundingClientRect();
    return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
  };

  const holdButton = (parent: HTMLElement, name: Held, text: string, label: string) => {
    const node = button(parent, name, text, label);
    heldButtons.set(name, node);
    const release = (e: PointerEvent) => {
      if (held.delete(e.pointerId)) paint();
    };
    node.addEventListener(
      'pointerdown',
      (e: PointerEvent) => {
        e.preventDefault();
        node.setPointerCapture?.(e.pointerId);
        held.set(e.pointerId, name);
        paint();
      },
      { signal },
    );
    // A thumb can slide between the two steer buttons; capture stays on the first one.
    if (name === 'steerLeft' || name === 'steerRight') {
      node.addEventListener(
        'pointermove',
        (e: PointerEvent) => {
          if (!held.has(e.pointerId)) return;
          for (const other of ['steerLeft', 'steerRight'] as const) {
            if (held.get(e.pointerId) !== other && contains(heldButtons.get(other)!, e)) {
              held.set(e.pointerId, other);
              paint();
            }
          }
        },
        { signal },
      );
    }
    node.addEventListener('pointerup', release, { signal });
    node.addEventListener('pointercancel', release, { signal });
    node.addEventListener('lostpointercapture', release, { signal });
  };

  // Action buttons use pointer events: a second finger never produces a synthetic click.
  const tapButton = (parent: HTMLElement, name: string, text: string, label: string, action: () => void) => {
    const node = button(parent, name, text, label);
    const cancel = (e: PointerEvent) => {
      if (taps.delete(e.pointerId)) node.classList.remove('is-pressed');
    };
    node.addEventListener(
      'pointerdown',
      (e: PointerEvent) => {
        e.preventDefault();
        node.setPointerCapture?.(e.pointerId);
        taps.set(e.pointerId, node);
        node.classList.add('is-pressed');
      },
      { signal },
    );
    node.addEventListener(
      'pointerup',
      (e: PointerEvent) => {
        if (taps.get(e.pointerId) !== node) return;
        cancel(e);
        if (contains(node, e)) action();
      },
      { signal },
    );
    node.addEventListener('pointercancel', cancel, { signal });
    node.addEventListener('lostpointercapture', cancel, { signal });
    // Keyboard and switch access.
    node.addEventListener('click', (e) => isNonPointerActivation(e as MouseEvent) && action(), { signal });
  };

  const steer = group('touch-steer');
  holdButton(steer, 'steerLeft', '◀', 'Steer left');
  holdButton(steer, 'steerRight', '▶', 'Steer right');
  const pedals = group('touch-pedals');
  holdButton(pedals, 'brake', 'BRAKE', 'Brake and reverse');
  holdButton(pedals, 'throttle', 'GAS', 'Accelerate');
  const actions = group('touch-actions');
  tapButton(actions, 'switch', 'CAR', 'Switch car', () => callbacks.onSwitchCar());
  tapButton(actions, 'reset', 'RESET', 'Recover car', () => callbacks.onReset());
  tapButton(actions, 'camera', 'CAM', 'Toggle camera', () => callbacks.onToggleCamera());
  tapButton(actions, 'travel', 'MAP', 'Fast travel', () => callbacks.onFastTravel());
  tapButton(actions, 'pause', 'II', 'Pause', () => callbacks.onPause());
  host.append(root);

  const clear = () => {
    held.clear();
    taps.forEach((node) => node.classList.remove('is-pressed'));
    taps.clear();
    lookPointer = null;
    paint();
  };

  // Free look: one finger dragging on the 3D view.
  const previousTouchAction = canvas.style.touchAction;
  canvas.style.touchAction = 'none';
  canvas.addEventListener(
    'pointerdown',
    (e: PointerEvent) => {
      if (!visible || lookPointer || e.pointerType === 'mouse') return;
      e.preventDefault();
      canvas.setPointerCapture?.(e.pointerId);
      lookPointer = { id: e.pointerId, x: e.clientX, y: e.clientY };
    },
    { signal },
  );
  canvas.addEventListener(
    'pointermove',
    (e: PointerEvent) => {
      if (!lookPointer || e.pointerId !== lookPointer.id) return;
      const dx = e.clientX - lookPointer.x;
      const dy = e.clientY - lookPointer.y;
      lookPointer.x = e.clientX;
      lookPointer.y = e.clientY;
      callbacks.onLook(-dx * TOUCH_LOOK.yawPerPx, dy * TOUCH_LOOK.pitchPerPx);
    },
    { signal },
  );
  const endLook = (e: PointerEvent) => {
    if (lookPointer?.id === e.pointerId) lookPointer = null;
  };
  canvas.addEventListener('pointerup', endLook, { signal });
  canvas.addEventListener('pointercancel', endLook, { signal });
  canvas.addEventListener('lostpointercapture', endLook, { signal });

  win.addEventListener('blur', clear, { signal });
  doc.addEventListener('visibilitychange', () => doc.hidden && clear(), { signal });

  const setVisible = (next: boolean) => {
    visible = next;
    root.hidden = !next;
    doc.documentElement.classList.toggle('has-touch-controls', next);
    if (!next) clear();
  };
  setVisible(shouldShowTouchControls(win));

  return {
    read(): ControlState {
      const active = new Set(held.values());
      return {
        throttle: active.has('throttle'),
        brake: active.has('brake'),
        steerLeft: active.has('steerLeft'),
        steerRight: active.has('steerRight'),
        handbrake: false,
      };
    },
    clear,
    setVisible,
    dispose() {
      setVisible(false);
      abort.abort();
      canvas.style.touchAction = previousTouchAction;
      root.remove();
    },
  };
};
