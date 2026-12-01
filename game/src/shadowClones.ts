/**
 * Shadow Clones — Consciousness Network
 * Milestone 02
 *
 * Implements distributed-consciousness duplication:
 *   Manifest, Inhabit, Exchange, Dormancy, Awaken, Observe,
 *   Autonomy, Synchronize, Recall, Rejoin, Succession.
 *
 * Architecture:
 *   ConsciousnessNetwork  — owns all clone actors + session state
 *   CloneActor            — one physical body (NPC-style entity)
 *   PlayerSession         — which body currently owns camera/input
 */

import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { LoadedCharacterAssets } from './assetLoader';
import { SorcererCharacter } from './character';
import { CharacterId, CONFIG } from './config';
import { PhysicsRegistry } from './physics';
import { getTerrainHeight } from './terrain';
import { PortalsController } from './portals';
import type { ActorKey, PhysicalActor } from './actorInteractions';
import { localWaypoint, walkBlocked } from './actorNavigation';
import { findPoseObstruction } from './restorationGeometry';
import { DISTRICT_ARRIVALS, LEGACY_VALLEY } from './districtLayout';

// ─── constants ──────────────────────────────────────────────────────────────

const BASE_R  = 0.34;
const BASE_HH = 0.56;
const GRAVITY = -22;
const UP = new THREE.Vector3(0, 1, 0);
const UPRIGHT = new THREE.Quaternion();
const DOWNSWEEP = new THREE.Vector3(0, -1, 0);

interface BodySlot {
  center: THREE.Vector3;
  grounded: boolean;
}

export type CloneStatus = 'active' | 'dormant' | 'staggered' | 'downed';
export type CloneIntent =
  | 'idle' | 'wander' | 'stand' | 'follow' | 'move_to'
  | 'flee' | 'patrol' | 'guard' | 'explore' | 'investigate' | 'sync';
export type ReleaseBehavior = 'idle' | 'dormant' | 'follow' | 'hold';

export interface CloneJournalEntry {
  label: string;
  event: string;
  timeSec: number;
}

// ─── CloneActor ──────────────────────────────────────────────────────────────

export interface CloneActor extends PhysicalActor {
  kind: 'body';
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
  status: CloneStatus;
  intent: CloneIntent;
  moveTarget: THREE.Vector3 | null;
  patrolRoute: [THREE.Vector3, THREE.Vector3] | null;
  wanderTimer: number;
  staggerTimer: number;
  fleeFrom: THREE.Vector3;
  grounded: boolean;
  frozen: boolean;
  carried: boolean;
  physicsDriven: boolean;
  spinBeforeFreeze: RAPIER.Vector;
  fallTilt: number;
  dormancyBlend: number;      // 0 = fully awake, 1 = fully dormant pose
  awakePulseAge: number;      // drives VFX on awaken
  portalTrack: {
    rearmSlot: 'A' | 'B' | null;
    rearmExitSign: 1 | -1;
    lastD_A: number;
    lastD_B: number;
  };
  syncOffset: THREE.Vector3;  // formation offset for Synchronize mode
}

// ─── ShadowCloneSettings ─────────────────────────────────────────────────────

export interface ShadowCloneSettings {
  maxClones: number;
  defaultSummonCount: number;
  cloneDurability: number;         // Multiplier for a newly manifested body's maximum health
  autonomyEnabled: boolean;
  friendlyFire: boolean;
  defaultReleaseBehavior: ReleaseBehavior;
  emergencySuccession: boolean;
  wakeOnDisturbance: boolean;
  showBodyMarkers: boolean;
  transitionEffects: boolean;
  recallInstant: boolean;
}

export const DEFAULT_CLONE_SETTINGS: ShadowCloneSettings = {
  maxClones: 6,
  defaultSummonCount: 1,
  cloneDurability: 1,
  autonomyEnabled: true,
  friendlyFire: false,
  defaultReleaseBehavior: 'idle',
  emergencySuccession: true,
  wakeOnDisturbance: true,
  showBodyMarkers: true,
  transitionEffects: true,
  recallInstant: false,
};

// ─── HUD snapshot ─────────────────────────────────────────────────────────────

export interface CloneHudEntry {
  id: number;
  label: string;
  status: CloneStatus;
  intent: CloneIntent;
  hp: number;
  maxHp: number;
  distanceToActive: number;
  isReserve: boolean;
}

export interface CloneNetworkHudSnapshot {
  activeBodyId: number;
  activeBodyLabel: string;
  activeBodyHp: number;
  activeBodyMaxHp: number;
  previousBodyId: number | null;
  selectedBodyId: number | null;
  observedBodyId: number | null;
  clones: CloneHudEntry[];
  journal: CloneJournalEntry[];
  feedback: string;
  feedbackUntilMs: number;
  observing: boolean;
  successorAvailable: boolean;
}

export interface ActiveBodyState {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  yaw: number;
  scale: number;
  archetype: CharacterId;
  collider?: RAPIER.Collider;
  grounded?: boolean;
  portalTrack?: CloneActor['portalTrack'];
}

export interface TransferResult {
  newPos: THREE.Vector3;
  newVel: THREE.Vector3;
  newYaw: number;
  newScale: number;
  grounded: boolean;
  portalTrack: CloneActor['portalTrack'];
  prevPos: THREE.Vector3;
  label: string;
}

// ─── TransferEvent (queued safe-boundary transfer) ───────────────────────────

interface PendingTransfer {
  targetId: number;
}

type BodyIntent = Pick<CloneActor, 'intent' | 'moveTarget' | 'patrolRoute' | 'syncOffset'>;
type CloneFrame = Pick<CloneActor, 'id' | 'generation' | 'archetype' | 'label' | 'pos' | 'vel' | 'yaw'
  | 'scale' | 'hp' | 'maxHp' | 'status' | 'intent' | 'moveTarget' | 'patrolRoute' | 'wanderTimer' | 'staggerTimer'
  | 'fleeFrom' | 'grounded' | 'frozen' | 'physicsDriven' | 'spinBeforeFreeze' | 'dormancyBlend'
  | 'fallTilt' | 'syncOffset' | 'portalTrack'>;
interface NetworkFrame {
  bodies: CloneFrame[];
  activeId: number;
  activeLabel: string;
  activeHp: number;
  activeMaxHp: number;
  activeIntent?: BodyIntent;
  previousId: number | null;
  reserveId: number | null;
  selectedId: number | null;
  elapsed: number;
  journal: CloneJournalEntry[];
}

// ─── ConsciousnessNetwork ────────────────────────────────────────────────────

export class ConsciousnessNetwork {
  public settings: ShadowCloneSettings = { ...DEFAULT_CLONE_SETTINGS };
  public onCloneRemoved?: (id: number) => void;

  public readonly clones = new Map<number, CloneActor>();
  private readonly colliderToClone = new Map<number, CloneActor>();

  private nextId = 1;
  private nextCounter = 1;
  private bodyEpoch = 0;

  /** ID & state of the body currently under player control (0 = initial body) */
  public activeCloneId = 0;
  public activeBodyLabel = 'Original';
  public activeBodyHp = 100;
  public activeBodyMaxHp = 100;
  public get activeKey(): ActorKey { return this.key(this.activeCloneId); }
  public previousCloneId: number | null = null;
  public selectedCloneId: number | null = null;
  public reserveCloneId: number | null = null;
  public observedCloneId: number | null = null;
  public isObserving = false;

  private pendingTransfer: PendingTransfer | null = null;
  private pendingExchange: number | null = null;
  private activeIntent?: BodyIntent;
  public get hasPendingTransfer(): boolean { return this.pendingTransfer !== null; }
  public get hasPendingExchange(): boolean { return this.pendingExchange !== null; }

  public cancelPendingTransfer(message: string): void {
    this.pendingTransfer = null;
    this.showFeedback(message, 1100);
  }

  public cancelPendingExchange(message: string): void {
    this.pendingExchange = null;
    this.showFeedback(message, 1100);
  }

  public feedback = '';
  public feedbackUntilMs = 0;

  // Sync state: which clones mirror active body movement
  private syncCloneIds = new Set<number>();
  public readonly journal: CloneJournalEntry[] = [];
  private elapsedSec = 0;

  private readonly scene: THREE.Scene;
  private readonly physics: PhysicsRegistry;
  private readonly rigs: Record<CharacterId, LoadedCharacterAssets>;

  private readonly tmpVec = new THREE.Vector3();
  private readonly desiredMove = new THREE.Vector3();
  private readonly course = new THREE.Vector3();
  private readonly portalVel = new THREE.Vector3();
  private readonly portalFwd = new THREE.Vector3();

  constructor(
    scene: THREE.Scene,
    physics: PhysicsRegistry,
    rigs: Record<CharacterId, LoadedCharacterAssets>
  ) {
    this.scene = scene;
    this.physics = physics;
    this.rigs = rigs;
  }

