import type { CampusMapData } from '../types/map.ts';
import type { VehicleState } from '../sim/vehicle.ts';

export interface MinimapAdapter {
  update(state: VehicleState): void;
  dispose?(): void;
}

export interface HudCallbacks {
  onPauseClick: () => void;
  onResumeClick: () => void;
  onResetSpawnClick: () => void;
  onRetryClick: () => void;
  onCreditsToggle: (open: boolean) => void;
}

export function formatInteractPrompt(text: string, isTouch: boolean): string {
  return isTouch ? text.replace(/^\[E\]\s*/, '[CAR] ') : text;
}

export class HudController {
  private readonly roadEl = document.getElementById('hud-road-name')!;
  private readonly landmarkEl = document.getElementById('hud-landmark')!;
  private readonly landmarkNameEl = document.getElementById('hud-landmark-name');
  private readonly landmarkDistEl = document.getElementById('hud-landmark-dist');
  private readonly speedEl = document.getElementById('hud-speed')!;
  private readonly gearEl = document.getElementById('hud-gear')!;
  private readonly handbrakeEl = document.getElementById('hud-handbrake')!;
  private readonly pauseOverlay = document.getElementById('pause-overlay')!;
  private readonly creditsOverlay = document.getElementById('credits-overlay')!;
  private readonly errorOverlay = document.getElementById('error-overlay')!;
  private readonly errorTitle = document.getElementById('error-title')!;
  private readonly errorMessage = document.getElementById('error-message')!;
  private readonly interactPromptEl = document.getElementById('hud-interact-prompt');
  readonly minimapCanvas = document.getElementById('hud-minimap') as HTMLCanvasElement | null;

  private minimapAdapter: MinimapAdapter | null = null;
  private creditsOpen = false;
  private pauseOpen = false;
  private readonly listenerAbort = new AbortController();

  constructor(map: CampusMapData | null, callbacks: HudCallbacks) {
    const signal = this.listenerAbort.signal;
    document.getElementById('btn-pause')?.addEventListener('click', () => callbacks.onPauseClick(), { signal });
    document.getElementById('btn-resume')?.addEventListener('click', () => callbacks.onResumeClick(), { signal });
    document.getElementById('btn-reset-spawn')?.addEventListener('click', () => callbacks.onResetSpawnClick(), { signal });
    document.getElementById('btn-retry')?.addEventListener('click', () => callbacks.onRetryClick(), { signal });
    document.getElementById('btn-credits')?.addEventListener('click', () => {
      this.setCreditsOpen(true);
      callbacks.onCreditsToggle(true);
    }, { signal });
    document.getElementById('btn-close-credits')?.addEventListener('click', () => {
      this.setCreditsOpen(false);
      callbacks.onCreditsToggle(false);
    }, { signal });

    if (map && this.minimapCanvas) {
      this.minimapAdapter = this.createFallbackMinimap(this.minimapCanvas, map);
    }
  }

  dispose(): void {
    this.listenerAbort.abort();
    this.minimapAdapter?.dispose?.();
    this.minimapAdapter = null;
  }

  /**
   * Pluggable mount point for src/ui/campusMinimap.ts integration.
   */
  setMinimapAdapter(adapter: MinimapAdapter): void {
    this.minimapAdapter?.dispose?.();
    this.minimapAdapter = adapter;
  }

  /**
   * Contextual Korean/localized prompt slot for parked vehicle switching (KeyE).
   */
  setInteractPrompt(text: string | null): void {
    if (!this.interactPromptEl) return;
    if (text) {
      const isTouch = document.documentElement.classList.contains('has-touch-controls');
      this.interactPromptEl.textContent = formatInteractPrompt(text, isTouch);
      this.interactPromptEl.classList.remove('hidden');
    } else {
      this.interactPromptEl.textContent = '';
      this.interactPromptEl.classList.add('hidden');
    }
  }

  isCreditsOpen(): boolean {
    return this.creditsOpen;
  }

  isPauseOpen(): boolean {
    return this.pauseOpen;
  }

  setPaused(paused: boolean): void {
    this.pauseOpen = paused;
    this.pauseOverlay.classList.toggle('hidden', !paused);
  }

  setCreditsOpen(open: boolean): void {
    this.creditsOpen = open;
    this.creditsOverlay.classList.toggle('hidden', !open);
  }

