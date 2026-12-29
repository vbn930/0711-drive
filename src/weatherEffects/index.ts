import * as THREE from 'three';

export type WeatherKind = 'clear' | 'cloudy' | 'fog' | 'rain' | 'snow';
export interface WeatherState { kind: WeatherKind; intensity: number }
export interface CameraPosition { readonly x: number; readonly y: number; readonly z: number }
export interface WeatherEffectsOptions {
  /** Time to settle about 95% of a state change. */
  transitionSeconds?: number;
  quality?: number;
  seed?: number;
  /** Override system preference in a deterministic test/demo. */
  reducedMotion?: boolean;
  /** Optional allocation-free callback, called about 10 Hz. It may read a
   *  precomputed roof/bridge lookup grid; do not raycast per particle. */
  isSheltered?: (camera: CameraPosition) => boolean;
}
export interface WeatherAppearance { readonly overcast:number; readonly wet:number; readonly snow:number; readonly haze:number }
export interface WeatherEffects {
  set(state: WeatherState): void;
  update(dt: number, cameraPosition: CameraPosition, speedMps?:number): void;
  setProfile(profile:'desktop'|'mobile'):void;
  appearance():WeatherAppearance;
  /** Bits: Mensa=1, station near=2/far=4, IZ=8, ETI passage=16. */
  setCoverActive(mask:number):void;
  setQuality(level: number): void;
  /** Unmodified quality-controller distances, not already weathered values. */
  setFogBase(near: number, far: number): void;
  /** Call after the time-of-day system changes the background color. */
  setBackgroundBase(color: THREE.Color): void;
  setLight(brightness: number): void;
  /** Precompile the actual instanced geometries while the loading UI is up. */
  prepare(renderer: Pick<THREE.WebGLRenderer, 'compile' | 'compileAsync'>, camera: THREE.Camera): Promise<void>;
  dispose(): void;
}

const RAIN_COUNTS = [400, 650, 950, 1400] as const;
const SNOW_COUNTS = [350, 600, 900, 1400] as const;
const EPS = 0.001;
const WIDTH = 18, HEIGHT = 16;
const SNOW_WIDTH = 22, SNOW_HEIGHT = 10;
const MOBILE_COUNTS=[250,400,700,1000] as const;
const clamp = (n: number) => Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0;
const wrap = (n: number, period: number) => ((n % period) + period) % period;

