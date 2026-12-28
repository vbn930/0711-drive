import './style.css';
import * as THREE from 'three';
import campusMapRaw from './data/campus-map.json';
import type { CampusMapData } from './types/map.ts';
import { detectProfile } from './app/profile.ts';
import { collectRenderStats, type RenderStats } from './app/renderStats.ts';
import { QUALITY, type RoadPolyline, type WorldRuntime } from './contracts/app.ts';
import { toWorldMap } from './geo/coords.ts';
import { createWorldRuntime } from './world3d/index.ts';
import { createPropsLayer, createRoadLayer, createVegetation } from './layers/index.ts';
import { createCollisionWorld, createRoadInfo, withRoadSurface } from './physics/index.ts';
import { KeyboardInputManager } from './sim/input.ts';
import { GameSimulation } from './sim/simulation.ts';
import { Fleet } from './fleet/fleet.ts';
import { createFleetRig } from './fleet/render.ts';
import { ChaseCameraController } from './render/chaseCamera.ts';
import { HudController, type HudCallbacks } from './ui/hud.ts';
import { mountCampusMinimap } from './ui/campusMinimap.ts';

declare global {
  interface Window {
    __VAIHINGEN_TEST__?: Record<string, unknown>;
  }
}

function isWebGL2Available(): boolean {
  try {
    const testCanvas = document.createElement('canvas');
    const gl = testCanvas.getContext('webgl2');
    return Boolean(gl);
  } catch {
    return false;
  }
}

function validateCampusMap(data: unknown): CampusMapData {
  const m = data as Partial<CampusMapData> | null;
  if (!m || !m.meta || !m.spawn || !m.loop?.points?.length || !m.spur?.points?.length) {
    throw new Error('Bundled campus map data is missing required road geometry.');
  }
  return m as CampusMapData;
}

/** Ribbons for the 3D road layer: the closed loop and the Allmandring spur. */
function roadRibbons(map: CampusMapData): RoadPolyline[] {
  return [
    { points: map.loop.points, halfWidth: map.meta.mainRoadHalfWidth, closed: true, name: 'loop' },
    { points: map.spur.points, halfWidth: map.meta.spurRoadHalfWidth, closed: false, name: map.spur.name },
  ];
}

const NO_CALLBACKS: Omit<HudCallbacks, 'onRetryClick'> = {
  onPauseClick: () => {},
  onResumeClick: () => {},
  onResetSpawnClick: () => {},
  onCreditsToggle: () => {},
};

class DriveApp {
  /** Bumped on dispose so a boot still loading is abandoned. */
  private generation = 0;
  private disposers: Array<() => void> = [];
  private rafId: number | null = null;
  private frameTimesMs: number[] = [];
  private rendererInfo = 'unknown';

  private fail(title: string, message: string): void {
    this.dispose();
    this.setLoading(false);
    const hud = new HudController(null, { ...NO_CALLBACKS, onRetryClick: () => void this.start() });
    this.disposers.push(() => hud.dispose());
    hud.showError(title, message);
  }

  private setLoading(loading: boolean): void {
    document.getElementById('loading-overlay')?.classList.toggle('hidden', !loading);
  }

  async start(): Promise<void> {
    this.dispose();
    document.getElementById('error-overlay')?.classList.add('hidden');
    this.setLoading(true);
    try {
      await this.boot();
    } catch (err) {
      console.error(err);
      this.fail('0711 Drive could not start', err instanceof Error ? err.message : String(err));
    }
  }

  private async boot(): Promise<void> {
    const generation = this.generation;
    const stale = () => generation !== this.generation;
    const host = document.getElementById('canvas-host')!;
    host.innerHTML = '';

    const mapData = validateCampusMap(campusMapRaw);
    const worldMap = toWorldMap(mapData);

    if (!isWebGL2Available()) {
      this.fail(
        'WebGL2 is unavailable',
        '0711 Drive requires WebGL2 to render the 3D campus. Please enable hardware acceleration or use a WebGL2-capable browser, then click Retry.',
      );
      return;
    }

    const profile = detectProfile(window);
    const quality = QUALITY[profile];
    const renderer = new THREE.WebGLRenderer({
      antialias: quality.antialias,
      powerPreference: 'high-performance',
    });
    this.disposers.push(() => renderer.dispose());
    const pixelRatio = () => Math.min(window.devicePixelRatio || 1, quality.dprCap);
    renderer.setPixelRatio(pixelRatio());
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.shadowMap.enabled = quality.shadows;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.06;
    // three resets its counters after the shadow pass; reset by hand so stats include it.
    renderer.info.autoReset = false;
    host.appendChild(renderer.domElement);

    // Record WebGL renderer info for diagnostics
    const gl = renderer.getContext();
    const debugExt = gl.getExtension('WEBGL_debug_renderer_info');
    this.rendererInfo = debugExt
      ? String(gl.getParameter(debugExt.UNMASKED_RENDERER_WEBGL))
      : String(gl.getParameter(gl.RENDERER));

    const assetBase = new URL('world/', document.baseURI).href;
    const runtime: WorldRuntime = await createWorldRuntime({
      assetBase,
      profile,
      maxAnisotropy: renderer.capabilities.getMaxAnisotropy(),
    });
    if (stale()) {
      runtime.dispose();
      return;
    }
    this.disposers.push(() => runtime.dispose());

    const vegetation = await createVegetation(assetBase, runtime.heights, profile);
    if (stale()) {
      vegetation.layer.dispose();
      return;
    }
    const props = createPropsLayer(worldMap, runtime.heights);
    // The runtime owns the layers from here and disposes them with itself.
    runtime.addLayer(createRoadLayer(roadRibbons(worldMap), runtime.heights));
    runtime.addLayer(vegetation.layer);
    runtime.addLayer(props.layer);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xbcd8ee);
    scene.fog = new THREE.Fog(0xcce0ef, quality.fogNearM, quality.fogFarM);
    scene.add(runtime.root);

