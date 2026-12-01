import type { ActorKey } from './actorInteractions';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { AudioEngine } from './audio';
import { CONFIG, DEFAULT_SWAP_SETTINGS, SwapSettings } from './config';
import { EffectsManager } from './effects';
import { describeEntity, PhysicalCarrySystem } from './physicalCarry';
import { PhysicsRegistry } from './physics';
import { PlayerController } from './player';
import { RelocationService } from './relocation';
import { SwapEffects } from './swapEffects';
import {
  EntityRef,
  SwapCommitEvent,
  SwapResolution,
  SwapValidationService,
  TargetAcquisition,
} from './swapValidation';

export interface SwapFeedback {
  message: string;
  untilMs: number;
}

export interface LockedTargetAState {
  ref: EntityRef;
  label: string;
  distance: number;
  obstructed: boolean;
  outOfRangeSinceMs: number | null;
  offscreen: boolean;
  offscreenAngleRad: number;
}

export interface SwapHudSnapshot {
  selfPrecisionAim: boolean;
  onCooldown: boolean;
  cooldownRemainingSec: number;
  cooldownDurationSec: number;
  maxRange: number;
  pairSpan: number;
  momentumMode: SwapSettings['momentumMode'];
  slotAlignment: SwapSettings['slotAlignment'];
  hasSwappedOnce: boolean;
  isHoldingCarry: boolean;
  hasRepeatPair: boolean;
  repeatPairLabel: string;
  lockedA: LockedTargetAState | null;
  acquisition: TargetAcquisition | null;
  resolution: SwapResolution | null;
  reticleLabel: string;
  reticleTone: 'neutral' | 'self' | 'pair' | 'invalid';
  reticleSub: string;
}

type RememberedSwapPair =
  | { kind: 'self'; target: EntityRef; label: string }
  | { kind: 'self_actor'; actorKey: ActorKey; label: string }
  | { kind: 'remote'; a: EntityRef; b: EntityRef; labelA: string; labelB: string };

type PendingCommand =
  | { kind: 'self'; targetRef?: EntityRef; aimOrigin: THREE.Vector3; aimDir: THREE.Vector3 }
  | { kind: 'remote'; aimOrigin: THREE.Vector3; aimDir: THREE.Vector3 }
  | { kind: 'repeat' };

export class SwapController {
  public authorize?: (commit: () => boolean) => boolean;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly physics: PhysicsRegistry;
  private readonly player: PlayerController;
  private readonly carry: PhysicalCarrySystem;
  private readonly effects: EffectsManager;
  private readonly audio: AudioEngine;
  public readonly validation: SwapValidationService;
  private swapEffects?: SwapEffects;
  private readonly createVisuals: () => SwapEffects;
  private get visuals(): SwapEffects { return this.swapEffects ??= this.createVisuals(); }

  public settings: SwapSettings = { ...DEFAULT_SWAP_SETTINGS };
  public hasSwappedOnce = false;
  public feedback: SwapFeedback | null = null;

  private inputPhase: 'idle' | 'self_pending' | 'self_precision' = 'idle';
  private qHeld = false;
  private xHeld = false;
  private zHeld = false;
  private requireFreshQ = false;
  private pressStartMs = 0;

  private cooldownRemainingMs = 0;
  private cooldownDurationMs = 0;

  private remoteA: {
    ref: EntityRef;
    label: string;
    outOfRangeSinceMs: number | null;
    obstructed: boolean;
    distance: number;
    offscreen: boolean;
    offscreenAngleRad: number;
  } | null = null;

  private lastSwapPair: RememberedSwapPair | null = null;
  private pendingCommand: PendingCommand | null = null;

  private latestAcquisition: TargetAcquisition | null = null;
  private latestResolution: SwapResolution | null = null;
  private lastProbeMs = -1000;

  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpProj = new THREE.Vector3();

