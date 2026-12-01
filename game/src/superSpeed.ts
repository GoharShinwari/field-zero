import * as THREE from 'three';
import { CONFIG, DEFAULT_SUPER_SPEED_SETTINGS, PropMaterialKind, SuperSpeedSettings } from './config';

export type PerceptionPhase = 'off' | 'entering' | 'active' | 'exiting';
export type SpeedSupportMode = 'grounded' | 'airborne' | 'wallRun' | 'waterRun';
export type SpeedIntent = 'idle' | 'walk' | 'sprint' | 'brake';
export type CarryWeightClass = 'none' | 'light' | 'medium' | 'heavy';

export interface SuperSpeedEvent {
  kind:
    | 'perception_enter'
    | 'perception_exit'
    | 'threshold'
    | 'brake'
    | 'jump'
    | 'land'
    | 'wall_step'
    | 'water_splash'
    | 'footstep';
  position: THREE.Vector3;
  direction: THREE.Vector3;
  strength: number;
  surface?: PropMaterialKind | 'water' | 'grass';
}

export class PerceptionController {
  public phase: PerceptionPhase = 'off';
  public blend = 0; // 0 = 100% normal world, 1 = target perceptionScale
  public scale = 1.0;
  public targetScale: number = DEFAULT_SUPER_SPEED_SETTINGS.perceptionScale;
  public durationLimitSec = 0;
  public remainingSec = 0;
  public justEntered = false;
  public justExited = false;
  public pulseAge = 1;

  public isActiveOrEntering(): boolean {
    return this.phase === 'entering' || this.phase === 'active';
  }

  public isSlowed(): boolean {
    return this.blend > 0.01 || this.phase !== 'off';
  }

  public configure(settings: SuperSpeedSettings): void {
    this.targetScale = THREE.MathUtils.clamp(settings.perceptionScale, 0.01, 0.5);
    this.durationLimitSec = Math.max(0, settings.perceptionDurationSec);
    if (this.durationLimitSec === 0) {
      this.remainingSec = 0;
    } else if (this.isActiveOrEntering() && this.remainingSec <= 0) {
      this.remainingSec = this.durationLimitSec;
    }
  }

  public toggle(settings: SuperSpeedSettings): boolean {
    this.configure(settings);
    if (this.isActiveOrEntering()) {
      this.exit();
      return false;
    }
    this.enter(settings);
    return true;
  }

  public enter(settings: SuperSpeedSettings): void {
    this.configure(settings);
    this.phase = 'entering';
    this.justEntered = true;
    this.pulseAge = 0;
    if (this.durationLimitSec > 0) {
      this.remainingSec = this.durationLimitSec;
    }
  }

  public exit(): void {
    if (this.phase === 'off' || this.phase === 'exiting') return;
    this.phase = 'exiting';
    this.justExited = true;
    this.pulseAge = 0;
  }

  public reset(): void {
    this.phase = 'off';
    this.blend = 0;
    this.scale = 1.0;
    this.remainingSec = 0;
    this.justEntered = false;
    this.justExited = false;
    this.pulseAge = 1;
  }

  public step(realDt: number): number {
    this.justEntered = false;
    this.justExited = false;
    this.pulseAge = Math.min(1, this.pulseAge + realDt / 0.24);

    const enterSec = CONFIG.superSpeed.perceptionEnterSec;
    const exitSec = CONFIG.superSpeed.perceptionExitSec;

    if (this.phase === 'entering') {
      this.blend = Math.min(1, this.blend + realDt / Math.max(0.01, enterSec));
      if (this.blend >= 1) {
        this.phase = 'active';
      }
    } else if (this.phase === 'active') {
      this.blend = 1;
      if (this.durationLimitSec > 0) {
        this.remainingSec = Math.max(0, this.remainingSec - realDt);
        if (this.remainingSec <= 0) {
          this.exit();
        }
      }
    } else if (this.phase === 'exiting') {
      this.blend = Math.max(0, this.blend - realDt / Math.max(0.01, exitSec));
      if (this.blend <= 0) {
        this.phase = 'off';
        this.remainingSec = 0;
      }
    } else {
      this.blend = 0;
    }

    // Smoothstep blend on logarithmic perception curve so 100% -> 3% feels smooth across frames
    const t = this.blend * this.blend * (3 - 2 * this.blend);
    const logTarget = Math.log(this.targetScale);
    this.scale = THREE.MathUtils.clamp(Math.exp(logTarget * t), 0.01, 1.0);
    if (this.blend === 0) this.scale = 1.0;
    return this.scale;
  }
}

