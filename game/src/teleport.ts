import * as THREE from 'three';
import type { PhysicalActor } from './actorInteractions';
import { AudioEngine } from './audio';
import { CONFIG, DEFAULT_TELEPORT_SETTINGS, TeleportSettings } from './config';
import { passengerAtCrosshair, prepareContact, type ContactPassenger, type ContactRules } from './contactRelocation';
import { EffectsManager } from './effects';
import { PhysicalCarrySystem } from './physicalCarry';
import { PhysicsRegistry } from './physics';
import { PlayerController } from './player';
import {
  RelocationIntent,
  RelocationMode,
  RelocationResolution,
  RelocationService,
  ResolvedDestination,
} from './relocation';
import { TeleportEffects } from './teleportEffects';

export interface TeleportFeedback {
  message: string;
  untilMs: number;
}

export interface TeleportHudSnapshot {
  aiming: boolean;
  mode: RelocationMode;
  onCooldown: boolean;
  cooldownRemainingSec: number;
  cooldownDurationSec: number;
  airDistance: number;
  maxRange: number;
  airBlinkEnabled: boolean;
  momentumMode: TeleportSettings['momentumMode'];
  hasBlinkedOnce: boolean;
  isHoldingCarry: boolean;
  playerFeet: THREE.Vector3;
  resolution: RelocationResolution | null;
  statusText: string;
  passengerLabel?: string;
}

interface PendingCommitRequest {
  mode: RelocationMode;
  aimOrigin: THREE.Vector3;
  aimDir: THREE.Vector3;
  airDistance: number;
  resolved?: ResolvedDestination;
}

export class TeleportController {
  public authorize?: (distance: number, passenger: boolean, commit: () => boolean) => boolean;
  public permitsPassenger?: (actor: PhysicalActor) => boolean;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly physics: PhysicsRegistry;
  private readonly player: PlayerController;
  private readonly carry: PhysicalCarrySystem;
  private readonly effects: EffectsManager;
  private readonly audio: AudioEngine;
  public readonly relocation: RelocationService;
  private teleportEffects?: TeleportEffects;
  private readonly createVisuals: () => TeleportEffects;

  private get visuals(): TeleportEffects { return this.teleportEffects ??= this.createVisuals(); }

  public settings: TeleportSettings = { ...DEFAULT_TELEPORT_SETTINGS };
  public hasBlinkedOnce = false;
  public feedback: TeleportFeedback | null = null;

  private inputPhase: 'idle' | 'press_pending' | 'precision_aim' = 'idle';
  private qHeld = false;
  private requireFreshKeydown = false;
  private pressStartMs = 0;

  private cooldownRemainingMs = 0;
  private cooldownDurationMs = 0;
  private airDistance = DEFAULT_TELEPORT_SETTINGS.defaultAirDistance;
  private epoch = 0;

  private pendingCommit: PendingCommitRequest | null = null;
  private latestResolution: RelocationResolution | null = null;
  private lastReticleProbeMs = -1000;
  private lastAimValidityKey = '';
  private lastAimCueMs = -1000;
  private currentMode: RelocationMode = 'surface';
  private passenger?: ContactPassenger;

  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpProj = new THREE.Vector3();

  constructor(
    camera: THREE.PerspectiveCamera,
    physics: PhysicsRegistry,
    player: PlayerController,
    carry: PhysicalCarrySystem,
    effects: EffectsManager,
    audio: AudioEngine,
    createVisuals: () => TeleportEffects
  ) {
    this.camera = camera;
    this.physics = physics;
    this.player = player;
    this.carry = carry;
    this.effects = effects;
    this.audio = audio;
    this.createVisuals = createVisuals;
    this.relocation = new RelocationService(physics, player, carry);
  }

  public configure(settings: TeleportSettings): void {
    const prevDefault = this.settings.defaultAirDistance;
    this.settings = { ...settings };
    if (Math.abs(prevDefault - settings.defaultAirDistance) > 0.01) {
      this.airDistance = settings.defaultAirDistance;
    }
    this.airDistance = THREE.MathUtils.clamp(
      this.airDistance,
      CONFIG.teleport.minAirDistance,
      Math.min(CONFIG.teleport.maxAirDistance, this.settings.range)
    );
  }

  public isAiming(): boolean {
    return this.inputPhase === 'precision_aim' || this.inputPhase === 'press_pending';
  }

  public isPrecisionAiming(): boolean {
    return this.inputPhase === 'precision_aim';
  }

  public getAirDistance(): number {
    return this.airDistance;
  }