    scene.add(new THREE.HemisphereLight(0xdbeafe, 0x5c7c52, 0.92));
    const sunLight = new THREE.DirectionalLight(0xfff4dc, 1.85);
    sunLight.castShadow = quality.shadows;
    sunLight.shadow.mapSize.set(1024, 1024);
    sunLight.shadow.camera.near = 10;
    sunLight.shadow.camera.far = 260;
    const shadowRange = 75;
    sunLight.shadow.camera.left = -shadowRange;
    sunLight.shadow.camera.right = shadowRange;
    sunLight.shadow.camera.top = shadowRange;
    sunLight.shadow.camera.bottom = -shadowRange;
    sunLight.shadow.bias = -0.0005;
    scene.add(sunLight);
    scene.add(sunLight.target);
    this.disposers.push(() => sunLight.shadow.dispose());

    // Physics is not streamed: every collider is in place before the fleet parks.
    const roads = createRoadInfo(worldMap);
    const collision = createCollisionWorld(withRoadSurface(runtime.heights, roads));
    collision.add(runtime.colliders);
    collision.add(vegetation.colliders);
    collision.add(props.colliders);
    collision.addFootprints(runtime.footprints);
    const sim = new GameSimulation(
      { x: worldMap.spawn.position[0], z: worldMap.spawn.position[1], heading: worldMap.spawn.heading },
      { world: collision, roads },
    );
    const fleet = new Fleet(sim);
    const carRig = createFleetRig(fleet);
    scene.add(carRig.root);

    const chaseCam = new ChaseCameraController(window.innerWidth / Math.max(1, window.innerHeight));

    let input: KeyboardInputManager;

    const pauseGame = (fromFocusLoss = false) => {
      if (!sim.paused) sim.pause();
      if (fromFocusLoss) input.clearAllOnFocusLoss();
      else input.clearAndRequireFreshPress();
      hud.setPaused(true);
    };
    const resumeGame = () => {
      if (hud.isCreditsOpen()) hud.setCreditsOpen(false);
      sim.resume();
      hud.setPaused(false);
    };

    const hud: HudController = new HudController(worldMap, {
      onPauseClick: () => pauseGame(false),
      onResumeClick: () => resumeGame(),
      onResetSpawnClick: () => {
        fleet.reset(true);
        input.clearAndRequireFreshPress();
        resumeGame();
      },
      onRetryClick: () => void this.start(),
      onCreditsToggle: (open) => {
        if (open) {
          sim.pause();
          input.clearAndRequireFreshPress();
        } else if (!hud.isPauseOpen()) {
          // Only resume if the pause overlay is not also active (e.g. from blur/tab-switch while credits was open)
          sim.resume();
        }
      },
    });
    this.disposers.push(() => hud.dispose());
    hud.hideError();

    if (hud.minimapCanvas) {
      const minimap = mountCampusMinimap(hud.minimapCanvas, worldMap, {
        size: 'clamp(104px, 24vmin, 188px)',
      });
      hud.setMinimapAdapter(minimap);
    }

    let lastPrompt: string | null = null;
    const updateHUD = (state: typeof sim.currState) => {
      const prompt = sim.paused || hud.isCreditsOpen() ? null : fleet.prompt();
      if (lastPrompt !== prompt) {
        hud.setInteractPrompt(prompt);
        lastPrompt = prompt;
      }
      hud.update(state);
    };

    const snapView = () => {
      carRig.updateFromState(sim.currState);
      chaseCam.update(sim.currState, 0.016, true, runtime.occluders());
      sim.cameraSnapRequested = false;
      updateHUD(sim.currState);
    };

