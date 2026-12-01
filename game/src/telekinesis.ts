import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import type { ActorKey, PhysicalActor } from './actorInteractions';
import { AudioEngine } from './audio';
import { ElementalPoseInput } from './character';
import { CONFIG, TelekinesisSettings } from './config';
import { EffectsManager } from './effects';
import {
  acquireEntityTarget,
  applyBoundedImpulse,
  applyContinuousAccel,
  getEntityMass,
  hasLineOfSight,
  querySphereCandidates,
  sweepRayFirstSolid,
  TargetAcquisitionResult,
} from './forces';
import { EntityRef } from './lineage';
import { PhysicsRegistry, SliceableEntity } from './physics';
import { PlayerController } from './player';
import { getTerrainHeight } from './terrain';
import { TelekinesisEffects } from './telekinesisEffects';

export type TelekinesisMode = 'direct' | 'field';

interface HeldSlot {
  entity: SliceableEntity;
  ref: EntityRef;
  slotId: number;
  mass: number;
  desiredWorldQuat: THREE.Quaternion;
  prevTargetPos: THREE.Vector3;
  filteredTargetVel: THREE.Vector3;
  obstructedSec: number;
  strain: number;
}

export interface TelekinesisHudSnapshot {
  mode: TelekinesisMode;
  heldCount: number;
  maxTargets: number;
  totalMass: number;
  maxTotalMass: number;
  focusDistance: number;
  chargingThrow: boolean;
  throwCharge: number;
  multiSelecting: boolean;
  queuedCount: number;
  fieldPolarity: 'idle' | 'repel' | 'attract';
  fieldRadius: number;
  strain: number;
  reticleLabel: string;
  reticleTone: 'ready' | 'locked' | 'blocked' | 'strain' | 'field';
  reticleSub: string;
  feedback?: { message: string; untilMs: number };
}

const UP = new THREE.Vector3(0, 1, 0);

export class TelekinesisController {
  public power?: import('./combatRules').PowerGate;
  private physics: PhysicsRegistry;
  private player: PlayerController;
  private camera: THREE.PerspectiveCamera;
  private effects: EffectsManager;
  private audio: AudioEngine;
  private getTkEffects: () => TelekinesisEffects;

  private settings: TelekinesisSettings = { ...CONFIG.world ? {} : {} } as TelekinesisSettings;
  private mode: TelekinesisMode = 'direct';
  private heldSlots: HeldSlot[] = [];
  private formation = 0;
  private heldActorKey?: ActorKey;
  private hoverActor?: PhysicalActor;
  private heldIds = new Set<number>();
  private nextSlotId = 1;
  private focusDistance = 9;

  private qDownMs = -1;
  private multiSelecting = false;
  private multiCandidates: { entity: SliceableEntity; ref: EntityRef }[] = [];
  private multiCandidateIds = new Set<number>();

  private chargingThrow = false;
  private throwChargeSec = 0;

  private lmbDown = false;
  private rmbDown = false;
  private qHeld = false;

  private hover: TargetAcquisitionResult | null = null;
  private fieldPoint = new THREE.Vector3();
  private fieldPolarity: 'idle' | 'repel' | 'attract' = 'idle';

  private lastAction: ElementalPoseInput['action'] = 'idle';
  private actionAge = 10;
  public feedback?: { message: string; untilMs: number };

  private camOrigin = new THREE.Vector3();
  private camDir = new THREE.Vector3();
  private eyePos = new THREE.Vector3();

  constructor(
    camera: THREE.PerspectiveCamera,
    physics: PhysicsRegistry,
    player: PlayerController,
    effects: EffectsManager,
    audio: AudioEngine,
    getTkEffects: () => TelekinesisEffects
  ) {
    this.camera = camera;
    this.physics = physics;
    this.player = player;
    this.effects = effects;
    this.audio = audio;
    this.getTkEffects = getTkEffects;
  }

  public configure(settings: TelekinesisSettings): void {
    this.settings = { ...settings };
    this.focusDistance = THREE.MathUtils.clamp(this.focusDistance, 3, this.settings.maxGripDistance);
  }

  public showFeedback(message: string, durationMs = 1100): void {
    this.feedback = { message, untilMs: performance.now() + durationMs };
  }

  public isHolding(): boolean {
    return this.heldSlots.length > 0 || this.heldActorKey !== undefined;
  }

  public isHoldingEntity(entityId: number): boolean {
    return this.heldIds.has(entityId);
  }

  public getMode(): TelekinesisMode {
    return this.mode;
  }

  public handleEntityRemoved(entityId: number): void {
    if (this.heldIds.has(entityId)) {
      this.heldIds.delete(entityId);
      this.heldSlots = this.heldSlots.filter((s) => s.entity.id !== entityId);
      if (this.heldSlots.length === 0) {
        this.chargingThrow = false;
        this.throwChargeSec = 0;
      }
    }
    if (this.multiCandidateIds.has(entityId)) {
      this.multiCandidateIds.delete(entityId);
      this.multiCandidates = this.multiCandidates.filter((c) => c.entity.id !== entityId);
    }
  }

