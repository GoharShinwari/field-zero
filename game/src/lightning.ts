import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import type { DamageSource } from './actorInteractions';
import { AudioEngine } from './audio';
import { ElementalPoseInput } from './character';
import { DEFAULT_LIGHTNING_SETTINGS, LightningSettings } from './config';
import { EffectsManager } from './effects';
import {
  applyBoundedImpulse,
  getEntityMass,
  hasLineOfSight,
  isEntityAnchored,
  querySphereCandidates,
  radialFalloff,
  sweepRayFirstSolid,
} from './forces';
import { LightningEffects } from './lightningEffects';
import { MaterialStateRegistry, MaterialStepEvent } from './materialState';
import { PhysicsRegistry, SliceableEntity } from './physics';
import { PlayerController } from './player';
import { waterAt } from './terrain';
import { WaterFlowSystem } from './waterFlow';

export interface LightningHudSnapshot {
  phase: string;
  chargedCount: number;
  lastChainHops: number;
  skyAiming: boolean;
  skyValid: boolean;
  skyReason: string;
  continuousActive: boolean;
  reticleLabel: string;
  reticleTone: '' | 'ready' | 'locked' | 'blocked';
  reticleSub: string;
  feedback?: { message: string; untilMs: number };
}

interface PendingSkyStrike {
  target: THREE.Vector3;
  normal: THREE.Vector3;
  radius: number;
  timer: number;
  seed: number;
}

const UP = new THREE.Vector3(0, 1, 0);
const HOLD_THRESHOLD_MS = 180;
const CONTINUOUS_TICK_SEC = 0.125; // ~8 Hz effect ticks
const JITTER_INTERVAL_SEC = 1 / 18; // ~18 Hz jitter

export class LightningController {
  public power?: import('./combatRules').PowerGate;
  private readonly damageSource: DamageSource = { kind: 'electric', faction: 'player', technique: 'lightning' };
  private readonly camera: THREE.PerspectiveCamera;
  private readonly physics: PhysicsRegistry;
  private readonly player: PlayerController;
  private readonly materialState: MaterialStateRegistry;
  private readonly waterFlow: WaterFlowSystem;
  private readonly effects: EffectsManager;
  private readonly audio: AudioEngine;
  private readonly getFx: () => LightningEffects;
  private readonly getEnvWetness: () => number;

  private settings: LightningSettings = { ...DEFAULT_LIGHTNING_SETTINGS };
  private active = false;
  private reducedFlashes = false;

  private lmbDownMs = -1;
  private lmbHeld = false;
  private continuousActive = false;
  private continuousTickTimer = 0;
  private jitterTimer = 0;
  private continuousSeed = 101;
  private castCooldownSec = 0;

  private skyAiming = false;
  private skyTarget = new THREE.Vector3();
  private skyNormal = new THREE.Vector3(0, 1, 0);
  private skyValid = false;
  private skyReason = '';
  private pendingStrikes: PendingSkyStrike[] = [];

  private lastChainHops = 0;
  private castSeed = 17;
  private poseAction: ElementalPoseInput['action'] = 'idle';
  private poseAge = 10;
  public feedback?: { message: string; untilMs: number };

  private readonly camOrigin = new THREE.Vector3();
  private readonly camDir = new THREE.Vector3();
  private readonly eyePos = new THREE.Vector3();
  private readonly handPos = new THREE.Vector3();
  private readonly tmpProj = new THREE.Vector3();

  constructor(
    camera: THREE.PerspectiveCamera,
    physics: PhysicsRegistry,
    player: PlayerController,
    materialState: MaterialStateRegistry,
    waterFlow: WaterFlowSystem,
    effects: EffectsManager,
    audio: AudioEngine,
    getFx: () => LightningEffects,
    getEnvWetness: () => number
  ) {
    this.camera = camera;
    this.physics = physics;
    this.player = player;
    this.materialState = materialState;
    this.waterFlow = waterFlow;
    this.effects = effects;
    this.audio = audio;
    this.getFx = getFx;
    this.getEnvWetness = getEnvWetness;
  }

  public configure(settings: LightningSettings, globalReducedFlashes = false): void {
    this.settings = { ...settings };
    this.reducedFlashes = settings.reducedFlashes || globalReducedFlashes;
  }

  public setActive(active: boolean): void {
    this.active = active;
    if (!active) {
      this.suspend();
      this.getFx().clear();
    }
  }

  public showFeedback(message: string, durationMs = 900): void {
    this.feedback = { message, untilMs: performance.now() + durationMs };
  }

