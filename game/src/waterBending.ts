import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import type { ActorKey } from './actorInteractions';
import { AudioEngine } from './audio';
import { ElementalPoseInput } from './character';
import { CONFIG, WaterSettings } from './config';
import { FireGrid } from './fireBending';
import type { EntityRef } from './lineage';
import {
  applyBoundedImpulse,
  applyContinuousAccel,
  getEntityMass,
  measureProjectedArea,
  queryCapsuleCandidates,
  querySphereCandidates,
  sweepRayFirstSolid,
} from './forces';
import { MaterialId } from './materials';
import { MaterialStateRegistry } from './materialState';
import { createColliderDescsForAssembly, assemblyFromConvexPoly } from './meshSlicer';
import { PhysicsRegistry, SliceableEntity } from './physics';
import { PlayerController } from './player';
import { createBoxPoly } from './slicer';
import { getTerrainHeight, waterAt } from './terrain';
import { WaterEffects, WaveRenderState } from './waterEffects';
import { WaterFlowSystem } from './waterFlow';
import { VALLEY } from './worldLayout';

const DRAW_RANGE = 25;
const WHIP_RANGE = 10;
const JET_RANGE = 15;
const FREEZE_RANGE = 18;
const HOLD_THRESHOLD_MS = 180;
const WHIP_COST = 0.18;
const JET_COST_PER_SEC = 0.55;
const DRAW_RATE_PER_SEC = 2.4;
const DRAW_TAP_MIN = 0.85;
const WATER_FORMS = ['Water Arms', 'Water Ring', 'Water Sphere'] as const;

export interface WaterHudSnapshot {
  heldVolume: number;
  maxReserve: number;
  reserveRatio: number;
  sourceKind: 'river' | 'patch' | 'ice' | 'sandbox' | 'none';
  sourceLabel: string;
  modeLabel: string;
  formLabel: string;
  canDraw: boolean;
  canFreeze: boolean;
  canThaw: boolean;
  activeWaveCount: number;
  pooledVolume: number;
  frozenCount: number;
  feedback: string;
  feedbackTone: 'normal' | 'warn';
}

interface SourceTarget {
  kind: 'river' | 'patch' | 'ice' | 'sandbox' | 'none';
  pos: THREE.Vector3 | null;
  available: number;
  iceEntity?: SliceableEntity;
}

interface ActiveWave {
  origin: THREE.Vector3;
  dir: THREE.Vector3;
  width: number;
  height: number;
  speed: number;
  travelled: number;
  maxRange: number;
  volumeRemaining: number;
  hitEntities: Set<number | ActorKey>;
  lastSplashAt: number;
}

interface FreezePlacement {
  valid: boolean;
  reason: string;
  sourceKind: 'river' | 'patch' | 'held' | 'sandbox' | 'none';
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  extents: THREE.Vector3;
  volume: number;
  isRiverBridge: boolean;
}

export class WaterBendingController {
  public power?: import('./combatRules').PowerGate;
  private physics: PhysicsRegistry;
  private player: PlayerController;
  private audio: AudioEngine;
  private effects: WaterEffects;
  private waterFlow: WaterFlowSystem;
  private fireGrid: FireGrid;
  private materialState: MaterialStateRegistry;
  private settings: WaterSettings;
  private splashWorld: (position: THREE.Vector3, strength: number) => void;

  private active = false;
  private clock = 0;
  private heldVolume = 0;
  private qDown = false;
  private lmbDown = false;
  private lmbDownAt = 0;
  private jetActive = false;
  private form = 0;
  private controlling = false;
  private controlledWater = 0;
  private controlledTarget?: EntityRef;
  private controlCenter?: THREE.Vector3;
  private nextControlStep = 0;
  private waveAiming = false;
  private xDown = false;
  private xCanceled = false;
  private whipSign = 1;
  private whipCooldown = 0;
  private jetCueTimer = 0;
  private drawCueTimer = 0;
  private actionAge = 0;

  private waves: ActiveWave[] = [];
  private activeIceIds = new Set<number>();

  private feedbackText = '';
  private feedbackTimer = 0;
  private feedbackTone: 'normal' | 'warn' = 'normal';

  // Preallocated scratch vectors & queries
  private readonly camOrigin = new THREE.Vector3();
  private readonly camDir = new THREE.Vector3();
  private readonly handPos = new THREE.Vector3();
  private readonly flatForward = new THREE.Vector3();
  private readonly rightVec = new THREE.Vector3();
  private readonly upVec = new THREE.Vector3(0, 1, 0);
  private readonly tmpVec = new THREE.Vector3();
  private readonly tmpEnd = new THREE.Vector3();
  private readonly freezeQuat = new THREE.Quaternion();
  private readonly poseOut: ElementalPoseInput = { ability: 'water', action: 'idle', age: 0, holdBlend: 0, twoHanded: false };

  private lastSourceTarget: SourceTarget = { kind: 'none', pos: null, available: 0 };
  private lastFreezePlace: FreezePlacement = {
    valid: false,
    reason: 'NO WATER',
    sourceKind: 'none',
    pos: new THREE.Vector3(),
    quat: new THREE.Quaternion(),
    extents: new THREE.Vector3(1.8, 0.36, 1.0),
    volume: 0.65,
    isRiverBridge: false,
  };

  constructor(
    physics: PhysicsRegistry,
    player: PlayerController,
    audio: AudioEngine,
    effects: WaterEffects,
    waterFlow: WaterFlowSystem,
    fireGrid: FireGrid,
    materialState: MaterialStateRegistry,
    settings: WaterSettings,
    splashWorld: (position: THREE.Vector3, strength: number) => void
  ) {
    this.physics = physics;
    this.player = player;
    this.audio = audio;
    this.effects = effects;
    this.waterFlow = waterFlow;
    this.fireGrid = fireGrid;
    this.materialState = materialState;
    this.settings = { ...settings };
    this.splashWorld = splashWorld;

    this.physics.addEntityRemovedListener((id) => {
      this.activeIceIds.delete(id);
    });
    this.physics.addEntitySplitListener((parent, children) => {
      if (this.activeIceIds.delete(parent.id)) {
        for (const c of children) this.activeIceIds.add(c.id);
      }
    });
  }

  public configure(settings: WaterSettings): void {
    this.settings = { ...settings };
    this.heldVolume = Math.min(this.heldVolume, this.settings.maxReserve);
    this.effects.setIntensity(this.settings.effectIntensity);
  }

  public setActive(active: boolean): void {
    this.active = active;
    if (!active) this.suspend();
    else {
      for (const entity of this.physics.entities.values()) {
        if (entity.environmentMaterial?.surface === 'ice') this.activeIceIds.add(entity.id);
      }
    }
  }

