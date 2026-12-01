import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Arena } from './arena';
import type { FireGrid } from './fireBending';
import type { LineageRecord } from './lineage';
import type { MaterialStateRegistry } from './materialState';
import type { PhysicalCarrySystem } from './physicalCarry';
import type { PhysicsRegistry, SliceableEntity } from './physics';
import type { PlayerController } from './player';
import { aimAtWorld, AssemblyGhosts, findPoseObstruction, poseBlocked } from './restorationGeometry';
import { getTerrainHeight, isInWaterZone } from './terrain';
import type { WaterFlowSystem } from './waterFlow';
import { cloneAssemblyPositions, type VisualAssembly } from './meshSlicer';
import { CONFIG, type TimeSettings } from './config';
import type { NpcSystem } from './npcSystem';
import type { ConsciousnessNetwork } from './shadowClones';
import type { PortalsController } from './portals';

type BodyState = ReturnType<typeof captureBody>;
type Damage = SliceableEntity['impactDamage'];

function captureBody(body: RAPIER.RigidBody) {
  return {
    type: body.bodyType(), velocity: body.linvel(), spin: body.angvel(),
    force: body.userForce(), torque: body.userTorque(), sleeping: body.isSleeping(),
    gravity: body.gravityScale(), ccd: body.isCcdEnabled(),
    linearDamping: body.linearDamping(), angularDamping: body.angularDamping(),
  };
}

function restoreBody(body: RAPIER.RigidBody, state: BodyState): void {
  if (body.bodyType() !== state.type) body.setBodyType(state.type, true);
  body.setGravityScale(state.gravity, false);
  body.enableCcd(state.ccd);
  body.setLinearDamping(state.linearDamping);
  body.setAngularDamping(state.angularDamping);
  if (state.type !== RAPIER.RigidBodyType.Dynamic) return;
  body.wakeUp();
  body.setLinvel(state.velocity, false);
  body.setAngvel(state.spin, false);
  body.resetForces(false);
  body.resetTorques(false);
  body.addForce(state.force, false);
  body.addTorque(state.torque, false);
  if (state.sleeping) body.sleep();
}

function copyDamage(damage: Damage): Damage {
  return damage?.map(({ center, amount }) => ({ center: center.clone(), amount }));
}

interface EntityTemplate {
  entity: Pick<SliceableEntity, 'id' | 'generation' | 'assembly' | 'kind' | 'label' | 'isFixed' |
    'isFragment' | 'supportNodeId' | 'placementId' | 'regionId' | 'environmentMaterial' | 'baseMinY'>;
  colliders: RAPIER.ColliderDesc[];
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
}

interface MovingEntity {
  id: number;
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  body: BodyState;
  impactDepth: number;
  impactTick: number;
  frozen?: BodyState;
}

interface ScaledGeometry {
  assembly: VisualAssembly;
  colliders: RAPIER.ColliderDesc[];
  scaleState: NonNullable<SliceableEntity['scaleState']>;
  baseMinY: number;
  bytes: number;
}

interface Topology {
  version: number;
  entities: Map<number, EntityTemplate>;
  lineage: LineageRecord[];
  support: ReturnType<PhysicsRegistry['snapshotSupport']>;
  bytes: number;
}

interface Frame {
  seconds: number;
  tick: number;
  topology: Topology;
  moving: MovingEntity[];
  scaled: Map<number, ScaledGeometry>;
  damage: Map<number, Damage>;
  structure: Map<number, number>;
  terrain: number;
  water: ReturnType<WaterFlowSystem['exportSnapshot']>;
  fire: ReturnType<FireGrid['exportSnapshot']>;
  materials: ReturnType<MaterialStateRegistry['exportSnapshot']>;
  clock: ReturnType<Arena['environment']['snapshotClock']>;
  player: ReturnType<PlayerController['snapshotRelocationState']>;
  playerScale: number;
  controlledKey?: import('./actorInteractions').ActorKey;
  actors: ReturnType<NpcSystem['capture']>;
  network?: ReturnType<ConsciousnessNetwork['capture']>;
  session?: ReturnType<import('./combatRules').PlayerSession['capture']>;
  scenario?: ReturnType<import('./scenarios').ScenarioDirector['capture']>;
  npcClock: number;
  portals?: ReturnType<PortalsController['captureHistory']>;
  yaw: number;
  pitch: number;
  bytes: number;
}

