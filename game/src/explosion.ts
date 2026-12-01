import * as THREE from 'three';
import { Arena } from './arena';
import { AudioEngine } from './audio';
import { ElementalPoseInput } from './character';
import { CONFIG, DEFAULT_EXPLOSION_SETTINGS, ExplosionSettings } from './config';
import { EffectsManager } from './effects';
import { ExplosionEffects } from './explosionEffects';
import {
  applyBoundedImpulse,
  getEntityMass,
  hasLineOfSight,
  isEntityAnchored,
  queryConeCandidates,
  querySphereCandidates,
  radialFalloff,
  SpatialCandidate,
  sweepRayFirstSolid,
} from './forces';
import { EntityRef } from './lineage';
import { MaterialStateRegistry } from './materialState';
import { PhysicsRegistry, SliceableEntity } from './physics';
import { PlayerController } from './player';

export interface PlacedCharge {
  id: number;
  worldPos: THREE.Vector3;
  normal: THREE.Vector3;
  anchorRef: EntityRef | null;
  localOffset: THREE.Vector3;
  localNormal: THREE.Vector3;
  remainingSec: number | null;
  totalSec: number | null;
}

export interface ExplosionHudSnapshot {
  phase: string;
  chargeCount: number;
  maxCharges: number;
  chargingBlast: boolean;
  chargeFrac: number;
  currentRadius: number;
  placingCharge: boolean;
  airburstMode: boolean;
  airburstDistance: number;
  reticleLabel: string;
  reticleTone: '' | 'ready' | 'locked' | 'blocked';
  reticleSub: string;
  feedback?: { message: string; untilMs: number };
}

interface BlastSpec {
  origin: THREE.Vector3;
  normal: THREE.Vector3;
  radius: number;
  maxDv: number;
  strength: number;
  directHostId?: number;
  coneDir?: THREE.Vector3;
  coneHalfAngle?: number;
}

interface PendingAggregate {
  entity: SliceableEntity;
  impulse: THREE.Vector3;
  samplePoint: THREE.Vector3;
  maxDv: number;
  pressureEnergy: number;
  blastRadius: number;
  origin: THREE.Vector3;
}

interface PendingFractureJob {
  entityRef: EntityRef;
  samplePoint: THREE.Vector3;
  origin: THREE.Vector3;
  blastRadius: number;
  pressureEnergy: number;
}

const UP = new THREE.Vector3(0, 1, 0);
const HOLD_THRESHOLD_MS = 180;
const CHARGE_FULL_SEC = 1.35;
const MAX_PLACED_CHARGES = 6;
const CONE_LENGTH = 15;
const CONE_HALF_ANGLE = THREE.MathUtils.degToRad(35);

export class ExplosionController {
  public power?: import('./combatRules').PowerGate;
  public onBlastDetonated?: (origin: THREE.Vector3, radius: number, strength: number) => void;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly physics: PhysicsRegistry;
  private readonly arena: Arena;
  private readonly player: PlayerController;
  private readonly materialState: MaterialStateRegistry;
  private readonly effects: EffectsManager;
  private readonly audio: AudioEngine;
  private readonly getFx: () => ExplosionEffects;

  private settings: ExplosionSettings = { ...DEFAULT_EXPLOSION_SETTINGS };
  private active = false;
  private reducedFlashes = false;

  private lmbHeld = false;
  private lmbDownMs = -1;
  private chargingBlast = false;
  private chargeSec = 0;
  private chargeCanceled = false;

  private placingAim = false;
  private airburstMode = false;
  private airburstDistance = 18;
  private castCooldownSec = 0;

  private charges: PlacedCharge[] = [];
  private pendingFractures: PendingFractureJob[] = [];
  private nextChargeId = 1;
  private clockSec = 0;

  private poseAction: ElementalPoseInput['action'] = 'idle';
  private poseAge = 10;
  public feedback?: { message: string; untilMs: number };

  private readonly camOrigin = new THREE.Vector3();
  private readonly camDir = new THREE.Vector3();
  private readonly eyePos = new THREE.Vector3();
  private readonly handPos = new THREE.Vector3();
  private readonly tmpProj = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpSide = new THREE.Vector3();
  private readonly tmpSample = new THREE.Vector3();
  private readonly tmpBlastDir = new THREE.Vector3();
  private readonly tmpNegBlastDir = new THREE.Vector3();
  private readonly tmpEqVel = new THREE.Vector3();
  private readonly markerSyncBuffer: { pos: THREE.Vector3; normal: THREE.Vector3; countdownFrac: number | null }[] = [];
  private cachedTargetClock = -1;
  private cachedTargetAirburst = false;
  private cachedTargetResult: {
    point: THREE.Vector3;
    normal: THREE.Vector3;
    entity: SliceableEntity | null;
    valid: boolean;
    reason: string;
  } | null = null;