  constructor(
    camera: THREE.PerspectiveCamera,
    physics: PhysicsRegistry,
    player: PlayerController,
    carry: PhysicalCarrySystem,
    relocation: RelocationService,
    effects: EffectsManager,
    audio: AudioEngine,
    createVisuals: () => SwapEffects
  ) {
    this.camera = camera;
    this.physics = physics;
    this.player = player;
    this.carry = carry;
    this.effects = effects;
    this.audio = audio;
    this.createVisuals = createVisuals;
    this.validation = new SwapValidationService(physics, player, carry, relocation);
  }

  public configure(settings: SwapSettings): void {
    this.settings = { ...settings };
  }

  public isSelfAiming(): boolean {
    return this.inputPhase === 'self_pending' || this.inputPhase === 'self_precision';
  }

  public isTargetingOrLocked(): boolean {
    return this.isSelfAiming() || this.remoteA !== null;
  }

  public showFeedback(message: string, durationMs = 800): void {
    this.feedback = {
      message,
      untilMs: performance.now() + durationMs,
    };
  }

  public handleEntityRemoved(entityId: number): void {
    if (this.remoteA && this.remoteA.ref.id === entityId) {
      this.remoteA = null;
      this.showFeedback('First target is gone', 820);
      this.audio.playSwapUiCue('clear');
    }
    // Keep lastSwapPair intact until Repeat Pair validates it or a new swap succeeds,
    // allowing reconstructed entities (same lineage root id) to remain valid.
  }

  public onKeyDownQ(nowMs: number, isRepeat: boolean, blockedByCarryThrow: boolean): void {
    if (isRepeat) return;
    this.qHeld = true;
    if (this.requireFreshQ || this.xHeld || this.zHeld || blockedByCarryThrow) return;
    if (this.inputPhase !== 'idle') return;

    if (this.remoteA) {
      this.remoteA = null;
      this.audio.playSwapUiCue('clear');
    }

    this.pressStartMs = nowMs;
    this.inputPhase = 'self_pending';
  }

  public onKeyUpQ(nowMs: number, isPlaying: boolean): void {
    this.qHeld = false;
    const blocked = this.requireFreshQ;
    this.requireFreshQ = false;

    if (!isPlaying || blocked || this.inputPhase === 'idle') {
      this.inputPhase = 'idle';
      this.player.setSwapAim(false);
      this.effects.setSwapHandAim(false);
      return;
    }

    const heldMs = nowMs - this.pressStartMs;
    const isQuick =
      this.inputPhase === 'self_pending' && heldMs < CONFIG.swap.holdThresholdMs;

    const aimOrigin = this.camera.position.clone();
    const aimDir = this.camera.getWorldDirection(new THREE.Vector3()).normalize();
    const lockedRef =
      !isQuick && this.latestAcquisition?.found ? this.latestAcquisition.ref : undefined;

    this.pendingCommand = {
      kind: 'self',
      targetRef: lockedRef,
      aimOrigin,
      aimDir,
    };

    this.inputPhase = 'idle';
    this.player.setSwapAim(false);
    this.effects.setSwapHandAim(false);
  }

  public onKeyDownX(isRepeat: boolean, blockedByCarryThrow: boolean): void {
    if (isRepeat) return;
    this.xHeld = true;
    if (this.qHeld || this.zHeld || this.inputPhase !== 'idle' || blockedByCarryThrow) return;

    this.pendingCommand = {
      kind: 'remote',
      aimOrigin: this.camera.position.clone(),
      aimDir: this.camera.getWorldDirection(new THREE.Vector3()).normalize(),
    };
  }

  public onKeyUpX(): void {
    this.xHeld = false;
  }

  public onKeyDownZ(isRepeat: boolean, blockedByCarryThrow: boolean): void {
    if (isRepeat) return;
    this.zHeld = true;
    if (this.qHeld || this.xHeld || this.inputPhase !== 'idle' || blockedByCarryThrow) return;
    if (!this.lastSwapPair) {
      this.audio.playSwapUiCue('fail');
      this.showFeedback('Swap two targets first', 650);
      return;
    }

    this.pendingCommand = { kind: 'repeat' };
  }

