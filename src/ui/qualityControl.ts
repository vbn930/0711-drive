export type QualityMode = 'auto' | 'low' | 'medium' | 'high';

export interface QualityController {
  getMode(): QualityMode;
  setMode(mode: QualityMode): void;
  onChange(cb: (mode: QualityMode) => void): () => void;
}

export const QUALITY_MODES: readonly { mode: QualityMode; label: string }[] = [
  { mode: 'auto', label: 'Auto' },
  { mode: 'low', label: 'Low' },
  { mode: 'medium', label: 'Medium' },
  { mode: 'high', label: 'High' },
];

/**
 * Mounts the Auto / Low / Medium / High quality selector into `host` (e.g. `#pause-quality-slot`).
 * Integrator wiring in `src/main.ts`:
 *   this.disposers.push(mountQualityControl(document.getElementById('pause-quality-slot')!, quality).dispose);
 */
export function mountQualityControl(
  host: HTMLElement,
  controller: QualityController,
): { dispose(): void } {
  const doc = host.ownerDocument;
  const abort = new AbortController();
  const { signal } = abort;

  const root = doc.createElement('div');
  root.className = 'quality-control';

  const label = doc.createElement('span');
  label.className = 'quality-label';
  label.id = 'quality-control-label';
  label.textContent = 'Quality';

  const group = doc.createElement('div');
  group.className = 'quality-group';
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-labelledby', 'quality-control-label');

  const buttons = new Map<QualityMode, HTMLButtonElement>();

  for (const { mode, label: text } of QUALITY_MODES) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'quality-btn';
    btn.dataset.quality = mode;
    btn.textContent = text;
    btn.setAttribute('role', 'radio');
    btn.setAttribute('aria-checked', 'false');
    btn.addEventListener('click', () => controller.setMode(mode), { signal });
    group.append(btn);
    buttons.set(mode, btn);
  }

  root.append(label, group);
  host.append(root);

  const sync = (active: QualityMode) => {
    for (const [mode, btn] of buttons) {
      const selected = mode === active;
      btn.classList.toggle('is-active', selected);
      btn.setAttribute('aria-checked', selected ? 'true' : 'false');
    }
  };

  sync(controller.getMode());
  const unsubscribe = controller.onChange(sync);

  let disposed = false;
  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribe();
      abort.abort();
      root.remove();
    },
  };
}