export class SuperSpeedMotion {
  public readonly perception = new PerceptionController();
  public settings: SuperSpeedSettings = { ...DEFAULT_SUPER_SPEED_SETTINGS };

  public supportMode: SpeedSupportMode = 'grounded';
  public intent: SpeedIntent = 'idle';

  public readonly velocity = new THREE.Vector3();
  public readonly desiredVelocity = new THREE.Vector3();
  public readonly acceleration = new THREE.Vector3();
  public readonly resolvedVelocity = new THREE.Vector3();

  public horizSpeed = 0;
  public totalSpeed = 0;
  public desiredSpeed = 0;
  public stepCycleDist = 0;
  public thresholdStage = 0; // 0: <28, 1: >=28, 2: >=50
  public brakeSoundCooldown = 0;

  public wallActive = false;
  public wallMode: 'horizontal' | 'vertical' = 'horizontal';
  public wallSide: -1 | 0 | 1 = 0; // -1 = wall on left, +1 = wall on right, 0 = front/vertical
  public readonly wallNormal = new THREE.Vector3();
  public readonly wallTangent = new THREE.Vector3();
  public wallColliderHandle = -1;
  public wallTimeRemaining = 0;
  public wallReattachCooldown = 0;

  public waterActive = false;
  public waterSurfaceY = CONFIG.world.waterLevel;
  public waterStepDist = 0;

  public carryWeightClass: CarryWeightClass = 'none';
  public carryBlockingForward = false;

  public lastSweepCount = 0;
  public lastImpactLabel = 'None';
  public readonly events: SuperSpeedEvent[] = [];

  public reset(): void {
    this.perception.reset();
    this.supportMode = 'grounded';
    this.intent = 'idle';
    this.velocity.set(0, 0, 0);
    this.desiredVelocity.set(0, 0, 0);
    this.acceleration.set(0, 0, 0);
    this.resolvedVelocity.set(0, 0, 0);
    this.horizSpeed = 0;
    this.totalSpeed = 0;
    this.desiredSpeed = 0;
    this.stepCycleDist = 0;
    this.thresholdStage = 0;
    this.brakeSoundCooldown = 0;
    this.clearWallRun(false);
    this.waterActive = false;
    this.waterStepDist = 0;
    this.carryWeightClass = 'none';
    this.carryBlockingForward = false;
    this.lastSweepCount = 0;
    this.lastImpactLabel = 'None';
    this.events.length = 0;
  }

  public clearWallRun(applyCooldown = true): void {
    this.wallActive = false;
    this.wallMode = 'horizontal';
    this.wallSide = 0;
    this.wallColliderHandle = -1;
    this.wallTimeRemaining = 0;
    if (applyCooldown) {
      this.wallReattachCooldown = CONFIG.superSpeed.wallReattachCooldownSec;
    } else {
      this.wallReattachCooldown = 0;
    }
  }

  public getWalkCap(): number {
    return this.perception.isActiveOrEntering()
      ? this.settings.perceptionWalkSpeed
      : CONFIG.player.walkSpeed;
  }

  public getSprintCap(): number {
    const base = this.settings.maxSprintSpeed;
    let capped = base;
    if (this.carryWeightClass === 'light') {
      capped = base * CONFIG.carry.lightSpeedCapMult;
    } else if (this.carryWeightClass === 'medium' || this.carryWeightClass === 'heavy') {
      capped = base * CONFIG.carry.mediumSpeedCapMult;
    }
    return Math.max(this.getWalkCap(), capped);
  }

  public getDisplaySpeedCap(): number {
    return this.settings.maxSprintSpeed;
  }

  public emit(
    kind: SuperSpeedEvent['kind'],
    position: THREE.Vector3,
    direction: THREE.Vector3,
    strength: number,
    surface?: SuperSpeedEvent['surface']
  ): void {
    this.events.push({
      kind,
      position: position.clone(),
      direction: direction.lengthSq() > 1e-6 ? direction.clone().normalize() : new THREE.Vector3(0, 0, -1),
      strength: THREE.MathUtils.clamp(strength, 0, 1),
      surface,
    });
  }
}