    input = new KeyboardInputManager(
      {
        onReset: () => {
          fleet.reset(false);
          snapView();
        },
        onInteract: () => {
          if (fleet.trySwitch(input)) snapView();
        },
        onTogglePause: () => {
          if (hud.isCreditsOpen()) {
            hud.setCreditsOpen(false);
            if (!hud.isPauseOpen()) sim.resume();
          } else if (sim.paused) {
            resumeGame();
          } else {
            pauseGame(false);
          }
        },
      },
      () => sim.paused || hud.isCreditsOpen(),
    );
    this.disposers.push(input.attach(window));

    // Pause cleanly on tab hide or window blur (no hidden displacement or time catch-up)
    const listeners = new AbortController();
    const { signal } = listeners;
    this.disposers.push(() => listeners.abort());
    document.addEventListener('visibilitychange', () => document.hidden && pauseGame(true), { signal });
    window.addEventListener('blur', () => pauseGame(true), { signal });
    window.addEventListener(
      'resize',
      () => {
        renderer.setPixelRatio(pixelRatio());
        renderer.setSize(window.innerWidth, window.innerHeight);
        chaseCam.resize(window.innerWidth, window.innerHeight);
      },
      { signal },
    );

    await runtime.ensureLoaded(sim.currState.x, sim.currState.z);
    if (stale()) return;
    snapView();

    const renderStats = (): RenderStats => collectRenderStats(renderer, runtime, profile);
    this.installTestHook({
      ready: Promise.resolve(),
      getState: () => sim.getInterpolatedState(1),
      getPaused: () => sim.paused,
      getLastSafePose: () => sim.lastSafePose.current,
      getMapMeta: () => worldMap.meta,
      getAnchors: () => worldMap.anchors,
      getGatePosition: () => worldMap.spur.gate.position,
      getFleet: () => ({
        activeId: fleet.active.id,
        activeName: fleet.active.name,
        prompt: sim.paused || hud.isCreditsOpen() ? null : fleet.prompt(),
        parked: fleet.parked.map((c) => ({ id: c.car.id, name: c.car.name, x: c.x, z: c.z, heading: c.heading })),
      }),
      sampleHeight: (x: number, z: number) => collision.heights.sample(x, z),
      teleport: (x: number, z: number, heading: number) => {
        sim.teleportTo({ x, z, heading });
        snapView();
      },
      getRenderStats: renderStats,
    });

    let lastNow = performance.now();
    const tick = (now: number) => {
      this.rafId = requestAnimationFrame(tick);
      const dtMs = now - lastNow;
      lastNow = now;

      if (!sim.paused && dtMs > 0 && dtMs < 500) {
        this.frameTimesMs.push(dtMs);
        if (this.frameTimesMs.length > 4000) this.frameTimesMs.shift();
      }

      const dtSec = Math.max(0, dtMs / 1000);
      const stepRes = sim.advanceFrame(dtSec, input.getControlState());
      const renderState = sim.getInterpolatedState(stepRes.alpha);

      carRig.updateFromState(renderState);
      runtime.update(renderState.x, renderState.z);

      // Keep the sun shadow frustum centred on the player vehicle.
      sunLight.position.set(renderState.x + 55, renderState.y + 92, renderState.z + 38);
      sunLight.target.position.set(renderState.x, renderState.y, renderState.z);
      sunLight.target.updateMatrixWorld();

      const snapCam = sim.cameraSnapRequested;
      sim.cameraSnapRequested = false;
      chaseCam.update(renderState, Math.min(0.05, dtSec), snapCam, runtime.occluders());

      updateHUD(renderState);
      renderer.info.reset();
      renderer.render(scene, chaseCam.camera);
    };
    this.rafId = requestAnimationFrame(tick);
    this.setLoading(false);
  }

  private installTestHook(hook: Record<string, unknown>): void {
    const isLocalHost =
      window.location.hostname === '127.0.0.1' ||
      window.location.hostname === 'localhost' ||
      import.meta.env.DEV;
    if (!isLocalHost) return;
    window.__VAIHINGEN_TEST__ = {
      ...hook,
      getFrameStats: () => {
        const sorted = [...this.frameTimesMs].sort((a, b) => a - b);
        const count = sorted.length;
        if (count === 0) return { count: 0, medianMs: 0, p95Ms: 0, rendererInfo: this.rendererInfo };
        const medianMs = sorted[Math.floor(count * 0.5)];
        const p95Ms = sorted[Math.min(count - 1, Math.floor(count * 0.95))];
        return {
          count,
          medianMs: +medianMs.toFixed(2),
          p95Ms: +p95Ms.toFixed(2),
          rendererInfo: this.rendererInfo,
        };
      },
      resetFrameStats: () => {
        this.frameTimesMs = [];
      },
    };
    this.disposers.push(() => delete window.__VAIHINGEN_TEST__);
  }

  dispose(): void {
    this.generation++;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    for (const fn of this.disposers.splice(0).reverse()) fn();
  }
}

void new DriveApp().start();
