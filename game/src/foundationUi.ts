import type { CharacterStats, PlayerSession, RespawnMode, RulesPreset } from './combatRules';
import { SCENARIOS } from './scenarios';
import type { EncounterOptions, ScenarioId } from './scenarios';
import type { UserSettings } from './config';
import { updateText } from './playFeedback';

export const foundationMarkup = `
  <section class="modal-overlay valley-tool hidden" id="foundation-overlay" aria-labelledby="foundation-title">
    <div class="tool-sheet sandbox-sheet">
      <header><h2 id="foundation-title">Combat &amp; Encounters</h2>
        <button type="button" class="secondary-btn" data-tool-back>Back</button>
      </header>
      <nav class="foundation-tabs" aria-label="Combat and encounter tools">
        <button type="button" class="secondary-btn" data-foundation-tab="rules" aria-pressed="true" aria-controls="foundation-page-rules">Rules</button>
        <button type="button" class="secondary-btn" data-foundation-tab="scenarios" aria-pressed="false" aria-controls="foundation-page-scenarios">Scenario Library</button>
        <button type="button" class="secondary-btn" data-foundation-tab="director" aria-pressed="false" aria-controls="foundation-page-director">Director</button>
        <button type="button" class="secondary-btn" data-foundation-tab="checkpoint" aria-pressed="false" aria-controls="foundation-page-checkpoint">Checkpoint</button>
      </nav>
      <div class="tool-body">
        <div id="foundation-page-rules">
        <label class="setting-row">Preset<select id="foundation-preset">
          <option value="creative">Creative</option><option value="combat">Combat</option>
          <option value="cooperative">Cooperative</option><option value="chaos">Chaos</option>
        </select></label>
        <label class="setting-row">Energy and stamina limits<input type="checkbox" id="foundation-resource"></label>
        <label class="setting-row">Player damage<input type="checkbox" id="foundation-damage"></label>
        <label class="setting-row">Lethal NPC damage<input type="checkbox" id="foundation-lethal"></label>
        <label class="setting-row">Friendly fire<input type="checkbox" id="foundation-friendly"></label>
        <label class="setting-row">Respawn<select id="foundation-respawn">
          <option value="immediate">Immediate</option><option value="delayed">Delayed</option>
          <option value="manual">Manual (Backspace)</option><option value="elimination">Elimination</option>
        </select></label>
        <label class="setting-row">Respawn delay (s)<input type="number" id="foundation-delay" min="0" max="30" value="3"></label>
        <label class="setting-row">Player health<input type="number" id="foundation-player-health" min="25" max="500" step="5" value="100"></label>
        <label class="setting-row">Power output<input type="number" id="foundation-output" min="0.35" max="2" step=".05" value="1"></label>
        <details class="tool-divider"><summary>More player stats</summary>
          <label class="setting-row">Maximum energy<input type="number" id="foundation-max-energy" min="25" max="500" value="100"></label>
          <label class="setting-row">Maximum stamina<input type="number" id="foundation-max-stamina" min="25" max="500" value="100"></label>
          <label class="setting-row">Damage resistance<input type="number" id="foundation-resistance" min="0" max=".75" step=".05" value="0"></label>
          <label class="setting-row">Physical strength<input type="number" id="foundation-strength" min=".5" max="3" step=".1" value="1"></label>
        </details>
        <div class="tool-buttons"><button type="button" class="secondary-btn" id="foundation-refill">Refill resources</button></div>
        </div>

        <div id="foundation-page-scenarios" hidden>
          <label class="setting-row">Scenario<select id="foundation-scenario">
            ${Object.entries(SCENARIOS).map(([key, item]) => `<option value="${key}">${item.label}</option>`).join('')}
          </select></label>
          <label class="setting-row">Opponent technique<select id="foundation-technique">
            <option value="dismantle">Dismantle</option><option value="melee">Physical combat</option>
          </select></label>
          <label class="setting-row">Difficulty<select id="foundation-difficulty">
            <option value=".65">Relaxed</option><option value="1" selected>Standard</option><option value="1.6">Veteran</option>
          </select></label>
          <label class="setting-row">Opponent health<input type="number" id="foundation-health" min="25" max="500" step="5" value="100"></label>
          <label class="setting-row">Opponent energy<input type="number" id="foundation-energy" min="15" max="500" step="5" value="80"></label>
          <label class="setting-row">Group size<input type="number" id="foundation-count" min="1" max="6" value="3"></label>
          <label class="setting-row">Wave interval (s)<input type="number" id="foundation-interval" min="1" max="30" value="4"></label>
          <div class="tool-buttons">
            <button type="button" class="primary-btn" id="foundation-start">Start here</button>
            <button type="button" class="secondary-btn" id="foundation-restart">Restart</button>
            <button type="button" class="secondary-btn" id="foundation-abandon">Abandon</button>
          </div>
        </div>

        <div id="foundation-page-director" hidden>
          <label class="setting-row">Technique<select id="foundation-director-technique">
            <option value="dismantle">Dismantle</option><option value="melee">Physical combat</option>
          </select></label>
          <label class="setting-row">Health<input type="number" id="foundation-director-health" min="25" max="500" step="5" value="100"></label>
          <label class="setting-row">Energy<input type="number" id="foundation-director-energy" min="15" max="500" step="5" value="80"></label>
          <label class="setting-row">Difficulty<select id="foundation-director-difficulty">
            <option value=".65">Relaxed</option><option value="1" selected>Standard</option><option value="1.6">Veteran</option>
          </select></label>
          <label class="setting-row">Group size<input type="number" id="foundation-director-count" min="1" max="6" value="3"></label>
          <label class="setting-row">Faction<select id="foundation-team">
            <option value="rival">Rival</option><option value="player">Player ally</option>
            <option value="independent">Independent squad</option><option value="neutral">Neutral</option>
          </select></label>
          <label class="setting-row">Behavior<select id="foundation-behavior">
            <option value="pursue">Engage hostile actors</option><option value="follow">Follow player</option>
            <option value="stand">Hold position</option><option value="wander">Wander</option>
          </select></label>
          <label class="setting-row">Scale<input type="number" id="foundation-scale" min=".5" max="2.5" step=".1" value="1"></label>
          <label class="setting-row">Selected actor<select id="foundation-actor"></select></label>
          <div class="tool-buttons">
            <button type="button" class="primary-btn" id="foundation-spawn">Spawn group</button>
            <button type="button" class="secondary-btn" id="foundation-apply">Apply to actor</button>
            <button type="button" class="secondary-btn" id="foundation-duplicate">Duplicate</button>
            <button type="button" class="secondary-btn" id="foundation-remove">Remove</button>
          </div>
        </div>

        <div id="foundation-page-checkpoint" hidden>
          <div class="tool-buttons">
            <button type="button" class="secondary-btn" id="foundation-save">Save here</button>
            <button type="button" class="secondary-btn" id="foundation-restore">Restore</button>
          </div>
          <p>One in-session slot. Put down held objects and return to solid form before saving or restoring.</p>
        </div>
        <p id="foundation-status" aria-live="polite"></p>
      </div>
    </div>
  </section>
`;