  // ── public query helpers ──────────────────────────────────────────────────

  public getActiveClone(): CloneActor | null {
    if (this.activeCloneId === null) return null;
    return this.clones.get(this.activeCloneId) ?? null;
  }

  public getObservedClone(): CloneActor | null {
    if (this.observedCloneId === null) return null;
    return this.clones.get(this.observedCloneId) ?? null;
  }

  public findByCollider(col: RAPIER.Collider | null | undefined): CloneActor | null {
    if (!col) return null;
    return this.colliderToClone.get(col.handle) ?? null;
  }

  private key(id: number): ActorKey { return `body:${this.bodyEpoch}:${id}`; }

  public raycastClone(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    maxRange = 60
  ): { clone: CloneActor; point: THREE.Vector3; distance: number } | null {
    const hit = this.physics.world.castRay(
      new RAPIER.Ray(origin, dir),
      maxRange,
      true,
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
      undefined, undefined, undefined,
      (col) => this.colliderToClone.has(col.handle)
    );
    if (!hit) return null;
    const clone = this.colliderToClone.get(hit.collider.handle);
    if (!clone) return null;
    return {
      clone,
      point: origin.clone().addScaledVector(dir, hit.timeOfImpact),
      distance: hit.timeOfImpact,
    };
  }

  // ── Manifest ─────────────────────────────────────────────────────────────

  public manifest(
    playerPos: THREE.Vector3,
    playerYaw: number,
    playerHpFraction: number,
    playerScale: number,
    archetype: CharacterId,
    count = 1,
    formation: 'arc' | 'line' | 'scatter' = 'arc'
  ): number {
    const cap = this.settings.maxClones;
    let spawned = 0;

    for (let i = 0; i < count && this.clones.size < cap; i++) {
      const offset = this.formationOffset(i, count, formation, playerYaw);
      const tx = playerPos.x + offset.x;
      const tz = playerPos.z + offset.z;
      const groundY = this.sampleGroundY(tx, tz, playerPos.y + 4);
      const halfSpan = (BASE_HH + BASE_R) * playerScale;
      const spawnCenter = new THREE.Vector3(tx, groundY + halfSpan + 0.06, tz);

      // Clearance check
      if (!this.isClearSpawn(spawnCenter, playerScale)) continue;

      const clone = this.spawnClone({
        archetype,
        position: spawnCenter,
        yaw: playerYaw + Math.PI,
        scale: playerScale,
        hpFraction: playerHpFraction,
        intent: 'idle',
      });
      if (clone) spawned++;
    }

    if (spawned > 0) {
      this.recordEvent(this.activeBodyLabel, `Manifested ${spawned} clone${spawned > 1 ? 's' : ''}`);
    } else {
      this.showFeedback('No room to manifest another clone', 1200);
    }
    return spawned;
  }

  public manifestAt(
    hitPoint: THREE.Vector3,
    playerYaw: number,
    playerHpFraction: number,
    playerScale: number,
    archetype: CharacterId
  ): CloneActor | null {
    if (this.clones.size >= this.settings.maxClones) {
      this.showFeedback('Clone limit reached', 1000);
      return null;
    }
    const halfSpan = (BASE_HH + BASE_R) * playerScale;
    const spawnCenter = new THREE.Vector3(hitPoint.x, hitPoint.y + halfSpan + 0.06, hitPoint.z);
    if (!this.isClearSpawn(spawnCenter, playerScale)) {
      this.showFeedback('Target location blocked', 900);
      return null;
    }
    const clone = this.spawnClone({
      archetype,
      position: spawnCenter,
      yaw: playerYaw + Math.PI,
      scale: playerScale,
      hpFraction: playerHpFraction,
      intent: 'idle',
    });
    if (clone) {
      this.selectedCloneId = clone.id;
      this.recordEvent(clone.label, 'Manifested at target');
    }
    return clone;
  }

  public relocateClone(id: number, targetCenter: THREE.Vector3, newVelocity?: THREE.Vector3): boolean {
    const clone = this.clones.get(id);
    if (!clone || clone.frozen) return false;
    clone.pos.copy(targetCenter);
    clone.prevPos.copy(targetCenter);
    if (newVelocity) clone.vel.copy(newVelocity);
    clone.portalTrack.rearmSlot = null;
    clone.body.setTranslation(clone.pos, true);
    if (clone.physicsDriven) clone.body.setLinvel(clone.vel, true);
    else clone.body.setNextKinematicTranslation(clone.pos);
    const footOffset = (BASE_HH + BASE_R) * clone.scale;
    clone.character.root.position.set(clone.pos.x, clone.pos.y - footOffset, clone.pos.z);
    this.physics.refreshSceneQueries();
    return true;
  }

  public setCloneScale(id: number, scale: number): boolean {
    const clone = this.clones.get(id);
    if (!clone || clone.frozen || clone.physicsDriven) return false;
    const next = THREE.MathUtils.clamp(scale, 0.25, 3.5);
    if (Math.abs(next - clone.scale) < 1e-4) return true;
    const oldBottom = clone.pos.y - (BASE_HH + BASE_R) * clone.scale;
    const r = BASE_R * next;
    const hh = BASE_HH * next;
    const position = { x: clone.pos.x, y: oldBottom + hh + r + .025, z: clone.pos.z };
    if (this.physics.world.intersectionWithShape(position, new THREE.Quaternion(),
      new RAPIER.Capsule(hh, r), RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, clone.collider)) return false;
    clone.scale = next;
    clone.generation++;
    clone.character.root.scale.setScalar(next);
    clone.collider.setHalfHeight(hh);
    clone.collider.setRadius(r);
    clone.controller.setOffset(0.02 * Math.max(0.5, Math.min(1.8, next)));
    clone.controller.enableAutostep(0.32 * next, 0.25 * next, true);
    clone.controller.enableSnapToGround(0.28 * next);
    clone.pos.y = position.y;
    clone.prevPos.copy(clone.pos);
    clone.body.setTranslation(clone.pos, true);
    clone.body.setNextKinematicTranslation(clone.pos);
    this.physics.refreshSceneQueries();
    return true;
  }

  private recordEvent(label: string, event: string): void {
    this.journal.unshift({ label, event, timeSec: this.elapsedSec });
    if (this.journal.length > 24) this.journal.length = 24;
  }

  private formationOffset(
    index: number,
    total: number,
    formation: 'arc' | 'line' | 'scatter',
    yaw: number
  ): THREE.Vector3 {
    const spread = total === 1 ? 0 : (index - (total - 1) * 0.5) * 2.4;
    const dist = 4.8 + Math.floor(index / 3) * 2.4;
    const fwdX = -Math.sin(yaw);
    const fwdZ = -Math.cos(yaw);
    const rX = Math.cos(yaw);
    const rZ = -Math.sin(yaw);

    if (formation === 'arc') {
      const angle = total === 1 ? 0 : (index / (total - 1) - 0.5) * Math.PI * 0.6;
      const ax = -Math.sin(yaw + angle) * dist;
      const az = -Math.cos(yaw + angle) * dist;
      return new THREE.Vector3(ax, 0, az);
    }
    if (formation === 'scatter') {
      const ang = (index / total) * Math.PI * 2;
      return new THREE.Vector3(Math.cos(ang) * dist, 0, Math.sin(ang) * dist);
    }
    // line
    return new THREE.Vector3(fwdX * dist + rX * spread, 0, fwdZ * dist + rZ * spread);
  }

  private isClearSpawn(center: THREE.Vector3, scale: number): boolean {
    const r = BASE_R * scale;
    const hh = BASE_HH * scale;
    const shape = new RAPIER.Capsule(hh, r);
    const hit = this.physics.world.intersectionWithShape(
      center,
      { x: 0, y: 0, z: 0, w: 1 },
      shape,
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS
    );
    return !hit;
  }

