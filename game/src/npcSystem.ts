import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import type { DamageSource, PhysicalActor } from './actorInteractions';
import { createPool, normalizeStats, recoverEnergy } from './combatRules';
import type { CharacterStats, Faction, ResourcePool } from './combatRules';
import { localWaypoint, walkBlocked } from './actorNavigation';
import { LoadedCharacterAssets } from './assetLoader';
import { SorcererCharacter } from './character';
import { CharacterId, CONFIG } from './config';
import { DISTRICT_POPULATION, LEGACY_VALLEY } from './districtLayout';
import { PhysicsRegistry } from './physics';
import { PortalsController } from './portals';
import { getTerrainHeight } from './terrain';

export type NpcBehavior = 'idle' | 'wander' | 'stand' | 'follow' | 'move_to' | 'flee' | 'investigate' | 'pursue';
export type NpcStatus = 'active' | 'staggered' | 'downed' | 'dead';
export type NpcRole = 'civilian' | 'worker' | 'friendly' | 'hostile' | 'target';

export interface NpcEntity extends PhysicalActor {
  kind: 'npc';
  id: number;
  generation: number;
  archetype: CharacterId;
  label: string;
  character: SorcererCharacter;
  body: RAPIER.RigidBody;
  collider: RAPIER.Collider;
  controller: RAPIER.KinematicCharacterController;
  pos: THREE.Vector3;
  prevPos: THREE.Vector3;
  vel: THREE.Vector3;
  yaw: number;
  scale: number;
  hp: number;
  maxHp: number;
  status: NpcStatus;
  behavior: NpcBehavior;
  baseBehavior: NpcBehavior;
  moveTarget: THREE.Vector3 | null;
  wanderTimer: number;
  staggerTimer: number;
  fleeTimer: number;
  fleeFrom: THREE.Vector3;
  grounded: boolean;
  fallTilt: number;
  role: NpcRole;
  resident: boolean;
  home: THREE.Vector3;
  thinkElapsed: number;
  strikeAge: number;
  carried: boolean;
  physicsDriven: boolean;
  frozen: boolean;
  faction: Faction;
  stats: CharacterStats;
  pool: ResourcePool;
  stamina: number;
  staminaReadyAt: number;
  technique: 'dismantle' | 'melee';
  difficulty: number;
  death?: DamageSource;
  target?: PhysicalActor['key'];
  decisionIn: number;
  animationElapsed: number;
  spinBeforeFreeze: RAPIER.Vector;
  portalTrack: {
    rearmSlot: 'A' | 'B' | null;
    rearmExitSign: 1 | -1;
    lastD_A: number;
    lastD_B: number;
  };
}

export interface NpcSnapshot {
  total: number;
  active: number;
  downed: number;
  dead: number;
  reactive: boolean;
  maxCount: number;
  defaultBehavior: NpcBehavior;
  hostile: number;
  invulnerable: boolean;
  durability: number;
  aggression: boolean;
}

interface ActorState {
  id: number;
  generation: number;
  archetype: CharacterId;
  label: string;
  role: NpcRole;
  resident: boolean;
  scale: number;
  pos: THREE.Vector3;
  rotation: THREE.Quaternion;
  vel: THREE.Vector3;
  spin: RAPIER.Vector;
  home: THREE.Vector3;
  moveTarget: THREE.Vector3 | null;
  fleeFrom: THREE.Vector3;
  behavior: NpcBehavior;
  baseBehavior: NpcBehavior;
  status: NpcStatus;
  hp: number;
  maxHp: number;
  yaw: number;
  grounded: boolean;
  frozen: boolean;
  physicsDriven: boolean;
  wanderTimer: number;
  fleeTimer: number;
  staggerTimer: number;
  strikeAge: number;
  portalTrack: NpcEntity['portalTrack'];
  faction: Faction;
  stats: CharacterStats;
  pool: ResourcePool;
  stamina: number;
  staminaReadyAt: number;
  technique: NpcEntity['technique'];
  difficulty: number;
  death?: DamageSource;
}

const BASE_CAPSULE_R = 0.34;
const BASE_CAPSULE_HALF_H = 0.56;
const GRAVITY = -22;

export class NpcSystem {
  public readonly npcs = new Map<number, NpcEntity>();
  private readonly colliderToNpc = new Map<number, NpcEntity>();
  private nextId = 1;
  private counter = 1;
  private maxNpcs = 12;
  public reactiveToHazards = true;
  public invulnerable = false;
  public durability = 100;
  public aggression = true;
  public defaultBehavior: NpcBehavior = 'wander';
  public onPlayerStruck?: (impulse: THREE.Vector3, origin: THREE.Vector3) => void;
  public lethal = false;
  public clock = 0;
  public selectTarget?: (npc: NpcEntity) => PhysicalActor | undefined;
  public resolveTarget?: (key: PhysicalActor['key']) => PhysicalActor | undefined;
  public onAttack?: (npc: NpcEntity, target: PhysicalActor, ranged: boolean) => boolean;

  private readonly tmpVec = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly desiredMove = new THREE.Vector3();
  private readonly portalNextVel = new THREE.Vector3();
  private readonly portalNextForward = new THREE.Vector3();

  constructor(
    private readonly scene: THREE.Scene,
    private readonly physics: PhysicsRegistry,
    private readonly rigs: Record<CharacterId, LoadedCharacterAssets>
  ) {}

  public setMaxCount(cap: number): void {
    this.maxNpcs = Math.max(1, Math.min(20, Math.round(cap)));
  }

  public setDurability(value: number): void {
    const previous = this.durability;
    this.durability = THREE.MathUtils.clamp(Math.round(value), 25, 300);
    for (const npc of this.npcs.values()) {
      if (npc.stats.maxHealth !== previous) continue;
      npc.hp = npc.hp / npc.maxHp * this.durability;
      npc.maxHp = npc.stats.maxHealth = this.durability;
    }
  }