  public suspend(): void {
    this.finishWaterForm(false);
    this.qDown = false;
    this.lmbDown = false;
    this.jetActive = false;
    this.waveAiming = false;
    this.xDown = false;
    this.xCanceled = false;
    this.audio.setWaterLoop(0, 0);
    this.effects.hideAimGuides();
  }

  public releaseReserve(): void {
    if (this.heldVolume <= 0) return;
    const feet = this.player.getFeetPosition();
    this.waterFlow.addVolume(feet.x, feet.z, this.heldVolume, 0, 0);
    this.heldVolume = 0;
  }

  public reset(): void {
    this.suspend();
    this.heldVolume = 0;
    this.waves.length = 0;
    this.activeIceIds.clear();
    this.effects.clear();
    this.feedbackText = '';
    this.feedbackTimer = 0;
    this.actionAge = 0;
    this.player.setElementalPose({ ability: 'water', action: 'idle', age: 0, holdBlend: 0 });
  }

  public showFeedback(text: string, durationMs = 1100, tone: 'normal' | 'warn' = 'normal'): void {
    this.feedbackText = text;
    this.feedbackTimer = durationMs / 1000;
    this.feedbackTone = tone;
  }

  public addReserveVolume(amount: number): void {
    if (amount <= 0) return;
    this.heldVolume = Math.min(this.settings.maxReserve, this.heldVolume + amount);
  }

  public onKeyDownQ(_nowMs: number, repeat: boolean): void {
    if (!this.active || repeat) return;
    if (this.waveAiming) {
      this.waveAiming = false;
      this.showFeedback('WAVE CANCELED', 650);
      return;
    }
    this.qDown = true;
    this.actionAge = 0;

    const src = this.detectSourceTarget();
    if (src.kind === 'none') {
      if (this.settings.requireSource) {
        this.showFeedback('Aim at water and hold Q to draw', 950, 'warn');
      }
      return;
    }

    // Immediate crisp burst draw on initial Q press
    const burst = this.pullFromSource(src, DRAW_TAP_MIN);
    if (burst > 0.01) {
      this.audio.playWaterCast('draw');
      this.drawCueTimer = 0.35;
    }
  }

  public onKeyUpQ(_nowMs: number, playing: boolean): void {
    this.qDown = false;
    if (!playing || !this.active) return;
  }

  public onKeyDownX(repeat: boolean): void {
    if (!this.active || repeat) return;
    if (this.waveAiming) {
      this.waveAiming = false;
    }
    this.xDown = true;
    this.xCanceled = false;
    this.actionAge = 0;
  }

  public onKeyUpX(playing: boolean): void {
    const commit = this.xDown && !this.xCanceled && playing && this.active;
    this.xDown = false;
    this.xCanceled = false;
    if (!commit) return;

    const src = this.detectSourceTarget();
    if (src.kind === 'ice' && src.iceEntity) {
      this.thawIceEntity(src.iceEntity);
      return;
    }

    const place = this.computeFreezePlacement();
    if (!place.valid) {
      this.showFeedback(place.reason, 1000, 'warn');
      return;
    }
    this.commitFreeze(place);
  }

  public cycleForm(direction: number): void {
    if (this.controlling) return;
    this.form = (this.form + direction + WATER_FORMS.length) % WATER_FORMS.length;
    this.showFeedback(WATER_FORMS[this.form] + ' · Alt+LMB');
  }

  public onMouseDown(button: number, alternate = false): void {
    if (!this.active) return;
    if (this.xDown) {
      this.xCanceled = true;
      this.xDown = false;
      if (button === 2) {
        this.showFeedback('FREEZE CANCELED', 600);
        return;
      }
    }
    if (button === 0) {
      if (this.waveAiming) {
        // LMB cancels aimed Wave cleanly without spending volume
        this.waveAiming = false;
        this.showFeedback('WAVE CANCELED', 600);
        return;
      }
      if (alternate) {
        if (this.settings.requireSource && this.heldVolume < .12) {
          this.showFeedback('Hold Q to draw water first', 900, 'warn');
          return;
        }
        this.player.getCameraOriginAndDir(this.camOrigin, this.camDir);
        this.controlledTarget = undefined;
        if (this.form === 0) {
          const origin = this.player.getEyePosition();
          const target = sweepRayFirstSolid(this.physics, origin, this.camDir, 11, this.player.getCollider(), this.player.getBody())?.entity;
          if (!target || target.isFixed || target.temporallyFrozen || !target.body.isDynamic() || this.physics.hasBodyJoints(target.body)) {
            this.showFeedback('Aim at a loose object within 11 m', 900, 'warn');
            return;
          }
          this.controlledTarget = this.physics.getEntityRef(target);
        }
        this.controlCenter = this.player.getEyePosition().addScaledVector(this.camDir, 2.4);
        this.controlledWater = this.nextControlStep = 0;
        this.controlling = true;
        this.actionAge = 0;
        this.audio.playWaterCast('draw');
        return;
      }
      this.lmbDown = true;
      this.lmbDownAt = performance.now();
    } else if (button === 2) {
      if (!this.lmbDown) {
        if (this.heldVolume < 0.28 && this.settings.requireSource) {
          this.showFeedback('Hold Q to draw water first', 900, 'warn');
          return;
        }
        this.waveAiming = true;
        this.actionAge = 0;
      }
    }
  }

  public onMouseUp(button: number): void {
    if (!this.active) return;
    const now = performance.now();
    if (button === 0) {
      if (this.controlling) {
        this.finishWaterForm(true);
        return;
      }
      const wasDown = this.lmbDown;
      const wasJet = this.jetActive;
      this.lmbDown = false;
      this.jetActive = false;
      if (wasDown && !wasJet && now - this.lmbDownAt < HOLD_THRESHOLD_MS) {
        this.fireWaterWhip();
      }
    } else if (button === 2) {
      const wasAiming = this.waveAiming;
      this.waveAiming = false;
      if (wasAiming) {
        this.launchWave();
      }
    }
  }