const SAMPLE_INTERVAL = 0.1;

export class TimeManipulation {
  public actors?: NpcSystem;
  public network?: ConsciousnessNetwork;
  public session?: import('./combatRules').PlayerSession;
  public scenarios?: import('./scenarios').ScenarioDirector;
  public portals?: PortalsController;
  public onRestore?: () => void;
  public quietLocalEffects?: () => boolean;
  public stopped = false;
  public rewinding = false;
  public cooldown = 0;
  public message = '';
  public restoreDiagnostic = '';
  private frames: Frame[] = [];
  private checkpoint?: { frame: Frame; terrain: ReturnType<Arena['captureTerrainCheckpoint']> };
  private topology?: Topology;
  private readonly templates = new WeakMap<SliceableEntity, EntityTemplate>();
  private readonly scaleTemplates = new WeakMap<SliceableEntity, { live: VisualAssembly; saved: ScaledGeometry }>();
  private readonly frozen = new Map<number, BodyState>();
  private readonly freezeGhosts: AssemblyGhosts;
  private readonly rewindGhosts: AssemblyGhosts;
  private historySeconds = 0;
  private nextSample = 0;
  private cursorSeconds = 0;
  private shownFrame?: Frame;
  private wheelDelay = 0;
  private readonly localRings: { mesh: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>; radius: number; age: number;
    arriving: boolean }[];

  constructor(
    scene: THREE.Scene,
    private readonly physics: PhysicsRegistry,
    private readonly player: PlayerController,
    private readonly carry: PhysicalCarrySystem,
    private readonly arena: Arena,
    private readonly water: WaterFlowSystem,
    private readonly fire: FireGrid,
    private readonly materials: MaterialStateRegistry,
    private readonly settings: () => TimeSettings,
    private readonly cue: (kind: 'stop' | 'resume' | 'rewind') => void
  ) {
    this.freezeGhosts = new AssemblyGhosts(scene, 0xb6d9ed, 0.2);
    this.rewindGhosts = new AssemblyGhosts(scene, 0xe4dcc5, 0.38);
    const ring = new THREE.RingGeometry(.87, 1, 52);
    ring.rotateX(-Math.PI / 2);
    this.localRings = Array.from({ length: 2 }, (_, index) => {
      const mesh = new THREE.Mesh(ring, new THREE.MeshBasicMaterial({
        color: index ? 0xffd493 : 0xb6d9ed, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      }));
      mesh.visible = false;
      scene.add(mesh);
      return { mesh, radius: 1, age: 1, arriving: index === 1 };
    });
  }

  public get available(): number {
    return Math.max(0, this.historySeconds - (this.frames[0]?.seconds ?? this.historySeconds));
  }

  public get offset(): number {
    return Math.max(0, this.historySeconds - (this.shownFrame?.seconds ?? this.historySeconds));
  }

  public get frozenCount(): number {
    let count = this.frozen.size;
    for (const actor of this.physics.actors?.passiveActors() ?? this.actors?.npcs.values() ?? []) {
      if (actor.frozen) count++;
    }
    return count;
  }

  public toggleStop(): void {
    if (this.rewinding) return;
    if (this.stopped) {
      this.stopped = false;
      this.cooldown = this.settings().cooldown;
      this.physics.setTimeScale(1);
      this.physics.resetAccumulator();
      this.cue('resume');
    } else if (this.cooldown === 0) {
      this.stopped = true;
      this.physics.alignWorldInterpolation();
      this.physics.setTimeScale(0);
      this.physics.resetAccumulator();
      this.cue('stop');
    }
    this.message = '';
  }

