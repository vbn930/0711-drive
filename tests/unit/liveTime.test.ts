import {describe, expect, it} from 'vitest';
import {LIGHT} from '../../src/app/timeOfDay.ts';
import {formatStuttgartTime, getSolarState, solarPosition, SUNRISE_ALTITUDE_DEG} from '../../src/app/liveTime.ts';

// Independent US Naval Observatory rise/set API for 48.75N 9.10E, tz=0:
// https://aa.usno.navy.mil/api/rstt/oneday?date=2026-03-20&coords=48.75,9.10&tz=0
// Each date is explicit UTC, avoiding test host timezone and DST assumptions.
const references = [
  ['2026-03-20','05:27','17:36'], ['2026-06-21','03:20','19:30'],
  ['2026-09-23','05:11','17:20'], ['2026-12-21','07:14','15:30'],
] as const;
function crossing(date: string, rising: boolean): number {
  const day = Date.parse(`${date}T00:00:00Z`);
  let a = day + (rising ? 0 : 12) * 3_600_000, b = day + (rising ? 12 : 24) * 3_600_000;
  for(let i=0;i<32;i++) {
    const m=(a+b)/2, above=solarPosition(m)!.altitudeDeg>SUNRISE_ALTITUDE_DEG;
    if(above===rising) b=m; else a=m;
  }
  return (a+b)/2;
}
describe('Stuttgart live time',()=>{
  it.each(references)('matches independent USNO sunrise/sunset on %s within two minutes',(date,rise,set)=>{
    const errs = [Math.abs(crossing(date,true)-Date.parse(`${date}T${rise}:00Z`))/60000,
      Math.abs(crossing(date,false)-Date.parse(`${date}T${set}:00Z`))/60000];
    console.info('USNO rise/set error (min)',date,errs.map(e=>e.toFixed(2)));
    expect(errs[0]).toBeLessThan(2); expect(errs[1]).toBeLessThan(2);
  });
  it('uses Europe/Berlin civil time including spring and autumn transitions',()=>{
    expect(formatStuttgartTime(Date.parse('2026-03-29T00:59:00Z'))).toBe('01:59');
    expect(formatStuttgartTime(Date.parse('2026-03-29T01:00:00Z'))).toBe('03:00');
    expect(formatStuttgartTime(Date.parse('2026-10-25T00:59:00Z'))).toBe('02:59');
    expect(formatStuttgartTime(Date.parse('2026-10-25T01:00:00Z'))).toBe('02:00');
  });
  it('places the sun east in the morning, west in the evening, south at noon',()=>{
    const rise=solarPosition(Date.parse('2026-03-20T05:30:00Z'))!, noon=solarPosition(Date.parse('2026-03-20T11:31:00Z'))!, set=solarPosition(Date.parse('2026-03-20T17:30:00Z'))!;
    expect(rise.direction[0]).toBeGreaterThan(.9); expect(set.direction[0]).toBeLessThan(-.9); expect(noon.direction[2]).toBeGreaterThan(0);
    for (const p of [rise,noon,set]) expect(Math.hypot(...p.direction)).toBeCloseTo(1,10);
  });
  it('ramps direct light, windows and headlights smoothly from night through dusk to day',()=>{
    const midnight=Date.parse('2026-03-20T00:00:00Z');
    const states=Array.from({length:721},(_,i)=>getSolarState(midnight+i*60000));
    expect(states[0].phase).toBe('night'); expect(states.at(-1)!.phase).toBe('day');
    expect(states.some(s=>s.phase==='dusk')).toBe(true);
    for(let i=1;i<states.length;i++) {
      const a=states[i-1], b=states[i];
      expect(Math.abs(a.light.sun.intensity-b.light.sun.intensity)).toBeLessThan(.08);
      expect(Math.abs(a.light.windows-b.light.windows)).toBeLessThan(.04);
      expect(Math.abs(a.headlights-b.headlights)).toBeLessThan(.05);
      if(a.phase===b.phase) expect(b.light.sky).toBe(a.light.sky);
      expect(b.renderDirection[1]).toBeGreaterThan(0);
    }
  });
  it('keeps existing manual day/night presets and uses safe daylight for bad clocks',()=>{
    const date=Date.parse('2026-06-21T12:00Z');
    expect(getSolarState(date,'day').light).toBe(LIGHT.day);
    expect(getSolarState(date,'night').light).toBe(LIGHT.night);
    expect(getSolarState(date,'dusk').phase).toBe('dusk');
    for(const bad of [NaN,Infinity,-1,0,9e15]) {
      const x=getSolarState(bad); expect(x.valid).toBe(false); expect(x.phase).toBe('day'); expect(x.light).toBe(LIGHT.day);
      expect(solarPosition(bad)).toBeNull();
    }
  });
});