  constructor(
    camera: THREE.PerspectiveCamera,
    physics: PhysicsRegistry,
    arena: Arena,
    player: PlayerController,
    materialState: MaterialStateRegistry,
    effects: EffectsManager,
    audio: AudioEngine,
    getFx: () => ExplosionEffects
  ) {
    this.camera = camera;
    this.physics = physics;
    this.arena = arena;
    this.player = player;
    this.materialState = materialState;
    this.effects = effects;
    this.audio = audio;
    this.getFx = getFx;
  }

  public configure(settings: ExplosionSettings, globalReducedFlashes = false): void {
    this.settings = { ...settings };
    this.reducedFlashes = settings.reducedFlashes || globalReducedFlashes;
  }

  public setActive(active: boolean): void {
    this.active = active;
    if (!active) {
      this.suspend();
      this.charges.length = 0;
      this.pendingFractures.length = 0;
      this.getFx().clear();
    }
  }

  public showFeedback(message: string, durationMs = 900): void {
    this.feedback = { message, untilMs: performance.now() + durationMs };
  }

  public handleEntityRemoved(entityId: number): void {
    // Convert charges anchored to a destroyed entity to their last known world pose explicitly
    for (const c of this.charges) {
      if (c.anchorRef && c.anchorRef.id === entityId) {
        c.anchorRef = null;
      }
    }
  }

  public suspend(): void {
    this.lmbHeld = false;
    this.lmbDownMs = -1;
    this.chargingBlast = false;
    this.chargeSec = 0;
    this.chargeCanceled = false;
    this.placingAim = false;
    this.getFx().updateSpherePreview(false);
    this.player.setElementalPose(undefined);
  }

  public reset(): void {
    this.suspend();
    this.charges.length = 0;
    this.pendingFractures.length = 0;
    this.airburstMode = false;
    this.castCooldownSec = 0;
    this.poseAction = 'idle';
    this.poseAge = 10;
    this.feedback = undefined;
    this.cachedTargetClock = -1;
    this.getFx().clear();
  }

  public onMouseDown(button: number): void {
    if (!this.active) return;
    if (button === 2) {
      if (this.chargingBlast || this.lmbHeld) {
        this.chargingBlast = false;
        this.chargeCanceled = true;
        this.chargeSec = 0;
        this.getFx().updateSpherePreview(false);
        return;
      }
      if (this.placingAim) {
        this.placingAim = false;
        this.getFx().updateSpherePreview(false);
        return;
      }
      if (this.castCooldownSec > 0) return;
      this.castDirectionalBlast();
      this.castCooldownSec = 0.22;
    } else if (button === 0) {
      this.lmbHeld = true;
      this.lmbDownMs = performance.now();
      this.chargeCanceled = false;
      this.chargeSec = 0;
    }
  }

  public onMouseUp(button: number, playing: boolean): void {
    if (button !== 0) return;
    const heldMs = this.lmbDownMs >= 0 ? performance.now() - this.lmbDownMs : 999;
    const wasCharging = this.chargingBlast;
    const frac = THREE.MathUtils.clamp(this.chargeSec / CHARGE_FULL_SEC, 0, 1);
    const canceled = this.chargeCanceled;

    this.lmbHeld = false;
    this.lmbDownMs = -1;
    this.chargingBlast = false;
    this.chargeSec = 0;
    this.chargeCanceled = false;
    this.getFx().updateSpherePreview(false);

    if (!playing || canceled || this.castCooldownSec > 0) return;

    if (wasCharging) {
      this.castChargedBlast(frac);
      this.castCooldownSec = 0.25;
    } else if (heldMs < HOLD_THRESHOLD_MS) {
      this.castPointBurst();
      this.castCooldownSec = 0.18;
    }
  }

  public onKeyDownQ(_nowMs: number, repeat: boolean): void {
    if (!this.active || repeat) return;
    this.placingAim = true;
  }

  public onKeyUpQ(_nowMs: number, playing: boolean): void {
    if (!this.placingAim) return;
    this.placingAim = false;
    this.getFx().updateSpherePreview(false);
    if (!playing) return;
    this.placeCharge();
  }

  public onKeyDownX(repeat: boolean, modifierDown: boolean): void {
    if (!this.active || repeat) return;
    if (modifierDown) {
      if (this.charges.length > 0) {
        this.charges.length = 0;
        this.audio.playExplosionCue('clear', 0, 0);
      }
      return;
    }
    this.detonateAllCharges();
  }