  public toggleFreeze(): void {
    if (this.rewinding || this.carry.isHolding()) return;
    const hit = aimAtWorld(this.physics, this.player, 45).hit;
    const entity = this.physics.getEntityByCollider(hit?.collider);
    const actor = hit && this.physics.actors?.fromCollider(hit.collider);
    if (actor) {
      if (!actor.frozen && this.frozenCount >= this.settings().freezeLimit) {
        this.message = 'Too many objects frozen';
        return;
      }
      this.physics.actors?.setFrozen(actor, !actor.frozen);
      this.message = '';
      return;
    }
    if (!entity || entity.isFixed || (!entity.body.isDynamic() && !entity.temporallyFrozen)) {
      this.message = 'Aim at an actor, loose object or fragment';
      return;
    }
    if (this.frozen.has(entity.id)) {
      this.thaw(entity);
    } else if (this.frozenCount >= this.settings().freezeLimit) {
      this.message = 'Too many objects frozen';
    } else {
      this.frozen.set(entity.id, captureBody(entity.body));
      entity.temporallyFrozen = true;
      entity.body.setBodyType(RAPIER.RigidBodyType.Fixed, true);
      entity.currPos.copy(entity.body.translation());
      entity.currQuat.copy(entity.body.rotation());
      this.physics.syncEntityInterpolation(entity);
      this.physics.refreshSceneQueries();
      this.message = '';
    }
  }

  private thaw(entity: SliceableEntity): void {
    const state = this.frozen.get(entity.id);
    if (!state) return;
    if (this.isThawBlocked(entity)) {
      this.message = 'Clear the obstruction before unfreezing';
      return;
    }
    restoreBody(entity.body, state);
    entity.temporallyFrozen = false;
    this.frozen.delete(entity.id);
    this.physics.refreshSceneQueries();
    this.message = '';
  }

  public cancelOrThaw(): void {
    if (this.rewinding) this.cancelPreview();
    else {
      for (const id of this.frozen.keys()) {
        const entity = this.physics.entities.get(id);
        if (entity) this.thaw(entity);
      }
      this.thawActors();
      if (this.frozen.size) this.message = 'Clear obstructions before unfreezing the remaining objects';
    }
  }

  private thawActors(): void {
    const registry = this.physics.actors;
    if (registry) {
      for (const actor of registry.passiveActors()) if (actor.frozen) registry.setFrozen(actor, false);
    } else if (this.actors) {
      for (const actor of this.actors.npcs.values()) if (actor.frozen) this.actors.setFrozen(actor, false);
    }
  }

  public leaveMode(): void {
    this.cancelPreview();
    this.cancelOrThaw();
    this.stopped = false;
    this.cooldown = 0;
    this.message = '';
    this.physics.setTimeScale(1);
    this.physics.resetAccumulator();
    for (const ring of this.localRings) { ring.age = 1; ring.mesh.visible = false; }
  }

  public canExitSafely(): boolean {
    for (const id of this.frozen.keys()) {
      const entity = this.physics.entities.get(id);
      if (entity && this.isThawBlocked(entity)) return false;
    }
    return true;
  }

  private isThawBlocked(entity: SliceableEntity): boolean {
    return poseBlocked(this.physics, this.physics.describeColliders(entity), entity.currPos, entity.currQuat,
      new Set([entity.id]), 0.09);
  }

  public beginPreview(): void {
    if (this.stopped || this.carry.isHolding() || this.frames.length < 2) {
      this.message = this.stopped ? 'Resume time before rewinding' : this.carry.isHolding()
        ? 'Release the held object before rewinding' : 'Nothing to rewind yet';
      return;
    }
    this.message = '';
    this.rewinding = true;
    this.physics.setTimeScale(0);
    this.cursorSeconds = this.historySeconds;
    this.wheelDelay = 0;
    this.selectPreview();
    this.cue('rewind');
  }

  public scrub(delta: number): void {
    if (!this.rewinding) return;
    this.cursorSeconds += delta * 0.5;
    this.wheelDelay = 0.75;
    this.selectPreview();
  }

