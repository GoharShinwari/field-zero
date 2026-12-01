import { ABILITY_CATALOG, ActiveAbility } from './config';
import { abilityGlyph } from './abilityGlyphs';

const defaults: (ActiveAbility | null)[] = ['dismantle', 'flight', 'telekinesis', 'limitless', 'matter', 'time'];
const storageKey = 'field-zero-loadout';
const playable = new Set(ABILITY_CATALOG.filter((entry) => entry.available).map((entry) => entry.id));

function entries(value: unknown): ActiveAbility[] {
  return Array.isArray(value) ? value.filter((id): id is ActiveAbility => playable.has(id)) : [];
}

export class AbilityLoadout {
  public favorites: ActiveAbility[] = [];
  public recent: ActiveAbility[] = [];
  public slots = defaults.slice();

  constructor() {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) ?? '{}');
      this.favorites = [...new Set(entries(saved.favorites))];
      this.recent = [...new Set(entries(saved.recent))].slice(0, 6);
      if (Array.isArray(saved.slots)) this.slots = defaults.map((_, i) => entries([saved.slots[i]])[0] ?? null);
    } catch { /* Default loadout remains available when storage is disabled or corrupt. */ }
  }

  private save(): void {
    try { localStorage.setItem(storageKey, JSON.stringify(this)); } catch { /* Optional persistence. */ }
  }

  public record(id: ActiveAbility): void {
    this.recent = [id, ...this.recent.filter((entry) => entry !== id)].slice(0, 6);
    this.save();
  }

  public favorite(id: ActiveAbility): void {
    this.favorites = this.favorites.includes(id) ? this.favorites.filter((entry) => entry !== id) : [...this.favorites, id];
    this.save();
  }

  public assign(slot: number, ability: ActiveAbility | null): void {
    if (slot < 0 || slot >= this.slots.length) return;
    this.slots = this.slots.map((id, i) => i === slot ? ability : id === ability ? null : id);
    this.save();
  }

  public wheelItems(active: ActiveAbility): string {
    return this.slots.map((id, index) => {
      const entry = ABILITY_CATALOG.find((candidate) => candidate.id === id);
      const angle = index * Math.PI / 3;
      return `<button type="button" class="wheel-option" data-quick-slot="${index}" style="--entry-accent:${entry?.accentHex ?? '#b6c5cc'};--wheel-x:${Math.sin(angle)};--wheel-y:${-Math.cos(angle)}"
        ${id ? '' : 'disabled'} aria-pressed="${id === active}"><kbd>${index + 1}</kbd>${id ? abilityGlyph(id) : ''}<span>${entry?.name ?? 'Empty'}</span></button>`;
    }).join('');
  }
}

export const wheelMarkup = `
  <section class="modal-overlay wheel-overlay hidden" id="wheel-overlay" aria-labelledby="wheel-title">
    <div class="ability-wheel">
      <div class="wheel-center"><h2 id="wheel-title">Quick switch</h2><button class="secondary-btn" id="wheel-cancel" type="button">Resume</button></div>
      <div id="wheel-items" class="wheel-items"></div>
    </div>
    <button class="secondary-btn wheel-library" id="wheel-library" type="button">Ability library</button>
  </section>
  <div class="wheel-hint" aria-hidden="true"><img src="./assets/field-zero/icons/key-tab.svg" alt=""> Abilities</div>`;