  public suspend(): void {
    this.qDownMs = -1;
    this.qHeld = false;
    this.lmbDown = false;
    this.rmbDown = false;
    this.multiSelecting = false;
    this.multiCandidates.length = 0;
    this.multiCandidateIds.clear();
    this.chargingThrow = false;
    this.throwChargeSec = 0;
    this.fieldPolarity = 'idle';
    this.audio.setTelekinesisHum(false, 0, 0, 0);
  }

  public reset(): void {
    this.releaseAll('silent');
    this.suspend();
    this.mode = 'direct';
    this.focusDistance = 9;
    this.hover = null;
    this.hoverActor = undefined;
    this.lastAction = 'idle';
    this.actionAge = 10;
    this.feedback = undefined;
    this.player.setElementalPose(undefined);
    this.getTkEffects().clear();
  }

  private currentTotalMass(): number {
    let total = 0;
    for (const s of this.heldSlots) total += s.mass;
    return total;
  }

  public toggleMode(): void {
    if (this.isHolding()) {
      this.releaseAll('drop');
    }
    this.multiSelecting = false;
    this.multiCandidates.length = 0;
    this.multiCandidateIds.clear();
    this.chargingThrow = false;
    this.throwChargeSec = 0;
    this.lmbDown = false;
    this.rmbDown = false;
    this.mode = this.mode === 'direct' ? 'field' : 'direct';
    this.audio.playTelekinesisCue(this.mode === 'field' ? 'field' : 'drop');
    this.audio.playInterfaceCue(false);
  }

  public adjustFocusDistance(deltaSteps: number): void {
    if (!this.isHolding()) return;
    this.focusDistance = THREE.MathUtils.clamp(
      this.focusDistance + deltaSteps * 1.4,
      3,
      this.settings.maxGripDistance
    );
  }

  public rotateHeld(deltaYaw: number, deltaPitch: number): void {
    if (this.heldSlots.length === 0) return;
    this.player.getCameraOriginAndDir(this.camOrigin, this.camDir);
    const right = new THREE.Vector3().crossVectors(this.camDir, UP);
    if (right.lengthSq() < 1e-4) right.set(1, 0, 0);
    else right.normalize();

    const qYaw = new THREE.Quaternion().setFromAxisAngle(UP, deltaYaw);
    const qPitch = new THREE.Quaternion().setFromAxisAngle(right, deltaPitch);
    const deltaQ = qYaw.multiply(qPitch);
    for (const slot of this.heldSlots) {
      slot.desiredWorldQuat.premultiply(deltaQ).normalize();
    }
  }

  public onKeyDownQ(nowMs: number, repeat: boolean): void {
    if (repeat) return;
    this.qHeld = true;
    this.qDownMs = nowMs;
    if (this.mode === 'direct') {
      this.multiSelecting = false;
      this.multiCandidates.length = 0;
      this.multiCandidateIds.clear();
    }
  }

  public onKeyUpQ(nowMs: number, playing: boolean): void {
    this.qHeld = false;
    if (!playing || this.qDownMs < 0) {
      this.qDownMs = -1;
      this.multiSelecting = false;
      this.multiCandidates.length = 0;
      this.multiCandidateIds.clear();
      return;
    }

    const heldMs = nowMs - this.qDownMs;
    this.qDownMs = -1;

    if (this.mode === 'field') return;

    if (this.multiSelecting || heldMs >= 180) {
      this.commitMultiSelect();
      return;
    }

    // Tap Q
    if (this.isHolding()) {
      this.releaseAll('drop');
      return;
    }

    this.tryLockHoverTarget();
  }

  public onMouseDown(button: number, carryActive: boolean, alternate = false): void {
    if (carryActive && !this.isHolding() && this.mode === 'direct') return;

    if (button === 0) {
      this.lmbDown = true;
      if (this.mode === 'direct' && this.isHolding()) {
        this.chargingThrow = true;
        this.throwChargeSec = 0;
      }
    } else if (button === 2) {
      this.rmbDown = true;
      if (this.mode === 'direct') {
        if (this.multiSelecting) {
          this.multiSelecting = false;
          this.multiCandidates.length = 0;
          this.multiCandidateIds.clear();
          this.qDownMs = -1;
          this.audio.playTelekinesisCue('drop');
          return;
        }
        if (this.chargingThrow) {
          this.chargingThrow = false;
          this.throwChargeSec = 0;
          this.audio.playTelekinesisCue('drop');
          return;
        }
        if (this.isHolding()) {
          if (alternate) {
            if (!this.power || this.power(1.25) !== undefined) this.throwHeldGroup(true);
          } else this.releaseAll('drop');
        }
      }
    }
  }

  public onMouseUp(button: number, playing: boolean): void {
    if (button === 0) {
      const wasDown = this.lmbDown;
      this.lmbDown = false;
      if (!playing || !wasDown) {
        this.chargingThrow = false;
        this.throwChargeSec = 0;
        return;
      }
      if (this.mode === 'direct') {
        if (this.chargingThrow && this.isHolding()) {
          this.throwHeldGroup();
        } else if (!this.isHolding()) {
          this.quickPushTarget();
        }
      }
      this.chargingThrow = false;
      this.throwChargeSec = 0;
    } else if (button === 2) {
      this.rmbDown = false;
    }
  }