  private selectPreview(): void {
    if (!this.frames.length) return;
    this.cursorSeconds = THREE.MathUtils.clamp(this.cursorSeconds, this.frames[0].seconds,
      this.frames[this.frames.length - 1].seconds);
    let index = this.frames.length - 1;
    while (index > 0 && this.frames[index].seconds > this.cursorSeconds) index--;
    const frame = this.frames[index];
    if (frame === this.shownFrame) return;
    this.shownFrame = frame;
    const ghosts: { id: number; assembly: VisualAssembly; pos: THREE.Vector3; quat: THREE.Quaternion }[] = [];
    for (const state of frame.moving) {
      const live = this.physics.entities.get(state.id);
      const template = frame.topology.entities.get(state.id)!;
      const scaled = frame.scaled.get(state.id);
      if (!live || live.currPos.distanceToSquared(state.pos) > 0.01 || live.currQuat.angleTo(state.quat) > 0.15 ||
          (live.scaleState?.scale ?? 1) !== (scaled?.scaleState.scale ?? 1) ||
          live.generation !== template.entity.generation) {
        ghosts.push({ ...state, assembly: scaled?.assembly ?? template.entity.assembly });
      }
      if (ghosts.length >= 64) break;
    }
    for (const [id, item] of frame.topology.entities) {
      if (ghosts.length >= 64) break;
      const live = this.physics.entities.get(id);
      if (item.entity.isFixed && (!live || live.currPos.distanceToSquared(item.pos) > .01 ||
        live.currQuat.angleTo(item.quat) > .15)) ghosts.push({
        id, assembly: item.entity.assembly, pos: item.pos, quat: item.quat,
      });
    }
    if (this.settings().rewindEffects) this.rewindGhosts.update(ghosts);
  }

  public cancelPreview(): void {
    if (!this.rewinding) return;
    this.rewinding = false;
    this.shownFrame = undefined;
    this.rewindGhosts.clear();
    this.physics.setTimeScale(1);
    this.message = '';
  }

  public commitPreview(): boolean {
    const frame = this.shownFrame;
    if (!this.rewinding || !frame) return false;
    this.cancelPreview();
    return this.restoreFrame(frame);
  }

  private canRewindLocally(): boolean {
    if (!this.stopped && !this.rewinding && !this.carry.isHolding() && this.player.phaseState === 'solid') return true;
    this.message = 'Resume time and empty your hands before a local rewind';
    return false;
  }

  public rewindPersonal(): boolean {
    if (!this.canRewindLocally()) return false;
    const playerCollider = this.player.getCollider();
    const limits = this.player.getCapsuleDimensions();
    const lower = this.historySeconds - Math.min(3.2, this.settings().historySeconds);
    const desired = this.historySeconds - 1.75;
    const capsule = [new RAPIER.ColliderDesc(playerCollider.shape)];
    const rotation = new THREE.Quaternion();
    this.physics.refreshSceneQueries();
    for (let index = this.frames.length - 1; index >= 0; index--) {
      const frame = this.frames[index];
      if (frame.seconds > desired) continue;
      if (frame.seconds < lower) break;
      if (frame.controlledKey !== this.network?.activeKey || frame.playerScale !== this.player.scale) continue;
      const { center, grounded, horizVel, verticalVel } = frame.player;
      const feetY = center.y - limits.centerYFromFloor;
      if (feetY < getTerrainHeight(center.x, center.z) - .045 ||
        (isInWaterZone(center.x, center.z) && feetY < CONFIG.world.waterLevel)) continue;
      if (findPoseObstruction(this.physics, capsule, center, rotation, new Set(), .018,
        (collider) => collider.handle !== playerCollider.handle)) continue;
      const ground = grounded ? this.physics.world.castRay(new RAPIER.Ray(
        { x: center.x, y: feetY + .1, z: center.z }, { x: 0, y: -1, z: 0 }), .23,
      true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, playerCollider) : null;
      const departure = this.player.getCenterPos();
      this.player.teleportPose(center, { supported: !!ground, surfaceNormal: new THREE.Vector3(0, 1, 0),
        preserveMomentum: true, overrideVelocity: horizVel.clone().setY(verticalVel) });
      if (frame.network && this.network && this.network.activeBodyHp > 0) {
        this.network.activeBodyHp = Math.max(this.network.activeBodyHp, Math.min(frame.network.activeHp, this.network.activeBodyMaxHp));
      }
      this.physics.refreshSceneQueries();
      this.player.syncCamera(0, 0, 1, 0);
      this.localRewindEffect(departure, center, 1);
      this.message = '';
      this.cue('rewind');
      return true;
    }
    this.message = 'No clear recent pose for this body';
    return false;
  }