type DirectorAction = 'spawn' | 'apply' | 'duplicate' | 'remove';
const STAT_FIELDS = {
  output: 'output', 'max-energy': 'maxEnergy', 'max-stamina': 'maxStamina', resistance: 'resistance', strength: 'strength',
} as const satisfies Record<string, keyof CharacterStats>;

export class FoundationUi {
  private readonly query: <T extends HTMLElement>(id: string) => T;
  private readonly meter = document.createElement('aside');
  private readonly vitals = document.createElement('div');
  private readonly scenario = document.createElement('div');
  private readonly damage = document.createElement('div');
  private readonly status = document.createElement('div');
  private readonly announcement = document.createElement('span');
  private readonly result = document.createElement('div');
  private readonly resultTitle = document.createElement('strong');
  private readonly resultDetail = document.createElement('span');
  private readonly threat = document.createElement('div');
  private readonly threatName = document.createElement('span');
  private readonly threatBar = document.createElement('progress');
  private readonly bars = new Map<string, {
    row: HTMLElement; bar: HTMLProgressElement; label: HTMLElement; number: HTMLElement;
    fill: HTMLElement; trail: HTMLElement; value: number;
  }>();
  private displayUntil = 0;
  private healthUntil = 0;
  private exertionUntil = 0;
  private energyUntil = 0;
  private previousOutcome = '';
  private outcomeUntil = 0;
  private previousBody = '';
  private previousObjective = '';

