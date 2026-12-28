import './explore.css';
import type { CreateDistrictBanner } from '../contracts/app.ts';
import type { ZoneDef } from './districts.ts';
import type { ZoneTracker } from './districtTracker.ts';

export const BANNER_MS = 3000;

/** GTA-style corner toast shown on every tracker entry event. */
export function createZoneBanner<Id extends string>(
  host: HTMLElement,
  zones: readonly ZoneDef<Id>[],
  tracker: Pick<ZoneTracker<Id>, 'onEnter'>,
): { dispose(): void } {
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
  const unsubscribe = tracker.onEnter((event) => {
    const zone = zones.find((z) => z.id === event.id);
    if (!zone) return;
    title.textContent = zone.title;
    subtitle.textContent = zone.subtitle;
    root.classList.add('is-visible');
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => root.classList.remove('is-visible'), BANNER_MS);
  });

  return {
    dispose() {
      unsubscribe();
      if (timer !== null) clearTimeout(timer);
      root.remove();
    },
  };
}

export const createDistrictBanner: CreateDistrictBanner = (host, zones, tracker) =>
  createZoneBanner(host, zones, tracker);