  private finishWaterForm(release: boolean): void {
    if (!this.controlling) return;
    this.controlling = false;
    const center = this.controlCenter ?? this.player.getFeetPosition();
    const water = this.controlledWater;
    this.controlledWater = 0;
    this.controlCenter = undefined;
    this.controlledTarget = undefined;
    this.effects.setControlledWater([], .2);
    if (water <= 0) return;
    this.waterFlow.addVolume(center.x, center.z, water, 0, 0);
    if (!release || this.form !== 2) return;
    const radius = .65 + Math.cbrt(water) * 2.15;
    for (const { entity, point, delta, falloff } of querySphereCandidates(this.physics, center, radius, {
      maxCandidates: 10, requireDynamic: false, occlusionOrigin: center,
    })) {
      this.materialState.addMoisture(entity, .72 * falloff);
      applyBoundedImpulse(entity, delta.clone().normalize().multiplyScalar(19 * water * falloff * this.settings.forceStrength), point, 7, 14);
    }
    this.physics.visitActors(center, radius, (actor, outward, falloff) => {
      this.physics.actors?.hit(actor, outward.multiplyScalar(11 * water * falloff * this.settings.forceStrength), 0, center);
    }, { exclude: this.player.getCollider(), occlusion: true });
    this.fireGrid.extinguishInRadius(center, radius, .75);
    this.effects.spawnSplashBurst(center, 14);
    if (waterAt(center.x, center.z)) this.splashWorld(center, .65);
    this.audio.playWaterCast('splash');
  }

  private stepWaterForm(dt: number): void {
    const energy = this.power ? this.power(this.form === 0 ? 1.1 : .85, dt) : 1;
    if (energy === undefined || (this.settings.requireSource && this.heldVolume <= .005 && (this.form !== 2 || !this.controlledWater))) {
      this.finishWaterForm(false);
      return;
    }
    this.controlledWater += this.consumeHeld(this.form === 2 ? Math.min(.85 - this.controlledWater, dt * .75) : dt * .44);
    const center = this.controlCenter!;
    const caster = this.player.getEyePosition();
    const hit = sweepRayFirstSolid(this.physics, caster, this.camDir, this.form === 0 ? 7 : 13,
      this.player.getCollider(), this.player.getBody(), this.controlledTarget ? new Set([this.controlledTarget.id]) : undefined);
    const reach = Math.max(.3, (hit?.distance ?? (this.form === 0 ? 4.4 : 9.5)) - .38);
    const desired = caster.clone().addScaledVector(this.camDir, reach);
    center.add(desired.sub(center).clampLength(0, dt * 22));
    if (this.form === 0) {
      const target = this.physics.resolveEntityRef(this.controlledTarget);
      if (!target || target.temporallyFrozen || target.isFixed || !target.body.isDynamic() ||
        caster.distanceTo(target.currPos) > 17 ||
        sweepRayFirstSolid(this.physics, caster, target.currPos.clone().sub(caster).normalize(),
          caster.distanceTo(target.currPos) - .15, this.player.getCollider(), this.player.getBody(), new Set([target.id]))) {
        this.finishWaterForm(false);
        return;
      }
      const velocity = this.tmpVec.copy(target.body.linvel());
      const motion = center.clone().sub(target.currPos).multiplyScalar(18).addScaledVector(velocity, -5);
      motion.y += 8;
      applyContinuousAccel(target, motion.clampLength(0, 32 * energy), dt, undefined, 32, 15);
      this.materialState.addMoisture(target, dt * .65);
      const endpoint = new THREE.Vector3().copy(target.body.translation());
      const path = [];
      const side = new THREE.Vector3().crossVectors(this.camDir, this.upVec).normalize();
      for (let i = 0; i <= 8; i++) {
        const fraction = i / 8;
        path.push(this.handPos.clone().lerp(endpoint, fraction)
          .addScaledVector(side, Math.sin(fraction * Math.PI) * Math.sin(this.clock * 6) * .62));
      }
      this.effects.setControlledWater(path, .22);
    } else if (this.form === 1) {
      center.copy(this.player.getCenterPos());
      const path = Array.from({ length: 20 }, (_, index) => {
        const angle = index * Math.PI / 10 + this.clock * 3;
        return center.clone().add(new THREE.Vector3(Math.cos(angle) * 2.25, Math.sin(angle * 2) * .34, Math.sin(angle) * 2.25));
      });
      this.effects.setControlledWater(path, .26, true);
    } else {
      this.effects.setControlledWater([], .2, false, { position: center, radius: .24 + Math.cbrt(this.controlledWater) * .78 });
    }
    this.nextControlStep -= dt;
    if (this.nextControlStep > 0) return;
    this.nextControlStep = .1;
    if (this.form === 1) {
      for (const { entity, point, delta, falloff } of querySphereCandidates(this.physics, center, 2.9, {
        maxCandidates: 10, requireDynamic: false, occlusionOrigin: center,
      })) {
        this.materialState.addMoisture(entity, falloff * .075);
        const direction = delta.clone().normalize();
        const inward = Math.min(0, direction.dot(entity.body.linvel()));
        if (inward < -.1 || !entity.isFixed) {
          applyBoundedImpulse(entity, direction.clone().multiplyScalar(Math.min(24, (1.2 - inward) * energy * falloff)), point, 6, 16);
        }
      }
      this.fireGrid.extinguishInRadius(center, 2.9, .14);
    }
    if (this.form !== 2 && this.controlledWater > .015) {
      this.waterFlow.addVolume(center.x, center.z, this.controlledWater, 0, 0);
      this.controlledWater = 0;
    }
  }

  private getEffectiveReserve(): number {
    if (!this.settings.requireSource && this.heldVolume < 0.4) {
      return Math.max(this.heldVolume, 0.8);
    }
    return this.heldVolume;
  }

  private consumeHeld(requested: number): number {
    if (this.heldVolume >= requested) {
      this.heldVolume -= requested;
      return requested;
    }
    const had = this.heldVolume;
    this.heldVolume = 0;
    if (!this.settings.requireSource) {
      const extra = requested - had;
      this.waterFlow.recordSandboxCreate(extra);
      return requested;
    }
    return had;
  }

