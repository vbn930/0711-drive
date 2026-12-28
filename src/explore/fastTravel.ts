import './explore.css';
import type { CreateFastTravelMenu, FastTravelId, FastTravelPoint } from '../contracts/app.ts';

export const FAST_TRAVEL_MAX_RADIUS_M = 25;

/** Seeds from docs/v0.2-plan.md; the ClearPoseFinder result is the actual arrival pose. */
export const FAST_TRAVEL_POINTS: readonly FastTravelPoint[] = [
  { id: 'sbahn', label: 'S-Bahn Universität', district: 'sbahn', seed: { x: -185, z: -45, heading: 0 } },
  { id: 'nwz', label: 'NWZ I / II', district: 'universitaetsstrasse', seed: { x: -296, z: -116, heading: -1.45 } },
  { id: 'informatik', label: 'Informatik (U38)', district: 'informatik', seed: { x: -119, z: -137, heading: -1.57 } },
  { id: 'mensa', label: 'Mensa', district: 'mensa', seed: { x: -447, z: -245, heading: 2.51 } },
  { id: 'bibliothek', label: 'Universitätsbibliothek', district: 'universitaetsstrasse', seed: { x: -285, z: -188, heading: 0 } },
  { id: 'allmandring', label: 'Allmandring', district: 'allmandring', seed: { x: -600.1, z: -74.3, heading: -1.53 } },
  { id: 'guesthouse', label: 'Campus Guesthouse', district: 'universitaetsstrasse', seed: { x: 9, z: -260, heading: 0.07 } },
  { id: 'underpass', label: 'Pfaffenwaldring 45 underpass', district: 'mensa', seed: { x: -454.4, z: -231.5, heading: 3.08 } },
];

export interface ExploreFastTravelMenu {
  open(): void;
  close(): void;
  travel(id: FastTravelId): Promise<boolean>;
  dispose(): void;
  readonly isOpen: boolean;
  /** Disable the T shortcut while another modal is open. */
  setInputEnabled(enabled: boolean): void;
}

export const createFastTravelMenu: CreateFastTravelMenu = (host, points, deps, onOpenChange): ExploreFastTravelMenu => {
  const doc = host.ownerDocument;
  const win = doc.defaultView!;
  const abort = new AbortController();
  const { signal } = abort;
  let isOpen = false;
  let inputEnabled = true;
  let busy = false;
  /** Bumped on close/dispose so a travel still loading is abandoned. */
  let generation = 0;
  let restoreFocus: HTMLElement | null = null;

  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = '') => {
    const node = doc.createElement(tag);
    node.className = className;
    node.textContent = text;
    return node;
  };

  const overlay = el('div', 'fast-travel-overlay');
  overlay.hidden = true;
  const panel = el('div', 'fast-travel-panel');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');
  panel.setAttribute('aria-label', 'Fast travel');
  const list = el('div', 'fast-travel-list');
  const status = el('div', 'fast-travel-status');
  status.setAttribute('role', 'status');
  const closeButton = el('button', 'fast-travel-close', 'Close');
  closeButton.type = 'button';

  // A tap that opened the panel may still produce a click under the finger; only accept
  // clicks that started inside the panel, or keyboard activation (detail 0).
  let armed: HTMLElement | null = null;
  const onActivate = (button: HTMLElement, action: () => void) => {
    button.addEventListener('pointerdown', () => (armed = button), { signal });
    button.addEventListener(
      'click',
      (e) => {
        const valid = (e as MouseEvent).detail === 0 || armed === button;
        armed = null;
        if (valid) action();
      },
      { signal },
    );
  };

  const buttons = points.map((point, index) => {
    const button = el('button', 'fast-travel-item', `${index + 1}. ${point.label}`);
    button.type = 'button';
    button.dataset.id = point.id;
    onActivate(button, () => void travel(point.id));
    list.append(button);
    return button;
  });
  onActivate(closeButton, () => close());
  panel.append(el('h2', 'fast-travel-title', 'Fast travel'), list, status, closeButton);
  overlay.append(panel);
  host.append(overlay);

  function open(): void {
    if (isOpen) return;
    isOpen = true;
    armed = null;
    status.textContent = '';
    restoreFocus = doc.activeElement as HTMLElement | null;
    overlay.hidden = false;
    onOpenChange(true);
    buttons[0]?.focus();
  }

  function close(): void {
    if (!isOpen) return;
    isOpen = false;
    generation++;
    busy = false;
    overlay.hidden = true;
    restoreFocus?.focus?.();
    restoreFocus = null;
    onOpenChange(false);
  }

  async function travel(id: FastTravelId): Promise<boolean> {
    const point = points.find((p) => p.id === id);
    if (!point || busy) return false;
    const mine = generation;
    busy = true;
    const fail = () => {
      status.textContent = `${point.label} is not reachable right now.`;
      return false;
    };
    try {
      const pose = deps.find(point.seed, deps.activeHalfLength(), FAST_TRAVEL_MAX_RADIUS_M);
      if (!pose) return fail();
      status.textContent = `Travelling to ${point.label}…`;
      await deps.ensureLoaded(pose.x, pose.z);
      if (mine !== generation) return false;
      deps.place(pose);
      close();
      return true;
    } catch {
      return mine === generation ? fail() : false;
    } finally {
      if (mine === generation) busy = false;
    }
  }

  // Capture phase, so an open panel keeps Escape, T, C, E, R and driving keys from the game.
  win.addEventListener(
    'keydown',
    (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (!isOpen) {
        if (inputEnabled && e.code === 'KeyT' && !e.repeat) {
          e.preventDefault();
          e.stopImmediatePropagation();
          open();
        }
        return;
      }
      e.stopImmediatePropagation();
      const focusables = [...buttons, closeButton];
      const at = focusables.indexOf(doc.activeElement as HTMLButtonElement);
      const step =
        e.code === 'ArrowDown' || (e.code === 'Tab' && !e.shiftKey)
          ? 1
          : e.code === 'ArrowUp' || (e.code === 'Tab' && e.shiftKey)
            ? -1
            : 0;
      if (step !== 0) {
        e.preventDefault();
        focusables[(Math.max(at, 0) + step + focusables.length) % focusables.length].focus();
      } else if (e.code === 'Escape' || (e.code === 'KeyT' && !e.repeat)) {
        e.preventDefault();
        close();
      } else {
        const digit = /^(?:Digit|Numpad)([1-9])$/.exec(e.code);
        const point = digit ? points[Number(digit[1]) - 1] : undefined;
        if (point && !e.repeat) {
          e.preventDefault();
          void travel(point.id);
        }
      }
    },
    { capture: true, signal },
  );

  return {
    open,
    close,
    travel,
    get isOpen() {
      return isOpen;
    },
    setInputEnabled(enabled) {
      inputEnabled = enabled;
    },
    dispose() {
      close();
      generation++;
      abort.abort();
      overlay.remove();
    },
  };
};