  private tryLockHoverTarget(): void {
    this.updateAimRays();
    const actor = this.aimedActor();
    if (actor) {
      if (actor.frozen) {
        this.showFeedback('Actor is frozen', 850);
        return;
      }
      this.heldActorKey = actor.key;
      this.focusDistance = THREE.MathUtils.clamp(actor.pos.distanceTo(this.eyePos), 3, this.settings.maxGripDistance);
      this.audio.playTelekinesisCue('lock');
      this.triggerAction('hold');
      return;
    }
    const res = this.acquireTarget();
    if (!res.entity || !res.eligible) {
      this.audio.playTelekinesisCue('reject');
      if (res.reason === 'anchored') this.showFeedback('That structure is secured', 950);
      else if (res.reason === 'too_heavy') this.showFeedback('Too heavy to lift', 950);
      else if (res.reason === 'blocked') this.showFeedback('Line of sight blocked', 850);
      else if (res.reason === 'range') this.showFeedback('Target out of range', 850);
      else if (res.reason === 'held') this.showFeedback('Put down the object first', 750);
      return;
    }
    if (this.lockEntity(res.entity)) {
      this.focusDistance = THREE.MathUtils.clamp(
        this.eyePos.distanceTo(res.entity.currPos),
        3,
        this.settings.maxGripDistance
      );
      this.audio.playTelekinesisCue('lock');
      this.triggerAction('hold');
      this.effects.spawnLandingDust(res.entity.currPos, Math.min(0.45, res.entity.assembly.volume * 0.4), res.entity.kind);
    }
  }

  private lockEntity(entity: SliceableEntity): boolean {
    if (this.heldIds.has(entity.id)) return false;
    if (this.heldSlots.length >= this.settings.maxTargets) {
      this.showFeedback(`Max ${this.settings.maxTargets} targets`, 900);
      return false;
    }
    const mass = getEntityMass(entity);
    if (!Number.isFinite(mass)) {
      this.showFeedback('Target is secured', 850);
      return false;
    }
    if (this.currentTotalMass() + mass > this.settings.maxTotalMass) {
      this.showFeedback('Holding too much weight', 900);
      return false;
    }

    entity.body.wakeUp();
    const slot: HeldSlot = {
      entity,
      ref: this.physics.getEntityRef(entity),
      slotId: this.nextSlotId++,
      mass,
      desiredWorldQuat: entity.currQuat.clone(),
      prevTargetPos: entity.currPos.clone(),
      filteredTargetVel: new THREE.Vector3(),
      obstructedSec: 0,
      strain: 0,
    };
    this.heldSlots.push(slot);
    this.heldIds.add(entity.id);
    return true;
  }

  private commitMultiSelect(): void {
    this.multiSelecting = false;
    if (this.multiCandidates.length === 0) {
      // If user held Q while aiming directly at one valid target, add it!
      this.updateAimRays();
      const res = this.acquireTarget();
      if (res.entity && res.eligible && this.lockEntity(res.entity)) {
        if (this.heldSlots.length === 1) {
          this.focusDistance = THREE.MathUtils.clamp(
            this.eyePos.distanceTo(res.entity.currPos),
            3,
            this.settings.maxGripDistance
          );
        }
        this.audio.playTelekinesisCue('add');
        this.triggerAction(this.heldSlots.length > 1 ? 'group' : 'hold');
      }
      this.multiCandidateIds.clear();
      return;
    }

    let added = 0;
    for (const c of this.multiCandidates) {
      const ent = this.physics.resolveEntityRef(c.ref);
      if (ent && this.lockEntity(ent)) added++;
    }
    this.multiCandidates.length = 0;
    this.multiCandidateIds.clear();
    if (added > 0) {
      if (this.heldSlots.length === added) {
        this.focusDistance = THREE.MathUtils.clamp(
          this.eyePos.distanceTo(this.heldSlots[0].entity.currPos),
          4,
          this.settings.maxGripDistance
        );
      }
      this.audio.playTelekinesisCue('add');
      this.triggerAction(this.heldSlots.length > 1 ? 'group' : 'hold');
    } else {
      this.audio.playTelekinesisCue('reject');
    }
  }

  private releaseAll(reason: 'drop' | 'throw' | 'silent'): void {
    const actor = this.heldActorKey === undefined ? undefined : this.physics.actors?.get(this.heldActorKey);
    if (actor) this.physics.actors?.release(actor);
    this.heldActorKey = undefined;
    for (const slot of this.heldSlots) {
      const ent = this.physics.resolveEntityRef(slot.ref);
      if (ent && !ent.isFixed && ent.body.isDynamic()) {
        ent.body.wakeUp();
      }
    }
    if ((actor || this.heldSlots.length > 0) && reason === 'drop') {
      this.audio.playTelekinesisCue('drop');
    }
    this.heldSlots.length = 0;
    this.heldIds.clear();
  }