  private detectSourceTarget(): SourceTarget {
    this.player.getCameraOriginAndDir(this.camOrigin, this.camDir);
    const col = this.player.getCollider();
    const body = this.player.getBody();

    const hit = sweepRayFirstSolid(this.physics, this.camOrigin, this.camDir, DRAW_RANGE, col, body);
    if (hit) {
      const ent = this.physics.getEntityByCollider(hit.collider);
      if (ent && (this.activeIceIds.has(ent.id) || ent.environmentMaterial?.surface === 'ice')) {
        return {
          kind: 'ice',
          pos: hit.point.clone(),
          available: this.physics.lineage.get(ent.id)?.iceVolume ?? ent.assembly.volume,
          iceEntity: ent,
        };
      }
    }

    const maxSolidDist = hit ? hit.distance : DRAW_RANGE;

    // 1. Semantic river/pond plane check with solid occlusion
    if (this.camDir.y < -0.015) {
      const tWater = (VALLEY.waterLevel - this.camOrigin.y) / this.camDir.y;
      if (tWater > 0.35 && tWater <= Math.min(DRAW_RANGE, maxSolidDist + 0.14)) {
        const wx = this.camOrigin.x + this.camDir.x * tWater;
        const wz = this.camOrigin.z + this.camDir.z * tWater;
        const river = waterAt(wx, wz);
        if (river) {
          return {
            kind: 'river',
            pos: new THREE.Vector3(wx, VALLEY.waterLevel, wz),
            available: Infinity,
          };
        }
      }
    }

    // 2. Local shallow-flow patch along view ray up to first solid blocker
    const stepMax = Math.min(DRAW_RANGE, maxSolidDist + 0.25);
    for (let d = 1.4; d <= stepMax; d += 0.75) {
      const px = this.camOrigin.x + this.camDir.x * d;
      const py = this.camOrigin.y + this.camDir.y * d;
      const pz = this.camOrigin.z + this.camDir.z * d;
      const sample = this.waterFlow.sampleSourceInRadius(px, pz, 1.35);
      if (sample && Math.abs(py - sample.height) <= 1.25) {
        return {
          kind: 'patch',
          pos: new THREE.Vector3(px, sample.height, pz),
          available: sample.available,
        };
      }
    }

    // 3. Ambient source right at traveler's feet if standing in river
    const feet = this.player.getFeetPosition();
    if (waterAt(feet.x, feet.z)) {
      return {
        kind: 'river',
        pos: new THREE.Vector3(feet.x, VALLEY.waterLevel, feet.z),
        available: Infinity,
      };
    }
    const feetPatch = this.waterFlow.sampleSourceInRadius(feet.x, feet.z, 1.5);
    if (feetPatch) {
      return {
        kind: 'patch',
        pos: new THREE.Vector3(feet.x, feetPatch.height, feet.z),
        available: feetPatch.available,
      };
    }

    if (!this.settings.requireSource) {
      return {
        kind: 'sandbox',
        pos: this.player.getCastOriginWorld().addScaledVector(this.camDir, 2.2),
        available: this.settings.maxReserve,
      };
    }

    return { kind: 'none', pos: null, available: 0 };
  }

  private pullFromSource(src: SourceTarget, requested: number): number {
    const room = Math.max(0, this.settings.maxReserve - this.heldVolume);
    const want = Math.min(requested, room);
    if (want <= 0.001) return 0;

    if (src.kind === 'river' && src.pos) {
      this.heldVolume += want;
      this.waterFlow.recordRiverDraw(want);
      this.splashWorld(src.pos, 0.32);
      return want;
    }

    if (src.kind === 'patch' && src.pos) {
      const taken = this.waterFlow.drawVolumeFromPatch(src.pos.x, src.pos.z, want, 2.2);
      if (taken > 0) {
        this.heldVolume += taken;
      }
      return taken;
    }

    if (src.kind === 'sandbox') {
      this.heldVolume += want;
      this.waterFlow.recordSandboxCreate(want);
      return want;
    }

    return 0;
  }

  private fireWaterWhip(): void {
    if (this.whipCooldown > 0) return;
    if (this.settings.requireSource && this.heldVolume < 0.08) {
      this.showFeedback('Aim at water and hold Q to draw', 900, 'warn');
      return;
    }
    if (this.power && this.power(.75) === undefined) return;

    const spent = this.consumeHeld(Math.min(WHIP_COST, Math.max(0.08, this.heldVolume)));
    if (spent <= 0.01) return;

    this.whipCooldown = 0.24;
    this.whipSign *= -1;
    this.player.getCameraOriginAndDir(this.camOrigin, this.camDir);
    const start = this.player.getCastOriginWorld();
    const col = this.player.getCollider();
    const body = this.player.getBody();

    const solidHit = sweepRayFirstSolid(this.physics, this.camOrigin, this.camDir, WHIP_RANGE, col, body);
    const reach = solidHit ? Math.min(WHIP_RANGE, solidHit.distance) : WHIP_RANGE;
    this.tmpEnd.copy(this.camOrigin).addScaledVector(this.camDir, reach);

    this.rightVec.crossVectors(this.camDir, this.upVec).normalize();
    this.effects.spawnWhip(start, this.tmpEnd, this.rightVec, this.whipSign);
    this.audio.playWaterCast('whip');

    // Swept whip impulse & wetting on entities
    this.actionAge = 0;
    const hits = queryCapsuleCandidates(this.physics, start, this.tmpEnd, 0.72, { maxCandidates: 10 });
    const pushDir = this.camDir.clone().addScaledVector(this.rightVec, this.whipSign * 0.28).add(new THREE.Vector3(0, 0.12, 0)).normalize();
    const actor = solidHit && this.physics.actors?.fromCollider(solidHit.collider);
    if (actor) this.physics.actors?.hit(actor, pushDir.clone().multiplyScalar(9.2 * this.settings.forceStrength),
      12 * this.settings.forceStrength, start);
    for (const candidate of hits) {
      const ent = candidate.entity;
      this.materialState.addMoisture(ent, 0.42);
      if (!ent.isFixed) {
        const mass = getEntityMass(ent);
        const area = measureProjectedArea(ent, pushDir);
        const impulseMag = (8.5 + area * 6.5) * this.settings.forceStrength * Math.max(0.6, Math.min(2.2, mass / 25));
        const imp = pushDir.clone().multiplyScalar(Math.min(26, impulseMag));
        applyBoundedImpulse(ent, imp, candidate.point, 18, 28);
      }
      if (this.activeIceIds.has(ent.id)) {
        this.effects.spawnFrostBurst(candidate.point, 5);
      }
    }

    // Extinguish flames along whip arc
    this.fireGrid.extinguishInRadius(this.tmpEnd, 2.3, 0.45);
    if (reach > 4) {
      this.tmpVec.copy(start).lerp(this.tmpEnd, 0.55);
      this.fireGrid.extinguishInRadius(this.tmpVec, 1.8, 0.35);
    }

    // Route water volume to local surface puddle / river
    this.waterFlow.addVolume(this.tmpEnd.x, this.tmpEnd.z, spent, this.camDir.x * 4.0, this.camDir.z * 4.0);
    if (waterAt(this.tmpEnd.x, this.tmpEnd.z)) {
      this.splashWorld(this.tmpEnd, 0.55);
    }
  }

