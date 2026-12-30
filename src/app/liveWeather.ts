import { STUTTGART_LATITUDE, STUTTGART_LONGITUDE, validEpoch } from './liveTime.ts';

export type WeatherKind = 'clear' | 'cloudy' | 'fog' | 'rain' | 'snow';
export interface WeatherCondition { kind: WeatherKind; intensity: number }
export type WeatherStatus = 'off' | 'live' | 'stale' | 'fallback';
export interface WeatherState extends WeatherCondition {
  status: WeatherStatus;
  /** Time the last forecast value is valid, not the device's request time. */
  lastUpdatedMs: number | null;
  sourceTimeMs: number | null;
  ageMs: number | null;
  code: number | null;
}
export const WEATHER_POLL_MS = 15 * 60_000;
export const WEATHER_STALE_MS = 30 * 60_000;
export const WEATHER_EXPIRE_MS = 2 * 60 * 60_000;
export const WEATHER_TIMEOUT_MS = 8_000;
const CLOCK_TOLERANCE_MS = 5 * 60_000;
export const WEATHER_PROVIDER = 'Open-Meteo forecast model';
export const WEATHER_PROVIDER_LINK = 'https://open-meteo.com/';
/** The only endpoint used by this module. No geolocation, identifiers or API key. */
export const WEATHER_REQUEST_URL = `https://api.open-meteo.com/v1/forecast?latitude=${STUTTGART_LATITUDE.toFixed(2)}&longitude=${STUTTGART_LONGITUDE.toFixed(2)}&current=weather_code&timezone=GMT&timeformat=unixtime&forecast_days=1`;

// Complete current Open-Meteo WMO interpretation table (including 97, heavy
// thunderstorm). Intensities are game visual presets, not measured mm/hour.
// https://open-meteo.com/en/docs#weather_variable_documentation
const WMO: Readonly<Record<number, readonly [WeatherKind, number]>> = {
  0: ['clear', 0], 1: ['cloudy', 0.18], 2: ['cloudy', 0.5], 3: ['cloudy', 1],
  45: ['fog', 0.55], 48: ['fog', 0.8],
  51: ['rain', 0.2], 53: ['rain', 0.35], 55: ['rain', 0.5],
  56: ['rain', 0.25], 57: ['rain', 0.55],
  61: ['rain', 0.35], 63: ['rain', 0.65], 65: ['rain', 1],
  66: ['rain', 0.35], 67: ['rain', 0.9],
  71: ['snow', 0.35], 73: ['snow', 0.65], 75: ['snow', 1], 77: ['snow', 0.25],
  80: ['rain', 0.4], 81: ['rain', 0.7], 82: ['rain', 1],
  85: ['snow', 0.45], 86: ['snow', 1],
  95: ['rain', 0.9], 96: ['rain', 0.95], 97: ['rain', 1], 99: ['rain', 1],
};
export function mapWeatherCode(code: unknown): WeatherCondition | null {
  if (typeof code !== 'number' || !Number.isInteger(code) || !Object.hasOwn(WMO, code)) return null;
  const [kind, intensity] = WMO[code];
  return { kind, intensity };
}

interface Forecast extends WeatherCondition { code: number; sourceTimeMs: number }
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const nearCoordinate = (value: unknown, want: number): boolean => typeof value === 'number' && Number.isFinite(value) && Math.abs(value - want) <= 0.25;