  private releaseSlot(index: number): void {
    const slot = this.heldSlots[index];
    if (!slot) return;
    this.heldIds.delete(slot.entity.id);
    this.heldSlots.splice(index, 1);
    if (this.heldSlots.length === 0) {
      this.chargingThrow = false;
      this.throwChargeSec = 0;
    }
  }

  public cycleFormation(): void {
    this.formation = (this.formation + 1) % 3;
    this.audio.playInterfaceCue(false);
  }

  private throwHeldGroup(slam = false): void {
    if (!this.isHolding()) return;
    this.updateAimRays();
    const charge = THREE.MathUtils.clamp((this.throwChargeSec - 0.08) / 0.85, 0, 1);
    const baseSpeed = THREE.MathUtils.lerp(18, this.settings.throwSpeed, charge) * this.settings.forceStrength;
    const actor = this.heldActorKey === undefined ? undefined : this.physics.actors?.get(this.heldActorKey);
    if (actor) {
      const direction = slam ? this.camDir.clone().multiplyScalar(.35).setY(-1).normalize() : this.camDir;
      this.physics.actors?.release(actor, direction.clone().multiplyScalar(Math.min(39, slam ? 34 : baseSpeed))
        .addScaledVector(this.player.getVelocity(), .2));
      this.getTkEffects().spawnThrowStreak(actor.pos, direction, this.settings.effectIntensity);
    }
    const hit = sweepRayFirstSolid(
      this.physics,
      this.camOrigin,
      this.camDir,
      this.settings.acquisitionRange,
      this.player.getCollider(),
      this.player.getBody(),
      this.heldIds
    );
    const aimPoint = hit ? hit.point : this.camOrigin.clone().addScaledVector(this.camDir, 45);
    const playerVel = this.player.getVelocity();
    const tkFx = this.getTkEffects();

    for (let i = 0; i < this.heldSlots.length; i++) {
      const slot = this.heldSlots[i];
      const ent = this.physics.resolveEntityRef(slot.ref);
      if (!ent || ent.isFixed || !ent.body.isDynamic()) continue;

      const dir = new THREE.Vector3().subVectors(aimPoint, ent.currPos);
      if (dir.lengthSq() < 0.25) dir.copy(this.camDir);
      else dir.normalize();
      if (slam) dir.multiplyScalar(.37).setY(-1).normalize();

      // Slight spacing offset for multi-throws so pieces don't immediately collide mid-air
      if (this.heldSlots.length > 1) {
        const angle = (i / this.heldSlots.length) * Math.PI * 2;
        const right = new THREE.Vector3().crossVectors(dir, UP).normalize();
        const up = new THREE.Vector3().crossVectors(right, dir).normalize();
        dir.addScaledVector(right, Math.cos(angle) * 0.04).addScaledVector(up, Math.sin(angle) * 0.04).normalize();
      }

      const massPenalty = THREE.MathUtils.clamp(1 / Math.pow(Math.max(1, slot.mass / 12), 0.16), 0.58, 1.0);
      const launchSpeed = Math.min(50, (slam ? 40 * this.settings.forceStrength : baseSpeed) * massPenalty);
      const targetVel = dir.clone().multiplyScalar(launchSpeed).addScaledVector(playerVel, 0.25);
      const cur = ent.body.linvel();
      const impulse = targetVel.clone().sub(new THREE.Vector3(cur.x, cur.y, cur.z)).multiplyScalar(slot.mass);
      ent.body.enableCcd(true);
      applyBoundedImpulse(ent, impulse, undefined, 50, 52);
      tkFx.spawnThrowStreak(ent.currPos, dir, this.settings.effectIntensity);
    }

    this.audio.playTelekinesisCue('throw');
    this.triggerAction('shot');
    this.releaseAll('throw');
  }

  private quickPushTarget(): void {
    this.updateAimRays();
    const actor = this.aimedActor();
    if (actor) {
      this.physics.actors?.hit(actor, this.camDir.clone().multiplyScalar(13 * this.settings.forceStrength)
        .addScaledVector(UP, 1.7), 13, this.eyePos);
      this.getTkEffects().spawnThrowStreak(actor.pos, this.camDir, this.settings.effectIntensity);
      this.audio.playTelekinesisCue('push');
      this.triggerAction('jab');
      return;
    }
    const res = this.acquireTarget();
    if (!res.entity || !res.eligible) {
      if (res.reason === 'anchored') this.showFeedback('That structure is secured', 800);
      return;
    }
    const ent = res.entity;
    const mass = getEntityMass(ent);
    const pushSpeed = THREE.MathUtils.clamp((19 * this.settings.forceStrength) / Math.pow(Math.max(1, mass / 6), 0.3), 4.5, 24);
    const impulse = this.camDir.clone().multiplyScalar(mass * pushSpeed);
    const point = res.hitPoint.clone().lerp(ent.currPos, 0.35);
    applyBoundedImpulse(ent, impulse, point, 28, 36);
    this.getTkEffects().spawnThrowStreak(res.hitPoint, this.camDir, this.settings.effectIntensity * 0.85);
    this.audio.playTelekinesisCue('push');
    this.triggerAction('jab');
  }

  private triggerAction(action: ElementalPoseInput['action']): void {
    this.lastAction = action;
    this.actionAge = 0;
  }