  private stepWaterJet(dt: number): void {
    const drain = JET_COST_PER_SEC * dt;
    if (this.settings.requireSource && this.heldVolume <= 0.005) {
      this.jetActive = false;
      this.effects.updateJet(false, this.handPos, this.handPos);
      this.showFeedback('Out of water. Hold Q near a source', 850, 'warn');
      return;
    }

    const spent = this.consumeHeld(drain);
    if (spent <= 0.0001) {
      this.jetActive = false;
      this.effects.updateJet(false, this.handPos, this.handPos);
      return;
    }

    this.player.getCameraOriginAndDir(this.camOrigin, this.camDir);
    const origin = this.player.getCastOriginWorld();
    const col = this.player.getCollider();
    const body = this.player.getBody();

    const solidHit = sweepRayFirstSolid(this.physics, this.camOrigin, this.camDir, JET_RANGE, col, body);
    const hitDist = solidHit ? solidHit.distance : JET_RANGE;
    this.tmpEnd.copy(this.camOrigin).addScaledVector(this.camDir, hitDist);

    this.effects.updateJet(true, origin, this.tmpEnd, solidHit?.normal);
    const actor = solidHit && this.physics.actors?.fromCollider(solidHit.collider);
    if (actor) this.physics.actors?.hit(actor, this.camDir.clone().multiplyScalar(16 * this.settings.forceStrength * dt),
      4 * this.settings.forceStrength * dt, origin);

    const targets = queryCapsuleCandidates(this.physics, origin, this.tmpEnd, 0.48, { maxCandidates: 8 });
    let extinguished = 0;
    for (const cand of targets) {
      const ent = cand.entity;
      this.materialState.addMoisture(ent, 0.9 * dt);
      if (!ent.isFixed) {
        const mass = getEntityMass(ent);
        const area = measureProjectedArea(ent, this.camDir);
        const accelMag = Math.min(34, ((22 + area * 12) * this.settings.forceStrength) / Math.max(0.6, Math.cbrt(mass)));
        const accel = this.camDir.clone().multiplyScalar(accelMag);
        applyContinuousAccel(ent, accel, dt, cand.point, 38, 18);
      }
    }

    // Extinguish at midpoint and impact
    extinguished += this.fireGrid.extinguishInRadius(this.tmpEnd, 2.0, 0.7 * dt);
    if (hitDist > 3.5) {
      this.tmpVec.copy(origin).lerp(this.tmpEnd, 0.5);
      extinguished += this.fireGrid.extinguishInRadius(this.tmpVec, 1.5, 0.45 * dt);
    }

    this.waterFlow.addVolume(this.tmpEnd.x, this.tmpEnd.z, spent, this.camDir.x * 5.2, this.camDir.z * 5.2);

    this.jetCueTimer -= dt;
    if (this.jetCueTimer <= 0 && (solidHit || extinguished > 0)) {
      this.jetCueTimer = 0.24;
      if (waterAt(this.tmpEnd.x, this.tmpEnd.z)) {
        this.splashWorld(this.tmpEnd, 0.42);
      }
      if (extinguished > 0) {
        this.audio.playWaterCast('splash');
      }
    }
  }

  private launchWave(): void {
    const reserve = this.getEffectiveReserve();
    if (this.settings.requireSource && this.heldVolume < 0.25) {
      this.showFeedback('Draw more water to cast a wave', 900, 'warn');
      return;
    }
    if (this.power && this.power(1 + reserve * .17) === undefined) return;

    const commitTarget = Math.min(reserve, Math.max(0.65, reserve * 0.72));
    const committed = this.consumeHeld(commitTarget);
    if (committed < 0.2) return;

    this.player.getCameraOriginAndDir(this.camOrigin, this.camDir);
    this.flatForward.set(this.camDir.x, 0, this.camDir.z);
    if (this.flatForward.lengthSq() < 1e-4) this.flatForward.set(0, 0, -1);
    this.flatForward.normalize();

    const width = THREE.MathUtils.clamp(3.0 + committed * 1.65, 3.0, 8.0);
    const maxRange = THREE.MathUtils.clamp(12.0 + committed * 4.2, 12.0, 25.0);
    const height = THREE.MathUtils.clamp(1.25 + committed * 0.45, 1.2, 2.75);

    const feet = this.player.getFeetPosition();
    const startOrigin = feet.clone().addScaledVector(this.flatForward, 1.8);
    startOrigin.y = getTerrainHeight(startOrigin.x, startOrigin.z);

    this.waves.push({
      origin: startOrigin,
      dir: this.flatForward.clone(),
      width,
      height,
      speed: 11.5,
      travelled: 0,
      maxRange,
      volumeRemaining: committed,
      hitEntities: new Set(),
      lastSplashAt: 0,
    });

    this.audio.playWaterCast('wave');
  }

