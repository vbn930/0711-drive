export interface ControlState {
  throttle: boolean;
  brake: boolean;
  steerLeft: boolean;
  steerRight: boolean;
  handbrake: boolean;
}

export interface InputCallbacks {
  onReset: () => void;
  onTogglePause: () => void;
  onInteract?: () => void;
}

const DRIVING_CODES = new Set([
  'KeyW',
  'ArrowUp',
  'KeyS',
  'ArrowDown',
  'KeyA',
  'ArrowLeft',
  'KeyD',
  'ArrowRight',
  'Space',
]);

const SCROLL_PREVENT_CODES = new Set([
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Space',
]);

export class KeyboardInputManager {
  private readonly activeKeys = new Set<string>();
  private readonly suppressedKeys = new Set<string>();
  private readonly callbacks: InputCallbacks;
  private isPausedOrModalOpen = () => false;

  constructor(callbacks: InputCallbacks, isPausedOrModalOpen?: () => boolean) {
    this.callbacks = callbacks;
    if (isPausedOrModalOpen) this.isPausedOrModalOpen = isPausedOrModalOpen;
  }

  attach(target: Window = window): () => void {
    const onKeyDown = (e: KeyboardEvent) => this.handleKeyDown(e);
    const onKeyUp = (e: KeyboardEvent) => this.handleKeyUp(e);
    const onBlur = () => this.clearAndRequireFreshPress();

    target.addEventListener('keydown', onKeyDown, { passive: false });
    target.addEventListener('keyup', onKeyUp);
    target.addEventListener('blur', onBlur);

    return () => {
      target.removeEventListener('keydown', onKeyDown);
      target.removeEventListener('keyup', onKeyUp);
      target.removeEventListener('blur', onBlur);
    };
  }

  handleKeyDown(e: Pick<KeyboardEvent, 'code' | 'repeat' | 'preventDefault' | 'target'>): void {
    const code = e.code;

    if (code === 'Escape') {
      if (!e.repeat) {
        e.preventDefault?.();
        this.callbacks.onTogglePause();
      }
      return;
    }

    // Preserve normal keyboard navigation when a menu/modal is open
    if (this.isPausedOrModalOpen()) {
      return;
    }

    if (SCROLL_PREVENT_CODES.has(code)) {
      e.preventDefault?.();
    }

    if (code === 'KeyR') {
      if (!e.repeat) {
        this.clearAndRequireFreshPress();
        this.callbacks.onReset();
      }
      return;
    }

    if (code === 'KeyE') {
      if (!e.repeat) {
        this.callbacks.onInteract?.();
      }
      return;
    }

    if (!DRIVING_CODES.has(code)) return;

    // Never activate a cleared/inactive driving key via OS auto-repeat (e.g. after blur/focus-loss)
    if (e.repeat && !this.activeKeys.has(code)) {
      return;
    }

    // Ignore keys that were held during reset/blur/pause until physically released and pressed again
    if (this.suppressedKeys.has(code)) {
      return;
    }

    this.activeKeys.add(code);
  }

  handleKeyUp(e: Pick<KeyboardEvent, 'code'>): void {
    const code = e.code;
    this.activeKeys.delete(code);
    this.suppressedKeys.delete(code);
  }

  /**
   * Clears all active driving inputs and latches any currently held keys so they require
   * a physical keyup + fresh keydown before taking effect again.
   */
  clearAndRequireFreshPress(): void {
    for (const code of this.activeKeys) {
      this.suppressedKeys.add(code);
    }
    this.activeKeys.clear();
  }

  /**
   * Clears active keys without suppressing (used when focus was lost and OS keyup may not arrive).
   * Actually, suppressing active keys is safe because if a key was released outside the window,
   * we should clear both on blur so a fresh press inside the window works immediately!
   */
  clearAllOnFocusLoss(): void {
    this.activeKeys.clear();
    this.suppressedKeys.clear();
  }

  getControlState(): ControlState {
    return {
      throttle: this.activeKeys.has('KeyW') || this.activeKeys.has('ArrowUp'),
      brake: this.activeKeys.has('KeyS') || this.activeKeys.has('ArrowDown'),
      steerLeft: this.activeKeys.has('KeyA') || this.activeKeys.has('ArrowLeft'),
      steerRight: this.activeKeys.has('KeyD') || this.activeKeys.has('ArrowRight'),
      handbrake: this.activeKeys.has('Space'),
    };
  }
}
