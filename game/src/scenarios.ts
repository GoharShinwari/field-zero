import { Vector3 } from 'three';
import type { NpcEntity, NpcSystem } from './npcSystem';
import type { GameRules, PlayerSession, RulesPreset } from './combatRules';

export const SCENARIOS = {
  duel: { label: 'Supernatural Duel', waves: 1, opponents: 1 },
  survival: { label: 'Survival', waves: 4, opponents: 3 },
  boss: { label: 'Boss Encounter', waves: 1, opponents: 1 },
  teams: { label: 'Team Battle', waves: 1, opponents: 3 },
} as const;

export type ScenarioId = keyof typeof SCENARIOS;
export interface EncounterOptions {
  technique: NpcEntity['technique'];
  difficulty: number;
  health: number;
  energy: number;
  count: number;
  interval: number;
}

interface RunningScenario {
  id: ScenarioId;
  options: EncounterOptions;
  state: 'running' | 'won' | 'lost';
  wave: number;
  elapsed: number;
  nextWave: number | null;
  enemies: number[];
  allies: number[];
  baseline: { preset: RulesPreset; rules: GameRules };
  origin: Vector3;
  yaw: number;
}

export class ScenarioDirector {
  public current?: RunningScenario;
  public message = '';

  constructor(private readonly npcs: NpcSystem, private readonly session: PlayerSession,
    private readonly refill: () => void) {}

  public start(id: ScenarioId, options: EncounterOptions, origin: Vector3, yaw: number): boolean {
    this.abandon();
    const current: RunningScenario = {
      id, options: { ...options }, state: 'running', wave: 0, elapsed: 0, nextWave: null,
      enemies: [], allies: [], baseline: { preset: this.session.preset, rules: { ...this.session.rules } },
      origin: origin.clone(), yaw,
    };
    this.current = current;
    this.session.setPreset('combat');
    this.session.rules.respawn = 'elimination';
    if (!this.spawnWave(current)) {
      this.abandon();
      this.message = 'There is no clear ground. Try an open area.';
      return false;
    }
    this.refill();
    this.message = '';
    return true;
  }

  public restart(): boolean {
    const current = this.current;
    return !!current && this.start(current.id, current.options, current.origin, current.yaw);
  }

  public abandon(): void {
    const current = this.current;
    if (!current) return;
    for (const id of [...current.enemies, ...current.allies]) this.npcs.removeNpc(id);
    this.session.preset = current.baseline.preset;
    this.session.rules = { ...current.baseline.rules };
    this.current = undefined;
    this.message = '';
  }

  public update(dt: number, defeated: boolean): void {
    const current = this.current;
    if (!current || current.state !== 'running') return;
    current.elapsed += dt;
    if (defeated) {
      current.state = 'lost';
      return;
    }
    if (current.enemies.some((id) => (this.npcs.getById(id)?.hp ?? 0) > 0)) return;
    if (current.wave >= SCENARIOS[current.id].waves) {
      current.state = 'won';
      return;
    }
    current.nextWave ??= current.elapsed + current.options.interval;
    if (current.elapsed < current.nextWave) return;
    for (const id of current.enemies) this.npcs.removeNpc(id);
    current.enemies.length = 0;
    if (!this.spawnWave(current)) {
      current.nextWave = current.elapsed + 2;
      this.message = 'Waiting for clear ground for the next wave';
    } else this.message = '';
  }

  private spawnWave(current: RunningScenario): boolean {
    const { id, options } = current;
    const boss = id === 'boss';
    const count = id === 'duel' || boss ? 1 : options.count;
    const setup = {
      role: 'hostile' as const, faction: 'rival', behavior: 'pursue' as const, technique: options.technique,
      difficulty: options.difficulty, scale: boss ? 1.8 : 1,
      label: boss ? 'District heavyweight' : undefined,
      stats: {
        maxHealth: options.health * (boss ? 3.2 : 1 + current.wave * .14), maxEnergy: options.energy,
        output: boss ? 1.45 : 1, resistance: boss ? .18 : 0, strength: boss ? 1.48 : 1,
      },
    };
    for (const offset of [0, Math.PI / 2, -Math.PI / 2, Math.PI]) {
      current.enemies = this.npcs.spawnGroup(current.origin, current.yaw + offset, count, setup).map((npc) => npc.id);
      if (current.enemies.length) break;
    }
    if (!current.enemies.length) return false;
    if (id === 'teams') {
      current.allies = this.npcs.spawnGroup(current.origin, current.yaw + Math.PI, count, {
        ...setup, role: 'friendly', faction: 'player',
      }).map((npc) => npc.id);
      if (!current.allies.length) {
        for (const actor of current.enemies) this.npcs.removeNpc(actor);
        current.enemies.length = 0;
        return false;
      }
    }
    current.wave++;
    current.nextWave = null;
    return true;
  }

  public capture(): RunningScenario | undefined {
    const current = this.current;
    return current && {
      ...current, options: { ...current.options }, baseline: { preset: current.baseline.preset, rules: { ...current.baseline.rules } },
      origin: current.origin.clone(), enemies: [...current.enemies], allies: [...current.allies],
    };
  }

  public restore(state: RunningScenario | undefined): void {
    this.current = state;
    this.current = this.capture();
    this.message = '';
  }

  public status(): string {
    const current = this.current;
    if (!current) return this.message;
    const label = SCENARIOS[current.id].label;
    if (current.state !== 'running') return `${label} · ${current.state === 'won' ? 'Victory' : 'Defeat'} · ${current.elapsed.toFixed(1)} s`;
    if (this.message) return this.message;
    if (current.nextWave !== null) return `Next wave in ${Math.max(0, Math.ceil(current.nextWave - current.elapsed))} s`;
    const enemies = current.enemies.filter((id) => (this.npcs.getById(id)?.hp ?? 0) > 0).length;
    return `${label} · ${current.id === 'survival' ? `Wave ${current.wave}/${SCENARIOS.survival.waves} · ` : ''}${enemies} remaining`;
  }

  public get outcome(): { title: string; result: 'Victory' | 'Defeat'; seconds: number } | undefined {
    const current = this.current;
    if (current && current.state !== 'running') {
      return { title: SCENARIOS[current.id].label, result: current.state === 'won' ? 'Victory' : 'Defeat', seconds: current.elapsed };
    }
  }
}
