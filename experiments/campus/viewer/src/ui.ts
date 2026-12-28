import { VERIFIED_LANDMARK_CREDITS, type CameraBookmark } from './bookmarks';
import type {
  BookmarkKey,
  CameraMode,
  CampusStats,
  QualityProfile,
  TexturesManifest,
} from './types';

export interface HudCallbacks {
  onSelectBookmark(key: BookmarkKey): void;
  onSetCameraMode(mode: CameraMode): void;
  onToggleComparison(): void;
  onToggleTour(): void;
  onSetProfile(profile: QualityProfile): void;
  onStreetStep(forward: number): void;
}

export class ViewerHud {
  private readonly root: HTMLElement;
  private readonly callbacks: HudCallbacks;
  private readonly bookmarkOrder: BookmarkKey[] = [
    'spawn',
    'nwz',
    'u38',
    'underpass',
    'mensa',
    'iz',
    'hds',
    'top',
  ];

  private readonly chunksEl: HTMLElement;
  private readonly transferEl: HTMLElement;
  private readonly fpsEl: HTMLElement;
  private readonly drawsEl: HTMLElement;
  private readonly trisEl: HTMLElement;
  private readonly gpuEl: HTMLElement;
  private readonly coordsEl: HTMLElement;
  private readonly profileBadgeEl: HTMLElement;
  private readonly controlsPanelEl: HTMLElement;
  private readonly toggleBtnEl: HTMLButtonElement;
  private readonly noteEl: HTMLElement;
  private readonly compareLegendEl: HTMLElement;
  private readonly streetPadEl: HTMLElement;
  private readonly creditsBackdropEl: HTMLElement;
  private readonly contextLostEl: HTMLElement;

  private readonly bookmarkButtons = new Map<BookmarkKey, HTMLButtonElement>();
  private readonly modeOrbitBtn: HTMLButtonElement;
  private readonly modeStreetBtn: HTMLButtonElement;
  private readonly tourBtn: HTMLButtonElement;
  private readonly compareBtn: HTMLButtonElement;
  private readonly profileDesktopBtn: HTMLButtonElement;
  private readonly profileMobileBtn: HTMLButtonElement;

  private collapsed: boolean;