const vertexShader = /* glsl */ `
  attribute vec4 seed;
  uniform vec3 cameraWorld, phase, phaseRain, phaseSnow;
  uniform vec4 coverModes;
  uniform float strength, sizeY, sizeX, speed, mixed, rainShare;
  uniform float isSnow;
  uniform vec3 volume, volumeSnow;
  varying vec2 vUV;
  varying float vAlpha, vDepth, vSnow;
  bool rect(vec2 p,vec2 a,vec2 b){return all(greaterThanEqual(p,a))&&all(lessThanEqual(p,b));}
  float cross2(vec2 a,vec2 b){return a.x*b.y-a.y*b.x;}
  bool side(vec2 a,vec2 b,vec2 p){return cross2(b-a,p-a)>=0.;}
  float segY(float r,float r0,float r1,float y0,float y1){return mix(y0,y1,clamp((r-r0)/(r1-r0),0.,1.));}
  // A tiny world-space, height-aware lookup of actual covered spans; no GPU texture.
  // Local rectangles transformed from rendered Mensa and IZ meshes, exact station roof rings.
  bool shelteredParticle(vec3 p){
    if(coverModes.x>.5){vec2 d=p.xz-vec2(-417.,-271.);vec2 q=vec2(dot(d,vec2(.997624544,.068885908)),dot(d,vec2(-.068885908,.997624544)));
      if(p.y<3.86&&(rect(q,vec2(-41.,-20.1),vec2(-28.1,18.5))||rect(q,vec2(-44.2,2.6),vec2(-41.,18.5))))return true;
      if(p.y<3.85&&rect(q,vec2(-53.5,28.2),vec2(-15.,31.2)))return true;
    }
    if(coverModes.z>.5&&p.y<4.82){vec2 d=p.xz-vec2(-510.864057,-63.182240);vec2 q=vec2(dot(d,vec2(-.111956236,-.993713138)),dot(d,vec2(.993713138,-.111956236)));if(rect(q,vec2(0.,-1.125),vec2(36.238412,1.125)))return true;}
    if(coverModes.y>.5){vec2 q=p.xz-vec2(-251.85,-207.35);float r=length(q);bool near=coverModes.y>1.5;
      if(r<13.1){float n=near?32.:20.;float k=6.28318530718/n;float angle=r<.0001?0.:atan(q.x,-q.y);float a=mod(angle-.07679448709,k)-.5*k;float rho=r*cos(a)/cos(.5*k);float h=0.;
        if(rho<=.5){if(near||r<.2)h=8.75;}
        else if(rho<=10.2){if(!near)h=segY(rho,.5,10.2,8.75,9.6);else if(rho<=2.85)h=segY(rho,.5,2.85,8.75,9.01);else if(rho<=5.15)h=segY(rho,2.85,5.15,9.01,9.25);else if(rho<=7.65)h=segY(rho,5.15,7.65,9.25,9.49);else h=segY(rho,7.65,10.2,9.49,9.6);}
        else if(rho<=11.9)h=segY(rho,10.2,11.9,9.6,10.55);else if(rho<=12.95)h=segY(rho,11.9,12.95,10.55,9.58);
        if(h>0.&&p.y<h-.02)return true;
      }
      if(near&&p.y<3.98){vec2 a=vec2(-6.858589,7.617234),b=vec2(-4.653403,9.132817),c=vec2(-6.9,14.3),d=vec2(-7.8,12.2);if(side(a,b,q)&&side(b,c,q)&&side(c,d,q)&&side(d,a,q))return true;}
    }
    // ETI passage lining, common to near/far. Its exact source local polygon
    // and y9.50 soffit come from the delivered ETI model, not an all-building AABB.
    if(coverModes.w>.5&&p.y<9.48){
      vec2 d=p.xz-vec2(-322.,-310.);vec2 q=vec2(dot(d,vec2(.997722110,.067458068)),dot(d,vec2(-.067458068,.997722110)));
      vec2 a=vec2(57.426448,28.691313),b=vec2(64.723235,28.796891),c=vec2(64.723235,44.524433),e=vec2(57.426448,44.514494);
      if(side(a,b,q)&&side(b,c,q)&&side(c,e,q)&&side(e,a,q))return true;
    }
    return false;
  }
  // The billboard vertices are displaced in view space, so transform their
  // half extents into world space using the orthonormal view basis. If the
  // quad even partly enters a covered span, suppress the entire particle.
  // This is conservative at roof edges, but prevents long rain tips below
  // a soffit even when the particle's center remains above it.
  vec3 worldOffset(vec2 v){
    return vec3(dot(viewMatrix[0].xy,v),dot(viewMatrix[1].xy,v),dot(viewMatrix[2].xy,v));
  }
  // Broad phase in the view-centred particle volume. Its horizontal half
  // extent is 9 m for rain (<=12.73 m after rotation), 11 m for snow
  // (<=15.56 m); longest possible rain billboard
  // half-length is 1.51 m. Expand cover bounds by >=16 m horizontally and
  // >=10 m vertically. This avoids extra corner tests on ordinary roads.
  bool potentialCover(){
    vec3 p=cameraWorld;
    if(coverModes.x>.5&&p.y<15.5){vec2 d=p.xz-vec2(-417.,-271.);vec2 q=vec2(dot(d,vec2(.997624544,.068885908)),dot(d,vec2(-.068885908,.997624544)));if(rect(q,vec2(-69.5,-36.1),vec2(1.,47.2)))return true;}
    if(coverModes.z>.5&&p.y<16.){vec2 d=p.xz-vec2(-510.864057,-63.182240);vec2 q=vec2(dot(d,vec2(-.111956236,-.993713138)),dot(d,vec2(.993713138,-.111956236)));if(rect(q,vec2(-16.,-17.125),vec2(52.238412,17.125)))return true;}
    if(coverModes.y>.5&&p.y<22.&&length(p.xz-vec2(-251.85,-207.35))<34.)return true;
    if(coverModes.w>.5&&p.y<21.){vec2 d=p.xz-vec2(-322.,-310.);vec2 q=vec2(dot(d,vec2(.997722110,.067458068)),dot(d,vec2(-.067458068,.997722110)));if(rect(q,vec2(41.,12.),vec2(81.,61.)))return true;}
    return false;
  }
  bool shelteredQuad(vec3 p,vec2 halfX,vec2 halfY){
    if(!potentialCover())return false;
    if(shelteredParticle(p))return true;
    vec3 x=worldOffset(halfX),y=worldOffset(halfY);
    return shelteredParticle(p-y)||shelteredParticle(p+y)||
      shelteredParticle(p-x-y)||shelteredParticle(p+x-y)||
      shelteredParticle(p-x+y)||shelteredParticle(p+x+y);
  }
  void main() {
    float allocation=fract(dot(seed.xyz,vec3(19.51,73.17,37.41)));
    float snowKind=mixed>.5?step(rainShare,allocation):isSnow;
    vec3 movement=mixed>.5?mix(phaseRain,phaseSnow,snowKind):phase;
    // Translation of camera does not translate the particles: it changes only
    // which representative of the fixed world-periodic field fits in the box.
    vec3 extent=mix(volume,volumeSnow,snowKind);
    vec3 p = mod(seed.xyz * extent + movement - cameraWorld + extent * 0.5, extent)
           - extent * 0.5 + cameraWorld;
    vec3 local = p - cameraWorld;
    float rim = max(max(abs(local.x) / (extent.x*.5), abs(local.z)/(extent.z*.5)), abs(local.y)/(extent.y*.5));
    float fade = 1.0 - smoothstep(.72, .98, rim);
    float dist = length(local);
    fade *= smoothstep(mix(.8,1.3,snowKind), mix(2.4,2.7,snowKind), dist);
    float coverage = smoothstep(seed.w*.6, seed.w*.6 + .4, strength);
    float blendFade=mixed>.5 && rainShare>.001&&rainShare<.999?smoothstep(0.,.07,abs(allocation-rainShare)):1.;
    vAlpha = strength * fade * coverage * blendFade;
    vSnow=snowKind;
    vec4 center = viewMatrix * vec4(p,1.0);
    // Camera-facing thin streak or soft flake. Rain's long axis is projected
    // world vertical (slight wind tilt); flakes are screen-facing.
    vec3 axis = normalize((viewMatrix * vec4(0.10, 1.0, 0.025, 0.0)).xyz);
    vec2 projected = axis.xy;
    float len = length(projected);
    projected = len > .001 ? projected/len : vec2(0.,1.);
    vec2 vertical = mix(projected, vec2(0.,1.), snowKind);
    vec2 horizontal = vec2(vertical.y, -vertical.x);
    float variation = mix(.70,1.30,seed.w);
    float w=mixed>.5?mix(.047,.085,snowKind):sizeX;
    float h=(mixed>.5?mix(1.0,.085,snowKind):sizeY) + (1.-snowKind)*min(speed,40.)*.033;
    vec2 halfX=horizontal*(w*.5*variation),halfY=vertical*(h*.5*variation);
    if(vAlpha>.002&&shelteredQuad(p,halfX,halfY))vAlpha=0.;
    center.xy += position.x * 2. * halfX + position.y * 2. * halfY;
    vDepth = -center.z;
    vUV = uv;
    gl_Position = projectionMatrix * center;
  }
`;
const fragmentShader = /* glsl */ `
  uniform float light, fogNear, fogFar;
  uniform vec3 fogColor;
  varying vec2 vUV;
  varying float vAlpha, vDepth, vSnow;
  void main() {
    float x = abs(vUV.x*2.0-1.0);
    float y = abs(vUV.y*2.0-1.0);
    float streak = (1.0-smoothstep(.15,1.0,x)) * (1.0-smoothstep(.48,1.0,y));
    float flake = 1.0 - smoothstep(.35,1.0,length(vUV*2.0-1.0));
    float fog = smoothstep(fogNear, max(fogNear+.01,fogFar), vDepth);
    float alpha = vAlpha * mix(streak*.86, flake*.95, vSnow) * (1.0-fog);
    if(alpha < .002) discard;
    vec3 tint = mix(vec3(.58,.68,.79), vec3(.91,.94,1.), vSnow);
    gl_FragColor = vec4(mix(tint*light,fogColor,fog),alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

function seeded(seed: number) {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}
function createParticleMesh(kind:'rain'|'snow'|'mixed', seed: number, fog: THREE.Fog) {
  const snow=kind==='snow', mixed=kind==='mixed';
  const count = mixed ? MOBILE_COUNTS[3] : snow ? SNOW_COUNTS[3] : RAIN_COUNTS[3];
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([
    -.5,-.5,0, .5,-.5,0, .5,.5,0, -.5,.5,0
  ], 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute([0,0,1,0,1,1,0,1], 2));
  geometry.setIndex([0,1,2,0,2,3]);
  const values = new Float32Array(count*4), rand = seeded(seed);
  for (let i=0;i<values.length;i++) values[i]=rand();
  const attr = new THREE.InstancedBufferAttribute(values,4);
  attr.setUsage(THREE.StaticDrawUsage);
  geometry.setAttribute('seed', attr);
  geometry.instanceCount = count;
  const uniforms = {
    cameraWorld: { value: new THREE.Vector3() }, phase: { value: new THREE.Vector3() },
    phaseRain:{value:new THREE.Vector3()},phaseSnow:{value:new THREE.Vector3()},coverModes:{value:new THREE.Vector4()},
    volume: { value: new THREE.Vector3(WIDTH,HEIGHT,WIDTH) },
    volumeSnow: { value: new THREE.Vector3(SNOW_WIDTH,SNOW_HEIGHT,SNOW_WIDTH) },
    strength: { value: 0 }, sizeX: { value: snow ? .085 : .047 }, sizeY: { value: snow ? .085 : 1.0 },
    mixed:{value:mixed?1:0},rainShare:{value:1},speed:{value:0},
    isSnow: { value: snow ? 1 : 0 }, light: { value: 1.0 },
    fogColor: { value: fog.color }, fogNear: { value: fog.near }, fogFar: { value: fog.far },
  };
  const material = new THREE.ShaderMaterial({
    uniforms, vertexShader, fragmentShader, transparent: true, depthTest: true,
    depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true,
  });
  const mesh = new THREE.Mesh(geometry,material);
  mesh.name = 'weather-'+kind;
  mesh.frustumCulled = false; mesh.visible = false; mesh.renderOrder = 20;
  return { mesh, geometry, material, uniforms };
}

export function createWeatherEffects(scene: THREE.Scene, options: WeatherEffectsOptions = {}): WeatherEffects {
  const originalFog = scene.fog;
  if (originalFog && !(originalFog instanceof THREE.Fog)) throw new Error('WeatherEffects uses the existing linear THREE.Fog');
  const fog = originalFog ?? new THREE.Fog(0xcce0ef, 130, 300);
  if (!originalFog) scene.fog = fog;
  const background = scene.background instanceof THREE.Color ? scene.background : null;
  const backgroundBase = background?.clone();
  let baseNear = fog.near, baseFar = fog.far;
  const transition = Number.isFinite(options.transitionSeconds) && (options.transitionSeconds ?? 0) > 0
    ? options.transitionSeconds! : 3;
  const rain = createParticleMesh('rain', options.seed ?? 9457, fog);
  const snow = createParticleMesh('snow', (options.seed ?? 9457) ^ 0xab183f1d, fog);
  const mobile = createParticleMesh('mixed', (options.seed ?? 9457) ^ 0x7d27be01, fog);
  mobile.uniforms.phaseRain.value=rain.uniforms.phase.value;
  mobile.uniforms.phaseSnow.value=snow.uniforms.phase.value;
  const coverModes=new THREE.Vector4();
  for(const p of [rain,snow,mobile])p.uniforms.coverModes.value=coverModes;
  scene.add(rain.mesh, snow.mesh,mobile.mesh);
  let profile:'desktop'|'mobile'='desktop';
  const appearance={overcast:0,wet:0,snow:0,haze:0};
  let disposed = false, rainTarget = 0, snowTarget = 0, fogTarget = 0, cloudTarget=0, cloudValue=0;
  let rainValue = 0, snowValue = 0, haze = 0, shelterTimer = 0, shelter = 1, shelterTarget = 1;
  let light = 1;
  let i=3;
  const motionQuery = options.reducedMotion === undefined && typeof window !== 'undefined'
    ? window.matchMedia?.('(prefers-reduced-motion: reduce)') : undefined;
  let reducedMotion = options.reducedMotion ?? motionQuery?.matches ?? false;
  const assignCounts = () => {
    const scale = reducedMotion ? .25 : 1;
    const cap = Math.floor(2000 * scale);
    rain.geometry.instanceCount = Math.min(Math.floor(RAIN_COUNTS[i] * scale),cap-Math.ceil(Math.floor(SNOW_COUNTS[i]*scale)*snowValue));
    snow.geometry.instanceCount=Math.min(Math.floor(SNOW_COUNTS[i]*scale),cap-rain.geometry.instanceCount);
    mobile.geometry.instanceCount=Math.floor(MOBILE_COUNTS[i]*scale);
  };
  const applyMotionPreference = (event: MediaQueryListEvent) => { reducedMotion = event.matches; assignCounts(); };
  motionQuery?.addEventListener?.('change', applyMotionPreference);
  const applyQuality = (level: number) => {
    i = Number.isFinite(level) ? Math.max(0,Math.min(3,Math.round(level))) : 3;
    assignCounts();
  };
  applyQuality(options.quality ?? 3);
  function updateParticle(p: typeof rain, strength: number, dt: number, pos: CameraPosition, snowing: boolean, speed:number) {
    const u = p.uniforms, phase = u.phase.value;
    // Each axis phase is bounded modulo its volume period: no large time/float
    // drift and no phase jump when the phase wraps.
    phase.x = wrap(phase.x + dt*(snowing ? .65 : 2.1), snowing?SNOW_WIDTH:WIDTH);
    phase.y = wrap(phase.y - dt*(snowing ? 1.25 : 16), snowing?SNOW_HEIGHT:HEIGHT);
    phase.z = wrap(phase.z + dt*(snowing ? .25 : .55), snowing?SNOW_WIDTH:WIDTH);
    u.cameraWorld.value.set(pos.x,pos.y,pos.z);
    u.strength.value = strength;
    u.light.value = light;
    u.fogNear.value = fog.near; u.fogFar.value = fog.far;
    u.speed.value=speed;
    p.mesh.visible = profile==='desktop'&&strength > EPS;
  }
  function applyFog() {
    // Never push the visible horizon beyond the existing streamed radius.
    // 0.0 exactly restores quality-controlled fog; strong fog closes at 42 m.
    const end = Math.min(baseFar,42);
    fog.far = baseFar + (end-baseFar)*haze;
    const begin = Math.min(baseNear,5);
    fog.near = Math.max(0,Math.min(fog.far-.01, baseNear+(begin-baseNear)*haze));
    if (background && backgroundBase) background.copy(backgroundBase).lerp(fog.color, haze);
  }
  const api: WeatherEffects = {
    set(state) {
      if (disposed) return;
      const i = clamp(state.intensity);
      cloudTarget=state.kind==='cloudy'?i:0;
      rainTarget = state.kind === 'rain' ? i : 0;
      snowTarget = state.kind === 'snow' ? i : 0;
      fogTarget = state.kind === 'fog' ? i : state.kind === 'rain' ? i*.27 :
        state.kind === 'snow' ? i*.43 : state.kind === 'cloudy' ? i*.14 : 0;
    },
    update(dt, cameraPosition, speedMps=0) {
      if (disposed || !Number.isFinite(dt) || dt < 0 ||
          !Number.isFinite(cameraPosition.x) || !Number.isFinite(cameraPosition.y) || !Number.isFinite(cameraPosition.z)) return;
      // Cap long gaps; paused/background tabs must not produce a catch-up burst.
      const step = Math.min(dt,.25), blend = 1-Math.exp(-3*step/transition);
      rainValue += (rainTarget-rainValue)*blend;
      snowValue += (snowTarget-snowValue)*blend;
      haze += (fogTarget-haze)*blend;
      cloudValue+=(cloudTarget-cloudValue)*blend;
      if (Math.abs(rainTarget-rainValue)<EPS) rainValue=rainTarget;
      if (Math.abs(snowTarget-snowValue)<EPS) snowValue=snowTarget;
      if (Math.abs(fogTarget-haze)<EPS) haze=fogTarget;
      if(Math.abs(cloudTarget-cloudValue)<EPS)cloudValue=cloudTarget;
      if (options.isSheltered) {
        shelterTimer -= step;
        if(shelterTimer<=0){shelterTarget=options.isSheltered(cameraPosition)?0:1;shelterTimer=.1;}
        shelter += (shelterTarget-shelter)*(1-Math.exp(-7*step));
        if(Math.abs(shelterTarget-shelter)<EPS)shelter=shelterTarget;
      }
      applyFog();
      const speed=Number.isFinite(speedMps)?Math.min(40,Math.abs(speedMps)):0;
      appearance.overcast=clamp(1-(1-cloudValue)*(1-.98*rainValue)*(1-.95*snowValue)*(1-.2*haze));
      appearance.wet=rainValue;appearance.snow=snowValue;appearance.haze=haze;
      assignCounts();
      const particleStep = step * (reducedMotion ? .3 : 1);
      const particleSpeed = speed * (reducedMotion ? .2 : 1);
      updateParticle(rain,rainValue*shelter,particleStep,cameraPosition,false,particleSpeed);
      updateParticle(snow,snowValue*shelter,particleStep,cameraPosition,true,particleSpeed);
      const total=rainValue+snowValue,u=mobile.uniforms;
      u.rainShare.value=total>EPS?rainValue/total:1;
      u.strength.value=clamp(total)*shelter;
      u.cameraWorld.value.set(cameraPosition.x,cameraPosition.y,cameraPosition.z);
      u.light.value=light;u.speed.value=particleSpeed;u.fogNear.value=fog.near;u.fogFar.value=fog.far;
      mobile.mesh.visible=profile==='mobile'&&u.strength.value>EPS;
    },
    setQuality(level) { if (!disposed) applyQuality(level); },
    setProfile(next) {if(!disposed)profile=next;},
    appearance(){return appearance;},
    setCoverActive(mask) {
      if(!disposed){coverModes.set(mask&1?1:0,mask&2?2:mask&4?1:0,mask&8?1:0,mask&16?1:0);}
    },
    setFogBase(near,far) {
      if(disposed || !Number.isFinite(near)||!Number.isFinite(far)||near<0||far<=near)return;
      baseNear=near;baseFar=far;applyFog();
    },
    setBackgroundBase(color) {
      if(!disposed&&backgroundBase){backgroundBase.copy(color);applyFog();}
    },
    setLight(brightness) { if(!disposed)light=clamp(brightness); },
    async prepare(renderer,camera) {
      if(disposed)return;
      const r=rain.mesh.visible,s=snow.mesh.visible,m=mobile.mesh.visible;
      rain.mesh.visible=snow.mesh.visible=mobile.mesh.visible=true;
      try{
        if(typeof renderer.compileAsync==='function') {
          try { await renderer.compileAsync(scene,camera); }
          catch { if(!disposed)renderer.compile(scene,camera); }
        } else renderer.compile(scene,camera);
      } finally { if(!disposed){rain.mesh.visible=r;snow.mesh.visible=s;mobile.mesh.visible=m;} }
    },
    dispose() {
      if(disposed)return;disposed=true;
      motionQuery?.removeEventListener?.('change', applyMotionPreference);
      rain.mesh.removeFromParent();snow.mesh.removeFromParent();mobile.mesh.removeFromParent();
      rain.geometry.dispose();rain.material.dispose();snow.geometry.dispose();snow.material.dispose();mobile.geometry.dispose();mobile.material.dispose();
      if(scene.fog===fog){if(originalFog){fog.near=baseNear;fog.far=baseFar;}else scene.fog=null;}
      if(background && backgroundBase && scene.background===background) background.copy(backgroundBase);
    },
  };
  return api;
}