  public onKeyUpZ(): void {
    this.zHeld = false;
  }

  public cancelActiveTargeting(): boolean {
    if (this.inputPhase !== 'idle') {
      this.inputPhase = 'idle';
      this.pendingCommand = null;
      if (this.qHeld) this.requireFreshQ = true;
      this.player.setSwapAim(false);
      this.effects.setSwapHandAim(false);
      this.audio.playSwapUiCue('clear');
      return true;
    }
    if (this.remoteA) {
      this.remoteA = null;
      this.pendingCommand = null;
      this.audio.playSwapUiCue('clear');
      return true;
    }
    return false;
  }

  public suspend(): void {
    this.inputPhase = 'idle';
    this.pendingCommand = null;
    this.qHeld = false;
    this.xHeld = false;
    this.zHeld = false;
    this.requireFreshQ = false;
    this.remoteA = null;
    this.player.setSwapAim(false);
    this.effects.setSwapHandAim(false);
    this.swapEffects?.hideTargeting();
  }

  public reset(clearCooldown = true): void {
    this.suspend();
    this.lastSwapPair = null;
    if (clearCooldown) {
      this.cooldownRemainingMs = 0;
      this.cooldownDurationMs = 0;
    }
    this.latestAcquisition = null;
    this.latestResolution = null;
    this.feedback = null;
    this.swapEffects?.clear();
  }

  public update(nowMs: number, realDt: number, reducedMotion: boolean): void {
    if (this.cooldownRemainingMs > 0) {
      this.cooldownRemainingMs = Math.max(0, this.cooldownRemainingMs - realDt * 1000);
    }
    if (this.feedback && nowMs >= this.feedback.untilMs) {
      this.feedback = null;
    }

    if (
      this.inputPhase === 'self_pending' &&
      nowMs - this.pressStartMs >= CONFIG.swap.holdThresholdMs
    ) {
      this.inputPhase = 'self_precision';
      this.player.setSwapAim(true);
    }

    this.physics.refreshSceneQueries();

    // Maintain locked remote A state before resolving commands
    this.refreshLockedRemoteA(nowMs);

    if (this.pendingCommand) {
      const cmd = this.pendingCommand;
      this.pendingCommand = null;
      this.executeCommand(cmd, nowMs, reducedMotion);
      this.refreshLockedRemoteA(nowMs);
    }

    const activePreview = this.inputPhase === 'self_precision' || this.remoteA !== null;
    const probeInterval = activePreview ? 14 : 33;
    if (nowMs - this.lastProbeMs >= probeInterval) {
      this.lastProbeMs = nowMs;
      this.updateLivePreview();
    }

    this.effects.setSwapHandAim(this.inputPhase === 'self_precision' && !this.carry.isHolding());

    const remoteAEntity = this.remoteA
      ? this.physics.entities.get(this.remoteA.ref.id)
      : undefined;
    const remoteAState: 'valid' | 'obstructed' | 'out_of_range' | 'none' = !this.remoteA
      ? 'none'
      : this.remoteA.outOfRangeSinceMs !== null
        ? 'out_of_range'
        : this.remoteA.obstructed
          ? 'obstructed'
          : 'valid';

    const dims = this.player.getCapsuleDimensions();
    const heldEnt = this.carry.getHeldEntity();
    const hoverValid =
      this.remoteA !== null
        ? this.latestResolution?.ok === true
        : this.latestResolution?.ok === true ||
          (this.latestAcquisition?.found === true && this.inputPhase === 'idle');

    this.visuals.updateVisuals({
      physics: this.physics,
      camera: this.camera,
      character: this.player.character,
      facingYaw: this.player.getCharacterFacingYaw(),
      playerCenterOffsetFromFeet: dims.centerYFromFloor,
      selfPrecisionAim: this.inputPhase === 'self_precision',
      hoverEntity: this.latestAcquisition?.entity,
      hoverValid,
      remoteAEntity,
      remoteAState,
      resolution: this.latestResolution,
      heldEntity: heldEnt,
    });

    this.swapEffects?.update(realDt, this.camera);
  }