  private updateAimRays(): void {
    this.player.getCameraOriginAndDir(this.camOrigin, this.camDir);
    this.player.getEyePosition(this.eyePos);
  }

  private aimedActor(): PhysicalActor | undefined {
    const hit = sweepRayFirstSolid(this.physics, this.camOrigin, this.camDir, this.settings.acquisitionRange +
      this.camOrigin.distanceTo(this.eyePos), this.player.getCollider(), this.player.getBody());
    const actor = hit && this.physics.actors?.fromCollider(hit.collider);
    if (!actor || !hit || this.eyePos.distanceTo(hit.point) > this.settings.acquisitionRange) return;
    if (!hasLineOfSight(this.physics, this.eyePos, hit.point, {
      playerCollider: this.player.getCollider(), playerBody: this.player.getBody(),
    })) return;
    return actor;
  }

  private acquireTarget(): TargetAcquisitionResult {
    return acquireEntityTarget(this.physics, {
      camOrigin: this.camOrigin,
      camDir: this.camDir,
      eyePos: this.eyePos,
      playerCollider: this.player.getCollider(),
      playerBody: this.player.getBody(),
      maxRange: this.settings.acquisitionRange,
      assistDeg: 2.8,
      maxMass: this.settings.maxTotalMass,
      requireDynamic: true,
      excludeEntityIds: this.heldIds,
      checkLos: true,
    });
  }

  public stepFixed(fixedDt: number): void {
    this.updateAimRays();

    if (this.mode === 'direct') {
      if (this.isHolding() && this.power && this.power(Math.min(3, 1 + this.currentTotalMass() / 75), fixedDt) === undefined) {
        this.releaseAll('drop');
      }
      if (this.chargingThrow && this.isHolding()) {
        this.throwChargeSec = Math.min(1.0, this.throwChargeSec + fixedDt);
      }

      if (this.heldSlots.length > 0) {
        this.stepHeldSlots(fixedDt);
      }
      if (this.heldActorKey !== undefined) {
        const actor = this.physics.actors?.get(this.heldActorKey);
        const target = this.eyePos.clone().addScaledVector(this.camDir, this.focusDistance).addScaledVector(UP, .26);
        const offset = target.clone().sub(this.eyePos);
        const wall = this.physics.world.castRay(new RAPIER.Ray(this.eyePos, offset.clone().normalize()),
          offset.length(), true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, this.player.getCollider(),
          this.player.getBody(), (collider) => collider.handle !== actor?.collider.handle);
        if (wall) target.copy(this.eyePos).addScaledVector(offset.normalize(), Math.max(1.5, wall.timeOfImpact - .65));
        if (!actor || actor.pos.distanceToSquared(this.eyePos) > this.settings.acquisitionRange ** 2 ||
          !this.physics.actors?.steer(actor, target, fixedDt)) this.releaseAll('drop');
      }
    } else {
      const hit = sweepRayFirstSolid(
        this.physics,
        this.camOrigin,
        this.camDir,
        Math.min(35, this.settings.acquisitionRange),
        this.player.getCollider(),
        this.player.getBody()
      );
      const dist = hit ? Math.min(35, hit.distance) : 20;
      this.fieldPoint.copy(this.camOrigin).addScaledVector(this.camDir, dist);
      if (hit) this.fieldPoint.addScaledVector(hit.normal, 0.25);

      this.fieldPolarity = this.lmbDown ? 'repel' : this.rmbDown || this.qHeld ? 'attract' : 'idle';
      if (this.fieldPolarity !== 'idle' && this.power && this.power(1.5, fixedDt) === undefined) this.fieldPolarity = 'idle';
      if (this.fieldPolarity !== 'idle') {
        this.stepFieldForces(fixedDt);
      }
    }
  }