  private stepWaves(dt: number): void {
    const col = this.player.getCollider();
    const body = this.player.getBody();

    for (let wi = this.waves.length - 1; wi >= 0; wi--) {
      const w = this.waves[wi];
      const stepDist = w.speed * dt;
      const nextOrigin = w.origin.clone().addScaledVector(w.dir, stepDist);
      const nextY = getTerrainHeight(nextOrigin.x, nextOrigin.z);

      // Wall collision test across 3 front samples so intact walls block wave cleanly
      this.rightVec.set(w.dir.z, 0, -w.dir.x);
      let wallBlockedCount = 0;
      for (const frac of [-0.36, 0, 0.36]) {
        const probeStart = w.origin.clone().addScaledVector(this.rightVec, frac * w.width);
        probeStart.y = w.origin.y + Math.min(1.0, w.height * 0.48);
        const wallHit = sweepRayFirstSolid(this.physics, probeStart, w.dir, stepDist + 0.55, col, body);
        if (wallHit) {
          const hitEnt = this.physics.getEntityByCollider(wallHit.collider);
          if (!hitEnt || hitEnt.isFixed) wallBlockedCount++;
        }
      }

      if (wallBlockedCount >= 2) {
        // Wave crashes against wall: pour full remaining volume locally & stop wave
        this.waterFlow.addVolume(w.origin.x, w.origin.z, w.volumeRemaining, w.dir.x * 3.5, w.dir.z * 3.5);
        this.effects.spawnSplashBurst(w.origin.clone().add(new THREE.Vector3(0, 0.8, 0)), 14, 4.5);
        this.audio.playWaterCast('splash');
        this.waves.splice(wi, 1);
        continue;
      }

      // Advance wave along ground
      w.origin.copy(nextOrigin);
      w.origin.y = nextY;
      w.travelled += stepDist;

      // Lay small trailing wake onto shallow-flow patch while keeping forward surge
      const wakeDrop = Math.min(w.volumeRemaining * 0.4, w.volumeRemaining * (stepDist / Math.max(2, w.maxRange)) * 0.72);
      if (wakeDrop > 0.005) {
        this.waterFlow.addVolume(w.origin.x, w.origin.z, wakeDrop, w.dir.x * 4.5, w.dir.z * 4.5);
        w.volumeRemaining -= wakeDrop;
      }

      // Sample across wave front for entity pushes & fire extinguishing
      for (const frac of [-0.38, 0, 0.38]) {
        const samplePos = w.origin
          .clone()
          .addScaledVector(this.rightVec, frac * w.width)
          .add(new THREE.Vector3(0, w.height * 0.45, 0));

        this.fireGrid.extinguishInRadius(samplePos, Math.max(1.8, w.width * 0.32), 0.7);
        this.physics.visitActors(samplePos, Math.max(1.4, w.width * .28), (actor, _dir, falloff) => {
          if (w.hitEntities.has(actor.key)) return;
          w.hitEntities.add(actor.key);
          this.physics.actors?.hit(actor, w.dir.clone().add(new THREE.Vector3(0, .22, 0)).normalize()
            .multiplyScalar((8 + 8 * falloff) * this.settings.forceStrength), 14 * falloff, samplePos);
        }, { exclude: this.player.getCollider() });

        const nearby = querySphereCandidates(this.physics, samplePos, Math.max(1.4, w.width * 0.28), { maxCandidates: 8 });
        for (const cand of nearby) {
          const ent = cand.entity;
          this.materialState.addMoisture(ent, 0.6);
          if (ent.isFixed) continue;
          const mass = getEntityMass(ent);
          const area = measureProjectedArea(ent, w.dir);
          const firstHit = !w.hitEntities.has(ent.id);
          if (firstHit) {
            w.hitEntities.add(ent.id);
            const pushDir = w.dir.clone().add(new THREE.Vector3(0, 0.22, 0)).normalize();
            const mag = (16 + area * 11) * this.settings.forceStrength * Math.min(2.6, Math.max(0.6, mass / 22));
            const imp = pushDir.multiplyScalar(Math.min(48, mag));
            applyBoundedImpulse(ent, imp, cand.point, 22, 26);
          } else {
            const accel = w.dir.clone().multiplyScalar(14 * this.settings.forceStrength);
            applyContinuousAccel(ent, accel, dt, cand.point, 22, 16);
          }
        }
      }

      if (waterAt(w.origin.x, w.origin.z) && this.clock - w.lastSplashAt > 0.16) {
        w.lastSplashAt = this.clock;
        this.splashWorld(w.origin, 0.65);
      }

      if (w.travelled >= w.maxRange || w.volumeRemaining <= 0.02) {
        if (w.volumeRemaining > 0.004) {
          this.waterFlow.addVolume(w.origin.x, w.origin.z, w.volumeRemaining, w.dir.x * 3.8, w.dir.z * 3.8);
        }
        this.waves.splice(wi, 1);
      }
    }
  }

  private computeFreezePlacement(): FreezePlacement {
    this.player.getCameraOriginAndDir(this.camOrigin, this.camDir);
    const col = this.player.getCollider();
    const body = this.player.getBody();
    const hit = sweepRayFirstSolid(this.physics, this.camOrigin, this.camDir, FREEZE_RANGE, col, body);
    const solidDist = hit ? hit.distance : FREEZE_RANGE;

    let targetPos = new THREE.Vector3();
    let isRiverBridge = false;
    let sourceKind: FreezePlacement['sourceKind'] = 'none';
    let availVol = 0;

    // 1. Check semantic river surface
    if (this.camDir.y < -0.015) {
      const tWater = (VALLEY.waterLevel - this.camOrigin.y) / this.camDir.y;
      if (tWater > 1.2 && tWater <= Math.min(FREEZE_RANGE, solidDist + 0.12)) {
        const wx = this.camOrigin.x + this.camDir.x * tWater;
        const wz = this.camOrigin.z + this.camDir.z * tWater;
        if (waterAt(wx, wz)) {
          targetPos.set(wx, VALLEY.waterLevel - 0.04, wz);
          isRiverBridge = true;
          sourceKind = 'river';
          availVol = 0.85;
        }
      }
    }

    // 2. Check local shallow flow puddle at aim
    if (sourceKind === 'none' && hit) {
      const puddle = this.waterFlow.sampleSourceInRadius(hit.point.x, hit.point.z, 2.2);
      if (puddle && puddle.available >= 0.18) {
        targetPos.set(hit.point.x, puddle.height + 0.18, hit.point.z);
        sourceKind = 'patch';
        availVol = Math.min(0.85, puddle.available);
      }
    }

    // 3. Freeze from held reserve ahead on ground / point
    if (sourceKind === 'none') {
      if (this.heldVolume >= 0.25 || !this.settings.requireSource) {
        const useVol = this.heldVolume >= 0.25 ? Math.min(0.85, this.heldVolume) : 0.72;
        if (hit) {
          targetPos.copy(hit.point).addScaledVector(hit.normal, 0.24);
        } else {
          targetPos.copy(this.camOrigin).addScaledVector(this.camDir, 4.5);
          targetPos.y = Math.max(targetPos.y, getTerrainHeight(targetPos.x, targetPos.z) + 0.24);
        }
        sourceKind = this.heldVolume >= 0.25 ? 'held' : 'sandbox';
        availVol = useVol;
      }
    }

    this.flatForward.set(this.camDir.x, 0, this.camDir.z);
    if (this.flatForward.lengthSq() < 1e-4) this.flatForward.set(0, 0, -1);
    this.flatForward.normalize();
    const yaw = Math.atan2(this.flatForward.x, this.flatForward.z);
    this.freezeQuat.setFromAxisAngle(this.upVec, yaw);

    const vol = Math.max(0.24, Math.min(0.95, availVol || 0.72));
    const scale = Math.cbrt(vol / 0.78);
    const extents = new THREE.Vector3(2.05 * scale, 0.36 * scale, 1.05 * scale);

    if (sourceKind === 'none') {
      return {
        valid: false,
        reason: 'NEED WATER SOURCE OR RESERVE TO FREEZE',
        sourceKind,
        pos: targetPos,
        quat: this.freezeQuat.clone(),
        extents,
        volume: vol,
        isRiverBridge,
      };
    }

    // Player clearance check
    const playerPos = this.player.getCenterPos();
    if (playerPos.distanceTo(targetPos) < 1.35) {
      return {
        valid: false,
        reason: 'TOO CLOSE TO FREEZE SAFELY',
        sourceKind,
        pos: targetPos,
        quat: this.freezeQuat.clone(),
        extents,
        volume: vol,
        isRiverBridge,
      };
    }

    // Dynamic body budget check
    if (this.physics.getDynamicBodyCount() >= CONFIG.slicer.maxDynamicBodies - 2) {
      return {
        valid: false,
        reason: 'DYNAMIC BODY BUDGET REACHED',
        sourceKind,
        pos: targetPos,
        quat: this.freezeQuat.clone(),
        extents,
        volume: vol,
        isRiverBridge,
      };
    }

    // Collision obstruction check (never trap props inside new ice)
    const world = this.physics.world;
    if (world) {
      let blocked = false;
      const boxShape = new RAPIER.Cuboid(
        Math.max(0.08, extents.x * 0.45),
        Math.max(0.06, extents.y * 0.42),
        Math.max(0.08, extents.z * 0.45)
      );
      world.intersectionsWithShape(
        targetPos,
        this.freezeQuat,
        boxShape,
        (collider) => {
          if (collider.handle === col.handle) {
            blocked = true;
            return false;
          }
          if (!this.physics.isTerrain(collider)) {
            blocked = true;
            return false;
          }
          return true;
        },
        RAPIER.QueryFilterFlags.EXCLUDE_SENSORS
      );
      if (blocked) {
        return {
          valid: false,
          reason: 'SPACE OBSTRUCTED — CANNOT FREEZE',
          sourceKind,
          pos: targetPos,
          quat: this.freezeQuat.clone(),
          extents,
          volume: vol,
          isRiverBridge,
        };
      }
    }

    return {
      valid: true,
      reason: 'FREEZE',
      sourceKind,
      pos: targetPos,
      quat: this.freezeQuat.clone(),
      extents,
      volume: vol,
      isRiverBridge,
    };
  }