  private refreshLockedRemoteA(nowMs: number): void {
    if (!this.remoteA) return;
    const ref = this.remoteA.ref;
    if (ref.worldGeneration !== this.physics.worldGeneration) {
      this.remoteA = null;
      return;
    }

    const ent = this.physics.entities.get(ref.id);
    const elig = this.validation.checkEntityEligibility(ent, this.settings);
    if (!elig.ok) {
      const msg =
        elig.reason === 'target_held'
          ? 'First target was picked up'
          : elig.reason === 'target_lost'
            ? 'First target is gone'
            : elig.label;
      this.remoteA = null;
      this.audio.playSwapUiCue('clear');
      this.showFeedback(msg, 820);
      return;
    }

    const e = elig.entity;
    const playerCenter = this.player.getCenterPos(new THREE.Vector3());
    const playerEye = this.player.getEyePosition(new THREE.Vector3());
    const p = e.body.translation();
    const pos = new THREE.Vector3(p.x, p.y, p.z);
    const dist = playerCenter.distanceTo(pos);

    if (dist > this.settings.range) {
      if (this.remoteA.outOfRangeSinceMs === null) {
        this.remoteA.outOfRangeSinceMs = nowMs;
      } else if (nowMs - this.remoteA.outOfRangeSinceMs > CONFIG.swap.rangeGraceMs) {
        this.remoteA = null;
        this.audio.playSwapUiCue('clear');
        this.showFeedback('First target is out of range', 780);
        return;
      }
    } else {
      this.remoteA.outOfRangeSinceMs = null;
    }

    this.remoteA.distance = dist;
    this.remoteA.label = describeEntity(e);
    this.remoteA.obstructed = !this.validation.hasPlayerLosToEntity(e, playerEye);

    // Compute offscreen HUD indicator direction
    const camFwd = this.camera.getWorldDirection(this.tmpDir);
    const toA = pos.clone().sub(this.camera.position);
    const behind = toA.dot(camFwd) <= 0.01;
    const proj = this.tmpProj.copy(pos).project(this.camera);
    let sx = proj.x;
    let sy = proj.y;
    if (behind) {
      sx = -sx;
      sy = -sy;
    }
    this.remoteA.offscreen = behind || Math.abs(sx) > 0.92 || Math.abs(sy) > 0.92;
    this.remoteA.offscreenAngleRad = Math.atan2(-sy, sx);
  }

  private updateLivePreview(): void {
    const aimOrigin = this.camera.position;
    const aimDir = this.camera.getWorldDirection(this.tmpDir).normalize();
    const prevId = this.latestAcquisition?.entity?.id ?? null;

    const acq = this.validation.acquireTargetAtCrosshair(aimOrigin, aimDir, this.settings, prevId);
    this.latestAcquisition = acq;

    if (this.remoteA) {
      if (acq.found && acq.ref && acq.ref.id !== this.remoteA.ref.id) {
        this.latestResolution = this.validation.planRemoteSwap(
          this.remoteA.ref,
          acq.ref,
          this.settings
        );
      } else {
        this.latestResolution = null;
      }
      return;
    }

    if (acq.found && acq.ref) {
      this.latestResolution = this.validation.planSelfSwap(acq.ref, this.settings);
    } else {
      this.latestResolution = null;
    }
  }

