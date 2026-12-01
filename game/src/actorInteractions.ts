import RAPIER from '@dimforge/rapier3d-compat';
import { Vector3 } from 'three';
import type * as THREE from 'three';
import type { NpcSystem } from './npcSystem';
import type { ConsciousnessNetwork } from './shadowClones';
import type { CharacterStats, DamageKind, Faction, Factions, GameRules } from './combatRules';

export type ActorKey = `npc:${number}` | `body:${number}:${number}`;

export interface PhysicalActor {
  id: number;
  key: ActorKey;
  kind: 'npc' | 'body';
  label: string;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  scale: number;
  collider: RAPIER.Collider;
  frozen: boolean;
  hp: number;
  maxHp: number;
  faction?: Faction;
  stats?: Readonly<CharacterStats>;
}

export interface DamageSource {
  kind: DamageKind;
  attacker?: ActorKey;
  faction?: Faction;
  technique?: string;
}

export class ActorRegistry {
  constructor(
    private readonly world: RAPIER.World,
    private readonly npcs: NpcSystem,
    private readonly network: ConsciousnessNetwork,
    private readonly controlled: () => PhysicalActor,
    private readonly hitControlled: (velocity: THREE.Vector3, damage: number) => void,
    private readonly combat?: { rules: () => GameRules; factions: Factions },
  ) {}

  public *passiveActors(): Iterable<PhysicalActor> {
    yield* this.npcs.npcs.values();
    yield* this.network.clones.values();
  }

  public get(key: ActorKey): PhysicalActor | undefined {
    if (key.startsWith('npc:')) return this.npcs.getById(Number(key.slice(4)));
    if (key === this.network.activeKey) return this.controlled();
    const clone = this.network.clones.get(Number(key.slice(key.lastIndexOf(':') + 1)));
    return clone?.key === key ? clone : undefined;
  }

  public fromCollider(collider: RAPIER.Collider, includeControlled = false): PhysicalActor | undefined {
    const passive = this.npcs.findByCollider(collider) ?? this.network.findByCollider(collider);
    if (passive || !includeControlled) return passive ?? undefined;
    const active = this.controlled();
    return active.collider.handle === collider.handle ? active : undefined;
  }

  public permitsContactBlink(actor: PhysicalActor, casterFaction: Faction, creative: boolean): boolean {
    if (actor.frozen || actor.hp <= 0 || this.get(actor.key) !== actor) return false;
    if (actor.kind === 'body') return this.network.clones.get(actor.id) === actor && !this.network.clones.get(actor.id)?.carried;
    const npc = this.npcs.npcs.get(actor.id);
    return npc === actor && !npc.carried &&
      (creative || this.combat?.factions.relationship(casterFaction, actor.faction) === 'friendly');
  }

  public *inRadius(center: THREE.Vector3, radius: number, includeControlled = false): Iterable<PhysicalActor> {
    const squared = radius * radius;
    for (const actor of this.passiveActors()) {
      if (actor.pos.distanceToSquared(center) <= squared) yield actor;
    }
    if (includeControlled) {
      const active = this.controlled();
      if (active.pos.distanceToSquared(center) <= squared) yield active;
    }
  }

  public raycast(origin: THREE.Vector3, direction: THREE.Vector3, range: number): PhysicalActor | undefined {
    return this.raycastHit(origin, direction, range)?.actor;
  }

  public raycastHit(origin: THREE.Vector3, direction: THREE.Vector3, range: number) {
    const hit = this.world.castRay(new RAPIER.Ray(origin, direction), range, true,
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, this.controlled().collider);
    const actor = hit && this.fromCollider(hit.collider);
    return hit && actor ? { actor, point: origin.clone().addScaledVector(direction, hit.timeOfImpact) } : undefined;
  }

  public hit(actor: PhysicalActor, velocity: THREE.Vector3, damage: number, origin?: THREE.Vector3,
    source: 'ability' | 'environment' | DamageSource = 'ability'): void {
    if (actor.frozen || !Number.isFinite(damage) || this.get(actor.key)?.collider.handle !== actor.collider.handle) return;
    const rules = this.combat?.rules();
    const info: DamageSource = typeof source === 'object' ? source : source === 'environment' ? { kind: 'environment' }
      : { kind: 'impact', faction: rules ? 'player' : undefined };
    if (info.attacker === actor.key) return;
    const faction = actor.faction ?? (actor.kind === 'body' ? 'player' : undefined);
    const attackerFaction = info.faction ?? (info.attacker ? this.get(info.attacker)?.faction : undefined);
    const friendly = this.combat?.factions.relationship(faction, attackerFaction) === 'friendly';
    const cloneFriendlyFire = actor.kind === 'body' && actor.key !== this.network.activeKey && this.network.settings.friendlyFire;
    if (friendly && !rules?.friendlyFire && !cloneFriendlyFire) {
      if (info.attacker?.startsWith('npc:')) return;
      damage = 0;
    }
    if (rules && actor.key === this.network.activeKey && !rules.playerDamage) damage = 0;
    damage = Math.max(0, damage) * (1 - (actor.stats?.resistance ?? 0));
    if (actor.kind === 'npc') {
      const npc = this.npcs.npcs.get(actor.id);
      if (npc === actor) this.npcs.applyDirectHit(npc, velocity, damage, origin, info);
      return;
    }
    const bodyDamage = rules || source === 'environment' || this.network.settings.friendlyFire ? damage : 0;
    const clone = this.network.clones.get(actor.id);
    if (clone === actor) this.network.applyDirectHit(clone, velocity, bodyDamage);
    else if (!clone && this.network.activeKey === actor.key && (bodyDamage || velocity.lengthSq() > 0)) {
      this.hitControlled(velocity, bodyDamage);
    }
  }

