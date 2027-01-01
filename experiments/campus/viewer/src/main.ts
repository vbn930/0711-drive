import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { buildBookmarks, type CameraBookmark } from './bookmarks';
import { buildComparisonLayer, type ComparisonLayer } from './comparison';
import { gameToWorldXZ, worldToUtm } from './coords';
import { loadPilotBootstrap } from './loader';
import { createFacadeMaterialLibrary } from './materials';
import { ChunkStreamer } from './streamer';
import type {
  BookmarkKey,
  CameraMode,
  CampusStats,
  GameMapData,
  QualityProfile,
  RouteFile,
  Vec3,
} from './types';
import { ViewerHud } from './ui';

interface MarkerDef {
  id: string;
  label: string;
  heightLabel: string;
  worldPos: THREE.Vector3;
  bookmark: BookmarkKey;
  isMismatch?: boolean;
  el: HTMLButtonElement;
}

function detectInitialProfile(): QualityProfile {
  const params = new URLSearchParams(window.location.search);
  const forced = params.get('profile');
  if (forced === 'mobile' || forced === 'desktop') return forced;
  const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false;
  if (coarse || window.innerWidth <= 820) return 'mobile';
  return 'desktop';
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.floor((sorted.length - 1) * p)),
  );
  return sorted[idx];
}

function computeTransferBytes(): number {
  if (typeof performance === 'undefined' || !performance.getEntriesByType) {
    return 0;
  }
  const entries = performance.getEntriesByType(
    'resource',
  ) as PerformanceResourceTiming[];
  let total = 0;
  for (const e of entries) {
    // transferSize can be 0 on cached/local responses; fall back to encodedBodySize
    const bytes = e.transferSize > 0 ? e.transferSize : e.encodedBodySize;
    total += bytes;
  }
  return total;
}

function buildRouteRibbon(route: RouteFile): THREE.Group {
  const group = new THREE.Group();
  group.name = 'campus-route-ribbon';

  const makeLine = (pts: Vec3[], color: number, yOffset: number) => {
    const vecs = pts.map(([x, y, z]) => new THREE.Vector3(x, y + yOffset, z));
    const geo = new THREE.BufferGeometry().setFromPoints(vecs);
    const mat = new THREE.LineBasicMaterial({
      color,
      transparent: true,
      opacity: 0.85,
    });
    return new THREE.Line(geo, mat);
  };

  group.add(makeLine(route.loop, 0x38bdf8, 0.45));
  group.add(makeLine(route.spur, 0xfbbf24, 0.45));
  return group;
}

class RouteSampler {
  private readonly points: Vec3[];
  private readonly cumulative: number[] = [0];
  readonly totalLength: number;

  constructor(points: Vec3[]) {
    this.points = points;
    let total = 0;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1];
      const b = points[i];
      total += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      this.cumulative.push(total);
    }
    this.totalLength = Math.max(total, 1);
  }

  sample(progress01: number): { pos: Vec3; lookAt: Vec3 } {
    const p = ((progress01 % 1) + 1) % 1;
    const dist = p * this.totalLength;
    const lookDist = ((p + 0.015) % 1) * this.totalLength;
    return {
      pos: this.atDistance(dist),
      lookAt: this.atDistance(lookDist),
    };
  }

  private atDistance(d: number): Vec3 {
    let lo = 0;
    let hi = this.cumulative.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (this.cumulative[mid] <= d) lo = mid;
      else hi = mid;
    }
    const d0 = this.cumulative[lo];
    const d1 = this.cumulative[hi];
    const t = d1 > d0 ? (d - d0) / (d1 - d0) : 0;
    const a = this.points[lo];
    const b = this.points[hi];
    return [
      a[0] + (b[0] - a[0]) * t,
      a[1] + (b[1] - a[1]) * t,
      a[2] + (b[2] - a[2]) * t,
    ];
  }
}

let resolveReady!: () => void;
let rejectReady!: (err: unknown) => void;
const readyPromise = new Promise<void>((resolve, reject) => {
  resolveReady = resolve;
  rejectReady = reject;
});

