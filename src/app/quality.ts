import { QUALITY, type QualityProfile } from '../contracts/app.ts';

export type QualityMode = 'auto' | 'low' | 'medium' | 'high';

export interface QualityController {
  getMode(): QualityMode;
  setMode(mode: QualityMode): void;
  onChange(cb: (mode: QualityMode) => void): () => void;
}

export interface QualityLevelSpec {
  readonly level: number;
  readonly label: 'low' | 'medium-low' | 'medium' | 'high';
  readonly resolutionScale: number;
  readonly shadows: boolean;
  readonly viewDistanceScale: number;
  readonly fogNearM: number;
  readonly fogFarM: number;
}

export interface AdaptiveQualityController extends QualityController {
  readonly profile: QualityProfile;
  readonly targetFps: number;
  /** Current active level index (0 = lowest, levels.length - 1 = highest). */
  getLevel(): number;
  /** Current active rendering settings derived from mode + adaptive level. */
  getActiveSettings(): QualityLevelSpec;
  /**
   * Compute the clamped pixel ratio for the current level, guaranteeing
   * rendering never drops below a readable resolution.
   */
  getPixelRatio(devicePixelRatio: number): number;
  /**
   * Feed one animation frame duration. Frames while loading, paused, hidden,
   * travelling, or single isolated hiccups are ignored.
   */
  recordFrame(dtMs: number, nowMs: number, suspended?: boolean): void;
  /**
   * Mark a temporary suspension (loading, pause, tab hide, fast travel).
   * Resets rolling pressure and starts a short post-resume grace window.
   */
  setSuspended(reason: string, active: boolean, nowMs?: number): void;
  /** Subscribe to effective level/settings changes (for renderer/fog/streamer). */
  onLevelChange(cb: (spec: QualityLevelSpec) => void): () => void;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface CreateQualityControllerOptions {
  profile: QualityProfile;
  storage?: StorageLike | null;
  storageKey?: string;
  /** Initial clock value in ms (for deterministic tests). */
  nowMs?: number;
  /** Override timings for tests. */
  downgradeHoldMs?: number;
  upgradeHoldMs?: number;
  graceMs?: number;
}

export const QUALITY_STORAGE_KEY = '0711-drive:quality';
export const MIN_READABLE_PIXEL_RATIO = 0.7;
export const DEFAULT_DOWNGRADE_HOLD_MS = 4_000;
export const DEFAULT_UPGRADE_HOLD_MS = 12_000;
export const DEFAULT_GRACE_MS = 1_000;
const OSCILLATION_WINDOW_MS = 30_000;
const MAX_UPGRADE_HOLD_MS = 60_000;
const WINDOW_DURATION_MS = 1_000;
const MIN_WINDOW_SAMPLES = 8;
/** Long frames are provisional until a second consecutive long frame confirms sustained load. */
const SINGLE_HICCUP_MS = 150;

const VALID_MODES: readonly QualityMode[] = ['auto', 'low', 'medium', 'high'];

function isQualityMode(value: unknown): value is QualityMode {
  return typeof value === 'string' && (VALID_MODES as readonly string[]).includes(value);
}

function makeFog(profile: QualityProfile, viewDistanceScale: number): { fogNearM: number; fogFarM: number } {
  const base = QUALITY[profile];
  if (viewDistanceScale >= 0.999) {
    return { fogNearM: base.fogNearM, fogFarM: base.fogFarM };
  }
  const loadRadiusM = Math.max(150, Math.round(base.loadRadiusM * viewDistanceScale));
  // Keep fogFarM inside the loaded chunk boundary so an unloaded edge is never visible.
  const fogFarM = Math.min(Math.round(base.fogFarM * viewDistanceScale), loadRadiusM);
  const fogNearM = Math.round(fogFarM * 0.45);
  return { fogNearM, fogFarM };
}

/**
 * Step-by-step quality ladder per profile:
 * - Desktop (60 fps): resolution scale -> shadows off -> view distance (fog + chunk radius).
 * - Mobile (30 fps, shadows already off): resolution scale -> lower readable scale -> view distance.
 */
export function buildQualityLadder(profile: QualityProfile): readonly QualityLevelSpec[] {
  const fullFog = makeFog(profile, 1);
  const shortFog = makeFog(profile, 0.72);
  if (profile === 'desktop') {
    return [
      { level: 0, label: 'low', resolutionScale: 0.68, shadows: false, viewDistanceScale: 0.72, ...shortFog },
      { level: 1, label: 'medium-low', resolutionScale: 0.78, shadows: false, viewDistanceScale: 1.0, ...fullFog },
      { level: 2, label: 'medium', resolutionScale: 0.78, shadows: true, viewDistanceScale: 1.0, ...fullFog },
      { level: 3, label: 'high', resolutionScale: 1.0, shadows: true, viewDistanceScale: 1.0, ...fullFog },
    ];
  }
  return [
    { level: 0, label: 'low', resolutionScale: 0.65, shadows: false, viewDistanceScale: 0.72, ...shortFog },
    { level: 1, label: 'medium-low', resolutionScale: 0.65, shadows: false, viewDistanceScale: 1.0, ...fullFog },
    { level: 2, label: 'medium', resolutionScale: 0.78, shadows: false, viewDistanceScale: 1.0, ...fullFog },
    { level: 3, label: 'high', resolutionScale: 1.0, shadows: false, viewDistanceScale: 1.0, ...fullFog },
  ];
}

function defaultStorage(): StorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Storage access blocked (private browsing / sandbox).
  }
  return null;
}