  public adjustAirDistance(steps: number): number {
    const maxAir = Math.min(CONFIG.teleport.maxAirDistance, this.settings.range);
    this.airDistance = THREE.MathUtils.clamp(
      Math.round((this.airDistance + steps * CONFIG.teleport.airDistanceStep) / 2) * 2,
      CONFIG.teleport.minAirDistance,
      maxAir
    );
    return this.airDistance;
  }

  public showFeedback(message: string, durationMs = 800): void {
    this.feedback = {
      message,
      untilMs: performance.now() + durationMs,
    };
  }

  public onKeyDownQ(nowMs: number, isRepeat: boolean, blockedByCarryThrow: boolean): void {
    if (isRepeat) return;
    this.qHeld = true;
    if (this.requireFreshKeydown || blockedByCarryThrow) return;
    if (this.inputPhase !== 'idle') return;

    this.pressStartMs = nowMs;
    this.inputPhase = 'press_pending';
    this.lastAimValidityKey = '';
  }

  public onKeyUpQ(nowMs: number, altDown: boolean, isPlaying: boolean): void {
    this.qHeld = false;
    const blocked = this.requireFreshKeydown;
    this.requireFreshKeydown = false;

    if (!isPlaying || blocked || this.inputPhase === 'idle') {
      this.inputPhase = 'idle';
      this.player.setTeleportAim(false);
      return;
    }

    const heldMs = nowMs - this.pressStartMs;
    const isQuick =
      this.inputPhase === 'press_pending' && heldMs < CONFIG.teleport.holdThresholdMs;
    const mode: RelocationMode =
      altDown && this.settings.airBlinkEnabled ? 'air' : 'surface';

    const aimOrigin = this.camera.position.clone();
    const aimDir = this.camera.getWorldDirection(new THREE.Vector3()).normalize();

    this.pendingCommit = {
      mode,
      aimOrigin,
      aimDir,
      airDistance: this.airDistance,
      resolved:
        !isQuick && this.latestResolution?.ok && this.latestResolution.destination.mode === mode
          ? this.latestResolution.destination
          : undefined,
    };

    this.inputPhase = 'idle';
    this.player.setTeleportAim(false);
  }

  public onInstantBlink(altDown: boolean, blockedByCarryThrow: boolean): void {
    if (blockedByCarryThrow) return;
    if (this.inputPhase !== 'idle') {
      this.cancelAim(true);
    }
    const mode: RelocationMode =
      altDown && this.settings.airBlinkEnabled ? 'air' : 'surface';
    this.pendingCommit = {
      mode,
      aimOrigin: this.camera.position.clone(),
      aimDir: this.camera.getWorldDirection(new THREE.Vector3()).normalize(),
      airDistance: this.airDistance,
    };
  }

  public cancelAim(consumePendingRelease = true): void {
    const wasPrecision = this.inputPhase === 'precision_aim';
    this.inputPhase = 'idle';
    this.pendingCommit = null;
    if (consumePendingRelease && this.qHeld) {
      this.requireFreshKeydown = true;
    }
    this.player.setTeleportAim(false);
    this.effects.setTeleportHandAim(false, false);
    this.teleportEffects?.hideAimPreview();
    if (wasPrecision) {
      this.audio.playTeleportAimCue('cancel');
    }
  }

  public suspend(): void {
    this.inputPhase = 'idle';
    this.pendingCommit = null;
    this.qHeld = false;
    this.requireFreshKeydown = false;
    this.passenger = undefined;
    this.player.setTeleportAim(false);
    this.effects.setTeleportHandAim(false, false);
    this.teleportEffects?.hideAimPreview();
  }

  public reset(clearCooldown = true): void {
    this.suspend();
    if (clearCooldown) {
      this.cooldownRemainingMs = 0;
      this.cooldownDurationMs = 0;
    }
    this.airDistance = THREE.MathUtils.clamp(
      this.settings.defaultAirDistance,
      CONFIG.teleport.minAirDistance,
      Math.min(CONFIG.teleport.maxAirDistance, this.settings.range)
    );
    this.latestResolution = null;
    this.feedback = null;
    this.lastAimValidityKey = '';
    this.teleportEffects?.clear();
  }