  private executeCommand(cmd: PendingCommand, nowMs: number, reducedMotion: boolean): void {
    if (cmd.kind === 'self') {
      if (this.cooldownRemainingMs > 0) {
        this.audio.playSwapUiCue('fail');

        return;
      }

      const acq = this.validation.acquireTargetAtCrosshair(
        cmd.aimOrigin,
        cmd.aimDir,
        this.settings,
        this.latestAcquisition?.entity?.id
      );

      let targetRef = cmd.targetRef;
      if (!targetRef) {
        if (!acq.found || !acq.ref) {
          const actorHit = this.physics.actors?.raycast(cmd.aimOrigin, cmd.aimDir, this.settings.range);
          if (actorHit) {
            if (this.executeActorSelfSwap(actorHit.key, reducedMotion)) {
              this.lastSwapPair = { kind: 'self_actor', actorKey: actorHit.key, label: actorHit.label };
            }
            return;
          }
          this.audio.playSwapUiCue('fail');
          this.showFeedback(acq.reasonLabel ?? 'Aim at a target', 700);
          return;
        }
        targetRef = acq.ref;
      }

      const res = this.validation.planSelfSwap(targetRef, this.settings);
      if (!res.ok) {
        this.audio.playSwapUiCue('fail');
        this.showFeedback(res.label, 760);
        return;
      }

      const committed = this.commitPlanAndPresent(res.plan, reducedMotion);
      if (committed) {
        const curEnt = this.physics.entities.get(targetRef.id);
        this.lastSwapPair = {
          kind: 'self',
          target: curEnt
            ? { id: curEnt.id, generation: curEnt.generation, worldGeneration: this.physics.worldGeneration }
            : targetRef,
          label: res.plan.moveB.label,
        };
      }
      return;
    }

    if (cmd.kind === 'remote') {
      const acq = this.validation.acquireTargetAtCrosshair(
        cmd.aimOrigin,
        cmd.aimDir,
        this.settings,
        this.latestAcquisition?.entity?.id
      );

      if (!this.remoteA) {
        if (!acq.found || !acq.ref || !acq.entity) {
          this.audio.playSwapUiCue('fail');
          this.showFeedback(acq.reasonLabel ?? 'Aim at a target', 700);
          return;
        }
        this.remoteA = {
          ref: acq.ref,
          label: acq.label ?? describeEntity(acq.entity),
          outOfRangeSinceMs: null,
          obstructed: false,
          distance: acq.distance ?? 0,
          offscreen: false,
          offscreenAngleRad: 0,
        };
        this.audio.playSwapUiCue('lock');
        this.refreshLockedRemoteA(nowMs);
        return;
      }

      // Pressing X on already-locked A deselects A cleanly.
      if (acq.found && acq.ref && acq.ref.id === this.remoteA.ref.id) {
        this.remoteA = null;
        this.audio.playSwapUiCue('clear');
        return;
      }

      if (this.cooldownRemainingMs > 0) {
        this.audio.playSwapUiCue('fail');

        return;
      }

      if (!acq.found || !acq.ref) {
        this.audio.playSwapUiCue('fail');
        this.showFeedback(acq.reasonLabel ?? 'Aim at a target', 700);
        return;
      }

      const res = this.validation.planRemoteSwap(this.remoteA.ref, acq.ref, this.settings);
      if (!res.ok) {
        this.audio.playSwapUiCue('fail');
        this.showFeedback(res.label, 780);
        return;
      }

      const committed = this.commitPlanAndPresent(res.plan, reducedMotion);
      if (committed) {
        const entA = this.physics.entities.get(this.remoteA.ref.id);
        const entB = this.physics.entities.get(acq.ref.id);
        this.lastSwapPair = {
          kind: 'remote',
          a: entA ? { id: entA.id, generation: entA.generation, worldGeneration: this.physics.worldGeneration } : this.remoteA.ref,
          b: entB ? { id: entB.id, generation: entB.generation, worldGeneration: this.physics.worldGeneration } : acq.ref,
          labelA: res.plan.moveA.label,
          labelB: res.plan.moveB.label,
        };
        this.remoteA = null;
      }
      return;
    }

    if (cmd.kind === 'repeat') {
      if (!this.lastSwapPair) return;
      if (this.cooldownRemainingMs > 0) {
        this.audio.playSwapUiCue('fail');

        return;
      }

      const pair = this.lastSwapPair;
      if (pair.kind === 'self_actor') {
        if (!this.executeActorSelfSwap(pair.actorKey, reducedMotion)) {
          this.lastSwapPair = null;
        }
        return;
      }
      const res =
        pair.kind === 'self'
          ? this.validation.planSelfSwap(pair.target, this.settings)
          : this.validation.planRemoteSwap(pair.a, pair.b, this.settings);

      if (!res.ok) {
        this.audio.playSwapUiCue('fail');
        this.showFeedback(res.label, 760);
        if (res.reason === 'target_lost' || res.reason === 'missing_body') {
          this.lastSwapPair = null;
        }
        return;
      }

      const committed = this.commitPlanAndPresent(res.plan, reducedMotion);
      if (committed) {
        // Refresh stored generations/labels in case a target was reconstructed
        if (pair.kind === 'self') {
          const curEnt = this.physics.entities.get(pair.target.id);
          if (curEnt) {
            pair.target = { id: curEnt.id, generation: curEnt.generation, worldGeneration: this.physics.worldGeneration };
          }
          pair.label = res.plan.moveB.label;
        } else {
          const entA = this.physics.entities.get(pair.a.id);
          const entB = this.physics.entities.get(pair.b.id);
          if (entA) pair.a = { id: entA.id, generation: entA.generation, worldGeneration: this.physics.worldGeneration };
          if (entB) pair.b = { id: entB.id, generation: entB.generation, worldGeneration: this.physics.worldGeneration };
          pair.labelA = res.plan.moveA.label;
          pair.labelB = res.plan.moveB.label;
        }
      }
    }
  }