  public rewindObject(): boolean {
    if (!this.canRewindLocally()) return false;
    const hit = aimAtWorld(this.physics, this.player, 32).hit;
    const entity = this.physics.getEntityByCollider(hit?.collider);
    if (!entity || entity.isFixed || entity.temporallyFrozen || !entity.body.isDynamic() ||
      this.physics.hasBodyJoints(entity.body) || entity.supportNodeId) {
      this.message = 'Aim at a loose, unfrozen object';
      return false;
    }
    const now = this.historySeconds;
    let frame: Frame | undefined;
    for (let index = this.frames.length - 1; index >= 0; index--) {
      const sample = this.frames[index];
      if (sample.seconds < now - 3.5) break;
      if (sample.seconds <= now - 1.5 && sample.topology.entities.get(entity.id)?.entity.generation === entity.generation) {
        frame = sample;
        break;
      }
    }
    const state = frame?.moving.find((entry) => entry.id === entity.id);
    if (!frame || !state || state.frozen || (frame.scaled.get(entity.id)?.scaleState.scale ?? 1) !== (entity.scaleState?.scale ?? 1)) {
      this.message = 'Nothing to rewind for this object';
      return false;
    }
    const colliders = this.physics.describeColliders(entity);
    if (poseBlocked(this.physics, colliders, state.pos, state.quat, new Set([entity.id]), .045)) {
      this.message = 'Historical object position is obstructed';
      return false;
    }
    const departure = entity.currPos.clone();
    entity.body.setTranslation(state.pos, true);
    entity.body.setRotation(state.quat, true);
    restoreBody(entity.body, state.body);
    entity.currPos.copy(state.pos);
    entity.currQuat.copy(state.quat);
    entity.impactDamage = copyDamage(frame.damage.get(entity.id));
    this.physics.syncEntityInterpolation(entity);
    this.physics.refreshSceneQueries();
    this.localRewindEffect(departure, state.pos, THREE.MathUtils.clamp(entity.assembly.boundingRadius * .85, .6, 3));
    this.message = '';
    this.cue('rewind');
    return true;
  }

  private localRewindEffect(from: THREE.Vector3, to: THREE.Vector3, radius: number): void {
    if (!this.settings().rewindEffects || this.quietLocalEffects?.()) return;
    for (const ring of this.localRings) {
      ring.mesh.position.copy(ring.arriving ? to : from);
      ring.radius = radius;
      ring.age = 0;
    }
  }

  public get hasCheckpoint(): boolean { return !!this.checkpoint; }

  public saveCheckpoint(canRestorePlayer: boolean): boolean {
    if (this.stopped || this.rewinding || this.carry.isHolding() || !canRestorePlayer) return false;
    this.checkpoint = { frame: this.captureFrame(), terrain: this.arena.captureTerrainCheckpoint() };
    return true;
  }

  public restoreCheckpoint(canRestorePlayer = true): boolean {
    if (!this.checkpoint || this.stopped || this.rewinding || this.carry.isHolding() || !canRestorePlayer) return false;
    return this.restoreFrame(this.checkpoint.frame, this.checkpoint.terrain);
  }