  public update(
    nowMs: number,
    realDt: number,
    altDown: boolean,
    reducedMotion: boolean
  ): void {
    if (this.cooldownRemainingMs > 0) {
      this.cooldownRemainingMs = Math.max(0, this.cooldownRemainingMs - realDt * 1000);
    }
    if (this.feedback && nowMs >= this.feedback.untilMs) {
      this.feedback = null;
    }

    this.currentMode = altDown && this.settings.airBlinkEnabled ? 'air' : 'surface';

    if (
      this.inputPhase === 'press_pending' &&
      nowMs - this.pressStartMs >= CONFIG.teleport.holdThresholdMs
    ) {
      this.inputPhase = 'precision_aim';
      this.player.setTeleportAim(true);
      this.lastAimCueMs = nowMs;
      this.audio.playTeleportAimCue('enter');
    }

    this.physics.refreshSceneQueries();

    if (this.pendingCommit) {
      const req = this.pendingCommit;
      this.pendingCommit = null;
      this.executeCommit(req, reducedMotion);
    }

    if (this.inputPhase === 'precision_aim') {
      const intent = this.buildLiveIntent(this.currentMode);
      const res = this.relocation.resolve(intent);
      this.latestResolution = res;
      this.lastReticleProbeMs = nowMs;

      const validityKey = res.ok
        ? `ok:${res.destination.mode}:${res.destination.ledgeAssisted ? 'L' : 'S'}`
        : `bad:${res.reason}`;
      if (
        this.lastAimValidityKey &&
        this.lastAimValidityKey !== validityKey &&
        nowMs - this.lastAimCueMs >= 95
      ) {
        this.lastAimCueMs = nowMs;
        this.audio.playTeleportAimCue(res.ok ? 'valid' : 'invalid');
      }
      this.lastAimValidityKey = validityKey;

      const heldSnap = this.carry.getHeldStateSnapshot();
      const heldInfo = heldSnap
        ? { id: heldSnap.id, generation: heldSnap.generation, assembly: heldSnap.assembly }
        : null;
      this.visuals.updateAimPreview(
        true,
        res,
        this.player.character,
        this.player.getCharacterFacingYaw(),
        this.camera,
        heldInfo,
        this.settings,
        reducedMotion
      );
      this.effects.setTeleportHandAim(!this.carry.isHolding(), this.currentMode === 'air');
    } else {
      this.teleportEffects?.hideAimPreview();
      this.effects.setTeleportHandAim(false, false);

      if (nowMs - this.lastReticleProbeMs >= 33) {
        this.lastReticleProbeMs = nowMs;
        const intent = this.buildLiveIntent(this.currentMode);
        this.latestResolution = this.relocation.resolve(intent);
      }
    }

    this.teleportEffects?.update(realDt, this.camera);
  }

  public getHudSnapshot(): TeleportHudSnapshot {
    const onCooldown = this.cooldownRemainingMs > 0;
    const res = this.latestResolution;
    let statusText = '';

    if (onCooldown && this.inputPhase === 'precision_aim') {
      statusText = `Recharging · ${(this.cooldownRemainingMs / 1000).toFixed(1)}s`;
    } else if (res) {
      if (res.ok) {
        const d = res.destination;
        const distStr = `${Math.round(d.distance)} m`;
        const tag = d.ledgeAssisted
          ? 'Ledge ↑'
          : d.mode === 'air'
            ? (this.settings.momentumMode === 'preserve' ? 'Airborne ↓ · Mom.' : 'Airborne ↓')
            : (this.settings.momentumMode === 'preserve' ? `${d.surfaceLabel} · Mom.` : d.surfaceLabel);
        statusText = `${distStr} · ${tag}`;
      } else if (this.inputPhase === 'precision_aim') {
        statusText = res.distance !== undefined && res.reason === 'out_of_range'
          ? `Out of range · ${Math.round(res.distance)} m`
          : res.label;
      }
    }

    return {
      aiming: this.inputPhase === 'precision_aim',
      mode: this.currentMode,
      onCooldown,
      cooldownRemainingSec: this.cooldownRemainingMs / 1000,
      cooldownDurationSec: this.cooldownDurationMs / 1000,
      airDistance: this.airDistance,
      maxRange: this.settings.range,
      airBlinkEnabled: this.settings.airBlinkEnabled,
      momentumMode: this.settings.momentumMode,
      hasBlinkedOnce: this.hasBlinkedOnce,
      isHoldingCarry: this.carry.isHolding(),
      playerFeet: this.player.getFeetPosition(),
      resolution: res,
      statusText,
      passengerLabel: this.passenger?.label,
    };
  }

  public togglePassenger(clear: boolean): void {
    const candidate = !clear && this.settings.carryTeleportEnabled ? passengerAtCrosshair(this.physics, this.player) : undefined;
    const previous = this.passenger;
    const same = candidate && previous && ('key' in candidate ?
      'key' in previous && candidate.key === previous.key :
      'ref' in previous && candidate.ref.id === previous.ref.id);
    if (same || !candidate && previous) {
      this.passenger = undefined;
      return;
    }
    if (!candidate) {
      if (!clear) this.showFeedback(this.settings.carryTeleportEnabled ? 'Aim at a nearby passenger' : 'Passenger travel disabled');
      return;
    }
    const selection = prepareContact(this.physics, this.player, this.contactRules(candidate));
    if ('error' in selection) {
      this.showFeedback(selection.error!);
      return;
    }
    this.passenger = candidate;
    this.audio.playTeleportAimCue('valid');
  }

