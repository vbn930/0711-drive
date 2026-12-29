import {afterEach, describe, expect, it, vi} from 'vitest';
import {
  createLiveWeatherClient, mapWeatherCode, parseWeatherResponse, WEATHER_EXPIRE_MS, WEATHER_POLL_MS,
  WEATHER_REQUEST_URL, WEATHER_STALE_MS, WEATHER_TIMEOUT_MS,
} from '../../src/app/liveWeather.ts';

const START = Date.parse('2026-12-29T15:15:00Z');
const gate = {enabled:true,visible:true,online:true};
function payload(time = START, code: unknown = 63) {
  return {latitude:48.7532,longitude:9.11505,utc_offset_seconds:0,timezone:'GMT',
    current_units:{time:'unixtime',interval:'seconds',weather_code:'wmo code'},
    current:{time:time/1000,interval:900,weather_code:code}};
}
function reply(body:unknown,ok=true) {return new Response(JSON.stringify(body),{status:ok?200:500});}
const flush=async()=>{for(let i=0;i<24;i++)await Promise.resolve();};
function setup(fetchImpl = vi.fn(async (_url:string,_init:RequestInit)=>reply(payload()))) {
  let wall=START, mono=0;
  const client=createLiveWeatherClient({fetchImpl,now:()=>wall,monotonicNow:()=>mono});
  return {client,fetchImpl,advance:(ms:number)=>{wall+=ms;mono+=ms;},setWall:(ms:number)=>{wall=ms;},setMono:(ms:number)=>{mono=ms;}};
}
afterEach(()=>{vi.useRealTimers();vi.restoreAllMocks();});