// Expose window.__campus immediately so harnesses awaiting window.__campus.ready never race boot()
window.__campus = {
  ready: readyPromise,
  stats: () => ({
    chunksLoaded: 0,
    chunksTotal: 0,
    chunksFailed: 0,
    drawCalls: 0,
    triangles: 0,
    textures: 0,
    geometries: 0,
    transferBytes: 0,
    gpuTextureEstimateBytes: 0,
    firstFrameMs: 0,
    fpsP50: 0,
    fpsP5: 0,
    frameMsP50: 0,
    frameMsP95: 0,
    contextLost: 0,
    cameraMode: 'orbit',
    profile: detectInitialProfile(),
    comparisonEnabled: false,
    tourPlaying: false,
    activeBookmark: null,
    cameraWorld: [0, 0, 0],
    cameraUtm: [0, 0, 0],
  }),
  setView: () => {},
  setCameraMode: () => {},
  setComparison: () => {},
  setTour: () => {},
  setProfile: () => {},
  getComparisonBaseY: () => null,
  waitForIdle: () => readyPromise,
};

async function boot(): Promise<void> {
  const bootStartMs = performance.now();
  const appRoot = document.getElementById('app') as HTMLElement;
  const canvas = document.getElementById('viewer-canvas') as HTMLCanvasElement;
  const markerLayer = document.getElementById('marker-layer') as HTMLElement;
  const hudRoot = document.getElementById('hud-root') as HTMLElement;

  let profile: QualityProfile = detectInitialProfile();

  // Renderer setup
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: profile === 'desktop',
    powerPreference: 'high-performance',
  });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;

  const getViewportSize = () => ({
    width: Math.max(1, canvas.clientWidth || appRoot.clientWidth || window.innerWidth),
    height: Math.max(1, canvas.clientHeight || appRoot.clientHeight || window.innerHeight),
  });

  const applyRendererSize = () => {
    const maxDpr = profile === 'mobile' ? 1.5 : 2;
    const dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
    const { width, height } = getViewportSize();
    renderer.setPixelRatio(dpr);
    renderer.setSize(width, height, false);
    perspCamera.aspect = width / height;
    perspCamera.updateProjectionMatrix();
    updateOrthoFrustum(width, height);
  };

  // Scene & sky lighting
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xcde2f5);
  scene.fog = new THREE.FogExp2(0xcde2f5, 0.00042);

  const hemiLight = new THREE.HemisphereLight(0xeef6ff, 0x5c6458, 0.92);
  hemiLight.position.set(0, 200, 0);
  scene.add(hemiLight);

  const sunLight = new THREE.DirectionalLight(0xfff6e5, 1.35);
  sunLight.position.set(220, 320, 180);
  scene.add(sunLight);

  const fillLight = new THREE.DirectionalLight(0x9ec5fe, 0.38);
  fillLight.position.set(-200, 140, -240);
  scene.add(fillLight);

  // Perspective + Orthographic cameras
  const initSize = getViewportSize();
  const perspCamera = new THREE.PerspectiveCamera(
    52,
    initSize.width / initSize.height,
    0.5,
    4000,
  );
  let orthoHalfWidth = 560;
  const orthoCamera = new THREE.OrthographicCamera(
    -orthoHalfWidth,
    orthoHalfWidth,
    orthoHalfWidth,
    -orthoHalfWidth,
    10,
    2500,
  );

  const updateOrthoFrustum = (width: number, height: number) => {
    const aspect = Math.max(0.25, width / Math.max(1, height));
    const halfH = orthoHalfWidth / aspect;
    orthoCamera.left = -orthoHalfWidth;
    orthoCamera.right = orthoHalfWidth;
    orthoCamera.top = halfH;
    orthoCamera.bottom = -halfH;
    orthoCamera.updateProjectionMatrix();
  };

  applyRendererSize();

  // OrbitControls (mouse + touch orbit, pinch zoom, two-finger pan)
  const controls = new OrbitControls(perspCamera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.maxPolarAngle = Math.PI * 0.495;
  controls.minDistance = 8;
  controls.maxDistance = 1200;
  controls.touches = {
    ONE: THREE.TOUCH.ROTATE,
    TWO: THREE.TOUCH.DOLLY_PAN,
  };

  // Bootstrap pilot manifest, route, landmarks, CC0 facade textures
  const bootstrap = await loadPilotBootstrap(
    '/data/pilot/manifest.json',
    '/data/textures/textures.json',
  );
  const { manifest, route, landmarks, texturesManifest } = bootstrap;

  const facadeLib = await createFacadeMaterialLibrary(
    bootstrap.texturesUrl,
    texturesManifest,
    profile,
    renderer.capabilities.getMaxAnisotropy(),
  );

  let comparisonRefreshQueued = false;
  const scheduleComparisonRefresh = () => {
    if (!comparisonEnabled || !cachedGameMap || comparisonRefreshQueued) return;
    comparisonRefreshQueued = true;
    queueMicrotask(() => {
      comparisonRefreshQueued = false;
      rebuildComparisonIfNeeded();
    });
  };

  const streamer = new ChunkStreamer({
    manifestUrl: bootstrap.manifestUrl,
    manifest,
    route,
    texturesManifest,
    facadeLib,
    profile,
    maxAnisotropy: renderer.capabilities.getMaxAnisotropy(),
    onChunksChanged: scheduleComparisonRefresh,
  });
  scene.add(streamer.root);
  const routeRibbon = buildRouteRibbon(route);
  scene.add(routeRibbon);

  const bookmarks = buildBookmarks(route, landmarks.landmarks);
  const routeSampler = new RouteSampler(route.loop);

  // State
  let cameraMode: CameraMode = 'orbit';
  let useOrtho = false;
  let activeBookmark: BookmarkKey | null = 'spawn';
  let comparisonEnabled = false;
  let comparisonLayer: ComparisonLayer | null = null;
  let comparisonBuiltSignature = '';
  let comparisonLoading = false;
  let cachedGameMap: GameMapData | null = null;
  let tourPlaying = false;
  let tourProgress = 0;
  let contextLostCount = 0;
  let contextIsLost = false;
  let firstFrameMs = 0;

  // Street (1.8 m eye-level) look state
  let streetYaw = 0;
  let streetPitch = 0;
  let streetDragPointerId: number | null = null;
  let streetDragLastX = 0;
  let streetDragLastY = 0;

  // Keyboard movement state
  const keysDown = new Set<string>();

  // Frame timing circular buffer (last 180 frames)
  const frameDeltasMs: number[] = [];

  // Landmark 2D projected markers
  const markers: MarkerDef[] = [];
  const createMarker = (
    id: string,
    label: string,
    heightLabel: string,
    worldPos: Vec3,
    bookmark: BookmarkKey,
    isMismatch = false,
  ): MarkerDef => {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = `landmark-pin${isMismatch ? ' is-mismatch' : ''}`;
    el.innerHTML = `<span class="pin-dot"></span><span>${label}</span><span class="pin-height">${heightLabel}</span>`;
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      setView(bookmark);
    });
    markerLayer.appendChild(el);
    return {
      id,
      label,
      heightLabel,
      worldPos: new THREE.Vector3(worldPos[0], worldPos[1], worldPos[2]),
      bookmark,
      isMismatch,
      el,
    };
  };

  for (const lm of landmarks.landmarks) {
    const bmMap: Record<string, BookmarkKey> = {
      nwz_i: 'nwz',
      nwz_ii: 'nwz',
      informatik: 'u38',
      iz: 'iz',
      hds: 'hds',
      pwr47: 'mensa',
    };
    const topY = lm.world[1] + (lm.measuredHeightM ?? 12) + 4;
    markers.push(
      createMarker(
        lm.key,
        lm.label.split(' (')[0],
        lm.measuredHeightM ? `${lm.measuredHeightM.toFixed(1)}m` : '',
        [lm.world[0], topY, lm.world[2]],
        bmMap[lm.key] ?? 'spawn',
      ),
    );
  }
  markers.push(
    createMarker(
      'underpass',
      'PWR 45 Underpass',
      '4.5m clear',
      [-451.5, 9.5, -271],
      'underpass',
    ),
  );

  // Misplaced game "Informatik" marker (shown only when Comparison Mode is active)
  const [misInfoX, misInfoZ] = gameToWorldXZ(40.99, 503.04, route.gameToWorld);
  const gameInfoMarker = createMarker(
    'game_informatik_mismatch',
    'Game "Informatik" (Ammonitenweg 11)',
    '224.6m off',
    [misInfoX, 24, misInfoZ],
    'u38',
    true,
  );
  gameInfoMarker.el.style.display = 'none';
  markers.push(gameInfoMarker);

  const sampleTerrainFallback = (wx: number, wz: number): number => {
    const y = streamer.sampleWorldTerrainY(wx, wz);
    return y !== null ? y : route.spawn[1];
  };

  const syncStreetOrientationFromCamera = () => {
    const dir = new THREE.Vector3();
    perspCamera.getWorldDirection(dir);
    streetYaw = Math.atan2(-dir.x, -dir.z);
    streetPitch = Math.asin(Math.max(-0.98, Math.min(0.98, dir.y)));
  };

  const applyStreetOrientation = () => {
    const euler = new THREE.Euler(streetPitch, streetYaw, 0, 'YXZ');
    perspCamera.quaternion.setFromEuler(euler);
    const groundY = streamer.sampleWorldTerrainY(
      perspCamera.position.x,
      perspCamera.position.z,
    );
    if (groundY !== null) {
      perspCamera.position.y = groundY + 1.8;
    }
  };

  const setCameraMode = (mode: CameraMode) => {
    if (useOrtho && mode === 'street') {
      useOrtho = false;
      streamer.setOverviewMode(false);
    }
    cameraMode = mode;
    controls.enabled = mode === 'orbit' && !useOrtho;
    if (mode === 'street') {
      tourPlaying = false;
      const bm = activeBookmark ? bookmarks[activeBookmark] : null;
      if (bm && !bm.orthographic) {
        perspCamera.position.set(...bm.streetPosition);
        perspCamera.lookAt(...bm.streetTarget);
      }
      syncStreetOrientationFromCamera();
      applyStreetOrientation();
    } else {
      const dir = new THREE.Vector3();
      perspCamera.getWorldDirection(dir);
      controls.target
        .copy(perspCamera.position)
        .addScaledVector(dir, 35);
      controls.update();
    }
    if (hud) hud.update(getStats());
  };

  const setView = (key: BookmarkKey) => {
    const bm: CameraBookmark | undefined = bookmarks[key];
    if (!bm) return;
    activeBookmark = key;
    tourPlaying = false;
    hud.setBookmarkNote(bm);

    if (bm.orthographic) {
      useOrtho = true;
      cameraMode = 'orbit';
      controls.enabled = false;
      orthoHalfWidth = bm.orthoHalfWidth ?? 560;
      const vp = getViewportSize();
      updateOrthoFrustum(vp.width, vp.height);
      orthoCamera.position.set(...bm.position);
      orthoCamera.up.set(0, 0, -1); // North up, East right (matches overlay_loop.jpg)
      orthoCamera.lookAt(...bm.target);
      scene.fog = null;
      streamer.setOverviewMode(true);
      streamer.update(bm.target[0], bm.target[2]);
      hud.update(getStats());
      return;
    }

    useOrtho = false;
    scene.fog = new THREE.FogExp2(0xcde2f5, 0.00042);
    streamer.setOverviewMode(false);

    if (cameraMode === 'street') {
      controls.enabled = false;
      perspCamera.position.set(...bm.streetPosition);
      perspCamera.lookAt(...bm.streetTarget);
      syncStreetOrientationFromCamera();
      applyStreetOrientation();
      streamer.update(perspCamera.position.x, perspCamera.position.z);
    } else {
      controls.enabled = true;
      perspCamera.up.set(0, 1, 0);
      perspCamera.position.set(...bm.position);
      controls.target.set(...bm.target);
      controls.update();
      streamer.update(bm.target[0], bm.target[2]);
    }
    hud.update(getStats());
  };

  const rebuildComparisonIfNeeded = () => {
    if (!comparisonEnabled || !cachedGameMap) return;
    const sig = streamer.getLoadedChunkIds().join(',');
    if (comparisonLayer && comparisonBuiltSignature === sig) {
      comparisonLayer.group.visible = true;
      return;
    }
    if (comparisonLayer) {
      scene.remove(comparisonLayer.group);
      comparisonLayer.dispose();
      comparisonLayer = null;
    }
    comparisonLayer = buildComparisonLayer(
      cachedGameMap,
      route,
      landmarks.landmarks,
      sampleTerrainFallback,
    );
    comparisonLayer.group.visible = comparisonEnabled;
    comparisonBuiltSignature = sig;
    scene.add(comparisonLayer.group);
    // Keep misplaced Game "Informatik" marker aligned to true DGM1 terrain height
    const misGroundY = sampleTerrainFallback(misInfoX, misInfoZ);
    gameInfoMarker.worldPos.set(misInfoX, misGroundY + 21, misInfoZ);
  };

  const setComparison = async (enabled: boolean) => {
    comparisonEnabled = enabled;
    if (!enabled) {
      if (comparisonLayer) {
        comparisonLayer.group.visible = false;
      }
      gameInfoMarker.el.style.display = 'none';
      hud.update(getStats());
      return;
    }
    if (cachedGameMap) {
      rebuildComparisonIfNeeded();
      hud.update(getStats());
      return;
    }
    if (comparisonLoading) return;
    comparisonLoading = true;
    try {
      const res = await fetch('/data/game-map.json');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      cachedGameMap = (await res.json()) as GameMapData;
      rebuildComparisonIfNeeded();
    } catch (err) {
      console.warn('[campus-viewer] comparison map failed:', err);
      comparisonEnabled = false;
    } finally {
      comparisonLoading = false;
      hud.update(getStats());
    }
  };

  const setTour = (playing: boolean, progress?: number) => {
    if (progress !== undefined) {
      tourProgress = ((progress % 1) + 1) % 1;
    }
    tourPlaying = playing;
    if (playing) {
      useOrtho = false;
      cameraMode = 'orbit';
      controls.enabled = false;
      scene.fog = new THREE.FogExp2(0xcde2f5, 0.00042);
      streamer.setOverviewMode(false);
      activeBookmark = null;
      const sample = routeSampler.sample(tourProgress);
      const terrY = sampleTerrainFallback(sample.pos[0], sample.pos[2]);
      perspCamera.position.set(sample.pos[0], terrY + 2.4, sample.pos[2]);
      perspCamera.lookAt(sample.lookAt[0], sample.lookAt[1] + 2.0, sample.lookAt[2]);
      streamer.update(sample.pos[0], sample.pos[2]);
    } else if (!useOrtho) {
      controls.enabled = cameraMode === 'orbit';
      // Sync OrbitControls target ahead of current camera view so stopping Tour never snaps back (M4)
      if (cameraMode === 'orbit') {
        const dir = new THREE.Vector3();
        perspCamera.getWorldDirection(dir);
        controls.target.copy(perspCamera.position).addScaledVector(dir, 35);
        controls.update();
      }
    }
    hud.update(getStats());
  };

  const setProfile = (nextProfile: QualityProfile) => {
    profile = nextProfile;
    applyRendererSize();
    streamer.setProfile(profile);
    const focus = useOrtho ? orthoCamera.position : controls.target;
    streamer.update(focus.x, focus.z);
    hud.update(getStats());
  };

  const stepStreet = (meters: number) => {
    if (cameraMode !== 'street') return;
    const forward = new THREE.Vector3(
      -Math.sin(streetYaw),
      0,
      -Math.cos(streetYaw),
    );
    perspCamera.position.addScaledVector(forward, meters);
    applyStreetOrientation();
    streamer.update(perspCamera.position.x, perspCamera.position.z);
  };

  const hud = new ViewerHud(
    hudRoot,
    bookmarks,
    texturesManifest,
    profile,
    {
      onSelectBookmark: (k) => setView(k),
      onSetCameraMode: (m) => setCameraMode(m),
      onToggleComparison: () => void setComparison(!comparisonEnabled),
      onToggleTour: () => setTour(!tourPlaying),
      onSetProfile: (p) => setProfile(p),
      onStreetStep: (m) => stepStreet(m),
    },
  );

  // Street pointer drag look (mouse + single touch)
  canvas.addEventListener('pointerdown', (e) => {
    if (cameraMode !== 'street' || useOrtho) return;
    streetDragPointerId = e.pointerId;
    streetDragLastX = e.clientX;
    streetDragLastY = e.clientY;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (cameraMode !== 'street' || streetDragPointerId !== e.pointerId) return;
    const dx = e.clientX - streetDragLastX;
    const dy = e.clientY - streetDragLastY;
    streetDragLastX = e.clientX;
    streetDragLastY = e.clientY;
    streetYaw -= dx * 0.0055;
    streetPitch = Math.max(
      -1.15,
      Math.min(1.15, streetPitch - dy * 0.0045),
    );
    applyStreetOrientation();
  });
  const endStreetDrag = (e: PointerEvent) => {
    if (streetDragPointerId === e.pointerId) {
      streetDragPointerId = null;
    }
  };
  canvas.addEventListener('pointerup', endStreetDrag);
  canvas.addEventListener('pointercancel', endStreetDrag);

  // Keyboard shortcuts
  const keyToBookmark: Record<string, BookmarkKey> = {
    '1': 'spawn',
    '2': 'nwz',
    '3': 'u38',
    '4': 'underpass',
    '5': 'mensa',
    '6': 'iz',
    '7': 'hds',
    '8': 'top',
  };
  window.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
      return;
    }
    const bm = keyToBookmark[e.key];
    if (bm) {
      setView(bm);
      return;
    }
    const lower = e.key.toLowerCase();
    if (lower === 'v') {
      setCameraMode(cameraMode === 'orbit' ? 'street' : 'orbit');
      return;
    }
    if (lower === 'c') {
      void setComparison(!comparisonEnabled);
      return;
    }
    if (lower === 't') {
      setTour(!tourPlaying);
      return;
    }
    keysDown.add(lower);
  });
  window.addEventListener('keyup', (e) => {
    keysDown.delete(e.key.toLowerCase());
  });

  // Resize, ResizeObserver on #app (100dvh), and orientationchange (M4 / TEST_PLAN E4)
  window.addEventListener('resize', applyRendererSize);
  window.addEventListener('orientationchange', () => {
    setTimeout(applyRendererSize, 60);
  });
  const resizeObserver =
    typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => applyRendererSize())
      : null;
  resizeObserver?.observe(appRoot);

  // Release GPU resources cleanly on page teardown
  window.addEventListener('pagehide', () => {
    resizeObserver?.disconnect();
    streamer.disposeAll();
    facadeLib.dispose();
    comparisonLayer?.dispose();
    routeRibbon.traverse((obj) => {
      if (obj instanceof THREE.Line) {
        obj.geometry.dispose();
        if (obj.material instanceof THREE.Material) obj.material.dispose();
      }
    });
    renderer.dispose();
  });

  // WebGL context lost / restored (TEST_PLAN E7)
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    contextLostCount++;
    contextIsLost = true;
    hud.setContextLostVisible(true);
  });
  canvas.addEventListener('webglcontextrestored', () => {
    contextIsLost = false;
    hud.setContextLostVisible(false);
    applyRendererSize();
    renderer.render(scene, useOrtho ? orthoCamera : perspCamera);
  });

  // Pause when tab hidden (CONTRACT section 7)
  let isHidden = document.hidden;
  document.addEventListener('visibilitychange', () => {
    isHidden = document.hidden;
    if (!isHidden) {
      lastFrameTime = performance.now();
    }
  });

  const getStats = (): CampusStats => {
    const sortedMs = [...frameDeltasMs].sort((a, b) => a - b);
    const frameMsP50 = percentile(sortedMs, 0.5);
    const frameMsP95 = percentile(sortedMs, 0.95);
    const fpsP50 = frameMsP50 > 0 ? 1000 / frameMsP50 : 0;
    const fpsP5 = frameMsP95 > 0 ? 1000 / frameMsP95 : 0;

    const cam = useOrtho ? orthoCamera : perspCamera;
    const camWorld: Vec3 = [cam.position.x, cam.position.y, cam.position.z];
    const camUtm = worldToUtm(
      camWorld[0],
      camWorld[1],
      camWorld[2],
      manifest.regionOriginUtm,
      manifest.heightOrigin,
    );

    return {
      chunksLoaded: streamer.loadedCount,
      chunksTotal: streamer.totalCount,
      chunksFailed: streamer.failedCount,
      drawCalls: renderer.info.render.calls,
      triangles: renderer.info.render.triangles,
      textures: renderer.info.memory.textures,
      geometries: renderer.info.memory.geometries,
      transferBytes: computeTransferBytes(),
      gpuTextureEstimateBytes: streamer.gpuTextureEstimateBytes,
      firstFrameMs,
      fpsP50,
      fpsP5,
      frameMsP50,
      frameMsP95,
      contextLost: contextLostCount,
      cameraMode,
      profile,
      comparisonEnabled,
      tourPlaying,
      activeBookmark,
      cameraWorld: camWorld,
      cameraUtm: camUtm,
    };
  };

  // Start at Spawn view and wait for initial chunks before marking __campus.ready
  setView('spawn');

  window.__campus = {
    ready: readyPromise,
    stats: getStats,
    setView: (bm) => setView(bm),
    setCameraMode: (m) => setCameraMode(m),
    setComparison: (on) => {
      void setComparison(on);
    },
    setTour: (playing, progress) => setTour(playing, progress),
    setProfile: (p) => setProfile(p),
    getComparisonBaseY: (buildingId) =>
      comparisonLayer?.baseYByBuildingId.get(buildingId) ?? null,
    waitForIdle: (timeoutMs = 15_000) => streamer.waitForIdle(timeoutMs),
  };

  // Projected landmark markers update
  const projVec = new THREE.Vector3();
  const updateMarkers = (cam: THREE.Camera) => {
    const { width: w, height: h } = getViewportSize();
    for (const m of markers) {
      if (m.isMismatch && !comparisonEnabled) {
        m.el.style.display = 'none';
        continue;
      }
      projVec.copy(m.worldPos).project(cam);
      const visible =
        projVec.z >= -1 &&
        projVec.z <= 1 &&
        projVec.x >= -0.95 &&
        projVec.x <= 0.95 &&
        projVec.y >= -0.88 &&
        projVec.y <= 0.88;
      if (!visible) {
        m.el.style.display = 'none';
        continue;
      }
      const rawSx = (projVec.x * 0.5 + 0.5) * w;
      const sy = (-projVec.y * 0.5 + 0.5) * h;
      m.el.style.display = 'inline-flex';
      const halfPinW = Math.min((m.el.offsetWidth || 100) * 0.5, w * 0.45);
      const sx = Math.max(halfPinW + 8, Math.min(w - halfPinW - 8, rawSx));
      m.el.style.left = `${sx.toFixed(1)}px`;
      m.el.style.top = `${sy.toFixed(1)}px`;
    }
  };

  // Main render loop
  let lastFrameTime = performance.now();
  let lastHudUpdate = 0;
  let lastStreamUpdate = 0;

  const tick = (now: number) => {
    requestAnimationFrame(tick);
    if (isHidden || contextIsLost) return;

    const dtMs = Math.min(250, Math.max(1, now - lastFrameTime));
    lastFrameTime = now;
    const dt = dtMs / 1000;

    frameDeltasMs.push(dtMs);
    if (frameDeltasMs.length > 180) frameDeltasMs.shift();

    // Tour playback along 2.5 km campus loop
    if (tourPlaying) {
      // ~38 m/s tour glide (full loop ~65 seconds)
      tourProgress = (tourProgress + (dt * 38) / routeSampler.totalLength) % 1;
      const sample = routeSampler.sample(tourProgress);
      const terrY = sampleTerrainFallback(sample.pos[0], sample.pos[2]);
      perspCamera.position.set(sample.pos[0], terrY + 2.4, sample.pos[2]);
      perspCamera.lookAt(
        sample.lookAt[0],
        sample.lookAt[1] + 2.0,
        sample.lookAt[2],
      );
    } else if (!useOrtho) {
      // Keyboard WASD / arrow navigation
      const moveFwd =
        (keysDown.has('w') || keysDown.has('arrowup') ? 1 : 0) -
        (keysDown.has('s') || keysDown.has('arrowdown') ? 1 : 0);
      const moveRight =
        (keysDown.has('d') || keysDown.has('arrowright') ? 1 : 0) -
        (keysDown.has('a') || keysDown.has('arrowleft') ? 1 : 0);

      if (cameraMode === 'street') {
        if (moveFwd !== 0 || moveRight !== 0) {
          const speed = 18 * dt;
          const fwd = new THREE.Vector3(
            -Math.sin(streetYaw),
            0,
            -Math.cos(streetYaw),
          );
          const right = new THREE.Vector3(
            Math.cos(streetYaw),
            0,
            -Math.sin(streetYaw),
          );
          perspCamera.position.addScaledVector(fwd, moveFwd * speed);
          perspCamera.position.addScaledVector(right, moveRight * speed);
        }
        applyStreetOrientation();
      } else {
        if (moveFwd !== 0 || moveRight !== 0) {
          const speed = 90 * dt;
          const fwd = new THREE.Vector3();
          perspCamera.getWorldDirection(fwd);
          fwd.y = 0;
          if (fwd.lengthSq() > 1e-6) fwd.normalize();
          const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
          const delta = new THREE.Vector3()
            .addScaledVector(fwd, moveFwd * speed)
            .addScaledVector(right, moveRight * speed);
          perspCamera.position.add(delta);
          controls.target.add(delta);
        }
        controls.update();
      }
    }

    // Periodic chunk streaming update (~5 Hz)
    if (now - lastStreamUpdate > 180) {
      lastStreamUpdate = now;
      const focusX = useOrtho
        ? orthoCamera.position.x
        : cameraMode === 'street' || tourPlaying
          ? perspCamera.position.x
          : controls.target.x;
      const focusZ = useOrtho
        ? orthoCamera.position.z
        : cameraMode === 'street' || tourPlaying
          ? perspCamera.position.z
          : controls.target.z;
      streamer.update(focusX, focusZ);
    }

    const activeCam = useOrtho ? orthoCamera : perspCamera;
    renderer.render(scene, activeCam);
    if (firstFrameMs === 0) {
      firstFrameMs = performance.now() - bootStartMs;
    }

    updateMarkers(activeCam);

    if (now - lastHudUpdate > 200) {
      lastHudUpdate = now;
      hud.update(getStats());
    }
  };

  requestAnimationFrame(tick);

  // Wait for initial streamed chunks around spawn, then resolve __campus.ready
  await streamer.waitForIdle(15_000);
  // Render one guaranteed frame with loaded chunks before resolving ready
  renderer.render(scene, useOrtho ? orthoCamera : perspCamera);
  if (firstFrameMs === 0) {
    firstFrameMs = performance.now() - bootStartMs;
  }
  hud.update(getStats());
  resolveReady();
}

boot().catch((err) => {
  rejectReady(err);
  console.error('[campus-viewer] fatal boot error:', err);
  const hudRoot = document.getElementById('hud-root');
  if (hudRoot) {
    hudRoot.innerHTML = `<div style="padding:16px;background:#7f1d1d;color:#fff;font-family:sans-serif;pointer-events:auto;">Viewer failed to initialize: ${String(err)}</div>`;
  }
});