  private commitFreeze(place: FreezePlacement): void {
    if (this.power && this.power(.9 + place.volume * .2) === undefined) return;
    // Pull conserved water from the chosen source FIRST
    let frozenVol = 0;
    if (place.sourceKind === 'river') {
      frozenVol = place.volume;
      this.waterFlow.recordRiverDraw(frozenVol);
    } else if (place.sourceKind === 'patch') {
      frozenVol = this.waterFlow.drawVolumeFromPatch(place.pos.x, place.pos.z, place.volume, 2.4);
      if (frozenVol < 0.16) {
        this.showFeedback('Not enough water to freeze', 900, 'warn');
        return;
      }
    } else if (place.sourceKind === 'held') {
      frozenVol = this.consumeHeld(place.volume);
      if (frozenVol < 0.16) return;
    } else if (place.sourceKind === 'sandbox') {
      frozenVol = place.volume;
      this.waterFlow.recordSandboxCreate(frozenVol);
    }

    const scale = Math.cbrt(frozenVol / Math.max(0.1, place.volume));
    const sx = place.extents.x * scale;
    const sy = place.extents.y * scale;
    const sz = place.extents.z * scale;

    const poly = createBoxPoly(sx, sy, sz, MaterialId.ICE);
    const assembly = assemblyFromConvexPoly(poly);
    const descs = createColliderDescsForAssembly(assembly, 'concrete', false);
    if (descs.length === 0) return;

    const entity = this.physics.spawnVisualSliceable(
      assembly,
      'concrete',
      place.pos,
      place.quat,
      undefined,
      undefined,
      false,
      place.isRiverBridge,
      undefined,
      descs,
      place.isRiverBridge ? 'Ice Stepping Stone' : 'Ice Slab'
    );
    if (!entity) return;

    entity.environmentMaterial = this.physics.materialTags('ice');
    this.physics.markEntityOrigin(entity, 'ice', 'ice', entity.assembly.volume);
    this.materialState.registerIce(entity, entity.assembly.volume);
    this.waterFlow.recordFreeze(entity.assembly.volume);
    this.activeIceIds.add(entity.id);

    this.effects.spawnFrostBurst(place.pos, 14);
    this.audio.playWaterCast('freeze');
    this.showFeedback(place.isRiverBridge ? 'ICE BRIDGE FORMED' : 'ICE SLAB FORMED', 900);
  }

  private thawIceEntity(entity: SliceableEntity): void {
    const iceVol =
      this.materialState.getState(entity.id)?.iceVolume ??
      this.physics.lineage.get(entity.id)?.iceVolume ??
      entity.assembly.volume;
    const pos = entity.currPos.clone();

    this.activeIceIds.delete(entity.id);
    this.physics.removeSliceable(entity, 'thaw');
    this.waterFlow.recordIceThaw(iceVol);

    // Return melted volume conservatively: close (<10m) refills reserve up to cap, excess flows into valley/river
    const dist = this.player.getCenterPos().distanceTo(pos);
    let remaining = iceVol;
    if (dist < 10 && this.heldVolume < this.settings.maxReserve) {
      const absorb = Math.min(remaining, this.settings.maxReserve - this.heldVolume);
      this.heldVolume += absorb;
      remaining -= absorb;
    }
    if (remaining > 0.002) {
      this.waterFlow.addVolume(pos.x, pos.z, remaining, 0, 0);
    }

    this.effects.spawnFrostBurst(pos, 12);
    this.effects.spawnSplashBurst(pos, 8, 2.5);
    this.audio.playWaterCast('thaw');
    this.showFeedback(`THAWED ${iceVol.toFixed(2)} m³`, 900);
  }

  public getSnapshot(): WaterHudSnapshot {
    const src = this.lastSourceTarget;
    const modeLabel = this.controlling ? WATER_FORMS[this.form].toUpperCase() : this.waveAiming
      ? 'WAVE AIM'
      : this.jetActive
        ? 'WATER JET'
        : this.qDown && src.kind !== 'none'
          ? 'DRAWING'
          : src.kind === 'ice'
            ? 'THAW READY'
            : this.lastFreezePlace.valid
              ? 'FREEZE READY'
              : 'WATER READY';

    const sourceLabel =
      src.kind === 'river'
        ? 'RIVER'
        : src.kind === 'patch'
          ? 'POOL'
          : src.kind === 'ice'
            ? 'ICE SLAB'
            : src.kind === 'sandbox'
              ? 'AMBIENT'
              : 'NO SOURCE';

    return {
      heldVolume: this.heldVolume,
      maxReserve: this.settings.maxReserve,
      reserveRatio: Math.max(0, Math.min(1, this.heldVolume / Math.max(0.5, this.settings.maxReserve))),
      sourceKind: src.kind,
      sourceLabel,
      modeLabel,
      formLabel: WATER_FORMS[this.form],
      canDraw: src.kind === 'river' || src.kind === 'patch' || src.kind === 'sandbox',
      canFreeze: src.kind !== 'ice' && this.lastFreezePlace.valid,
      canThaw: src.kind === 'ice',
      activeWaveCount: this.waves.length,
      pooledVolume: this.waterFlow.getTotalPooledVolume(),
      frozenCount: this.activeIceIds.size,
      feedback: this.feedbackText,
      feedbackTone: this.feedbackTone,
    };
  }