  private restoreFrame(frame: Frame, terrain?: ReturnType<Arena['captureTerrainCheckpoint']>): boolean {
    const previousLineage = this.physics.lineage.snapshot();
    const staged: SliceableEntity[] = [];
    const stagedGeometry: ReturnType<PhysicsRegistry['prepareGeometryRestore']>[] = [];
    const motion = new Map(frame.moving.map((state) => [state.id, state]));
    try {
      for (const [id, item] of frame.topology.entities) {
        const t = item.entity;
        const resized = frame.scaled.get(id);
        const assembly = resized?.assembly ?? t.assembly;
        const colliders = resized?.colliders ?? item.colliders;
        const current = this.physics.entities.get(id);
        if (current) {
          if (current.generation !== t.generation || current.assembly !== assembly) {
            stagedGeometry.push(this.physics.prepareGeometryRestore(current, assembly, colliders));
          }
          continue;
        }
        const state = motion.get(id);
        const entity = this.physics.spawnVisualSliceable(assembly, t.kind, state?.pos ?? item.pos,
          state?.quat ?? item.quat, undefined, undefined, t.isFragment, t.isFixed, t.supportNodeId,
          colliders, t.label, { id, generation: t.generation });
        if (!entity) throw new Error('Historical geometry is unavailable');
        staged.push(entity);
        entity.placementId = t.placementId;
        entity.regionId = t.regionId;
        entity.environmentMaterial = t.environmentMaterial;
      }
      if (terrain) this.arena.restoreTerrainCheckpoint(terrain);
      else if (!this.arena.restoreTerrainToRevision(frame.terrain)) throw new Error('Terrain history has expired');
    } catch (error) {
      for (const geometry of stagedGeometry) geometry.discard();
      for (const entity of staged) this.physics.removeSliceable(entity);
      this.physics.lineage.restore(previousLineage);
      this.physics.refreshSceneQueries();
      this.restoreDiagnostic = error instanceof Error ? error.message : String(error);
      this.message = 'Could not restore that moment';
      return false;
    }

    this.portals?.prepareHistoryRestore();
    for (const geometry of stagedGeometry) geometry.commit();
    for (const entity of this.physics.entities.values()) {
      if (!frame.topology.entities.has(entity.id)) this.physics.removeSliceable(entity);
    }
    this.physics.lineage.restore(frame.topology.lineage);
    for (const entity of staged) this.physics.restoreEntityTags(entity);
    this.physics.restoreSupport(frame.topology.support);
    this.frozen.clear();
    for (const entity of this.physics.entities.values()) {
      const state = motion.get(entity.id);
      entity.impactDamage = copyDamage(frame.damage.get(entity.id));
      entity.structuralIntegrity = frame.structure.get(entity.id);
      entity.matterBraced = undefined;
      const template = frame.topology.entities.get(entity.id)!;
      const resized = frame.scaled.get(entity.id);
      entity.generation = template.entity.generation;
      entity.scaleState = resized ? { ...resized.scaleState } : undefined;
      entity.baseMinY = resized?.baseMinY ?? template.entity.baseMinY;
      if (resized) this.physics.lineage.setScale(entity.id, resized.scaleState.scale, entity.scaleState);
      entity.temporallyFrozen = !!state?.frozen;
      if (!state) {
        if (!entity.currPos.equals(template.pos) || !entity.currQuat.equals(template.quat)) {
          entity.body.setTranslation(template.pos, false);
          entity.body.setRotation(template.quat, false);
          entity.currPos.copy(template.pos);
          entity.currQuat.copy(template.quat);
          this.physics.syncEntityInterpolation(entity);
        }
        continue;
      }
      entity.body.setTranslation(state.pos, false);
      entity.body.setRotation(state.quat, false);
      restoreBody(entity.body, state.body);
      entity.impactGeneration = state.impactDepth;
      entity.impactBornTick = state.impactTick;
      entity.currPos.copy(state.pos);
      entity.currQuat.copy(state.quat);
      this.physics.syncEntityInterpolation(entity);
      if (state.frozen) this.frozen.set(entity.id, state.frozen);
    }
    this.player.setScale(frame.playerScale, 'center');
    this.player.restoreRelocationState(frame.player);
    this.player.setYawPitch(frame.yaw, frame.pitch);
    this.physics.restoreSimulationTick(frame.tick);
    this.arena.environment.restoreClock(frame.clock);
    this.materials.restoreSnapshot(frame.materials);
    for (const item of frame.materials) {
      if (item.iceVolume === undefined) continue;
      this.physics.lineage.setOrigin(item.entityId, 'ice', item.iceVolume);
    }
    this.water.restoreSnapshot(frame.water);
    this.fire.restoreSnapshot(frame.fire);
    this.actors?.restore(frame.actors);
    if (this.actors) this.actors.clock = frame.npcClock;
    if (frame.network) this.network?.restore(frame.network);
    if (frame.session) this.session?.restore(frame.session);
    this.scenarios?.restore(frame.scenario);
    this.physics.clearTravelingSlashes();
    this.physics.refreshSceneQueries();
    this.portals?.restoreHistory(frame.portals);
    this.onRestore?.();

    const firstFuture = this.frames.findIndex((entry) => entry.seconds > frame.seconds);
    if (firstFuture !== -1) this.frames.length = firstFuture;
    if (this.checkpoint && this.checkpoint.frame !== frame && this.checkpoint.frame.seconds >= frame.seconds) {
      this.checkpoint = undefined;
    }
    this.topology = undefined;
    this.historySeconds = frame.seconds;
    this.nextSample = frame.seconds + SAMPLE_INTERVAL;
    this.message = '';
    return true;
  }