  public getSnapshot(): NpcSnapshot {
    let active = 0;
    let downed = 0;
    let dead = 0;
    let hostile = 0;
    for (const npc of this.npcs.values()) {
      if (npc.status === 'dead') dead++;
      else if (npc.status === 'downed') downed++;
      else active++;
      if (npc.role === 'hostile') hostile++;
    }
    return {
      total: this.npcs.size,
      active,
      downed,
      dead,
      reactive: this.reactiveToHazards,
      maxCount: this.maxNpcs,
      defaultBehavior: this.defaultBehavior,
      hostile, invulnerable: this.invulnerable, durability: this.durability, aggression: this.aggression,
    };
  }

  public getById(id: number): NpcEntity | undefined {
    return this.npcs.get(id);
  }

  public findByCollider(collider: RAPIER.Collider | null | undefined): NpcEntity | undefined {
    if (!collider) return undefined;
    return this.colliderToNpc.get(collider.handle);
  }

  public raycastNpc(origin: THREE.Vector3, dir: THREE.Vector3, maxRange = 60, exclude?: RAPIER.Collider):
    { npc: NpcEntity; point: THREE.Vector3; distance: number } | null {
    const hit = this.physics.world.castRay(
      new RAPIER.Ray(origin, dir),
      maxRange,
      true,
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
      undefined,
      exclude,
    );
    if (!hit) return null;
    const npc = this.colliderToNpc.get(hit.collider.handle);
    if (!npc) return null;
    return {
      npc,
      point: origin.clone().addScaledVector(dir, hit.timeOfImpact),
      distance: hit.timeOfImpact,
    };
  }

  public spawnNpc(options?: {
    archetype?: CharacterId;
    position?: THREE.Vector3;
    yaw?: number;
    behavior?: NpcBehavior;
    scale?: number;
    role?: NpcRole;
    resident?: boolean;
    id?: number;
    label?: string;
    allowOccupied?: boolean;
    ignoreCap?: boolean;
    faction?: Faction;
    stats?: Partial<CharacterStats>;
    technique?: NpcEntity['technique'];
    difficulty?: number;
  }): NpcEntity | null {
    if (options?.id !== undefined && this.npcs.has(options.id)) return null;
    if (!options?.ignoreCap && Array.from(this.npcs.values()).filter((npc) => !npc.resident).length >= this.maxNpcs &&
      !options?.resident) return null;
    const archetype: CharacterId = options?.archetype ?? (this.counter % 2 === 1 ? 'adventurer' : 'mage');
    const assets = this.rigs[archetype] ?? this.rigs.adventurer;
    const scale = THREE.MathUtils.clamp(options?.scale ?? 1, .25, 3.5);

    const pos = options?.position
      ? options.position.clone()
      : new THREE.Vector3((Math.random() - 0.5) * 10, getTerrainHeight(0, 18) + (BASE_CAPSULE_HALF_H + BASE_CAPSULE_R) * scale + 0.05, 18 + (Math.random() - 0.5) * 6);

    const r = BASE_CAPSULE_R * scale;
    const hh = BASE_CAPSULE_HALF_H * scale;
    if (!options?.allowOccupied && this.physics.world.intersectionWithShape(pos, { x: 0, y: 0, z: 0, w: 1 },
      new RAPIER.Capsule(hh, r), RAPIER.QueryFilterFlags.EXCLUDE_SENSORS)) return null;
    const character = new SorcererCharacter(assets);
    character.root.scale.setScalar(scale);
    const bodyDesc = RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(pos.x, pos.y, pos.z);
    const body = this.physics.world.createRigidBody(bodyDesc);
    const colDesc = RAPIER.ColliderDesc.capsule(hh, r).setFriction(.65).setDensity(5.8).setRestitution(.02);
    const collider = this.physics.world.createCollider(colDesc, body);

    const controller = this.physics.world.createCharacterController(0.02 * Math.max(0.5, Math.min(1.8, scale)));
    controller.enableAutostep(0.32 * scale, 0.25 * scale, true);
    controller.enableSnapToGround(0.28 * scale);
    controller.setMaxSlopeClimbAngle((48 * Math.PI) / 180);
    controller.setMinSlopeSlideAngle((35 * Math.PI) / 180);
    controller.setApplyImpulsesToDynamicBodies(true);

    const id = options?.id ?? this.nextId++;
    this.nextId = Math.max(this.nextId, id + 1);
    const num = String(this.counter++).padStart(2, '0');
    const baseName = archetype === 'adventurer' ? 'Operator' : 'Surveyor';
    const role = options?.role ?? 'friendly';
    const faction = options?.faction ?? (role === 'hostile' ? 'rival' : role === 'friendly' ? 'player' : 'neutral');
    const stats = normalizeStats({ maxHealth: this.durability, ...options?.stats });
    const behavior = options?.behavior ?? (role === 'hostile' ? 'pursue' : role === 'target' ? 'stand' : this.defaultBehavior);

    const npc: NpcEntity = {
      id,
      key: `npc:${id}`,
      kind: 'npc',
      generation: 0,
      archetype,
      label: options?.label ?? `${role === 'hostile' ? 'Sparring partner' : role === 'worker' ? 'Dock worker' :
        role === 'target' ? 'Training target' : baseName} ${num}`,
      character,
      body,
      collider,
      controller,
      pos: pos.clone(),
      prevPos: pos.clone(),
      vel: new THREE.Vector3(),
      yaw: options?.yaw ?? 0,
      scale,
      hp: stats.maxHealth,
      maxHp: stats.maxHealth,
      status: 'active',
      behavior,
      baseBehavior: behavior,
      moveTarget: behavior === 'wander' ? this.pickWanderPoint(pos) : null,
      wanderTimer: 1.5 + Math.random() * 2.5,
      staggerTimer: 0,
      fleeTimer: 0,
      fleeFrom: new THREE.Vector3(),
      grounded: false,
      fallTilt: 0,
      role,
      resident: options?.resident ?? false,
      home: pos.clone(),
      thinkElapsed: 0,
      strikeAge: 10,
      carried: false,
      physicsDriven: false,
      frozen: false,
      faction, stats, pool: createPool(stats), technique: options?.technique ?? 'melee',
      stamina: stats.maxStamina, staminaReadyAt: 0, animationElapsed: 0,
      difficulty: THREE.MathUtils.clamp(options?.difficulty ?? 1, .5, 1.8), decisionIn: 0,
      spinBeforeFreeze: { x: 0, y: 0, z: 0 },
      portalTrack: { rearmSlot: null, rearmExitSign: 1, lastD_A: 0, lastD_B: 0 },
    };

    character.root.position.set(pos.x, pos.y - (hh + r), pos.z);
    character.root.rotation.y = npc.yaw;
    this.scene.add(character.root);
    this.npcs.set(id, npc);
    this.colliderToNpc.set(collider.handle, npc);
    this.physics.refreshSceneQueries();
    return npc;
  }