describe('Open-Meteo live forecast',()=>{
  it('pins the externally specified cadence and age boundaries, independent of production constants',()=>{
    expect(WEATHER_POLL_MS).toBe(900_000);
    expect(WEATHER_STALE_MS).toBe(1_800_000);
    expect(WEATHER_EXPIRE_MS).toBe(7_200_000);
    expect(WEATHER_TIMEOUT_MS).toBe(8_000);
  });
  it('maps every documented WMO code to a bounded intensity and expected kind',()=>{
    const groups = {clear:[0],cloudy:[1,2,3],fog:[45,48],rain:[51,53,55,56,57,61,63,65,66,67,80,81,82,95,96,97,99],snow:[71,73,75,77,85,86]};
    for(const [kind,codes] of Object.entries(groups))for(const code of codes){const value=mapWeatherCode(code)!;expect(value.kind).toBe(kind);expect(value.intensity).toBeGreaterThanOrEqual(0);expect(value.intensity).toBeLessThanOrEqual(1);}
    expect(Object.values(groups).flat()).toHaveLength(29);
    expect(mapWeatherCode(65)!.intensity).toBe(1);expect(mapWeatherCode(75)!.intensity).toBe(1);
    expect(mapWeatherCode(51)!.intensity).toBeLessThan(mapWeatherCode(65)!.intensity);
    for(const code of [null,undefined,'63',NaN,Infinity,-1,4,50,62,98,63.5])expect(mapWeatherCode(code)).toBeNull();
  });
  it('validates current fields, coordinates, units, clock and source time',()=>{
    expect(parseWeatherResponse(payload(),START)).toMatchObject({kind:'rain',code:63,sourceTimeMs:START});
    for(const bad of [null,[],{}, {...payload(),error:true},{...payload(),latitude:0},
      {...payload(),longitude:Infinity},{...payload(),timezone:'Europe/Berlin'},{...payload(),timezone:{toString:null}},{...payload(),utc_offset_seconds:3600},
      {...payload(),current_units:{time:'iso8601'}}, {...payload(),current:{...payload().current,interval:0}},
      {...payload(),current:{...payload().current,time:'123'}},payload(START,999),payload(START,NaN),
      payload(START-WEATHER_EXPIRE_MS),payload(START+6*60000)])expect(parseWeatherResponse(bad,START)).toBeNull();
    for(const clock of [0,Infinity,NaN,START+24*3600000,START-24*3600000])expect(parseWeatherResponse(payload(),clock)).toBeNull();
  });
  it('starts without awaiting, sends only fixed public coordinates and polls no more often than 15 minutes',async()=>{
    const t=setup();try {
      expect(t.client.snapshot().status).toBe('off');
      expect(t.client.tick(gate)).toMatchObject({status:'fallback',kind:'clear'});
      expect(t.fetchImpl).toHaveBeenCalledOnce();
      const [url,init]=t.fetchImpl.mock.calls[0];
      expect(url).toBe(WEATHER_REQUEST_URL);expect(new URL(url).searchParams.get('latitude')).toBe('48.75');expect(new URL(url).searchParams.get('longitude')).toBe('9.10');
      expect(init).toMatchObject({credentials:'omit',referrerPolicy:'no-referrer',method:'GET'});
      await flush();expect(t.client.snapshot()).toMatchObject({status:'live',kind:'rain',sourceTimeMs:START,ageMs:0});
      t.advance(WEATHER_POLL_MS-1);for(let i=0;i<30;i++)t.client.tick(gate);expect(t.fetchImpl).toHaveBeenCalledTimes(1);
      t.advance(1);t.client.tick(gate);expect(t.fetchImpl).toHaveBeenCalledTimes(2);
    } finally {t.client.dispose();}
  });
  it('never sends in disabled, hidden, offline or hard test mode; becoming visible starts the first poll',async()=>{
    const t=setup(), fetchImpl=vi.fn(async()=>reply(payload())), test=createLiveWeatherClient({fetchImpl,testMode:true});
    try {
      for(const gates of [{...gate,enabled:false},{...gate,visible:false},{...gate,online:false}])expect(t.client.tick(gates).kind).toBe('clear');
      for(let i=0;i<4;i++){test.tick(gate);t.advance(WEATHER_POLL_MS);}
      expect(t.fetchImpl).not.toHaveBeenCalled();expect(fetchImpl).not.toHaveBeenCalled();expect(test.snapshot().status).toBe('off');
      t.client.tick(gate);expect(t.fetchImpl).toHaveBeenCalledOnce();
    } finally {t.client.dispose();test.dispose();}
  });
  it('retains the last good forecast on HTTP, malformed response, JSON failure or network error, then expires it',async()=>{
    const t=setup();try{
      t.client.tick(gate);await flush();expect(t.client.snapshot().status).toBe('live');
      t.fetchImpl.mockResolvedValueOnce(reply({},false));t.advance(WEATHER_POLL_MS);t.client.tick(gate);await flush();expect(t.client.snapshot().kind).toBe('rain');
      t.fetchImpl.mockResolvedValueOnce(reply(payload(START,999)));t.advance(WEATHER_POLL_MS);t.client.tick(gate);await flush();
      expect(t.client.snapshot()).toMatchObject({status:'stale',lastUpdatedMs:START,ageMs:WEATHER_STALE_MS});
      t.fetchImpl.mockResolvedValueOnce(new Response('{bad json'));t.advance(WEATHER_POLL_MS);t.client.tick(gate);await flush();expect(t.client.snapshot().kind).toBe('rain');
      t.fetchImpl.mockRejectedValueOnce(new Error('offline'));t.advance(WEATHER_POLL_MS);t.client.tick(gate);await flush();expect(t.client.snapshot().kind).toBe('rain');
      t.advance(WEATHER_EXPIRE_MS-4*WEATHER_POLL_MS-1);expect(t.client.snapshot().status).toBe('stale');
      t.advance(1);expect(t.client.snapshot()).toMatchObject({status:'fallback',kind:'clear',lastUpdatedMs:null});
    } finally {t.client.dispose();}
  });
  it('ages from forecast validity, not response receipt; stale and expiry boundaries are exact',async()=>{
    const t=setup(vi.fn(async()=>reply(payload(START-10*60000,71))));try{
      t.client.tick(gate);await flush();expect(t.client.snapshot()).toMatchObject({status:'live',kind:'snow',ageMs:10*60000});
      t.advance(WEATHER_STALE_MS-10*60000-1);expect(t.client.snapshot().status).toBe('live');
      t.advance(1);expect(t.client.snapshot().status).toBe('stale');
      t.advance(WEATHER_EXPIRE_MS-WEATHER_STALE_MS);expect(t.client.snapshot().status).toBe('fallback');
    } finally {t.client.dispose();}
  });
  it('aborts on timeout even when the network ignores the signal, rejects late results, then retries on cadence',async()=>{
    vi.useFakeTimers();let complete!: (value:ReturnType<typeof reply>)=>void;
    const first=new Promise<ReturnType<typeof reply>>(resolve=>{complete=resolve;});
    const fetchImpl=vi.fn(async (_url:string,_init:RequestInit)=>first);
    const t=setup(fetchImpl);try{
      t.client.tick(gate);const signal=fetchImpl.mock.calls[0][1].signal!;
      await vi.advanceTimersByTimeAsync(WEATHER_TIMEOUT_MS);expect(signal.aborted).toBe(true);
      t.client.tick(gate);expect(fetchImpl).toHaveBeenCalledOnce();expect(t.client.snapshot().status).toBe('fallback');
      t.advance(WEATHER_POLL_MS);fetchImpl.mockResolvedValueOnce(reply(payload(START+WEATHER_POLL_MS,75)));
      t.client.tick(gate);await flush();expect(t.client.snapshot().kind).toBe('snow');
      complete(reply(payload(START+WEATHER_POLL_MS,65)));await flush();expect(t.client.snapshot().kind).toBe('snow');
    } finally {t.client.dispose();}
  });
  it('times out a hung JSON body and aborts in-flight on hide, disable and disposal without accepting late results',async()=>{
    vi.useFakeTimers();
    const fetchImpl=vi.fn(async (_url:string,_init:RequestInit)=>new Response(new ReadableStream({pull:()=>new Promise<void>(()=>{})})));
    const t=setup(fetchImpl);try{
      t.client.tick(gate);await flush();await vi.advanceTimersByTimeAsync(WEATHER_TIMEOUT_MS);
      expect(fetchImpl.mock.calls[0][1].signal!.aborted).toBe(true);
      for(const stops of [{...gate,visible:false},{...gate,enabled:false},{...gate,online:false}]){
        t.advance(WEATHER_POLL_MS);t.client.tick(gate);const signal=fetchImpl.mock.calls.at(-1)![1].signal!;t.client.tick(stops);expect(signal.aborted).toBe(true);
      }
      t.advance(WEATHER_POLL_MS);t.client.tick(gate);const signal=fetchImpl.mock.calls.at(-1)![1].signal!;t.client.dispose();expect(signal.aborted).toBe(true);expect(t.client.tick(gate).status).toBe('off');
    } finally {t.client.dispose();}
  });
  it('ignores a valid response that arrives after the page is hidden or the setting is disabled',async()=>{
    let complete!: (value:ReturnType<typeof reply>)=>void;
    const request=new Promise<ReturnType<typeof reply>>(resolve=>{complete=resolve;});
    const t=setup(vi.fn(async (_url:string,_init:RequestInit)=>request));try{
      t.client.tick(gate);const signal=t.fetchImpl.mock.calls[0][1].signal!;
      t.client.tick({...gate,visible:false});expect(signal.aborted).toBe(true);
      complete(reply(payload(START,75)));await flush();expect(t.client.snapshot().status).toBe('fallback');
      t.client.tick({...gate,enabled:false});expect(t.client.snapshot().status).toBe('off');
      t.client.tick(gate);expect(t.fetchImpl).toHaveBeenCalledOnce();expect(t.client.snapshot().status).toBe('fallback');
    } finally {t.client.dispose();}
  });
  it('never lets wrong or rewound clocks renew data or accelerate the network cadence',async()=>{
    const t=setup();try{
      t.setWall(0);expect(t.client.tick(gate).status).toBe('fallback');expect(t.fetchImpl).not.toHaveBeenCalled();
      t.setWall(START);t.client.tick(gate);await flush();expect(t.client.snapshot().status).toBe('live');
      t.setWall(START-24*3600000);expect(t.client.tick(gate).status).toBe('fallback');expect(t.fetchImpl).toHaveBeenCalledOnce();
      t.setWall(START+24*3600000);expect(t.client.tick(gate).status).toBe('fallback');expect(t.fetchImpl).toHaveBeenCalledOnce();
      t.setWall(START);t.advance(WEATHER_POLL_MS);t.client.tick(gate);await flush();expect(t.fetchImpl).toHaveBeenCalledTimes(2);
      t.setMono(-1);expect(t.client.tick(gate).status).toBe('fallback');expect(t.fetchImpl).toHaveBeenCalledTimes(2);
    } finally {t.client.dispose();}
  });
});