  public suspend(): void {
    this.lmbHeld = false;
    this.lmbDownMs = -1;
    this.continuousActive = false;
    this.continuousTickTimer = 0;
    this.skyAiming = false;
    this.audio.setLightningLoop(false);
    this.getFx().setSustainedArc(false);
    this.getFx().updateSkyPreview(false);
    this.player.setElementalPose(undefined);
  }

  public reset(): void {
    this.suspend();
    this.pendingStrikes.length = 0;
    this.castCooldownSec = 0;
    this.lastChainHops = 0;
    this.poseAction = 'idle';
    this.poseAge = 10;
    this.feedback = undefined;
    this.getFx().clear();
  }

  public onMouseDown(button: number): void {
    if (!this.active) return;
    if (button === 2) {
      if (this.skyAiming) {
        this.skyAiming = false;
        this.getFx().updateSkyPreview(false);
        return;
      }
      if (this.castCooldownSec > 0) return;
      this.castChainLightning();
      this.castCooldownSec = this.settings.debounceSec;
    } else if (button === 0) {
      this.lmbHeld = true;
      this.lmbDownMs = performance.now();
    }
  }

  public onMouseUp(button: number, playing: boolean): void {
    if (button !== 0) return;
    const heldMs = this.lmbDownMs >= 0 ? performance.now() - this.lmbDownMs : 999;
    this.lmbHeld = false;
    this.lmbDownMs = -1;

    if (this.continuousActive) {
      this.continuousActive = false;
      this.audio.setLightningLoop(false);
      this.getFx().setSustainedArc(false);
    } else if (playing && heldMs < HOLD_THRESHOLD_MS && this.castCooldownSec <= 0) {
      this.castLightningBolt();
      this.castCooldownSec = this.settings.debounceSec;
    }
  }

  public onKeyDownQ(_nowMs: number, repeat: boolean): void {
    if (!this.active || repeat) return;
    this.skyAiming = true;
  }

  public onKeyUpQ(_nowMs: number, playing: boolean): void {
    if (!this.skyAiming) return;
    this.skyAiming = false;
    this.getFx().updateSkyPreview(false);
    if (!playing) return;
    if (this.castCooldownSec > 0) return;
    this.commitSkyStrike();
  }

  public onKeyDownX(repeat: boolean): void {
    if (!this.active || repeat || this.castCooldownSec > 0) return;
    this.castElectricalPulse();
    this.castCooldownSec = this.settings.debounceSec;
  }

  private updateOrigins(): void {
    this.player.getCameraOriginAndDir(this.camOrigin, this.camDir);
    this.player.getEyePosition(this.eyePos);
    if (this.player.viewMode === 'first') {
      const right = new THREE.Vector3().crossVectors(this.camDir, UP).normalize();
      this.handPos
        .copy(this.camOrigin)
        .addScaledVector(this.camDir, 0.52)
        .addScaledVector(right, 0.24)
        .addScaledVector(UP, -0.18);
    } else {
      this.player.character.getCastHandWorldPosition(this.handPos);
    }
  }

  private spatialPan(pos: THREE.Vector3): { pan: number; dist: number } {
    this.tmpProj.copy(pos).project(this.camera);
    return {
      pan: THREE.MathUtils.clamp(this.tmpProj.x * 0.65, -0.85, 0.85),
      dist: this.camera.position.distanceTo(pos),
    };
  }

  private computeConductivity(entity: SliceableEntity): number {
    const surface = entity.environmentMaterial?.surface ?? (entity.kind === 'concrete' ? 'stone' : entity.kind);
    const st = this.materialState.getState(entity.id);
    const moisture = st?.moisture ?? 0;
    const inWater = waterAt(entity.currPos.x, entity.currPos.z) !== null || (this.waterFlow.sampleSurfaceAt(entity.currPos.x, entity.currPos.z)?.depth ?? 0) > 0.02;
    const rainWet = this.getEnvWetness();

    let base =
      surface === 'metal'
        ? 1.0
        : surface === 'ice'
          ? 0.28
          : surface === 'stone' || surface === 'plaster'
            ? 0.20
            : 0.14;
    const wetBoost = Math.min(0.85, moisture * 0.72 + (inWater ? 0.62 : 0) + rainWet * 0.25);
    const weighted = base + (1 - base) * wetBoost;
    return THREE.MathUtils.clamp(weighted * this.settings.conductivityWeight, 0.08, 1.8);
  }

  private isWetNode(pos: THREE.Vector3): boolean {
    if (waterAt(pos.x, pos.z) !== null) return true;
    const sample = this.waterFlow.sampleSurfaceAt(pos.x, pos.z);
    return !!sample && sample.depth > 0.018;
  }