  private spawnClone(options: {
    id?: number;
    label?: string;
    archetype: CharacterId;
    position: THREE.Vector3;
    yaw: number;
    scale: number;
    hpFraction: number;
    maxHp?: number;
    intent: CloneIntent;
    status?: CloneStatus;
  }): CloneActor | null {
    if (options.id !== undefined && this.clones.has(options.id)) return null;
    const { archetype, position, yaw, scale, hpFraction, intent } = options;
    const assets = this.rigs[archetype] ?? this.rigs.adventurer;
    const character = new SorcererCharacter(assets);
    character.root.scale.setScalar(scale);

    const r = BASE_R * scale;
    const hh = BASE_HH * scale;
    const bodyDesc = RAPIER.RigidBodyDesc.kinematicPositionBased()
      .setTranslation(position.x, position.y, position.z);
    const body = this.physics.world.createRigidBody(bodyDesc);
    const colDesc = RAPIER.ColliderDesc.capsule(hh, r).setFriction(.65).setDensity(5.8).setRestitution(.02);
    const collider = this.physics.world.createCollider(colDesc, body);

    const ctrl = this.physics.world.createCharacterController(
      0.02 * Math.max(0.5, Math.min(1.8, scale))
    );
    ctrl.enableAutostep(0.32 * scale, 0.25 * scale, true);
    ctrl.enableSnapToGround(0.28 * scale);
    ctrl.setMaxSlopeClimbAngle((48 * Math.PI) / 180);
    ctrl.setMinSlopeSlideAngle((35 * Math.PI) / 180);
    ctrl.setApplyImpulsesToDynamicBodies(true);

    const id = options.id ?? this.nextId++;
    this.nextId = Math.max(this.nextId, id + 1);
    const num = options.label ? '' : String(this.nextCounter++).padStart(2, '0');
    const baseName = archetype === 'adventurer' ? 'Shadow' : 'Mirror';
    const maxHp = options.maxHp ?? Math.max(1, Math.round(100 * this.settings.cloneDurability));
    const hp = Math.max(options.status === 'downed' ? 0 : 1, Math.round(maxHp * Math.min(1, hpFraction)));
    const status = options.status ?? 'active';

    const clone: CloneActor = {
      id,
      key: this.key(id),
      kind: 'body',
      generation: 0,
      archetype,
      label: options.label ?? `${baseName} ${num}`,
      character,
      body,
      collider,
      controller: ctrl,
      pos: position.clone(),
      prevPos: position.clone(),
      vel: new THREE.Vector3(),
      yaw,
      scale,
      hp,
      maxHp,
      status,
      intent,
      moveTarget: null,
      patrolRoute: null,
      wanderTimer: 1.5 + Math.random() * 2.5,
      staggerTimer: 0,
      fleeFrom: new THREE.Vector3(),
      grounded: false,
      frozen: false,
      carried: false,
      physicsDriven: false,
      spinBeforeFreeze: { x: 0, y: 0, z: 0 },
      fallTilt: 0,
      dormancyBlend: status === 'dormant' ? 1 : 0,
      awakePulseAge: 10,
      portalTrack: { rearmSlot: null, rearmExitSign: 1, lastD_A: 0, lastD_B: 0 },
      syncOffset: new THREE.Vector3(),
    };

    character.root.position.set(position.x, position.y - (hh + r), position.z);
    character.root.rotation.y = yaw;
    this.scene.add(character.root);
    this.clones.set(id, clone);
    this.colliderToClone.set(collider.handle, clone);
    if (this.selectedCloneId === null && status !== 'downed') {
      this.selectedCloneId = id;
    }
    this.physics.refreshSceneQueries();
    return clone;
  }

  // ── Inhabit (consciousness transfer) ─────────────────────────────────────

  /**
   * Queue a consciousness transfer at the next safe simulation boundary.
   * Returns true if the target is valid.
   */
  public requestInhabit(targetId: number): boolean {
    const target = this.clones.get(targetId);
    if (!target) return false;
    if (target.status === 'downed') {
      this.showFeedback('That body has been defeated', 900);
      return false;
    }
    if (target.frozen || target.carried) {
      this.showFeedback('Release this body before inhabiting it', 900);
      return false;
    }
    this.pendingTransfer = { targetId };
    return true;
  }

  public requestInhabitFromObservation(): boolean {
    if (!this.isObserving || this.observedCloneId === null) return false;
    const obs = this.clones.get(this.observedCloneId);
    if (!obs || obs.status === 'downed' || obs.frozen || obs.carried) return false;
    this.pendingTransfer = { targetId: this.observedCloneId };
    return true;
  }

  public selectClone(id: number | null): void {
    if (id !== null && !this.clones.has(id)) return;
    this.selectedCloneId = id;
  }

  public selectByIndex(index: number): number | null {
    const ids = Array.from(this.clones.keys());
    if (index < 0 || index >= ids.length) return null;
    this.selectedCloneId = ids[index];
    return this.selectedCloneId;
  }

  public getSelectedOrFirstLivingId(): number | null {
    if (this.selectedCloneId !== null) {
      const sel = this.clones.get(this.selectedCloneId);
      if (sel && sel.status !== 'downed') return sel.id;
    }
    for (const clone of this.clones.values()) {
      if (clone.status !== 'downed') return clone.id;
    }
    return null;
  }

  public toggleSyncClone(id: number): boolean {
    const clone = this.clones.get(id);
    if (!clone || clone.status === 'downed') return false;
    if (this.syncCloneIds.has(id)) {
      this.syncCloneIds.delete(id);
      if (clone.intent === 'sync') clone.intent = 'idle';
      return false;
    }
    this.syncCloneIds.add(id);
    clone.intent = 'sync';
    if (clone.status === 'dormant') {
      clone.status = 'active';
      clone.awakePulseAge = 0;
    }
    return true;
  }

  /**
   * Commit any pending transfer at a safe simulation boundary.
   * Materializes the previously controlled body as a CloneActor at its exact location
   * and transfers player session ownership to the target clone's exact location.
   */
  public commitPendingTransfer(activeState: ActiveBodyState): TransferResult | null {
    if (!this.pendingTransfer) return null;
    const { targetId } = this.pendingTransfer;
    this.pendingTransfer = null;

    const target = this.clones.get(targetId);
    if (!target || target.status === 'downed' || target.frozen || target.carried) return null;
    this.physics.refreshSceneQueries();
    const exclude = new Set([target.collider.handle, activeState.collider?.handle]);
    const targetShape = this.uprightShape(target.scale, true);
    const idleShape = this.uprightShape(activeState.scale, false);
    const nextSlot = this.resolveUprightSlot(target.pos, (BASE_HH + BASE_R) * target.scale, targetShape, target.grounded, exclude);
    const previousSlot = this.resolveUprightSlot(activeState.pos, this.activeFootOffset(activeState.scale), idleShape,
      activeState.grounded ?? false, exclude);
    if (!nextSlot || !previousSlot || this.slotsOverlap(nextSlot, targetShape, previousSlot, idleShape)) {
      this.showFeedback('Not enough room to inhabit that body', 1100);
      return null;
    }

    const result: TransferResult = {
      newPos: nextSlot.center,
      newVel: target.physicsDriven ? new THREE.Vector3().copy(target.body.linvel()) : target.vel.clone(),
      newYaw: target.yaw,
      newScale: target.scale,
      grounded: nextSlot.grounded,
      portalTrack: { ...target.portalTrack },
      prevPos: activeState.pos.clone(),
      label: target.label,
    };

    const prevId = this.activeCloneId;
    const prevLabel = this.activeBodyLabel;
    const prevHpFrac = this.activeBodyHp / Math.max(1, this.activeBodyMaxHp);
    const nextHp = target.hp;
    const nextMaxHp = target.maxHp;
    const nextLabel = target.label;

    // Remove target from inactive clone map (player controller now inhabits it)
    this.removeClone(targetId);

    // Spawn the previous body as an inactive clone in place with release behavior
    const release = this.settings.defaultReleaseBehavior;
    const releaseStatus: CloneStatus = release === 'dormant' ? 'dormant' : 'active';
    const releaseIntent: CloneIntent =
      release === 'follow' ? 'follow' : release === 'hold' ? 'stand' : 'idle';

    const leftBehind = this.spawnClone({
      id: prevId,
      label: prevLabel,
      archetype: activeState.archetype,
      position: previousSlot.center,
      yaw: activeState.yaw,
      scale: activeState.scale,
      hpFraction: prevHpFrac,
      maxHp: this.activeBodyMaxHp,
      intent: this.activeIntent?.intent ?? releaseIntent,
      status: releaseStatus,
    });
    if (leftBehind) {
      leftBehind.vel.copy(activeState.vel);
      leftBehind.grounded = previousSlot.grounded;
      if (activeState.portalTrack) leftBehind.portalTrack = { ...activeState.portalTrack };
      leftBehind.moveTarget = this.activeIntent?.moveTarget?.clone() ?? null;
      leftBehind.patrolRoute = this.activeIntent?.patrolRoute ?? null;
      if (this.activeIntent) leftBehind.syncOffset.copy(this.activeIntent.syncOffset);
      if (leftBehind.intent === 'sync') this.syncCloneIds.add(leftBehind.id);
    }

    this.previousCloneId = prevId;
    this.activeCloneId = targetId;
    this.activeBodyLabel = nextLabel;
    this.activeBodyHp = nextHp;
    this.activeBodyMaxHp = nextMaxHp;
    this.activeIntent = this.captureIntent(target);
    this.selectedCloneId = prevId;

    if (this.isObserving) {
      this.isObserving = false;
      this.observedCloneId = null;
    }

    return result;
  }