  showError(title: string, message: string): void {
    this.errorTitle.textContent = title;
    this.errorMessage.textContent = message;
    this.errorOverlay.classList.remove('hidden');
  }

  hideError(): void {
    this.errorOverlay.classList.add('hidden');
  }

  update(state: VehicleState): void {
    const absKmh = Math.round(Math.abs(state.speedKmh));
    this.speedEl.textContent = String(absKmh);

    this.gearEl.textContent = state.gear;
    this.gearEl.dataset.gear = state.gear;
    this.gearEl.className =
      state.gear === 'R'
        ? 'gear-badge gear-r'
        : state.gear === 'D'
          ? 'gear-badge gear-d'
          : 'gear-badge gear-n';

    this.handbrakeEl.classList.toggle('hidden', !state.handbraking);
    this.roadEl.textContent = state.roadName;
    if (state.nearestLandmark) {
      if (this.landmarkNameEl && this.landmarkDistEl) {
        this.landmarkNameEl.textContent = state.nearestLandmark.name;
        this.landmarkDistEl.textContent = `· ${state.nearestLandmark.distance} m`;
      } else {
        this.landmarkEl.textContent = `${state.nearestLandmark.name} · ${state.nearestLandmark.distance} m`;
      }
    } else if (this.landmarkNameEl && this.landmarkDistEl) {
      this.landmarkNameEl.textContent = 'Universität Stuttgart · Campus Vaihingen';
      this.landmarkDistEl.textContent = '';
    } else {
      this.landmarkEl.textContent = 'Universität Stuttgart · Campus Vaihingen';
    }

    this.minimapAdapter?.update(state);
  }

  /**
   * Minimal temporary fallback minimap until src/ui/campusMinimap.ts is integrated.
   */
  private createFallbackMinimap(canvas: HTMLCanvasElement, map: CampusMapData): MinimapAdapter {
    const ctx = canvas.getContext('2d');
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const [x, z] of [...map.loop.points, ...map.spur.points]) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    const pad = 14;
    const span = Math.max(maxX - minX, maxZ - minZ, 1);
    const scale = (canvas.width - pad * 2) / span;
    const ox = (canvas.width - (maxX - minX) * scale) * 0.5;
    const oz = (canvas.height - (maxZ - minZ) * scale) * 0.5;
    const toCanvas = (x: number, z: number): [number, number] => [
      ox + (x - minX) * scale,
      oz + (z - minZ) * scale,
    ];

    return {
      update(state: VehicleState) {
        if (!ctx) return;
        ctx.clearRect(0, 0, canvas.width, canvas.height);

        // Draw loop
        ctx.strokeStyle = 'rgba(226, 232, 240, 0.72)';
        ctx.lineWidth = 3;
        ctx.beginPath();
        map.loop.points.forEach(([x, z], idx) => {
          const [cx, cz] = toCanvas(x, z);
          if (idx === 0) ctx.moveTo(cx, cz);
          else ctx.lineTo(cx, cz);
        });
        ctx.closePath();
        ctx.stroke();

        // Draw Allmandring spur
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.75)';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        map.spur.points.forEach(([x, z], idx) => {
          const [cx, cz] = toCanvas(x, z);
          if (idx === 0) ctx.moveTo(cx, cz);
          else ctx.lineTo(cx, cz);
        });
        ctx.stroke();

        // Gate marker
        const [gx, gz] = toCanvas(map.spur.gate.position[0], map.spur.gate.position[1]);
        ctx.fillStyle = '#ef4444';
        ctx.beginPath();
        ctx.arc(gx, gz, 3, 0, Math.PI * 2);
        ctx.fill();

        // Player arrow
        const [px, pz] = toCanvas(state.x, state.z);
        ctx.save();
        ctx.translate(px, pz);
        ctx.rotate(Math.atan2(Math.sin(state.heading), Math.cos(state.heading)) * -1 + Math.PI);
        ctx.fillStyle = '#38bdf8';
        ctx.beginPath();
        ctx.moveTo(0, -6);
        ctx.lineTo(4.5, 5);
        ctx.lineTo(0, 2.5);
        ctx.lineTo(-4.5, 5);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      },
    };
  }
}