/** Validate precisely the fields needed from the fixed-campus current forecast response. */
export function parseWeatherResponse(payload: unknown, nowMs: number): Forecast | null {
  if (!validEpoch(nowMs) || !record(payload) || payload.error !== undefined
    || !nearCoordinate(payload.latitude, STUTTGART_LATITUDE) || !nearCoordinate(payload.longitude, STUTTGART_LONGITUDE)
    || payload.utc_offset_seconds !== 0 || typeof payload.timezone !== 'string' || !['GMT', 'UTC', 'Etc/UTC'].includes(payload.timezone)) return null;
  const u = payload.current_units, current = payload.current;
  if (!record(u) || u.time !== 'unixtime' || u.interval !== 'seconds' || u.weather_code !== 'wmo code' || !record(current)) return null;
  const { time, interval, weather_code: code } = current;
  const weather = mapWeatherCode(code);
  if (!weather || typeof code !== 'number' || typeof time !== 'number' || !Number.isSafeInteger(time)
    || typeof interval !== 'number' || !Number.isInteger(interval) || interval <= 0 || interval > 3600) return null;
  const sourceTimeMs = time * 1000;
  // The forecast time must be plausibly close to the device clock. A badly
  // mis-set clock, outdated cache or future timestamp cannot become live data.
  if (!validEpoch(sourceTimeMs) || nowMs - sourceTimeMs >= WEATHER_EXPIRE_MS || sourceTimeMs - nowMs > CLOCK_TOLERANCE_MS) return null;
  return { ...weather, code, sourceTimeMs };
}

export const WEATHER_MAX_RESPONSE_BYTES = 64 * 1024;
export type WeatherFetch = (url: string, init: RequestInit) => Promise<Pick<Response, 'ok' | 'body' | 'headers'>>;

/** Limit decoded response bytes before parsing, regardless of the advertised
 * Content-Length (possibly absent, incorrect or compressed on the wire). */
async function readWeatherJson(response: Awaited<ReturnType<WeatherFetch>>, signal: AbortSignal): Promise<unknown> {
  const body = response.body;
  const declared = response.headers.get('content-length');
  if (!body) throw new Error('Empty forecast body');
  if ((declared !== null && Number(declared) > WEATHER_MAX_RESPONSE_BYTES) || signal.aborted) {
    void body.cancel().catch(() => {});
    throw new Error('Forecast body rejected');
  }
  const reader = body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const bytes = new Uint8Array(WEATHER_MAX_RESPONSE_BYTES);
    let used = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (signal.aborted) throw new Error('Forecast aborted');
      if (done) break;
      if (value.byteLength > bytes.length - used) {
        cancel();
        throw new Error('Forecast body exceeds 64 KiB');
      }
      bytes.set(value, used);
      used += value.byteLength;
    }
    return JSON.parse(new TextDecoder().decode(bytes.subarray(0, used)));
  } finally {
    signal.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}
export interface LiveWeatherOptions {
  fetchImpl?: WeatherFetch;
  now?: () => number;
  monotonicNow?: () => number;
  timeoutMs?: number;
  /** A test run is hard-disabled regardless of subsequent control changes. */
  testMode?: boolean;
}
export interface WeatherGate { enabled: boolean; visible: boolean; online?: boolean }
export interface LiveWeatherClient {
  /** Non-blocking. At most one request may start in any 15-minute monotonic interval. */
  tick(gate: WeatherGate): WeatherState;
  /** Snapshot only; never initiates a request. */
  snapshot(): WeatherState;
  dispose(): void;
}
interface Reading extends Forecast { receiptWall: number; receiptMono: number }
interface RequestToken { controller: AbortController; timer: ReturnType<typeof setTimeout> | null; startWall: number; startMono: number }
const fallback = (status: 'off' | 'fallback'): WeatherState => ({
  kind: 'clear', intensity: 0, status, lastUpdatedMs: null, sourceTimeMs: null, ageMs: null, code: null,
});