  public step(dt: number, realDt: number): void {
    this.clock += dt;
    if (this.feedbackTimer > 0) {
      this.feedbackTimer = Math.max(0, this.feedbackTimer - realDt);
      if (this.feedbackTimer <= 0) this.feedbackText = '';
    }
    if (this.whipCooldown > 0) {
      this.whipCooldown = Math.max(0, this.whipCooldown - dt);
    }

    if (!this.active) return;

    this.player.getCameraOriginAndDir(this.camOrigin, this.camDir);
    this.handPos.copy(this.player.getCastOriginWorld());

    // Source query & freeze preview query
    this.lastSourceTarget = this.detectSourceTarget();
    this.lastFreezePlace = this.lastSourceTarget.kind === 'ice'
      ? { ...this.lastFreezePlace, valid: false, sourceKind: 'none' }
      : this.computeFreezePlacement();

    // Sustained Q draw
    let drawLevel = 0;
    if (this.qDown) {
      if (this.lastSourceTarget.kind === 'river' || this.lastSourceTarget.kind === 'patch' || this.lastSourceTarget.kind === 'sandbox') {
        const pulled = this.pullFromSource(this.lastSourceTarget, DRAW_RATE_PER_SEC * dt);
        if (pulled > 0) {
          drawLevel = 0.85;
          this.drawCueTimer -= dt;
          if (this.drawCueTimer <= 0) {
            this.drawCueTimer = 0.45;
            this.audio.playWaterCast('draw');
          }
        }
        this.effects.updateDrawStream(true, this.lastSourceTarget.pos, this.handPos);
      } else {
        this.effects.updateDrawStream(false, null, this.handPos);
      }
    } else {
      this.effects.updateDrawStream(false, null, this.handPos);
    }

    // LMB hold -> Water Jet
    if (this.lmbDown && performance.now() - this.lmbDownAt >= HOLD_THRESHOLD_MS) {
      this.jetActive = true;
    }
    if (this.jetActive && dt > 0 && this.power && this.power(1, dt) === undefined) {
      this.jetActive = this.lmbDown = false;
    }
    if (this.jetActive) {
      this.stepWaterJet(dt);
    } else {
      this.effects.updateJet(false, this.handPos, this.handPos);
    }
    if (this.controlling && dt > 0) this.stepWaterForm(dt);

    // Active traveling waves
    this.stepWaves(dt);

    // Visual updates
    this.effects.updateHeldRibbon(
      this.heldVolume > 0.02 && !this.controlling,
      this.handPos,
      this.camDir,
      this.heldVolume,
      this.settings.maxReserve
    );

    this.effects.updateSourceReticle(
      !this.jetActive && !this.waveAiming && (this.lastSourceTarget.kind === 'river' || this.lastSourceTarget.kind === 'patch' || this.lastSourceTarget.kind === 'ice'),
      this.lastSourceTarget.pos,
      this.lastSourceTarget.kind !== 'none'
    );

    const previewWidth = THREE.MathUtils.clamp(3.0 + this.getEffectiveReserve() * 1.65, 3.0, 8.0);
    const previewRange = THREE.MathUtils.clamp(12.0 + this.getEffectiveReserve() * 4.2, 12.0, 25.0);
    this.effects.updateWaveAim(this.waveAiming, this.player.getFeetPosition(), this.camDir, previewWidth, previewRange);

    if (this.xDown && this.lastSourceTarget.kind === 'ice' && this.lastSourceTarget.iceEntity) {
      const ent = this.lastSourceTarget.iceEntity;
      this.effects.updateFreezePreview(
        true,
        ent.currPos,
        ent.currQuat,
        new THREE.Vector3(1.6, 0.55, 1.2),
        true,
        true
      );
    } else {
      this.effects.updateFreezePreview(
        this.xDown,
        this.lastFreezePlace.pos,
        this.lastFreezePlace.quat,
        this.lastFreezePlace.extents,
        this.lastFreezePlace.valid,
        false
      );
    }

    const renderWaves: WaveRenderState[] = this.waves.map((w) => ({
      origin: w.origin,
      forward: w.dir,
      width: w.width,
      height: w.height,
      progress: w.travelled / w.maxRange,
    }));
    this.effects.updateActiveWaves(renderWaves);
    this.effects.update(dt);

    // Audio loop
    this.audio.setWaterLoop(drawLevel, this.jetActive ? 0.9 : this.controlling || this.waves.length > 0 ? 0.55 : 0);

    // Tai-Chi inspired flowing character stance
    this.actionAge += realDt;
    if (this.controlling) {
      this.poseOut.action = this.form === 0 ? 'hold' : this.form === 1 ? 'shield' : 'field';
      this.poseOut.holdBlend = .92;
      this.poseOut.twoHanded = true;
    } else if (this.jetActive) {
      this.poseOut.action = 'jet';
      this.poseOut.holdBlend = 0.95;
      this.poseOut.twoHanded = true;
    } else if (this.waveAiming || this.waves.length > 0) {
      this.poseOut.action = 'wave';
      this.poseOut.holdBlend = 0.85;
      this.poseOut.twoHanded = true;
    } else if (this.xDown) {
      this.poseOut.action = 'freeze';
      this.poseOut.holdBlend = 0.8;
      this.poseOut.twoHanded = false;
    } else if (this.whipCooldown > 0.06) {
      this.poseOut.action = 'whip';
      this.poseOut.holdBlend = 0.9;
      this.poseOut.twoHanded = false;
    } else if (this.qDown) {
      this.poseOut.action = 'draw';
      this.poseOut.holdBlend = 0.78;
      this.poseOut.twoHanded = false;
    } else if (this.heldVolume > 0.08) {
      this.poseOut.action = 'hold';
      this.poseOut.holdBlend = 0.35;
      this.poseOut.twoHanded = false;
    } else {
      this.poseOut.action = 'idle';
      this.poseOut.holdBlend = 0;
      this.poseOut.twoHanded = false;
    }
    this.poseOut.age = this.actionAge;
    this.player.setElementalPose(this.poseOut);
  }
}