  public spawnResidents(): void {
    if (LEGACY_VALLEY) return;
    this.physics.refreshSceneQueries();
    for (const [i, spawn] of DISTRICT_POPULATION.entries()) {
      const ground = this.sampleGroundY(spawn.x, spawn.z, getTerrainHeight(spawn.x, spawn.z) + 1.5);
      this.spawnNpc({ position: new THREE.Vector3(spawn.x, ground + .96, spawn.z), role: spawn.role,
        resident: true, yaw: i * 2.4, behavior: 'wander' });
    }
  }

  public spawnNearPlayer(playerPos: THREE.Vector3, playerYaw: number, count = 1, archetype?: CharacterId,
    role?: NpcRole): number {
    return this.spawnGroup(playerPos, playerYaw, count, { archetype, role }).length;
  }

  public spawnGroup(playerPos: THREE.Vector3, playerYaw: number, count: number,
    options: Omit<NonNullable<Parameters<NpcSystem['spawnNpc']>[0]>, 'position' | 'yaw'>): NpcEntity[] {
    const spawned: NpcEntity[] = [];
    const forwardX = -Math.sin(playerYaw);
    const forwardZ = -Math.cos(playerYaw);
    const rightX = Math.cos(playerYaw);
    const rightZ = -Math.sin(playerYaw);

    for (let i = 0; i < count; i++) {
      const spread = count === 1 ? 0 : (i - (count - 1) * 0.5) * 2.4;
      const dist = 4.8 + Math.floor(i / 3) * 2.4;
      const tx = playerPos.x + forwardX * dist + rightX * spread;
      const tz = playerPos.z + forwardZ * dist + rightZ * spread;
      const groundY = this.sampleGroundY(tx, tz, playerPos.y + 4);
      const halfSpan = (BASE_CAPSULE_HALF_H + BASE_CAPSULE_R) * THREE.MathUtils.clamp(options.scale ?? 1, .25, 3.5);
      const npc = this.spawnNpc({
        ...options,
        archetype: options.archetype ?? (i % 2 === 0 ? 'adventurer' : 'mage'),
        position: new THREE.Vector3(tx, groundY + halfSpan + 0.06, tz),
        yaw: playerYaw + Math.PI,
      });
      if (npc) spawned.push(npc);
    }
    return spawned;
  }

  public removeNpc(id: number): void {
    const npc = this.npcs.get(id);
    if (!npc) return;
    this.colliderToNpc.delete(npc.collider.handle);
    npc.character.dispose();
    npc.character.root.removeFromParent();
    this.physics.world.removeCharacterController(npc.controller);
    if (this.physics.world.getRigidBody(npc.body.handle)) {
      this.physics.world.removeRigidBody(npc.body);
    }
    this.npcs.delete(id);
  }

  public dismissAll(): void {
    for (const id of Array.from(this.npcs.keys())) {
      this.removeNpc(id);
    }
  }

  public *inRadius(center: THREE.Vector3, radius: number): Iterable<NpcEntity> {
    const distanceSq = radius * radius;
    for (const npc of this.npcs.values()) if (npc.pos.distanceToSquared(center) <= distanceSq) yield npc;
  }

  public reactToHazard(origin: THREE.Vector3, radius: number): void {
    if (!this.reactiveToHazards) return;
    for (const npc of this.inRadius(origin, radius)) {
      if (npc.hp <= 0 || npc.role === 'target' || npc.role === 'hostile' || npc.baseBehavior === 'pursue') continue;
      const nearby = npc.pos.distanceToSquared(origin) < (radius * .68) ** 2;
      if (!nearby && npc.behavior === 'flee') continue;
      npc.fleeFrom.copy(origin);
      npc.fleeTimer = Math.max(npc.fleeTimer, nearby ? 4.1 : 2.6);
      npc.behavior = nearby ? 'flee' : 'investigate';
    }
  }

  public setAllBehavior(behavior: NpcBehavior, target?: THREE.Vector3): void {
    this.defaultBehavior = behavior;
    for (const npc of this.npcs.values()) {
      if (npc.hp <= 0) continue;
      npc.behavior = behavior;
      npc.baseBehavior = behavior;
      npc.fleeTimer = 0;
      if (behavior === 'move_to' && target) {
        npc.moveTarget = target.clone();
      } else if (behavior === 'wander') {
        npc.moveTarget = this.pickWanderPoint(npc.pos);
        npc.wanderTimer = 1 + Math.random() * 2;
      } else {
        npc.moveTarget = null;
      }
    }
  }