  private aimHit(maxRange: number): {
    point: THREE.Vector3;
    normal: THREE.Vector3;
    entity: SliceableEntity | null;
    distance: number;
    hit: boolean;
    collider?: RAPIER.Collider;
  } {
    this.updateOrigins();
    const camToEye = this.camOrigin.distanceTo(this.eyePos);
    const hit = sweepRayFirstSolid(
      this.physics,
      this.camOrigin,
      this.camDir,
      maxRange + camToEye,
      this.player.getCollider(),
      this.player.getBody()
    );
    if (!hit) {
      const end = this.camOrigin.clone().addScaledVector(this.camDir, maxRange + camToEye);
      return { point: end, normal: this.camDir.clone().negate(), entity: null, distance: maxRange, hit: false };
    }
    const distEye = this.eyePos.distanceTo(hit.point);
    if (distEye > maxRange) {
      const clamped = this.eyePos.clone().addScaledVector(
        hit.point.clone().sub(this.eyePos).normalize(),
        maxRange
      );
      return { point: clamped, normal: this.camDir.clone().negate(), entity: null, distance: maxRange, hit: false };
    }
    // Verify character-eye LOS so camera cannot clip around walls
    if (
      !hasLineOfSight(this.physics, this.eyePos, hit.point, {
        playerCollider: this.player.getCollider(),
        playerBody: this.player.getBody(),
        targetEntityId: hit.entity?.id,
      })
    ) {
      const eyeHit = sweepRayFirstSolid(
        this.physics,
        this.eyePos,
        hit.point.clone().sub(this.eyePos).normalize(),
        distEye,
        this.player.getCollider(),
        this.player.getBody()
      );
      if (eyeHit) {
        return {
          point: eyeHit.point,
          normal: eyeHit.normal,
          entity: eyeHit.entity,
          distance: eyeHit.distance,
          hit: true,
          collider: eyeHit.collider,
        };
      }
    }
    return { point: hit.point, normal: hit.normal, entity: hit.entity, distance: distEye, hit: true, collider: hit.collider };
  }

  private applyElectricHitToEntity(
    entity: SliceableEntity,
    hitPoint: THREE.Vector3,
    _hitNormal: THREE.Vector3,
    dir: THREE.Vector3,
    options: {
      chargeAmount: number;
      heatAmount: number;
      impulseDv: number;
      damageAmount: number;
      allowFracture: boolean;
      fxIntensity: number;
    }
  ): void {
    const fx = this.getFx();
    const strength = this.settings.chargeStrength;
    const matEvents: MaterialStepEvent[] = [];
    this.materialState.addCharge(
      entity,
      options.chargeAmount * strength,
      options.heatAmount * strength,
      matEvents
    );
    for (const ev of matEvents) {
      if (ev.kind === 'ignite') this.audio.playFireCast('ignite');
      else if (ev.kind === 'steam') this.audio.playFireCast('hiss');
    }

    const surface = entity.environmentMaterial?.surface ?? (entity.kind === 'concrete' ? 'stone' : entity.kind);
    const isMetal = surface === 'metal';
    const sparkColor = isMetal ? 0xffe49c : 0x9ac4ff;
    fx.spawnSparks(hitPoint, isMetal ? 12 : 6, isMetal ? 7.5 : 4.5, sparkColor);

    if (!isEntityAnchored(this.physics, entity)) {
      const mass = getEntityMass(entity);
      const dv = Math.min(5.0 * strength, options.impulseDv * strength * (isMetal ? 1.2 : 0.9));
      const j = dir.clone().addScaledVector(UP, 0.24).normalize().multiplyScalar(mass * dv);
      applyBoundedImpulse(entity, j, hitPoint, 7.5, 24);
    }

    if (options.damageAmount > 0.01) {
      const res = this.physics.applyEnvironmentalDamage(entity, hitPoint, options.damageAmount * strength, {
        allowDetach: options.allowFracture,
        wakeVel: dir.clone().multiplyScalar(1.6).addScaledVector(UP, 0.5),
        impactGeneration: entity.impactGeneration + 1,
      });
      if (res.detached && res.collapsePositions.length > 0) {
        this.audio.playStructuralCollapse();
        for (const p of res.collapsePositions.slice(0, 4)) {
          this.effects.spawnLandingDust(p, 0.35, entity.kind);
        }
      }
    }
  }