function readSavedMode(storage: StorageLike | null, key: string): QualityMode {
  if (!storage) return 'auto';
  try {
    const raw = storage.getItem(key);
    return isQualityMode(raw) ? raw : 'auto';
  } catch {
    return 'auto';
  }
}

function writeSavedMode(storage: StorageLike | null, key: string, mode: QualityMode): void {
  if (!storage) return;
  try {
    storage.setItem(key, mode);
  } catch {
    // Ignore quota / security errors.
  }
}

function percentile(values: readonly number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
}

function fixedLevelForMode(mode: Exclude<QualityMode, 'auto'>): number {
  if (mode === 'low') return 0;
  if (mode === 'medium') return 2;
  return 3;
}

export function createQualityController(
  options: CreateQualityControllerOptions,
): AdaptiveQualityController {
  const { profile } = options;
  const storage = options.storage === undefined ? defaultStorage() : options.storage;
  const storageKey = options.storageKey ?? QUALITY_STORAGE_KEY;
  const ladder = buildQualityLadder(profile);
  const maxLevel = ladder.length - 1;

  const targetFps = profile === 'desktop' ? 60 : 30;
  const targetMs = 1_000 / targetFps;
  // Miss threshold (~48 fps desktop, ~25 fps mobile).
  const slowThresholdMs = profile === 'desktop' ? targetMs * 1.25 : targetMs * 1.2;
  // Calm threshold accepts steady vsync on-target frames (60 Hz = 16.7 ms on desktop,
  // 60 Hz or steady 30 fps = 33.3 ms on mobile) with a small jitter allowance.
  const calmThresholdMs = profile === 'desktop' ? targetMs * 1.08 : targetMs * 1.06;

  const downgradeHoldMs = options.downgradeHoldMs ?? DEFAULT_DOWNGRADE_HOLD_MS;
  const baseUpgradeHoldMs = options.upgradeHoldMs ?? DEFAULT_UPGRADE_HOLD_MS;
  const graceMs = options.graceMs ?? DEFAULT_GRACE_MS;

  let mode: QualityMode = readSavedMode(storage, storageKey);
  let activeLevel = mode === 'auto' ? maxLevel : fixedLevelForMode(mode);

  const modeListeners = new Set<(m: QualityMode) => void>();
  const levelListeners = new Set<(spec: QualityLevelSpec) => void>();
  const suspendReasons = new Set<string>();

  let graceUntilMs = (options.nowMs ?? 0) + graceMs;
  let windowDurationMs = 0;
  let pendingHiccupMs = 0;
  let consecutiveLongFrames = false;
  let frameSuspended = false;
  let windowSamples: number[] = [];
  let slowAccumMs = 0;
  let calmAccumMs = 0;
  let currentUpgradeHoldMs = baseUpgradeHoldMs;
  let lastUpgradeAtMs = -Infinity;
  let lastDowngradeAtMs = -Infinity;

  function resetWindow(): void {
    windowDurationMs = 0;
    windowSamples = [];
    pendingHiccupMs = 0;
    consecutiveLongFrames = false;
    slowAccumMs = 0;
    calmAccumMs = 0;
  }

  function applyLevel(nextLevel: number): void {
    const clamped = Math.max(0, Math.min(maxLevel, nextLevel));
    if (clamped === activeLevel) return;
    activeLevel = clamped;
    const spec = ladder[activeLevel];
    for (const cb of [...levelListeners]) cb(spec);
  }

  return {
    profile,
    targetFps,

    getMode(): QualityMode {
      return mode;
    },

    setMode(next: QualityMode): void {
      if (!isQualityMode(next) || next === mode) return;
      mode = next;
      writeSavedMode(storage, storageKey, mode);
      resetWindow();
      currentUpgradeHoldMs = baseUpgradeHoldMs;
      lastUpgradeAtMs = -Infinity;
      lastDowngradeAtMs = -Infinity;
      if (mode === 'auto') {
        applyLevel(maxLevel);
      } else {
        applyLevel(fixedLevelForMode(mode));
      }
      for (const cb of [...modeListeners]) cb(mode);
    },

    onChange(cb: (m: QualityMode) => void): () => void {
      modeListeners.add(cb);
      return () => modeListeners.delete(cb);
    },

    onLevelChange(cb: (spec: QualityLevelSpec) => void): () => void {
      levelListeners.add(cb);
      return () => levelListeners.delete(cb);
    },

    getLevel(): number {
      return activeLevel;
    },

    getActiveSettings(): QualityLevelSpec {
      return ladder[activeLevel];
    },

    getPixelRatio(devicePixelRatio: number): number {
      const safeDpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
      const capped = Math.min(safeDpr, QUALITY[profile].dprCap);
      const scaled = capped * ladder[activeLevel].resolutionScale;
      return Math.max(MIN_READABLE_PIXEL_RATIO, +scaled.toFixed(3));
    },

    setSuspended(reason: string, active: boolean, nowMs = performance.now()): void {
      if (active) {
        suspendReasons.add(reason);
        resetWindow();
      } else if (suspendReasons.delete(reason) && suspendReasons.size === 0) {
        resetWindow();
        graceUntilMs = Math.max(graceUntilMs, nowMs + graceMs);
      }
    },

    recordFrame(dtMs: number, nowMs: number, suspended = false): void {
      if (suspended) {
        frameSuspended = true;
        resetWindow();
        return;
      }
      if (frameSuspended) {
        frameSuspended = false;
        resetWindow();
        graceUntilMs = Math.max(graceUntilMs, nowMs + graceMs);
        // The first resumed frame may include time spent suspended.
        return;
      }
      if (mode !== 'auto' || suspendReasons.size > 0) return;
      if (!Number.isFinite(dtMs) || dtMs <= 0 || !Number.isFinite(nowMs)) return;
      if (nowMs - dtMs < graceUntilMs) return;

      // Discard isolated GC/OS stalls without hiding sustained low FPS.
      if (dtMs > SINGLE_HICCUP_MS) {
        if (!consecutiveLongFrames && pendingHiccupMs === 0) {
          pendingHiccupMs = dtMs;
          return;
        }
        if (pendingHiccupMs > 0) {
          windowSamples.push(pendingHiccupMs);
          windowDurationMs += pendingHiccupMs;
          pendingHiccupMs = 0;
        }
        consecutiveLongFrames = true;
      } else {
        pendingHiccupMs = 0;
        consecutiveLongFrames = false;
      }
      windowSamples.push(dtMs);
      windowDurationMs += dtMs;

      // Count only accepted sample durations, excluding grace, suspended time
      // and isolated hiccups from the pressure holds.
      const elapsed = windowDurationMs;
      if (elapsed < WINDOW_DURATION_MS || windowSamples.length < MIN_WINDOW_SAMPLES) {
        return;
      }

      const med = percentile(windowSamples, 0.5);
      const p90 = percentile(windowSamples, 0.9);
      windowDurationMs = 0;
      windowSamples = [];

      if (med > slowThresholdMs) {
        slowAccumMs += elapsed;
        calmAccumMs = 0;
        if (slowAccumMs >= downgradeHoldMs && activeLevel > 0) {
          // If we recently upgraded and quickly fell back, double the calm hold to prevent swinging.
          if (nowMs - lastUpgradeAtMs <= OSCILLATION_WINDOW_MS) {
            currentUpgradeHoldMs = Math.min(MAX_UPGRADE_HOLD_MS, currentUpgradeHoldMs * 2);
          }
          lastDowngradeAtMs = nowMs;
          resetWindow();
          graceUntilMs = nowMs + graceMs;
          applyLevel(activeLevel - 1);
        }
      } else if (med <= calmThresholdMs && p90 <= slowThresholdMs) {
        calmAccumMs += elapsed;
        slowAccumMs = 0;
        const cooldownElapsed = nowMs - lastDowngradeAtMs >= baseUpgradeHoldMs;
        if (cooldownElapsed && calmAccumMs >= currentUpgradeHoldMs && activeLevel < maxLevel) {
          lastUpgradeAtMs = nowMs;
          resetWindow();
          graceUntilMs = nowMs + graceMs;
          applyLevel(activeLevel + 1);
        }
      } else {
        // In the hysteresis dead-band between calm and slow: decay pressure without swinging.
        slowAccumMs = Math.max(0, slowAccumMs - elapsed * 0.5);
        calmAccumMs = 0;
      }
    },
  };
}
