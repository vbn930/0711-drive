/** Light of the world at one time of day. Colours are sRGB hex values. */
export interface LightPreset {
  background: number;
  fog: number;
  hemisphere: { sky: number; ground: number; intensity: number };
  sun: { color: number; intensity: number };
  /** Brightness of lit windows, lamps and illuminated signs; 0 = off. */
  windows: number;
  /** Strength of sky reflections on glass and metal. */
  reflections: number;
  /** Share of the brightness that LoD2 facades and campus signs have of their own. */
  ownLight: { facades: number; signs: number };
  /** Colour of the lane lines, which the lights do not reach. */
  roadPaint: number;
  /** Sky drawn for the reflections; null = the one in buildings.json. */
  sky: { zenith: string; horizon: string; trees: string; ground: string } | null;
}

export type TimeOfDay = 'day' | 'night';

export const LIGHT: Record<TimeOfDay, LightPreset> = {
  day: {
    background: 0xbcd8ee,
    fog: 0xcce0ef,
    hemisphere: { sky: 0xe4f0ff, ground: 0x9aa69a, intensity: 1.38 },
    sun: { color: 0xfff4dc, intensity: 1.65 },
    windows: 0,
    reflections: 1,
    ownLight: { facades: 1, signs: 1 },
    roadPaint: 0xf1f5f9,
    sky: null,
  },
  night: {
    background: 0x0c1424,
    fog: 0x101a2c,
    hemisphere: { sky: 0x5a72a4, ground: 0x2a2e38, intensity: 1.05 },
    sun: { color: 0x9fb6e8, intensity: 0.4 },
    windows: 0.75,
    reflections: 0.45,
    ownLight: { facades: 0.12, signs: 0.4 },
    roadPaint: 0x40527c,
    sky: { zenith: '#0a1222', horizon: '#26344f', trees: '#070a0c', ground: '#15171b' },
  },
};

/** The game starts by day. `?time=night` starts it at night, until a clock decides (planned: Stuttgart Live). */
export function initialTimeOfDay(search: string): TimeOfDay {
  return new URLSearchParams(search).get('time') === 'night' ? 'night' : 'day';
}