  private castLightningBolt(): void {
    if (this.power && this.power() === undefined) return;
    const aim = this.aimHit(this.settings.range);
    const fx = this.getFx();
    const seed = ++this.castSeed;
    const dir = aim.point.clone().sub(this.handPos).normalize();
    const intScale = this.settings.effectIntensity;

    fx.spawnBolt(this.handPos, aim.point, seed, {
      subdivisions: 4,
      jitterRatio: this.reducedFlashes ? 0.08 : 0.14,
      baseRadius: 0.024,
      branchCount: 3,
      duration: 0.13,
      intensity: intScale,
    });

    const { pan, dist } = this.spatialPan(aim.point);
    this.audio.playLightningCue('bolt', dist, pan);
    this.poseAction = 'snap';
    this.poseAge = 0;

    if (aim.hit) {
      const actor = aim.collider && this.physics.actors?.fromCollider(aim.collider);
      if (actor) this.physics.actors?.hit(actor, dir.clone().multiplyScalar(7.6).addScaledVector(UP, 2.2),
        32 * this.settings.chargeStrength, this.handPos, this.damageSource);
      fx.spawnShockRing(aim.point, aim.normal, 0.85, 0.18, 0xa8c2ff);
      fx.triggerLightFlash(aim.point, 2.2 * intScale, 0.12, this.reducedFlashes);
      if (aim.entity) {
        this.applyElectricHitToEntity(aim.entity, aim.point, aim.normal, dir, {
          chargeAmount: 0.55,
          heatAmount: 0.14,
          impulseDv: 4.5,
          damageAmount: 0.32,
          allowFracture: false,
          fxIntensity: intScale,
        });
      } else {
        fx.spawnSparks(aim.point, 6, 4.2);
      }
      if (this.isWetNode(aim.point)) {
        this.electrifyWaterPatch(aim.point, 5.5, 0.45);
      }
    }
  }

  private electrifyWaterPatch(center: THREE.Vector3, maxRadius: number, chargePower: number): void {
    const fx = this.getFx();
    const nearby = querySphereCandidates(this.physics, center, maxRadius, {
      requireDynamic: false,
      excludeHeld: false,
      maxCandidates: 10,
    });
    let sparks = 0;
    for (const c of nearby) {
      if (!this.isWetNode(c.entity.currPos)) continue;
      this.materialState.addCharge(c.entity, chargePower * this.settings.chargeStrength, 0.06);
      if (sparks < 4) {
        fx.spawnBolt(center, c.entity.currPos, ++this.castSeed, {
          subdivisions: 3,
          jitterRatio: 0.12,
          baseRadius: 0.013,
          branchCount: 1,
          duration: 0.12,
          intensity: this.settings.effectIntensity * 0.75,
        });
        sparks++;
      }
    }
    fx.spawnShockRing(center, UP, Math.min(4.2, maxRadius * 0.7), 0.24, 0x7fd8ff);
  }

