import { DISTRICT_ARRIVALS, DISTRICT_LANDMARKS, DISTRICT_SPAWN, DISTRICT_STREETS, DISTRICT_TRAILS, EXPANSION_BUILDINGS, LEGACY_VALLEY, WORLD_NAME } from './districtLayout';
import { DEFAULT_WORLD, WEATHER, WorldPreferences } from './environment';
import { getTerrainHeight, waterAt } from './terrain';
import { BRIDGES, BUILDINGS, REGIONS, ROUTES, VALLEY, WORLD_BOUNDS } from './worldLayout';
import { ObjectKey, SPAWN_OBJECTS, PlacementChoice, ValleySetup } from './worldObjects';

const presets = [['Dawn',360],['Noon',720],['Sunset',1110],['Night',0]] as const;
const clock = (n: number) => `${String(Math.floor(n / 60)).padStart(2,'0')}:${String(n % 60).padStart(2,'0')}`;
const range = (key: string, name: string, min: number, max: number, step: number) =>
  `<label class="setting-row"><span>${name}</span><div class="setting-ctrl"><input type="range" id="world-${key}" min="${min}" max="${max}" step="${step}"><output id="world-val-${key}"></output></div></label>`;
const MAP_LANDMARKS: Record<string, { name: string; center: readonly [number, number] }> =
  LEGACY_VALLEY ? REGIONS : DISTRICT_LANDMARKS;
const MAP_HALF = WORLD_BOUNDS.halfSize;
const MAP_INNER = WORLD_BOUNDS.innerEdge;
const MARKER_SCALE = MAP_HALF / 200;
const FAVORITES_KEY = 'field-zero-spawn-favorites';
const spawnCatalog = (search = '', favorites?: ReadonlySet<string>) => {
  const matches = Object.entries(SPAWN_OBJECTS).filter(([, prop]) =>
    (prop.name + ' ' + prop.group).toLowerCase().includes(search)).filter(([key]) => !favorites || favorites.has(key));
  return [...new Set(matches.map(([, prop]) => prop.group))].map((group) =>
    `<optgroup label="${group}">${matches.filter(([, prop]) => prop.group === group)
      .map(([key, prop]) => `<option value="${key}">${prop.name}</option>`).join('')}</optgroup>`).join('');
};