  // ── Exchange (physical position swap) ────────────────────────────────────

  public requestExchange(targetId: number): boolean {
    const target = this.clones.get(targetId);
    if (!target) return false;
    if (target.status === 'downed' || target.frozen || target.carried) {
      this.showFeedback('Cannot exchange with a defeated body', 900);
      return false;
    }
    this.pendingExchange = targetId;
    return true;
  }

  public commitPendingExchange(
    activeCenter: THREE.Vector3,
    activeVel: THREE.Vector3,
    activeScale = 1,
    activeColliderHandle?: number,
    activeGrounded = false
  ): { newActiveCenter: THREE.Vector3; newActiveVel: THREE.Vector3; prevActiveCenter: THREE.Vector3; grounded: boolean } | null {
    if (this.pendingExchange === null) return null;
    const targetId = this.pendingExchange;
    this.pendingExchange = null;

    const target = this.clones.get(targetId);
    if (!target || target.status === 'downed' || target.frozen || target.carried) return null;

    this.physics.refreshSceneQueries();
    const exclude = new Set([target.collider.handle, activeColliderHandle]);
    const activeShape = this.uprightShape(activeScale, true);
    const cloneShape = this.uprightShape(target.scale, false);
    const playerSlot = this.resolveUprightSlot(target.pos, (BASE_HH + BASE_R) * target.scale, activeShape, target.grounded, exclude);
    const cloneSlot = this.resolveUprightSlot(activeCenter, this.activeFootOffset(activeScale), cloneShape, activeGrounded, exclude);
    if (!playerSlot || !cloneSlot || this.slotsOverlap(playerSlot, activeShape, cloneSlot, cloneShape)) {
      this.showFeedback('Not enough room to exchange bodies', 900);
      return null;
    }

    const prevActiveCenter = activeCenter.clone();
    const targetVel = target.physicsDriven ? new THREE.Vector3().copy(target.body.linvel()) : target.vel.clone();
    if (!this.relocateClone(target.id, cloneSlot.center, activeVel)) return null;
    target.grounded = cloneSlot.grounded;

    // Return destination for the active body
    return { newActiveCenter: playerSlot.center, newActiveVel: targetVel, prevActiveCenter, grounded: playerSlot.grounded };
  }

  // ── Dormancy ──────────────────────────────────────────────────────────────

  public sleepClone(id: number): boolean {
    // Cannot sleep the active clone; must transfer first
    if (id === this.activeCloneId) {
      this.showFeedback('Transfer to another body before sleeping this one', 1000);
      return false;
    }
    const clone = this.clones.get(id);
    if (!clone || clone.status === 'downed') return false;
    clone.status = 'dormant';
    clone.vel.set(0, 0, 0);
    return true;
  }

  public sleepAll(): void {
    for (const clone of this.clones.values()) {
      if (clone.id === this.activeCloneId) continue;
      if (clone.status === 'active' || clone.status === 'staggered') {
        clone.status = 'dormant';
        clone.vel.set(0, 0, 0);
      }
    }
  }

  // ── Awaken ────────────────────────────────────────────────────────────────

  public awakenClone(id: number): boolean {
    const clone = this.clones.get(id);
    if (!clone) return false;
    if (clone.status === 'downed') return false;
    if (clone.status === 'dormant') {
      clone.status = 'active';
      clone.awakePulseAge = 0;
    }
    return true;
  }

  public awakenAll(): void {
    for (const clone of this.clones.values()) {
      if (clone.status === 'dormant') {
        clone.status = 'active';
        clone.awakePulseAge = 0;
      }
    }
  }

  // ── Observe ───────────────────────────────────────────────────────────────

  public beginObserve(targetId: number): boolean {
    if (targetId === this.activeCloneId) return false;
    const target = this.clones.get(targetId);
    if (!target || target.status === 'downed') return false;
    this.isObserving = true;
    this.observedCloneId = targetId;
    return true;
  }

  public cycleObserve(direction: 1 | -1): void {
    const ids = Array.from(this.clones.keys()).filter(
      (id) => id !== this.activeCloneId && this.clones.get(id)!.status !== 'downed'
    );
    if (ids.length === 0) return;
    const curIdx = this.observedCloneId !== null ? ids.indexOf(this.observedCloneId) : -1;
    const nextIdx = ((curIdx + direction) + ids.length) % ids.length;
    this.observedCloneId = ids[nextIdx];
    this.isObserving = true;
  }

  public stopObserve(): void {
    this.isObserving = false;
    this.observedCloneId = null;
  }

  // ── Assign intent ─────────────────────────────────────────────────────────

  public assignIntent(id: number, intent: CloneIntent, target?: THREE.Vector3): void {
    const clone = this.clones.get(id);
    if (!clone) return;
    if (intent === 'sync') this.syncCloneIds.add(id);
    else this.syncCloneIds.delete(id);
    clone.intent = intent;
    clone.patrolRoute = null;
    clone.moveTarget = null;
    if (intent === 'guard') clone.moveTarget = target?.clone() ?? clone.pos.clone();
    else if (intent === 'patrol') {
      clone.moveTarget = target?.clone() ?? this.pickWanderPoint(clone.pos);
      clone.patrolRoute = [clone.pos.clone(), clone.moveTarget.clone()];
    } else if (intent === 'move_to' || intent === 'investigate') clone.moveTarget = target?.clone() ?? null;
    else if (intent === 'wander') {
      clone.moveTarget = this.pickWanderPoint(clone.pos);
      clone.wanderTimer = 1 + Math.random() * 2;
    }
  }

  public assignIntentAll(intent: CloneIntent, target?: THREE.Vector3): void {
    for (const clone of this.clones.values()) {
      if (clone.id === this.activeCloneId) continue;
      this.assignIntent(clone.id, intent, target);
    }
  }

  // ── Synchronize ───────────────────────────────────────────────────────────

  public setSyncClones(ids: number[]): void {
    this.syncCloneIds = new Set(ids);
    for (const id of ids) {
      const clone = this.clones.get(id);
      if (clone) {
        clone.intent = 'sync';
        // Record offset relative to active body
        // Will be computed at first sync tick
      }
    }
  }

  public clearSync(): void {
    for (const id of this.syncCloneIds) {
      const clone = this.clones.get(id);
      if (clone && clone.intent === 'sync') clone.intent = 'idle';
    }
    this.syncCloneIds.clear();
  }

  // ── Recall ────────────────────────────────────────────────────────────────

  public recallAll(
    activeCenter: THREE.Vector3,
    _playerYaw: number,
    instant = false
  ): void {
    let idx = 0;
    for (const clone of this.clones.values()) {
      if (clone.status === 'downed' || clone.frozen || clone.carried) continue;
      const angle = (idx / Math.max(1, this.clones.size)) * Math.PI * 2;
      const dist = 3.5 + idx * 0.4;
      const x = activeCenter.x + Math.cos(angle) * dist;
      const z = activeCenter.z + Math.sin(angle) * dist;
      const y = this.sampleGroundY(x, z, activeCenter.y + 4) + (BASE_HH + BASE_R) * clone.scale + .05;
      const destination = new THREE.Vector3(x, y, z);
      if (instant && this.isClearSpawn(destination, clone.scale)) {
        this.relocateClone(clone.id, destination, new THREE.Vector3());
      } else this.assignIntent(clone.id, 'move_to', destination);
      if (clone.status === 'dormant') this.awakenClone(clone.id);
      idx++;
    }
  }

  public recallClone(id: number, activeCenter: THREE.Vector3): void {
    const clone = this.clones.get(id);
    if (!clone || clone.status === 'downed' || clone.frozen || clone.carried) return;
    this.assignIntent(id, 'move_to', activeCenter);
    if (clone.status === 'dormant') {
      clone.status = 'active';
      clone.awakePulseAge = 0;
    }
  }

  // ── Rejoin (dismiss) ──────────────────────────────────────────────────────

  public rejoin(id: number): boolean {
    if (id === this.activeCloneId) {
      this.showFeedback('Inhabit another body before dismissing this one', 1000);
      return false;
    }
    if (!this.clones.has(id)) return false;
    this.removeClone(id);
    if (this.reserveCloneId === id) this.reserveCloneId = null;
    if (this.observedCloneId === id) {
      this.isObserving = false;
      this.observedCloneId = null;
    }
    if (this.selectedCloneId === id) {
      const next = this.clones.keys().next();
      this.selectedCloneId = next.done ? null : next.value;
    }
    return true;
  }

  public rejoinAll(): void {
    const idsToRemove: number[] = [];
    for (const id of this.clones.keys()) {
      if (id === this.activeCloneId) continue;
      idsToRemove.push(id);
    }
    for (const id of idsToRemove) this.removeClone(id);
    this.reserveCloneId = null;
    this.selectedCloneId = null;
    this.isObserving = false;
    this.observedCloneId = null;
    this.syncCloneIds.clear();
  }