  private castChainLightning(): void {
    if (this.power && this.power(1.5) === undefined) return;
    const initialRange = Math.min(this.settings.range, 35);
    const aim = this.aimHit(initialRange);
    const fx = this.getFx();
    const intScale = this.settings.effectIntensity;

    this.poseAction = 'snap';
    this.poseAge = 0;

    if (!aim.hit) {
      fx.spawnBolt(this.handPos, aim.point, ++this.castSeed, {
        subdivisions: 4,
        jitterRatio: 0.15,
        baseRadius: 0.022,
        branchCount: 3,
        duration: 0.13,
        intensity: intScale,
      });
      this.audio.playLightningCue('bolt', aim.distance, 0);
      this.lastChainHops = 0;
      return;
    }

    const visited = new Set<number>();
    const hops: { from: THREE.Vector3; to: THREE.Vector3; entity: SliceableEntity | null }[] = [];
    let currentPoint = aim.point.clone();
    let currentEntity = aim.entity;
    let power = 1.0;

    if (currentEntity) {
      visited.add(currentEntity.id);
      this.applyElectricHitToEntity(
        currentEntity,
        aim.point,
        aim.normal,
        aim.point.clone().sub(this.handPos).normalize(),
        {
          chargeAmount: 0.65,
          heatAmount: 0.16,
          impulseDv: 4.8,
          damageAmount: 0.36,
          allowFracture: false,
          fxIntensity: intScale,
        }
      );
    } else {
      fx.spawnSparks(aim.point, 7, 4.5);
    }
    hops.push({ from: this.handPos.clone(), to: aim.point.clone(), entity: currentEntity });

    const maxHops = this.settings.chainCount;
    const hopRadius = 8.0;
    const atten = 0.65;

    for (let hop = 0; hop < maxHops; hop++) {
      const originWet = this.isWetNode(currentPoint);
      const candidates = querySphereCandidates(this.physics, currentPoint, hopRadius, {
        requireDynamic: false,
        excludeEntityIds: visited,
        excludeHeld: false,
        maxCandidates: 24,
      });

      let best: { entity: SliceableEntity; score: number; dist: number } | null = null;
      for (const cand of candidates) {
        const ent = cand.entity;
        if (visited.has(ent.id)) continue;
        // Must have unobstructed path (no chaining through intact walls)
        if (
          !hasLineOfSight(this.physics, currentPoint, ent.currPos, {
            playerCollider: this.player.getCollider(),
            playerBody: this.player.getBody(),
            targetEntityId: ent.id,
            staticOnly: false,
          })
        ) {
          continue;
        }
        const cond = this.computeConductivity(ent) * (originWet && this.isWetNode(ent.currPos) ? 1.35 : 1.0);
        const distFalloff = radialFalloff(cand.surfaceDistance, hopRadius);
        const score = cond * (0.35 + 0.65 * distFalloff);
        if (
          !best ||
          score > best.score + 1e-5 ||
          (Math.abs(score - best.score) <= 1e-5 &&
            (cand.distance < best.dist - 1e-4 || (Math.abs(cand.distance - best.dist) <= 1e-4 && ent.id < best.entity.id)))
        ) {
          best = { entity: ent, score, dist: cand.distance };
        }
      }

      if (!best) break;
      power *= atten;
      const nextEnt = best.entity;
      visited.add(nextEnt.id);
      const nextPoint = nextEnt.currPos.clone();
      const segDir = nextPoint.clone().sub(currentPoint).normalize();

      this.applyElectricHitToEntity(nextEnt, nextPoint, segDir.clone().negate(), segDir, {
        chargeAmount: 0.65 * power,
        heatAmount: 0.14 * power,
        impulseDv: 4.5 * power,
        damageAmount: 0.3 * power,
        allowFracture: false,
        fxIntensity: intScale * power,
      });

      hops.push({ from: currentPoint.clone(), to: nextPoint.clone(), entity: nextEnt });
      currentPoint = nextPoint;
      currentEntity = nextEnt;
    }

    for (let i = 0; i < hops.length; i++) {
      const h = hops[i];
      const w = i === 0 ? 0.025 : Math.max(0.011, 0.022 * Math.pow(0.84, i));
      fx.spawnBolt(h.from, h.to, ++this.castSeed, {
        subdivisions: i === 0 ? 4 : 3,
        jitterRatio: this.reducedFlashes ? 0.08 : 0.14,
        baseRadius: w,
        branchCount: i === 0 ? 3 : 1,
        duration: 0.16,
        intensity: intScale * Math.pow(0.9, i),
        coronaColor: i === 0 ? 0x7b9cff : 0x9ab8ff,
      });
    }

    if (this.isWetNode(aim.point)) {
      this.electrifyWaterPatch(aim.point, 5.5, 0.42);
    }

    this.lastChainHops = Math.max(0, hops.length - 1);
    const { pan, dist } = this.spatialPan(aim.point);
    this.audio.playLightningCue('chain', dist, pan, hops.length);
    fx.triggerLightFlash(aim.point, 2.5 * intScale, 0.14, this.reducedFlashes);
  }

  private evaluateSkyTarget(): {
    point: THREE.Vector3;
    normal: THREE.Vector3;
    valid: boolean;
    reason: string;
  } {
    this.updateOrigins();
    const skyRange = Math.max(this.settings.range, 55);
    const camToEye = this.camOrigin.distanceTo(this.eyePos);
    const hit = sweepRayFirstSolid(
      this.physics,
      this.camOrigin,
      this.camDir,
      skyRange + camToEye,
      this.player.getCollider(),
      this.player.getBody()
    );
    if (!hit || this.eyePos.distanceTo(hit.point) > skyRange) {
      return {
        point: this.camOrigin.clone().addScaledVector(this.camDir, Math.min(skyRange, 25)),
        normal: UP.clone(),
        valid: false,
        reason: 'Aim at ground or open structure',
      };
    }

    // Check overhead vertical corridor from target point
    const upOrigin = hit.point.clone().addScaledVector(hit.normal, 0.12).addScaledVector(UP, 0.15);
    const skyBlocker = this.physics.world.castRayAndGetNormal(
      new RAPIER.Ray(upOrigin, UP),
      40,
      true,
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
      undefined,
      this.player.getCollider(),
      this.player.getBody()
    );
    if (skyBlocker) {
      return {
        point: hit.point,
        normal: hit.normal,
        valid: false,
        reason: 'Blocked by overhead roof or tree',
      };
    }

    // Also block if player itself is indoors beneath a roof while aiming outside? No, if target corridor is open to sky, allow;
    // if player is indoors aiming at floor under roof, skyBlocker catches it!
    return { point: hit.point, normal: hit.normal, valid: true, reason: '' };
  }

