import './explore.css';

export const EDGE_NOTICE_MS = 2_000;
export const EDGE_NOTICE_COOLDOWN_MS = 6_000;
export const EDGE_NOTICE_TEXT = 'Campus boundary';

export function isBoundaryBarrier(barrierId: string | null | undefined): boolean {
  return barrierId === 'perimeter' || (typeof barrierId === 'string' && barrierId.startsWith('prop:edge-barrier:'));
}

export interface EdgeNotice {
  /** Call with state.lastBarrierId and current timestamp in ms; returns true when shown. */
  update(barrierId: string | null | undefined, timeMs: number): boolean;
  /** Directly show the boundary notice if the 6 s cooldown has elapsed. */
  trigger(timeMs: number): boolean;
  readonly isVisible: boolean;
  dispose(): void;
}

/**
 * Subtle, non-blocking bottom toast shown when the car hits the campus perimeter,
 * rate-limited by a 6 s cooldown.
 */
export function createEdgeNotice(host: HTMLElement, text = EDGE_NOTICE_TEXT): EdgeNotice {
  const doc = host.ownerDocument;
  const root = doc.createElement('div');
  root.className = 'edge-notice';
  root.setAttribute('role', 'status');
  root.setAttribute('aria-live', 'polite');
  root.textContent = text;
  host.append(root);

  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastShownAt: number | null = null;
  let visible = false;
  let disposed = false;

  function trigger(timeMs: number): boolean {
    if (disposed) return false;
    if (lastShownAt !== null && timeMs - lastShownAt < EDGE_NOTICE_COOLDOWN_MS) return false;
    lastShownAt = timeMs;
    visible = true;
    root.classList.add('is-visible');
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      visible = false;
      root.classList.remove('is-visible');
      timer = null;
    }, EDGE_NOTICE_MS);
    return true;
  }

  return {
    get isVisible() {
      return visible;
    },
    trigger,
    update(barrierId, timeMs) {
      return isBoundaryBarrier(barrierId) ? trigger(timeMs) : false;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      visible = false;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      root.remove();
    },
  };
}
