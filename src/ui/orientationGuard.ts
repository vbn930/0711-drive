import { shouldShowTouchControls } from './touch/touchControls.ts';

export interface OrientationGuardHandlers {
  /** Called when a touch phone enters portrait: pause simulation & audio, release held inputs. */
  onEnterPortrait: (info: { started: boolean }) => void;
  /** Called when a touch phone returns to landscape: show pause card if started, otherwise continue loading. */
  onExitPortrait: (info: { started: boolean }) => void;
}

export interface OrientationGuard {
  readonly isBlocked: boolean;
  /** Call once the game has rendered its first playable frame in landscape. */
  markStarted(): void;
  /** Attach simulation/HUD handlers once the game systems are wired. */
  setHandlers(handlers: OrientationGuardHandlers): void;
  /** Best-effort landscape orientation lock (ignored where unsupported, e.g. iOS Safari). */
  tryLockLandscape(): void;
  /** Re-evaluate orientation state (for tests or manual resize hooks). */
  refresh(): void;
  dispose(): void;
}

export type OrientationWindow = Pick<Window, 'matchMedia' | 'location' | 'innerWidth' | 'innerHeight' | 'addEventListener' | 'removeEventListener'> & {
  screen?: { orientation?: { lock?: (orientation: string) => Promise<void>; addEventListener?: (type: string, cb: () => void, opts?: AddEventListenerOptions) => void } };
};

/**
 * True only for touch-primary devices without a fine pointer (mouse), unless overridden
 * via `?touch=1` / `?touch=0`. Desktop windows and tablets with a mouse are never blocked.
 */
export function isTouchOnlyDevice(win: Pick<Window, 'matchMedia' | 'location'>): boolean {
  const forced = new URLSearchParams(win.location?.search ?? '').get('touch');
  if (forced === '1') return true;
  if (forced === '0') return false;
  if (!shouldShowTouchControls(win)) return false;
  // A tablet with a mouse or a touch laptop exposes a fine pointer; never block those.
  if (win.matchMedia?.('(any-pointer: fine)').matches === true) return false;
  return true;
}

/** True when a touch-only phone is held in portrait orientation. */
export function isTouchPortrait(win: Pick<Window, 'matchMedia' | 'location' | 'innerWidth' | 'innerHeight'>): boolean {
  if (!isTouchOnlyDevice(win)) return false;
  if (win.innerWidth > 0 && win.innerHeight > 0) {
    return win.innerHeight > win.innerWidth;
  }
  return win.matchMedia?.('(orientation: portrait)').matches === true;
}

function pauseActiveMedia(doc: Document): void {
  if (typeof doc.querySelectorAll !== 'function') return;
  for (const el of doc.querySelectorAll('audio, video')) {
    const media = el as HTMLMediaElement;
    if (!media.paused) media.pause();
  }
}

const ROTATE_ICON_SVG = `<svg class="rotate-icon" viewBox="0 0 64 64" width="64" height="64" aria-hidden="true" focusable="false">
  <rect x="18" y="8" width="28" height="48" rx="5" fill="none" stroke="currentColor" stroke-width="3.2"/>
  <circle cx="32" cy="49" r="2.2" fill="currentColor"/>
  <path d="M51 20a19 19 0 0 1 2 22" fill="none" stroke="#38bdf8" stroke-width="3.2" stroke-linecap="round"/>
  <polyline points="56,36 53,43 46,40" fill="none" stroke="#38bdf8" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;

/**
 * Full-screen landscape-only guard for touch phones.
 * In portrait: displays a rotate notice, pauses simulation/audio, and releases held inputs.
 * Returning to landscape: opens the pause card if driving had started; otherwise resumes loading.
 */
export function createOrientationGuard(
  host: HTMLElement,
  initialHandlers?: OrientationGuardHandlers,
): OrientationGuard {
  const doc = host.ownerDocument;
  const win = doc.defaultView as unknown as OrientationWindow;
  const abort = new AbortController();
  const { signal } = abort;

  let handlers: OrientationGuardHandlers | null = initialHandlers ?? null;
  let started = false;
  let blocked = false;
  let disposed = false;

  const overlay = doc.createElement('div');
  overlay.id = 'rotate-overlay';
  overlay.className = 'rotate-overlay hidden';
  overlay.setAttribute('role', 'alertdialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-labelledby', 'rotate-title');

  const card = doc.createElement('div');
  card.className = 'rotate-card';

  const iconWrap = doc.createElement('div');
  iconWrap.className = 'rotate-icon-wrap';
  iconWrap.innerHTML = ROTATE_ICON_SVG;

  const title = doc.createElement('h1');
  title.id = 'rotate-title';
  title.textContent = 'Turn your phone sideways';

  const subtitleEn = doc.createElement('p');
  subtitleEn.className = 'rotate-sub';
  subtitleEn.textContent = '0711 Drive plays in landscape.';

  const subtitleKo = doc.createElement('p');
  subtitleKo.className = 'rotate-sub rotate-sub-ko';
  subtitleKo.setAttribute('lang', 'ko');
  subtitleKo.textContent = '휴대폰을 가로로 돌려주세요.';

  card.append(iconWrap, title, subtitleEn, subtitleKo);
  overlay.append(card);
  host.append(overlay);

  const apply = (nextBlocked: boolean) => {
    if (disposed || nextBlocked === blocked) return;
    blocked = nextBlocked;
    overlay.classList.toggle('hidden', !blocked);
    doc.documentElement.classList.toggle('is-portrait-blocked', blocked);
    if (blocked) {
      pauseActiveMedia(doc);
      handlers?.onEnterPortrait({ started });
    } else {
      handlers?.onExitPortrait({ started });
    }
  };

  const refresh = () => apply(isTouchPortrait(win));

  win.addEventListener('resize', refresh, { signal });
  win.addEventListener('orientationchange', refresh, { signal });
  win.screen?.orientation?.addEventListener?.('change', refresh, { signal });

  refresh();

  return {
    get isBlocked() {
      return blocked;
    },
    markStarted() {
      if (!blocked) started = true;
    },
    setHandlers(next) {
      handlers = next;
      if (blocked) {
        pauseActiveMedia(doc);
        handlers.onEnterPortrait({ started });
      }
    },
    tryLockLandscape() {
      if (!isTouchOnlyDevice(win)) return;
      try {
        void win.screen?.orientation?.lock?.('landscape')?.catch(() => {});
      } catch {
        // Not supported on iOS Safari or outside fullscreen; safe to ignore.
      }
    },
    refresh,
    dispose() {
      if (disposed) return;
      disposed = true;
      blocked = false;
      abort.abort();
      doc.documentElement.classList.remove('is-portrait-blocked');
      overlay.remove();
    },
  };
}