  public toggleAirburstMode(): void {
    this.airburstMode = !this.airburstMode;
    this.audio.playInterfaceCue(false);
  }

  public adjustAirburstDistance(deltaStep: number): void {
    this.airburstDistance = THREE.MathUtils.clamp(this.airburstDistance + deltaStep * 2, 4, Math.min(55, this.settings.range));
  }

  private updateOrigins(): void {
    this.player.getCameraOriginAndDir(this.camOrigin, this.camDir);
    this.player.getEyePosition(this.eyePos);
    if (this.player.viewMode === 'first') {
      const right = new THREE.Vector3().crossVectors(this.camDir, UP).normalize();
      this.handPos
        .copy(this.camOrigin)
        .addScaledVector(this.camDir, 0.54)
        .addScaledVector(right, 0.22)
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

  private resolveTargetPoint(forceAirburst = false): {
    point: THREE.Vector3;
    normal: THREE.Vector3;
    entity: SliceableEntity | null;
    valid: boolean;
    reason: string;
  } {
    if (
      this.cachedTargetResult &&
      this.cachedTargetClock === this.clockSec &&
      this.cachedTargetAirburst === forceAirburst
    ) {
      return this.cachedTargetResult;
    }
    this.updateOrigins();
    const range = this.settings.range;
    const camToEye = this.camOrigin.distanceTo(this.eyePos);
    const hit = sweepRayFirstSolid(
      this.physics,
      this.camOrigin,
      this.camDir,
      range + camToEye,
      this.player.getCollider(),
      this.player.getBody()
    );

    const cacheAndReturn = (res: {
      point: THREE.Vector3;
      normal: THREE.Vector3;
      entity: SliceableEntity | null;
      valid: boolean;
      reason: string;
    }) => {
      this.cachedTargetClock = this.clockSec;
      this.cachedTargetAirburst = forceAirburst;
      this.cachedTargetResult = res;
      return res;
    };

    if (forceAirburst || this.airburstMode) {
      const airDist = Math.min(this.airburstDistance, hit ? Math.max(2, this.eyePos.distanceTo(hit.point) - 0.35) : range);
      const airPoint = this.eyePos.clone().addScaledVector(this.camDir, airDist);
      return cacheAndReturn({
        point: airPoint,
        normal: this.camDir.clone().negate(),
        entity: null,
        valid: true,
        reason: '',
      });
    }

    if (!hit) {
      return cacheAndReturn({
        point: this.eyePos.clone().addScaledVector(this.camDir, Math.min(20, range)),
        normal: UP.clone(),
        entity: null,
        valid: false,
        reason: 'Out of range (Alt for Airburst)',
      });
    }

    const eyeDist = this.eyePos.distanceTo(hit.point);
    if (eyeDist > range) {
      return cacheAndReturn({
        point: hit.point,
        normal: hit.normal,
        entity: hit.entity,
        valid: false,
        reason: `Out of range (${Math.round(eyeDist)}m > ${range}m)`,
      });
    }

    if (
      !hasLineOfSight(this.physics, this.eyePos, hit.point, {
        playerCollider: this.player.getCollider(),
        playerBody: this.player.getBody(),
        targetEntityId: hit.entity?.id,
      })
    ) {
      return cacheAndReturn({
        point: hit.point,
        normal: hit.normal,
        entity: hit.entity,
        valid: false,
        reason: 'Line of sight blocked',
      });
    }

    // Offset slightly off surface to avoid self-occlusion
    const origin = hit.point.clone().addScaledVector(hit.normal, 0.18);
    return cacheAndReturn({ point: origin, normal: hit.normal, entity: hit.entity, valid: true, reason: '' });
  }

  private sampleExposure(
    origin: THREE.Vector3,
    entity: SliceableEntity,
    directHostId?: number,
    singleSample = false
  ): number {
    if (!this.settings.occlusion || entity.id === directHostId) return 1.0;
    const toTarget = this.tmpDir.subVectors(entity.currPos, origin);
    if (toTarget.lengthSq() < 0.04) return 1.0;
    const losOpts = {
      playerCollider: this.player.getCollider(),
      playerBody: this.player.getBody(),
      targetEntityId: entity.id,
      staticOnly: true,
    };

    if (singleSample || (entity.isFragment && entity.assembly.volume < 0.25)) {
      return hasLineOfSight(this.physics, origin, entity.currPos, losOpts) ? 1.0 : 0.0;
    }

    const rad = Math.min(0.85, Math.max(0.18, entity.assembly.boundingRadius * 0.58));
    toTarget.normalize();
    const side = this.tmpSide.crossVectors(toTarget, UP);
    if (side.lengthSq() < 0.01) side.set(1, 0, 0);
    side.normalize();

    let unoccluded = hasLineOfSight(this.physics, origin, entity.currPos, losOpts) ? 1 : 0;
    this.tmpSample.copy(entity.currPos).addScaledVector(side, rad);
    if (hasLineOfSight(this.physics, origin, this.tmpSample, losOpts)) unoccluded++;
    this.tmpSample.copy(entity.currPos).addScaledVector(side, -rad);
    if (hasLineOfSight(this.physics, origin, this.tmpSample, losOpts)) unoccluded++;
    return unoccluded / 3;
  }

  private applyFractureImpact(
    ent: SliceableEntity,
    samplePoint: THREE.Vector3,
    origin: THREE.Vector3,
    blastRadius: number,
    pressureEnergy: number
  ): void {
    if (!this.physics.entities.has(ent.id)) return;
    if (!this.settings.structureDamage && ent.isFixed) return;
    if (ent.isFragment && ent.assembly.volume < 0.04) return;
    const col = ent.colliders[0];
    if (!col || pressureEnergy <= 140) return;

    const blastDir = this.tmpBlastDir.subVectors(ent.currPos, origin);
    if (blastDir.lengthSq() < 1e-4) blastDir.copy(UP);
    blastDir.normalize();

    const effMass = ent.isFixed
      ? CONFIG.impact.flightMass
      : (CONFIG.impact.flightMass * getEntityMass(ent)) / (CONFIG.impact.flightMass + getEntityMass(ent));
    const eqSpeed = Math.min(62, Math.sqrt((2 * pressureEnergy) / Math.max(0.5, effMass)));
    const res = this.physics.resolveImpact({
      source: 'explosion',
      collider: col,
      position: samplePoint,
      normal: this.tmpNegBlastDir.copy(blastDir).negate(),
      velocity: this.tmpEqVel.copy(blastDir).multiplyScalar(eqSpeed),
      sourceMass: CONFIG.impact.flightMass,
      radius: THREE.MathUtils.clamp(blastRadius * 0.24, 0.35, 1.25),
      fresh: true,
      allowFracture: this.settings.structureDamage || !ent.isFixed,
      suppressPush: true,
      generation: ent.impactGeneration,
    });
    if (res.outcome === 'fracture') {
      this.effects.spawnLandingDust(samplePoint, 0.45, ent.kind);
    }
    this.materialState.addHeat(ent, Math.min(0.18, pressureEnergy / 18000));
  }

  private executeBlastBatch(specs: BlastSpec[]): void {
    if (specs.length === 0) return;

    const aggregated = new Map<number, PendingAggregate>();
    const fx = this.getFx();
    const singleLos = specs.length > 2;
    const craterEdits: { x: number; z: number; radius: number; depth: number }[] = [];

    for (const spec of specs) {
      this.onBlastDetonated?.(spec.origin, spec.radius, spec.strength);
      let candidates: SpatialCandidate[];
      if (spec.coneDir) {
        candidates = queryConeCandidates(
          this.physics,
          spec.origin,
          spec.coneDir,
          spec.radius,
          spec.coneHalfAngle ?? CONE_HALF_ANGLE,
          {
            requireDynamic: false,
            excludeHeld: false,
            checkOcclusion: false,
            maxCandidates: 40,
          }
        );
      } else {
        candidates = querySphereCandidates(this.physics, spec.origin, spec.radius, {
          requireDynamic: false,
          excludeHeld: false,
          maxCandidates: specs.length > 2 ? 28 : 44,
        });
      }

      for (const c of candidates) {
        const ent = c.entity;
        const exposure = this.sampleExposure(spec.origin, ent, spec.directHostId, singleLos);
        if (exposure <= 0.01) continue;

        const w =
          spec.directHostId === ent.id
            ? Math.max(0.75, radialFalloff(c.surfaceDistance, spec.radius))
            : radialFalloff(c.surfaceDistance, spec.radius);
        if (w <= 0.005) continue;

        const anchored = isEntityAnchored(this.physics, ent);
        const mass = anchored ? 8.0 : getEntityMass(ent);
        const massResponse = 1 / (1 + Math.pow(mass / 6.5, 0.55));
        const dv = Math.min(spec.maxDv, spec.strength * w * exposure * massResponse);
        this.tmpDir.subVectors(ent.currPos, spec.origin);
        if (this.tmpDir.lengthSq() < 0.005) this.tmpDir.copy(spec.normal);
        this.tmpDir.y = Math.max(-0.2, this.tmpDir.y + 0.22);
        this.tmpDir.normalize();

        const pressureEnergy = 1800 * spec.strength * w * exposure * (spec.radius / 6.5);

        let entry = aggregated.get(ent.id);
        if (!entry) {
          entry = {
            entity: ent,
            impulse: new THREE.Vector3(),
            samplePoint: c.point.clone(),
            maxDv: dv,
            pressureEnergy: 0,
            blastRadius: spec.radius,
            origin: spec.origin.clone(),
          };
          aggregated.set(ent.id, entry);
        }
        if (!anchored) {
          entry.impulse.addScaledVector(this.tmpDir, mass * dv);
        }
        entry.maxDv = Math.max(entry.maxDv, dv);
        entry.pressureEnergy += pressureEnergy;
      }

      // Optional player self-recoil
      if (this.settings.selfRecoil) {
        const pCenter = this.player.getCenterPos();
        const distP = pCenter.distanceTo(spec.origin);
        if (spec.coneDir) {
          const recoil = spec.coneDir.clone().negate().multiplyScalar(Math.min(11, 5.5 * spec.strength));
          this.player.applyExternalImpulse(recoil);
        } else if (distP < spec.radius) {
          const pw = radialFalloff(distP, spec.radius);
          const pDir = pCenter.clone().sub(spec.origin);
          if (pDir.lengthSq() < 0.01) pDir.copy(UP);
          pDir.y = Math.max(0.25, pDir.y);
          pDir.normalize();
          this.player.applyExternalImpulse(pDir.multiplyScalar(14 * spec.strength * pw));
        }
      }

      // Collect terrain craters and merge overlapping ones before rebuilding trimesh chunks
      if (this.settings.terrainCrater && !spec.coneDir && spec.radius >= 2.8) {
        const craterRadius = THREE.MathUtils.clamp(spec.radius * 0.58, 1.5, 5.2);
        const craterDepth = THREE.MathUtils.clamp(spec.strength * (spec.radius / 6.5) * 0.95, 0.35, 2.0);
        const merged = craterEdits.find((e) => Math.hypot(e.x - spec.origin.x, e.z - spec.origin.z) < 3.5);
        if (merged) {
          merged.x = (merged.x + spec.origin.x) * 0.5;
          merged.z = (merged.z + spec.origin.z) * 0.5;
          merged.radius = Math.min(5.8, Math.max(merged.radius, craterRadius) + 0.6);
          merged.depth = Math.min(2.4, Math.max(merged.depth, craterDepth) + 0.25);
        } else {
          craterEdits.push({ x: spec.origin.x, z: spec.origin.z, radius: craterRadius, depth: craterDepth });
        }
      }
    }

    for (const c of craterEdits) {
      this.arena.editTerrain({
        x: c.x,
        z: c.z,
        radius: c.radius,
        deltaY: -c.depth,
        innerRatio: 0.32,
        protectBuildings: true,
      });
    }

    // Cap total cast impulse cleanly across dynamic targets
    const MAX_BATCH_IMPULSE = 360;
    let totalImp = 0;
    for (const item of aggregated.values()) totalImp += item.impulse.length();
    const impScale = totalImp > MAX_BATCH_IMPULSE ? MAX_BATCH_IMPULSE / totalImp : 1.0;

    // Apply all blast impulses immediately, and prioritize highest-pressure targets for fracture
    const fractureCandidates: PendingAggregate[] = [];
    for (const item of aggregated.values()) {
      const ent = item.entity;
      if (!this.physics.entities.has(ent.id)) continue;

      if (item.impulse.lengthSq() > 1e-4) {
        const scaled = item.impulse.multiplyScalar(impScale);
        applyBoundedImpulse(ent, scaled, item.samplePoint, Math.max(12, item.maxDv), 48);
      }

      if ((this.settings.structureDamage || !ent.isFixed) && item.pressureEnergy > 140) {
        if (ent.isFragment && ent.assembly.volume < 0.04) continue;
        fractureCandidates.push(item);
      }
    }

    fractureCandidates.sort((a, b) => b.pressureEnergy - a.pressureEnergy);
    // Execute primary fracture immediately on cast frame and spread remaining secondary fractures across next ticks
    const immediateBudget = 1;
    let processed = 0;
    for (const item of fractureCandidates) {
      if (processed < immediateBudget) {
        this.applyFractureImpact(item.entity, item.samplePoint, item.origin, item.blastRadius, item.pressureEnergy);
        processed++;
      } else if (this.pendingFractures.length < 10 && this.physics.entities.has(item.entity.id)) {
        this.pendingFractures.push({
          entityRef: this.physics.getEntityRef(item.entity),
          samplePoint: item.samplePoint,
          origin: item.origin,
          blastRadius: item.blastRadius,
          pressureEnergy: item.pressureEnergy,
        });
      }
    }

    let anyCollapse = false;
    for (const cue of this.physics.takeImpactCues()) {
      if (cue.collapsePositions.length > 0) {
        anyCollapse = true;
        for (const p of cue.collapsePositions.slice(0, 6)) {
          this.effects.spawnLandingDust(p, 0.45, 'concrete');
        }
      }
    }
    if (anyCollapse) this.audio.playStructuralCollapse();

    // Distance-attenuated subtle camera impulse (no violent remote shake!)
    const first = specs[0];
    const dist = this.camera.position.distanceTo(first.origin);
    if (!this.reducedFlashes && !this.effects.reducedEffects && dist < 24) {
      if (first.radius >= 5.5 || specs.length >= 2) {
        this.effects.triggerCollapseImpulse();
      }
    }
    void fx;
  }

  private castPointBurst(): void {
    const res = this.resolveTargetPoint();
    if (!res.valid) {
      this.showFeedback(res.reason || 'Blocked', 700);
      return;
    }
    const output = this.power ? this.power(.7) : 1;
    if (output === undefined) return;
    const radius = Math.min(3.5, this.settings.blastRadius * 0.55) * Math.sqrt(output);
    const intScale = this.settings.effectIntensity;
    this.poseAction = 'snap';
    this.poseAge = 0;

    this.getFx().spawnBlast(res.point, res.normal, radius, intScale, this.reducedFlashes, res.entity?.kind ?? 'concrete');
    const { pan, dist } = this.spatialPan(res.point);
    this.audio.playExplosionCue('burst', dist, pan, this.settings.blastStrength);

    this.executeBlastBatch([
      {
        origin: res.point,
        normal: res.normal,
        radius,
        maxDv: 12 * this.settings.blastStrength * output,
        strength: 12 * this.settings.blastStrength * output,
        directHostId: res.entity?.id,
      },
    ]);
  }

  private castChargedBlast(chargeFrac: number): void {
    const res = this.resolveTargetPoint();
    if (!res.valid) {
      this.showFeedback(res.reason || 'Blocked', 700);
      return;
    }
    const output = this.power ? this.power(.85 + chargeFrac * .7) : 1;
    if (output === undefined) return;
    const minR = 3.0;
    const maxR = Math.max(minR + 1, this.settings.blastRadius * 1.54);
    const radius = THREE.MathUtils.lerp(minR, Math.min(11, maxR), chargeFrac) * Math.sqrt(output);
    const maxDv = THREE.MathUtils.lerp(14, 35, chargeFrac) * this.settings.blastStrength * output;
    const intScale = this.settings.effectIntensity;
    this.poseAction = 'blast';
    this.poseAge = 0;

    this.getFx().spawnBlast(res.point, res.normal, radius, intScale * (0.85 + chargeFrac * 0.3), this.reducedFlashes, res.entity?.kind ?? 'concrete');
    const { pan, dist } = this.spatialPan(res.point);
    this.audio.playExplosionCue('charged', dist, pan, (0.8 + chargeFrac * 0.5) * this.settings.blastStrength);

    this.executeBlastBatch([
      {
        origin: res.point,
        normal: res.normal,
        radius,
        maxDv,
        strength: maxDv,
        directHostId: res.entity?.id,
      },
    ]);
  }

  private castDirectionalBlast(): void {
    const output = this.power ? this.power(1.15) : 1;
    if (output === undefined) return;
    this.updateOrigins();
    const intScale = this.settings.effectIntensity;
    this.poseAction = 'blast';
    this.poseAge = 0;

    const length = CONE_LENGTH * Math.sqrt(output);
    this.getFx().spawnDirectionalBlast(this.handPos, this.camDir, length, CONE_HALF_ANGLE, intScale, this.reducedFlashes);
    this.audio.playExplosionCue('cone', 0, 0, this.settings.blastStrength);

    this.executeBlastBatch([
      {
        origin: this.eyePos.clone().addScaledVector(this.camDir, 0.35),
        normal: this.camDir.clone(),
        radius: length,
        maxDv: 26 * this.settings.blastStrength * output,
        strength: 26 * this.settings.blastStrength * output,
        coneDir: this.camDir.clone(),
        coneHalfAngle: CONE_HALF_ANGLE,
      },
    ]);
  }

  private placeCharge(): void {
    if (this.charges.length >= MAX_PLACED_CHARGES) {
      this.showFeedback(`All ${MAX_PLACED_CHARGES} charges are already placed`, 800);
      return;
    }
    const res = this.resolveTargetPoint();
    if (!res.valid) {
      this.showFeedback(res.reason || 'Cannot place charge', 700);
      return;
    }
    if (this.power && this.power(1.3) === undefined) return;
    this.poseAction = 'snap';
    this.poseAge = 0;

    let anchorRef: EntityRef | null = null;
    const localOffset = new THREE.Vector3();
    const localNormal = res.normal.clone();

    if (res.entity && this.physics.entities.has(res.entity.id)) {
      anchorRef = this.physics.getEntityRef(res.entity);
      const invQ = res.entity.currQuat.clone().invert();
      localOffset.copy(res.point).sub(res.entity.currPos).applyQuaternion(invQ);
      localNormal.copy(res.normal).applyQuaternion(invQ).normalize();
    }

    const delay = this.settings.timedDelaySec > 0.2 ? this.settings.timedDelaySec : null;
    this.charges.push({
      id: this.nextChargeId++,
      worldPos: res.point.clone(),
      normal: res.normal.clone(),
      anchorRef,
      localOffset,
      localNormal,
      remainingSec: delay,
      totalSec: delay,
    });

    const { pan, dist } = this.spatialPan(res.point);
    this.audio.playExplosionCue('place', dist, pan);
  }

  private detonateAllCharges(): void {
    if (this.charges.length === 0) {
      this.showFeedback('No charges placed', 650);
      return;
    }
    const toBlast = [...this.charges];
    this.charges.length = 0;
    this.detonateList(toBlast);
  }

  private detonateList(list: PlacedCharge[]): void {
    if (list.length === 0) return;
    this.poseAction = 'detonate';
    this.poseAge = 0;

    const specs: BlastSpec[] = [];
    const radius = this.settings.blastRadius;
    const intScale = this.settings.effectIntensity;
    const dustScale = list.length > 1 ? 1 / Math.sqrt(list.length) : 1.0;

    for (const c of list) {
      const host = c.anchorRef ? this.physics.resolveEntityRef(c.anchorRef) : undefined;
      if (host) {
        c.worldPos.copy(c.localOffset).applyQuaternion(host.currQuat).add(host.currPos);
        c.normal.copy(c.localNormal).applyQuaternion(host.currQuat).normalize();
      }
      this.getFx().spawnBlast(c.worldPos, c.normal, radius, intScale, this.reducedFlashes, host?.kind ?? 'concrete', dustScale);
      const { pan, dist } = this.spatialPan(c.worldPos);
      this.audio.playExplosionCue('detonate', dist, pan, this.settings.blastStrength);
      specs.push({
        origin: c.worldPos.clone(),
        normal: c.normal.clone(),
        radius,
        maxDv: 30 * this.settings.blastStrength,
        strength: 30 * this.settings.blastStrength,
        directHostId: host?.id,
      });
    }

    this.executeBlastBatch(specs);
  }

  public update(realDt: number, worldDt: number): void {
    if (!this.active) return;
    this.clockSec += realDt;
    if (this.castCooldownSec > 0) this.castCooldownSec = Math.max(0, this.castCooldownSec - realDt);
    this.poseAge += realDt;

    // Update anchored charges & timed countdowns
    const readyTimed: PlacedCharge[] = [];
    for (let i = this.charges.length - 1; i >= 0; i--) {
      const c = this.charges[i];
      if (c.anchorRef) {
        const host = this.physics.resolveEntityRef(c.anchorRef);
        if (host) {
          c.worldPos.copy(c.localOffset).applyQuaternion(host.currQuat).add(host.currPos);
          c.normal.copy(c.localNormal).applyQuaternion(host.currQuat).normalize();
        } else {
          c.anchorRef = null; // Explicitly release stale handle, hold worldPos
        }
      }
      if (c.remainingSec !== null && worldDt > 0) {
        c.remainingSec -= worldDt;
        if (c.remainingSec <= 0) {
          readyTimed.push(c);
          this.charges.splice(i, 1);
        }
      }
    }
    if (readyTimed.length > 0) {
      this.detonateList(readyTimed);
    }

    // Drain 1 queued secondary fracture per tick to spread complex multi-target destruction smoothly
    if (this.pendingFractures.length > 0 && worldDt > 0) {
      const job = this.pendingFractures.shift()!;
      const ent = this.physics.resolveEntityRef(job.entityRef);
      if (ent) {
        this.applyFractureImpact(ent, job.samplePoint, job.origin, job.blastRadius, job.pressureEnergy);
        let anyCollapse = false;
        for (const cue of this.physics.takeImpactCues()) {
          if (cue.collapsePositions.length > 0) {
            anyCollapse = true;
            for (const p of cue.collapsePositions.slice(0, 4)) {
              this.effects.spawnLandingDust(p, 0.45, 'concrete');
            }
          }
        }
        if (anyCollapse) this.audio.playStructuralCollapse();
      }
    }

    const fx = this.getFx();
    this.markerSyncBuffer.length = this.charges.length;
    for (let i = 0; i < this.charges.length; i++) {
      const c = this.charges[i];
      const frac = c.remainingSec !== null && c.totalSec ? THREE.MathUtils.clamp(c.remainingSec / c.totalSec, 0, 1) : null;
      const slot = this.markerSyncBuffer[i];
      if (slot) {
        slot.pos = c.worldPos;
        slot.normal = c.normal;
        slot.countdownFrac = frac;
      } else {
        this.markerSyncBuffer[i] = { pos: c.worldPos, normal: c.normal, countdownFrac: frac };
      }
    }
    fx.syncMarkers(this.markerSyncBuffer, this.clockSec);

    if (this.lmbHeld && !this.chargeCanceled && this.lmbDownMs >= 0) {
      if (!this.chargingBlast && performance.now() - this.lmbDownMs >= HOLD_THRESHOLD_MS) {
        this.chargingBlast = true;
      }
      if (this.chargingBlast) {
        this.chargeSec = Math.min(CHARGE_FULL_SEC, this.chargeSec + realDt);
        const frac = this.chargeSec / CHARGE_FULL_SEC;
        const maxR = Math.max(4, this.settings.blastRadius * 1.54);
        const r = THREE.MathUtils.lerp(3.0, Math.min(11, maxR), frac);
        const res = this.resolveTargetPoint();
        fx.updateSpherePreview(true, res.point, res.normal, r, res.valid);
        this.poseAction = 'hold';
      }
    } else if (this.placingAim) {
      const res = this.resolveTargetPoint();
      fx.updateSpherePreview(true, res.point, res.normal, this.settings.blastRadius, res.valid);
      this.poseAction = 'aim';
    } else {
      fx.updateSpherePreview(false);
    }

    fx.update(realDt, worldDt);

    const holdActive = this.chargingBlast || this.placingAim;
    if (holdActive || this.poseAge < 0.35) {
      this.player.setElementalPose({
        ability: 'explosion',
        action: this.poseAction,
        age: this.poseAge,
        holdBlend: holdActive ? 1.0 : 0,
        twoHanded: this.poseAction === 'blast',
      });
    } else {
      this.player.setElementalPose(undefined);
    }
  }

  public getHudSnapshot(): ExplosionHudSnapshot {
    const frac = this.chargingBlast ? THREE.MathUtils.clamp(this.chargeSec / CHARGE_FULL_SEC, 0, 1) : 0;
    const maxR = Math.max(4, this.settings.blastRadius * 1.54);
    const currentRadius = this.chargingBlast ? THREE.MathUtils.lerp(3.0, Math.min(11, maxR), frac) : this.settings.blastRadius;

    const phase = this.chargingBlast
      ? 'Charging Blast'
      : this.placingAim
        ? 'Place Charge'
        : this.charges.length > 0
          ? 'Charges Armed'
          : 'Ready';

    let reticleLabel = '';
    let reticleTone: ExplosionHudSnapshot['reticleTone'] = '';
    let reticleSub = '';

    if (this.chargingBlast) {
      const res = this.resolveTargetPoint();
      reticleLabel = res.valid ? `CHARGED BLAST (${currentRadius.toFixed(1)}m)` : 'BLOCKED';
      reticleTone = res.valid ? 'locked' : 'blocked';
      reticleSub = res.valid ? 'Release LMB to detonate · RMB cancel' : res.reason;
    } else if (this.placingAim) {
      const res = this.resolveTargetPoint();
      reticleLabel = res.valid
        ? `PLACE CHARGE (${this.charges.length}/${MAX_PLACED_CHARGES})`
        : 'BLOCKED';
      reticleTone = res.valid ? 'ready' : 'blocked';
      reticleSub = res.valid ? 'Release Q to place · RMB cancel' : res.reason;
    } else if (this.airburstMode) {
      reticleLabel = `AIRBURST · ${this.airburstDistance}m`;
      reticleTone = 'ready';
      reticleSub = 'Alt+[ ] adjust distance · Alt+Q toggle';
    }

    return {
      phase,
      chargeCount: this.charges.length,
      maxCharges: MAX_PLACED_CHARGES,
      chargingBlast: this.chargingBlast,
      chargeFrac: frac,
      currentRadius,
      placingCharge: this.placingAim,
      airburstMode: this.airburstMode,
      airburstDistance: this.airburstDistance,
      reticleLabel,
      reticleTone,
      reticleSub,
      feedback: this.feedback,
    };
  }
}