  private commitSkyStrike(): void {
    const evalRes = this.evaluateSkyTarget();
    if (!evalRes.valid) {
      this.audio.playLightningCue('blocked');
      this.showFeedback(evalRes.reason || 'No clear sky above the target', 900);
      return;
    }
    if (this.power && this.power(1.6) === undefined) return;

    this.castCooldownSec = Math.max(this.settings.debounceSec, 0.35);
    this.poseAction = 'strike';
    this.poseAge = 0;

    const skyStart = evalRes.point.clone().addScaledVector(UP, 36);
    const seed = ++this.castSeed;
    this.getFx().spawnBolt(skyStart, evalRes.point, seed, {
      subdivisions: 5,
      jitterRatio: 0.08,
      baseRadius: 0.011,
      branchCount: 2,
      duration: 0.14,
      intensity: this.settings.effectIntensity * 0.65,
      coronaColor: 0xb9ccff,
    });

    const { pan, dist } = this.spatialPan(evalRes.point);
    this.audio.playLightningCue('leader', dist, pan);
    this.pendingStrikes.push({
      target: evalRes.point.clone(),
      normal: evalRes.normal.clone(),
      radius: this.settings.strikeRadius,
      timer: 0.13,
      seed,
    });
  }

  private executePendingSkyStrike(strike: PendingSkyStrike): void {
    const fx = this.getFx();
    const intScale = this.settings.effectIntensity;
    const skyStart = strike.target.clone().addScaledVector(UP, 38);

    fx.spawnBolt(skyStart, strike.target, strike.seed + 1, {
      subdivisions: 5,
      jitterRatio: this.reducedFlashes ? 0.06 : 0.11,
      baseRadius: 0.075,
      branchCount: 5,
      duration: 0.22,
      intensity: intScale * 1.25,
      coronaColor: 0x7b9dff,
    });
    fx.spawnShockRing(strike.target, UP, strike.radius * 1.15, 0.32, 0xb8cfff);
    fx.spawnSparks(strike.target, 26, 9.5, 0xc9dcff);
    fx.triggerLightFlash(strike.target.clone().addScaledVector(UP, 1.5), 5.5 * intScale, 0.22, this.reducedFlashes);
    if (!this.reducedFlashes) {
      this.effects.spawnLandingDust(strike.target, 0.55, 'concrete');
    }

    const { pan, dist } = this.spatialPan(strike.target);
    this.audio.playLightningCue('strike', dist, pan);
    if (dist < 28 && !this.reducedFlashes && !this.effects.reducedEffects) {
      this.effects.triggerCollapseImpulse();
    }

    const candidates = querySphereCandidates(this.physics, strike.target, strike.radius, {
      requireDynamic: false,
      excludeHeld: false,
      occlusionOrigin: strike.target.clone().addScaledVector(UP, 1.2),
      playerCollider: this.player.getCollider(),
      playerBody: this.player.getBody(),
      maxCandidates: 28,
    });
    this.physics.visitActors(strike.target.clone().addScaledVector(UP, .42), strike.radius, (actor, outward, falloff) => {
      this.physics.actors?.hit(actor, outward.addScaledVector(UP, .55).normalize().multiplyScalar(6 + 13 * falloff),
        (14 + 41 * falloff) * this.settings.chargeStrength, strike.target, this.damageSource);
    }, { exclude: this.player.getCollider() });

    for (const c of candidates) {
      const ent = c.entity;
      const w = Math.max(0.2, c.falloff);
      const pushDir = ent.currPos.clone().sub(strike.target);
      if (pushDir.lengthSq() < 0.01) pushDir.set(0, 1, 0);
      pushDir.y = Math.max(0.3, pushDir.y);
      pushDir.normalize();

      this.applyElectricHitToEntity(ent, c.point, UP, pushDir, {
        chargeAmount: 1.1 * w,
        heatAmount: 0.52 * w,
        impulseDv: 12.5 * w,
        damageAmount: 0.92 * w,
        allowFracture: true,
        fxIntensity: intScale,
      });
    }

    if (this.isWetNode(strike.target)) {
      this.electrifyWaterPatch(strike.target, strike.radius + 2.5, 0.85);
    }
  }

