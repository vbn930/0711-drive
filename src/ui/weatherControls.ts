import { formatStuttgartTime, type SolarMode, type SolarState } from '../app/liveTime.ts';
import { WEATHER_PROVIDER_LINK, type WeatherCondition, type WeatherKind, type WeatherState } from '../app/liveWeather.ts';

export type WeatherMode = WeatherKind | 'live';
export interface EnvironmentSettings { time: SolarMode; weather: WeatherMode }
export interface EnvironmentStorage { getItem(key: string): string | null; setItem(key: string, value: string): void }
export const ENVIRONMENT_STORAGE_KEY = '0711-drive:environment';
export const TIME_MODES = ['live', 'day', 'dusk', 'night'] as const;
export const WEATHER_MODES = ['live', 'clear', 'cloudy', 'fog', 'rain', 'snow'] as const;
const isTime = (v: unknown): v is SolarMode => TIME_MODES.some(mode => mode === v);
const isWeather = (v: unknown): v is WeatherMode => WEATHER_MODES.some(mode => mode === v);
const capitalize = (v: string) => v.charAt(0).toUpperCase() + v.slice(1);

/** Fixed daylight in local/automated test sessions, weather network hard-disabled. */
export function isEnvironmentTestMode(hostname: string, webdriver: boolean, search: string): boolean {
  return webdriver || ['localhost', '127.0.0.1', '[::1]'].includes(hostname) || new URLSearchParams(search).get('test') === '1';
}

/** Only user settings are persisted; no location, observations or cache. */
export function initialEnvironment(search: string, storage: EnvironmentStorage | null, testMode: boolean): EnvironmentSettings {
  let settings: EnvironmentSettings = { time: testMode ? 'day' : 'live', weather: 'clear' };
  if (!testMode) {
    try {
      const loaded = JSON.parse(storage?.getItem(ENVIRONMENT_STORAGE_KEY) ?? 'null');
      if (loaded && typeof loaded === 'object') {
        if (isTime(loaded.time)) settings.time = loaded.time;
        if (isWeather(loaded.weather)) settings.weather = loaded.weather;
      }
    } catch { /* unavailable or invalid storage uses safe defaults */ }
  }
  const time = new URLSearchParams(search).get('time');
  if (isTime(time)) settings = { ...settings, time };
  return settings;
}
export function saveEnvironment(settings: EnvironmentSettings, storage: EnvironmentStorage | null, testMode: boolean): void {
  if (!testMode) {
    try { storage?.setItem(ENVIRONMENT_STORAGE_KEY, JSON.stringify(settings)); } catch { /* privacy mode/storage quota */ }
  }
}

/** Manual presets have deterministic artistic strengths (not measured weather). */
export function manualCondition(mode: Exclude<WeatherMode, 'live'>): WeatherCondition {
  const values: Record<Exclude<WeatherMode, 'live'>, number> = { clear: 0, cloudy: 0.8, fog: 0.85, rain: 1, snow: 1 };
  return { kind: mode, intensity: values[mode] };
}
export function describeEnvironment(settings: EnvironmentSettings, solar: SolarState, weather: WeatherState): { time: string; weather: string } {
  const time = settings.time === 'live' ?
    solar.valid ? `${solar.localTime} Stuttgart · ${capitalize(solar.phase)}` : 'Day · Clock unavailable'
    : capitalize(settings.time);
  const text = settings.weather === 'live' ?
    weather.status === 'live' ? `${capitalize(weather.kind)} · Forecast`
      : weather.status === 'stale' ? `${capitalize(weather.kind)} · Stale ${Math.floor((weather.ageMs ?? 0) / 60_000)}m${weather.lastUpdatedMs === null ? '' : ' · '+formatStuttgartTime(weather.lastUpdatedMs)}`
        : weather.status === 'off' ? 'Clear · Live unavailable' : 'Clear · Forecast unavailable'
    : `${capitalize(settings.weather)} · Manual`;
  return { time, weather: text };
}

export function mountWeatherControls(host: HTMLElement, display: HTMLElement, testMode: boolean,
  onChange: (field: keyof EnvironmentSettings, value: SolarMode | WeatherMode) => void) {
  const doc = host.ownerDocument;
  const abort = new AbortController();
  const root = doc.createElement('div');
  root.className = 'environment-control';
  const createSelect = (field: keyof EnvironmentSettings, title: string, modes: readonly string[], liveLabel: string) => {
    const label = doc.createElement('label');
    label.className = 'environment-field';
    const caption = doc.createElement('span');
    caption.textContent = title;
    const select = doc.createElement('select');
    select.dataset.environment = field;
    for (const mode of modes) {
      const option = doc.createElement('option');
      option.value = mode;
      option.textContent = mode === 'live' ? liveLabel : capitalize(mode);
      if (field === 'weather' && mode === 'live' && testMode) option.disabled = true;
      select.append(option);
    }
    select.addEventListener('change', () => {
      if (field === 'time' ? isTime(select.value) : isWeather(select.value)) {
        onChange(field, select.value as SolarMode | WeatherMode);
      }
    }, { signal: abort.signal });
    label.append(caption, select);
    root.append(label);
    return select;
  };
  const time = createSelect('time', 'Time', TIME_MODES, 'Stuttgart live');
  const weather = createSelect('weather', 'Weather', WEATHER_MODES, 'Live forecast');
  const privacy = doc.createElement('small');
  privacy.className = 'environment-privacy';
  privacy.textContent = testMode ? 'Live forecast disabled for local/test sessions.' :
    'Live forecast sends your IP to Open-Meteo. Select any manual weather to turn it off.';
  root.append(privacy);
  host.append(root);
  const stateText = doc.createElement('span');
  const source = doc.createElement('a');
  source.href = WEATHER_PROVIDER_LINK;
  source.target = '_blank';
  source.rel = 'noopener noreferrer';
  source.textContent = 'Open-Meteo';
  display.append(stateText, source);
  let previous = '';
  return {
    sync(settings: EnvironmentSettings, solar: SolarState, reading: WeatherState) {
      if (time.value !== settings.time) time.value = settings.time;
      if (weather.value !== settings.weather) weather.value = settings.weather;
      const description = describeEnvironment(settings, solar, reading);
      const text = `${description.time} | ${description.weather}`;
      if (text !== previous) { stateText.textContent = text; previous = text; }
      source.hidden = settings.weather !== 'live';
    },
    dispose() { abort.abort(); root.remove(); stateText.remove(); source.remove(); },
  };
}
