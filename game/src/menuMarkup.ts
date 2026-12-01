import { LEGACY_VALLEY, WORLD_NAME } from './districtLayout';
import { ABILITY_CATALOG, ActiveAbility, CHARACTERS, CharacterId } from './config';
import { abilityGlyph } from './abilityGlyphs';

const sections = [
  ['Motion', 'flight', 'super-speed', 'teleport', 'swap', 'intangibility', 'portals', 'size'],
  ['Elements', 'fire', 'air', 'earth', 'water', 'lightning', 'explosion'],
  ['Force and matter', 'dismantle', 'telekinesis', 'matter', 'time', 'limitless'],
  ['Shadows', 'clones'],
  ['Planned', 'ten-shadows', 'shadow-monarch'],
];

export function menuMarkup(selected: ActiveAbility): string {
  const list = sections.map(([name, ...ids]) => `
    <div class="archive-section" data-category="${name}"><h3>${name}</h3>
      ${ids.map((id) => {
        const entry = ABILITY_CATALOG.find((ability) => ability.id === id)!;
        return `<button type="button" class="archive-entry ${id === selected ? 'selected' : ''}" data-ability-id="${id}" style="--entry-accent:${entry.accentHex}" aria-pressed="${id === selected}">
          ${abilityGlyph(entry.id)}<span>${entry.name}</span></button>`;
      }).join('')}
    </div>`).join('');
  return `
    <p id="session-notice" aria-hidden="true" hidden></p>
    <p id="session-announcement" class="sr-only" role="status"></p>
    <section class="modal-overlay title-screen" id="start-overlay" aria-labelledby="game-title">
      <div class="title-copy">
        <h1 id="game-title">FIELD<br><em>ZERO</em></h1>
        <p class="world-label">${WORLD_NAME}</p>
        <nav class="title-actions" aria-label="Main menu">
          <button type="button" class="primary-btn" id="btn-title-enter">Play <span aria-hidden="true">→</span></button>
          <button type="button" class="title-link" id="btn-title-archive">Ability Library <span aria-hidden="true">→</span></button>
          <button type="button" class="title-link" id="btn-title-character">Characters <span aria-hidden="true">→</span></button>
          <button type="button" class="title-link" id="btn-start-settings">Settings <span aria-hidden="true">→</span></button>
        </nav>
        <div class="title-loadout" id="title-loadout" hidden></div>
      </div>
      <div class="title-credit"><a href="${LEGACY_VALLEY ? './' : '?map=windmere'}" id="map-link">${LEGACY_VALLEY ? 'Breakwater District' : 'Windmere Valley'}</a><a href="./assets/field-zero/credits.html" target="_blank" rel="noopener">Credits</a></div>
    </section>
    <section class="modal-overlay archive-screen hidden" id="archive-overlay" aria-labelledby="archive-title">
      <div class="archive-nav">
        <button type="button" class="menu-back" id="btn-archive-back">← Back</button>
        <h2 id="archive-title">Ability Library</h2>
        <div class="archive-filters">
          <label class="sr-only" for="ability-search">Search abilities</label>
          <input type="search" id="ability-search" placeholder="Search abilities" autocomplete="off">
          <label class="sr-only" for="ability-filter">Filter abilities</label>
          <select id="ability-filter"><option value="all">All categories</option>
            <option value="favorites">Favorites</option><option value="recent">Recently used</option>
            ${sections.filter(([name]) => name !== 'Planned').map(([name]) => `<option>${name}</option>`).join('')}
          </select>
        </div>
        <p class="archive-empty" id="ability-empty" hidden>No matching abilities.</p>
        <div class="archive-list" id="gallery-grid">${list}</div>
      </div>
      <div class="archive-detail">
        <div id="gallery-preview"></div>
        <div class="archive-footer">
          <div class="archive-loadout" id="archive-loadout">
            <button type="button" class="secondary-btn archive-fav-btn" id="ability-favorite" aria-pressed="false">Favorite</button>
            <label class="archive-slot-wrap" for="ability-slot">
              <span class="archive-slot-label">Quick slot</span>
              <select id="ability-slot"><option value="none">Unassigned</option>
              ${[1,2,3,4,5,6].map((slot) => `<option value="${slot - 1}">Slot ${slot}</option>`).join('')}
              </select>
            </label>
          </div>
          <div class="archive-actions">
            <button type="button" class="secondary-btn" id="btn-archive-settings">Tune ability</button>
            <button type="button" class="primary-btn" id="btn-enter">Equip &amp; Play</button>
          </div>
        </div>
      </div>
    </section>
    <section class="modal-overlay character-screen hidden" id="character-overlay" aria-labelledby="character-title">
      <div class="character-copy">
        <button type="button" class="menu-back" id="btn-character-back">← Back</button>
        <h2 id="character-title">Characters</h2>
        <div class="character-options">
          ${(Object.keys(CHARACTERS) as CharacterId[]).map((id) =>
            `<button type="button" class="character-choice" data-character="${id}" aria-pressed="false"><strong>${CHARACTERS[id].name}</strong><span>${CHARACTERS[id].description}</span></button>`).join('')}
        </div>
        <button type="button" class="primary-btn" id="btn-character-done">Done</button>
      </div>
      <div class="character-preview" id="character-preview" tabindex="0" role="group" aria-label="3D preview. Arrow keys rotate. Plus and minus zoom.">
        <div class="preview-controls">
          <button type="button" class="secondary-btn" id="btn-preview-left" aria-label="Rotate left">↶</button>
          <button type="button" class="secondary-btn" id="btn-preview-right" aria-label="Rotate right">↷</button>
          <button type="button" class="secondary-btn" id="btn-preview-in" aria-label="Zoom in">+</button>
          <button type="button" class="secondary-btn" id="btn-preview-out" aria-label="Zoom out">−</button>
        </div>
      </div>
    </section>`;
}
