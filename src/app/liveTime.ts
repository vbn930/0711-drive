import { LIGHT, type LightPreset } from './timeOfDay.ts';

// Fixed campus location, never a player's location. UTC drives the astronomy;
// the named civil zone is only used for the displayed clock (including DST).
export const STUTTGART_LATITUDE = 48.75;
export const STUTTGART_LONGITUDE = 9.10;
export const STUTTGART_TIME_ZONE = 'Europe/Berlin';
export const CIVIL_TWILIGHT_DEG = -6;
export const FULL_DAY_DEG = 6;
export const SUNRISE_ALTITUDE_DEG = -0.833;
export type SolarPhase = 'day' | 'dusk' | 'night';
export type SolarMode = SolarPhase | 'live';
export type SunDirection = readonly [number, number, number];

export interface SolarPosition {
  altitudeDeg: number;
  /** Clockwise from geographic north. */
  azimuthDeg: number;
  /** Unit world direction towards the sun: +X east, +Y up, +Z south. */
  direction: SunDirection;
}
export interface SolarState extends SolarPosition {
  phase: SolarPhase;
  light: LightPreset;
  /** Safe above-horizon artistic key light at night; actual sun direction is `direction`. */
  renderDirection: SunDirection;
  /** Smooth 0..1 emissive headlight intensity; no new light or shader is required. */
  headlights: number;
  localTime: string;
  /** False for an implausible/invalid device time; live then uses fixed daylight. */
  valid: boolean;
}

const RAD = Math.PI / 180;
const deg = (r: number): number => r / RAD;
const sin = (d: number): number => Math.sin(d * RAD);
const cos = (d: number): number => Math.cos(d * RAD);
const tan = (d: number): number => Math.tan(d * RAD);
const wrap = (d: number): number => ((d % 360) + 360) % 360;
const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x));
function smooth(lo: number, hi: number, value: number): number {
  const t = clamp((value - lo) / (hi - lo), 0, 1);
  return t * t * (3 - 2 * t);
}
function unit(x: number, y: number, z: number): SunDirection {
  const n = Math.hypot(x, y, z);
  return [x / n, y / n, z / n];
}
function direction(altitudeDeg: number, azimuthDeg: number): SunDirection {
  return [cos(altitudeDeg) * sin(azimuthDeg), sin(altitudeDeg), -cos(altitudeDeg) * cos(azimuthDeg)];
}

/** Broad civil range allows deterministic reference dates, but rejects zero/NaN/out-of-range clocks. */
export function validEpoch(epochMs: number): boolean {
  return Number.isFinite(epochMs) && epochMs >= Date.UTC(2000, 0, 1) && epochMs < Date.UTC(2101, 0, 1);
}

/**
 * NOAA solar equations (Julian-century / mean longitude, anomaly, obliquity,
 * equation of time). Elevation is geometric, not refraction-adjusted. Sunrise
 * uses -0.833 degrees for solar radius + refraction.
 * https://gml.noaa.gov/grad/solcalc/calcdetails.html
 */
export function solarPosition(epochMs: number): SolarPosition | null {
  if (!validEpoch(epochMs)) return null;
  const jd = epochMs / 86_400_000 + 2440587.5;
  const t = (jd - 2451545) / 36525;
  const meanLongitude = wrap(280.46646 + t * (36000.76983 + t * 0.0003032));
  const meanAnomaly = 357.52911 + t * (35999.05029 - 0.0001537 * t);
  const eccentricity = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
  const centre = sin(meanAnomaly) * (1.914602 - t * (0.004817 + 0.000014 * t))
    + sin(2 * meanAnomaly) * (0.019993 - 0.000101 * t) + sin(3 * meanAnomaly) * 0.000289;
  const omega = 125.04 - 1934.136 * t;
  const apparentLongitude = meanLongitude + centre - 0.00569 - 0.00478 * sin(omega);
  const meanObliquity = 23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60;
  const obliquity = meanObliquity + 0.00256 * cos(omega);
  const declination = deg(Math.asin(sin(obliquity) * sin(apparentLongitude)));
  const y = tan(obliquity / 2) ** 2;
  const eqTime = 4 * deg(y * sin(2 * meanLongitude) - 2 * eccentricity * sin(meanAnomaly)
    + 4 * eccentricity * y * sin(meanAnomaly) * cos(2 * meanLongitude)
    - 0.5 * y ** 2 * sin(4 * meanLongitude) - 1.25 * eccentricity ** 2 * sin(2 * meanAnomaly));
  const utcMinutes = ((epochMs % 86_400_000) + 86_400_000) % 86_400_000 / 60_000;
  const solarMinutes = ((utcMinutes + eqTime + 4 * STUTTGART_LONGITUDE) % 1440 + 1440) % 1440;
  const hourAngle = solarMinutes / 4 - 180;
  const lat = STUTTGART_LATITUDE;
  const altitudeDeg = deg(Math.asin(clamp(sin(lat) * sin(declination) + cos(lat) * cos(declination) * cos(hourAngle), -1, 1)));
  const azimuthDeg = wrap(deg(Math.atan2(sin(hourAngle), cos(hourAngle) * sin(lat) - tan(declination) * cos(lat))) + 180);
  return { altitudeDeg, azimuthDeg, direction: direction(altitudeDeg, azimuthDeg) };
}

const berlinClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: STUTTGART_TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
export function formatStuttgartTime(epochMs: number): string {
  return validEpoch(epochMs) ? berlinClock.format(epochMs) : '';
}

// A stable sky object per phase: the existing reflection material system only
// regenerates its environment when the sky reference changes. All scalar and
// colour lighting values continuously interpolate; no new texture per tick.
export const DUSK_LIGHT: LightPreset = {
  background: 0x75768c, fog: 0xb69aa2,
  hemisphere: { sky: 0xcbb1bf, ground: 0x66636e, intensity: 1.16 },
  sun: { color: 0xffb16d, intensity: 0.80 },
  windows: 0.42, reflections: 0.72,
  ownLight: { facades: 0.52, signs: 0.72 }, roadPaint: 0xa2a3ae,
  sky: { zenith: '#515977', horizon: '#d99c8b', trees: '#232935', ground: '#36313c' },
};
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
function rgb(a: number, b: number, t: number): number {
  return (Math.round(mix(a >> 16 & 255, b >> 16 & 255, t)) << 16)
    | (Math.round(mix(a >> 8 & 255, b >> 8 & 255, t)) << 8) | Math.round(mix(a & 255, b & 255, t));
}
function mixLight(a: LightPreset, b: LightPreset, t: number, sky: LightPreset['sky']): LightPreset {
  return {
    background: rgb(a.background, b.background, t), fog: rgb(a.fog, b.fog, t),
    hemisphere: { sky: rgb(a.hemisphere.sky, b.hemisphere.sky, t), ground: rgb(a.hemisphere.ground, b.hemisphere.ground, t), intensity: mix(a.hemisphere.intensity, b.hemisphere.intensity, t) },
    sun: { color: rgb(a.sun.color, b.sun.color, t), intensity: mix(a.sun.intensity, b.sun.intensity, t) },
    windows: mix(a.windows, b.windows, t), reflections: mix(a.reflections, b.reflections, t),
    ownLight: { facades: mix(a.ownLight.facades, b.ownLight.facades, t), signs: mix(a.ownLight.signs, b.ownLight.signs, t) },
    roadPaint: rgb(a.roadPaint, b.roadPaint, t), sky,
  };
}
const MANUAL_DIRECTION = unit(55, 92, 38);
function manualState(mode: SolarPhase, valid: boolean, localTime: string): SolarState {
  const altitudeDeg = mode === 'night' ? -18 : mode === 'dusk' ? 0 : deg(Math.asin(MANUAL_DIRECTION[1]));
  const azimuthDeg = mode === 'dusk' ? 270 : wrap(deg(Math.atan2(MANUAL_DIRECTION[0], -MANUAL_DIRECTION[2])));
  const actual = direction(altitudeDeg, azimuthDeg);
  return { phase: mode, altitudeDeg, azimuthDeg, direction: actual,
    renderDirection: mode === 'dusk' ? direction(3, 270) : MANUAL_DIRECTION,
    light: mode === 'dusk' ? DUSK_LIGHT : LIGHT[mode],
    headlights: mode === 'night' ? 1 : mode === 'dusk' ? 0.5 : 0, localTime, valid };
}

/** Pure live or manual state; callers can sample at their preferred cadence. */
export function getSolarState(epochMs: number, mode: SolarMode = 'live'): SolarState {
  const valid = validEpoch(epochMs), localTime = formatStuttgartTime(epochMs);
  if (mode !== 'live') return manualState(mode, valid, localTime);
  const p = solarPosition(epochMs);
  if (!p) return manualState('day', false, '');
  const h = p.altitudeDeg;
  const phase: SolarPhase = h >= FULL_DAY_DEG ? 'day' : h <= CIVIL_TWILIGHT_DEG ? 'night' : 'dusk';
  const light = phase === 'day' ? LIGHT.day : phase === 'night' ? LIGHT.night : h < 0
    ? mixLight(LIGHT.night, DUSK_LIGHT, smooth(CIVIL_TWILIGHT_DEG, 0, h), DUSK_LIGHT.sky)
    : mixLight(DUSK_LIGHT, LIGHT.day, smooth(0, FULL_DAY_DEG, h), DUSK_LIGHT.sky);
  // Avoid a directional key shining upward from beneath the ground after
  // sunset. The true sun direction above is retained separately for astronomy.
  const dayKey = direction(Math.max(2, h), p.azimuthDeg);
  const twilight = smooth(CIVIL_TWILIGHT_DEG, 0, h);
  const renderDirection = unit(mix(MANUAL_DIRECTION[0], dayKey[0], twilight),
    mix(MANUAL_DIRECTION[1], dayKey[1], twilight), mix(MANUAL_DIRECTION[2], dayKey[2], twilight));
  return { ...p, phase, light, renderDirection, headlights: 1 - smooth(-4, 3, h), localTime, valid };
}
