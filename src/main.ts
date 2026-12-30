import './style.css';
import * as THREE from 'three';
import campusMapRaw from './data/campus-map.json';
import type { CampusMapData } from './types/map.ts';
import { detectProfile } from './app/profile.ts';
import { adoptBootResource } from './app/bootOwnership.ts';
import { createQualityController, type QualityLevelSpec, type QualityMode } from './app/quality.ts';
import { collectRenderStats, type RenderStats } from './app/renderStats.ts';
import { warmupSceneShaders } from './app/shaderWarmup.ts';
import { initialTimeOfDay, LIGHT, type TimeOfDay } from './app/timeOfDay.ts';
import { QUALITY, mergeControls, type ChunkLayer, type FastTravelId } from './contracts/app.ts';
import { toWorldMap } from './geo/coords.ts';
import { createWorldRuntime, createGpuPreparer, type PreparableWorldRuntime } from './world3d/index.ts';
import { createPropsLayer, createRoadLayer, createVegetation, loadCampusRoads } from './layers/index.ts';
import { createSignsLayer } from './signs/signsLayer.ts';
import { createStreetFurnitureLayer, setStreetFurnitureNightGlow } from './streetFurniture/layer.ts';
import { createCollisionWorld, createRoadInfo, isPoseClear, withRoadSurface } from './physics/index.ts';
import { KeyboardInputManager } from './sim/input.ts';
import { GameSimulation } from './sim/simulation.ts';
import { Fleet } from './fleet/fleet.ts';
import { createFleetRig } from './fleet/render.ts';
import { createCameraController, type ExploreCameraController } from './camera/index.ts';
import {
  CAMPUS_ZONES,
  FAST_TRAVEL_POINTS,
  createEdgeNotice,
  createFastTravelMenu,
  createZoneBanner,
  createZoneTracker,
  roadPolylinesFromMap,
  type ExploreFastTravelMenu,
} from './explore/index.ts';
import { createTouchControls } from './ui/touch/index.ts';
import { HudController, type HudCallbacks } from './ui/hud.ts';
import { createOrientationGuard } from './ui/orientationGuard.ts';
import { mountQualityControl } from './ui/qualityControl.ts';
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
    const generation = this.generation;
    document.getElementById('error-overlay')?.classList.add('hidden');
    this.setLoading(true);
    // The default buffer of 250 entries would undercount transfer after a long tour.
    performance.setResourceTimingBufferSize(2000);
    try {
      await this.boot();
    } catch (err) {
      if (generation !== this.generation) return;
      console.error(err);
      this.fail('0711 Drive could not start', err instanceof Error ? err.message : String(err));
    }
  }

  private async boot(): Promise<void> {
    const generation = this.generation;
    const stale = () => generation !== this.generation;
    const host = document.getElementById('canvas-host')!;
    host.innerHTML = '';

    // Landscape-only guard (v0.3-fix-ui): mount immediately so portrait phones see the notice while loading.
    const appEl = document.getElementById('app')!;
    const orientationGuard = createOrientationGuard(appEl);
    this.disposers.push(() => orientationGuard.dispose());

    const mapData = validateCampusMap(campusMapRaw);
    const download = document.getElementById('campus-data') as HTMLAnchorElement;
    download.href = new URL('./data/campus-map.json', import.meta.url).href;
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
    this.disposers.push(() => {
      renderer.dispose();
      renderer.domElement.remove();
    });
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
    const runtime: PreparableWorldRuntime = await createWorldRuntime({
      assetBase,
      manifestRel: 'campus/manifest.json',
      buildingsRel: 'derived/buildings/buildings.json',
      stationRel: 'derived/station/station.json',
      profile,
      maxAnisotropy: renderer.capabilities.getMaxAnisotropy(),
    });
    if (stale()) {
      runtime.dispose();
      return;
    }
    runtime.deferOptionalBuildingsAtStart();
    this.disposers.push(() => runtime.dispose());
    const stagedLayers = new Set<ChunkLayer>();
    this.disposers.push(() => {
      for (const layer of stagedLayers) layer.dispose();
      stagedLayers.clear();
    });

    const [vegetation, campusRoads, signs, streetFurniture] = await Promise.all([
      adoptBootResource(
        createVegetation(assetBase, runtime.heights, profile),
        stale, (bundle) => stagedLayers.add(bundle.layer), (bundle) => bundle.layer.dispose(),
      ),
      loadCampusRoads(assetBase),
      adoptBootResource(
        createSignsLayer(assetBase, runtime.heights, profile, renderer.capabilities.getMaxAnisotropy()),
        stale, (layer) => stagedLayers.add(layer), (layer) => layer.dispose(),
      ).catch((err: unknown) => {
        console.warn('Could not load campus signs; driving remains available', err);
        return null;
      }),
      adoptBootResource(
        createStreetFurnitureLayer(assetBase, runtime.heights, profile),
        stale, (bundle) => stagedLayers.add(bundle.layer), (bundle) => bundle.layer.dispose(),
      ).catch((err: unknown) => {
        console.warn('Could not load street furniture; driving remains available', err);
        return null;
      }),
    ]);
    if (stale()) return;
    const props = createPropsLayer(worldMap, runtime.heights, campusRoads.edgeBarriers);
    runtime.addLayer(createRoadLayer(campusRoads, runtime.heights, runtime.groundPlan ?? undefined));
    runtime.addLayer(vegetation.layer);
    stagedLayers.delete(vegetation.layer);
    runtime.addLayer(props.layer);
    if (signs) {
      runtime.addLayer(signs);
      stagedLayers.delete(signs);
    }
    if (streetFurniture) {
      runtime.addLayer(streetFurniture.layer);
      stagedLayers.delete(streetFurniture.layer);
    }

    const scene = new THREE.Scene();
    const background = new THREE.Color();
    const fog = new THREE.Fog(0, quality.fogNearM, quality.fogFarM);
    scene.background = background;
    scene.fog = fog;
    scene.add(runtime.root);
    const preparer = createGpuPreparer(renderer, scene);
    runtime.setGpuPreparer(preparer);
    this.disposers.push(() => preparer.dispose());

    const skyLight = new THREE.HemisphereLight();
    scene.add(skyLight);
    const sunLight = new THREE.DirectionalLight();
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
    const setTimeOfDay = (time: TimeOfDay) => {
      const light = LIGHT[time];
      background.set(light.background);
      fog.color.set(light.fog);
      skyLight.color.set(light.hemisphere.sky);
      skyLight.groundColor.set(light.hemisphere.ground);
      skyLight.intensity = light.hemisphere.intensity;
      sunLight.color.set(light.sun.color);
      sunLight.intensity = light.sun.intensity;
      runtime.setLight(light);
      setStreetFurnitureNightGlow(light.windows > 0 ? 1 : 0);
    };
    setTimeOfDay(initialTimeOfDay(window.location.search));

    // --- v0.3 render & quality wiring ---
    const qualityCtrl = createQualityController({ profile });
    qualityCtrl.setSuspended('loading', true);
    const applyQuality = (spec: QualityLevelSpec) => {
      const ratio = qualityCtrl.getPixelRatio(window.devicePixelRatio || 1);
      // Three.setPixelRatio unconditionally calls setSize, even on a level
      // change that only alters shadows or view radius. Avoid reallocating the drawing buffer.
      if (renderer.getPixelRatio() !== ratio) renderer.setPixelRatio(ratio);
      if (quality.shadows) {
        // Skip the shadow pass and zero shadow intensity without toggling shadowMap.enabled (zero shader recompile).
        sunLight.shadow.intensity = spec.shadows ? 1 : 0;
        renderer.shadowMap.autoUpdate = spec.shadows;
        renderer.shadowMap.needsUpdate = spec.shadows;
      }
      fog.near = spec.fogNearM;
      fog.far = spec.fogFarM;
      runtime.setViewDistanceScale(spec.viewDistanceScale);
    };
    applyQuality(qualityCtrl.getActiveSettings());
    this.disposers.push(qualityCtrl.onLevelChange(applyQuality));
    const qualitySlot = document.getElementById('pause-quality-slot');
    if (qualitySlot) {
      this.disposers.push(mountQualityControl(qualitySlot, qualityCtrl).dispose);
    }
    // --- end v0.3 render & quality wiring ---

    // Physics is not streamed: every collider is in place before the fleet parks.
    const roads = createRoadInfo(worldMap, campusRoads);
    const collision = createCollisionWorld(withRoadSurface(runtime.heights, roads, runtime.groundPlan ?? undefined));
    collision.add(runtime.colliders);
    collision.add(vegetation.colliders);
    collision.add(props.colliders);
    if (streetFurniture) collision.add(streetFurniture.colliders);
    collision.addFootprints(runtime.footprints);
    runtime.bindBuildingColliders(collision);
    const sim = new GameSimulation(
      { x: worldMap.spawn.position[0], z: worldMap.spawn.position[1], heading: worldMap.spawn.heading },
      { world: collision, roads },
    );
    const fleet = new Fleet(sim);
    const carRig = createFleetRig(fleet);
    scene.add(carRig.root);
    this.disposers.push(() => carRig.root.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      if (object instanceof THREE.InstancedMesh) object.dispose();
      object.geometry.dispose();
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      for (const material of materials) material.dispose();
    }));

    const cam = createCameraController(window.innerWidth / Math.max(1, window.innerHeight)) as ExploreCameraController;
    this.disposers.push(cam.attach(renderer.domElement));

    const tracker = createZoneTracker(CAMPUS_ZONES, roadPolylinesFromMap(worldMap));
    const banner = createZoneBanner(appEl, CAMPUS_ZONES, tracker);
    this.disposers.push(() => banner.dispose());
    const edgeNotice = createEdgeNotice(appEl);
    this.disposers.push(() => edgeNotice.dispose());

    let input: KeyboardInputManager;
    let repositioning = false;
    let repositionGeneration = 0;

    /** The game runs only while no pause, credits, fast-travel or portrait-rotate overlay is open. */
    const syncModal = () => {
      const overlayOpen = hud.isPauseOpen() || hud.isCreditsOpen() || orientationGuard.isBlocked;
      const modal = overlayOpen || travel.isOpen || repositioning;
      qualityCtrl.setSuspended('modal', modal);
      if (modal && !sim.paused) sim.pause();
      else if (!modal && sim.paused) sim.resume();
      cam.setInputEnabled(!modal);
      travel.setInputEnabled(!overlayOpen && !repositioning);
      touch.clear();
    };
    const pauseGame = (fromFocusLoss = false) => {
      if (fromFocusLoss) {
        travel.close();
        input.clearAllOnFocusLoss();
      } else {
        input.clearAndRequireFreshPress();
      }
      hud.setPaused(true);
      syncModal();
    };
    const resumeGame = () => {
      if (hud.isCreditsOpen()) hud.setCreditsOpen(false);
      hud.setPaused(false);
      syncModal();
    };

    const hud: HudController = new HudController(worldMap, {
      onPauseClick: () => pauseGame(false),
      onResumeClick: () => resumeGame(),
      onResetSpawnClick: () => {
        fleet.reset(true);
        input.clearAndRequireFreshPress();
        resumeGame();
        void reposition(sim.currState.x,sim.currState.z);
      },
      onRetryClick: () => void this.start(),
      onCreditsToggle: () => {
        input.clearAndRequireFreshPress();
        syncModal();
      },
    });
    this.disposers.push(() => hud.dispose());
    hud.hideError();

    if (hud.minimapCanvas) {
      const minimap = mountCampusMinimap(hud.minimapCanvas, worldMap, {
        size: 'clamp(104px, 24vmin, 188px)',
        roadsAsset: campusRoads,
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
      if (!sim.paused) {
        edgeNotice.update(state.colliding ? state.lastBarrierId : null, performance.now());
      }
    };

    const snapView = (arrived = false) => {
      carRig.updateFromState(sim.currState);
      cam.update(sim.currState, 0.016, true, runtime.heights, runtime.occluders());
      runtime.updateView(cam.camera.position.x, cam.camera.position.z, arrived);
      streetFurniture?.update(sim.currState.x, sim.currState.z, qualityCtrl.getActiveSettings().viewDistanceScale);
      sim.cameraSnapRequested = false;
      updateHUD(sim.currState);
    };

    /** Direct reposition/reset uses the same arrival gate as fast travel.
     * With the opaque loading screen up, streaming may safely fill every
     * near tile before the first destination image is exposed. */
    const reposition = async (x: number,z: number,place?:()=>void): Promise<void> => {
      const mine=++repositionGeneration;
      repositioning=true;
      this.setLoading(true);
      qualityCtrl.setSuspended('loading',true);
      input.clearAndRequireFreshPress();
      syncModal();
      try {
        await runtime.ensureLoaded(x,z);
        if(stale()||mine!==repositionGeneration)return;
        place?.();
        runtime.update(x,z,{vx:0,vz:0});
        snapView(true);
        renderer.info.reset();
        renderer.render(scene,cam.camera);
      } catch(err) {
        if(!stale()&&mine===repositionGeneration)this.fail('Could not load arrival',String(err));
        return;
      } finally {
        if(!stale()&&mine===repositionGeneration){
          repositioning=false;
          qualityCtrl.setSuspended('loading',false);
          this.setLoading(false);
          syncModal();
        }
      }
    };
    const recover = () => {
      if(repositioning)return;
      fleet.reset(false);
      input.clearAndRequireFreshPress();
      touch.clear();
      void reposition(sim.currState.x,sim.currState.z);
    };
    const switchCar = () => {
      if (repositioning || !fleet.trySwitch(input)) return;
      touch.clear();
      void reposition(sim.currState.x,sim.currState.z);
    };

    input = new KeyboardInputManager(
      {
        onReset: recover,
        onInteract: switchCar,
        onTogglePause: () => {
          if (hud.isCreditsOpen()) {
            hud.setCreditsOpen(false);
            syncModal();
          } else if (hud.isPauseOpen()) {
            resumeGame();
          } else {
            pauseGame(false);
          }
        },
      },
      () => sim.paused,
    );
    this.disposers.push(input.attach(window));

    const travel = createFastTravelMenu(
      appEl,
      FAST_TRAVEL_POINTS,
      {
        find: sim.findClearPose,
        ensureLoaded: async (x, z) => {
          qualityCtrl.setSuspended('travel', true);
          try {
            await runtime.ensureLoaded(x, z);
          } finally {
            qualityCtrl.setSuspended('travel', false);
          }
        },
        activeHalfLength: () => fleet.halfLength,
        place: (pose) => {
          sim.teleportTo(pose);
          input.clearAndRequireFreshPress();
          touch.clear();
          runtime.update(pose.x, pose.z,{vx:0,vz:0});
          snapView(true);
          renderer.info.reset();
          renderer.render(scene,cam.camera);
          const departureDistrict=tracker.current;
          const arrivalEvent=tracker.reset(pose.x, pose.z, performance.now());
          // The loading fade can outlast the existing toast when travelling
          // within the same district. Refresh the label only, not the
          // tracker event or its normal driving cooldown / achievements.
          if(!arrivalEvent&&tracker.current!==null&&tracker.current===departureDistrict)banner.refresh(tracker.current);
        },
      },
      () => {
        input.clearAndRequireFreshPress();
        syncModal();
      },
    ) as ExploreFastTravelMenu;
    this.disposers.push(() => travel.dispose());

    const touch = createTouchControls(appEl, renderer.domElement, {
      onSwitchCar: () => sim.paused || switchCar(),
      onReset: () => sim.paused || recover(),
      onPause: () => pauseGame(false),
      onToggleCamera: () => sim.paused || cam.toggleMode(),
      onLook: (dYaw, dPitch) => sim.paused || cam.look(dYaw, dPitch),
      onFastTravel: () => sim.paused || travel.open(),
    });
    this.disposers.push(() => touch.dispose());

    // Landscape-only guard wiring (v0.3-fix-ui)
    orientationGuard.setHandlers({
      onEnterPortrait: () => {
        travel.close();
        input.clearAllOnFocusLoss();
        touch.clear();
        syncModal();
      },
      onExitPortrait: ({ started }) => {
        if (started) hud.setPaused(true);
        syncModal();
        orientationGuard.tryLockLandscape();
      },
    });

    // Pause cleanly on tab hide or window blur (no hidden displacement or time catch-up)
    const listeners = new AbortController();
    const { signal } = listeners;
    this.disposers.push(() => listeners.abort());
    document.addEventListener('visibilitychange', () => {
      qualityCtrl.setSuspended('visibility', document.hidden, performance.now());
      if (document.hidden) pauseGame(true);
    }, { signal });
    window.addEventListener('blur', () => pauseGame(true), { signal });
    window.addEventListener(
      'resize',
      () => {
        const ratio = qualityCtrl.getPixelRatio(window.devicePixelRatio || 1);
        if (renderer.getPixelRatio() !== ratio) renderer.setPixelRatio(ratio);
        renderer.setSize(window.innerWidth, window.innerHeight);
        touch.clear();
        cam.resize(window.innerWidth, window.innerHeight);
      },
      { signal },
    );

    await runtime.ensureLoaded(sim.currState.x, sim.currState.z);
    if (stale()) return;
    snapView(true);
    const spawnState = sim.currState;
    sunLight.position.set(spawnState.x + 55, spawnState.y + 92, spawnState.z + 38);
    sunLight.target.position.set(spawnState.x, spawnState.y, spawnState.z);
    sunLight.target.updateMatrixWorld();
    await warmupSceneShaders(renderer, scene, cam.camera, {
      primeShadowPass: quality.shadows && !qualityCtrl.getActiveSettings().shadows,
      extraMaterials: [
        ...runtime.sharedMaterials().map((material) => ({ material })),
        ...runtime.buildingMaterials(),
        ...props.warmupMaterials,
        ...(signs?.warmupMaterials ?? []),
        ...(streetFurniture?.warmupMaterials ?? []),
      ],
    });
    if (stale()) return;

    const renderStats = (): RenderStats => {
      const stats = collectRenderStats(renderer, runtime, profile);
      return { ...stats, worldTextureBytes: stats.worldTextureBytes + (signs?.textureBytes ?? 0) };
    };
    let firstFrame: (() => void) | undefined;
    const ready = new Promise<void>((resolve) => { firstFrame = resolve; });
    this.installTestHook({
      ready,
      getState: () => sim.getInterpolatedState(1),
      getControls: () => mergeControls(input.getControlState(), touch.read()),
      getPaused: () => sim.paused,
      getLastSafePose: () => sim.lastSafePose.current,
      getMapMeta: () => worldMap.meta,
      getAnchors: () => worldMap.anchors,
      getRoadLoop: () => worldMap.loop.points,
      getFastTravelPoints: () => FAST_TRAVEL_POINTS,
      getGatePosition: () => worldMap.spur.gate.position,
      getEdgeBarriers: () => campusRoads.edgeBarriers,
      getCampusRoads: () => campusRoads.roads,
      getFleet: () => ({
        activeId: fleet.active.id,
        activeName: fleet.active.name,
        prompt: sim.paused || hud.isCreditsOpen() ? null : fleet.prompt(),
        parked: fleet.parked.map((c) => ({ id: c.car.id, name: c.car.name, x: c.x, z: c.z, heading: c.heading })),
      }),
      sampleHeight: (x: number, z: number) => collision.heights.sample(x, z),
      teleport: (x: number, z: number, heading: number) => reposition(x,z,()=>sim.teleportTo({x,z,heading})),
      getRenderStats: renderStats,
      setTimeOfDay,
      getBuildingLevels: () => runtime.buildingLevels(),
      getStationLevels: () => runtime.stationLevels(),
      getStreetFurnitureStats: () => streetFurniture?.stats() ?? null,
      /** What a ray from a metre above the ground meets first, null = a hole down to the sky. */
      probeGround: (x: number, z: number) => {
        const ray = new THREE.Raycaster(new THREE.Vector3(x, (runtime.heights.heightAt(x, z) ?? 400) + 1, z), new THREE.Vector3(0, -1, 0));
        const visible = (o: THREE.Object3D | null): boolean => !o || (o.visible && visible(o.parent));
        const hit = ray.intersectObject(runtime.root).find((h) => visible(h.object) && h.object.name !== 'world-horizon');
        return hit ? { name: hit.object.name, y: hit.point.y } : null;
      },
      fastTravel: (id: FastTravelId) => travel.travel(id),
      getDistrict: () => tracker.current,
      getCameraMode: () => cam.mode,
      getCamera: () => ({ ...cam.camera.position, yaw: cam.yaw, pitch: cam.pitch }),
      isCarClear: () => !fleet.parkedHit(sim.currState) && isPoseClear(collision, sim.currState, fleet.halfLength),
      getQualityMode: () => qualityCtrl.getMode(),
      setQualityMode: (mode: QualityMode) => qualityCtrl.setMode(mode),
      getQualityLevel: () => qualityCtrl.getActiveSettings(),
    });

    let lastNow = performance.now();
    const tick = (now: number) => {
      this.rafId = requestAnimationFrame(tick);
      const dtMs = now - lastNow;
      lastNow = now;

      if (window.__VAIHINGEN_TEST__ && !sim.paused && dtMs > 0) {
        // Keep the entire 60 s run even on high-refresh displays.
        if (this.frameTimesMs.length >= 36_000) this.frameTimesMs.splice(0, 12_000);
        this.frameTimesMs.push(dtMs);
      }
      qualityCtrl.recordFrame(dtMs, now, sim.paused || document.hidden || travel.isOpen || orientationGuard.isBlocked);

      const dtSec = Math.max(0, dtMs / 1000);
      const stepRes = sim.advanceFrame(dtSec, mergeControls(input.getControlState(), touch.read()));
      const renderState = sim.getInterpolatedState(stepRes.alpha);

      carRig.updateFromState(renderState);
      const sin=Math.sin(renderState.heading),cos=Math.cos(renderState.heading);
      runtime.update(renderState.x, renderState.z,{
        vx:sin*renderState.vLong-cos*renderState.vLat,
        vz:cos*renderState.vLong+sin*renderState.vLat,
      });
      signs?.update(renderState.x, renderState.z, qualityCtrl.getActiveSettings().viewDistanceScale);
      streetFurniture?.update(renderState.x, renderState.z, qualityCtrl.getActiveSettings().viewDistanceScale);

      // Keep the sun shadow frustum centred on the player vehicle.
      sunLight.position.set(renderState.x + 55, renderState.y + 92, renderState.z + 38);
      sunLight.target.position.set(renderState.x, renderState.y, renderState.z);
      sunLight.target.updateMatrixWorld();

      if (!sim.paused) tracker.update(renderState.x, renderState.z, now);
      const snapCam = sim.cameraSnapRequested;
      sim.cameraSnapRequested = false;
      cam.update(renderState, Math.min(0.05, dtSec), snapCam, runtime.heights, runtime.occluders());
      runtime.updateView(cam.camera.position.x, cam.camera.position.z);
      streetFurniture?.update(sim.currState.x, sim.currState.z, qualityCtrl.getActiveSettings().viewDistanceScale);

      updateHUD(renderState);
      renderer.info.reset();
      renderer.render(scene, cam.camera);
      if (!sim.paused && !orientationGuard.isBlocked) orientationGuard.markStarted();
      if (firstFrame) {
        qualityCtrl.setSuspended('loading', false, now);
        this.setLoading(false);
        firstFrame();
        firstFrame = undefined;
        // The first playable image and its coherent LoD2 colliders are ready.
        // Begin optional replacements on the next paint without car movement.
        requestAnimationFrame(() => { if (!stale()) runtime.releaseOptionalBuildingsAtStart(); });
      }
    };
    this.rafId = requestAnimationFrame(tick);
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
        if (count === 0) {
          return { count: 0, medianMs: 0, p95Ms: 0, p99Ms: 0, maxMs: 0, rendererInfo: this.rendererInfo };
        }
        const medianMs = sorted[Math.floor(count * 0.5)];
        const p95Ms = sorted[Math.min(count - 1, Math.floor(count * 0.95))];
        const p99Ms = sorted[Math.min(count - 1, Math.floor(count * 0.99))];
        const maxMs = sorted[count - 1];
        return {
          count,
          medianMs: +medianMs.toFixed(2),
          p95Ms: +p95Ms.toFixed(2),
          p99Ms: +p99Ms.toFixed(2),
          maxMs: +maxMs.toFixed(2),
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