  constructor(root: HTMLElement, private readonly session: PlayerSession, actions: {
    start: (id: ScenarioId, options: EncounterOptions) => string;
    restart: () => string; abandon: () => string; refill: () => string; save: () => string; restore: () => string;
    playerHealth: (health: number) => void;
    director: (action: DirectorAction, actor: number, options: EncounterOptions,
      faction: string, behavior: 'pursue' | 'follow' | 'stand' | 'wander', scale: number) => string;
  }) {
    this.query = (id) => root.querySelector(`#foundation-${id}`)!;
    const input = (id: string) => this.query<HTMLInputElement>(id);
    const select = (id: string) => this.query<HTMLSelectElement>(id);
    const tabs = root.querySelectorAll<HTMLButtonElement>('[data-foundation-tab]');
    for (const tab of tabs) tab.addEventListener('click', () => {
      for (const option of tabs) {
        const active = tab === option;
        option.setAttribute('aria-pressed', String(active));
        this.query(`page-${option.dataset.foundationTab}`).hidden = !active;
      }
      root.querySelector('#foundation-overlay .tool-body')!.scrollTop = 0;
      this.query('status').textContent = '';
    });
    const number = (id: string) => {
      const field = input(id);
      return Math.max(Number(field.min), Math.min(Number(field.max), field.valueAsNumber || Number(field.min)));
    };
    const options = (prefix = ''): EncounterOptions => ({
      technique: select(`${prefix}technique`).value === 'melee' ? 'melee' : 'dismantle',
      difficulty: Number(select(`${prefix}difficulty`).value), health: number(`${prefix}health`), energy: number(`${prefix}energy`),
      count: Math.round(number(`${prefix}count`)), interval: number('interval'),
    });
    select('preset').addEventListener('change', () => {
      session.setPreset(select('preset').value as RulesPreset);
      this.syncRules();
    });
    for (const [id, key] of [['resource', 'resources'], ['damage', 'playerDamage'],
      ['lethal', 'lethal'], ['friendly', 'friendlyFire']] as const) {
      input(id).addEventListener('change', () => { session.rules[key] = input(id).checked; });
    }
    select('respawn').addEventListener('change', () => { session.rules.respawn = select('respawn').value as RespawnMode; });
    input('delay').addEventListener('change', () => { session.rules.respawnDelay = number('delay'); });
    for (const [id, stat] of Object.entries(STAT_FIELDS)) {
      input(id).addEventListener('change', () => { session.configureStats({ [stat]: number(id) }); });
    }
    input('player-health').addEventListener('change', () => actions.playerHealth(number('player-health')));
    const bind = (id: string, action: () => string) => this.query(id).addEventListener('click', () => {
      this.query('status').textContent = action();
      this.syncRules();
    });
    bind('start', () => actions.start(select('scenario').value as ScenarioId, options()));
    for (const id of ['restart', 'abandon', 'refill', 'save', 'restore'] as const) bind(id, actions[id]);
    for (const id of ['spawn', 'apply', 'duplicate', 'remove'] as const) bind(id, () =>
      actions.director(id, Number(select('actor').value), options('director-'), select('team').value,
        select('behavior').value as 'pursue' | 'follow' | 'stand' | 'wander', number('scale')));
    this.meter.className = 'foundation-hud hidden';
    this.meter.setAttribute('aria-label', 'Combat status');
    this.vitals.className = 'foundation-vitals';
    this.scenario.className = 'foundation-scenario';
    this.status.className = 'foundation-state';
    this.announcement.className = 'sr-only';
    this.announcement.setAttribute('role', 'status');
    this.result.className = 'encounter-result';
    this.result.hidden = true;
    this.result.append(this.resultTitle, this.resultDetail);
    this.threat.className = 'combat-target';
    this.threat.hidden = true;
    this.threat.append(this.threatName, this.threatBar);
    this.damage.className = 'foundation-damage hidden';
    for (const name of ['Health', 'Energy', 'Stamina']) {
      const row = document.createElement('div');
      const label = document.createElement('div');
      label.className = 'resource-label';
      label.textContent = name;
      const number = document.createElement('span');
      label.append(number);
      const bar = document.createElement('progress');
      bar.setAttribute('aria-label', name);
      bar.className = `sr-only foundation-${name.toLowerCase()}`;
      const track = document.createElement('div');
      track.className = 'resource-track';
      track.setAttribute('aria-hidden', 'true');
      const trail = document.createElement('i');
      const fill = document.createElement('i');
      track.append(trail, fill);
      row.dataset.resource = name.toLowerCase();
      row.hidden = true;
      row.append(label, bar, track);
      this.vitals.append(row);
      this.bars.set(name, { row, bar, label, number, fill, trail, value: 1 });
    }
    this.meter.append(this.scenario, this.status, this.vitals, this.result, this.threat, this.announcement);
    root.append(this.damage, this.meter);
  }