  private castElectricalPulse(): void {
    if (this.power && this.power(1.15) === undefined) return;
    this.updateOrigins();
    const fx = this.getFx();
    const center = this.player.getCenterPos();
    const radius = 5.0;
    const intScale = this.settings.effectIntensity;

    this.poseAction = 'pulse';
    this.poseAge = 0;

    fx.spawnShockRing(this.player.getFeetPosition().addScaledVector(UP, 0.1), UP, radius, 0.28, 0x99b8ff);
    fx.spawnSparks(center, 18, 7.0, 0x9dc4ff);
    fx.triggerLightFlash(center, 3.0 * intScale, 0.14, this.reducedFlashes);
    this.audio.playLightningCue('pulse', 0, 0);
    this.physics.visitActors(center, radius, (actor, outward, falloff) => {
      this.physics.actors?.hit(actor, outward.addScaledVector(UP, .16).normalize().multiplyScalar(5.1 * falloff),
        17 * falloff * this.settings.chargeStrength, center, this.damageSource);
    }, { exclude: this.player.getCollider() });

    const candidates = querySphereCandidates(this.physics, center, radius, {
      requireDynamic: false,
      excludeHeld: true,
      maxCandidates: 24,
    });

    let discharged = 0;
    for (const c of candidates) {
      const ent = c.entity;
      const stored = this.materialState.dischargeEntity(ent);
      const cond = this.computeConductivity(ent);
      const w = Math.max(0.25, c.falloff);

      if (stored > 0.08 || cond > 0.45) {
        fx.spawnBolt(center, ent.currPos, ++this.castSeed, {
          subdivisions: 3,
          jitterRatio: 0.14,
          baseRadius: 0.016,
          branchCount: 1,
          duration: 0.14,
          intensity: intScale,
        });
        fx.spawnSparks(ent.currPos, 8, 6.0);
        if (stored > 0.08) discharged++;
      }

      if (!isEntityAnchored(this.physics, ent)) {
        const mass = getEntityMass(ent);
        const dir = ent.currPos.clone().sub(center);
        if (dir.lengthSq() < 0.01) dir.set(0, 0, -1);
        dir.y = Math.max(0.25, dir.y);
        dir.normalize();
        const boost = stored > 0.08 ? 4.2 + stored * 4.5 : 2.6 * cond;
        const j = dir.multiplyScalar(mass * boost * w * this.settings.chargeStrength);
        applyBoundedImpulse(ent, j, ent.currPos, 11, 28);
      }
    }

    if (discharged > 0) {
    }
  }