  private stepHeldSlots(fixedDt: number): void {
    const right = new THREE.Vector3().crossVectors(this.camDir, UP);
    if (right.lengthSq() < 1e-4) right.set(1, 0, 0);
    else right.normalize();
    const camUp = new THREE.Vector3().crossVectors(right, this.camDir).normalize();

    const focusPoint = this.eyePos.clone().addScaledVector(this.camDir, this.focusDistance);
    // Keep focus slightly right of camera center when very close in 1P/3P so crates don't occlude view
    const closeBias = this.focusDistance < 6 ? (1 - (this.focusDistance - 3) / 3) * 0.55 : 0;
    focusPoint.addScaledVector(right, closeBias);

    const n = this.heldSlots.length;
    const arcRadius = n <= 1 ? 0 : Math.min(4.8, Math.max(1.35, n * 0.58));
    const size = n > 1 && this.formation ? Math.max(1.05, ...this.heldSlots.map((slot) =>
      Math.min(3.3, slot.entity.assembly.boundingRadius * 1.32))) : 0;

    for (let i = n - 1; i >= 0; i--) {
      const slot = this.heldSlots[i];
      const ent = this.physics.resolveEntityRef(slot.ref);
      if (!ent || ent.isFixed || !ent.body.isDynamic()) {
        this.releaseSlot(i);
        continue;
      }

      // Per-slot target formation pose
      const slotTarget = focusPoint.clone();
      if (n > 1 && this.formation) {
        const offset = i - (n - 1) * .5;
        if (this.formation === 1) slotTarget.addScaledVector(right, offset * size);
        else slotTarget.addScaledVector(camUp, (i + .25) * size).addScaledVector(right, (i % 2 - .5) * size * .6);
      } else if (n > 1) {
        const span = Math.min(Math.PI * 1.15, (n - 1) * 0.42);
        const angle = -span * 0.5 + (i / Math.max(1, n - 1)) * span;
        const rowLift = ((i % 2) - 0.5) * 0.55;
        slotTarget
          .addScaledVector(right, Math.sin(angle) * arcRadius)
          .addScaledVector(camUp, rowLift + Math.cos(angle) * 0.25);
      }

      const groundMin = getTerrainHeight(slotTarget.x, slotTarget.z) + Math.max(0.35, ent.assembly.boundingRadius * 0.45);
      if (slotTarget.y < groundMin) slotTarget.y = groundMin;

      // LOS / obstruction grace check per slot
      const losOk =
        !this.settings.maintainLos ||
        hasLineOfSight(this.physics, this.eyePos, ent.currPos, {
          playerCollider: this.player.getCollider(),
          playerBody: this.player.getBody(),
          targetEntityId: ent.id,
          staticOnly: true,
        });
      const stretchDist = ent.currPos.distanceTo(slotTarget);
      if (!losOk && stretchDist > 3.2) {
        slot.obstructedSec += fixedDt;
        if (slot.obstructedSec > 0.65) {
          this.releaseSlot(i);
          this.showFeedback('Lost grip on a blocked object', 850);
          continue;
        }
      } else {
        slot.obstructedSec = Math.max(0, slot.obstructedSec - fixedDt * 2);
      }

      // Wall-safe shape cast toward slot target
      const clampedTarget = slotTarget.clone();
      const moveDelta = new THREE.Vector3().subVectors(slotTarget, ent.currPos);
      const moveDist = moveDelta.length();
      if (moveDist > 0.04) {
        const probeRadius = THREE.MathUtils.clamp(ent.assembly.boundingRadius * 0.44, 0.14, 0.55);
        const probeShape = new RAPIER.Ball(probeRadius);
        const hit = this.physics.world.castShape(
          ent.currPos,
          { x: 0, y: 0, z: 0, w: 1 },
          moveDelta.clone().divideScalar(moveDist),
          probeShape,
          0.02,
          moveDist,
          true,
          RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
          undefined,
          this.player.getCollider(),
          this.player.getBody(),
          (col) => {
            const hitEnt = this.physics.getEntityByCollider(col);
            return !hitEnt || hitEnt.id !== ent.id;
          }
        );
        if (hit) {
          const safeDist = Math.max(0, hit.time_of_impact - 0.04);
          clampedTarget.copy(ent.currPos).addScaledVector(moveDelta, safeDist / moveDist);
        }
      }

      // Critically damped spring-damper acceleration
      const rawTargetVel = new THREE.Vector3()
        .subVectors(clampedTarget, slot.prevTargetPos)
        .divideScalar(Math.max(1e-4, fixedDt))
        .clampLength(0, 22);
      slot.filteredTargetVel.lerp(rawTargetVel, 1 - Math.exp(-fixedDt * 18));
      slot.prevTargetPos.copy(clampedTarget);

      const curLv = ent.body.linvel();
      const curVel = new THREE.Vector3(curLv.x, curLv.y, curLv.z);
      const massFactor = THREE.MathUtils.clamp(Math.sqrt(12 / Math.max(1, slot.mass)), 0.52, 1.15);
      const omega = 8.4 * massFactor * Math.sqrt(this.settings.forceStrength);
      const zeta = 1.0;

      const posErr = new THREE.Vector3().subVectors(clampedTarget, ent.currPos);
      const velErr = new THREE.Vector3().subVectors(slot.filteredTargetVel, curVel);
      const accel = posErr
        .multiplyScalar(omega * omega)
        .addScaledVector(velErr, 2 * zeta * omega);

      // Compensate gravity ONCE
      const gravScale = ent.body.gravityScale();
      accel.y += -CONFIG.physics.gravity.y * gravScale;

      const maxAccel = THREE.MathUtils.clamp(68 * this.settings.forceStrength * massFactor, 32, 85);
      const rawLen = accel.length();
      slot.strain = THREE.MathUtils.clamp((rawLen - maxAccel * 0.72) / (maxAccel * 0.6), 0, 1);

      applyContinuousAccel(ent, accel, fixedDt, undefined, maxAccel, 32);

      // Damped shortest-arc angular control
      const invCurr = ent.currQuat.clone().invert();
      const qErr = slot.desiredWorldQuat.clone().multiply(invCurr);
      if (qErr.w < 0) qErr.set(-qErr.x, -qErr.y, -qErr.z, -qErr.w);
      const sinHalf = Math.hypot(qErr.x, qErr.y, qErr.z);
      if (sinHalf > 1e-4) {
        const angle = 2 * Math.atan2(sinHalf, THREE.MathUtils.clamp(qErr.w, -1, 1));
        const axis = new THREE.Vector3(qErr.x / sinHalf, qErr.y / sinHalf, qErr.z / sinHalf);
        const targetAngVel = axis.multiplyScalar(Math.min(7.5, angle * 10));
        const curAv = ent.body.angvel();
        const nextAv = new THREE.Vector3(curAv.x, curAv.y, curAv.z).lerp(
          targetAngVel,
          1 - Math.exp(-fixedDt * 14)
        );
        ent.body.setAngvel(nextAv, true);
      } else {
        const curAv = ent.body.angvel();
        ent.body.setAngvel(
          { x: curAv.x * 0.82, y: curAv.y * 0.82, z: curAv.z * 0.82 },
          true
        );
      }
    }
  }