  private removeClone(id: number): void {
    const clone = this.clones.get(id);
    if (!clone) return;
    this.colliderToClone.delete(clone.collider.handle);
    clone.character.dispose();
    clone.character.root.removeFromParent();
    this.physics.world.removeCharacterController(clone.controller);
    if (this.physics.world.getRigidBody(clone.body.handle)) {
      this.physics.world.removeRigidBody(clone.body);
    }
    this.clones.delete(id);
    this.syncCloneIds.delete(id);
    this.onCloneRemoved?.(id);
  }

  // ── Reserve body ──────────────────────────────────────────────────────────

  public designateReserve(id: number | null): void {
    if (id !== null && !this.clones.has(id)) return;
    this.reserveCloneId = id;
  }

  // ── Succession ────────────────────────────────────────────────────────────

  /**
   * Called when the active body is defeated.
   * Returns a TransferResult to the successor clone, or null if none available.
   */
  public onActiveBodyDefeated(activeState: ActiveBodyState): TransferResult | null {
    if (!this.settings.emergencySuccession) return null;
    this.physics.refreshSceneQueries();

    // Try reserve first
    let successor: CloneActor | null = null;
    let destination: BodySlot | undefined;
    if (this.reserveCloneId !== null) {
      const res = this.clones.get(this.reserveCloneId);
      if (res && res.status !== 'downed' && !res.frozen && !res.carried) {
        destination = this.resolveSuccessorSlot(res, activeState.collider);
        if (destination) successor = res;
      }
    }

    // Fall back to any living clone
    if (!successor) {
      for (const clone of this.clones.values()) {
        if (clone.status !== 'downed' && !clone.frozen && !clone.carried) {
          destination = this.resolveSuccessorSlot(clone, activeState.collider);
          if (destination) { successor = clone; break; }
        }
      }
    }

    if (!successor || !destination) return null;

    const result: TransferResult = {
      newPos: destination.center,
      newVel: successor.physicsDriven ? new THREE.Vector3().copy(successor.body.linvel()) : successor.vel.clone(),
      newYaw: successor.yaw,
      newScale: successor.scale,
      grounded: destination.grounded,
      portalTrack: { ...successor.portalTrack },
      prevPos: activeState.pos.clone(),
      label: successor.label,
    };

    const prevId = this.activeCloneId;
    const prevLabel = this.activeBodyLabel;
    const nextHp = successor.hp;
    const nextMaxHp = successor.maxHp;
    const nextLabel = successor.label;
    const succId = successor.id;

    this.removeClone(succId);

    // Leave the defeated body behind as downed
    const defeated = this.spawnClone({
      id: prevId,
      label: prevLabel,
      archetype: activeState.archetype,
      position: activeState.pos,
      yaw: activeState.yaw,
      scale: activeState.scale,
      hpFraction: 0,
      maxHp: this.activeBodyMaxHp,
      intent: 'stand',
      status: 'downed',
    });
    if (defeated) {
      defeated.vel.copy(activeState.vel);
      if (activeState.portalTrack) defeated.portalTrack = { ...activeState.portalTrack };
      this.beginPhysics(defeated);
    }

    this.previousCloneId = prevId;
    this.activeCloneId = succId;
    this.activeBodyLabel = nextLabel;
    this.activeBodyHp = nextHp;
    this.activeBodyMaxHp = nextMaxHp;
    this.activeIntent = this.captureIntent(successor);
    this.pendingTransfer = null;
    this.pendingExchange = null;
    this.stopObserve();
    this.selectedCloneId = prevId;
    if (this.reserveCloneId === succId) this.reserveCloneId = null;

    this.showFeedback(`Succession → ${nextLabel}`, 1500);
    return result;
  }

  private activeFootOffset(scale: number): number {
    return (CONFIG.player.capsuleHalfHeight + CONFIG.player.capsuleRadius) * scale;
  }

  private uprightShape(scale: number, controlled: boolean): RAPIER.Capsule {
    return new RAPIER.Capsule((controlled ? CONFIG.player.capsuleHalfHeight : BASE_HH) * scale,
      (controlled ? CONFIG.player.capsuleRadius : BASE_R) * scale);
  }

  private resolveSuccessorSlot(clone: CloneActor, controlled?: RAPIER.Collider): BodySlot | undefined {
    return this.resolveUprightSlot(clone.pos, (BASE_HH + BASE_R) * clone.scale, this.uprightShape(clone.scale, true),
      clone.grounded, new Set([clone.collider.handle, controlled?.handle]));
  }

  private resolveUprightSlot(source: THREE.Vector3, sourceFootOffset: number, shape: RAPIER.Capsule,
    wasGrounded: boolean, excluded: ReadonlySet<number | undefined>): BodySlot | undefined {
    const include = (collider: RAPIER.Collider) => !excluded.has(collider.handle);
    const footY = source.y - sourceFootOffset;
    const ray = new RAPIER.Ray({ x: source.x, y: footY + .16, z: source.z }, DOWNSWEEP);
    const floor = this.physics.world.castRayAndGetNormal(ray, .29, false,
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, undefined, include);
    const grounded = !!floor && floor.normal.y > .55 && (wasGrounded || Math.abs(.16 - floor.timeOfImpact) <= .075);
    const center = source.clone();
    if (grounded) center.y = Math.max(footY, footY + .16 - floor!.timeOfImpact + .024) + shape.radius + shape.halfHeight;
    const descs = [new RAPIER.ColliderDesc(shape)];
    const ignoreEntities = new Set<number>();
    const start = center.y;
    for (const lift of grounded ? [0, .025, .06, .10] : [0]) {
      center.y = start + lift;
      if (!findPoseObstruction(this.physics, descs, center, UPRIGHT, ignoreEntities, .014, include)) return { center, grounded };
    }
    return undefined;
  }

  private slotsOverlap(a: BodySlot, aShape: RAPIER.Capsule, b: BodySlot, bShape: RAPIER.Capsule): boolean {
    const contact = aShape.contactShape(a.center, UPRIGHT, bShape, b.center, UPRIGHT, 0);
    return !!contact && contact.distance < -.014;
  }

  private captureIntent(body?: BodyIntent): BodyIntent | undefined {
    return !body || body.intent === 'idle' ? undefined : {
      intent: body.intent, moveTarget: body.moveTarget?.clone() ?? null, syncOffset: body.syncOffset.clone(),
      patrolRoute: body.patrolRoute ? [body.patrolRoute[0].clone(), body.patrolRoute[1].clone()] : null,
    };
  }

  public capture(): NetworkFrame {
    const bodies = [...this.clones.values()].map((body): CloneFrame => ({
      id: body.id, generation: body.generation, archetype: body.archetype, label: body.label,
      pos: new THREE.Vector3().copy(body.body.translation()),
      vel: body.physicsDriven && !body.frozen ? new THREE.Vector3().copy(body.body.linvel()) : body.vel.clone(),
      yaw: body.yaw, scale: body.scale, hp: body.hp, maxHp: body.maxHp, status: body.status, intent: body.intent,
      moveTarget: body.moveTarget?.clone() ?? null, wanderTimer: body.wanderTimer, staggerTimer: body.staggerTimer,
      patrolRoute: body.patrolRoute ? [body.patrolRoute[0].clone(), body.patrolRoute[1].clone()] : null,
      fleeFrom: body.fleeFrom.clone(), grounded: body.grounded, frozen: body.frozen, physicsDriven: body.physicsDriven,
      spinBeforeFreeze: body.frozen ? { ...body.spinBeforeFreeze } : body.body.angvel(),
      dormancyBlend: body.dormancyBlend, fallTilt: body.fallTilt, syncOffset: body.syncOffset.clone(),
      portalTrack: { ...body.portalTrack },
    }));
    return {
      bodies, activeId: this.activeCloneId, activeLabel: this.activeBodyLabel, activeHp: this.activeBodyHp,
      activeMaxHp: this.activeBodyMaxHp, activeIntent: this.captureIntent(this.activeIntent),
      previousId: this.previousCloneId, reserveId: this.reserveCloneId, selectedId: this.selectedCloneId,
      elapsed: this.elapsedSec, journal: this.journal.slice(),
    };
  }

