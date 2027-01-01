import './explore.css';
import { isNonPointerActivation } from '../ui/pointerActivation.ts';
import type { CreateFastTravelMenu, FastTravelId, FastTravelPoint } from '../contracts/app.ts';

export const FAST_TRAVEL_MAX_RADIUS_M = 25;
export const FAST_TRAVEL_SHORTCUT_COUNT = 9;

export interface FastTravelGroupDef {
  readonly id: string;
  readonly title: string;
  readonly ids: readonly FastTravelId[];
}

export const FAST_TRAVEL_GROUPS: readonly FastTravelGroupDef[] = [
  { id: 'core', title: 'Core Campus', ids: ['sbahn', 'nwz', 'informatik', 'mensa', 'bibliothek'] },
  { id: 'residences', title: 'Residences & Ring', ids: ['allmandring', 'guesthouse', 'underpass', 'allmandring_west'] },
  { id: 'institutes', title: 'Institutes & Forest', ids: ['fraunhofer', 'hlrs', 'dlr_mpa', 'iswa', 'pfaffenwald'] },
];

/**
 * 14 fast-travel seeds (8 v0.2 + 6 v0.3 from docs/v0.3-plan.md §5.1).
 * The ClearPoseFinder result is the actual arrival pose.
 */
export const FAST_TRAVEL_POINTS: readonly FastTravelPoint[] = [
  { id: 'sbahn', label: 'S-Bahn Universität', district: 'sbahn', seed: { x: -185, z: -45, heading: 0 } },
  { id: 'nwz', label: 'NWZ I / II', district: 'nwz', seed: { x: -296, z: -116, heading: -1.45 } },
  { id: 'informatik', label: 'Informatik (U38)', district: 'informatik', seed: { x: -119, z: -137, heading: -1.57 } },
  { id: 'mensa', label: 'Mensa', district: 'mensa', seed: { x: -447, z: -245, heading: 2.51 } },
  { id: 'bibliothek', label: 'Universitätsbibliothek', district: 'bibliothek', seed: { x: -285, z: -188, heading: 0 } },
  { id: 'allmandring', label: 'Allmandring', district: 'allmandring', seed: { x: -600.1, z: -74.3, heading: -1.53 } },
  { id: 'guesthouse', label: 'Campus Guesthouse', district: 'guesthouse', seed: { x: 9, z: -260, heading: 0.07 } },
  { id: 'underpass', label: 'Pfaffenwaldring 45 underpass', district: 'mensa', seed: { x: -454.4, z: -231.5, heading: 3.08 } },
  { id: 'allmandring_west', label: 'Allmandring IV & Sportzentrum', district: 'sportzentrum', seed: { x: -1088.5, z: 256.1, heading: 1.78 } },
  { id: 'fraunhofer', label: 'Fraunhofer / Nobelstraße', district: 'fraunhofer', seed: { x: -667, z: 413, heading: -1.3 } },
  { id: 'hlrs', label: 'HLRS', district: 'hlrs', seed: { x: -896, z: 542, heading: 2.28 } },
  { id: 'dlr_mpa', label: 'DLR & MPA', district: 'dlr_mpa', seed: { x: -426, z: -543, heading: 0 } },
  { id: 'iswa', label: 'ISWA / Bandtäle', district: 'iswa_bandtaele', seed: { x: -1445, z: -835, heading: -2.5 } },
  { id: 'pfaffenwald', label: 'Pfaffenwald Forest Trail', district: 'campuswald', seed: { x: -545.6, z: -858.2, heading: 3.0 } },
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
  let tripAbort: AbortController | null = null;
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
  const header = el('div', 'fast-travel-header');
  const title = el('h2', 'fast-travel-title', 'Fast travel');
  const closeButton = el('button', 'fast-travel-close', 'Close');
  closeButton.type = 'button';
  header.append(title, closeButton);

  const groupsHost = el('div', 'fast-travel-groups');
  const status = el('div', 'fast-travel-status');
  status.setAttribute('role', 'status');

  // A tap that opened the panel may still produce a click under the finger; only accept
  // clicks that started inside the panel, or keyboard activation (detail 0).
  let armed: HTMLElement | null = null;
  const onActivate = (button: HTMLElement, action: () => void) => {
    button.addEventListener('pointerdown', () => (armed = button), { signal });
    button.addEventListener('pointercancel', () => { if (armed === button) armed = null; }, { signal });
    button.addEventListener(
      'click',
      (e) => {
        const valid = isOpen && (isNonPointerActivation(e as MouseEvent) || armed === button);
        armed = null;
        if (valid) action();
      },
      { signal },
    );
  };

  const shortcutIndex = new Map<FastTravelId, number>();
  points.slice(0, FAST_TRAVEL_SHORTCUT_COUNT).forEach((p, idx) => shortcutIndex.set(p.id, idx + 1));

  const assigned = new Set<FastTravelId>();
  const grouped: { id: string; title: string; items: FastTravelPoint[] }[] = [];
  for (const def of FAST_TRAVEL_GROUPS) {
    const items = def.ids
      .map((id) => points.find((p) => p.id === id))
      .filter((p): p is FastTravelPoint => p !== undefined);
    if (items.length) {
      items.forEach((p) => assigned.add(p.id));
      grouped.push({ id: def.id, title: def.title, items });
    }
  }
  const rest = points.filter((p) => !assigned.has(p.id));
  if (rest.length) grouped.push({ id: 'other', title: 'Other', items: rest });

  const buttons: HTMLButtonElement[] = [];
  for (const group of grouped) {
    const section = el('section', 'fast-travel-group');
    section.dataset.group = group.id;
    const heading = el('h3', 'fast-travel-group-title', group.title);
    const list = el('div', 'fast-travel-list');
    for (const point of group.items) {
      const key = shortcutIndex.get(point.id);
      const label = key !== undefined ? `${key}. ${point.label}` : point.label;
      const button = el('button', 'fast-travel-item', label);
      button.type = 'button';
      button.dataset.id = point.id;
      if (key !== undefined) button.dataset.shortcut = String(key);
      onActivate(button, () => void travel(point.id));
      list.append(button);
      buttons.push(button);
    }
    section.append(heading, list);
    groupsHost.append(section);
  }

  onActivate(closeButton, () => close());
  panel.append(header, groupsHost, status);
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
    tripAbort?.abort();
    tripAbort = null;
    busy = false;
    delete overlay.dataset.travelling;
    overlay.hidden = true;
    restoreFocus?.focus?.();
    restoreFocus = null;
    onOpenChange(false);
  }

  async function travel(id: FastTravelId): Promise<boolean> {
    const point = points.find((p) => p.id === id);
    if (!point || busy) return false;
    if (!isOpen) open();
    const mine = generation;
    const trip = new AbortController();
    tripAbort = trip;
    busy = true;
    overlay.dataset.travelling = 'true';
    const fail = () => {
      status.textContent = `${point.label} is not reachable right now.`;
      return false;
    };
    try {
      let pose = deps.find(point.seed, deps.activeHalfLength(), FAST_TRAVEL_MAX_RADIUS_M);
      if (!pose) return fail();
      status.textContent = `Travelling to ${point.label}…`;
      // After replacement building colliders appear, the clear pose can move.
      // Even a small move can change the set of chunks in the near radius,
      // so prepare the actual rechecked arrival rather than assuming a margin.
      for (let attempt=0;attempt<4;attempt++) {
        await deps.ensureLoaded(pose.x, pose.z, trip.signal);
        if (mine !== generation || trip.signal.aborted) return false;
        const arrival = deps.find(point.seed, deps.activeHalfLength(), FAST_TRAVEL_MAX_RADIUS_M);
        if (!arrival) return fail();
        if (arrival.x === pose.x && arrival.z === pose.z) {
          deps.place(arrival);
          close();
          return true;
        }
        pose = arrival;
      }
      return fail();
    } catch {
      return mine === generation ? fail() : false;
    } finally {
      if (tripAbort === trip) tripAbort = null;
      if (mine === generation) { busy = false; delete overlay.dataset.travelling; }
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
        const next = focusables[(Math.max(at, 0) + step + focusables.length) % focusables.length];
        next.focus();
        next.scrollIntoView?.({ block: 'nearest' });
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