  private stepFieldForces(fixedDt: number): void {
    const R = this.settings.fieldRadius;
    const candidates = querySphereCandidates(this.physics, this.fieldPoint, R, {
      requireDynamic: true,
      excludeHeld: true,
      occlusionOrigin: this.fieldPoint,
      playerCollider: this.player.getCollider(),
      playerBody: this.player.getBody(),
      maxCandidates: 48,
    });

    const repel = this.fieldPolarity === 'repel';
    this.physics.visitActors(this.fieldPoint, R, (actor, outward, falloff) => {
      const strength = (repel ? 41 : -32) * falloff * this.settings.forceStrength;
      this.physics.actors?.hit(actor, outward.multiplyScalar(strength * fixedDt).addScaledVector(UP, 2 * fixedDt), 0);
    }, { exclude: this.player.getCollider() });
    for (const c of candidates) {
      const ent = c.entity;
      const dist = c.distance;
      const dir = dist > 0.35
        ? c.delta.clone().divideScalar(dist)
        : new THREE.Vector3(Math.sin(ent.id), 0.35, Math.cos(ent.id)).normalize();

      if (!repel) dir.negate();
      // Gently lift objects off ground when attracting/repelling so friction doesn't glue them
      const lift = repel ? 0.25 : dist > 1.2 ? 0.35 : 0;
      dir.y += lift;
      dir.normalize();

      const strength = (repel ? 42 : 34) * this.settings.forceStrength * (0.25 + 0.75 * c.falloff);
      const accel = dir.multiplyScalar(strength);
      if (!repel && dist < 1.3) {
        // Gentle damping near center so attract doesn't slingshot past center infinitely
        const lv = ent.body.linvel();
        accel.addScaledVector(new THREE.Vector3(lv.x, lv.y, lv.z), -4.5);
      }
      applyContinuousAccel(ent, accel, fixedDt, undefined, 55, 28);
    }
  }

  public update(nowMs: number, realDt: number, reducedEffects: boolean): void {
    this.actionAge += realDt;
    this.updateAimRays();
    this.hoverActor = this.mode === 'direct' && !this.isHolding() && !this.multiSelecting ? this.aimedActor() : undefined;

    if (this.mode === 'direct' && this.qDownMs >= 0 && nowMs - this.qDownMs >= 180) {
      this.multiSelecting = true;
    }

    if (this.mode === 'direct' && this.heldSlots.length === 0) {
      this.hover = this.acquireTarget();
    } else if (this.mode === 'direct' && this.multiSelecting) {
      this.hover = this.acquireTarget();
      if (
        this.hover.entity &&
        this.hover.eligible &&
        !this.heldIds.has(this.hover.entity.id) &&
        !this.multiCandidateIds.has(this.hover.entity.id) &&
        this.heldSlots.length + this.multiCandidates.length < this.settings.maxTargets
      ) {
        this.multiCandidateIds.add(this.hover.entity.id);
        this.multiCandidates.push({ entity: this.hover.entity, ref: this.hover.ref! });
        this.audio.playTelekinesisCue('add');
      }
    } else {
      this.hover = null;
    }

    // Update character upper-body pose
    let poseAction: ElementalPoseInput['action'] = 'idle';
    let holdBlend = 0;
    if (this.mode === 'field') {
      poseAction = 'field';
      holdBlend = this.fieldPolarity !== 'idle' ? 1.0 : 0.45;
    } else if (this.isHolding()) {
      poseAction = this.heldSlots.length > 1 ? 'group' : 'hold';
      holdBlend = 1.0;
    } else if (this.multiSelecting) {
      poseAction = 'group';
      holdBlend = 0.75;
    } else if (this.actionAge < 0.35) {
      poseAction = this.lastAction;
    }

    this.player.setElementalPose({
      ability: 'telekinesis',
      action: poseAction,
      age: this.actionAge,
      holdBlend,
      twoHanded: this.heldSlots.length > 1 || this.multiSelecting,
    });

    const charge = this.chargingThrow ? THREE.MathUtils.clamp((this.throwChargeSec - 0.08) / 0.85, 0, 1) : 0;
    const massRatio = THREE.MathUtils.clamp(this.currentTotalMass() / Math.max(1, this.settings.maxTotalMass), 0, 1);
    const activeAudio = this.isHolding() || this.fieldPolarity !== 'idle';
    this.audio.setTelekinesisHum(activeAudio, Math.max(1, this.heldSlots.length), massRatio, charge);

    const tkFx = this.getTkEffects();
    tkFx.update(realDt, this.camera, {
      mode: this.mode,
      hover: this.hoverActor
        ? { pos: this.hoverActor.pos, radius: this.hoverActor.scale * .8, eligible: !this.hoverActor.frozen }
        : this.hover?.entity
        ? {
            pos: this.hover.entity.currPos,
            radius: this.hover.entity.assembly.boundingRadius,
            eligible: this.hover.eligible,
          }
        : undefined,
      held: this.heldSlots.map((s) => ({
        pos: s.entity.currPos,
        radius: s.entity.assembly.boundingRadius,
        strain: s.strain,
      })),
      candidates: this.multiCandidates.map((c) => ({
        pos: c.entity.currPos,
        radius: c.entity.assembly.boundingRadius,
      })),
      charge,
      field:
        this.mode === 'field'
          ? { pos: this.fieldPoint, radius: this.settings.fieldRadius, polarity: this.fieldPolarity }
          : undefined,
      intensity: this.settings.effectIntensity,
      reducedEffects,
    });
  }