  public update(realDt: number): void {
    for (const ring of this.localRings) {
      if (ring.age >= 1) continue;
      ring.age = Math.min(1, ring.age + realDt * 2.45);
      ring.mesh.visible = ring.age < 1;
      ring.mesh.scale.setScalar(ring.radius * (ring.arriving ? .5 + ring.age * 1.5 : 1.5 - ring.age));
      ring.mesh.material.opacity = (1 - ring.age) * .62;
    }
    if (!this.stopped && !this.rewinding) this.cooldown = Math.max(0, this.cooldown - realDt);
    if (this.rewinding) {
      this.wheelDelay = Math.max(0, this.wheelDelay - realDt);
      if (!this.wheelDelay) this.cursorSeconds -= realDt * 2.5;
      this.selectPreview();
    }

    const ghosts = [];
    for (const id of this.frozen.keys()) {
      const entity = this.physics.entities.get(id);
      if (!entity) {
        this.frozen.delete(id);
        continue;
      }
      ghosts.push({ id, assembly: entity.assembly, pos: entity.currPos, quat: entity.currQuat });
    }
    this.freezeGhosts.update(ghosts);
  }

  public record(dt: number, canRestorePlayer = true): void {
    if (dt <= 0 || this.rewinding || this.stopped) return;
    this.historySeconds += dt;
    if (this.carry.isHolding() || !canRestorePlayer) {
      this.trim();
      return;
    }
    if (this.historySeconds < this.nextSample) return;
    this.nextSample = this.historySeconds + SAMPLE_INTERVAL;
    this.frames.push(this.captureFrame());
    this.trim();
  }

  private captureFrame(): Frame {
    if (this.topology?.version !== this.physics.topologyVersion) {
      const entities = new Map<number, EntityTemplate>();
      for (const entity of this.physics.entities.values()) {
        let item = this.templates.get(entity);
        const scaled = this.captureScale(entity);
        const assembly = scaled?.assembly ?? entity.assembly;
        if (!item || item.entity.generation !== entity.generation || item.entity.assembly !== assembly ||
            (entity.isFixed && (!item.pos.equals(entity.currPos) || !item.quat.equals(entity.currQuat)))) {
          const { id, generation, kind, label, isFixed, isFragment, supportNodeId,
            placementId, regionId, environmentMaterial, baseMinY } = entity;
          item = {
            entity: { id, generation, assembly, kind, label, isFixed, isFragment, supportNodeId,
              placementId, regionId, environmentMaterial, baseMinY },
            colliders: scaled?.colliders ?? this.physics.describeColliders(entity),
            pos: entity.currPos.clone(), quat: entity.currQuat.clone(),
          };
          this.templates.set(entity, item);
        }
        entities.set(entity.id, item);
      }
      const lineage = this.physics.lineage.snapshot();
      const support = this.physics.snapshotSupport();
      const geometry = new Set(Array.from(entities.values()).filter((item) => item.entity.isFragment)
        .map((item) => item.entity.assembly));
      let bytes = entities.size * 512 + lineage.length * 640 + support.size * 96;
      for (const assembly of geometry) {
        for (const part of assembly.components) bytes += part.triCount * 128;
      }
      this.topology = { version: this.physics.topologyVersion, entities, lineage, support, bytes };
    }

    const moving: MovingEntity[] = [];
    const scaled = new Map<number, ScaledGeometry>();
    const damage = new Map<number, Damage>();
    const structure = new Map<number, number>();
    for (const entity of this.physics.entities.values()) {
      if (entity.impactDamage?.length) damage.set(entity.id, copyDamage(entity.impactDamage));
      if (entity.structuralIntegrity !== undefined) structure.set(entity.id, entity.structuralIntegrity);
      if (entity.isFixed) continue;
      const geometry = this.captureScale(entity);
      if (geometry) scaled.set(entity.id, geometry);
      moving.push({
        id: entity.id, pos: new THREE.Vector3().copy(entity.body.translation()),
        quat: new THREE.Quaternion().copy(entity.body.rotation()), body: captureBody(entity.body),
        impactDepth: entity.impactGeneration, impactTick: entity.impactBornTick, frozen: this.frozen.get(entity.id),
      });
    }
    const water = this.water.exportSnapshot();
    const fire = this.fire.exportSnapshot();
    const materials = this.materials.exportSnapshot();
    const actors = this.actors?.capture() ?? [];
    const network = this.network?.capture();
    const portals = this.portals?.captureHistory();
    const waterBytes = water.patches.reduce((sum, p) =>
      sum + p.depth.byteLength + p.vx.byteLength + p.vz.byteLength + p.wetness.byteLength + 256, 0);
    const networkBytes = network ? 256 + network.bodies.length * 620 + network.journal.length * 160 : 0;
    const bytes = 1024 + moving.length * 640 + actors.length * 480 + networkBytes + damage.size * 300 + structure.size * 48 +
      waterBytes + fire.cells.length * 320 + materials.length * 320 + scaled.size * 32 +
      (portals ? portals.endpoints.length * 260 + portals.objects.length * 64 : 0);
    return {
      seconds: this.historySeconds, tick: this.physics.captureSimulationTick(), topology: this.topology,
      moving, scaled, damage, structure, terrain: this.arena.getTerrainEditRevision(), water, fire, materials,
      clock: this.arena.environment.snapshotClock(), player: this.player.snapshotRelocationState(),
      playerScale: this.player.scale, controlledKey: this.network?.activeKey,
      yaw: this.player.yaw, pitch: this.player.pitch, actors, network, bytes,
      portals, session: this.session?.capture(), scenario: this.scenarios?.capture(), npcClock: this.actors?.clock ?? 0,
    };
  }

