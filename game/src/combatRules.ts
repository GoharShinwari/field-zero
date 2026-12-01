export type Faction = 'player' | 'rival' | 'neutral' | (string & {});
export type Relationship = 'friendly' | 'neutral' | 'hostile';
export type RulesPreset = 'creative' | 'combat' | 'cooperative' | 'chaos';
export type RespawnMode = 'immediate' | 'delayed' | 'manual' | 'elimination';
export type DamageKind = 'cutting' | 'impact' | 'heat' | 'electric' | 'explosion' | 'spatial' | 'crushing' | 'falling' | 'environment';

export interface CharacterStats {
  maxHealth: number;
  maxEnergy: number;
  maxStamina: number;
  healthRegen: number;
  energyRegen: number;
  staminaRegen: number;
  resistance: number;
  strength: number;
  movement: number;
  output: number;
  efficiency: number;
}

export const DEFAULT_STATS: Readonly<CharacterStats> = Object.freeze({
  maxHealth: 100, maxEnergy: 100, maxStamina: 100, healthRegen: 0, energyRegen: 11,
  staminaRegen: 22, resistance: 0, strength: 1, movement: 1, output: 1, efficiency: 1,
});

export function normalizeStats(values: Partial<CharacterStats> = {}): CharacterStats {
  const value = (key: keyof CharacterStats, min: number, max: number) => {
    const requested = values[key];
    return requested !== undefined && Number.isFinite(requested)
      ? Math.max(min, Math.min(max, requested)) : DEFAULT_STATS[key];
  };
  return {
    maxHealth: value('maxHealth', 1, 5000), maxEnergy: value('maxEnergy', 1, 5000),
    maxStamina: value('maxStamina', 1, 5000), healthRegen: value('healthRegen', 0, 200),
    energyRegen: value('energyRegen', 0, 500), staminaRegen: value('staminaRegen', 0, 500),
    resistance: value('resistance', 0, .95), strength: value('strength', .1, 8),
    movement: value('movement', .1, 3), output: value('output', .3, 2.5), efficiency: value('efficiency', .25, 4),
  };
}

export interface GameRules {
  resources: boolean;
  playerDamage: boolean;
  lethal: boolean;
  friendlyFire: boolean;
  respawn: RespawnMode;
  respawnDelay: number;
}

export const RULE_PRESETS: Readonly<Record<RulesPreset, Readonly<GameRules>>> = Object.freeze({
  creative: Object.freeze({ resources: false, playerDamage: false, lethal: false, friendlyFire: false, respawn: 'immediate', respawnDelay: 0 }),
  combat: Object.freeze({ resources: true, playerDamage: true, lethal: true, friendlyFire: false, respawn: 'delayed', respawnDelay: 3 }),
  cooperative: Object.freeze({ resources: true, playerDamage: true, lethal: true, friendlyFire: false, respawn: 'delayed', respawnDelay: 5 }),
  chaos: Object.freeze({ resources: false, playerDamage: true, lethal: true, friendlyFire: true, respawn: 'immediate', respawnDelay: 0 }),
});

export class Factions {
  private readonly overrides = new Map<string, Map<string, Relationship>>();

  public relationship(a?: Faction, b?: Faction): Relationship {
    if (!a || !b) return 'neutral';
    return this.overrides.get(a)?.get(b) ?? (a === 'neutral' || b === 'neutral' ? 'neutral' : a === b ? 'friendly' : 'hostile');
  }

  public set(a: Faction, b: Faction, relationship: Relationship): void {
    for (const [from, to] of [[a, b], [b, a]]) {
      let row = this.overrides.get(from);
      if (!row) this.overrides.set(from, row = new Map());
      row.set(to, relationship);
    }
  }
}

export interface ResourcePool {
  energy: number;
  readyAt: number;
  spentAt: number;
}

export function createPool(stats = DEFAULT_STATS): ResourcePool {
  return { energy: stats.maxEnergy, readyAt: 0, spentAt: -10 };
}

export function recoverEnergy(pool: ResourcePool, stats: Readonly<CharacterStats>, clock: number, dt: number): void {
  if (clock - pool.spentAt >= .8) pool.energy = Math.min(stats.maxEnergy, pool.energy + stats.energyRegen * dt);
}

export interface TechniqueDefinition {
  label: string;
  cost: number;
  cooldown: number;
  drain?: number;
  damage?: number;
  range?: number;
}

export const TECHNIQUES = {
  'dismantle': { label: 'Dismantle', cost: 12, cooldown: .42, damage: 31, range: 33 },
  'dismantle-focus': { label: 'Dismantle Focus', cost: 16, cooldown: .95 },
  'flight': { label: 'Flight', cost: 4, drain: 4, cooldown: .15 },
  'super-speed': { label: 'Super Speed', cost: 3, drain: 10, cooldown: .25 },
  'teleport': { label: 'Spatial Fold', cost: 8, cooldown: .35 },
  'swap': { label: 'Spatial Exchange', cost: 9, cooldown: .35 },
  'intangibility': { label: 'Spectral Phase', cost: 4, drain: 4, cooldown: .2 },
  'telekinesis': { label: 'Telekinesis', cost: 7, drain: 5, cooldown: .3 },
  'fire': { label: 'Fire Bending', cost: 8, drain: 8, cooldown: .25 },
  'air': { label: 'Air Bending', cost: 7, drain: 5, cooldown: .25 },
  'earth': { label: 'Earth Bending', cost: 10, cooldown: .4 },
  'water': { label: 'Water Bending', cost: 8, drain: 5, cooldown: .3 },
  'portals': { label: 'Portals', cost: 14, cooldown: .35 },
  'size': { label: 'Size Manipulation', cost: 9, drain: 10, cooldown: .35 },
  'lightning': { label: 'Lightning', cost: 11, drain: 8, cooldown: .35 },
  'explosion': { label: 'Explosion', cost: 14, cooldown: .5 },
  'time': { label: 'Time Manipulation', cost: 18, drain: 13, cooldown: .6 },
  'matter': { label: 'Matter Manipulation', cost: 10, drain: 8, cooldown: .4 },
  'limitless': { label: 'Limitless', cost: 16, cooldown: .55 },
  'infinity': { label: 'Infinity', cost: 4, drain: 9, cooldown: .4 },
  'clones': { label: 'Manifest Body', cost: 16, cooldown: .4 },
} as const satisfies Record<string, TechniqueDefinition>;