  public syncRules(): void {
    const { rules, preset, stats } = this.session;
    this.query<HTMLSelectElement>('preset').value = preset;
    this.query<HTMLInputElement>('resource').checked = rules.resources;
    this.query<HTMLInputElement>('damage').checked = rules.playerDamage;
    this.query<HTMLInputElement>('lethal').checked = rules.lethal;
    this.query<HTMLInputElement>('friendly').checked = rules.friendlyFire;
    this.query<HTMLSelectElement>('respawn').value = rules.respawn;
    this.query<HTMLInputElement>('delay').value = String(rules.respawnDelay);
    for (const [id, stat] of Object.entries(STAT_FIELDS)) this.query<HTMLInputElement>(id).value = String(stats[stat]);
    this.query<HTMLInputElement>('player-health').value = String(stats.maxHealth);
  }

  public updateActors(actors: Iterable<{ id: number; label: string; hp: number }>, hasCheckpoint: boolean,
    scenarioRunning: boolean): void {
    const select = this.query<HTMLSelectElement>('actor');
    const old = select.value;
    select.replaceChildren(...Array.from(actors, (actor) =>
      new Option(`${actor.label} · ${Math.ceil(actor.hp)} HP`, String(actor.id))));
    if (Array.from(select.options).some((item) => item.value === old)) select.value = old;
    for (const id of ['apply', 'duplicate', 'remove']) this.query<HTMLButtonElement>(id).disabled = select.length === 0;
    this.query<HTMLButtonElement>('restore').disabled = !hasCheckpoint;
    this.query<HTMLButtonElement>('restart').disabled = !scenarioRunning;
    this.query<HTMLButtonElement>('abandon').disabled = !scenarioRunning;
  }

  public showThreat(target?: { label: string; hp: number; maxHp: number }): void {
    this.threat.hidden = !target;
    if (!target) return;
    updateText(this.threatName, target.label);
    this.threatBar.setAttribute('aria-label', `${target.label} health`);
    if (this.threatBar.max !== target.maxHp) this.threatBar.max = target.maxHp;
    if (this.threatBar.value !== target.hp) this.threatBar.value = target.hp;
  }