  public getHudSnapshot(): TelekinesisHudSnapshot {
    const heldActor = this.heldActorKey === undefined ? undefined : this.physics.actors?.get(this.heldActorKey);
    const totalMass = this.currentTotalMass();
    let maxStrain = 0;
    for (const s of this.heldSlots) {
      if (s.strain > maxStrain) maxStrain = s.strain;
    }
    const charge = this.chargingThrow ? THREE.MathUtils.clamp((this.throwChargeSec - 0.08) / 0.85, 0, 1) : 0;

    let reticleLabel = '';
    let reticleTone: TelekinesisHudSnapshot['reticleTone'] = 'ready';
    let reticleSub = '';

    if (this.mode === 'field') {
      reticleLabel =
        this.fieldPolarity === 'repel'
          ? 'Field · Repelling'
          : this.fieldPolarity === 'attract'
            ? 'Field · Attracting'
            : `Field · ${this.settings.fieldRadius.toFixed(1)} m`;
      reticleTone = 'field';
      reticleSub = 'Hold LMB Repel · Hold RMB/Q Attract · X Direct Mode';
    } else if (heldActor) {
      reticleLabel = heldActor.label;
      reticleTone = 'locked';
      reticleSub = this.chargingThrow ? `Charging Throw · ${Math.round(charge * 100)}%` : 'LMB Throw · RMB Release · Wheel Distance';
    } else if (this.heldSlots.length > 0) {
      reticleLabel =
        this.heldSlots.length === 1
          ? `${this.heldSlots[0].entity.label ?? 'Object'} (${this.focusDistance.toFixed(1)} m)`
          : `${this.heldSlots.length} Objects (${this.focusDistance.toFixed(1)} m)`;
      reticleTone = maxStrain > 0.45 ? 'strain' : 'locked';
      reticleSub = this.chargingThrow
        ? `Charging Throw · ${Math.round(charge * 100)}%`
        : 'LMB Throw · Alt+RMB Slam · Alt+X Formation · Wheel Distance';
    } else if (this.multiSelecting) {
      reticleLabel = `Multi-Select · ${this.multiCandidates.length} / ${this.settings.maxTargets}`;
      reticleTone = 'locked';
      reticleSub = 'Sweep targets · Release Q to Lift · RMB Cancel';
    } else if (this.hoverActor) {
      reticleLabel = this.hoverActor.label;
      reticleTone = this.hoverActor.frozen ? 'blocked' : 'ready';
      reticleSub = this.hoverActor.frozen ? 'Frozen in time' : 'Q Grip · LMB Push';
    } else if (this.hover?.entity) {
      if (this.hover.eligible) {
        reticleLabel = `${this.hover.entity.label ?? 'Object'} (${this.hover.distance.toFixed(1)} m)`;
        reticleTone = 'ready';
        reticleSub = 'Q Grip · Hold Q Multi-Select · LMB Push';
      } else {
        reticleTone = 'blocked';
        reticleLabel =
          this.hover.reason === 'anchored'
            ? 'Anchored Structure'
            : this.hover.reason === 'too_heavy'
              ? 'Exceeds Mass Limit'
              : this.hover.reason === 'blocked'
                ? 'Blocked'
                : this.hover.reason === 'range'
                  ? 'Out of Range'
                  : 'Unavailable';
      }
    }

    return {
      mode: this.mode,
      heldCount: heldActor ? 1 : this.heldSlots.length,
      maxTargets: this.settings.maxTargets,
      totalMass,
      maxTotalMass: this.settings.maxTotalMass,
      focusDistance: this.focusDistance,
      chargingThrow: this.chargingThrow,
      throwCharge: charge,
      multiSelecting: this.multiSelecting,
      queuedCount: this.multiCandidates.length,
      fieldPolarity: this.fieldPolarity,
      fieldRadius: this.settings.fieldRadius,
      strain: maxStrain,
      reticleLabel,
      reticleTone,
      reticleSub,
      feedback: this.feedback,
    };
  }
}