export type Technique = keyof typeof TECHNIQUES;
export type PowerGate = (units?: number, sustainedSeconds?: number) => number | undefined;

export class PlayerSession {
  public readonly id = 'local';
  public readonly faction: Faction = 'player';
  public stats = { ...DEFAULT_STATS };
  public rules: GameRules = { ...RULE_PRESETS.creative };
  public preset: RulesPreset = 'creative';
  public pool = createPool();
  public clock = 0;
  public defeatedAt: number | null = null;
  public meleeReadyAt = 0;
  private readonly stamina = new Map<string, { value: number; spentAt: number }>();

  public setPreset(preset: RulesPreset): void {
    this.preset = preset;
    this.rules = { ...RULE_PRESETS[preset] };
  }

  public configureStats(values: Partial<CharacterStats>): void {
    const next = normalizeStats({ ...this.stats, ...values });
    this.pool.energy *= next.maxEnergy / this.stats.maxEnergy;
    for (const state of this.stamina.values()) state.value *= next.maxStamina / this.stats.maxStamina;
    this.stats = next;
  }

  public staminaFor(body: string): number {
    return this.stamina.get(body)?.value ?? this.stats.maxStamina;
  }

  public useStamina(body: string, amount: number): boolean {
    if (!this.rules.resources) return true;
    const value = this.staminaFor(body);
    if (value < amount) return false;
    this.stamina.set(body, { value: value - amount, spentAt: this.clock });
    return true;
  }

  public update(dt: number, body: string): void {
    this.clock += dt;
    if (this.defeatedAt !== null) return;
    if (!this.rules.resources) return;
    recoverEnergy(this.pool, this.stats, this.clock, dt);
    const stamina = this.stamina.get(body);
    if (stamina && this.clock - stamina.spentAt >= .55) {
      stamina.value = Math.min(this.stats.maxStamina, stamina.value + this.stats.staminaRegen * dt);
      if (stamina.value >= this.stats.maxStamina) this.stamina.delete(body);
    }
  }

  public forgetBody(body: string): void { this.stamina.delete(body); }

  public pruneBodies(exists: (body: string) => boolean): void {
    for (const key of this.stamina.keys()) if (!exists(key)) this.stamina.delete(key);
  }

  public refill(body: string): void {
    this.pool = createPool(this.stats);
    this.forgetBody(body);
  }

  public reset(): void {
    this.clock = this.meleeReadyAt = 0;
    this.defeatedAt = null;
    this.pool = createPool(this.stats);
    this.stamina.clear();
  }

  public capture() {
    return {
      pool: { ...this.pool }, clock: this.clock, defeatedAt: this.defeatedAt, meleeReadyAt: this.meleeReadyAt,
      preset: this.preset, rules: { ...this.rules }, stats: { ...this.stats },
      stamina: [...this.stamina].map(([id, state]) => [id, { ...state }] as const),
    };
  }

  public restore(state: ReturnType<PlayerSession['capture']>): void {
    this.pool = { ...state.pool };
    this.clock = state.clock;
    this.defeatedAt = state.defeatedAt;
    this.meleeReadyAt = state.meleeReadyAt;
    this.preset = state.preset;
    this.rules = { ...state.rules };
    this.stats = { ...state.stats };
    this.stamina.clear();
    for (const [id, stamina] of state.stamina) this.stamina.set(id, { ...stamina });
  }
}

export type CastResult = 'executed' | 'invalid' | 'cooldown' | 'energy' | 'blocked';

export interface CastContext {
  caster: string;
  body: string;
  technique: Technique;
  output: number;
}

export function executeTechnique(
  request: Omit<CastContext, 'output'>,
  options: { authorized: boolean; pool: ResourcePool; stats: Readonly<CharacterStats>;
    clock: number; limited: boolean; units?: number; sustainedSeconds?: number },
  execute: (cast: CastContext) => boolean,
): CastResult {
  const { authorized, pool, stats, clock, limited, units = 1, sustainedSeconds } = options;
  if (!authorized || !Number.isFinite(units) || units <= 0 ||
    (sustainedSeconds !== undefined && (!Number.isFinite(sustainedSeconds) || sustainedSeconds <= 0))) return 'invalid';
  const technique: TechniqueDefinition = TECHNIQUES[request.technique];
  const output = stats.output;
  const sustaining = sustainedSeconds !== undefined;
  const cost = (sustaining ? (technique.drain ?? 0) * sustainedSeconds : technique.cost) * units *
    (.55 + output * .45) / stats.efficiency;
  if (limited && !sustaining && clock < pool.readyAt) return 'cooldown';
  if (limited && pool.energy < cost) return 'energy';
  if (!execute({ ...request, output })) return 'blocked';
  if (limited && cost > 0) {
    pool.energy -= cost;
    pool.spentAt = clock;
    if (!sustaining) pool.readyAt = clock + technique.cooldown;
  }
  return 'executed';
}