/** In-memory weather only. The caller owns the enabled setting (if persisted). */
export function createLiveWeatherClient(options: LiveWeatherOptions = {}): LiveWeatherClient {
  const now = options.now ?? Date.now;
  const monotonicNow = options.monotonicNow ?? (() => performance.now());
  const fetchImpl = options.fetchImpl ?? ((url, init) => globalThis.fetch(url, init));
  const timeoutMs = typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
    ? options.timeoutMs : WEATHER_TIMEOUT_MS;
  let enabled = false, disposed = false, canFetch = false;
  let active: RequestToken | null = null, lastStart: number | null = null;
  let lastMono = -Infinity, reading: Reading | null = null;

  function clock(): { wall: number; mono: number } | null {
    try {
      const wall = now(), mono = monotonicNow();
      if (!validEpoch(wall) || !Number.isFinite(mono) || mono < 0 || mono < lastMono) return null;
      lastMono = mono;
      return { wall, mono };
    } catch { return null; }
  }
  const consistent = (wall: number, mono: number, prevWall: number, prevMono: number): boolean =>
    mono >= prevMono && Math.abs((wall - prevWall) - (mono - prevMono)) <= CLOCK_TOLERANCE_MS;

  function cancel(): void {
    const request = active;
    active = null;
    if (!request) return;
    if (request.timer !== null) clearTimeout(request.timer);
    request.controller.abort();
  }

  function snapshot(): WeatherState {
    if (disposed || options.testMode || !enabled) return fallback('off');
    const t = clock(), sample = reading;
    if (!t || !sample || !consistent(t.wall, t.mono, sample.receiptWall, sample.receiptMono)) return fallback('fallback');
    // Never allow rewinding the wall clock to make an old sample fresh again.
    const ageMs = Math.max(0, t.wall - sample.sourceTimeMs, Math.max(0, sample.receiptWall - sample.sourceTimeMs) + t.mono - sample.receiptMono);
    if (ageMs >= WEATHER_EXPIRE_MS) return fallback('fallback');
    return { kind: sample.kind, intensity: sample.intensity, code: sample.code,
      status: ageMs >= WEATHER_STALE_MS ? 'stale' : 'live',
      lastUpdatedMs: sample.sourceTimeMs, sourceTimeMs: sample.sourceTimeMs, ageMs };
  }

  function request(t: { wall: number; mono: number }): void {
    const token: RequestToken = { controller: new AbortController(), timer: null, startWall: t.wall, startMono: t.mono };
    active = token;
    lastStart = t.mono;
    token.timer = setTimeout(() => { if (active === token) cancel(); }, timeoutMs);
    // A provider or fetch mock may ignore abort. The identity guard and timeout
    // detach that request; any eventual late response is harmless.
    void (async () => {
      try {
        const result = await fetchImpl(WEATHER_REQUEST_URL, {
          method: 'GET', signal: token.controller.signal, credentials: 'omit',
          referrerPolicy: 'no-referrer', cache: 'no-store', mode: 'cors',
        });
        if (active !== token || !result.ok) return;
        const json: unknown = await readWeatherJson(result, token.controller.signal);
        if (active !== token || !canFetch || disposed || token.controller.signal.aborted) return;
        const receipt = clock();
        if (!receipt || !consistent(receipt.wall, receipt.mono, token.startWall, token.startMono)) return;
        const forecast = parseWeatherResponse(json, receipt.wall);
        // A later poll must not replace a more recent forecast with an older one.
        if (forecast && (!reading || forecast.sourceTimeMs >= reading.sourceTimeMs)) {
          reading = { ...forecast, receiptWall: receipt.wall, receiptMono: receipt.mono };
        }
      } catch { /* Network, HTTP, JSON, abort: keep the previous valid forecast until expiry. */ }
      finally {
        if (token.timer !== null) clearTimeout(token.timer);
        if (active === token) active = null;
      }
    })();
  }

  return {
    tick(gate) {
      enabled = !disposed && !options.testMode && gate.enabled === true;
      const t = clock();
      canFetch = enabled && gate.visible === true && gate.online !== false && t !== null;
      if (!canFetch) cancel();
      else if (t && active === null && (lastStart === null || t.mono - lastStart >= WEATHER_POLL_MS)) request(t);
      return snapshot();
    },
    snapshot,
    dispose() { disposed = true; enabled = false; canFetch = false; cancel(); reading = null; },
  };
}