export const worldToolsMarkup = `
  <section class="modal-overlay valley-tool hidden" id="sandbox-overlay" aria-labelledby="sandbox-title">
    <div class="tool-sheet sandbox-sheet">
      <header>
        <div>
          <span class="modal-eyebrow">${WORLD_NAME}</span>
          <h2 id="sandbox-title">Sandbox</h2>
        </div>
        <button type="button" class="secondary-btn" data-tool-back>Back</button>
      </header>
      <div class="sandbox-grid">
        <button type="button" class="sandbox-tile" id="btn-world">
          <strong>World &amp; Atmosphere</strong>
          <span>Time of day, daylight cycle, weather, fog, wind &amp; rain</span>
        </button>
        <button type="button" class="sandbox-tile" id="btn-spawn">
          <strong>Place objects</strong>
          <span>Choose an object or a ready-made setup</span>
        </button>
        <button type="button" class="sandbox-tile" id="btn-sandbox-npcs">
          <strong>People</strong>
          <span>Add civilians, workers, or sparring partners</span>
        </button>
        <button type="button" class="sandbox-tile" id="btn-sandbox-foundation">
          <strong>Combat &amp; Encounters</strong>
          <span>Rules, Scenario Library, Director and temporary checkpoints</span>
        </button>
        <button type="button" class="sandbox-tile" id="btn-map">
          <strong>${LEGACY_VALLEY ? 'Valley Map' : 'District Map'}</strong>
          <span>Set a waypoint or travel to a landmark</span>
        </button>
        <button type="button" class="sandbox-tile" id="btn-return-spawn">
          <strong>Return to Start</strong>
          <span>Return to the ${LEGACY_VALLEY ? 'starting point' : 'Test Yard approach'}</span>
        </button>
        <button type="button" class="sandbox-tile" id="btn-clear-local">
          <strong>Clear Nearby Placed Objects</strong>
          <span>Remove nearby objects you placed and collect their fragments</span>
        </button>
        <button type="button" class="sandbox-tile danger" id="btn-reset">
          <strong>Reset World</strong>
          <span>Restore buildings, terrain, and objects</span>
        </button>
      </div>
    </div>
  </section>
  <section class="modal-overlay valley-tool hidden" id="world-overlay" aria-labelledby="world-title">
    <div class="tool-sheet">
      <header><h2 id="world-title">World Settings</h2><button type="button" class="secondary-btn" data-tool-back>Back</button></header>
      <div class="tool-body">
        ${range('time','Time of day',0,1439,1)}
        <div class="tool-buttons">${presets.map(([label,value]) => `<button class="secondary-btn" data-time="${value}">${label}</button>`).join('')}</div>
        <label class="setting-row"><span>Day/night cycle</span><input type="checkbox" id="world-cycle"></label>
        ${range('day','Day length',5,120,1)}
        <label class="setting-row"><span>Weather</span><select id="world-weather">
          ${Object.entries(WEATHER).map(([key, item]) => `<option value="${key}">${item.name}</option>`).join('')}
        </select></label>
        ${range('wind','Wind',0,100,1)}
        ${range('heading','Wind direction',0,359,1)}
        ${range('sun','Sunlight',50,150,1)}
        <label class="setting-row"><span>Automatic fog</span><input id="world-fog-auto" type="checkbox"></label>
        ${range('fog','Fog density',0,100,1)}
        <label class="setting-row"><span>Automatic rain</span><input id="world-rain-auto" type="checkbox"></label>
        ${range('rain','Rain intensity',0,100,1)}
      </div>
      <div class="tool-buttons"><button class="primary-btn" data-tool-back>Done</button><button class="secondary-btn" id="world-defaults">Reset defaults</button></div>
    </div>
  </section>
  <section class="modal-overlay valley-tool hidden" id="map-overlay" aria-labelledby="map-title">
    <div class="tool-sheet map-sheet">
      <header><h2 id="map-title">${WORLD_NAME}</h2><button type="button" class="secondary-btn" data-tool-back>Back</button></header>
      <div class="map-frame" tabindex="0" aria-label="${WORLD_NAME} map. Select a landmark or click the map to set a waypoint.">
        <canvas id="valley-map" width="560" height="560"></canvas>
        <svg id="map-markers" viewBox="${-MAP_HALF} ${-MAP_HALF} ${MAP_HALF * 2} ${MAP_HALF * 2}" aria-hidden="true">
          <g id="map-player"><path d="M0 ${-6 * MARKER_SCALE}L${4.4 * MARKER_SCALE} ${4 * MARKER_SCALE}L0 ${2.4 * MARKER_SCALE}L${-4.4 * MARKER_SCALE} ${4 * MARKER_SCALE}Z"/></g>
          <g id="map-waypoint"><circle r="${4.2 * MARKER_SCALE}" fill="none" stroke="#ffd27d" stroke-width="${1.2 * MARKER_SCALE}"/><path d="M0 ${-4.2 * MARKER_SCALE}L${4.2 * MARKER_SCALE} 0 0 ${4.2 * MARKER_SCALE} ${-4.2 * MARKER_SCALE} 0Z"/></g>
        </svg>
      </div>
      <div class="map-foot"><span>N ↑</span><label><span class="sr-only">Landmark</span><select id="map-landmark"><option value="">Set a waypoint…</option>${Object.entries(MAP_LANDMARKS).map(([id, r]) => `<option value="${id}">${r.name}</option>`).join('')}</select></label><button type="button" class="secondary-btn" id="map-clear">Clear waypoint</button>${LEGACY_VALLEY ? '' : '<button type="button" class="primary-btn" id="map-visit" disabled>Travel</button>'}</div>
    </div>
  </section>
  <section class="modal-overlay valley-tool hidden" id="spawn-overlay" aria-labelledby="spawn-title">
    <div class="tool-sheet">
      <header><h2 id="spawn-title">Spawn Objects</h2><button type="button" class="secondary-btn" data-tool-back>Back</button></header>
      <div class="tool-body">
        <label class="setting-row"><span>Search</span><input type="search" id="spawn-search" placeholder="Find an object"></label>
        <label class="setting-row"><span>Object</span><select id="spawn-object">${spawnCatalog()}</select></label>
        <div class="tool-buttons"><button type="button" class="secondary-btn" id="spawn-favorite" aria-pressed="false">Add to favorites</button>
          <label><input type="checkbox" id="spawn-only-favorites"> Favorites only</label></div>
        <label class="setting-row"><span>Size</span><select id="spawn-scale"><option value=".5">Half size</option><option value="1" selected>Original size</option><option value="1.5">1.5× size</option><option value="2">Double size</option></select></label>
        <label class="setting-row"><span>Quantity</span><select id="spawn-quantity"><option value="1">1 object</option><option value="3">Row of 3</option><option value="6">Grid of 6</option></select></label>
        <label class="setting-row"><span>Placement</span><select id="spawn-drop"><option value="0">On a surface</option><option value="3">Drop from 3 m</option><option value="6">Drop from 6 m</option><option value="12">Drop from 12 m</option></select></label>
        <p>Aim at a surface, then click to spawn. Use <kbd>[</kbd> and <kbd>]</kbd> to rotate.</p>
        <div class="tool-buttons"><button type="button" class="primary-btn" id="spawn-place">Place object</button></div>
        <div class="tool-divider"><h3>World Setup</h3>
          <label class="setting-row"><span>Preset</span><select id="spawn-setup"><option value="quiet">${LEGACY_VALLEY ? 'Quiet Valley' : 'Default District'}</option><option value="training">Training Yard</option><option value="falling">Falling Debris</option>${LEGACY_VALLEY ? '' : '<option value="motor-pool">Motor Pool</option><option value="mixed">Mixed Materials</option>'}</select></label>
          <p>Training Yard adds props to the ${LEGACY_VALLEY ? 'Spell Field' : 'Test Yard'}. Falling Debris drops payloads from overhead.</p>
          <button type="button" class="secondary-btn" id="spawn-apply-setup">Apply setup &amp; reset</button>
        </div>
      </div>
    </div>
  </section>
  <section class="modal-overlay valley-tool hidden" id="npcs-overlay" aria-labelledby="npcs-title">
    <div class="tool-sheet sandbox-sheet">
      <header>
        <div>
          <span class="modal-eyebrow">${WORLD_NAME}</span>
          <h2 id="npcs-title">People</h2>
        </div>
        <button type="button" class="secondary-btn" data-tool-back>Back</button>
      </header>
      <p class="npc-status-line" id="npc-status-line">Active: 0 · Downed: 0 · Cap: 12</p>
      <div class="tool-body">
        <div class="npc-section-label">Spawn Actors</div>
        <div class="tool-buttons">
          <button type="button" class="primary-btn" id="npc-spawn-op">+ Spawn Operator</button>
          <button type="button" class="secondary-btn" id="npc-spawn-surv">+ Spawn Surveyor</button>
          <button type="button" class="secondary-btn" id="npc-spawn-trio">+ Spawn Trio (3)</button>
          <button type="button" class="secondary-btn" id="npc-spawn-hostile">Spawn Hostile Squad (3)</button>
          <button type="button" class="secondary-btn" id="npc-spawn-target">Spawn Training Target</button>
        </div>
        <div class="npc-section-label">Group Commands</div>
        <div class="tool-buttons">
          <button type="button" class="secondary-btn" id="npc-cmd-wander">Wander District</button>
          <button type="button" class="secondary-btn" id="npc-cmd-follow">Follow Me</button>
          <button type="button" class="secondary-btn" id="npc-cmd-stand">Hold Position</button>
          <button type="button" class="secondary-btn" id="npc-cmd-waypoint">Move to Waypoint</button>
          <button type="button" class="secondary-btn" id="npc-cmd-flee">Scatter / Flee</button>
        </div>
        <div class="npc-section-label">Sandbox Recovery &amp; Behavior</div>
        <label class="setting-row"><span>React to hazards</span><input type="checkbox" id="npc-reactive" checked></label>
        <label class="setting-row"><span>Hostile pursuit</span><input type="checkbox" id="npc-aggression" checked></label>
        <label class="setting-row"><span>NPC invulnerability</span><input type="checkbox" id="npc-invulnerable"></label>
        <label class="setting-row"><span>NPC health</span><select id="npc-durability"><option value="50">50</option><option value="100" selected>100</option><option value="200">200</option></select></label>
        <label class="setting-row"><span>Spawned actor limit</span><div class="setting-ctrl"><input type="range" id="npc-cap" min="2" max="20" step="1" value="12"><span class="setting-val" id="npc-val-cap">12</span></div></label>
        <p>Use <kbd>B</kbd> to strike an actor at close range.</p>
        <div class="tool-buttons">
          <button type="button" class="secondary-btn" id="npc-revive-all">Revive &amp; Heal All</button>
          <button type="button" class="secondary-btn" id="npc-dismiss-all">Dismiss All</button>
          <button type="button" class="secondary-btn" id="npc-populate">Restore Residents</button>
        </div>
      </div>
    </div>
  </section>
  <section class="modal-overlay valley-tool hidden" id="confirm-overlay" role="alertdialog" aria-labelledby="confirm-title" aria-describedby="confirm-copy">
    <div class="tool-sheet confirm-sheet"><h2 id="confirm-title"></h2><p id="confirm-copy"></p>
      <div class="tool-buttons"><button class="secondary-btn" data-tool-back>Cancel</button><button class="primary-btn" id="confirm-action"></button></div></div>
  </section>
  <div class="photo-grid" id="photo-grid" aria-hidden="true" hidden></div>
  <div class="photo-help hidden" id="photo-help" aria-label="Photo mode"><span><kbd>WASD</kbd> Move <kbd>Space / Ctrl</kbd> Rise / descend <kbd>Drag</kbd> Look <kbd>Scroll</kbd> Zoom</span>
    <button type="button" class="secondary-btn" id="photo-toggle-grid" aria-pressed="false">Grid</button>
    <button type="button" class="secondary-btn" id="photo-capture">Take photo</button>
    <button type="button" class="secondary-btn" id="photo-back">Back</button>
  </div>
`;

