import './style.css';
import * as THREE from 'three';
import campusMapRaw from './data/campus-map.json';
import type { CampusMapData } from './types/map.ts';
import { RoadNetwork } from './world/roadNetwork.ts';
import { KeyboardInputManager } from './sim/input.ts';
import { GameSimulation } from './sim/simulation.ts';
import { Fleet } from './fleet/fleet.ts';
import { createFleetRig } from './fleet/render.ts';
import { ChaseCameraController } from './render/chaseCamera.ts';
import { buildCampusWorld } from './render/worldBuilder.ts';
import { HudController } from './ui/hud.ts';
import { mountCampusMinimap, type CampusMinimap } from './ui/campusMinimap.ts';

declare global {
  interface Window {
    __VAIHINGEN_TEST__?: {
      getState: () => ReturnType<GameSimulation['getInterpolatedState']>;
      getPaused: () => boolean;
      getLastSafePose: () => GameSimulation['lastSafePose']['current'];
      getMapMeta: () => CampusMapData['meta'];
      getAnchors: () => CampusMapData['anchors'];
      getGatePosition: () => [number, number];
      getFleet: () => {
        activeId: string;
        activeName: string;
        prompt: string | null;
        parked: { id: string; name: string; x: number; z: number; heading: number }[];
      };
      teleport: (x: number, z: number, heading: number, clearSafePose?: boolean) => void;
      getFrameStats: () => { count: number; medianMs: number; p95Ms: number; rendererInfo: string };
      resetFrameStats: () => void;
    };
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

class VaihingenDriveApp {
  private renderer: THREE.WebGLRenderer | null = null;
  private rafId: number | null = null;
  private detachInput: (() => void) | null = null;
  private hud: HudController | null = null;
  private minimap: CampusMinimap | null = null;
  private input: KeyboardInputManager | null = null;
  private frameTimesMs: number[] = [];
  private rendererInfo = 'unknown';

  start(): void {
    this.dispose();

    const host = document.getElementById('canvas-host')!;
    host.innerHTML = '';

    let mapData: CampusMapData;
    try {
      mapData = validateCampusMap(campusMapRaw);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load bundled campus map.';
      this.hud = new HudController(null, {
        onPauseClick: () => {},
        onResumeClick: () => {},
        onResetSpawnClick: () => {},
        onRetryClick: () => this.start(),
        onCreditsToggle: () => {},
      });
      this.hud.showError('Map initialization failed', msg);
      return;
    }

    if (!isWebGL2Available()) {
      this.hud = new HudController(mapData, {
        onPauseClick: () => {},
        onResumeClick: () => {},
        onResetSpawnClick: () => {},
        onRetryClick: () => this.start(),
        onCreditsToggle: () => {},
      });
      this.hud.showError(
        'WebGL2 is unavailable',
        'Vaihingen Drive requires WebGL2 to render the 3D campus. Please enable hardware acceleration or use a WebGL2-capable browser, then click Retry.'
      );
      return;
    }

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        powerPreference: 'high-performance',
      });
    } catch (err) {
      this.hud = new HudController(mapData, {
        onPauseClick: () => {},
        onResumeClick: () => {},
        onResetSpawnClick: () => {},
        onRetryClick: () => this.start(),
        onCreditsToggle: () => {},
      });
      this.hud.showError(
        '3D renderer failed to initialize',
        err instanceof Error ? err.message : 'Unable to create WebGL2 rendering context.'
      );
      return;
    }

    this.renderer = renderer;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.06;
    host.appendChild(renderer.domElement);

    // Record WebGL renderer info for diagnostics
    const gl = renderer.getContext();
    const debugExt = gl.getExtension('WEBGL_debug_renderer_info');
    this.rendererInfo = debugExt
      ? String(gl.getParameter(debugExt.UNMASKED_RENDERER_WEBGL))
      : String(gl.getParameter(gl.RENDERER));

    // Scene, Sky, Fog, Lights
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xbcd8ee);
    scene.fog = new THREE.Fog(0xcce0ef, 185, 520);

    const hemiLight = new THREE.HemisphereLight(0xdbeafe, 0x5c7c52, 0.92);
    scene.add(hemiLight);

    const sunLight = new THREE.DirectionalLight(0xfff4dc, 1.85);
    sunLight.castShadow = true;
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

    // Build campus world & player vehicle
    const roadNetwork = new RoadNetwork(mapData);
    const worldVisuals = buildCampusWorld(mapData);
    scene.add(worldVisuals.root);

    const sim = new GameSimulation(
      {
        x: mapData.spawn.position[0],
        z: mapData.spawn.position[1],
        heading: mapData.spawn.heading,
      },
      roadNetwork
    );

    const fleet = new Fleet(sim);
    sim.dynamics = fleet;
    const carRig = createFleetRig(fleet);
    scene.add(carRig.root);

    const chaseCam = new ChaseCameraController(window.innerWidth / Math.max(1, window.innerHeight));

    const pauseGame = (fromFocusLoss = false) => {
      if (!sim.paused) {
        sim.pause();
      }
      if (fromFocusLoss) {
        this.input?.clearAllOnFocusLoss();
      } else {
        this.input?.clearAndRequireFreshPress();
      }
      this.hud?.setPaused(true);
    };

    const resumeGame = () => {
      if (this.hud?.isCreditsOpen()) {
        this.hud.setCreditsOpen(false);
      }
      sim.resume();
      this.hud?.setPaused(false);
    };

    const hud = new HudController(mapData, {
      onPauseClick: () => pauseGame(false),
      onResumeClick: () => resumeGame(),
      onResetSpawnClick: () => {
        fleet.reset(true);
        this.input?.clearAndRequireFreshPress();
        resumeGame();
      },
      onRetryClick: () => this.start(),
      onCreditsToggle: (open) => {
        if (open) {
          sim.pause();
          this.input?.clearAndRequireFreshPress();
        } else if (!hud.isPauseOpen()) {
          // Only resume if the pause overlay is not also active (e.g. from blur/tab-switch while credits was open)
          sim.resume();
        }
      },
    });
    hud.hideError();
    this.hud = hud;

    if (hud.minimapCanvas) {
      this.minimap = mountCampusMinimap(hud.minimapCanvas, mapData, {
        size: 'clamp(128px, 26vmin, 188px)',
      });
      hud.setMinimapAdapter(this.minimap);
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

    const input = new KeyboardInputManager(
      {
        onReset: () => {
          fleet.reset(false);
          carRig.updateFromState(sim.currState);
          chaseCam.update(sim.currState, 0.016, true, worldVisuals.occluders);
          sim.cameraSnapRequested = false;
          updateHUD(sim.currState);
        },
        onInteract: () => {
          if (fleet.trySwitch(input)) {
            carRig.updateFromState(sim.currState);
            chaseCam.update(sim.currState, 0.016, true, worldVisuals.occluders);
            sim.cameraSnapRequested = false;
            updateHUD(sim.currState);
          }
        },
        onTogglePause: () => {
          if (hud.isCreditsOpen()) {
            hud.setCreditsOpen(false);
            if (!hud.isPauseOpen()) {
              sim.resume();
            }
          } else if (sim.paused) {
            resumeGame();
          } else {
            pauseGame(false);
          }
        },
      },
      () => sim.paused || hud.isCreditsOpen()
    );
    this.input = input;
    this.detachInput = input.attach(window);

    // Pause cleanly on tab hide or window blur (no hidden displacement or time catch-up)
    const onVisibilityChange = () => {
      if (document.hidden) {
        pauseGame(true);
      }
    };
    const onWindowBlur = () => {
      pauseGame(true);
    };
    const onResize = () => {
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
      renderer.setSize(window.innerWidth, window.innerHeight);
      chaseCam.resize(window.innerWidth, window.innerHeight);
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('blur', onWindowBlur);
    window.addEventListener('resize', onResize);

    const prevDetach = this.detachInput;
    this.detachInput = () => {
      prevDetach?.();
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('blur', onWindowBlur);
      window.removeEventListener('resize', onResize);
    };

    // Initial snap render
    carRig.updateFromState(sim.currState);
    chaseCam.update(sim.currState, 0.016, true, worldVisuals.occluders);
    updateHUD(sim.currState);

    // Expose deterministic test/telemetry hook on localhost/dev/test runs
    const isLocalHost =
      window.location.hostname === '127.0.0.1' ||
      window.location.hostname === 'localhost' ||
      import.meta.env.DEV;
    if (isLocalHost) {
      window.__VAIHINGEN_TEST__ = {
        getState: () => sim.getInterpolatedState(1),
        getPaused: () => sim.paused,
        getLastSafePose: () => sim.lastSafePose.current,
        getMapMeta: () => mapData.meta,
        getAnchors: () => mapData.anchors,
        getGatePosition: () => mapData.spur.gate.position,
        getFleet: () => ({
          activeId: fleet.active.id,
          activeName: fleet.active.name,
          prompt: sim.paused || hud.isCreditsOpen() ? null : fleet.prompt(),
          parked: fleet.parked.map((p) => ({
            id: p.car.id,
            name: p.car.name,
            x: p.x,
            z: p.z,
            heading: p.heading,
          })),
        }),
        teleport: (x: number, z: number, heading: number, clearSafePose = false) => {
          if (clearSafePose) sim.lastSafePose.current = null;
          sim.currState.x = x;
          sim.currState.z = z;
          sim.currState.heading = heading;
          sim.currState.vLong = 0;
          sim.currState.vLat = 0;
          sim.currState.steerAngle = 0;
          sim.currState.slipAngleDeg = 0;
          sim.currState.speedKmh = 0;
          sim.currState.gear = 'N';
          sim.currState.safeTravelTimer = 0;
          sim.prevState = { ...sim.currState };
          sim.cameraSnapRequested = true;
          carRig.updateFromState(sim.currState);
          chaseCam.update(sim.currState, 0.016, true, worldVisuals.occluders);
          updateHUD(sim.currState);
        },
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
    }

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

      // Keep sun shadow frustum centered on the player vehicle for crisp shadows across the whole 2.5 km loop
      sunLight.position.set(renderState.x + 55, 92, renderState.z + 38);
      sunLight.target.position.set(renderState.x, 0, renderState.z);
      sunLight.target.updateMatrixWorld();

      const snapCam = sim.cameraSnapRequested;
      sim.cameraSnapRequested = false;
      chaseCam.update(renderState, Math.min(0.05, dtSec), snapCam, worldVisuals.occluders);

      updateHUD(renderState);
      renderer.render(scene, chaseCam.camera);
    };

    this.rafId = requestAnimationFrame(tick);
  }

  dispose(): void {
    this.hud?.dispose();
    this.hud = null;
    this.minimap?.dispose();
    this.minimap = null;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.detachInput?.();
    this.detachInput = null;
    if (this.renderer) {
      this.renderer.dispose();
      this.renderer = null;
    }
  }
}

const app = new VaihingenDriveApp();
app.start();