  private captureScale(entity: SliceableEntity): ScaledGeometry | undefined {
    if (!entity.scaleState) return;
    const { scale, massPolicy } = entity.scaleState;
    const cached = this.scaleTemplates.get(entity);
    if (cached?.live === entity.assembly && cached.saved.scaleState.scale === scale &&
        cached.saved.scaleState.massPolicy === massPolicy) return cached.saved;
    const assembly = cloneAssemblyPositions(entity.assembly);
    const colliders = this.physics.describeColliders(entity);
    const saved = { assembly, colliders, scaleState: { ...entity.scaleState }, baseMinY: entity.baseMinY,
      bytes: 256 + colliders.length * 256 + assembly.components.reduce((sum, component) =>
        sum + component.positions.byteLength + 160, 0) };
    this.scaleTemplates.set(entity, { live: entity.assembly, saved });
    return saved;
  }

  private trim(): void {
    let bytes = 0;
    const topologies = new Set<Topology>();
    const resized = new Set<ScaledGeometry>();
    let first = this.frames.length;
    const settings = this.settings();
    const budget = settings.historyMemoryMb * 1024 * 1024;
    while (first > 0) {
      const frame = this.frames[first - 1];
      if (this.historySeconds - frame.seconds > settings.historySeconds) break;
      bytes += frame.bytes;
      for (const geometry of frame.scaled.values()) {
        if (resized.has(geometry)) continue;
        resized.add(geometry);
        bytes += geometry.bytes;
      }
      if (!topologies.has(frame.topology)) {
        bytes += frame.topology.bytes;
        topologies.add(frame.topology);
      }
      if (bytes > budget) break;
      first--;
    }
    if (first) this.frames.splice(0, first);
    if (!this.frames.length) this.topology = undefined;
  }

  public reset(worldReset = false): void {
    this.cancelPreview();
    if (!worldReset) this.leaveMode();
    this.frozen.clear();
    this.freezeGhosts.clear();
    for (const ring of this.localRings) { ring.age = 1; ring.mesh.visible = false; }
    this.frames.length = 0;
    this.checkpoint = undefined;
    this.shownFrame = undefined;
    this.topology = undefined;
    this.historySeconds = this.nextSample = this.cooldown = 0;
    this.stopped = false;
    this.message = '';
    this.physics.setTimeScale(1);
    this.physics.resetAccumulator();
  }
}