  public steer(actor: PhysicalActor, target: THREE.Vector3, dt: number): boolean {
    return actor.kind === 'npc'
      ? this.npcs.npcs.get(actor.id) === actor && this.npcs.steer(actor.id, target, dt)
      : this.network.clones.get(actor.id) === actor && this.network.steer(actor.id, target, dt);
  }

  public release(actor: PhysicalActor, velocity?: THREE.Vector3): void {
    if (actor.kind === 'npc') {
      if (this.npcs.npcs.get(actor.id) === actor) this.npcs.release(actor.id, velocity);
    } else if (this.network.clones.get(actor.id) === actor) this.network.release(actor.id, velocity);
  }

  public relocate(actor: PhysicalActor, center: THREE.Vector3, velocity?: THREE.Vector3): boolean {
    return actor.kind === 'npc'
      ? this.npcs.npcs.get(actor.id) === actor && this.npcs.relocateNpc(actor.id, center, velocity)
      : this.network.clones.get(actor.id) === actor && this.network.relocateClone(actor.id, center, velocity);
  }

  public setScale(actor: PhysicalActor, scale: number): boolean {
    return actor.kind === 'npc'
      ? this.npcs.npcs.get(actor.id) === actor && this.npcs.setNpcScale(actor.id, scale)
      : this.network.clones.get(actor.id) === actor && this.network.setCloneScale(actor.id, scale);
  }

  public setFrozen(actor: PhysicalActor, frozen: boolean): void {
    if (actor.kind === 'npc') {
      const npc = this.npcs.npcs.get(actor.id);
      if (npc === actor) this.npcs.setFrozen(npc, frozen);
    } else {
      const clone = this.network.clones.get(actor.id);
      if (clone === actor) this.network.setFrozen(clone, frozen);
    }
  }

  public react(origin: THREE.Vector3, radius: number): void {
    this.npcs.reactToHazard(origin, radius);
    this.network.reactToDisturbance(origin, radius);
  }

  public blast(origin: THREE.Vector3, radius: number, strength: number): void {
    const intensity = Math.max(.1, strength / 16);
    const reach = Math.max(2, radius * 1.15);
    const direction = new Vector3();
    const coverDirection = new Vector3();
    for (const actor of this.inRadius(origin, reach, true)) {
      if (actor.frozen) continue;
      const distance = direction.subVectors(actor.pos, origin).length();
      const falloff = Math.pow(Math.max(0, 1 - distance / reach), 1.35);
      const cover = distance > .5 && this.world.castRay(new RAPIER.Ray(origin, coverDirection.copy(direction).normalize()),
        Math.max(0, distance - actor.scale * .5), false, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, actor.collider,
        undefined, (collider) => !this.fromCollider(collider, true));
      const exposure = cover ? .28 : 1;
      direction.y += .55;
      direction.normalize().multiplyScalar(Math.min(28, (6 + intensity * 12) * falloff) * exposure);
      this.hit(actor, direction, falloff * (24 + intensity * 51) * exposure, origin,
        { kind: 'explosion', faction: 'player', technique: 'explosion' });
    }
    this.react(origin, reach);
  }

  public healInRadius(center: THREE.Vector3, radius: number): number {
    return this.npcs.healInRadius(center, radius) + this.network.healInRadius(center, radius)
      + this.network.healActive(center.distanceToSquared(this.controlled().pos) <= radius * radius);
  }

  public mendByContact(actor: PhysicalActor | undefined, casterFaction: Faction, creative: boolean): boolean {
    if (!actor) return this.network.healActive(true) > 0;
    if (actor.frozen) return false;
    if (actor.kind === 'body') {
      const clone = this.network.clones.get(actor.id);
      return clone === actor && this.network.mendClone(clone);
    }
    const npc = this.npcs.npcs.get(actor.id);
    return npc === actor && (creative || this.combat?.factions.relationship(casterFaction, actor.faction) === 'friendly') &&
      this.npcs.mendNpc(npc);
  }
}