  private executeActorSelfSwap(key: ActorKey, reducedMotion: boolean): boolean {
    const actor = this.physics.actors?.get(key);
    if (!actor || actor.frozen || actor.collider.handle === this.player.getColliderHandle()) {
      this.audio.playSwapUiCue('fail');
      this.showFeedback('TARGET LOST', 700);
      return false;
    }
    const playerPos = this.player.getCenterPos().clone();
    const playerVel = this.player.getVelocity();
    const actorPos = actor.pos.clone();
    const actorVel = actor.vel.clone();
    const dist = playerPos.distanceTo(actorPos);
    if (dist > this.settings.range) {
      this.audio.playSwapUiCue('fail');
      this.showFeedback('OUT OF RANGE', 700);
      return false;
    }
    if (actor.collider) {
      const upright = { x: 0, y: 0, z: 0, w: 1 };
      const playerCollider = this.player.getCollider();
      const blocked = (position: THREE.Vector3, collider: RAPIER.Collider) =>
        this.physics.world.intersectionWithShape(position, upright,
          collider.shape, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, playerCollider, undefined,
          (candidate) => candidate.handle !== actor.collider.handle);
      actorPos.y += .035;
      playerPos.y += .035;
      if (blocked(actorPos, playerCollider) || blocked(playerPos, actor.collider)) {
        this.audio.playSwapUiCue('fail');
        this.showFeedback('Not enough room to swap', 800);
        return false;
      }
    }

    const nextActorVel =
      this.settings.momentumMode === 'exchange'
        ? playerVel
        : this.settings.momentumMode === 'stabilize'
          ? new THREE.Vector3()
          : actorVel;
    if (!this.physics.actors?.relocate(actor, playerPos, nextActorVel)) {
      this.audio.playSwapUiCue('fail');
      this.showFeedback('TARGET UNAVAILABLE', 700);
      return false;
    }

    this.player.teleportPose(actorPos, {
      supported: false,
      surfaceNormal: new THREE.Vector3(0, 1, 0),
      preserveMomentum: this.settings.momentumMode !== 'stabilize',
      overrideVelocity: this.settings.momentumMode === 'exchange' ? actorVel : undefined,
    });
    this.player.triggerSwapAnimation();

    this.cooldownDurationMs = Math.max(200, this.settings.cooldownSec * 1000);
    this.cooldownRemainingMs = this.cooldownDurationMs;
    this.effects.triggerSwapEffect(
      false,
      reducedMotion ? 0.25 : this.settings.effectIntensity,
      reducedMotion || this.settings.reducedFlashes
    );
    this.audio.playSwapExchange({
      isRemote: false,
      panA: 0,
      distA: 0,
      panB: 0,
      distB: dist,
    });
    return true;
  }

