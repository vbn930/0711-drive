import type { QualityProfile } from '../contracts/app.ts';

/** Mobile for a coarse pointer or a short side under 600 px; `?profile=` overrides. */
export function detectProfile(
  win: Pick<Window, 'matchMedia' | 'location' | 'innerWidth' | 'innerHeight'>,
): QualityProfile {
  const forced = new URLSearchParams(win.location.search).get('profile');
  if (forced === 'mobile' || forced === 'desktop') return forced;
  const coarse = win.matchMedia?.('(pointer: coarse)').matches === true;
  return coarse || Math.min(win.innerWidth, win.innerHeight) < 600 ? 'mobile' : 'desktop';
}