  public triggerFleeTest(origin: THREE.Vector3): void {
    for (const npc of this.npcs.values()) {
      if (npc.hp <= 0) continue;
      npc.fleeFrom.copy(origin);
      npc.fleeTimer = 4.0;
      npc.behavior = 'flee';
    }
  }

  public reviveAll(): number {
    let count = 0;
    for (const npc of this.npcs.values()) {
      if (npc.hp < npc.maxHp) {
        npc.hp = npc.maxHp;
        npc.death = undefined;
        npc.status = 'active';
        npc.staggerTimer = 0;
        npc.fleeTimer = 0;
        npc.behavior = npc.baseBehavior;
        npc.vel.set(0, Math.max(0, npc.vel.y), 0);
        count++;
      }
    }
    return count;
  }

  public healInRadius(center: THREE.Vector3, radius: number): number {
    let revived = 0;
    const rSq = radius * radius;
    for (const npc of this.npcs.values()) {
      if (npc.pos.distanceToSquared(center) > rSq) continue;
      if (this.mendNpc(npc)) revived++;
    }
    return revived;
  }

  public mendNpc(npc: NpcEntity): boolean {
    if (this.npcs.get(npc.id) !== npc || npc.hp >= npc.maxHp) return false;
    npc.hp = npc.maxHp;
    npc.death = undefined;
    npc.status = 'active';
    npc.staggerTimer = 0;
    npc.fleeTimer = 0;
    npc.behavior = npc.baseBehavior;
    return true;
  }

  public setNpcScale(id: number, scale: number): boolean {
    const npc = this.npcs.get(id);
    if (!npc || npc.frozen || npc.physicsDriven) return false;
    const next = THREE.MathUtils.clamp(scale, 0.25, 3.5);
    if (Math.abs(next - npc.scale) < 1e-4) return true;
    const oldBottom = npc.pos.y - (BASE_CAPSULE_HALF_H + BASE_CAPSULE_R) * npc.scale;
    const r = BASE_CAPSULE_R * next;
    const hh = BASE_CAPSULE_HALF_H * next;
    const position = { x: npc.pos.x, y: oldBottom + hh + r + .025, z: npc.pos.z };
    if (this.physics.world.intersectionWithShape(position, { x: 0, y: 0, z: 0, w: 1 },
      new RAPIER.Capsule(hh, r), RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, npc.collider)) return false;
    npc.scale = next;
    npc.generation++;
    npc.character.root.scale.setScalar(next);
    npc.collider.setHalfHeight(hh);
    npc.collider.setRadius(r);
    npc.controller.setOffset(0.02 * Math.max(0.5, Math.min(1.8, next)));
    npc.controller.enableAutostep(0.32 * next, 0.25 * next, true);
    npc.controller.enableSnapToGround(0.28 * next);
    npc.pos.y = position.y;
    npc.body.setTranslation(npc.pos, true);
    npc.body.setNextKinematicTranslation(npc.pos);
    this.physics.refreshSceneQueries();
    return true;
  }

  public relocateNpc(id: number, targetCenter: THREE.Vector3, newVelocity?: THREE.Vector3): boolean {
    const npc = this.npcs.get(id);
    if (!npc || npc.frozen) return false;
    npc.pos.copy(targetCenter);
    npc.prevPos.copy(targetCenter);
    if (newVelocity) npc.vel.copy(newVelocity);
    npc.body.setTranslation(npc.pos, true);
    if (npc.physicsDriven) npc.body.setLinvel(npc.vel, true);
    else npc.body.setNextKinematicTranslation(npc.pos);
    const footOffset = (BASE_CAPSULE_HALF_H + BASE_CAPSULE_R) * npc.scale;
    npc.character.root.position.set(npc.pos.x, npc.pos.y - footOffset, npc.pos.z);
    this.physics.refreshSceneQueries();
    return true;
  }

  public applyDirectHit(npc: NpcEntity, impulse: THREE.Vector3, damage: number, hazardOrigin?: THREE.Vector3,
    source?: DamageSource): void {
    if (npc.frozen) return;
    const massScale = 1 / Math.max(0.45, Math.pow(npc.scale, 1.4));
    if (npc.physicsDriven) npc.vel.copy(npc.body.linvel());
    npc.vel.addScaledVector(impulse, massScale).clampLength(0, 43);
    if (impulse.y > .4) npc.grounded = false;
    const wasAlive = npc.hp > 0;
    if (!this.invulnerable) npc.hp = Math.max(0, npc.hp - damage * massScale);
    if (npc.hp <= 0) {
      if (wasAlive) {
        npc.status = this.lethal ? 'dead' : 'downed';
        if (npc.status === 'dead') npc.death = source ? { ...source } : { kind: 'environment' };
      }
    } else if (damage > 4 || impulse.length() > 3.5) {
      npc.status = 'staggered';
      npc.staggerTimer = Math.max(npc.staggerTimer, impulse.length() > 7 ? 1.15 : .46);
      if (this.reactiveToHazards && hazardOrigin && npc.role !== 'hostile' && npc.role !== 'target') {
        npc.fleeFrom.copy(hazardOrigin);
        npc.fleeTimer = 3.8;
        npc.behavior = 'flee';
      }
    }
    if (npc.hp <= 0 || impulse.lengthSq() > 7 ** 2) {
      this.beginPhysics(npc);
      const torque = new THREE.Vector3(-impulse.z, 0, impulse.x).multiplyScalar(npc.body.mass() * .07);
      npc.body.applyTorqueImpulse(torque, true);
    }
    if (npc.physicsDriven && (wasAlive || impulse.lengthSq() > 0)) npc.body.setLinvel(npc.vel, true);
  }