  constructor(
    root: HTMLElement,
    bookmarks: Record<BookmarkKey, CameraBookmark>,
    texturesManifest: TexturesManifest,
    initialProfile: QualityProfile,
    callbacks: HudCallbacks,
  ) {
    this.root = root;
    this.callbacks = callbacks;
    this.collapsed =
      initialProfile === 'mobile' ||
      window.innerWidth <= 760 ||
      window.innerHeight <= 460;

    const cc0ListHtml = Object.entries(texturesManifest.textures)
      .map(
        ([key, entry]) =>
          `<li><code>${key}</code> — ${entry.provider} <em>${entry.asset}</em> (${entry.license}, ${entry.creationMethod})</li>`,
      )
      .join('');

    const photoCreditsHtml = VERIFIED_LANDMARK_CREDITS.map(
      (c) =>
        `<li>«${c.title}» — ${c.author}, ${c.license}, Wikimedia Commons (verified public-web candidate; not fetched at runtime)</li>`,
    ).join('');

    this.root.innerHTML = `
      <div class="hud-top">
        <div class="hud-card hud-header">
          <div class="hud-title-row">
            <h1 class="hud-title">Campus Vaihingen 3D</h1>
            <span class="hud-badge" id="hud-profile-badge">${initialProfile}</span>
          </div>
          <div class="hud-telemetry">
            <div class="telemetry-item">
              <span class="telemetry-label">Chunks</span>
              <span class="telemetry-val" id="stat-chunks">0 / 19</span>
            </div>
            <div class="telemetry-item">
              <span class="telemetry-label">Transfer</span>
              <span class="telemetry-val" id="stat-transfer">0.0 MB</span>
            </div>
            <div class="telemetry-item">
              <span class="telemetry-label">FPS / ms</span>
              <span class="telemetry-val" id="stat-fps">--</span>
            </div>
            <div class="telemetry-item">
              <span class="telemetry-label">Draws</span>
              <span class="telemetry-val" id="stat-draws">0</span>
            </div>
            <div class="telemetry-item">
              <span class="telemetry-label">Triangles</span>
              <span class="telemetry-val" id="stat-tris">0k</span>
            </div>
            <div class="telemetry-item">
              <span class="telemetry-label">GPU Est.</span>
              <span class="telemetry-val" id="stat-gpu">0 MB</span>
            </div>
          </div>
          <div class="hud-coords" id="stat-coords">UTM E -- · N -- · H -- m NHN</div>
        </div>

        <div style="display:flex;flex-direction:column;align-items:flex-end;gap:6px;">
          <button type="button" class="hud-controls-toggle" id="hud-toggle-btn" aria-expanded="${!this.collapsed}">
            ${this.collapsed ? 'Menu ▾' : 'Hide ▴'}
          </button>
          <div class="hud-card hud-controls-panel ${this.collapsed ? 'is-collapsed' : ''}" id="hud-controls-panel">
            <div>
              <div class="control-section-title">Landmarks &amp; Views (Keys 1–8)</div>
              <div class="btn-grid" id="bookmark-grid"></div>
            </div>
            <div>
              <div class="control-section-title">Camera &amp; Overlays</div>
              <div class="btn-row">
                <button type="button" class="hud-btn is-active" id="btn-mode-orbit">Orbit</button>
                <button type="button" class="hud-btn" id="btn-mode-street">Eye 1.8m</button>
                <button type="button" class="hud-btn" id="btn-tour">Tour ▶</button>
                <button type="button" class="hud-btn" id="btn-compare">Compare Game</button>
              </div>
            </div>
            <div class="street-pad" id="street-pad">
              <button type="button" class="hud-btn" id="btn-step-fwd">Move Fwd</button>
              <button type="button" class="hud-btn" id="btn-step-back">Move Back</button>
            </div>
            <div>
              <div class="control-section-title">Quality Budget</div>
              <div class="btn-row">
                <button type="button" class="hud-btn" id="btn-prof-desktop">Desktop (DPR≤2)</button>
                <button type="button" class="hud-btn" id="btn-prof-mobile">Mobile (DPR≤1.5)</button>
              </div>
            </div>
            <div class="compare-legend" id="compare-legend">
              <div><span class="legend-dot" style="background:#38bdf8"></span>Game footprints (affine to LGL world)</div>
              <div><span class="legend-dot" style="background:#f59e0b"></span>NWZ height: Game 27/32m vs Real 56.5/56.9m</div>
              <div><span class="legend-dot" style="background:#f43f5e"></span>Game "Informatik" (Ammonitenweg 11) → 224.6m from U38</div>
            </div>
          </div>
        </div>
      </div>

      <div class="hud-bottom">
        <div class="hud-card bookmark-note" id="bookmark-note"></div>
        <div class="attribution-bar" id="attribution-bar">
          <span class="attribution-text">
            Datenquelle: LGL, www.lgl-bw.de, dl-de/by-2-0 (Daten verändert) · © OpenStreetMap contributors
          </span>
          <button type="button" class="credits-btn" id="btn-open-credits">Credits</button>
        </div>
      </div>

      <div class="context-lost-banner" id="context-lost-banner">
        WebGL context lost — waiting to restore…
      </div>

      <div class="credits-modal-backdrop" id="credits-backdrop" role="dialog" aria-modal="true" aria-label="Attribution and Licenses">
        <div class="credits-modal">
          <div class="credits-modal-header">
            <h2>Data Sources &amp; Public Web Attribution</h2>
            <button type="button" class="hud-btn" id="btn-close-credits">Close</button>
          </div>
          <h3>LGL Baden-Württemberg Open GeoData (dl-de/by-2-0)</h3>
          <p>
            <strong>Datenquelle: LGL, www.lgl-bw.de, dl-de/by-2-0</strong><br/>
            Datasets: DGM1 (1 m elevation, resampled to 2.5 m), LoD2 CityGML buildings, TrueDOP20 aerial orthophotos (cell 507-5398).
            Modifications: cropped to 250 m chunks, re-projected to local world coordinates, JPEG-compressed.
          </p>
          <h3>OpenStreetMap (ODbL 1.0)</h3>
          <p>
            <strong>© OpenStreetMap contributors</strong> — Used for campus road loop geometry (<code>route.json</code>), landmark cross-checks, and read-only game comparison overlay.
          </p>
          <h3>CC0 1.0 Architectural Wall Textures</h3>
          <ul>${cc0ListHtml}</ul>
          <h3>Verified CC0 / CC BY 4.0 Landmark Photo References</h3>
          <p>
            Public web distribution policy: only <code>dl-de/by-2-0</code>, <code>CC0</code>, and <code>CC BY 4.0</code> assets are permitted.
            No <code>CC BY-SA</code> (Panoramax/Mapillary) or Google Street View assets are bundled or fetched.
          </p>
          <ul>${photoCreditsHtml}</ul>
        </div>
      </div>
    `;

    this.chunksEl = this.root.querySelector('#stat-chunks')!;
    this.transferEl = this.root.querySelector('#stat-transfer')!;
    this.fpsEl = this.root.querySelector('#stat-fps')!;
    this.drawsEl = this.root.querySelector('#stat-draws')!;
    this.trisEl = this.root.querySelector('#stat-tris')!;
    this.gpuEl = this.root.querySelector('#stat-gpu')!;
    this.coordsEl = this.root.querySelector('#stat-coords')!;
    this.profileBadgeEl = this.root.querySelector('#hud-profile-badge')!;
    this.controlsPanelEl = this.root.querySelector('#hud-controls-panel')!;
    this.toggleBtnEl = this.root.querySelector('#hud-toggle-btn')!;
    this.noteEl = this.root.querySelector('#bookmark-note')!;
    this.compareLegendEl = this.root.querySelector('#compare-legend')!;
    this.streetPadEl = this.root.querySelector('#street-pad')!;
    this.creditsBackdropEl = this.root.querySelector('#credits-backdrop')!;
    this.contextLostEl = this.root.querySelector('#context-lost-banner')!;

    this.modeOrbitBtn = this.root.querySelector('#btn-mode-orbit')!;
    this.modeStreetBtn = this.root.querySelector('#btn-mode-street')!;
    this.tourBtn = this.root.querySelector('#btn-tour')!;
    this.compareBtn = this.root.querySelector('#btn-compare')!;
    this.profileDesktopBtn = this.root.querySelector('#btn-prof-desktop')!;
    this.profileMobileBtn = this.root.querySelector('#btn-prof-mobile')!;

    const grid = this.root.querySelector('#bookmark-grid')!;
    for (const key of this.bookmarkOrder) {
      const bm = bookmarks[key];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'hud-btn';
      btn.textContent = bm.shortLabel;
      btn.title = bm.title;
      btn.dataset.bookmark = key;
      btn.addEventListener('click', () => this.callbacks.onSelectBookmark(key));
      grid.appendChild(btn);
      this.bookmarkButtons.set(key, btn);
    }

    this.toggleBtnEl.addEventListener('click', () => {
      this.collapsed = !this.collapsed;
      this.controlsPanelEl.classList.toggle('is-collapsed', this.collapsed);
      this.toggleBtnEl.setAttribute('aria-expanded', String(!this.collapsed));
      this.toggleBtnEl.textContent = this.collapsed ? 'Menu ▾' : 'Hide ▴';
    });

    this.modeOrbitBtn.addEventListener('click', () =>
      this.callbacks.onSetCameraMode('orbit'),
    );
    this.modeStreetBtn.addEventListener('click', () =>
      this.callbacks.onSetCameraMode('street'),
    );
    this.tourBtn.addEventListener('click', () => this.callbacks.onToggleTour());
    this.compareBtn.addEventListener('click', () =>
      this.callbacks.onToggleComparison(),
    );
    this.profileDesktopBtn.addEventListener('click', () =>
      this.callbacks.onSetProfile('desktop'),
    );
    this.profileMobileBtn.addEventListener('click', () =>
      this.callbacks.onSetProfile('mobile'),
    );

    this.root
      .querySelector('#btn-step-fwd')!
      .addEventListener('click', () => this.callbacks.onStreetStep(12));
    this.root
      .querySelector('#btn-step-back')!
      .addEventListener('click', () => this.callbacks.onStreetStep(-12));

    this.root
      .querySelector('#btn-open-credits')!
      .addEventListener('click', () => {
        this.creditsBackdropEl.classList.add('is-open');
      });
    this.root
      .querySelector('#btn-close-credits')!
      .addEventListener('click', () => {
        this.creditsBackdropEl.classList.remove('is-open');
      });
    this.creditsBackdropEl.addEventListener('click', (e) => {
      if (e.target === this.creditsBackdropEl) {
        this.creditsBackdropEl.classList.remove('is-open');
      }
    });
  }