  private commitPlanAndPresent(plan: NonNullable<SwapResolution & { ok: true }>['plan'], reducedMotion: boolean): boolean {
    const playerFeetBefore = this.player.getFeetPosition();
    const commit = () => this.validation.commitPlan(plan, this.settings);
    let res: ReturnType<typeof commit> | undefined;
    if (this.authorize) this.authorize(() => { res = commit(); return res.ok; });
    else res = commit();
    if (!res) return false;
    if (!res.ok) {
      this.audio.playSwapUiCue('fail');
      this.showFeedback(res.label, 760);
      return false;
    }

    const ev: SwapCommitEvent = res.event;
    this.hasSwappedOnce = true;
    this.cooldownDurationMs = this.settings.cooldownSec * 1000;
    this.cooldownRemainingMs = this.cooldownDurationMs;

    this.player.triggerSwapAnimation();
    this.effects.triggerSwapEffect(
      ev.isRemote,
      reducedMotion ? 0.25 : this.settings.effectIntensity,
      reducedMotion || this.settings.reducedFlashes
    );

    this.visuals.spawnCommitSignature(
      ev,
      this.player.character,
      playerFeetBefore,
      this.camera,
      this.player.viewMode === 'first',
      this.settings,
      reducedMotion
    );

    if (!reducedMotion && !this.settings.reducedFlashes && this.settings.effectIntensity > 0.1) {
      const dustAmp = 0.16 * this.settings.effectIntensity;
      if (ev.aOldSlot.kind === 'supported') {
        this.effects.spawnLandingDust(ev.aOldSlot.anchor, dustAmp, 'concrete');
      }
      if (ev.bOldSlot.kind === 'supported') {
        this.effects.spawnLandingDust(ev.bOldSlot.anchor, dustAmp, 'concrete');
      }
    }

    const panA = THREE.MathUtils.clamp(
      this.tmpProj.copy(ev.aOldPos).project(this.camera).x * 0.72,
      -0.85,
      0.85
    );
    const panB = THREE.MathUtils.clamp(
      this.tmpProj.copy(ev.bOldPos).project(this.camera).x * 0.72,
      -0.85,
      0.85
    );
    const distA = this.camera.position.distanceTo(ev.aOldPos);
    const distB = this.camera.position.distanceTo(ev.bOldPos);

    this.audio.playSwapExchange({
      isRemote: ev.isRemote,
      panA,
      distA,
      panB,
      distB,
    });

    return true;
  }

