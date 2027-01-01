import './explore.css';
import type { CreateDistrictBanner } from '../contracts/app.ts';
import type { ZoneDef } from './districts.ts';
import type { ZoneTracker } from './districtTracker.ts';

export const BANNER_MS = 3000;

/** GTA-style corner toast shown on every tracker entry event. */
export function createZoneBanner<Id extends string>(
  host: HTMLElement,
  zones: readonly ZoneDef<Id>[],
  tracker: Pick<ZoneTracker<Id>, 'onEnter' | 'onChange'>,
): { dispose(): void; refresh(id:Id): void } {
  const doc = host.ownerDocument;
  const root = doc.createElement('div');
  root.className = 'district-banner';
  root.setAttribute('role', 'status');
  root.setAttribute('aria-live', 'polite');
  const title = doc.createElement('div');
  title.className = 'district-banner-title';
  const subtitle = doc.createElement('div');
  subtitle.className = 'district-banner-subtitle';
  root.append(title, subtitle);
  host.append(root);

  let timer: ReturnType<typeof setTimeout> | null = null;
  const hide = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    root.classList.remove('is-visible');
  };

  const refresh = (id:Id) => {
    const zone = zones.find((z) => z.id === id);
    if (!zone) return;
    title.textContent = zone.title;
    subtitle.textContent = zone.subtitle;
    root.classList.add('is-visible');
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(hide, BANNER_MS);
  };
  const unsubscribeEnter = tracker.onEnter(event=>refresh(event.id));

  // R7: hide stale banner when the current zone changes without an announcement.
  const unsubscribeChange = tracker.onChange?.((_current, announced) => {
    if (!announced) hide();
  });

  return {
    refresh,
    dispose() {
      unsubscribeEnter();
      unsubscribeChange?.();
      hide();
      root.remove();
    },
  };
}

export const createDistrictBanner: CreateDistrictBanner = (host, zones, tracker) =>
  createZoneBanner(host, zones, tracker);