  private contactRules(passenger: ContactPassenger): ContactRules {
    return { passenger, maxMass: this.settings.passengerMaxMass, maxDimension: this.settings.passengerMaxDimension,
      permitsActor: (actor) => this.permitsPassenger?.(actor) ?? false };
  }

  private activeContactRules(): ContactRules | undefined {
    const passenger = this.passenger;
    if (!passenger || !this.settings.carryTeleportEnabled) return;
    if ('ref' in passenger && this.carry.getHeldEntity()?.id === passenger.ref.id) return;
    return this.contactRules(passenger);
  }

  private buildLiveIntent(mode: RelocationMode): RelocationIntent {
    const origin = this.camera.position.clone();
    const dir = this.camera.getWorldDirection(this.tmpDir).normalize();
    return {
      mode,
      aimOrigin: origin,
      aimDir: dir,
      airDistance: this.airDistance,
      maxRange: this.settings.range,
      ledgeAssist: this.settings.ledgeAssistEnabled,
      carryEnabled: this.settings.carryTeleportEnabled,
      contact: this.activeContactRules(),
      epoch: this.epoch,
    };
  }

  private executeCommit(req: PendingCommitRequest, reducedMotion: boolean): void {
    if (this.cooldownRemainingMs > 0) {
      this.audio.playTeleportFail();
      return;
    }

    const intent: RelocationIntent = {
      mode: req.mode,
      aimOrigin: req.aimOrigin,
      aimDir: req.aimDir,
      airDistance: req.airDistance,
      maxRange: this.settings.range,
      ledgeAssist: this.settings.ledgeAssistEnabled,
      carryEnabled: this.settings.carryTeleportEnabled,
      contact: this.activeContactRules(),
      epoch: ++this.epoch,
    };

    const preserveMomentum = this.settings.momentumMode === 'preserve';
    const originFacingYaw = this.player.getCharacterFacingYaw();

    let targetDest: ResolvedDestination | undefined = req.resolved;
    if (!targetDest) {
      const fresh = this.relocation.resolve(intent);
      if (!fresh.ok) {
        this.audio.playTeleportFail();
        this.showFeedback(fresh.label, 720);
        return;
      }
      targetDest = fresh.destination;
    }

    const destination = targetDest;
    const commit = () => this.relocation.commit(destination, intent, { preserveMomentum });
    let result: ReturnType<typeof commit> | undefined;
    if (this.authorize) this.authorize(destination.distance, !!intent.contact, () => {
      result = commit();
      return result.ok;
    });
    else result = commit();
    if (!result) return;
    if (!result.ok || !result.destination || !result.originCenter || !result.originFeet) {
      this.audio.playTeleportFail();
      this.showFeedback(result.label ?? 'Destination unavailable', 720);
      return;
    }

    const dest = result.destination;
    this.hasBlinkedOnce = true;
    this.cooldownDurationMs = this.settings.cooldownSec * 1000;
    this.cooldownRemainingMs = this.cooldownDurationMs;

    this.player.triggerTeleportAnimation();
    this.effects.triggerTeleportEffect(
      reducedMotion ? 0.2 : this.settings.effectIntensity,
      reducedMotion || this.settings.reducedFlashes
    );

    this.visuals.spawnTeleportSignature(
      result.originCenter,
      result.originFeet,
      originFacingYaw,
      this.player.character,
      dest,
      this.camera,
      this.player.viewMode === 'first',
      this.settings,
      reducedMotion
    );
    if (result.passengerMove) {
      const { origin, position, radius } = result.passengerMove;
      this.visuals.spawnPassengerFold(origin, position, radius, this.settings.effectIntensity, reducedMotion);
    }

    if (!reducedMotion && !this.settings.reducedFlashes) {
      if (result.originGrounded) {
        this.effects.spawnLandingDust(result.originFeet, 0.16 * this.settings.effectIntensity, 'concrete');
      }
      if (dest.supported) {
        this.effects.spawnLandingDust(dest.feet, 0.22 * this.settings.effectIntensity, 'concrete');
      }
    }

    const proj = this.tmpProj.copy(result.originCenter).project(this.camera);
    const originPan = THREE.MathUtils.clamp(proj.x * 0.65, -0.85, 0.85);
    const originCamDist = this.camera.position.distanceTo(result.originCenter);
    this.audio.playTeleportBlink(
      originPan,
      originCamDist,
      dest.mode === 'air',
      dest.distance
    );
  }
}