  public restore(frame: NetworkFrame): void {
    const states = new Map(frame.bodies.map((state) => [state.id, state]));
    for (const [id, current] of this.clones) {
      if (states.get(id)?.scale !== current.scale) this.removeClone(id);
    }
    this.pendingTransfer = null;
    this.pendingExchange = null;
    this.stopObserve();
    this.activeCloneId = frame.activeId;
    this.activeBodyLabel = frame.activeLabel;
    this.activeBodyHp = frame.activeHp;
    this.activeBodyMaxHp = frame.activeMaxHp;
    this.activeIntent = this.captureIntent(frame.activeIntent);
    this.previousCloneId = frame.previousId;
    this.reserveCloneId = frame.reserveId;
    this.selectedCloneId = frame.selectedId;
    this.elapsedSec = frame.elapsed;
    this.journal.splice(0, this.journal.length, ...frame.journal);
    this.syncCloneIds.clear();
    for (const state of frame.bodies) {
      const body = this.clones.get(state.id) ?? this.spawnClone({ ...state, position: state.pos,
        hpFraction: state.hp / state.maxHp });
      if (!body) continue;
      const { id, pos, vel, fleeFrom, syncOffset, moveTarget, patrolRoute, portalTrack, frozen, spinBeforeFreeze, physicsDriven, ...fields } = state;
      Object.assign(body, fields);
      body.pos.copy(pos);
      body.prevPos.copy(pos);
      body.vel.copy(vel);
      body.fleeFrom.copy(fleeFrom);
      body.syncOffset.copy(syncOffset);
      body.moveTarget = moveTarget?.clone() ?? null;
      body.patrolRoute = patrolRoute ? [patrolRoute[0].clone(), patrolRoute[1].clone()] : null;
      body.portalTrack = { ...portalTrack };
      body.spinBeforeFreeze = { ...spinBeforeFreeze };
      body.carried = false;
      body.frozen = frozen;
      body.awakePulseAge = 10;
      if (body.intent === 'sync') this.syncCloneIds.add(id);
      if (physicsDriven) this.beginPhysics(body);
      body.physicsDriven = physicsDriven;
      body.body.enableCcd(physicsDriven);
      body.body.setBodyType(frozen ? RAPIER.RigidBodyType.Fixed :
        physicsDriven ? RAPIER.RigidBodyType.Dynamic : RAPIER.RigidBodyType.KinematicPositionBased, true);
      body.body.setTranslation(pos, true);
      if (physicsDriven && !frozen) {
        body.body.setLinvel(vel, true);
        body.body.setAngvel(spinBeforeFreeze, true);
      } else if (!frozen) body.body.setNextKinematicTranslation(pos);
      this.syncVisuals(body, 0);
    }
    this.selectedCloneId = frame.selectedId;
    this.feedback = '';
    this.feedbackUntilMs = 0;
    this.physics.refreshSceneQueries();
  }

  // ── Impact handling ───────────────────────────────────────────────────────

  public healActive(inRange: boolean): number {
    if (!inRange || this.activeBodyHp >= this.activeBodyMaxHp) return 0;
    this.activeBodyHp = this.activeBodyMaxHp;
    return 1;
  }

  public healInRadius(center: THREE.Vector3, radius: number): number {
    let healed = 0;
    for (const clone of this.clones.values()) {
      if (clone.pos.distanceToSquared(center) <= radius * radius && this.mendClone(clone)) healed++;
    }
    return healed;
  }

  public mendClone(clone: CloneActor): boolean {
    if (this.clones.get(clone.id) !== clone || clone.hp >= clone.maxHp) return false;
    clone.hp = clone.maxHp;
    if (clone.status === 'downed') clone.status = 'staggered';
    clone.staggerTimer = 0;
    return true;
  }

  public reactToDisturbance(origin: THREE.Vector3, radius: number): void {
    if (!this.settings.autonomyEnabled) return;
    for (const clone of this.clones.values()) {
      if (clone.frozen || clone.status === 'downed' || clone.pos.distanceToSquared(origin) > radius * radius) continue;
      if (clone.status === 'dormant' && this.settings.wakeOnDisturbance) this.awakenClone(clone.id);
      if (clone.intent === 'investigate') clone.moveTarget = origin.clone();
    }
  }

  public applyDirectHit(clone: CloneActor, impulse: THREE.Vector3, damage: number): void {
    if (clone.frozen) return;
    const wasDormant = clone.status === 'dormant';
    const wasDowned = clone.status === 'downed';
    const ms = 1 / Math.max(0.45, Math.pow(clone.scale, 1.4));
    if (clone.physicsDriven) clone.vel.copy(clone.body.linvel());
    clone.vel.addScaledVector(impulse, ms).clampLength(0, 43);
    if (impulse.y > .4) clone.grounded = false;
    clone.hp = Math.max(0, clone.hp - damage * ms);
    if (clone.hp <= 0 && !wasDowned) {
      clone.status = 'downed';
      this.recordEvent(clone.label, 'Defeated by impact');
      this.showFeedback(`${clone.label} defeated`, 1100);
    } else if (!wasDowned && (damage > 4 || impulse.lengthSq() > 3.5 ** 2)) {
      if (!wasDormant || this.settings.wakeOnDisturbance) {
        const alreadyStaggered = clone.status === 'staggered';
        clone.status = 'staggered';
        clone.staggerTimer = Math.max(clone.staggerTimer, 0.45);
        if (!alreadyStaggered) this.recordEvent(clone.label, wasDormant ? 'Woken by impact' : 'Struck');
      }
    }
    if (clone.status === 'downed' || impulse.lengthSq() > 7 ** 2) this.beginPhysics(clone);
    if (clone.physicsDriven) clone.body.setLinvel(clone.vel, true);
  }

  private beginPhysics(clone: CloneActor): void {
    if (clone.physicsDriven) return;
    clone.physicsDriven = true;
    clone.body.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
    clone.body.setLinearDamping(.36);
    clone.body.lockRotations(true, true);
    clone.body.enableCcd(true);
    clone.body.setLinvel(clone.vel, true);
  }

  public steer(id: number, target: THREE.Vector3, dt: number): boolean {
    const clone = this.clones.get(id);
    if (!clone || clone.frozen || dt <= 0) return false;
    this.beginPhysics(clone);
    clone.carried = true;
    const pull = this.tmpVec.copy(clone.body.linvel()).multiplyScalar(-3.8);
    pull.addScaledVector(this.desiredMove.subVectors(target, clone.body.translation()), 11);
    pull.y += 9.81;
    clone.body.applyImpulse(pull.clampLength(0, 42).multiplyScalar(clone.body.mass() * dt), true);
    return true;
  }

  public release(id: number, velocity?: THREE.Vector3): void {
    const clone = this.clones.get(id);
    if (!clone?.carried) return;
    clone.carried = false;
    if (clone.status !== 'downed' && (clone.status !== 'dormant' || this.settings.wakeOnDisturbance)) {
      clone.status = 'staggered';
      clone.staggerTimer = .8;
    }
    if (velocity && !clone.frozen) {
      clone.vel.copy(velocity);
      clone.body.setLinvel(velocity, true);
    }
  }