  public update(realDt: number, worldDt: number): void {
    if (!this.active) return;

    if (this.castCooldownSec > 0) this.castCooldownSec = Math.max(0, this.castCooldownSec - realDt);
    this.poseAge += realDt;

    // Pending sky strike leaders
    for (let i = this.pendingStrikes.length - 1; i >= 0; i--) {
      const s = this.pendingStrikes[i];
      s.timer -= worldDt;
      if (s.timer <= 0) {
        this.pendingStrikes.splice(i, 1);
        this.executePendingSkyStrike(s);
      }
    }

    // Continuous arc activation if LMB held past threshold
    if (this.lmbHeld && !this.continuousActive && this.lmbDownMs >= 0) {
      if (performance.now() - this.lmbDownMs >= HOLD_THRESHOLD_MS) {
        this.continuousActive = true;
        this.continuousTickTimer = 0;
        this.jitterTimer = JITTER_INTERVAL_SEC;
        this.audio.setLightningLoop(true, this.settings.effectIntensity);
      }
    }

    const fx = this.getFx();

    if (this.continuousActive && worldDt > 0 && this.power && this.power(1, worldDt) === undefined) {
      this.continuousActive = this.lmbHeld = false;
      fx.setSustainedArc(false);
      this.audio.setLightningLoop(false);
    }
    if (this.continuousActive) {
      this.poseAction = 'stream';
      this.poseAge = 0;
      const arcRange = Math.min(20, this.settings.range * 0.65);
      const aim = this.aimHit(arcRange);
      const dir = aim.point.clone().sub(this.handPos).normalize();

      this.jitterTimer += realDt;
      if (this.jitterTimer >= JITTER_INTERVAL_SEC) {
        this.jitterTimer = 0;
        this.continuousSeed++;
        fx.setSustainedArc(true, this.handPos, aim.point, this.continuousSeed, this.settings.effectIntensity, this.reducedFlashes);
      } else {
        fx.setSustainedArc(true, this.handPos, aim.point, this.continuousSeed, this.settings.effectIntensity, this.reducedFlashes);
      }

      this.continuousTickTimer += worldDt;
      while (this.continuousTickTimer >= CONTINUOUS_TICK_SEC) {
        this.continuousTickTimer -= CONTINUOUS_TICK_SEC;
        if (aim.hit && aim.entity) {
          this.applyElectricHitToEntity(aim.entity, aim.point, aim.normal, dir, {
            chargeAmount: 0.18,
            heatAmount: 0.08,
            impulseDv: 1.45,
            damageAmount: 0.14,
            allowFracture: true,
            fxIntensity: this.settings.effectIntensity,
          });
          if (aim.entity.environmentMaterial?.surface === 'metal') {
            const { pan, dist } = this.spatialPan(aim.point);
            this.audio.playLightningCue('spark', dist, pan);
          }
        } else if (aim.hit) {
          const actor = aim.collider && this.physics.actors?.fromCollider(aim.collider);
          if (actor) this.physics.actors?.hit(actor, dir.clone().multiplyScalar(1.3), 6 * this.settings.chargeStrength,
            this.handPos, this.damageSource);
          fx.spawnSparks(aim.point, 3, 3.6);
          if (this.isWetNode(aim.point)) {
            this.electrifyWaterPatch(aim.point, 4.5, 0.16);
          }
        }
      }
    }

    // Sky strike preview
    if (this.skyAiming) {
      const res = this.evaluateSkyTarget();
      this.skyTarget.copy(res.point);
      this.skyNormal.copy(res.normal);
      this.skyValid = res.valid;
      this.skyReason = res.reason;
      fx.updateSkyPreview(true, this.skyTarget, this.settings.strikeRadius, this.skyValid);
      this.poseAction = 'hold';
    } else {
      this.skyValid = false;
      this.skyReason = '';
      fx.updateSkyPreview(false);
    }

    // Update FX & character pose
    fx.update(realDt, this.reducedFlashes);

    const holdActive = this.continuousActive || this.skyAiming;
    if (holdActive || this.poseAge < 0.35) {
      this.player.setElementalPose({
        ability: 'lightning',
        action: this.poseAction,
        age: this.poseAge,
        holdBlend: holdActive ? 1.0 : 0,
        twoHanded: this.poseAction === 'pulse',
      });
    } else {
      this.player.setElementalPose(undefined);
    }
  }

  public getHudSnapshot(): LightningHudSnapshot {
    let chargedCount = 0;
    for (const id of this.materialState.getActiveStates()) {
      const st = this.materialState.getState(id);
      if (st && st.charge > 0.08) chargedCount++;
    }

    const phase = this.continuousActive
      ? 'Arcing'
      : this.skyAiming
        ? 'Sky Strike Aim'
        : this.pendingStrikes.length > 0
          ? 'Sky Strike'
          : 'Ready';

    let reticleLabel = '';
    let reticleTone: LightningHudSnapshot['reticleTone'] = '';
    let reticleSub = '';

    if (this.skyAiming) {
      reticleLabel = this.skyValid ? `SKY STRIKE (${this.settings.strikeRadius.toFixed(1)}m)` : 'SKY BLOCKED';
      reticleTone = this.skyValid ? 'ready' : 'blocked';
      reticleSub = this.skyValid ? 'Release Q to call strike · RMB cancel' : this.skyReason;
    } else if (this.continuousActive) {
      reticleLabel = 'CONTINUOUS ARC';
      reticleTone = 'locked';
    } else {
      const aim = this.aimHit(this.settings.range);
      if (aim.hit && aim.entity) {
        const cond = this.computeConductivity(aim.entity);
        const st = this.materialState.getState(aim.entity.id);
        const surface = aim.entity.environmentMaterial?.surface ?? aim.entity.kind;
        const wet = (st?.moisture ?? 0) > 0.15 || this.isWetNode(aim.point);
        const condTag = cond >= 0.8 ? 'High Conductivity' : wet ? 'Wet Conductor' : surface === 'wood' ? 'Low Cond.' : 'Moderate';
        reticleLabel = `${aim.entity.label ?? surface} · ${condTag}`;
        reticleTone = 'ready';
        if (st && st.charge > 0.12) {
          reticleSub = `Charged ${Math.round(st.charge * 100)}%`;
        }
      }
    }

    return {
      phase,
      chargedCount,
      lastChainHops: this.lastChainHops,
      skyAiming: this.skyAiming,
      skyValid: this.skyValid,
      skyReason: this.skyReason,
      continuousActive: this.continuousActive,
      reticleLabel,
      reticleTone,
      reticleSub,
      feedback: this.feedback,
    };
  }
}