  public getHudSnapshot(): SwapHudSnapshot {
    const onCooldown = this.cooldownRemainingMs > 0;
    const acq = this.latestAcquisition;
    const res = this.latestResolution;

    let reticleLabel = '';
    let reticleTone: SwapHudSnapshot['reticleTone'] = 'neutral';
    let reticleSub = '';

    if (this.remoteA) {
      if (this.remoteA.outOfRangeSinceMs !== null) {
        reticleLabel = `${this.remoteA.label} · Out of range`;
        reticleTone = 'invalid';
      } else if (this.remoteA.obstructed) {
        reticleLabel = `A: ${this.remoteA.label} · Obstructed`;
        reticleTone = 'invalid';
      } else if (acq?.found && acq.entity?.id === this.remoteA.ref.id) {
        reticleLabel = `Deselect A · ${this.remoteA.label}`;
        reticleTone = 'pair';
        reticleSub = 'X Deselect · RMB Cancel';
      } else if (res) {
        if (res.ok) {
          reticleLabel = `${this.remoteA.label} ⇄ ${acq?.label ?? 'Target B'} · ${Math.round(res.plan.distanceFromPlayerB)} m`;
          reticleTone = onCooldown ? 'invalid' : 'pair';
          reticleSub = onCooldown
            ? `Recovering ${(this.cooldownRemainingMs / 1000).toFixed(1)}s`
            : 'X Exchange · RMB Cancel';
        } else {
          reticleLabel = res.label;
          reticleTone = 'invalid';
          reticleSub = 'RMB Cancel A';
        }
      } else if (acq && !acq.found && acq.reason && acq.reason !== 'no_target') {
        reticleLabel = acq.label ? `${acq.label} · ${acq.reasonLabel}` : (acq.reasonLabel ?? '');
        reticleTone = 'invalid';
        reticleSub = 'Select B · RMB Cancel A';
      } else {
        reticleSub = 'Aim at B + X · RMB Cancel A';
      }
    } else if (this.inputPhase === 'self_precision') {
      if (res?.ok) {
        const slotTag = res.plan.moveA.destSlot.kind === 'air' ? 'Airborne' : 'Grounded';
        reticleLabel = `Exchange · ${res.plan.moveB.label} · ${Math.round(res.plan.distanceFromPlayerB)} m`;
        reticleTone = onCooldown ? 'invalid' : 'self';
        reticleSub = onCooldown
          ? `Recovering ${(this.cooldownRemainingMs / 1000).toFixed(1)}s`
          : `Release Q (${slotTag}) · RMB Cancel`;
      } else if (res && !res.ok) {
        reticleLabel = res.label;
        reticleTone = 'invalid';
        reticleSub = 'RMB Cancel';
      } else if (acq && !acq.found) {
        reticleLabel = acq.label && acq.reasonLabel
          ? `${acq.label} · ${acq.reasonLabel}`
          : (acq.reasonLabel ?? 'No target');
        reticleTone = 'invalid';
        reticleSub = 'RMB Cancel';
      }
    } else if (acq) {
      if (acq.found && res?.ok) {
        reticleLabel = `${acq.label} · ${Math.round(acq.distance ?? 0)} m`;
        reticleTone = onCooldown ? 'invalid' : 'self';
      } else if (acq.found && res && !res.ok) {
        reticleLabel = res.label;
        reticleTone = 'invalid';
      } else if (!acq.found && acq.reason && acq.reason !== 'no_target') {
        reticleLabel = acq.label && acq.reasonLabel
          ? `${acq.label} · ${acq.reasonLabel}`
          : (acq.reasonLabel ?? '');
        reticleTone = 'invalid';
      }
    }

    return {
      selfPrecisionAim: this.inputPhase === 'self_precision',
      onCooldown,
      cooldownRemainingSec: this.cooldownRemainingMs / 1000,
      cooldownDurationSec: this.cooldownDurationMs / 1000,
      maxRange: this.settings.range,
      pairSpan: this.settings.pairSpan,
      momentumMode: this.settings.momentumMode,
      slotAlignment: this.settings.slotAlignment,
      hasSwappedOnce: this.hasSwappedOnce,
      isHoldingCarry: this.carry.isHolding(),
      hasRepeatPair: this.lastSwapPair !== null,
      repeatPairLabel: this.lastSwapPair
        ? this.lastSwapPair.kind === 'self' || this.lastSwapPair.kind === 'self_actor'
          ? `You ⇄ ${this.lastSwapPair.label}`
          : `${this.lastSwapPair.labelA} ⇄ ${this.lastSwapPair.labelB}`
        : '',
      lockedA: this.remoteA ? { ...this.remoteA } : null,
      acquisition: acq,
      resolution: res,
      reticleLabel,
      reticleTone,
      reticleSub,
    };
  }
}