  public setFrozen(clone: CloneActor, frozen: boolean): void {
    if (clone.frozen === frozen) return;
    clone.frozen = frozen;
    if (frozen) {
      this.release(clone.id);
      if (clone.physicsDriven) clone.vel.copy(clone.body.linvel());
      clone.spinBeforeFreeze = clone.body.angvel();
      clone.body.setBodyType(RAPIER.RigidBodyType.Fixed, true);
    } else if (clone.physicsDriven) {
      clone.body.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
      clone.body.setLinvel(clone.vel, true);
      clone.body.setAngvel(clone.spinBeforeFreeze, true);
    } else {
      clone.body.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true);
    }
    this.physics.refreshSceneQueries();
  }

  private updateDynamic(clone: CloneActor, dt: number, portals?: PortalsController): void {
    clone.pos.copy(clone.body.translation());
    clone.vel.copy(clone.body.linvel());
    this.traversePortal(clone, portals);
    if (!clone.carried && clone.status !== 'downed') {
      clone.staggerTimer = Math.max(0, clone.staggerTimer - dt);
      if (!clone.staggerTimer && clone.vel.lengthSq() < .45 ** 2) {
        const ground = this.sampleGroundY(clone.pos.x, clone.pos.z, clone.pos.y + .4);
        const center = this.tmpVec.set(clone.pos.x, ground + (BASE_HH + BASE_R) * clone.scale + .025, clone.pos.z);
        if (Math.abs(center.y - clone.pos.y) < .22 && !this.physics.world.intersectionWithShape(center,
          new THREE.Quaternion(), clone.collider.shape, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, clone.collider)) {
          clone.physicsDriven = false;
          clone.grounded = true;
          clone.vel.set(0, 0, 0);
          clone.pos.copy(center);
          clone.body.enableCcd(false);
          clone.body.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true);
          clone.body.setTranslation(center, true);
          clone.body.setNextKinematicTranslation(center);
          if (clone.status === 'staggered') clone.status = 'active';
        }
      }
    }
    this.syncVisuals(clone, dt);
  }

  // ── Main update ──────────────────────────────────────────────────────────

  public update(
    worldDt: number,
    activeBodyPos: THREE.Vector3,
    activeBodyVel: THREE.Vector3,
    activeBodyYaw: number,
    timeStopped: boolean,
    portals?: PortalsController
  ): void {
    if (this.clones.size === 0 || timeStopped || worldDt <= 1e-6) return;
    const dt = Math.min(worldDt, 0.05);
    this.elapsedSec += dt;
    const edge = CONFIG.world.halfSize - 8;

    // Update sync offsets on first use
    if (this.syncCloneIds.size > 0) {
      let syncIdx = 0;
      for (const id of this.syncCloneIds) {
        const clone = this.clones.get(id);
        if (!clone || clone.status === 'downed') continue;
        // On first tick or if offset not set, initialize
        if (clone.syncOffset.lengthSq() < 0.01 && syncIdx > 0) {
          clone.syncOffset.subVectors(clone.pos, activeBodyPos);
        }
        syncIdx++;
      }
    }

    for (const clone of this.clones.values()) {
      if (clone.frozen) continue;
      clone.prevPos.copy(clone.pos);

      // Tick awakening VFX
      clone.awakePulseAge += dt;

      // Stagger recovery
      if (clone.status === 'staggered') {
        clone.staggerTimer -= dt;
        if (clone.staggerTimer <= 0 && clone.grounded) {
          clone.status = 'active';
        }
      }

      // Dormancy blend
      const targetDormBlend = clone.status === 'dormant' ? 1 : 0;
      clone.dormancyBlend = THREE.MathUtils.damp(clone.dormancyBlend, targetDormBlend, 5, dt);

      if (clone.physicsDriven) {
        this.updateDynamic(clone, dt, portals);
        continue;
      }

      // Skip AI for downed
      if (clone.status === 'downed') {
        if (!clone.grounded) clone.vel.y += GRAVITY * dt;
        this.applyGravityAndMove(clone, dt, edge, portals);
        this.syncVisuals(clone, dt);
        continue;
      }

      // Skip most movement for dormant
      if (clone.status === 'dormant') {
        // Apply gravity so they can fall off ledges, then hold
        clone.vel.x = THREE.MathUtils.damp(clone.vel.x, 0, 8, dt);
        clone.vel.z = THREE.MathUtils.damp(clone.vel.z, 0, 8, dt);
        if (clone.grounded && clone.vel.y < 0) clone.vel.y = -1.8;
        else clone.vel.y += GRAVITY * dt;
        this.applyGravityAndMove(clone, dt, edge, portals);
        this.syncVisuals(clone, dt);
        continue;
      }

      // Compute desired movement based on intent
      this.desiredMove.set(0, 0, 0);
      let desiredYaw = clone.yaw;
      const walkSpeed = 2.65 * Math.pow(clone.scale, 0.55);
      const runSpeed  = 5.4  * Math.pow(clone.scale, 0.55);

      if (clone.status === 'active' && (this.settings.autonomyEnabled || clone.intent === 'move_to' || clone.intent === 'sync')) {
        switch (clone.intent) {
          case 'idle': {
            const toP = this.tmpVec.subVectors(activeBodyPos, clone.pos).setY(0);
            if (toP.lengthSq() > 0.25 && toP.lengthSq() < 144) {
              desiredYaw = Math.atan2(toP.x, toP.z);
            }
            break;
          }
          case 'stand': break;
          case 'follow': {
            const toP = this.tmpVec.subVectors(activeBodyPos, clone.pos).setY(0);
            const d = toP.length();
            if (d > 0.01) desiredYaw = Math.atan2(toP.x, toP.z);
            if (d > 3.2 * Math.max(1, clone.scale)) {
              toP.divideScalar(d);
              const spd = d > 9.5 ? runSpeed : walkSpeed;
              this.desiredMove.copy(toP).multiplyScalar(spd);
            }
            break;
          }
          case 'move_to': {
            if (clone.moveTarget) {
              const toT = this.tmpVec.subVectors(clone.moveTarget, clone.pos).setY(0);
              const d = toT.length();
              if (d < 1.1) {
                clone.moveTarget = null;
                clone.intent = 'stand';
              } else {
                toT.divideScalar(d);
                desiredYaw = Math.atan2(toT.x, toT.z);
                this.desiredMove.copy(toT).multiplyScalar(d > 6 ? runSpeed : walkSpeed);
              }
            }
            break;
          }
          case 'flee': {
            const away = this.tmpVec.subVectors(clone.pos, clone.fleeFrom).setY(0);
            const d = away.length();
            if (d < 0.05) away.set(Math.sin(clone.id), 0, Math.cos(clone.id));
            else away.normalize();
            desiredYaw = Math.atan2(away.x, away.z);
            this.desiredMove.copy(away).multiplyScalar(runSpeed * 1.12);
            break;
          }
          case 'wander': {
            clone.wanderTimer -= dt;
            if (!clone.moveTarget || clone.wanderTimer <= 0) {
              clone.moveTarget = this.pickWanderPoint(clone.pos);
              clone.wanderTimer = 3.5 + Math.random() * 4.5;
            }
            if (clone.moveTarget) {
              const toT = this.tmpVec.subVectors(clone.moveTarget, clone.pos).setY(0);
              const d = toT.length();
              if (d < 1.15) {
                clone.moveTarget = null;
                clone.wanderTimer = 1.0 + Math.random() * 2.0;
              } else {
                toT.divideScalar(d);
                desiredYaw = Math.atan2(toT.x, toT.z);
                this.desiredMove.copy(toT).multiplyScalar(walkSpeed);
              }
            }
            break;
          }
          case 'explore': {
            // Like wander but covers larger distances
            clone.wanderTimer -= dt;
            if (!clone.moveTarget || clone.wanderTimer <= 0) {
              clone.moveTarget = this.pickExplorePoint(clone.pos);
              clone.wanderTimer = 5 + Math.random() * 7;
            }
            if (clone.moveTarget) {
              const toT = this.tmpVec.subVectors(clone.moveTarget, clone.pos).setY(0);
              const d = toT.length();
              if (d < 1.15) {
                clone.moveTarget = null;
              } else {
                toT.divideScalar(d);
                desiredYaw = Math.atan2(toT.x, toT.z);
                this.desiredMove.copy(toT).multiplyScalar(runSpeed);
              }
            }
            break;
          }
          case 'guard': {
            // Stay near moveTarget, face outward
            if (clone.moveTarget) {
              const toT = this.tmpVec.subVectors(clone.moveTarget, clone.pos).setY(0);
              const d = toT.length();
              if (d > 2.0) {
                toT.divideScalar(d);
                desiredYaw = Math.atan2(toT.x, toT.z);
                this.desiredMove.copy(toT).multiplyScalar(walkSpeed);
              }
            }
            break;
          }
          case 'patrol': {
            if (!clone.patrolRoute || !clone.moveTarget) break;
            const toT = this.tmpVec.subVectors(clone.moveTarget, clone.pos).setY(0);
            const d = toT.length();
            if (d < 1.5) {
              const [start, end] = clone.patrolRoute;
              clone.moveTarget = (clone.moveTarget.equals(start) ? end : start).clone();
            } else {
              toT.divideScalar(d);
              desiredYaw = Math.atan2(toT.x, toT.z);
              this.desiredMove.copy(toT).multiplyScalar(walkSpeed);
            }
            break;
          }
          case 'investigate': {
            if (!clone.moveTarget) break;
            const toT = this.tmpVec.subVectors(clone.moveTarget, clone.pos).setY(0);
            const d = toT.length();
            if (d < 1.4) {
              clone.moveTarget = null;
              this.recordEvent(clone.label, 'Finished investigating');
            } else {
              toT.divideScalar(d);
              desiredYaw = Math.atan2(toT.x, toT.z);
              this.desiredMove.copy(toT).multiplyScalar(runSpeed * 0.9);
            }
            break;
          }
          case 'sync': {
            // Mirror active body's velocity, turning & jump with individual physics
            if (this.syncCloneIds.has(clone.id)) {
              this.desiredMove.set(activeBodyVel.x, 0, activeBodyVel.z);
              desiredYaw = activeBodyYaw;
              if (clone.grounded && activeBodyVel.y > 3.0) {
                clone.vel.y = 7.8 * Math.sqrt(clone.scale);
                clone.grounded = false;
              }
            }
            break;
          }
        }
      }

      // Blend velocity
      if (clone.status === 'active' && clone.grounded) {
        const speed = this.desiredMove.length();
        if (speed > .3 && clone.intent !== 'sync') {
          const course = this.course.copy(this.desiredMove).divideScalar(speed);
          if (walkBlocked(this.physics, clone, course)) {
            course.applyAxisAngle(UP, .72);
            if (walkBlocked(this.physics, clone, course)) course.applyAxisAngle(UP, -1.44);
            if (walkBlocked(this.physics, clone, course)) this.desiredMove.set(0, 0, 0);
            else {
              this.desiredMove.copy(course).multiplyScalar(speed * .7);
              desiredYaw = Math.atan2(course.x, course.z);
            }
          }
        }
        clone.vel.x = THREE.MathUtils.damp(clone.vel.x, this.desiredMove.x, 10, dt);
        clone.vel.z = THREE.MathUtils.damp(clone.vel.z, this.desiredMove.z, 10, dt);
      } else {
        const drag = clone.grounded ? 7.5 : 0.4;
        clone.vel.x = THREE.MathUtils.damp(clone.vel.x, 0, drag, dt);
        clone.vel.z = THREE.MathUtils.damp(clone.vel.z, 0, drag, dt);
      }

      if (clone.grounded && clone.vel.y < 0) clone.vel.y = -1.8;
      else clone.vel.y += GRAVITY * dt;

      this.applyGravityAndMove(clone, dt, edge, portals);

      // Smooth yaw
      let dyaw = desiredYaw - clone.yaw;
      while (dyaw >  Math.PI) dyaw -= Math.PI * 2;
      while (dyaw < -Math.PI) dyaw += Math.PI * 2;
      if (clone.status === 'active') {
        clone.yaw += dyaw * Math.min(1, 9 * dt);
      }

      this.syncVisuals(clone, dt);
    }
  }

  private applyGravityAndMove(
    clone: CloneActor,
    dt: number,
    edge: number,
    portals?: PortalsController
  ): void {
    const delta = this.tmpVec.copy(clone.vel).multiplyScalar(dt);
    clone.controller.computeColliderMovement(
      clone.collider,
      delta,
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
      undefined,
      (col) => col.handle !== clone.collider.handle
    );
    const corr = clone.controller.computedMovement();
    clone.pos.x = THREE.MathUtils.clamp(clone.pos.x + corr.x, -edge, edge);
    clone.pos.z = THREE.MathUtils.clamp(clone.pos.z + corr.z, -edge, edge);
    clone.pos.y += corr.y;
    clone.grounded = clone.controller.computedGrounded();
    if (clone.grounded && clone.vel.y < 0) clone.vel.y = 0;

    clone.body.setTranslation(clone.pos, true);
    clone.body.setNextKinematicTranslation(clone.pos);

    this.traversePortal(clone, portals);
  }

  private traversePortal(clone: CloneActor, portals?: PortalsController): void {
    if (portals?.hasLinkedPair()) {
      this.portalVel.copy(clone.vel);
      this.portalFwd.set(Math.sin(clone.yaw), 0, Math.cos(clone.yaw));
      const crossed = portals.tryRelocateExternalActor(
        clone.prevPos, clone.pos,
        this.portalVel, this.portalFwd,
        BASE_R * clone.scale,
        clone.portalTrack, { halfHeight: BASE_HH * clone.scale, collider: clone.collider }
      );
      if (crossed) {
        clone.vel.copy(this.portalVel);
        clone.yaw = Math.atan2(this.portalFwd.x, this.portalFwd.z);
        clone.body.setTranslation(clone.pos, true);
        if (clone.physicsDriven) clone.body.setLinvel(clone.vel, true);
        else clone.body.setNextKinematicTranslation(clone.pos);
      }
    }
  }

  private syncVisuals(clone: CloneActor, dt: number): void {
    const footOffset = (BASE_HH + BASE_R) * clone.scale;
    const targetFallTilt = clone.status === 'downed' ? Math.PI * 0.48 : 0;
    clone.fallTilt = THREE.MathUtils.damp(
      clone.fallTilt,
      targetFallTilt,
      clone.status === 'downed' ? 8 : 6,
      dt
    );

    // Dormant lean: gentle seated tilt
    const dormTilt = clone.dormancyBlend * .05;

    clone.character.root.position.set(
      clone.pos.x,
      clone.pos.y - footOffset + (clone.status === 'downed' ? 0.25 * clone.scale : 0),
      clone.pos.z
    );
    clone.character.root.rotation.set(clone.fallTilt + dormTilt, clone.yaw, 0, 'YXZ');

    const horizSpeed = Math.hypot(clone.vel.x, clone.vel.z);
    const animSpeed  = clone.status === 'downed' ? 0
      : clone.status === 'dormant' ? 0
      : horizSpeed / Math.max(0.35, clone.scale);

    clone.character.update(dt, {
      horizSpeed: animSpeed,
      maxRunSpeed: 5.8,
      grounded: clone.grounded,
      verticalVel: clone.vel.y,
      dormant: clone.status === 'dormant',
      inFocus: false,
      castTriggerAge: 10,
      aimPitch: 0,
      castAngleRad: 0,
      lockedFacing: false,
    });
  }

  // ── HUD ───────────────────────────────────────────────────────────────────

  public getHudSnapshot(activeBodyPos: THREE.Vector3, nowMs: number): CloneNetworkHudSnapshot {
    const entries: CloneHudEntry[] = [];
    for (const clone of this.clones.values()) {
      entries.push({
        id: clone.id,
        label: clone.label,
        status: clone.status,
        intent: clone.intent,
        hp: clone.hp,
        maxHp: clone.maxHp,
        distanceToActive: clone.pos.distanceTo(activeBodyPos),
        isReserve: clone.id === this.reserveCloneId,
      });
    }

    const anyLiving = Array.from(this.clones.values())
      .some((c) => c.status !== 'downed' && c.id !== this.activeCloneId);

    return {
      activeBodyId: this.activeCloneId,
      activeBodyLabel: this.activeBodyLabel,
      activeBodyHp: this.activeBodyHp,
      activeBodyMaxHp: this.activeBodyMaxHp,
      previousBodyId: this.previousCloneId,
      selectedBodyId: this.selectedCloneId,
      observedBodyId: this.observedCloneId,
      clones: entries,
      journal: this.journal.slice(0, 6),
      feedback: nowMs < this.feedbackUntilMs ? this.feedback : '',
      feedbackUntilMs: this.feedbackUntilMs,
      observing: this.isObserving,
      successorAvailable: anyLiving,
    };
  }

  // ── Cleanup ───────────────────────────────────────────────────────────────

  public reset(): void {
    for (const id of Array.from(this.clones.keys())) {
      this.removeClone(id);
    }
    this.activeCloneId = 0;
    this.activeBodyLabel = 'Original';
    this.activeBodyHp = 100;
    this.activeBodyMaxHp = 100;
    this.previousCloneId = null;
    this.selectedCloneId = null;
    this.reserveCloneId = null;
    this.observedCloneId = null;
    this.isObserving = false;
    this.pendingTransfer = null;
    this.pendingExchange = null;
    this.syncCloneIds.clear();
    this.journal.length = 0;
    this.activeIntent = undefined;
    this.elapsedSec = 0;
    this.feedback = '';
    this.feedbackUntilMs = 0;
    this.bodyEpoch++;
    this.nextId = 1;
    this.nextCounter = 1;
  }

  // ── feedback ──────────────────────────────────────────────────────────────

  public showFeedback(msg: string, durationMs: number): void {
    this.feedback = msg;
    this.feedbackUntilMs = performance.now() + durationMs;
  }

  // ── private helpers ───────────────────────────────────────────────────────

  private sampleGroundY(x: number, z: number, fromY: number): number {
    const hit = this.physics.world.castRay(
      new RAPIER.Ray({ x, y: fromY, z }, { x: 0, y: -1, z: 0 }),
      40, true,
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
      undefined, undefined, undefined,
      (col) => !this.colliderToClone.has(col.handle)
    );
    return hit ? fromY - hit.timeOfImpact : getTerrainHeight(x, z);
  }

  private pickWanderPoint(near: THREE.Vector3): THREE.Vector3 {
    return localWaypoint(near, (x, z, y) => this.sampleGroundY(x, z, y));
  }

  private pickExplorePoint(near: THREE.Vector3): THREE.Vector3 {
    if (!LEGACY_VALLEY) {
      let nearest: THREE.Vector3 | undefined;
      let range = 38;
      for (const [x, z] of Object.values(DISTRICT_ARRIVALS)) {
        const distance = Math.hypot(x - near.x, z - near.z);
        if (distance > 8 && distance < range) {
          const y = this.sampleGroundY(x, z, near.y + 3) + .9;
          if (Math.abs(y - near.y) > 3.5) continue;
          nearest = new THREE.Vector3(x, y, z);
          range = distance;
        }
      }
      if (nearest) return nearest;
    }
    return localWaypoint(near, (x, z, y) => this.sampleGroundY(x, z, y), 30);
  }
}