  private beginPhysics(npc: NpcEntity): void {
    if (npc.physicsDriven) return;
    npc.physicsDriven = true;
    npc.body.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
    npc.body.setLinearDamping(.24);
    npc.body.setAngularDamping(1.35);
    npc.body.enableCcd(true);
    npc.body.setLinvel(npc.vel, true);
  }

  private tryStand(npc: NpcEntity): void {
    const height = (BASE_CAPSULE_HALF_H + BASE_CAPSULE_R) * npc.scale;
    const ground = this.sampleGroundY(npc.pos.x, npc.pos.z, npc.pos.y + .78, 2.0);
    if (Math.abs(npc.pos.y - ground) > height + .7) return;
    const center = { x: npc.pos.x, y: ground + height + .03, z: npc.pos.z };
    const upright = new THREE.Quaternion();
    if (this.physics.world.intersectionWithShape(center, upright, npc.collider.shape,
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, npc.collider)) return;
    npc.physicsDriven = false;
    npc.status = 'active';
    npc.grounded = true;
    npc.vel.set(0, 0, 0);
    npc.body.enableCcd(false);
    npc.body.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true);
    npc.body.setRotation(upright, true);
    npc.body.setNextKinematicRotation(upright);
    npc.pos.copy(center);
    npc.body.setTranslation(center, true);
    npc.body.setNextKinematicTranslation(center);
  }

  public steer(id: number, target: THREE.Vector3, dt: number): boolean {
    const npc = this.npcs.get(id);
    if (!npc || npc.frozen || dt <= 0) return false;
    this.beginPhysics(npc);
    npc.carried = true;
    const velocity = new THREE.Vector3().copy(npc.body.linvel());
    const pull = new THREE.Vector3().subVectors(target, npc.body.translation()).multiplyScalar(11)
      .addScaledVector(velocity, -3.8).add(new THREE.Vector3(0, 9.81, 0)).clampLength(0, 42);
    npc.body.applyImpulse(pull.multiplyScalar(npc.body.mass() * dt), true);
    return true;
  }

  public release(id: number, velocity?: THREE.Vector3): void {
    const npc = this.npcs.get(id);
    if (!npc || !npc.carried) return;
    npc.carried = false;
    if (npc.hp > 0) {
      npc.status = 'staggered';
      npc.staggerTimer = .8;
    }
    if (velocity && !npc.frozen) npc.body.setLinvel(velocity, true);
  }

  public setFrozen(npc: NpcEntity, frozen: boolean): void {
    if (npc.frozen === frozen) return;
    npc.frozen = frozen;
    if (frozen) {
      npc.carried = false;
      if (npc.physicsDriven) npc.vel.copy(npc.body.linvel());
      npc.spinBeforeFreeze = npc.body.angvel();
      npc.body.setBodyType(RAPIER.RigidBodyType.Fixed, true);
    } else {
      npc.body.setBodyType(npc.physicsDriven ? RAPIER.RigidBodyType.Dynamic : RAPIER.RigidBodyType.KinematicPositionBased, true);
      if (npc.physicsDriven) {
        npc.body.setLinvel(npc.vel, true);
        npc.body.setAngvel(npc.spinBeforeFreeze, true);
      }
    }
    this.physics.refreshSceneQueries();
  }

  public capture(): ActorState[] {
    return [...this.npcs.values()].map((npc) => ({
      id: npc.id, generation: npc.generation, archetype: npc.archetype, label: npc.label, role: npc.role,
      resident: npc.resident, scale: npc.scale, pos: new THREE.Vector3().copy(npc.body.translation()),
      rotation: new THREE.Quaternion().copy(npc.body.rotation()),
      vel: npc.physicsDriven && !npc.frozen ? new THREE.Vector3().copy(npc.body.linvel()) : npc.vel.clone(),
      spin: npc.frozen ? { ...npc.spinBeforeFreeze } : npc.body.angvel(), home: npc.home.clone(),
      moveTarget: npc.moveTarget?.clone() ?? null, fleeFrom: npc.fleeFrom.clone(), behavior: npc.behavior,
      baseBehavior: npc.baseBehavior, status: npc.status, hp: npc.hp, maxHp: npc.maxHp, yaw: npc.yaw,
      grounded: npc.grounded, frozen: npc.frozen, physicsDriven: npc.physicsDriven, wanderTimer: npc.wanderTimer,
      fleeTimer: npc.fleeTimer, staggerTimer: npc.staggerTimer, strikeAge: npc.strikeAge,
      portalTrack: { ...npc.portalTrack },
      faction: npc.faction, stats: { ...npc.stats }, pool: { ...npc.pool }, technique: npc.technique,
      stamina: npc.stamina, staminaReadyAt: npc.staminaReadyAt,
      difficulty: npc.difficulty, death: npc.death && { ...npc.death },
    }));
  }

  public restore(states: readonly ActorState[]): void {
    const ids = new Set(states.map(({ id }) => id));
    for (const id of this.npcs.keys()) if (!ids.has(id)) this.removeNpc(id);
    for (const state of states) {
      let npc = this.npcs.get(state.id);
      if (npc && npc.scale !== state.scale) {
        this.removeNpc(npc.id);
        npc = undefined;
      }
      npc ??= this.spawnNpc({ ...state, position: state.pos, allowOccupied: true, ignoreCap: true }) ?? undefined;
      if (!npc) continue;
      npc.generation = state.generation;
      npc.pos.copy(state.pos);
      npc.prevPos.copy(state.pos);
      npc.vel.copy(state.vel);
      npc.home.copy(state.home);
      npc.fleeFrom.copy(state.fleeFrom);
      npc.moveTarget = state.moveTarget?.clone() ?? null;
      npc.yaw = state.yaw;
      npc.hp = state.hp;
      npc.maxHp = state.maxHp;
      npc.status = state.status;
      npc.faction = state.faction;
      npc.stats = { ...state.stats };
      npc.pool = { ...state.pool };
      npc.stamina = state.stamina;
      npc.staminaReadyAt = state.staminaReadyAt;
      npc.technique = state.technique;
      npc.difficulty = state.difficulty;
      npc.death = state.death && { ...state.death };
      npc.target = undefined;
      npc.decisionIn = 0;
      npc.animationElapsed = 0;
      npc.behavior = state.behavior;
      npc.baseBehavior = state.baseBehavior;
      npc.grounded = state.grounded;
      npc.frozen = state.frozen;
      npc.carried = false;
      npc.wanderTimer = state.wanderTimer;
      npc.fleeTimer = state.fleeTimer;
      npc.staggerTimer = state.staggerTimer;
      npc.strikeAge = state.strikeAge;
      npc.thinkElapsed = 0;
      npc.portalTrack = { ...state.portalTrack };
      npc.spinBeforeFreeze = { ...state.spin };
      if (state.physicsDriven) this.beginPhysics(npc);
      npc.physicsDriven = state.physicsDriven;
      npc.body.setBodyType(state.frozen ? RAPIER.RigidBodyType.Fixed :
        state.physicsDriven ? RAPIER.RigidBodyType.Dynamic : RAPIER.RigidBodyType.KinematicPositionBased, true);
      npc.body.setTranslation(state.pos, true);
      npc.body.setRotation(state.rotation, true);
      if (state.physicsDriven && !state.frozen) {
        npc.body.setLinvel(state.vel, true);
        npc.body.setAngvel(state.spin, true);
      } else if (!state.frozen) {
        npc.body.setNextKinematicTranslation(state.pos);
        npc.body.setNextKinematicRotation(state.rotation);
      }
      this.syncActorVisual(npc);
    }
    this.physics.refreshSceneQueries();
  }

  private syncActorVisual(npc: NpcEntity): void {
    const rotation = new THREE.Quaternion().copy(npc.body.rotation());
    npc.character.root.quaternion.copy(rotation).multiply(new THREE.Quaternion()
      .setFromAxisAngle(new THREE.Vector3(0, 1, 0), npc.yaw));
    npc.character.root.position.set(0, -(BASE_CAPSULE_HALF_H + BASE_CAPSULE_R) * npc.scale, 0)
      .applyQuaternion(rotation).add(npc.pos);
  }

  public update(worldDt: number, playerPos: THREE.Vector3, timeStopped: boolean, portals?: PortalsController): void {
    if (this.npcs.size === 0 || timeStopped || worldDt <= 1e-6) return;
    this.clock += worldDt;

    const edge = CONFIG.world.halfSize - 8;
    for (const npc of this.npcs.values()) {
      if (npc.frozen) continue;
      const distanceSquared = npc.pos.distanceToSquared(playerPos);
      const far = distanceSquared > 95 ** 2;
      if (npc.physicsDriven && npc.hp <= 0 && npc.body.isSleeping()) continue;
      if (far && npc.grounded && !npc.physicsDriven && npc.status === 'active' && npc.behavior !== 'pursue') {
        npc.thinkElapsed += worldDt;
        if (npc.thinkElapsed < .092 + (npc.id % 4) * .006) continue;
      } else npc.thinkElapsed += worldDt;
      const dt = Math.min(npc.thinkElapsed, .12);
      npc.thinkElapsed = 0;
      npc.prevPos.copy(npc.pos);
      npc.strikeAge += dt;
      if (npc.hp > 0) {
        recoverEnergy(npc.pool, npc.stats, this.clock, dt);
        npc.hp = Math.min(npc.maxHp, npc.hp + npc.stats.healthRegen * dt);
        if (this.clock >= npc.staminaReadyAt) {
          npc.stamina = Math.min(npc.stats.maxStamina, npc.stamina + npc.stats.staminaRegen * dt);
        }
      }

      if (npc.physicsDriven) {
        npc.pos.copy(npc.body.translation());
        npc.vel.copy(npc.body.linvel());
        if (this.tryPortal(npc, portals)) {
          npc.body.setTranslation(npc.pos, true);
          npc.body.setLinvel(npc.vel, true);
        }
        if (npc.hp > 0 && !npc.carried) {
          npc.staggerTimer -= dt;
          if (npc.staggerTimer <= 0 && npc.vel.lengthSq() < 3) this.tryStand(npc);
        }
        if (npc.physicsDriven) {
          this.syncActorVisual(npc);
          continue;
        }
      }

      if (npc.status === 'staggered') {
        npc.staggerTimer -= dt;
        if (npc.staggerTimer <= 0 && npc.grounded) {
          npc.status = 'active';
        }
      }

      if (npc.fleeTimer > 0 && npc.status === 'active') {
        npc.fleeTimer -= dt;
        if (npc.fleeTimer <= 0) {
          npc.behavior = npc.baseBehavior;
        }
      }

      // Compute desired horizontal AI movement
      this.desiredMove.set(0, 0, 0);
      let desiredYaw = npc.yaw;
      const walkSpeed = 2.65 * Math.pow(npc.scale, 0.55) * npc.stats.movement;
      const runSpeed = 5.4 * Math.pow(npc.scale, 0.55) * npc.stats.movement;

      if (npc.status === 'active') {
        switch (npc.behavior) {
          case 'idle': {
            const toP = this.tmpVec.subVectors(playerPos, npc.pos);
            toP.y = 0;
            if (toP.lengthSq() > 0.25 && toP.lengthSq() < 144) {
              desiredYaw = Math.atan2(toP.x, toP.z);
            }
            break;
          }
          case 'stand':
            break;
          case 'investigate': {
            const toward = this.tmpVec.subVectors(npc.fleeFrom, npc.pos);
            toward.y = 0;
            const distance = toward.length();
            if (distance > .1) desiredYaw = Math.atan2(toward.x, toward.z);
            if (distance > 9) this.desiredMove.copy(toward).multiplyScalar(walkSpeed * .65 / distance);
            break;
          }
          case 'pursue': {
            if (!this.aggression) break;
            npc.decisionIn -= dt;
            if (this.selectTarget && npc.decisionIn <= 0) {
              npc.target = this.selectTarget(npc)?.key;
              npc.decisionIn = .28 / npc.difficulty + (npc.id % 5) * .021;
            }
            const target = npc.target && this.resolveTarget?.(npc.target);
            if (this.selectTarget && (!target || target.hp <= 0)) break;
            const goal = target ? target.pos : playerPos;
            if (Math.abs(goal.y - npc.pos.y) > 2.4) break;
            const toPlayer = this.tmpVec.subVectors(goal, npc.pos);
            toPlayer.y = 0;
            const distance = toPlayer.length();
            if (distance > 24 || distance < .02) break;
            toPlayer.divideScalar(distance);
            desiredYaw = Math.atan2(toPlayer.x, toPlayer.z);
            if (target && npc.technique === 'dismantle' && distance > 3.5 && distance < 23 &&
              npc.strikeAge > 1.6 / npc.difficulty && this.onAttack?.(npc, target, true)) {
              npc.strikeAge = 0;
            } else if (distance > 1.55 * npc.scale) {
              this.desiredMove.copy(toPlayer).multiplyScalar(runSpeed * .83);
            } else if (npc.stamina >= 12 && npc.strikeAge > 1.12 / npc.difficulty &&
              !this.hasObstacleAhead(npc, toPlayer, true, distance - .58)) {
              npc.strikeAge = 0;
              npc.stamina -= 12;
              npc.staminaReadyAt = this.clock + .6;
              if (target) this.onAttack?.(npc, target, false);
              else this.onPlayerStruck?.(toPlayer.clone().multiplyScalar(6).add(new THREE.Vector3(0, 1.3, 0)), npc.pos);
            }
            break;
          }
          case 'follow': {
            const toP = this.tmpVec.subVectors(playerPos, npc.pos);
            toP.y = 0;
            const d = toP.length();
            if (d > 0.01) desiredYaw = Math.atan2(toP.x, toP.z);
            if (d > 3.2 * Math.max(1, npc.scale)) {
              toP.divideScalar(d);
              const spd = d > 9.5 ? runSpeed : walkSpeed;
              this.desiredMove.copy(toP).multiplyScalar(spd);
            }
            break;
          }
          case 'move_to': {
            if (npc.moveTarget) {
              const toT = this.tmpVec.subVectors(npc.moveTarget, npc.pos);
              toT.y = 0;
              const d = toT.length();
              if (d < 1.1) {
                npc.moveTarget = null;
                npc.behavior = 'stand';
              } else {
                toT.divideScalar(d);
                desiredYaw = Math.atan2(toT.x, toT.z);
                this.desiredMove.copy(toT).multiplyScalar(d > 6 ? runSpeed : walkSpeed);
              }
            }
            break;
          }
          case 'flee': {
            const away = this.tmpVec.subVectors(npc.pos, npc.fleeFrom);
            away.y = 0;
            const d = away.length();
            if (d < 0.05) away.set(Math.sin(npc.id), 0, Math.cos(npc.id));
            else away.normalize();
            desiredYaw = Math.atan2(away.x, away.z);
            this.desiredMove.copy(away).multiplyScalar(runSpeed * 1.12);
            break;
          }
          case 'wander': {
            npc.wanderTimer -= dt;
            if (npc.wanderTimer <= 0) {
              npc.moveTarget = this.pickWanderPoint(npc.pos.distanceToSquared(npc.home) > 23 ** 2 ? npc.home : npc.pos);
              npc.wanderTimer = 3.5 + Math.random() * 4.5;
            }
            if (npc.moveTarget) {
              const toT = this.tmpVec.subVectors(npc.moveTarget, npc.pos);
              toT.y = 0;
              const d = toT.length();
              if (d < 1.15) {
                npc.moveTarget = null;
                npc.wanderTimer = 1.0 + Math.random() * 2.0;
              } else {
                toT.divideScalar(d);
                desiredYaw = Math.atan2(toT.x, toT.z);
                this.desiredMove.copy(toT).multiplyScalar(walkSpeed);
              }
            }
            break;
          }
        }
      }
      if (this.desiredMove.lengthSq() > .04) {
        const direction = this.tmpDir.copy(this.desiredMove).normalize();
        if (this.hasObstacleAhead(npc, direction)) {
          const left = direction.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI * .46);
          const right = direction.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), -Math.PI * .46);
          const detour = !this.hasObstacleAhead(npc, left) ? left : !this.hasObstacleAhead(npc, right) ? right : null;
          if (detour) {
            this.desiredMove.copy(detour.multiplyScalar(walkSpeed));
            desiredYaw = Math.atan2(detour.x, detour.z);
          } else {
            this.desiredMove.set(0, 0, 0);
            if (npc.behavior === 'wander') npc.wanderTimer = Math.min(npc.wanderTimer, .3);
          }
        }
      }

      // Blend horizontal velocity smoothly for grounded AI vs airborne/knockback
      if (npc.status === 'active' && npc.grounded) {
        npc.vel.x = THREE.MathUtils.damp(npc.vel.x, this.desiredMove.x, 10, dt);
        npc.vel.z = THREE.MathUtils.damp(npc.vel.z, this.desiredMove.z, 10, dt);
      } else {
        const drag = npc.grounded ? 7.5 : 0.4;
        npc.vel.x = THREE.MathUtils.damp(npc.vel.x, 0, drag, dt);
        npc.vel.z = THREE.MathUtils.damp(npc.vel.z, 0, drag, dt);
      }

      if (npc.grounded && npc.vel.y < 0) npc.vel.y = -1.8;
      else npc.vel.y += GRAVITY * dt;

      const deltaPos = this.tmpVec.copy(npc.vel).multiplyScalar(dt);
      if (portals?.hasLinkedPair()) {
        npc.pos.add(deltaPos);
        if (this.tryPortal(npc, portals)) {
          npc.grounded = false;
          npc.body.setTranslation(npc.pos, true);
          npc.body.setNextKinematicTranslation(npc.pos);
          this.syncActorVisual(npc);
          continue;
        }
        npc.pos.copy(npc.prevPos);
      }
      npc.controller.computeColliderMovement(
        npc.collider,
        deltaPos,
        RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
        undefined,
        (col) => col.handle !== npc.collider.handle
      );
      const corrected = npc.controller.computedMovement();
      const landedHard = !npc.grounded && npc.controller.computedGrounded() && npc.vel.y < -14;
      npc.pos.x = THREE.MathUtils.clamp(npc.pos.x + corrected.x, -edge, edge);
      npc.pos.z = THREE.MathUtils.clamp(npc.pos.z + corrected.z, -edge, edge);
      npc.pos.y += corrected.y;
      npc.grounded = npc.controller.computedGrounded();
      if (npc.grounded && npc.vel.y < 0) npc.vel.y = 0;

      // Sync kinematic body & check linked Portals traversal
      npc.body.setTranslation(npc.pos, true);
      npc.body.setNextKinematicTranslation(npc.pos);
      if (landedHard) {
        const speed = -deltaPos.y / dt;
        this.applyDirectHit(npc, this.tmpDir.set(0, 0, 0), Math.min(115, (speed - 13) * 4), npc.pos, { kind: 'falling' });
        if (npc.physicsDriven) { this.syncActorVisual(npc); continue; }
      }


      // Smooth facing yaw & collapse tilt
      let dyaw = desiredYaw - npc.yaw;
      while (dyaw > Math.PI) dyaw -= Math.PI * 2;
      while (dyaw < -Math.PI) dyaw += Math.PI * 2;
      if (npc.status === 'active') {
        npc.yaw += dyaw * Math.min(1, 9 * dt);
      }
      const targetTilt = npc.status === 'downed' ? Math.PI * 0.48 : 0;
      npc.fallTilt = THREE.MathUtils.damp(npc.fallTilt, targetTilt, npc.status === 'downed' ? 8 : 6, dt);

      const footOffset = (BASE_CAPSULE_HALF_H + BASE_CAPSULE_R) * npc.scale;
      npc.character.root.position.set(
        npc.pos.x,
        npc.pos.y - footOffset + (npc.status === 'downed' ? 0.25 * npc.scale : 0),
        npc.pos.z
      );
      npc.character.root.rotation.set(npc.fallTilt, npc.yaw, 0, 'YXZ');

      const horizSpeed = Math.hypot(npc.vel.x, npc.vel.z);
      const animSpeed = npc.status === 'downed' ? 0 : horizSpeed / Math.max(0.35, npc.scale);
      npc.animationElapsed += dt;
      if (distanceSquared > 36 ** 2 && npc.animationElapsed < .053) continue;
      const animationDt = npc.animationElapsed;
      npc.animationElapsed = 0;
      npc.character.update(animationDt, {
        horizSpeed: animSpeed,
        maxRunSpeed: 5.8,
        grounded: npc.grounded,
        verticalVel: npc.vel.y,
        inFocus: false,
        castTriggerAge: npc.strikeAge,
        aimPitch: 0,
        castAngleRad: 0,
        lockedFacing: false,
      });
    }
  }

  private tryPortal(npc: NpcEntity, portals?: PortalsController): boolean {
    if (!portals?.hasLinkedPair()) return false;
    this.portalNextVel.copy(npc.vel);
    this.portalNextForward.set(Math.sin(npc.yaw), 0, Math.cos(npc.yaw));
    if (!portals.tryRelocateExternalActor(npc.prevPos, npc.pos, this.portalNextVel, this.portalNextForward,
      BASE_CAPSULE_R * npc.scale, npc.portalTrack, { halfHeight: BASE_CAPSULE_HALF_H * npc.scale, collider: npc.collider })) return false;
    npc.vel.copy(this.portalNextVel);
    npc.yaw = Math.atan2(this.portalNextForward.x, this.portalNextForward.z);
    return true;
  }

  private hasObstacleAhead(npc: NpcEntity, dir: THREE.Vector3, solidOnly = false, distance = 1.25 * npc.scale): boolean {
    return walkBlocked(this.physics, npc, dir, distance,
      solidOnly ? (collider) => !this.colliderToNpc.has(collider.handle) : undefined);
  }

  private sampleGroundY(x: number, z: number, fromY: number, range = 40): number {
    const hit = this.physics.world.castRay(
      new RAPIER.Ray({ x, y: fromY, z }, { x: 0, y: -1, z: 0 }),
      range,
      true,
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
      undefined,
      undefined,
      undefined,
      (col) => !this.colliderToNpc.has(col.handle)
    );
    return hit ? fromY - hit.timeOfImpact : getTerrainHeight(x, z);
  }

  private pickWanderPoint(near: THREE.Vector3): THREE.Vector3 {
    return localWaypoint(near, (x, z, y) => this.sampleGroundY(x, z, y));
  }
}