export interface MapPose { x: number; z: number; heading: number }

export class WorldToolsUi {
  public waypoint: readonly [number, number] | null = null;
  public pose: MapPose = { x: (LEGACY_VALLEY ? VALLEY.spawn : DISTRICT_SPAWN)[0], z: (LEGACY_VALLEY ? VALLEY.spawn : DISTRICT_SPAWN)[1], heading: 0 };
  private mapDrawn = false;
  private world: WorldPreferences;

  constructor(private root: HTMLElement, prefs: WorldPreferences, private changed: (p: WorldPreferences, clockEdited: boolean) => void,
    place: (choice: PlacementChoice) => void, setup: (next: ValleySetup) => void,
    visit: (point: readonly [number, number, number], label: string) => void) {
    this.world = prefs;
    const change = (patch: Partial<WorldPreferences>) => {
      this.world = { ...this.world, ...patch };
      const clockEdited = patch.timeMinutes !== undefined;
      const shown = clockEdited ? this.world.timeMinutes : +this.get<HTMLInputElement>('world-time').value;
      this.sync(this.world, shown);
      this.changed(this.world, clockEdited);
    };
    const bind = (id: string, callback: (el: HTMLInputElement) => void, event = 'input') => {
      const el = this.get<HTMLInputElement>(id);
      el.addEventListener(event, () => callback(el));
    };
    bind('world-time', (e) => change({ timeMinutes: +e.value }));
    bind('world-cycle', (e) => change({ cycleEnabled: e.checked }));
    bind('world-day', (e) => change({ dayLengthMinutes: +e.value }));
    bind('world-weather', (e) => change({ weather: e.value as WorldPreferences['weather'] }));
    bind('world-wind', (e) => change({ windStrength: +e.value / 100 }));
    bind('world-heading', (e) => change({ windHeadingDeg: +e.value }));
    bind('world-sun', (e) => change({ sunlightMultiplier: +e.value / 100 }));
    bind('world-fog-auto', (e) => change({ fogOverride: e.checked ? null : WEATHER[this.world.weather].fog }));
    bind('world-fog', (e) => change({ fogOverride: +e.value / 100 }));
    bind('world-rain-auto', (e) => change({ rainOverride: e.checked ? null : WEATHER[this.world.weather].rain }));
    bind('world-rain', (e) => change({ rainOverride: +e.value / 100 }));
    root.querySelectorAll<HTMLButtonElement>('[data-time]').forEach((b) =>
      b.addEventListener('click', () => change({ timeMinutes: +b.dataset.time! })));
    this.get('world-defaults').addEventListener('click', () => change(DEFAULT_WORLD));
    const map = this.get<HTMLCanvasElement>('valley-map');
    map.addEventListener('click', (e) => {
      const rect = map.getBoundingClientRect();
      const x = (e.clientX - rect.x) / rect.width * (MAP_HALF * 2) - MAP_HALF;
      const z = (e.clientY - rect.y) / rect.height * (MAP_HALF * 2) - MAP_HALF;
      if (Math.max(Math.abs(x), Math.abs(z)) > MAP_INNER) return;
      this.waypoint = [x, z];
      this.get<HTMLSelectElement>('map-landmark').value = '';
      this.showMap();
    });
    bind('map-landmark', (e) => {
      const r = MAP_LANDMARKS[e.value];
      if (!r) return;
      this.waypoint = r.center;
      this.showMap();
    }, 'change');
    this.get('map-clear').addEventListener('click', () => {
      this.waypoint = null;
      this.get<HTMLSelectElement>('map-landmark').value = '';
      this.showMap();
    });
    if (!LEGACY_VALLEY) this.get('map-visit').addEventListener('click', () => {
      const key = this.get<HTMLSelectElement>('map-landmark').value as keyof typeof DISTRICT_LANDMARKS;
      const point = DISTRICT_ARRIVALS[key];
      if (point) visit(point, DISTRICT_LANDMARKS[key].name);
    });
    const catalog = this.get<HTMLSelectElement>('spawn-object');
    const placeButton = this.get<HTMLButtonElement>('spawn-place');
    const search = this.get<HTMLInputElement>('spawn-search');
    const favorite = this.get<HTMLButtonElement>('spawn-favorite');
    const favoritesOnly = this.get<HTMLInputElement>('spawn-only-favorites');
    const favorites = new Set<string>();
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(FAVORITES_KEY) ?? '[]');
      if (Array.isArray(stored)) for (const item of stored) {
        if (typeof item === 'string' && Object.hasOwn(SPAWN_OBJECTS, item)) favorites.add(item);
      }
    } catch { /* Favorites stay available for the current session. */ }
    const refreshFavorite = () => {
      const added = favorites.has(catalog.value);
      favorite.textContent = added ? 'Remove from favorites' : 'Add to favorites';
      favorite.setAttribute('aria-pressed', String(added));
      favorite.disabled = placeButton.disabled = !catalog.value;
    };
    const refreshCatalog = () => {
      const prior = catalog.value;
      catalog.innerHTML = spawnCatalog(search.value.trim().toLowerCase(), favoritesOnly.checked ? favorites : undefined);
      if (Array.from(catalog.options).some((option) => option.value === prior)) catalog.value = prior;
      refreshFavorite();
    };
    catalog.addEventListener('change', refreshFavorite);
    search.addEventListener('input', refreshCatalog);
    favoritesOnly.addEventListener('change', refreshCatalog);
    favorite.addEventListener('click', () => {
      const key = catalog.value;
      if (!key) return;
      if (!favorites.delete(key)) favorites.add(key);
      try { localStorage.setItem(FAVORITES_KEY, JSON.stringify([...favorites])); } catch { /* Keep the session value. */ }
      refreshCatalog();
    });
    refreshFavorite();
    placeButton.addEventListener('click', () => {
      if (catalog.value) place({ key: catalog.value as ObjectKey,
        drop: +this.get<HTMLSelectElement>('spawn-drop').value, scale: +this.get<HTMLSelectElement>('spawn-scale').value,
        quantity: +this.get<HTMLSelectElement>('spawn-quantity').value });
    });
    this.get('spawn-apply-setup').addEventListener('click', () => setup(this.get<HTMLSelectElement>('spawn-setup').value as ValleySetup));
    this.sync(prefs);
  }

  private get<T extends Element = HTMLElement>(id: string): T { return this.root.querySelector<T>(`#${id}`)!; }

  public sync(p: WorldPreferences, liveMinute = p.timeMinutes): void {
    this.world = p;
    const weather = WEATHER[p.weather];
    const ranges = {
      time: [Math.floor(liveMinute), clock(Math.floor(liveMinute))],
      day: [p.dayLengthMinutes, `${p.dayLengthMinutes} min`],
      wind: [p.windStrength * 100, `${Math.round(p.windStrength * 100)}%`],
      heading: [p.windHeadingDeg, `${Math.round(p.windHeadingDeg)}°`],
      sun: [p.sunlightMultiplier * 100, `${Math.round(p.sunlightMultiplier * 100)}%`],
      fog: [(p.fogOverride ?? weather.fog) * 100, `${Math.round((p.fogOverride ?? weather.fog) * 100)}%`],
      rain: [(p.rainOverride ?? weather.rain) * 100, `${Math.round((p.rainOverride ?? weather.rain) * 100)}%`],
    };
    for (const [key, [value, text]] of Object.entries(ranges)) {
      this.get<HTMLInputElement>(`world-${key}`).value = String(value);
      this.get(`world-val-${key}`).textContent = String(text);
    }
    this.get<HTMLSelectElement>('world-weather').value = p.weather;
    this.get<HTMLInputElement>('world-cycle').checked = p.cycleEnabled;
    this.get<HTMLInputElement>('world-day').disabled = !p.cycleEnabled;
    this.get<HTMLInputElement>('world-fog-auto').checked = this.get<HTMLInputElement>('world-fog').disabled = p.fogOverride === null;
    this.get<HTMLInputElement>('world-rain-auto').checked = this.get<HTMLInputElement>('world-rain').disabled = p.rainOverride === null;
  }

  public showMap(): void {
    if (!LEGACY_VALLEY) {
      const key = this.get<HTMLSelectElement>('map-landmark').value as keyof typeof DISTRICT_LANDMARKS;
      this.get<HTMLButtonElement>('map-visit').disabled = !DISTRICT_ARRIVALS[key];
    }
    if (!this.mapDrawn) this.drawMap();
    this.get('map-player').setAttribute('transform', `translate(${this.pose.x} ${this.pose.z}) rotate(${this.pose.heading})`);
    const point = this.get('map-waypoint');
    point.toggleAttribute('hidden', !this.waypoint);
    if (this.waypoint) point.setAttribute('transform', `translate(${this.waypoint[0]} ${this.waypoint[1]})`);
    this.get<HTMLButtonElement>('map-clear').disabled = !this.waypoint;
  }

  private drawMap(): void {
    const canvas = this.get<HTMLCanvasElement>('valley-map');
    const ctx = canvas.getContext('2d')!;
    const w = canvas.width;
    const unit = w / (MAP_HALF * 2);
    const point = (v: number) => (v + MAP_HALF) * unit;
    const image = ctx.createImageData(w, w);

    if (!LEGACY_VALLEY) {
      // Breakwater District tactical coastal & urban cartography
      for (let j = 0; j < w; j += 2) for (let i = 0; i < w; i += 2) {
        const x = (i + .5) / unit - MAP_HALF, z = (j + .5) / unit - MAP_HALF;
        const h = getTerrainHeight(x, z);
        const shade = Math.max(-10, Math.min(12, (h - getTerrainHeight(x - 1.4, z - 1.4)) * 9));
        const contour = h > 2.6 && (h % 2.0) < 0.25 ? -9 : 0;
        const wet = waterAt(x, z);
        const inPark = Math.abs(x + 28) < 13 && Math.abs(z - 4) < 18;
        const c = wet
          ? [24 + Math.max(0, 12 - wet.depth * 3), 58 + Math.max(0, 14 - wet.depth * 3), 79]
          : inPark
            ? [49 + shade, 72 + shade, 63 + shade]
            : [39 + Math.min(16, Math.max(0, h - 2) * 3.5) + shade + contour,
               51 + Math.min(14, Math.max(0, h - 2) * 3) + shade + contour,
               59 + Math.min(12, Math.max(0, h - 2) * 2.5) + shade + contour];
        for (const index of [j * w + i, j * w + i + 1, (j + 1) * w + i, (j + 1) * w + i + 1]) {
          image.data.set([c[0], c[1], c[2], 255], index * 4);
        }
      }
      ctx.putImageData(image, 0, 0);

      // Harbor quay & dock wall promenade
      ctx.fillStyle = '#5c6b73';
      ctx.fillRect(point(33), point(-37), 6.2 * unit, 68 * unit);
      ctx.strokeStyle = '#97b4c2';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(point(39), point(-70));
      ctx.lineTo(point(39), point(64));
      ctx.stroke();

      // Asphalt streets + dashed centerlines
      ctx.fillStyle = '#27333d';
      for (const road of DISTRICT_STREETS) {
        ctx.fillRect(point(road.x - road.w / 2), point(road.z - road.d / 2), road.w * unit, road.d * unit);
      }
      ctx.save();
      ctx.strokeStyle = 'rgba(220, 214, 190, 0.45)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 5]);
      for (const road of DISTRICT_STREETS) {
        ctx.beginPath();
        if (road.w > road.d) {
          ctx.moveTo(point(road.x - road.w / 2), point(road.z));
          ctx.lineTo(point(road.x + road.w / 2), point(road.z));
        } else {
          ctx.moveTo(point(road.x), point(road.z - road.d / 2));
          ctx.lineTo(point(road.x), point(road.z + road.d / 2));
        }
        ctx.stroke();
      }
      ctx.restore();

      ctx.fillStyle = '#b8996a';
      for (const trail of DISTRICT_TRAILS) ctx.fillRect(point(trail.x - trail.w / 2),
        point(trail.z - trail.d / 2), trail.w * unit, trail.d * unit);
      for (const [x, z, width, depth] of [[47.5, -35, 24.4, 7.8], [47.5, -91, 25, 7.6], [81, -113, 17, 4.8]]) {
        ctx.fillStyle = '#738894';
        ctx.fillRect(point(x - width / 2), point(z - depth / 2), width * unit, depth * unit);
        ctx.strokeStyle = '#c8d6dc';
        ctx.lineWidth = 1;
        ctx.strokeRect(point(x - width / 2), point(z - depth / 2), width * unit, depth * unit);
      }

      // Perimeter skyline & industrial sheds
      ctx.fillStyle = '#4f5e68';
      for (const [bx, bz, bw, bd] of [
        [-49, -47, 13, 13], [-62, -41, 11, 13], [-50, 58, 16, 14], [-32, -67, 15, 13], [-57, -18, 12, 12],
        [0, -80, 12, 13], [17, -82, 12, 12], [76, -53, 13, 16], [76, 21, 12, 12], [-38, 63, 13, 12],
        [-32, -56, 10, 12], [-21, -54, 8, 9], [7, -53, 9, 9], [72, -39, 10, 9],
      ] as const) {
        ctx.fillRect(point(bx - bw / 2), point(bz - bd / 2), bw * unit, bd * unit);
      }

      // Named Breakwater structural landmarks & building footprints
      const districtStructures: readonly [number, number, number, number, string][] = [
        [16, -18, 17.2, 15.8, '#917456'], // Transfer Hall
        [-11.5, -19, 6.6, 6.4, '#a8835c'], // Load Tower
        [-28, -22, 11.2, 11.4, '#7d6e5d'], // Signal Park offices
        [-28, 29, 12.4, 9.8, '#7d6e5d'], // Transit exchange
        [23, -48, 9.8, 10.2, '#7d6e5d'], // Harbor control
        [67, -22, 12.2, 15.4, '#886e58'], // Pier Annex
        [-32, -42, 13.4, 11.8, '#71675b'], // Road maintenance depot
        [-21, 20, 5.0, 3.25, '#8c7e6d'], // Ticket pavilion
        ...EXPANSION_BUILDINGS.map((b): [number, number, number, number, string] =>
          [b.x, b.z, b.width, b.depth, '#' + b.wall.toString(16).padStart(6, '0')]),
      ];
      for (const [bx, bz, bw, bd, fill] of districtStructures) {
        ctx.fillStyle = fill;
        ctx.fillRect(point(bx - bw / 2), point(bz - bd / 2), bw * unit, bd * unit);
        ctx.strokeStyle = '#f1eee7cc';
        ctx.lineWidth = 1;
        ctx.strokeRect(point(bx - bw / 2), point(bz - bd / 2), bw * unit, bd * unit);
      }
      // Test Yard boundary highlight
      ctx.save();
      ctx.strokeStyle = 'rgba(236, 174, 104, 0.55)';
      ctx.setLineDash([4, 4]);
      ctx.strokeRect(point(-9), point(7), 22 * unit, 21 * unit);
      ctx.restore();
    } else {
      for (let j = 0; j < w; j += 2) for (let i = 0; i < w; i += 2) {
        const x = (i + .5) / unit - MAP_HALF, z = (j + .5) / unit - MAP_HALF;
        const h = getTerrainHeight(x, z);
        const shade = Math.max(-18, Math.min(23, (h - getTerrainHeight(x - 1.3, z - 1.3)) * 13));
        const high = Math.min(1, h / 53);
        const contour = h > 4 && h % 5 < .39 ? -13 : 0;
        const wet = waterAt(x, z);
        const c = wet ? [82 - wet.depth * 11, 141 - wet.depth * 9, 151 - wet.depth * 6]
          : [114 + high * 53 + shade + contour, 139 + high * 10 + shade + contour, 100 + high * 31 + shade + contour];
        for (const index of [j * w + i, j * w + i + 1, (j + 1) * w + i, (j + 1) * w + i + 1]) image.data.set([...c, 255], index * 4);
      }
      ctx.putImageData(image, 0, 0);
      ctx.lineCap = ctx.lineJoin = 'round';
      for (const road of ROUTES) {
        ctx.beginPath();
        road.points.forEach(([x, z], i) => i ? ctx.lineTo(point(x), point(z)) : ctx.moveTo(point(x), point(z)));
        ctx.lineWidth = road.width * unit * .78;
        ctx.strokeStyle = road.kind === 'road' ? '#d9c7a0' : '#c7b99a';
        ctx.stroke();
      }
      for (const b of BUILDINGS) {
        ctx.save();
        ctx.translate(point(b.x), point(b.z));
        ctx.rotate(-b.yaw);
        ctx.fillStyle = '#864f42';
        ctx.fillRect(-b.width * unit / 2, -b.depth * unit / 2, b.width * unit, b.depth * unit);
        ctx.restore();
      }
      for (const b of BRIDGES) {
        ctx.fillStyle = '#835f43';
        ctx.fillRect(point(b.center[0] - 8), point(b.center[1] - 2), 16 * unit, 4 * unit);
      }
    }

    // Landmark pins and legible labels
    ctx.font = '600 11px "Segoe UI", system-ui, sans-serif';
    ctx.lineWidth = 3;
    ctx.strokeStyle = LEGACY_VALLEY ? '#253b32' : '#0f1820';
    ctx.fillStyle = '#f2ecd9';
    for (const [key, r] of Object.entries(MAP_LANDMARKS)) {
      const lx = point(r.center[0]);
      const ly = point(r.center[1]);
      ctx.fillStyle = '#ecae68';
      ctx.beginPath();
      ctx.arc(lx, ly, 2.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#f2ecd9';
      const offset = key === 'field' || key === 'crossing' ? 10 : 0;
      ctx.strokeText(r.name, lx + 6, ly + 3 + offset);
      ctx.fillText(r.name, lx + 6, ly + 3 + offset);
    }

    // Playable perimeter + 20 m scale bar
    ctx.strokeStyle = LEGACY_VALLEY ? '#f2ecd9aa' : '#ecae6880';
    ctx.lineWidth = 1.4;
    ctx.strokeRect(point(-MAP_INNER), point(-MAP_INNER), MAP_INNER * 2 * unit, MAP_INNER * 2 * unit);
    if (!LEGACY_VALLEY) {
      const barPx = 20 * unit;
      ctx.fillStyle = 'rgba(13, 23, 30, 0.8)';
      ctx.fillRect(14, w - 34, barPx + 24, 22);
      ctx.strokeStyle = '#f1eee7';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(22, w - 19);
      ctx.lineTo(22 + barPx, w - 19);
      ctx.stroke();
      ctx.fillStyle = '#f1eee7';
      ctx.font = '600 10px "Segoe UI", sans-serif';
      ctx.fillText('20 m', 22, w - 23);
    }
    this.mapDrawn = true;
  }
}
