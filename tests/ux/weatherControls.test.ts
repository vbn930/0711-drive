import { describe, expect, it, vi } from 'vitest';
import { getSolarState } from '../../src/app/liveTime.ts';
import { createLiveWeatherClient, type WeatherState } from '../../src/app/liveWeather.ts';
import { describeEnvironment, initialEnvironment, isEnvironmentTestMode, manualCondition, mountWeatherControls,
  saveEnvironment, ENVIRONMENT_STORAGE_KEY } from '../../src/ui/weatherControls.ts';
import { createFakeDom, type FakeElement } from './fakeDom.ts';

const now = Date.UTC(2026, 5, 21, 12);
const off: WeatherState = { kind: 'clear', intensity: 0, status: 'off', lastUpdatedMs: null, ageMs: null, sourceTimeMs: null, code: null };
const storage = (value: string | null = null) => ({ getItem: vi.fn(() => value), setItem: vi.fn() });

describe('weather settings and attribution', () => {
  it('uses live time and manual clear by default; saves only explicit settings', () => {
    const s = storage();
    expect(initialEnvironment('', s, false)).toEqual({ time: 'live', weather: 'clear' });
    saveEnvironment({ time: 'dusk', weather: 'rain' }, s, false);
    expect(s.setItem).toHaveBeenCalledWith(ENVIRONMENT_STORAGE_KEY, '{"time":"dusk","weather":"rain"}');
    expect(initialEnvironment('', storage('{"time":"night","weather":"live"}'), false)).toEqual({ time: 'night', weather: 'live' });
    expect(initialEnvironment('?time=day', storage('{"time":"night","weather":"snow"}'), false)).toEqual({ time: 'day', weather: 'snow' });
    expect(initialEnvironment('?time=night', null, false).time).toBe('night');
  });
  it('handles unavailable or invalid storage, accepts only supported modes', () => {
    const blocked = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
    expect(initialEnvironment('?time=bad', blocked, false)).toEqual({ time: 'live', weather: 'clear' });
    expect(() => saveEnvironment({ time: 'live', weather: 'clear' }, blocked, false)).not.toThrow();
    for (const raw of ['null', '{', '{"time":3,"weather":"bad"}']) {
      expect(initialEnvironment('', storage(raw), false)).toEqual({ time: 'live', weather: 'clear' });
    }
  });
  it('blocks automatic requests and settings in automated/local sessions even if live is selected', () => {
    for (const [host, webdriver, search] of [['localhost', false, ''], ['127.0.0.1', false, ''], ['[::1]', false, ''],
      ['example.org', true, ''], ['example.org', false, '?test=1']] as const) {
      expect(isEnvironmentTestMode(host, webdriver, search)).toBe(true);
      const s = storage('{"time":"night","weather":"live"}');
      expect(initialEnvironment(search, s, true)).toEqual({ time: 'day', weather: 'clear' });
      expect(s.getItem).not.toHaveBeenCalled();
      saveEnvironment({ time: 'live', weather: 'live' }, s, true);
      expect(s.setItem).not.toHaveBeenCalled();
      const fetchImpl = vi.fn();
      const client = createLiveWeatherClient({ testMode: true, fetchImpl });
      expect(client.tick({ enabled: true, visible: true }).status).toBe('off');
      expect(fetchImpl).not.toHaveBeenCalled();
      client.dispose();
    }
    expect(isEnvironmentTestMode('example.org', false, '')).toBe(false);
  });
  it('labels stale/fallback/off accurately and distinguishes manual conditions', () => {
    const solar = getSolarState(now, 'live');
    const settings = { time: 'live', weather: 'live' } as const;
    expect(describeEnvironment(settings, solar, { ...off, status: 'live', kind: 'rain' })).toEqual({ time: '14:00 Stuttgart · Day', weather: 'Rain · Forecast' });
    expect(describeEnvironment(settings, solar, { ...off, status: 'stale', ageMs: 42 * 60_000, kind: 'fog', lastUpdatedMs: Date.UTC(2026, 11, 29, 12, 0) }).weather).toBe('Fog · Stale 42m · 13:00');
    expect(describeEnvironment(settings, solar, { ...off, status: 'fallback' }).weather).toBe('Clear · Forecast unavailable');
    expect(describeEnvironment(settings, solar, off).weather).toBe('Clear · Live unavailable');
    expect(describeEnvironment({ time: 'night', weather: 'snow' }, solar, off)).toEqual({ time: 'Night', weather: 'Snow · Manual' });
    expect(manualCondition('clear').intensity).toBe(0);
    for (const mode of ['cloudy', 'fog', 'rain', 'snow'] as const) expect(manualCondition(mode).intensity).toBeGreaterThan(0);
  });
  it('mounts semantic controls with source link, updates live status and removes listeners on disposal', () => {
    const dom = createFakeDom(), display = dom.doc.createElement();
    const onChange = vi.fn();
    const mounted = mountWeatherControls(dom.hostEl, display as unknown as HTMLElement, false, onChange);
    const time = dom.host.find(el => el.dataset.environment === 'time') as FakeElement & { value: string };
    const weather = dom.host.find(el => el.dataset.environment === 'weather') as FakeElement & { value: string };
    expect(time.children.map(o => o.textContent)).toEqual(['Stuttgart live', 'Day', 'Dusk', 'Night']);
    expect(weather.children.map(o => o.textContent)).toEqual(['Live forecast', 'Clear', 'Cloudy', 'Fog', 'Rain', 'Snow']);
    const solar = getSolarState(now, 'day');
    mounted.sync({ time: 'day', weather: 'clear' }, solar, off);
    expect(time.value).toBe('day');
    const link = display.find(el => el.textContent === 'Open-Meteo') as FakeElement & { href: string };
    expect(link.href).toBe('https://open-meteo.com/');
    expect(link.hidden).toBe(true);
    weather.value = 'live'; weather.dispatch('change');
    expect(onChange).toHaveBeenCalledWith('weather', 'live');
    mounted.sync({ time: 'day', weather: 'live' }, solar, { ...off, status: 'fallback' });
    expect(link.hidden).toBe(false);
    expect(display.children[0].textContent).toContain('Forecast unavailable');
    time.value = 'invalid'; time.dispatch('change');
    expect(onChange).toHaveBeenCalledTimes(1);
    mounted.dispose();
    weather.dispatch('change');
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(dom.host.children).toHaveLength(0);
    expect(display.children).toHaveLength(0);
  });
});