  public update(now: number, playing: boolean, hp: number, maxHp: number, body: string, objective: string,
    outcome: { title: string; result: 'Victory' | 'Defeat'; seconds: number } | undefined,
    defeat: string, guarding: boolean, hurt: boolean, settings: UserSettings): void {
    this.damage.classList.toggle('hidden', !playing || !hurt || settings.reducedFlashes || settings.reducedEffects);
    this.meter.classList.toggle('hidden', !playing);
    if (!playing) return;
    if (hurt) this.healthUntil = now + 4400;
    const { rules, stats, pool, clock } = this.session;
    if (now < this.displayUntil) return;
    this.displayUntil = now + 66;
    const detailed = settings.hudMode === 'detailed' || settings.hudMode === 'developer';
    const hidden = settings.hudMode === 'hidden';
    const standard = settings.hudMode === 'standard';
    const stamina = this.session.staminaFor(body);
    const newBody = body !== this.previousBody;
    this.previousBody = body;
    if (pool.energy < this.bars.get('Energy')!.value) this.energyUntil = now + 2500;
    if (!newBody && stamina < this.bars.get('Stamina')!.value) this.exertionUntil = now + 1500;
    const outcomeKey = outcome && `${outcome.title}.${outcome.result}.${outcome.seconds}` || '';
    if (outcomeKey !== this.previousOutcome) {
      this.previousOutcome = outcomeKey;
      this.outcomeUntil = now + 4000;
      if (outcome) {
        this.result.dataset.outcome = outcome.result;
        updateText(this.resultTitle, outcome.result);
        updateText(this.resultDetail, `${outcome.title} · ${outcome.seconds.toFixed(1)} s`);
      }
    }
    this.result.hidden = !outcome || now >= this.outcomeUntil;
    const shownObjective = objective && this.result.hidden && !hidden ? objective : '';
    updateText(this.scenario, shownObjective);
    this.scenario.hidden = !shownObjective;
    const status = defeat || (guarding && !hidden ? 'Guard up' : detailed && pool.readyAt > clock ? 'Recovering' : '');
    updateText(this.status, status);
    this.status.hidden = !status;
    this.status.dataset.defeat = String(!!defeat);
    // Announce meaningful changes without speaking each countdown second.
    const announcement = outcome ? `${outcome.title}. ${outcome.result}.` : defeat
      ? defeat.replace(/ in \d+ s$/, '') : shownObjective.replace(/ in \d+ s$/, '');
    if (announcement !== this.previousObjective) {
      this.previousObjective = announcement;
      updateText(this.announcement, announcement);
    }
    let showVitals = false;
    for (const [name, value, max, visible] of [
      ['Health', hp, maxHp, rules.playerDamage &&
        (detailed || (standard && (!!objective || hp < maxHp)) || hp <= maxHp * .35 || now < this.healthUntil)],
      ['Energy', pool.energy, stats.maxEnergy, rules.resources &&
        (detailed || (standard && pool.energy < stats.maxEnergy - .01) || pool.energy <= stats.maxEnergy * .15 || now < this.energyUntil)],
      ['Stamina', stamina, stats.maxStamina, rules.resources &&
        (detailed || stamina <= stats.maxStamina * .25 || now < this.exertionUntil)],
    ] as const) {
      const meter = this.bars.get(name)!;
      const ratio = Math.max(0, Math.min(1, value / Math.max(1, max)));
      const changedBodyOrCapacity = newBody || max !== meter.bar.max;
      meter.row.hidden = hidden || !visible;
      showVitals ||= !meter.row.hidden;
      if (meter.bar.max !== max) meter.bar.max = max;
      if (meter.value !== value || changedBodyOrCapacity) {
        meter.bar.value = value;
        meter.fill.style.transform = `scaleX(${ratio})`;
        meter.trail.classList.toggle('trail-damage', name === 'Health' && !changedBodyOrCapacity && value < meter.value);
        meter.trail.style.transform = `scaleX(${ratio})`;
        meter.value = value;
      }
      meter.number.hidden = !settings.resourceNumbers;
      if (settings.resourceNumbers) updateText(meter.number, `${Math.ceil(value)} / ${Math.ceil(max)}`);
    }
    this.vitals.hidden = !showVitals;
  }
}