describe('forecast byte limit',()=>{
  const limit=64*1024;
  function oversized(header:boolean, size=limit+1){
    const prefix=JSON.stringify({...payload(),pad:''}).slice(0,-2),suffix='"}';
    const bytes=new TextEncoder().encode(prefix+'x'.repeat(size-prefix.length-suffix.length)+suffix);
    let offset=0, reads=0, canceled=false;
    // Deliberately offer another chunk after the oversize threshold so the
    // new client must cancel immediately, not parse the whole stream first.
    const stream=new ReadableStream<Uint8Array>({
      pull(controller){
        reads++;
        if(offset<bytes.length){const end=Math.min(offset+16384,bytes.length);controller.enqueue(bytes.subarray(offset,end));offset=end;}
        else controller.close();
      },cancel(){canceled=true;},
    },{highWaterMark:0});
    return {response:new Response(stream,{headers:header?{'Content-Length':String(size)}:{}}),state:()=>({reads,canceled})};
  }
  for(const header of [true,false])it(`rejects a valid oversized JSON forecast ${header?'with':'without'} Content-Length without reading the whole response`,async()=>{
    const response=oversized(header);
    const t=setup(vi.fn(async()=>response.response));try{
      t.client.tick(gate);await flush();
      expect(t.client.snapshot().status).toBe('fallback');
      expect(response.state()).toEqual({reads:header?0:5,canceled:true});
    }finally{t.client.dispose();}
  });
  it('accepts a response exactly at the 64 KiB limit',async()=>{
    const r=oversized(false,limit);const t=setup(vi.fn(async()=>r.response));try{
      t.client.tick(gate);await flush();expect(t.client.snapshot()).toMatchObject({status:'live',kind:'rain'});
      expect(r.state()).toEqual({reads:5,canceled:false});
    }finally{t.client.dispose();}
  });
});