  setBookmarkNote(bm: CameraBookmark | null): void {
    if (!bm) {
      this.noteEl.classList.remove('is-visible');
      return;
    }
    this.noteEl.innerHTML = `<strong>${bm.title}</strong><span>${bm.description}</span>`;
    this.noteEl.classList.add('is-visible');
  }

  setContextLostVisible(visible: boolean): void {
    this.contextLostEl.classList.toggle('is-visible', visible);
  }

  update(stats: CampusStats): void {
    this.chunksEl.textContent = `${stats.chunksLoaded} / ${stats.chunksTotal}`;
    this.transferEl.textContent = `${(stats.transferBytes / 1_048_576).toFixed(2)} MB`;
    this.fpsEl.textContent =
      stats.fpsP50 > 0
        ? `${stats.fpsP50.toFixed(0)} / ${stats.frameMsP50.toFixed(1)}ms`
        : '--';
    this.drawsEl.textContent = String(stats.drawCalls);
    this.trisEl.textContent = `${(stats.triangles / 1000).toFixed(1)}k`;
    this.gpuEl.textContent = `${(stats.gpuTextureEstimateBytes / 1_048_576).toFixed(1)} MB`;

    const [e, n, h] = stats.cameraUtm;
    const [wx, wy, wz] = stats.cameraWorld;
    this.coordsEl.textContent = `UTM E ${e.toFixed(0)} · N ${n.toFixed(0)} · ${h.toFixed(1)}m NHN | W(${wx.toFixed(0)}, ${wy.toFixed(1)}, ${wz.toFixed(0)})`;

    this.profileBadgeEl.textContent = stats.profile;

    for (const [key, btn] of this.bookmarkButtons.entries()) {
      btn.classList.toggle('is-active', stats.activeBookmark === key);
    }

    this.modeOrbitBtn.classList.toggle('is-active', stats.cameraMode === 'orbit');
    this.modeStreetBtn.classList.toggle('is-active', stats.cameraMode === 'street');
    this.streetPadEl.classList.toggle('is-visible', stats.cameraMode === 'street');

    this.tourBtn.classList.toggle('is-active', stats.tourPlaying);
    this.tourBtn.textContent = stats.tourPlaying ? 'Tour ⏸' : 'Tour ▶';

    this.compareBtn.classList.toggle('is-compare-active', stats.comparisonEnabled);
    this.compareLegendEl.classList.toggle('is-visible', stats.comparisonEnabled);

    this.profileDesktopBtn.classList.toggle('is-active', stats.profile === 'desktop');
    this.profileMobileBtn.classList.toggle('is-active', stats.profile === 'mobile');
  }
}
